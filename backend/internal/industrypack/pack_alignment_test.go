package industrypack_test

// 行业包与演示租户 / 分类模板的对账守门。
//
// 为什么放在外部测试包：本文件要同时引用 industrypack 与 demoseed，而 demoseed
// 现在会 import industrypack 取包分类（演示租户按工程机电包落骨架）。Go 的包内
// 测试（package industrypack 的 _test.go）若再 import demoseed，就会构成
// industrypack(test) → demoseed → industrypack 的循环。

import (
	"encoding/json"
	"strings"
	"testing"

	"weichuan/internal/cattemplate"
	"weichuan/internal/demoseed"
	"weichuan/internal/industrypack"
)

// 包只能装「结构与默认值」，不能装任何企业的业务数据。
//
// 朗汇机电是 internal/demoseed 里的演示租户（员工 + 假案例 + 假线索）。它的
// 数据一旦被打进包，每个新开通客户打开小程序第一眼就是「廊坊市朗汇机电设备有限公司」
// 和别人的项目案例——这是产品事故，不是配置问题。
//
// 用解析后的包序列化回 JSON 来扫：严格解码已拒绝未知键，清单里能生效的字段都在
// 结构体里，原始文件里多出来的键根本加载不进来。
func TestPacksCarryNoTenantData(t *testing.T) {
	list, err := industrypack.All()
	if err != nil {
		t.Fatalf("加载行业包失败：%v", err)
	}
	if len(list) == 0 {
		t.Fatal("没有读到任何包，这条守门会退化成空转")
	}
	// 名字从 demoseed 取，而不是在测试里再抄一份：演示租户改名后这条守门仍然有效。
	forbidden := []string{
		demoseed.DemoCompanyName,
		demoseed.DemoShortName,
		"朗汇",
		"廊坊",
	}
	if demoseed.DemoShortName == "" || demoseed.DemoCompanyName == "" {
		t.Fatal("demoseed 的演示企业常量为空，这条守门会退化成只查两个字面量")
	}
	scanned := 0
	for _, p := range list {
		raw, err := json.Marshal(p)
		if err != nil {
			t.Fatalf("序列化包 %q 失败：%v", p.Code, err)
		}
		text := string(raw)
		scanned += len(text)
		for _, s := range forbidden {
			if strings.Contains(text, s) {
				t.Errorf("包 %q 里出现了演示租户的字样 %q：包会随二进制分发给每个部署，不能装具体企业的数据", p.Code, s)
			}
		}
	}
	if scanned < 200 {
		t.Fatalf("只扫到 %d 字节的包内容，量尺失效（没有真的遍历清单）", scanned)
	}
}

// 制造业经销商包携带 P2 字段：它自己的看板维度 dealerLevel 必须有对应的
// 可选字段，否则后台看板说「按经销等级看」而客户根本没有地方填这个等级。
// 字段是结构而不是企业数据，因此可以随包分发。
func TestDealerPackFields(t *testing.T) {
	p, err := industrypack.Get("manufacturing-dealer")
	if err != nil {
		t.Fatalf("制造业经销商包应存在：%v", err)
	}
	type want struct {
		key, label, typ, scope string
	}
	wantFields := []want{
		{"dealerLevel", "经销等级", "single_select", "company"},
		{"serviceRegion", "服务区域", "multi_select", "company"},
		{"maintenanceDue", "维保到期日", "date", "employee"},
		{"region", "所在区域", "single_select", "company"},
	}
	if len(p.Fields) != len(wantFields) {
		t.Fatalf("字段应有 %d 条，实际 %d 条", len(wantFields), len(p.Fields))
	}
	seen := map[string]bool{}
	for i, f := range p.Fields {
		w := wantFields[i]
		if f.Key != w.key || f.Label != w.label || f.Type != w.typ || f.Scope != w.scope {
			t.Errorf("fields[%d] 应为 %+v，实际 %+v", i, w, f)
		}
		if seen[f.Key] {
			t.Errorf("字段 key %q 重复", f.Key)
		}
		seen[f.Key] = true
	}
	dimensions := strings.Join(p.Dashboard.Dimensions, ",")
	if !strings.Contains(dimensions, "dealerLevel") {
		t.Errorf("看板维度应包含 dealerLevel，实际 %v", p.Dashboard.Dimensions)
	}
}

// 每个内置包的看板维度都必须落到本包真实存在的 company 级单选/文本字段上。
// 这是「维度无字段」静默空白的跨包守门：包校验只在各自加载时生效，这条一次性
// 遍历所有包，防止后来加包的人抄了旧 JSON 的 region 维度却忘了补字段。
func TestEveryPackDimensionResolvesToField(t *testing.T) {
	list, err := industrypack.All()
	if err != nil {
		t.Fatalf("加载包失败：%v", err)
	}
	if len(list) < 3 {
		t.Fatalf("量尺不足：只加载了 %d 个包", len(list))
	}
	for _, p := range list {
		byKey := map[string]industrypack.Field{}
		for _, f := range p.Fields {
			byKey[f.Key] = f
		}
		if len(p.Dashboard.Dimensions) == 0 {
			t.Errorf("包 %q 没有看板维度", p.Code)
		}
		for _, dim := range p.Dashboard.Dimensions {
			f, ok := byKey[dim]
			if !ok {
				t.Errorf("包 %q 维度 %q 在本包 fields 里不存在", p.Code, dim)
				continue
			}
			if f.Scope != "company" || (f.Type != "single_select" && f.Type != "text") {
				t.Errorf("包 %q 维度 %q 字段 scope=%q type=%q，不是 company 单选/文本", p.Code, dim, f.Scope, f.Type)
			}
		}
		for _, card := range p.Dashboard.Cards {
			if !industrypack.ValidDashboardCard(card) {
				t.Errorf("包 %q 卡片 %q 不在白名单", p.Code, card)
			}
		}
	}
}

// 第三个内置包「零售门店」的骨架守门：分类名单/顺序与设计稿一致、有可见差异
// （标题不全与端上回落同名、有推荐图标关键词），且不是前两个包的复制品。
func TestRetailPackShape(t *testing.T) {
	p, err := industrypack.Get("retail-store")
	if err != nil {
		t.Fatalf("零售门店包应存在：%v", err)
	}
	if p.Status != industrypack.StatusStable {
		t.Errorf("零售门店包必须 stable（要能用于开通与换包），实际 %q", p.Status)
	}
	if p.Name != "零售门店" {
		t.Errorf("包名应为 零售门店，实际 %q", p.Name)
	}
	wantCats := []string{"门店", "新品", "活动", "会员服务"}
	if len(p.Categories) != len(wantCats) {
		t.Fatalf("分类应有 %d 条，实际 %d 条", len(wantCats), len(p.Categories))
	}
	for i, name := range wantCats {
		if p.Categories[i].Name != name || p.Categories[i].Sort != i+1 {
			t.Errorf("第 %d 个分类应为 %q(sort %d)，实际 %q(sort %d)", i+1, name, i+1, p.Categories[i].Name, p.Categories[i].Sort)
		}
	}
	// 端上对空标题的回落文案：全部同名等于「写了但客户看到的和没选包一样」
	fallbacks := []struct {
		key, text string
		v         *string
	}{
		{"introTitle", "公司简介", p.Content.IntroTitle},
		{"achievementTitle", "经典业绩", p.Content.AchievementTitle},
		{"serviceTitle", "业务服务", p.Content.ServiceTitle},
		{"leadEntryTitle", "留下联系方式", p.Content.LeadEntryTitle},
	}
	diffTitles := 0
	for _, f := range fallbacks {
		if f.v != nil && *f.v != f.text {
			diffTitles++
		}
	}
	if diffTitles == 0 {
		t.Error("零售门店包的板块标题与端上回落完全相同，选包后首页看不出差异")
	}
	if len(p.Assets.IconKeywords) == 0 {
		t.Error("没有推荐图标关键词：素材选择器的「本行业常用」永远不会出现")
	}
	if p.Workflow.LeadPromiseDays == nil || *p.Workflow.LeadPromiseDays <= 0 {
		t.Error("留资承诺天数未设定或为 0：与不选包的缺省（不承诺）相同")
	}
}

// 工程机电包的分类骨架必须与 cattemplate.Default() 逐项相同（名称 + 排序）。
//
// 两处各写一份名单迟早漂移：演示租户从行业包取骨架、不选包的新企业走 cattemplate，
// 同一家客户在这两条路径看到的本该是同一套八类。改一边不改另一边，这条就红。
func TestEngineeringPackCategoriesMatchTemplate(t *testing.T) {
	p, err := industrypack.Get("engineering-electrical")
	if err != nil {
		t.Fatalf("工程机电包应存在：%v", err)
	}
	want := cattemplate.Default()
	if len(want) == 0 || len(p.Categories) == 0 {
		t.Fatal("量尺为空：分类模板或包分类没有内容")
	}
	if len(p.Categories) != len(want) {
		t.Fatalf("工程机电包分类 %d 条，cattemplate 模板 %d 条，应逐项一致", len(p.Categories), len(want))
	}
	for i, c := range p.Categories {
		if c.Name != want[i].Name || c.Sort != want[i].Sort {
			t.Errorf("第 %d 类不一致：包=%q(sort %d) 模板=%q(sort %d)", i+1, c.Name, c.Sort, want[i].Name, want[i].Sort)
		}
	}
}
