package handler

// 行业包海报化（P0-1）用例：
//   - 开通选包：海报默认值写成企业 PosterTemplate 行（企业级四项），个人维度清回默认；
//   - 升级 / 首绑：按基线比较，客户没改过采用包默认；客户改过的进冲突保留，
//     可用 adoptFields 逐项采用新包；仅海报变化不递增 home_layouts.config_version；
//   - 老快照（无 poster 键）按内置默认判断，不因解码失败拒绝升级。

import (
	"encoding/json"
	"strconv"
	"testing"

	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestPackPosterDefaultsOnOpen(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get("manufacturing-dealer")
	require.NoError(t, err)
	require.NotNil(t, pack.Poster)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "海报默认值企业", "industryPackCode": "manufacturing-dealer",
	}))

	var row model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid).First(&row).Error, "开通选包必须写入企业海报模板行")
	var layout PosterLayout
	require.NoError(t, json.Unmarshal([]byte(row.Layout), &layout))
	require.Equal(t, pack.Poster.Template, layout.Template)
	require.Equal(t, pack.Poster.PosterFont, layout.PosterFont)
	require.Equal(t, pack.Poster.CustomText, layout.CustomText)
	require.Equal(t, PosterTextAuto, layout.TextColor)
	// 企业模板只带企业级四项，个人维度必须是默认值（与后台保存同口径）
	require.Equal(t, posterCustomTextSizeDefault, layout.CustomTextSize)
	require.Equal(t, PosterCustomTextNormal, layout.CustomTextWeight)
	require.Zero(t, layout.OffsetX)
	require.Zero(t, layout.QrOffsetX)
	require.Equal(t, PosterDailyDateQuiet, layout.DailyDateStyle)
	// 不在包声明范围内的元素显隐 / 尺寸保持内置默认
	require.True(t, layout.ShowAvatar)
	require.True(t, layout.ShowQr)
	require.False(t, layout.ShowLandline)
	require.Equal(t, 72, layout.AvatarSize)

	// 朋友圈文案也复制进企业模板行（0109），不再只是包内只读内容
	require.NotEmpty(t, row.Copywriting)
	var copyInRow []string
	require.NoError(t, json.Unmarshal([]byte(row.Copywriting), &copyInRow))
	require.Equal(t, pack.Poster.Copywriting, copyInRow, "开通选包必须把朋友圈文案写入企业模板")

	// 后台海报模板接口立刻能看到行业包默认值
	_, body := plat.doWithCookie("GET", "/api/admin/poster-template?companyId="+strconv.FormatInt(cid, 10), nil)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, true, data["configured"], "行业包写入后应视为已配置企业模板")
	got := data["layout"].(map[string]interface{})
	require.Equal(t, pack.Poster.Template, got["template"])
	require.Equal(t, pack.Poster.CustomText, got["customText"])
	gotCopy, ok := data["copywriting"].([]interface{})
	require.True(t, ok, "后台应回显企业朋友圈文案数组")
	require.Len(t, gotCopy, len(pack.Poster.Copywriting))
	for i, c := range pack.Poster.Copywriting {
		require.Equal(t, c, gotCopy[i], "后台回显企业朋友圈文案")
	}
}

func TestPackPosterUpgradeAppliesAndRespectsCustomerEdits(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.NotNil(t, pack.Poster)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "老版本海报升级企业", "industryPackCode": packCode,
	}))
	// 模拟老版本企业：记账 0.9.0、老快照没有 poster 键；企业海报模板还是内置默认（客户没动过）
	legacy := industrypack.BuildSnapshot(pack)
	legacy.Version = "0.9.0"
	legacy.Poster = nil
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, legacy),
	}).Error)
	// 删掉当前包写入的模板行，恢复为「未配置 = 内置默认」
	require.NoError(t, db.Where("company_id = ?", cid).Delete(&model.PosterTemplate{}).Error)

	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	_, body := plat.doWithCookie("POST", path, nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	applied := outcomeFields(t, d, "applied")
	require.Contains(t, applied, "posterTemplate")
	require.Contains(t, applied, "posterFont")
	require.Contains(t, applied, "posterCustomText")
	require.Empty(t, d["kept"], "客户没改过海报，不应有冲突项")

	var row model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid).First(&row).Error)
	var layout PosterLayout
	require.NoError(t, json.Unmarshal([]byte(row.Layout), &layout))
	require.Equal(t, pack.Poster.Template, layout.Template)
	require.Equal(t, pack.Poster.PosterFont, layout.PosterFont)
	require.Equal(t, pack.Poster.CustomText, layout.CustomText)

	// 快照必须记下本次应用的海报基线
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	snap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.NotNil(t, snap.Poster)
	require.Equal(t, pack.Poster.Template, snap.Poster.Template)

	// 第二个企业：客户改过海报（版式 + 标语 + 字体），升级必须保留，且可逐项采用新包
	cid2 := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "客户改过海报企业", "industryPackCode": packCode,
	}))
	legacy2 := industrypack.BuildSnapshot(pack)
	legacy2.Version = "0.9.0"
	legacy2.Poster = nil
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid2).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, legacy2),
	}).Error)
	custom := DefaultPosterLayout()
	custom.Template = PosterTemplateOverlay
	custom.PosterFont = PosterFontKai
	custom.CustomText = "客户自己的海报标语"
	rawCustom, err := json.Marshal(custom)
	require.NoError(t, err)
	require.NoError(t, db.Model(&model.PosterTemplate{}).Where("company_id = ?", cid2).
		Updates(map[string]any{"layout": string(rawCustom)}).Error)

	path2 := "/api/admin/companies/" + strconv.FormatInt(cid2, 10) + "/industry-pack/upgrade"
	_, body = plat.doWithCookie("POST", path2, map[string]interface{}{
		"adoptFields": []string{"posterTemplate", "posterCustomText"},
	})
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d2 := body["data"].(map[string]interface{})
	applied2 := outcomeFields(t, d2, "applied")
	kept2 := outcomeFields(t, d2, "kept")
	require.Contains(t, applied2, "posterTemplate")
	require.Contains(t, applied2, "posterCustomText")
	require.Contains(t, kept2, "posterFont", "未勾选采用的冲突项 posterFont 必须保留客户值")

	var row2 model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid2).First(&row2).Error)
	var layout2 PosterLayout
	require.NoError(t, json.Unmarshal([]byte(row2.Layout), &layout2))
	require.Equal(t, pack.Poster.Template, layout2.Template, "勾选采用后应换成行业包版式")
	require.Equal(t, pack.Poster.CustomText, layout2.CustomText, "勾选采用后应换成行业包默认标语")
	require.Equal(t, PosterFontKai, layout2.PosterFont, "未勾选的字体冲突项必须保留客户当前值")
}

func TestPackPosterBindKeepsCustomerPosterEdit(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "先配海报后绑包企业", "seedCategories": false,
	}))
	custom := DefaultPosterLayout()
	custom.CustomText = "绑包前客户已有标语"
	raw, err := json.Marshal(custom)
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.PosterTemplate{
		CompanyID: cid, Layout: string(raw),
	}).Error)

	_, body := plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": packCode})
	require.EqualValues(t, 0, body["code"], "绑定应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, d, "kept"), "posterCustomText", "客户改过的海报标语必须保留")
	require.Contains(t, outcomeFields(t, d, "applied"), "posterTemplate", "客户没改过的版式应套用包默认")

	var row model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid).First(&row).Error)
	var layout PosterLayout
	require.NoError(t, json.Unmarshal([]byte(row.Layout), &layout))
	require.Equal(t, "绑包前客户已有标语", layout.CustomText)
	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.Equal(t, pack.Poster.Template, layout.Template)
}
