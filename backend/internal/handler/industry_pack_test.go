package handler

// 按行业包开通企业（P0-b2）。
//
// 这组用例守的是两个方向：
//   - 选了包：外观 / 分类 / 文案 / 流程开关**要么全落、要么全不落**（fail-closed）。
//     半套上的租户在界面上看不出异常，只有客户自己发现首页长得不对，事后也查不出
//     「当时套到哪一步停了」。
//   - 不选包：行为与加这个功能前逐字一致（八类模板 + best-effort），
//     不能因为多了个功能就把存量开通习惯改坏。

import (
	"strconv"
	"testing"
	"time"

	"weichuan/internal/assets"
	"weichuan/internal/audit"
	"weichuan/internal/cattemplate"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"

	"github.com/stretchr/testify/require"
)

// packCode 首发包 code，测试里多处引用。
const packCode = "engineering-electrical"

// openCompany 调开通接口，返回出参 data。
func openCompany(t *testing.T, plat *testClient, body map[string]interface{}) map[string]interface{} {
	t.Helper()
	_, resp := plat.doWithCookie("POST", "/api/admin/companies", body)
	require.EqualValues(t, 0, resp["code"], "开通企业应成功：%v", resp["msg"])
	data, ok := resp["data"].(map[string]interface{})
	require.True(t, ok, "开通企业应回传 data")
	return data
}

// openedCompanyID 取出参里的企业 id。
//
// 不叫 companyIDOf：测试包里已有一个同名辅助（按 db + 员工找企业），重名会编译失败。
func openedCompanyID(t *testing.T, data map[string]interface{}) int64 {
	t.Helper()
	id, ok := data["id"].(float64)
	require.True(t, ok, "出参应带 id")
	return int64(id)
}

// TestOpenCompanyWithPackAppliesEverything：选了包，包里每一项都必须落到这家企业自己的行上。
//
// 断言的是「落在业务表的行」，不是「company 表记了哪个包」——这是本设计的核心约束：
// 运行期读的是复制出来的行，包退役 / 改版都不影响已开通的企业。只验记账列的话，
// 一个「记着套了包、实际什么都没写」的实现会照样全绿。
func TestOpenCompanyWithPackAppliesEverything(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.NotEmpty(t, pack.Categories)

	data := openCompany(t, plat, map[string]interface{}{
		"name": "廊坊市甲机电安装有限公司", "industryPackCode": packCode,
	})
	cid := openedCompanyID(t, data)

	// 出参：运营要能立刻确认「这家是按哪个包、哪个版本开的」
	require.Equal(t, packCode, data["industryPackCode"])
	require.Equal(t, pack.Version, data["industryPackVersion"])

	// 记账三列
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, packCode, comp.IndustryPackCode)
	require.Equal(t, pack.Version, comp.IndustryPackVersion)
	require.NotNil(t, comp.IndustryPackAppliedAt, "应用时间必须落库，否则日后无法判断「这项配置是不是本次开通带出的」")
	require.NotNil(t, comp.IndustryPackSnapshot, "开通必须写基线快照，否则日后升级无法判断客户是否改过")
	snap, snapErr := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, snapErr)
	require.Equal(t, industrypack.BuildSnapshot(pack), *snap, "基线快照应等于当前包的有效默认值")

	// 外观：风格与色系
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, pack.Appearance.StyleID, hl.StyleID, "包的风格没套上")
	require.Equal(t, pack.Appearance.BrandColorID == nil, hl.BrandColorID == nil, "包说「用风格默认色」时不能留着一个品牌色")
	if pack.Appearance.BgGradientStrength != nil {
		require.Equal(t, *pack.Appearance.BgGradientStrength, hl.BgGradientStrength, "包声明的主色浓度没套上")
	}

	// 文案：包里给了的必须写入，没给的沿用缺省（空串 = 端上回落默认名）
	if pack.Content.IntroTitle != nil {
		require.Equal(t, *pack.Content.IntroTitle, hl.IntroTitle)
	}
	if pack.Content.AchievementTitle != nil {
		require.Equal(t, *pack.Content.AchievementTitle, hl.AchievementTitle)
	}
	if pack.Content.ServiceTitle != nil {
		require.Equal(t, *pack.Content.ServiceTitle, hl.ServiceTitle)
	}

	// 流程开关：用 map 写的意义就在这里——false / 0 也必须能存进去
	if pack.Workflow.ShowLeadEntry != nil {
		require.Equal(t, *pack.Workflow.ShowLeadEntry, hl.ShowLeadEntry, "showLeadEntry 没按包写入")
	}
	if pack.Workflow.LeadPromiseDays != nil {
		require.Equal(t, *pack.Workflow.LeadPromiseDays, hl.LeadPromiseDays, "leadPromiseDays 没按包写入")
	}

	// 分类：必须是包里的九条，且**不是**内置八类模板
	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Order("sort asc").Find(&cats).Error)
	require.Len(t, cats, len(pack.Categories), "分类条数与包不一致")
	for i, c := range pack.Categories {
		require.Equal(t, c.Name, cats[i].Name, "第 %d 条分类名与包不一致", i+1)
		require.Equal(t, c.Sort, cats[i].Sort)
	}
	names := make(map[string]bool, len(cats))
	for _, c := range cats {
		names[c.Name] = true
	}
	for _, c := range cattemplate.Default() {
		if !names[c.Name] {
			continue
		}
		// 允许重名，但要能解释：包里本来就有这几条同名骨架。
		require.Contains(t, packCategoryNames(pack), c.Name)
	}

	// 审计：必须是独立动作，且带 package code
	var rows []model.AuditLog
	require.NoError(t, db.Where("target_type = ? AND target_id = ?", "company", strconv.FormatInt(cid, 10)).Find(&rows).Error)
	var found bool
	for _, row := range rows {
		if row.Action == audit.ActionCompanyCreateWithPack {
			found = true
			require.Contains(t, row.Detail, packCode)
		}
	}
	require.True(t, found, "按包开通必须记 %s，否则事后查不出「这家当初套的什么包」", audit.ActionCompanyCreateWithPack)
}

// TestOpenCompanyWithPackOverridesSeedCategories：选了包时 seedCategories 完全不参与。
//
// 两个方向都要验，而且**「不传」那一侧才是危险的**：
//   - 传 false：坏实现（包照套、模板也照跑）在这个分支下恰好也只落 9 条，
//     单看这一侧会绿——它证明不了东西。
//   - 不传（默认 true）：坏实现会落成「包 9 条 + 模板 8 条」，客户打开业绩页
//     看到两套重叠的骨架（居住住宅 / 政务办公 各两条），而开通接口照旧返回成功。
func TestOpenCompanyWithPackOverridesSeedCategories(t *testing.T) {
	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	cases := []struct {
		name string
		body map[string]interface{}
	}{
		{"seedCategories 不传", map[string]interface{}{"name": "乙机电", "industryPackCode": packCode}},
		{"seedCategories=true", map[string]interface{}{"name": "丙机电", "industryPackCode": packCode, "seedCategories": true}},
		{"seedCategories=false", map[string]interface{}{"name": "丁机电", "industryPackCode": packCode, "seedCategories": false}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, db := setupSQLiteEngineWithDB(t)
			plat := newTestClient(r, t)
			loginAdmin(t, plat)

			cid := openedCompanyID(t, openCompany(t, plat, tc.body))

			var names []string
			require.NoError(t, db.Model(&model.AchievementCategory{}).
				Where("company_id = ?", cid).Order("sort asc").Pluck("name", &names).Error)
			require.Len(t, names, len(pack.Categories),
				"选了包就只该有包里的分类：多出来的是内置模板被重复套了一遍（%v）", names)
			seen := make(map[string]bool, len(names))
			for _, n := range names {
				require.Falsef(t, seen[n], "分类 %q 出现两次：包与内置模板被同时套上了（%v）", n, names)
				seen[n] = true
			}
		})
	}
}

// TestOpenCompanyWithoutPackKeepsLegacyBehavior：不选包 = 老路径，一字不动。
func TestOpenCompanyWithoutPackKeepsLegacyBehavior(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	data := openCompany(t, plat, map[string]interface{}{"name": "丙公司"})
	cid := openedCompanyID(t, data)
	_, hasCode := data["industryPackCode"]
	require.False(t, hasCode, "没选包时不该在出参里冒出一个空的包字段")

	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Empty(t, comp.IndustryPackCode, "没选包的企业，记账列必须是空串")
	require.Empty(t, comp.IndustryPackVersion)
	require.Nil(t, comp.IndustryPackAppliedAt, "没选包时应用时间必须是 NULL，不能写成零值时间")

	var n int64
	require.NoError(t, db.Model(&model.AchievementCategory{}).Where("company_id = ?", cid).Count(&n).Error)
	require.EqualValues(t, len(cattemplate.Default()), n, "不选包仍应复制内置八类模板")
}

// TestOpenCompanyRejectsUnknownPack：包不存在时直接参数错误，一家企业都不建。
func TestOpenCompanyRejectsUnknownPack(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	var before int64
	require.NoError(t, db.Model(&model.Company{}).Count(&before).Error)

	_, resp := plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "丁公司", "industryPackCode": "no-such-pack",
	})
	require.EqualValues(t, 1, resp["code"], "未知包必须拒绝")
	require.Contains(t, resp["msg"], "不存在")

	var after int64
	require.NoError(t, db.Model(&model.Company{}).Count(&after).Error)
	require.Equal(t, before, after, "包不可用时连企业行都不该建出来")
}

// TestOpenCompanyPackRollsBackOnApplyFailure：包应用中途失败必须整体回滚。
//
// 这是本功能最关键的一条：企业行、首页版式、记账列一个都不能留下。
// 人为让「建分类」这一步必然失败——把表删掉，插入自然报错。选这个点是因为它
// 位于「版式已写、记账未写」之间，正好能证明记账列不会被提前盖章。
func TestOpenCompanyPackRollsBackOnApplyFailure(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	var before int64
	require.NoError(t, db.Model(&model.Company{}).Count(&before).Error)

	require.NoError(t, db.Exec("DROP TABLE achievement_categories").Error)

	_, resp := plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "戊公司", "industryPackCode": packCode,
	})
	require.EqualValues(t, 1, resp["code"], "包应用失败必须返回错误")
	require.Contains(t, resp["msg"], "已回滚", "错误信息要说明已回滚，否则运营不知道能不能直接重试")

	var after int64
	require.NoError(t, db.Model(&model.Company{}).Count(&after).Error)
	require.Equal(t, before, after, "包应用失败时企业行必须回滚")

	var orphans int64
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id > ?", before).Count(&orphans).Error)
	require.Zero(t, orphans, "回滚后不该留下版式行")
}

// TestPackUsableRejectsDeprecatedAndMissingFeature：准入判断的两条分支。
//
// 首发包是 stable 且无依赖，这两条分支用内置清单永远触发不到，所以对
// 「已经取到的包」单独验——否则这两行代码到上线都没被执行过。
func TestPackUsableRejectsDeprecatedAndMissingFeature(t *testing.T) {
	allOn := func(string) bool { return true }
	noneOn := func(string) bool { return false }

	deprecated := &industrypack.Pack{Code: "old-pack", Status: industrypack.StatusDeprecated}
	err := packUsable(allOn, deprecated)
	require.Error(t, err, "退役包不能再用于开通")
	require.Contains(t, err.Error(), "已退役")

	needsFeature := &industrypack.Pack{
		Code: "advanced-pack", Status: industrypack.StatusStable,
		Features: []string{industrypack.FeatureAdvancedStyle},
	}
	require.Error(t, packUsable(noneOn, needsFeature), "缺授权时不能放行")
	require.NoError(t, packUsable(allOn, needsFeature), "有授权时应放行")

	// 反向：退役判断优先于依赖判断——两者都不满足时，先报更根本的那条
	both := &industrypack.Pack{Code: "old-advanced", Status: industrypack.StatusDeprecated,
		Features: []string{industrypack.FeatureAdvancedStyle}}
	require.Contains(t, packUsable(noneOn, both).Error(), "已退役")
}

// TestNewCompanyLayoutDefaultsAreVisible：新开通企业的首页缺省必须是「全都显示」。
//
// 回归：0079 的九个开关在模型上刻意没有 gorm `default` tag（为了能存 false），
// 因此 Create 会把 Go 零值 false 写进库——开通接口只显式给了三个标题开关，
// 于是新企业的小程序首页没有简介、没有业务服务、名片卡没有公司名与四个联系方式。
// 存量租户走 ALTER ... DEFAULT 1 不受影响，这个洞只在新建企业上现形。
func TestNewCompanyLayoutDefaultsAreVisible(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "己公司"}))

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	for name, got := range map[string]bool{
		"showLeadEntry":         hl.ShowLeadEntry,
		"showCompanyNameOnCard": hl.ShowCompanyNameOnCard,
		"showCaseButton":        hl.ShowCaseButton,
		"showProfileBlock":      hl.ShowProfileBlock,
		"showServiceBlock":      hl.ShowServiceBlock,
		"showMoreCases":         hl.ShowMoreCases,
		"showContactPhone":      hl.ShowContactPhone,
		"showContactLandline":   hl.ShowContactLandline,
		"showContactEmail":      hl.ShowContactEmail,
		"showContactAddress":    hl.ShowContactAddress,
		"showIntroTitle":        hl.ShowIntroTitle,
		"showAchievementTitle":  hl.ShowAchievementTitle,
		"showServiceTitle":      hl.ShowServiceTitle,
	} {
		require.Truef(t, got, "%s 必须是 true：新开通企业的小程序不该少一整块内容", name)
	}
	require.Equal(t, mptemplate.DefaultID, hl.StyleID)
	require.Zero(t, hl.IntroClamp, "简介缺省不截断")
}

// packCategoryNames 收集包里的分类名，供「允许重名」那条断言使用。
func packCategoryNames(p *industrypack.Pack) []string {
	out := make([]string, 0, len(p.Categories))
	for _, c := range p.Categories {
		out = append(out, c.Name)
	}
	return out
}

// TestListIndustryPacksForPlatform treats 行业包清单 是后台「行业包」页与开通弹窗的
// 唯一数据来源：它必须自带分类骨架（弹窗要用），并且把退役包也列出来。
func TestListIndustryPacksForPlatform(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	_, body := plat.doWithCookie("GET", "/api/admin/industry-packs", nil)
	require.EqualValues(t, 0, body["code"], "平台超管应能读清单：%v", body["msg"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应是数组")
	require.NotEmpty(t, list)

	want, err := industrypack.Get(packCode)
	require.NoError(t, err)
	var found bool
	for _, raw := range list {
		p, ok := raw.(map[string]interface{})
		require.True(t, ok)
		if p["code"] != packCode {
			continue
		}
		found = true
		require.Equal(t, want.Name, p["name"])
		require.Equal(t, want.Version, p["version"])
		require.Equal(t, industrypack.StatusStable, p["status"])
		require.Equal(t, want.Appearance.StyleID, p["styleId"])
		// 中文名由 mptemplate 清单下发：后台列表不能自己抄一份 14 款名称表
		require.Equal(t, "紧凑信息", p["styleName"])
		require.Equal(t, "靛蓝", p["brandColorName"])
		require.Equal(t, "#38429c", p["primaryColor"])
		require.EqualValues(t, 100, p["bgGradientStrength"])
		if p["code"] == "auto-service" {
			require.Equal(t, "疏排透气", p["styleName"])
			require.Equal(t, "琥珀", p["brandColorName"])
			require.Equal(t, "#8a5a08", p["primaryColor"])
			require.EqualValues(t, 90, p["bgGradientStrength"])
		}
		// 首发包是免费组合：界面不该给它标「需要授权」
		require.Equal(t, false, p["advancedAppearance"])
		// 文案 / 流程 / 素材 / 看板：清单必须全量下发，否则后台看不到包改了什么。
		// 指针为 nil 的字段应序列化成 null（不是省略），前端才能区分「不设定」。
		content, ok := p["content"].(map[string]interface{})
		require.True(t, ok, "content 必须随清单下发")
		require.Equal(t, *want.Content.IntroTitle, content["introTitle"])
		require.Equal(t, *want.Content.AchievementTitle, content["achievementTitle"])
		require.Equal(t, *want.Content.ServiceTitle, content["serviceTitle"])
		require.Equal(t, *want.Content.LeadEntryTitle, content["leadEntryTitle"])
		workflow, ok := p["workflow"].(map[string]interface{})
		require.True(t, ok, "workflow 必须随清单下发")
		require.Equal(t, *want.Workflow.ShowLeadEntry, workflow["showLeadEntry"])
		require.EqualValues(t, *want.Workflow.LeadPromiseDays, workflow["leadPromiseDays"])
		assets, ok := p["assets"].(map[string]interface{})
		require.True(t, ok, "assets 必须随清单下发")
		kws, ok := assets["iconKeywords"].([]interface{})
		require.True(t, ok, "iconKeywords 应是数组")
		require.Len(t, kws, len(want.Assets.IconKeywords))
		for i, k := range want.Assets.IconKeywords {
			require.Equal(t, k, kws[i])
		}
		dashboard, ok := p["dashboard"].(map[string]interface{})
		require.True(t, ok, "dashboard 必须随清单下发（P3 预置说明）")
		dims, ok := dashboard["dimensions"].([]interface{})
		require.True(t, ok)
		require.Len(t, dims, len(want.Dashboard.Dimensions))
		for i, d := range want.Dashboard.Dimensions {
			require.Equal(t, d, dims[i])
		}
		cards, ok := dashboard["cards"].([]interface{})
		require.True(t, ok)
		require.Len(t, cards, len(want.Dashboard.Cards))
		for i, c := range want.Dashboard.Cards {
			require.Equal(t, c, cards[i])
		}
		cats, ok := p["categories"].([]interface{})
		require.True(t, ok, "分类骨架必须随清单下发，否则弹窗预览还要再请求一次")
		require.Len(t, cats, len(want.Categories))
		first, ok := cats[0].(map[string]interface{})
		require.True(t, ok)
		require.Equal(t, want.Categories[0].Name, first["name"])
		require.EqualValues(t, want.Categories[0].Sort, first["sort"])
		// 包详情要自带默认封面缩略图：运营不必拿 ID 再拉一遍素材库
		// （与素材同源的精确比对见 TestPackCategoryViewIconThumb——这里局部 assets
		// 变量是包的 assets 段，会遮蔽素材包名）
		require.Equal(t, want.Categories[0].IconAssetID, first["iconAssetId"])
		require.NotEmpty(t, first["iconThumb"])
	}
	require.True(t, found, "清单里应有 %s", packCode)
}

// TestPackCategoryViewIconThumb 守包分类视图的缩略图回显：平台侧与企业侧共用同一份
// 派生逻辑，必须都带 iconThumb 且与 iconAssetId 同源；没有素材声明的分类不应凭空造图。
func TestPackCategoryViewIconThumb(t *testing.T) {
	p, err := industrypack.Get(packCode)
	require.NoError(t, err)

	views := toPackCategoryViews(p.Categories)
	require.Len(t, views, len(p.Categories))
	withIcon := 0
	for i, v := range views {
		require.Equal(t, p.Categories[i].Name, v.Name)
		require.Equal(t, p.Categories[i].IconAssetID, v.IconAssetID)
		if p.Categories[i].IconAssetID == "" {
			require.Empty(t, v.IconThumb, "没声明素材的分类不该有缩略图")
			continue
		}
		withIcon++
		item, findErr := assets.Find(p.Categories[i].IconAssetID)
		require.NoError(t, findErr)
		require.Equal(t, item.Thumb, v.IconThumb, "缩略图必须与 iconAssetId 指向的素材同源")
	}
	require.Greater(t, withIcon, 0, "首个包应至少有一条带默认封面的分类，否则这个守门形同虚设")

	// 企业侧视图经 toTenantPackView 转手，同样要带缩略图（两条视图不得漂移）
	tenant := toTenantPackView(p)
	require.Len(t, tenant.Categories, len(views))
	for i, c := range tenant.Categories {
		require.Equal(t, views[i].IconAssetID, c.IconAssetID)
		require.Equal(t, views[i].IconThumb, c.IconThumb)
	}

	// 坏素材 ID（包校验外的脏数据）不能让整份包视图打不开：只读地少一条缩略图。
	degraded := toPackCategoryViews([]industrypack.Category{{Name: "脏数据", Sort: 1, IconAssetID: "no-such-asset"}})
	require.Len(t, degraded, 1)
	require.Equal(t, "no-such-asset", degraded[0].IconAssetID)
	require.Empty(t, degraded[0].IconThumb)
}

// TestIndustryPackDetail：详情与列表项同构；未知 code 回 code=1（不是 500）。
func TestIndustryPackDetail(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	_, body := plat.doWithCookie("GET", "/api/admin/industry-packs/"+packCode, nil)
	require.EqualValues(t, 0, body["code"])
	data, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, packCode, data["code"])

	_, body = plat.doWithCookie("GET", "/api/admin/industry-packs/no-such-pack", nil)
	require.EqualValues(t, 1, body["code"], "未知包是参数问题，不是服务端故障")
}

// TestIndustryPackUsageStats：行业包列表 / 详情的「使用情况」实时聚合。
//
// 口径必须钉死，否则运营看到的数字各有各的算法：
//   - boundCompanies 统计所有绑定该包的企业，含已停用企业，未绑定企业不计入；
//   - outdatedCompanies 与列表 / 单企业接口同一 outdated 判据（版本不一致），各包互不串数；
//   - lastAppliedAt 取该包下企业最近一次应用时间（开通或升级都会刷新），无绑定为 null；
//   - 详情接口与列表项同构（usage 完全一致）。
func TestIndustryPackUsageStats(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	findUsage := func(body map[string]interface{}, code string) map[string]interface{} {
		t.Helper()
		list, ok := body["data"].([]interface{})
		require.True(t, ok)
		for _, raw := range list {
			m, ok := raw.(map[string]interface{})
			require.True(t, ok)
			if m["code"] != code {
				continue
			}
			u, ok := m["usage"].(map[string]interface{})
			require.True(t, ok, "清单每项都要带 usage")
			return u
		}
		t.Fatalf("清单里找不到 %s", code)
		return nil
	}

	// 初始没有任何企业绑定：应是 0 / 0 / null，而不是缺字段
	_, body := plat.doWithCookie("GET", "/api/admin/industry-packs", nil)
	require.EqualValues(t, 0, body["code"])
	u0 := findUsage(body, packCode)
	require.EqualValues(t, 0, u0["boundCompanies"])
	require.EqualValues(t, 0, u0["outdatedCompanies"])
	require.Nil(t, u0["lastAppliedAt"])

	tOld := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC)
	tMid := time.Date(2026, 12, 5, 2, 0, 0, 0, time.UTC)
	tNew := time.Date(2026, 12, 10, 2, 0, 0, 0, time.UTC)

	current := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "当前版企业", "industryPackCode": packCode,
	}))
	outdated := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "旧版企业", "industryPackCode": packCode,
	}))
	disabled := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "停用企业", "industryPackCode": packCode,
	}))
	otherPack := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "零售企业", "industryPackCode": "retail-store",
	}))
	openCompany(t, plat, map[string]interface{}{"name": "未绑定企业"})
	require.NotZero(t, otherPack)

	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", current).
		Update("industry_pack_applied_at", tNew).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", outdated).Updates(map[string]any{
		"industry_pack_version":    "0.9.0",
		"industry_pack_applied_at": tOld,
	}).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", disabled).Updates(map[string]any{
		"status":                   "disabled",
		"industry_pack_applied_at": tMid,
	}).Error)

	_, body = plat.doWithCookie("GET", "/api/admin/industry-packs", nil)
	require.EqualValues(t, 0, body["code"])
	u := findUsage(body, packCode)
	require.EqualValues(t, 3, u["boundCompanies"], "含已停用企业，未绑定企业不计入")
	require.EqualValues(t, 1, u["outdatedCompanies"], "只有停在旧版本的那 1 家算可升级")
	require.NotNil(t, u["lastAppliedAt"])
	gotLast, err := time.Parse(time.RFC3339, u["lastAppliedAt"].(string))
	require.NoError(t, err)
	require.True(t, gotLast.Equal(tNew), "最近应用时间应取该包下最大值，实际 %s", u["lastAppliedAt"])

	// 另一个包各算各的，不能串数
	uOther := findUsage(body, "retail-store")
	require.EqualValues(t, 1, uOther["boundCompanies"])
	require.EqualValues(t, 0, uOther["outdatedCompanies"])
	require.NotNil(t, uOther["lastAppliedAt"])

	// 未绑定企业不计入任何包：所有包绑定数之和 = 实际绑定企业数
	var boundSum int64
	for _, raw := range body["data"].([]interface{}) {
		m := raw.(map[string]interface{})
		boundSum += int64(m["usage"].(map[string]interface{})["boundCompanies"].(float64))
	}
	require.EqualValues(t, 4, boundSum, "三家工程 + 一家零售，未绑定企业不计入")

	// 详情与列表项同构：usage 完全一致
	_, body = plat.doWithCookie("GET", "/api/admin/industry-packs/"+packCode, nil)
	require.EqualValues(t, 0, body["code"])
	detail := body["data"].(map[string]interface{})
	require.Equal(t, u, detail["usage"], "详情接口的 usage 必须与列表项一致")
}

// TestCompanyIndustryPackBinding：企业当前包 + 是否过时。
//
// 「过时」的判断必须在后端：包里版本与记录版本不一致就是该升级了，
// 让前端自己比字符串，迟早出现「1.0.0 vs 1.0」这种口径分歧。
func TestCompanyIndustryPackBinding(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	withPack := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "甲机电", "industryPackCode": packCode,
	}))
	withoutPack := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "乙公司"}))

	want, err := industrypack.Get(packCode)
	require.NoError(t, err)

	path := "/api/admin/companies/" + strconv.FormatInt(withPack, 10) + "/industry-pack"
	_, body := plat.doWithCookie("GET", path, nil)
	require.EqualValues(t, 0, body["code"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, packCode, d["code"])
	require.Equal(t, want.Version, d["version"])
	require.NotNil(t, d["appliedAt"], "应用时间必须回传，否则界面无法回答「什么时候套的」")
	require.Equal(t, want.Version, d["currentVersion"])
	require.Equal(t, false, d["outdated"], "刚按当前版本开的，不该被判成过时")

	// 未绑定：空串 + null，且不报错——那是存量企业的正常状态
	path = "/api/admin/companies/" + strconv.FormatInt(withoutPack, 10) + "/industry-pack"
	_, body = plat.doWithCookie("GET", path, nil)
	require.EqualValues(t, 0, body["code"])
	d, ok = body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, "", d["code"])
	require.Nil(t, d["appliedAt"], "从未应用过必须是 null，不能编一个零值时间")
	require.Equal(t, false, d["outdated"])

	// 企业不存在：code=1，不能 500
	_, body = plat.doWithCookie("GET", "/api/admin/companies/999999/industry-pack", nil)
	require.EqualValues(t, 1, body["code"])
}

// TestIndustryPacksRejectTenantAdmin：行业包是平台资产，企业管理员一律 403。
func TestIndustryPacksRejectTenantAdmin(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	openCompany(t, plat, map[string]interface{}{
		"name": "丙公司", "adminUsername": "boss9", "adminPassword": "pwd123456",
	})

	tenant := newTestClient(r, t)
	_, body := tenant.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "boss9", "password": "pwd123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	for _, path := range []string{"/api/admin/industry-packs", "/api/admin/industry-packs/" + packCode} {
		_, body = tenant.doWithCookie("GET", path, nil)
		require.EqualValues(t, 403, body["code"], "%s 对企业管理员必须 403", path)
	}
}

// TestMyIndustryPack：企业管理员只读本企业行业包。核心是「从登录态取企业、不收 id」——
// 任何让企业管理员传 id 查别家的口子都是越权面，这里用两家不同包的企业交叉验证。
func TestMyIndustryPack(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cidA := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "甲企业", "industryPackCode": "manufacturing-dealer",
	}))
	cidB := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "乙企业", "industryPackCode": "retail-store",
	}))

	adminA := newTestClient(r, t)
	loginCompanyAdmin(t, adminA, db, cidA, "my-pack-a")
	_, body := adminA.doWithCookie("GET", "/api/admin/my-industry-pack", nil)
	require.EqualValues(t, 0, body["code"], "企业管理员应能看到本企业包：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, "manufacturing-dealer", d["code"])
	require.Equal(t, "1.4.0", d["version"])
	require.Equal(t, false, d["offlinePack"])
	require.Equal(t, false, d["outdated"])
	require.NotNil(t, d["appliedAt"])
	p := d["pack"].(map[string]interface{})
	require.Equal(t, "制造业经销商", p["name"])
	// 不暴露 Usage（别家企业数据与企业管理员无关）
	_, hasUsage := p["usage"]
	require.False(t, hasUsage, "企业侧视图不该带 usage")

	// 另一家企业管理员看到的是自己的包，不是甲企业的
	adminB := newTestClient(r, t)
	loginCompanyAdmin(t, adminB, db, cidB, "my-pack-b")
	_, body = adminB.doWithCookie("GET", "/api/admin/my-industry-pack", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "retail-store", body["data"].(map[string]interface{})["code"])

	// 平台超管按 companyId 看「当前管理的企业」：看到乙企业的包，不是回落 1 号租户
	_, body = plat.doWithCookie("GET",
		"/api/admin/my-industry-pack?companyId="+strconv.FormatInt(cidB, 10), nil)
	require.EqualValues(t, 0, body["code"], "平台超管应能看当前企业包：%v", body["msg"])
	d = body["data"].(map[string]interface{})
	require.Equal(t, "retail-store", d["code"])
	require.EqualValues(t, cidB, d["companyId"])

	// 未绑定企业：code=0 + pack=null，不报错
	plainID := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "未绑包企业"}))
	adminPlain := newTestClient(r, t)
	loginCompanyAdmin(t, adminPlain, db, plainID, "my-pack-plain")
	_, body = adminPlain.doWithCookie("GET", "/api/admin/my-industry-pack", nil)
	require.EqualValues(t, 0, body["code"])
	d = body["data"].(map[string]interface{})
	require.Equal(t, "", d["code"])
	require.Nil(t, d["pack"])
}

// 行业包字段按 key 幂等补定义：这是 P2 最容易被「看起来成功」掩盖的失败——
// 包改版把客户改过的 label / 选项 / 已填的值覆盖掉，后台保存成功、界面照常显示，
// 但客户第二天打开名片看到的是包作者写的新名字。
func TestOpenCompanyWithPackMaterializesFields(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "字段落地企业", "industryPackCode": "manufacturing-dealer",
	}))
	p, err := industrypack.Get("manufacturing-dealer")
	require.NoError(t, err)
	require.NotEmpty(t, p.Fields, "量尺：这个包必须真的带字段，否则本用例会退化成空转")

	var defs []model.CompanyFieldDef
	require.NoError(t, db.Where("company_id = ?", cid).Order("sort asc").Find(&defs).Error)
	require.Len(t, defs, len(p.Fields))
	require.Equal(t, "dealerLevel", defs[0].FieldKey)
	require.Equal(t, "经销等级", defs[0].Label)
	require.Equal(t, "single_select", defs[0].FieldType)
	require.Equal(t, "company", defs[0].Scope)
	require.NotNil(t, defs[0].Options)
	require.Contains(t, *defs[0].Options, "一级")
	require.Equal(t, "employee", defs[2].Scope, "员工字段不能被落成企业字段")

	// 未选包的企业不该凭空多出字段（包只在显式选择时落地）
	plainID := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "未选包企业"}))
	var plainCount int64
	require.NoError(t, db.Model(&model.CompanyFieldDef{}).Where("company_id = ?", plainID).Count(&plainCount).Error)
	require.Zero(t, plainCount)

	// 预览 / 实际补写的判据一致：已有字段不再计入「将新增」
	added, err := packAddedFields(db, cid, p)
	require.NoError(t, err)
	require.Empty(t, added)
	added, err = packAddedFields(db, plainID, p)
	require.NoError(t, err)
	require.Equal(t, []string{"dealerLevel", "serviceRegion", "maintenanceDue", "region"}, added)
}

// TestPackFieldMaterializationKeepsCustomerEdits：客户改过的字段定义和已填的值，
// 再次应用同一个包（升级 / 换包都会走）必须原样保留。
func TestPackFieldMaterializationKeepsCustomerEdits(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "客户改过字段的企业", "industryPackCode": "manufacturing-dealer",
	}))
	p, err := industrypack.Get("manufacturing-dealer")
	require.NoError(t, err)

	var def model.CompanyFieldDef
	require.NoError(t, db.Where("company_id = ? AND field_key = ?", cid, "dealerLevel").First(&def).Error)
	require.NoError(t, db.Model(&model.CompanyFieldDef{}).Where("id = ?", def.ID).
		Updates(map[string]any{"label": "我们内部叫渠道级别", "sort": 99}).Error)
	require.NoError(t, db.Create(&model.CompanyFieldValue{
		CompanyID: cid, FieldID: def.ID, Value: "一级",
	}).Error)

	added, err := materializePackFields(db, cid, p)
	require.NoError(t, err)
	require.Empty(t, added, "同 key 已存在时不能再补一遍")

	var after model.CompanyFieldDef
	require.NoError(t, db.First(&after, "id = ?", def.ID).Error)
	require.Equal(t, "我们内部叫渠道级别", after.Label, "包的字段名不能覆盖客户改名")
	require.EqualValues(t, 99, after.Sort)
	var value model.CompanyFieldValue
	require.NoError(t, db.Where("company_id = ? AND field_id = ?", cid, def.ID).First(&value).Error)
	require.Equal(t, "一级", value.Value, "应用包不能清掉客户已填的值")
}
