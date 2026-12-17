package industrypack_test

// 行业包与演示租户 / 分类模板的对账守门。
//
// 为什么放在外部测试包：本文件要同时引用 industrypack 与 demoseed，而 demoseed
// 现在会 import industrypack 取包分类（演示租户按工程机电包落骨架）。Go 的包内
// 测试（package industrypack 的 _test.go）若再 import demoseed，就会构成
// industrypack(test) → demoseed → industrypack 的循环。

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"weichuan/internal/assets"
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

// 工程机电包的分类骨架是「建筑场景」8 类，与 cattemplate 的通用 8 类各自独立。
//
// 2026-12-17 起两处解绑：cattemplate 服务「不选包」的新企业（跨行业通用名），
// 工程包服务工程行业客户（居住住宅/政务办公…，且各有精准封面素材）。
// 两者用途不同，不再要求名单一致；这里钉住工程包仍是自己的建筑分类，
// 防止有人为了让两处「看起来一样」而把工程包误改成通用名、导致封面素材失配。
func TestEngineeringPackCategoriesStayIndustrySpecific(t *testing.T) {
	p, err := industrypack.Get("engineering-electrical")
	if err != nil {
		t.Fatalf("工程机电包应存在：%v", err)
	}
	want := []string{"居住住宅", "政务办公", "医院、学校", "商业、酒店", "公共交通", "生产制造", "仓储物流", "私人住宅"}
	if len(p.Categories) == 0 {
		t.Fatal("量尺为空：工程包分类没有内容")
	}
	if len(p.Categories) != len(want) {
		t.Fatalf("工程机电包分类 %d 条，应为行业专属的 %d 条", len(p.Categories), len(want))
	}
	for i, c := range p.Categories {
		if c.Name != want[i] || c.Sort != i+1 {
			t.Errorf("第 %d 类不符：包=%q(sort %d)，应为 %q(sort %d)", i+1, c.Name, c.Sort, want[i], i+1)
		}
	}
	// 通用模板的 8 个名字不应混进工程包——两处职责不同。
	for _, generic := range cattemplate.Default() {
		for _, c := range p.Categories {
			if c.Name == generic.Name {
				t.Errorf("工程包不应混入通用模板分类 %q", generic.Name)
			}
		}
	}
}

// TestExpandedPacksShape 第二批内置包（教育培训 / 医疗健康 / 房产中介 / 汽车服务 /
// 生活服务）的骨架守门：分类、字段、看板、文案、素材关键词必须与设计一致，
// 且每个包都给出与端上回落不同的可见差异，不能是既有包的换名复制品。
//
// 通用守门（维度落字段 / 标签存在性 / 免费组合 / 无演示租户字样）已自动覆盖全部包；
// 这里钉住的是「扩展包各自到底是哪套行业骨架」，避免改包时只改一半。
func TestExpandedPacksShape(t *testing.T) {
	cases := []struct {
		code       string
		name       string
		categories []string
		fields     []string
		dimensions []string
		cards      []string
		icons      []string
		cover      []string
		poster     []string
	}{
		{
			code: "education-training", name: "教育培训",
			categories: []string{"课程体系", "师资团队", "学员风采", "招生动态"},
			fields:     []string{"region", "courseType", "classMode"},
			dimensions: []string{"region", "courseType"},
			cards:      []string{"shareRate", "leadCount"},
			icons:      []string{"教育", "培训", "校园", "授课"},
			cover:      []string{"专业", "科技"},
			poster:     []string{"营销", "活力"},
		},
		{
			code: "medical-health", name: "医疗健康",
			categories: []string{"诊疗科室", "专家团队", "特色诊疗", "康复案例", "设备环境"},
			fields:     []string{"region", "department", "institutionType"},
			dimensions: []string{"region", "department"},
			cards:      []string{"shareRate", "leadCount"},
			icons:      []string{"医疗", "卫生", "护理", "检测"},
			cover:      []string{"民生", "健康"},
			poster:     []string{"民生", "健康"},
		},
		{
			code: "real-estate-agency", name: "房产中介",
			categories: []string{"二手房源", "新房楼盘", "租赁房源", "成交案例"},
			fields:     []string{"region", "propertyType", "propertyArea"},
			dimensions: []string{"region", "propertyType"},
			cards:      []string{"shareRate", "posterRate"},
			icons:      []string{"住宅", "商铺", "写字楼", "签约"},
			cover:      []string{"高端", "尊贵"},
			poster:     []string{"高端", "尊贵"},
		},
		{
			code: "auto-service", name: "汽车服务",
			categories: []string{"整车销售", "维修保养", "美容改装", "道路救援", "客户案例"},
			fields:     []string{"region", "serviceType", "mainBrand"},
			dimensions: []string{"region", "serviceType"},
			cards:      []string{"shareRate", "leadCount"},
			icons:      []string{"汽车", "车行", "维修", "保养"},
			cover:      []string{"营销", "活力"},
			poster:     []string{"营销", "活力"},
		},
		{
			code: "life-service", name: "生活服务",
			categories: []string{"家庭保洁", "维修安装", "清洗养护", "搬家收纳"},
			fields:     []string{"region", "serviceType", "serviceMode"},
			dimensions: []string{"region", "serviceType"},
			cards:      []string{"shareRate", "leadCount"},
			icons:      []string{"上门", "保洁", "维修", "养护"},
			cover:      []string{"生活", "美学"},
			poster:     []string{"生活", "美学"},
		},
	}
	fallbacks := map[string]string{
		"introTitle":       "公司简介",
		"achievementTitle": "经典业绩",
		"serviceTitle":     "业务服务",
		"leadEntryTitle":   "留下联系方式",
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			p, err := industrypack.Get(tc.code)
			if err != nil {
				t.Fatalf("扩展包 %s 应存在：%v", tc.code, err)
			}
			if p.Status != industrypack.StatusStable {
				t.Errorf("状态应为 stable，实际 %q", p.Status)
			}
			if p.Name != tc.name {
				t.Errorf("包名应为 %q，实际 %q", tc.name, p.Name)
			}
			catNames := make([]string, 0, len(p.Categories))
			for i, c := range p.Categories {
				catNames = append(catNames, c.Name)
				if c.Sort != i+1 {
					t.Errorf("categories[%d] %q 的 sort=%d，应为 %d", i, c.Name, c.Sort, i+1)
				}
			}
			if !reflect.DeepEqual(catNames, tc.categories) {
				t.Errorf("分类骨架=%v，应为 %v", catNames, tc.categories)
			}
			fieldKeys := make([]string, 0, len(p.Fields))
			for _, f := range p.Fields {
				fieldKeys = append(fieldKeys, f.Key)
			}
			if !reflect.DeepEqual(fieldKeys, tc.fields) {
				t.Errorf("字段 keys=%v，应为 %v", fieldKeys, tc.fields)
			}
			if !reflect.DeepEqual(p.Dashboard.Dimensions, tc.dimensions) {
				t.Errorf("看板维度=%v，应为 %v", p.Dashboard.Dimensions, tc.dimensions)
			}
			if !reflect.DeepEqual(p.Dashboard.Cards, tc.cards) {
				t.Errorf("看板卡片=%v，应为 %v", p.Dashboard.Cards, tc.cards)
			}
			if !reflect.DeepEqual(p.Assets.IconKeywords, tc.icons) {
				t.Errorf("图标关键词=%v，应为 %v", p.Assets.IconKeywords, tc.icons)
			}
			if !reflect.DeepEqual(p.Assets.CoverKeywords, tc.cover) {
				t.Errorf("封面关键词=%v，应为 %v", p.Assets.CoverKeywords, tc.cover)
			}
			if !reflect.DeepEqual(p.Assets.PosterKeywords, tc.poster) {
				t.Errorf("海报关键词=%v，应为 %v", p.Assets.PosterKeywords, tc.poster)
			}
			titles := map[string]*string{
				"introTitle":       p.Content.IntroTitle,
				"achievementTitle": p.Content.AchievementTitle,
				"serviceTitle":     p.Content.ServiceTitle,
				"leadEntryTitle":   p.Content.LeadEntryTitle,
			}
			for key, v := range titles {
				if v == nil {
					t.Errorf("content.%s 为 nil：不会覆盖端上回落文案", key)
					continue
				}
				if *v == fallbacks[key] {
					t.Errorf("content.%s=%q 与端上回落相同：选包后看不出差异", key, *v)
				}
			}
			if p.Workflow.ShowLeadEntry == nil || !*p.Workflow.ShowLeadEntry {
				t.Error("workflow.showLeadEntry 应明确开启留资入口")
			}
			if p.Workflow.LeadPromiseDays == nil || *p.Workflow.LeadPromiseDays <= 0 {
				t.Error("workflow.leadPromiseDays 应设定为大于 0 的承诺天数")
			}
		})
	}
}

// TestThirdBatchPacksShape 第三批新增包（物流快递 / IT科技 / 能源环保 / 安防消防）的骨架守门。
// 四个包是 1.0.0 全新发布、1.1.0 加行业外观、1.2.0 加主色浓度；骨架与素材关键词在此钉死，
// 防止后来改包只改一半；与端上回落标题必须不同，保证选包后首页看得出差异。
func TestThirdBatchPacksShape(t *testing.T) {
	cases := []struct {
		code, name, version, suffix string
		categories                  []string
		fields                      []string
		dimensions                  []string
		icons, cover, poster        []string
		variants                    map[string]string
	}{
		{
			code: "logistics-express", name: "物流快递", version: "1.2.0", suffix: "-gold",
			categories: []string{"仓储配送", "干线运输", "冷链冷藏", "集装箱货运", "装卸搬运"},
			fields:     []string{"region", "logisticsType", "serviceScope"},
			dimensions: []string{"region", "logisticsType"},
			icons:      []string{"物流", "配送", "仓储", "冷链"}, cover: []string{"科技", "光影流动"}, poster: []string{"简约清晰"},
			variants: map[string]string{"hero": "badge", "achievements": "grid"},
		},
		{
			code: "it-tech", name: "IT科技", version: "1.2.0", suffix: "-soft",
			categories: []string{"软件研发", "芯片半导体", "数据服务", "机房运维", "智能网络"},
			fields:     []string{"region", "techDomain", "serviceMode"},
			dimensions: []string{"region", "techDomain"},
			icons:      []string{"科技", "数据", "网络", "智能"}, cover: []string{"科技", "skyline"}, poster: []string{"科技"},
			variants: map[string]string{"hero": "sidebar", "services": "cards"},
		},
		{
			code: "energy-environment", name: "能源环保", version: "1.2.0", suffix: "-warm",
			categories: []string{"电力工程", "光伏太阳能", "风力发电", "水务水利", "环保节能"},
			fields:     []string{"region", "energyType", "projectScale"},
			dimensions: []string{"region", "energyType"},
			icons:      []string{"能源", "电力", "环保", "光伏"}, cover: []string{"温暖自然"}, poster: []string{"柔美清新"},
			variants: map[string]string{"hero": "portrait", "services": "list"},
		},
		{
			code: "security-fire", name: "安防消防", version: "1.2.0", suffix: "-soft",
			categories: []string{"视频监控", "消防设备", "应急警报", "门禁锁护", "安防保障"},
			fields:     []string{"region", "securityType", "serviceScene"},
			dimensions: []string{"region", "securityType"},
			icons:      []string{"安防", "消防", "监控", "防护"}, cover: []string{"高端", "专业"}, poster: []string{"高端"},
			variants: map[string]string{"profile": "split", "achievements": "grid"},
		},
	}
	fallbacks := map[string]string{
		"introTitle": "公司简介", "achievementTitle": "经典业绩",
		"serviceTitle": "业务服务", "leadEntryTitle": "留下联系方式",
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			p, err := industrypack.Get(tc.code)
			if err != nil {
				t.Fatalf("包 %s 应存在：%v", tc.code, err)
			}
			if p.Status != industrypack.StatusStable || p.Version != tc.version || p.Name != tc.name {
				t.Errorf("包状态/版本/名称不符：status=%q version=%q name=%q", p.Status, p.Version, p.Name)
			}
			catNames := make([]string, 0, len(p.Categories))
			for i, c := range p.Categories {
				catNames = append(catNames, c.Name)
				if c.Sort != i+1 {
					t.Errorf("categories[%d] %q 的 sort=%d，应为 %d", i, c.Name, c.Sort, i+1)
				}
				if !strings.HasSuffix(c.IconAssetID, tc.suffix) {
					t.Errorf("分类 %q 默认封面 %q 与包配色族 %q 不符", c.Name, c.IconAssetID, tc.suffix)
				}
			}
			if !reflect.DeepEqual(catNames, tc.categories) {
				t.Errorf("分类骨架=%v，应为 %v", catNames, tc.categories)
			}
			fieldKeys := make([]string, 0, len(p.Fields))
			for _, f := range p.Fields {
				fieldKeys = append(fieldKeys, f.Key)
			}
			if !reflect.DeepEqual(fieldKeys, tc.fields) {
				t.Errorf("字段 keys=%v，应为 %v", fieldKeys, tc.fields)
			}
			if !reflect.DeepEqual(p.Dashboard.Dimensions, tc.dimensions) {
				t.Errorf("看板维度=%v，应为 %v", p.Dashboard.Dimensions, tc.dimensions)
			}
			for _, card := range p.Dashboard.Cards {
				if !industrypack.ValidDashboardCard(card) {
					t.Errorf("看板卡片 %q 不在白名单", card)
				}
			}
			if !reflect.DeepEqual(p.Assets.IconKeywords, tc.icons) ||
				!reflect.DeepEqual(p.Assets.CoverKeywords, tc.cover) ||
				!reflect.DeepEqual(p.Assets.PosterKeywords, tc.poster) {
				t.Errorf("素材关键词不符：icon=%v cover=%v poster=%v", p.Assets.IconKeywords, p.Assets.CoverKeywords, p.Assets.PosterKeywords)
			}
			if !reflect.DeepEqual(map[string]string(p.Appearance.Variants), tc.variants) {
				t.Errorf("模块变体=%v，应为 %v", p.Appearance.Variants, tc.variants)
			}
			titles := map[string]*string{
				"introTitle": p.Content.IntroTitle, "achievementTitle": p.Content.AchievementTitle,
				"serviceTitle": p.Content.ServiceTitle, "leadEntryTitle": p.Content.LeadEntryTitle,
			}
			for key, v := range titles {
				if v == nil || *v == fallbacks[key] {
					t.Errorf("content.%s 为 nil 或与端上回落相同", key)
				}
			}
			if p.Workflow.ShowLeadEntry == nil || !*p.Workflow.ShowLeadEntry {
				t.Error("showLeadEntry 应明确开启")
			}
			if p.Workflow.LeadPromiseDays == nil || *p.Workflow.LeadPromiseDays <= 0 {
				t.Error("leadPromiseDays 应大于 0")
			}
		})
	}
}

// TestEveryPackCategoryDeclaresDefaultIcon：内置包每条分类都必须声明默认封面素材，
// 且必须是素材库内真实存在的 icon 分类素材。
//
// 行业包不再只是名称骨架：开通 / 首次绑定 / 换包 / 升级新建分类时会把该素材复制进
// 上传存储写成分类 Icon（见 handler.packCategoryDefaultIcon）。少了 iconAssetId 不会
// 报错，只会让新开通企业的业绩分类一排空封面；素材 ID 写错 / 写成 cover、poster
// 则会在包加载校验时被拒——这里遍历全部已发布包把「有没有配」也钉住，避免只靠
// 逐包手工检查。量尺下限防止遍历空转。
func TestEveryPackCategoryDeclaresDefaultIcon(t *testing.T) {
	list, err := industrypack.All()
	if err != nil {
		t.Fatalf("加载行业包失败：%v", err)
	}
	if len(list) < 8 {
		t.Fatalf("量尺不足：只加载了 %d 个包，应覆盖全部内置包", len(list))
	}
	checked := 0
	for _, p := range list {
		if len(p.Categories) == 0 {
			t.Errorf("包 %q 没有分类，守门会空转", p.Code)
			continue
		}
		for _, c := range p.Categories {
			checked++
			if c.IconAssetID == "" {
				t.Errorf("包 %q 分类 %q 未声明 iconAssetId：新开通企业该分类没有默认封面图", p.Code, c.Name)
				continue
			}
			item, err := assets.Find(c.IconAssetID)
			if err != nil {
				t.Errorf("包 %q 分类 %q 的 iconAssetId %q 在素材库中不存在：%v", p.Code, c.Name, c.IconAssetID, err)
				continue
			}
			if item.Category != "icon" {
				t.Errorf("包 %q 分类 %q 的 iconAssetId %q 属于 %q 分类，分类封面只能是 icon 素材",
					p.Code, c.Name, c.IconAssetID, item.Category)
			}
		}
	}
	if checked < 30 {
		t.Fatalf("只检查了 %d 条分类，量尺疑似失效", checked)
	}
}
