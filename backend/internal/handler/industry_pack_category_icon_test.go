package handler

// 行业包分类默认封面图（Category.IconAssetID）落地守门。
//
// 包只声明素材 ID（素材库内 category=icon 的素材）；应用时复制进上传存储的平台
// p/library/<id>.<ext>，与后台「素材采用」完全同键同 URL，写进分类 Icon。
// 守住的边界：
//   - 开通选了包：每条分类都带默认封面，真实落盘可取；
//   - 不选包：通用模板每类也带默认封面（宽松策略，失败留空不中断）；
//   - 首次绑定 / 升级：已有同名分类只补「Icon 为空」的，客户换过的图绝不被覆盖；
//     新补进/新增的分类都带默认封面；预览与结果同一份 filledCategoryIcons；
//   - 换包：旧包分类图标原样保留（含客户自定义图与空图），新包新增分类带默认封面；
//   - 素材复制失败 fail-closed：开通整体回滚，不建半套企业/分类。

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"path"
	"strconv"
	"strings"
	"testing"

	"weichuan/internal/assets"
	"weichuan/internal/audit"
	"weichuan/internal/cattemplate"
	"weichuan/internal/config"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/storage"
	"weichuan/internal/storage/testsupport"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// expectedPackIconURL 内嵌素材经平台上传存储复制后的本地驱动 URL。
// 与 storage.LocalUploader.SaveBytes 的返回形状一致（/uploads/<key>）。
func expectedPackIconURL(t *testing.T, assetID string) string {
	t.Helper()
	item, err := assets.Find(assetID)
	require.NoError(t, err, "素材 %q 应存在", assetID)
	ext := path.Ext(item.File)
	require.NotEmpty(t, ext, "素材 %q 应有扩展名", assetID)
	return "/uploads/p/library/" + item.ID + ext
}

// packCategoryIconAsset 取包内某分类声明的默认封面素材 ID（不存在返回空串）。
func packCategoryIconAsset(t *testing.T, p *industrypack.Pack, name string) string {
	t.Helper()
	for _, c := range p.Categories {
		if c.Name == name {
			return c.IconAssetID
		}
	}
	t.Fatalf("包 %q 里没有分类 %q", p.Code, name)
	return ""
}

// categoriesByCompany 取某企业全部分类（按 id 升序，同名重复也保留）。
func categoriesByCompany(t *testing.T, db *gorm.DB, companyID int64) []model.AchievementCategory {
	t.Helper()
	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", companyID).Order("sort asc, id asc").Find(&cats).Error)
	return cats
}

// TestOpenCompanyWithPackAdoptsDefaultCategoryIcons：按包开通的每条分类都写入默认封面图，
// URL 是复制进上传存储的平台 p/library/ 路径（不是热链 /api/assets/file/），且真实可取。
func TestOpenCompanyWithPackAdoptsDefaultCategoryIcons(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "图标开通企业", "industryPackCode": packCode,
	}))
	cats := categoriesByCompany(t, db, cid)
	require.Len(t, cats, len(pack.Categories))
	for i, pc := range pack.Categories {
		require.NotEmpty(t, pc.IconAssetID, "包分类 %q 应配置默认封面素材", pc.Name)
		want := expectedPackIconURL(t, pc.IconAssetID)
		require.Equal(t, want, cats[i].Icon, "分类 %q 的默认封面应为复制后的上传存储 URL", pc.Name)
		require.False(t, strings.HasPrefix(cats[i].Icon, "/api/assets/file/"),
			"分类封面不能直接热链素材库文件接口")
	}

	// 落盘文件可经 /uploads/p/library/... 真实取到图片
	req := httptest.NewRequest("GET", cats[0].Icon, nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, "默认封面文件应已复制进上传存储：%s", cats[0].Icon)
	require.Equal(t, "image/png", w.Header().Get("Content-Type"))
	require.Greater(t, w.Body.Len(), 500)
}

// TestOpenCompanyWithoutPackSeedsCategoryIcons：不选包时模板分类也带默认封面。
//
// 2026-12-17 起 cattemplate 每类声明了内嵌素材库的 clean 档 icon，开通时复制成
// 企业自己的图。与行业包 fail-closed 不同，这里复制失败只留空图不中断——本用例
// 走正常路径，断言 8 类都有图。
func TestOpenCompanyWithoutPackSeedsCategoryIcons(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "无包图标企业"}))
	cats := categoriesByCompany(t, db, cid)
	// 不选包仍复制内置分类模板，且每类都带默认封面
	require.Len(t, cats, len(cattemplate.Default()))
	byName := map[string]model.AchievementCategory{}
	for _, c := range cats {
		byName[c.Name] = c
	}
	for _, tp := range cattemplate.Default() {
		require.NotEmpty(t, byName[tp.Name].Icon, "通用分类 %q 应带默认封面", tp.Name)
		require.Equal(t, expectedPackIconURL(t, tp.IconAssetID), byName[tp.Name].Icon,
			"通用分类 %q 封面应来自 cattemplate 声明的素材", tp.Name)
	}
}

// TestBindIndustryPackFillsOnlyEmptyCategoryIcons：首次绑定仅给已有同名分类中
// Icon 为空的补默认封面；客户设过图的分类原样保留；新增分类带默认封面。
func TestBindIndustryPackFillsOnlyEmptyCategoryIcons(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "补封面绑定企业", "seedCategories": false,
	}))
	const customHouse = "https://cdn.customer.example/custom-house.png"
	const customSelf = "https://cdn.customer.example/custom-self.png"
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "居住住宅", Sort: 1, Enabled: true, Icon: customHouse,
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "政务办公", Sort: 2, Enabled: true, Icon: "",
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "客户自建", Sort: 99, Enabled: true, Icon: customSelf,
	}).Error)

	_, body := plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": packCode})
	require.EqualValues(t, 0, body["code"], "首次绑定应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, []interface{}{"政务办公"}, d["filledCategoryIcons"],
		"只有原 Icon 为空的已有同名分类补封面；客户已设图的分类与客户自建分类不列入")

	addedRaw, ok := d["addedCategories"].([]interface{})
	require.True(t, ok)
	require.NotContains(t, addedRaw, "居住住宅", "已有同名分类不重复创建")
	require.NotContains(t, addedRaw, "政务办公", "已有同名分类不重复创建")
	require.Len(t, addedRaw, len(pack.Categories)-2)

	byName := map[string]model.AchievementCategory{}
	for _, c := range categoriesByCompany(t, db, cid) {
		byName[c.Name] = c
	}
	require.Equal(t, customHouse, byName["居住住宅"].Icon, "客户已有封面图不能被默认封面覆盖")
	require.Equal(t, customSelf, byName["客户自建"].Icon, "客户自建分类不能被包改动")
	require.Equal(t, expectedPackIconURL(t, packCategoryIconAsset(t, pack, "政务办公")),
		byName["政务办公"].Icon, "原 Icon 为空的已有分类应补默认封面")
	for _, pc := range pack.Categories {
		row, ok := byName[pc.Name]
		require.True(t, ok, "绑定后应存在分类 %q", pc.Name)
		if pc.Name == "居住住宅" {
			continue
		}
		require.Equal(t, expectedPackIconURL(t, pc.IconAssetID), row.Icon,
			"分类 %q 应带包默认封面", pc.Name)
	}

	// 审计 Detail 记录补封面名单
	var logRow model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_id = ?", audit.ActionCompanyPackBind,
		strconv.FormatInt(cid, 10)).Order("id desc").First(&logRow).Error)
	require.Contains(t, logRow.Detail, "filledCategoryIcons")
	require.Contains(t, logRow.Detail, "政务办公")
}

// TestUpgradeIndustryPackFillsEmptyIconAndAddsNewCategoryIcon：
// 升级预览与结果回显同一份 filledCategoryIcons；已有空图补默认封面、客户图保留、
// 新增分类写入默认封面。
func TestUpgradeIndustryPackFillsEmptyIconAndAddsNewCategoryIcon(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "升级补封面企业", "industryPackCode": packCode,
	}))

	// 客户把「居住住宅」换成自己的图，把「政务办公」图标清空；删掉新版本才有的「私人住宅」。
	const customHouse = "https://cdn.customer.example/upgrade-house.png"
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "居住住宅").Update("icon", customHouse).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "政务办公").Update("icon", "").Error)
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name = ?", cid, "私人住宅").
		Delete(&model.AchievementCategory{}).Error)

	oldSnap := oldPackSnapshot(t, pack, "0.9.0", func(s *industrypack.Snapshot) {
		kept := make([]industrypack.SnapshotCategory, 0, len(s.Categories)-1)
		for _, c := range s.Categories {
			if c.Name == "私人住宅" {
				continue
			}
			kept = append(kept, c)
		}
		s.Categories = kept
	})
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)

	base := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack"

	// 预览：只读，回显将补封面的已有分类与将新增的分类
	_, body := plat.doWithCookie("POST", base+"/preview", nil)
	require.EqualValues(t, 0, body["code"], "预览应成功：%v", body["msg"])
	pd, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, []interface{}{"政务办公"}, pd["filledCategoryIcons"])
	require.Equal(t, []interface{}{"私人住宅"}, pd["addedCategories"])

	// 升级
	_, body = plat.doWithCookie("POST", base+"/upgrade", nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, []interface{}{"政务办公"}, d["filledCategoryIcons"])
	require.Equal(t, []interface{}{"私人住宅"}, d["addedCategories"])

	byName := map[string]model.AchievementCategory{}
	for _, c := range categoriesByCompany(t, db, cid) {
		byName[c.Name] = c
	}
	require.Equal(t, customHouse, byName["居住住宅"].Icon, "客户换过的封面图不能被升级覆盖")
	require.Equal(t, expectedPackIconURL(t, packCategoryIconAsset(t, pack, "政务办公")),
		byName["政务办公"].Icon, "空 Icon 的已有分类升级时应补默认封面")
	require.Equal(t, expectedPackIconURL(t, packCategoryIconAsset(t, pack, "私人住宅")),
		byName["私人住宅"].Icon, "升级新增分类应带默认封面")

	var logRow model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_id = ?", audit.ActionCompanyPackUpgrade,
		strconv.FormatInt(cid, 10)).Order("id desc").First(&logRow).Error)
	require.Contains(t, logRow.Detail, "filledCategoryIcons")
	require.Contains(t, logRow.Detail, "政务办公")
}

// TestSwitchIndustryPackAddsIconsWithoutTouchingOldOnes：换包不覆盖旧包分类的
// 自定义图或空图，新包新增分类全部带默认封面。
func TestSwitchIndustryPackAddsIconsWithoutTouchingOldOnes(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	dealerPack, err := industrypack.Get(dealerPackCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包补封面企业", "industryPackCode": packCode,
	}))
	const customHouse = "https://cdn.customer.example/switch-house.png"
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "居住住宅").Update("icon", customHouse).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "政务办公").Update("icon", "").Error)

	_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
		"industryPackCode": dealerPackCode, "disableOldPackCategories": false,
	})
	require.EqualValues(t, 0, body["code"], "换包应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Empty(t, d["filledCategoryIcons"], "旧包分类名与新包无同名，换包不应补到旧分类上")

	byName := map[string]model.AchievementCategory{}
	for _, c := range categoriesByCompany(t, db, cid) {
		byName[c.Name] = c
	}
	require.Equal(t, customHouse, byName["居住住宅"].Icon, "换包不能改旧分类的客户图")
	require.Empty(t, byName["政务办公"].Icon, "旧包独有分类的空图不应被新包默认封面填上")
	for _, pc := range dealerPack.Categories {
		row, ok := byName[pc.Name]
		require.True(t, ok, "换包后应补上目标包分类 %q", pc.Name)
		require.Equal(t, expectedPackIconURL(t, pc.IconAssetID), row.Icon,
			"换包新增分类 %q 应带目标包默认封面", pc.Name)
	}
}

// failingIconUploader 模拟平台存储写入失败：SaveBytes 报错。
type failingIconUploader struct{ fakeUploader }

func (failingIconUploader) SaveBytes(string, []byte, string) (string, error) {
	return "", errors.New("injected icon storage failure")
}

// TestOpenCompanyRollsBackWhenCategoryIconCopyFails：分类默认封面复制失败时
// 开通整体回滚（fail-closed），不能建出企业或留下半套分类。
func TestOpenCompanyRollsBackWhenCategoryIconCopyFails(t *testing.T) {
	db := newSeedDB(t)
	uploadDir := t.TempDir()
	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://127.0.0.1:8080/uploads",
		StorageDriver: "local",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
	}
	up := &storage.LocalUploader{
		Dir: uploadDir, BaseURL: cfg.UploadBaseURL,
		MaxBytes: 10 * 1024 * 1024, AllowExt: storage.DefaultAllowExt,
	}
	res := testsupport.NewStaticResolver(failingIconUploader{}, "local")
	r := buildEngine(t, db, cfg, up, nil, res)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	var before int64
	require.NoError(t, db.Model(&model.Company{}).Count(&before).Error)

	_, body := plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "图标失败企业", "industryPackCode": packCode,
	})
	require.EqualValues(t, 1, body["code"], "素材复制失败必须拒绝开通")
	require.Contains(t, body["msg"], "行业包应用失败")
	require.Contains(t, body["msg"], "injected icon storage failure")

	var after int64
	require.NoError(t, db.Model(&model.Company{}).Count(&after).Error)
	require.Equal(t, before, after, "开通失败不能留下企业行")
	var comp model.Company
	findRes := db.Where("name = ?", "图标失败企业").Limit(1).Find(&comp)
	require.NoError(t, findRes.Error)
	require.Zero(t, findRes.RowsAffected, "失败企业不应存在")
}

// TestPackCategoryDefaultIconRejectsBadInputs：默认封面解析的各失败分支都要报错，
// 不能静默返回空串（那会建出没有封面的分类）。
func TestPackCategoryDefaultIconRejectsBadInputs(t *testing.T) {
	url, err := packCategoryDefaultIcon(nil, nil, nil, "")
	require.NoError(t, err, "未声明默认封面是合法状态")
	require.Empty(t, url)

	_, err = packCategoryDefaultIcon(nil, nil, nil, "icon-not-exist")
	require.Error(t, err)
	require.Contains(t, err.Error(), "不存在")

	coverID := assets.All("cover")[0].ID
	_, err = packCategoryDefaultIcon(nil, nil, nil, coverID)
	require.Error(t, err)
	require.Contains(t, err.Error(), "只能是 icon")

	_, err = packCategoryDefaultIcon(nil, nil, nil, "icon-house")
	require.Error(t, err)
	require.Contains(t, err.Error(), "存储未初始化")
}
