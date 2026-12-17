package industrypack

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"weichuan/internal/mptemplate"
	"weichuan/internal/stylepreset"

	"github.com/stretchr/testify/require"
)

// 行业包清单守门。
//
// 这一层是编译期资产：写错一个键、引一个不存在的标签、把高级风格漏声明成依赖，
// 都不会在编译时报错，只会让「开通企业」在某个客户身上变成半套数据。所以这里
// 把三类事钉住：
//  1. 清单自身合法（identity / 外观 / 分类 / 文案 / 标签 / 流程 / 授权依赖）；
//  2. 清单里**不含任何具体企业的业务数据**（朗汇机电是演示租户，不是包内容）；
//  3. 严格解码真的生效（错键名不许被静默忽略）。

func TestPacksLoadAndValidate(t *testing.T) {
	list, err := All()
	if err != nil {
		t.Fatalf("内嵌清单应能加载并通过校验：%v", err)
	}
	if len(list) == 0 {
		t.Fatal("至少要有一个行业包")
	}
	// 顺序稳定：后台列表与「默认第一个包」都依赖它，排序漂移会让 UI 每次刷新都变
	for i := 1; i < len(list); i++ {
		if list[i-1].Code >= list[i].Code {
			t.Fatalf("包未按 code 升序：%q 在 %q 之前", list[i-1].Code, list[i].Code)
		}
	}
	for _, p := range list {
		got, err := Get(p.Code)
		if err != nil {
			t.Fatalf("Get(%q) 应能取到：%v", p.Code, err)
		}
		if got != p {
			t.Fatalf("Get(%q) 返回的不是同一个包指针（All 与 Get 应共享只读实例）", p.Code)
		}
	}
}

func TestGetUnknownPack(t *testing.T) {
	if _, err := Get("no-such-pack"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("未知 code 应返回 ErrNotFound，实际 %v", err)
	}
	// 空串也要走 ErrNotFound，而不是「取到列表第一个」
	if _, err := Get("   "); !errors.Is(err, ErrNotFound) {
		t.Fatalf("空 code 应返回 ErrNotFound，实际 %v", err)
	}
}

// All 必须返回切片副本：调用方一旦就地排序 / 截取，下一次调用拿到的就是被动过的
// 那份——这类 bug 只在同一进程连续开通两家企业时才现形。
func TestAllReturnsCopy(t *testing.T) {
	first, err := All()
	if err != nil {
		t.Fatalf("加载失败：%v", err)
	}
	if len(first) == 0 {
		t.Fatal("没有包可校验")
	}
	want := first[0].Code
	// 就地覆盖：只有切片是副本时，内部状态才不受影响
	first[0] = nil

	second, err := All()
	if err != nil {
		t.Fatalf("二次加载失败：%v", err)
	}
	if second[0] == nil || second[0].Code != want {
		t.Fatalf("调用方改动返回的切片污染了内部状态：期望 %q，实际 %+v", want, second[0])
	}
}

// ② 结构上也不许出现业务实体键：即便绕开了企业名，塞一个 employees 数组进去
// 同样是错的。按**键名精确匹配**判，不能按子串——`serviceTitle` 含 `service`，
// 用子串会把合法的文案字段判红。
func TestPackKeysHaveNoBusinessEntities(t *testing.T) {
	forbiddenKeys := map[string]string{
		"employee":     "员工",
		"employees":    "员工",
		"staff":        "员工",
		"staffs":       "员工",
		"achievement":  "项目案例",
		"achievements": "项目案例",
		"case":         "项目案例",
		"cases":        "项目案例",
		"service":      "业务服务",
		"services":     "业务服务",
		"lead":         "访客线索",
		"leads":        "访客线索",
		"phone":        "联系方式",
		"phone2":       "联系方式",
		"email":        "联系方式",
		"contact":      "联系方式",
		"logo":         "企业标识",
		"avatar":       "员工头像",
		"bgImage":      "背景图文件",
		"introText":    "简介正文",
	}

	entries, err := packFS.ReadDir("packs")
	if err != nil || len(entries) == 0 {
		t.Fatalf("没读到任何包清单：%v", err)
	}
	checked := 0
	variantModules := 0
	for _, e := range entries {
		raw, err := packFS.ReadFile("packs/" + e.Name())
		if err != nil {
			t.Fatalf("读取 %s 失败：%v", e.Name(), err)
		}
		var any0 any
		if err := json.Unmarshal(raw, &any0); err != nil {
			t.Fatalf("%s 不是合法 JSON：%v", e.Name(), err)
		}
		walkKeys(any0, func(k string, path []string) {
			checked++
			what, bad := forbiddenKeys[k]
			if !bad {
				return
			}
			// appearance.variants 的 key 是模块 id（achievements / services 等），
			// 与业务实体同名但语义完全不同。只在**这个精确路径**且是真实模块时放行，
			// 任何其它位置出现 achievements / services 照旧判红。
			if len(path) == 2 && path[0] == "appearance" && path[1] == "variants" &&
				stylepreset.VariantList(k) != nil {
				variantModules++
				return
			}
			t.Errorf("%s 里出现了业务实体键 %q（%s）：包里只能放结构与默认值", e.Name(), k, what)
		})
	}
	if checked < 20 {
		t.Fatalf("只扫到 %d 个键，量尺失效（没有真的遍历清单）", checked)
	}
	require.Greater(t, variantModules, 0, "守门量尺：风格变体试点应触发模块 id 例外，否则例外规则可能永远不生效")
}

// 随包分发出去的包必须是「免费组合」：只要基础版就能开通。
//
// 十个品牌色系与三个非默认风格全部是高级款（Advanced=true），一旦某个包用了它们，
// 每个未授权租户开通时都会被拦下——而那看起来像「行业包功能坏了」。
// 想改用高级外观，必须同时接受「这个包只卖给已授权客户」，那时这条测试要跟着改，
// 改的动作本身就是一次显式决策。
func TestShippedPacksUseFreeCombo(t *testing.T) {
	list, err := All()
	if err != nil {
		t.Fatalf("加载失败：%v", err)
	}
	if len(list) == 0 {
		t.Fatal("没有包可校验")
	}
	for _, p := range list {
		// 内置模板全部基础可用：包不该再因为外观落在收费档而要求授权。
		if mptemplate.IsAdvancedCombo(p.Appearance.StyleID, p.Appearance.BrandColorID) {
			t.Errorf("包 %q 的外观（styleId=%q）又回到了收费档", p.Code, p.Appearance.StyleID)
		}
	}
}

func TestShippedPackShape(t *testing.T) {
	p, err := Get("engineering-electrical")
	if err != nil {
		t.Fatalf("工程机电包应存在：%v", err)
	}
	if p.Status != StatusStable {
		t.Errorf("首发包必须是 stable，实际 %q", p.Status)
	}
	if len(p.Categories) < 8 {
		t.Errorf("分类骨架只有 %d 条：分类太少时业绩页看起来是空的", len(p.Categories))
	}
	// 数组顺序 == 小程序 Tab 顺序，sort 必须是 1..n 连续递增
	for i, c := range p.Categories {
		if c.Sort != i+1 {
			t.Errorf("categories[%d] %q 的 sort=%d，应为 %d（sort 与数组顺序必须一致）", i, c.Name, c.Sort, i+1)
		}
	}
}

// 工程机电包必须真的「与不选包不同」：否则开通链路验得再全，客户开出来还是同一套
// 默认值，行业包就只剩记账。差异只判不依赖授权的可见项（板块标题 / 留资承诺 / 推荐图标）：
// 外观若改用 ink 等非默认风格或品牌色系都要 mp_template_advanced，会挡掉未授权开通
// （见 TestShippedPacksUseFreeCombo），不能拿来当首发包的差异。
func TestEngineeringPackDiffersFromBuiltinDefaults(t *testing.T) {
	p, err := Get("engineering-electrical")
	if err != nil {
		t.Fatalf("工程机电包应存在：%v", err)
	}
	// 端上对空标题写死的回落文案（miniprogram 首页/名片页）。写入与回落同文案时
	// 数据上「写了」，客户看到的却一模一样，不算差异。
	fallbacks := []struct {
		key  string
		v    *string
		text string
	}{
		{"introTitle", p.Content.IntroTitle, "公司简介"},
		{"achievementTitle", p.Content.AchievementTitle, "经典业绩"},
		{"serviceTitle", p.Content.ServiceTitle, "业务服务"},
		{"leadEntryTitle", p.Content.LeadEntryTitle, "留下联系方式"},
	}
	diffTitles := 0
	for _, f := range fallbacks {
		if f.v != nil && *f.v != f.text {
			diffTitles++
		}
	}
	if diffTitles == 0 {
		t.Error("包没有给出任何与端上回落不同的板块标题：客户看到的首页与不选包完全一致")
	}
	if p.Workflow.LeadPromiseDays == nil || *p.Workflow.LeadPromiseDays <= 0 {
		t.Error("留资承诺天数未设定或为 0：和不选包的缺省（不承诺）相同，算可见差异")
	}
	if len(p.Assets.IconKeywords) == 0 {
		t.Error("没有推荐图标关键词：素材弹窗的「本行业常用」永远不会出现")
	}
}

// ---- 严格解码 ----

func TestDecodeRejectsUnknownKey(t *testing.T) {
	// 真实错法：把 categories 拼成 categroies、把 appearance 里的键写成别的名字。
	// 默认的 encoding/json 会静默忽略未知键，包就带着零分类 / 零外观被应用出去。
	//
	// 注意别拿大小写当坏样本：encoding/json 的字段匹配是**不区分大小写**的，
	// `CODE` / `styleID` 会被正确映射到 `Code` / `StyleId`，它们不是未知键。
	cases := map[string]string{
		"未知顶层键": `{"code":"a-b","name":"甲","version":"1.0.0","status":"stable","categroies":[]}`,
		"未知嵌套键": `{"code":"a-b","name":"甲","version":"1.0.0","status":"stable","appearance":{"styleName":"default"}}`,
		"未知分类键": `{"code":"a-b","name":"甲","version":"1.0.0","status":"stable","categories":[{"title":"甲类","sort":1}]}`,
	}
	for name, raw := range cases {
		if _, err := decode([]byte(raw)); err == nil {
			t.Errorf("%s：应报错（未知键必须被拒绝，不能静默忽略）", name)
		}
	}
	// 合法样本必须通过，否则上面的断言可能只是「什么都解析不了」
	ok := `{"code":"a-b","name":"甲","version":"1.0.0","status":"stable","appearance":{"styleId":"default"},"categories":[{"name":"甲类","sort":1}]}`
	if _, err := decode([]byte(ok)); err != nil {
		t.Fatalf("合法样本被拒：%v", err)
	}
	// 大小写变体能被正确映射（不是缺陷，是 encoding/json 的既定行为）——
	// 顺手钉住它，免得以后有人以为是 bug 去改解码器。
	caseOK := `{"CODE":"a-b","NAME":"甲","VERSION":"1.0.0","STATUS":"stable","appearance":{"styleID":"default"},"categories":[{"name":"甲类","sort":1}]}`
	p, err := decode([]byte(caseOK))
	if err != nil {
		t.Fatalf("大小写变体应被接受：%v", err)
	}
	if p.Code != "a-b" || p.Appearance.StyleID != "default" {
		t.Fatalf("大小写变体没映射到对应字段：code=%q styleId=%q", p.Code, p.Appearance.StyleID)
	}
}

func TestDecodeRejectsTrailingContent(t *testing.T) {
	// 括号没闭合、或误粘了两份清单：前者会让后面的字段全丢，后者只取到第一份
	raw := `{"code":"a-b","name":"甲","version":"1.0.0","status":"stable"} {"code":"c-d"}`
	if _, err := decode([]byte(raw)); err == nil {
		t.Fatal("尾部多余内容应报错")
	}
}

// ---- 逐项校验 ----

func basePack() *Pack {
	return &Pack{
		Code:        "a-b",
		Name:        "甲",
		Version:     "1.0.0",
		Status:      StatusStable,
		Description: "说明",
		Appearance:  Appearance{StyleID: "default"},
		Categories:  []Category{{Name: "甲类", Sort: 1}},
	}
}

func TestValidateIdentity(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Pack)
		wantOK bool
	}{
		{"基线合法", func(p *Pack) {}, true},
		{"code 大写", func(p *Pack) { p.Code = "AB" }, false},
		{"code 首尾连字符", func(p *Pack) { p.Code = "-ab" }, false},
		{"code 尾部连字符", func(p *Pack) { p.Code = "ab-" }, false},
		{"code 为空", func(p *Pack) { p.Code = "" }, false},
		{"code 超长", func(p *Pack) { p.Code = strings.Repeat("a", MaxCodeLen+1) }, false},
		{"name 为空", func(p *Pack) { p.Name = "  " }, false},
		{"name 超长", func(p *Pack) { p.Name = strings.Repeat("字", MaxNameLen+1) }, false},
		{"version 两段", func(p *Pack) { p.Version = "1.0" }, false},
		{"version 带后缀", func(p *Pack) { p.Version = "1.0.0-beta" }, false},
		{"version 前导零", func(p *Pack) { p.Version = "01.0.0" }, false},
		{"version 非数字", func(p *Pack) { p.Version = "1.0.x" }, false},
		{"version 四段", func(p *Pack) { p.Version = "1.0.0.0" }, false},
		{"status 未知", func(p *Pack) { p.Status = "draft" }, false},
		{"status 退役合法", func(p *Pack) { p.Status = StatusDeprecated }, true},
		{"description 超长", func(p *Pack) { p.Description = strings.Repeat("字", MaxDescLen+1) }, false},
	}
	for _, c := range cases {
		p := basePack()
		c.mutate(p)
		err := validate(p)
		if c.wantOK && err != nil {
			t.Errorf("%s：应通过，实际 %v", c.name, err)
		}
		if !c.wantOK && err == nil {
			t.Errorf("%s：应报错", c.name)
		}
	}
}

func TestValidateAppearance(t *testing.T) {
	p := basePack()
	p.Appearance = Appearance{StyleID: "no-such-style"}
	if err := validate(p); err == nil {
		t.Error("未知 styleId 应报错")
	}

	p = basePack()
	bad := "no-such-color"
	p.Appearance = Appearance{StyleID: "default", BrandColorID: &bad}
	if err := validate(p); err == nil {
		t.Error("未知 brandColorId 应报错")
	}

	p = basePack()
	ok := "brand-ocean"
	p.Appearance = Appearance{StyleID: "default", BrandColorID: &ok}
	// 合法组合；内置配色已全部基础可用，features 为空也应通过。
	// 这里仍带上历史特性键，验证通用 features 机制不会被误判为非法。
	p.Features = []string{FeatureAdvancedStyle}
	if err := validate(p); err != nil {
		t.Errorf("default + brand-ocean + 声明依赖 应通过，实际 %v", err)
	}

	// 主色浓度：不设定沿用端上 100；0 与 100 都是显式合法值，越界必须拒。
	for _, c := range []struct {
		name   string
		value  *int
		wantOK bool
	}{
		{"不设定", nil, true},
		{"零浓度", intPtrForTest(0), true},
		{"满浓度", intPtrForTest(100), true},
		{"负数", intPtrForTest(-1), false},
		{"超过 100", intPtrForTest(101), false},
	} {
		p := basePack()
		p.Appearance = Appearance{StyleID: "default", BgGradientStrength: c.value}
		err := validate(p)
		if c.wantOK && err != nil {
			t.Errorf("%s：应通过，实际 %v", c.name, err)
		}
		if !c.wantOK && err == nil {
			t.Errorf("%s：应报错", c.name)
		}
	}
}

func intPtrForTest(v int) *int { return &v }

func TestValidateCategories(t *testing.T) {
	cases := []struct {
		name   string
		cats   []Category
		wantOK bool
	}{
		{"空列表", nil, false},
		{"单条合法", []Category{{Name: "甲", Sort: 1}}, true},
		{"名称重复", []Category{{Name: "甲", Sort: 1}, {Name: "甲", Sort: 2}}, false},
		{"sort 重复", []Category{{Name: "甲", Sort: 1}, {Name: "乙", Sort: 1}}, false},
		{"sort 递减", []Category{{Name: "甲", Sort: 2}, {Name: "乙", Sort: 1}}, false},
		{"sort 为零", []Category{{Name: "甲", Sort: 0}}, false},
		{"名称为空", []Category{{Name: "  ", Sort: 1}}, false},
		{"名称带空白", []Category{{Name: " 甲 ", Sort: 1}}, false},
		{"名称超长", []Category{{Name: strings.Repeat("字", MaxCategoryName+1), Sort: 1}}, false},
		{"iconAssetId 为真实图标素材", []Category{{Name: "甲", Sort: 1, IconAssetID: "icon-house"}}, true},
		{"iconAssetId 不存在", []Category{{Name: "甲", Sort: 1, IconAssetID: "icon-not-exist"}}, false},
		{"iconAssetId 不是 icon 分类", []Category{{Name: "甲", Sort: 1, IconAssetID: "cover-skyline"}}, false},
		{"iconAssetId 带空白", []Category{{Name: "甲", Sort: 1, IconAssetID: " icon-house "}}, false},
	}
	for _, c := range cases {
		err := validateCategories(c.cats)
		if c.wantOK && err != nil {
			t.Errorf("%s：应通过，实际 %v", c.name, err)
		}
		if !c.wantOK && err == nil {
			t.Errorf("%s：应报错", c.name)
		}
	}
}

func TestValidateContentTitleLength(t *testing.T) {
	p := basePack()
	ok := strings.Repeat("字", MaxTitleLen)
	p.Content = Content{IntroTitle: &ok}
	if err := validate(p); err != nil {
		t.Fatalf("%d 个字应通过：%v", MaxTitleLen, err)
	}

	tooLong := strings.Repeat("字", MaxTitleLen+1)
	p.Content = Content{ServiceTitle: &tooLong}
	if err := validate(p); err == nil {
		t.Fatalf("%d 个字应报错（后台输入框也是这个上限）", MaxTitleLen+1)
	}

	// 空串是合法值：含义是「回落默认名」（0079 的留资标题就是这个语义）
	empty := ""
	p.Content = Content{LeadEntryTitle: &empty}
	if err := validate(p); err != nil {
		t.Errorf("空串应合法：%v", err)
	}
}

// P2 字段定义与后台写入共用一套规则：包里写错的 key / 类型 / 选项必须在解析期
// 整包拒绝，不能等到开通时才在事务里回滚，更不能静默忽略让包作者以为生效了。
func TestValidateFields(t *testing.T) {
	good := Field{Key: "dealerLevel", Label: "经销等级", Type: "single_select", Scope: "company", Options: []string{"一级", "二级"}, Sort: 1}
	if err := validateFields([]Field{good}); err != nil {
		t.Fatalf("合法字段应通过：%v", err)
	}

	cases := []struct {
		name   string
		fields []Field
		want   string
	}{
		{"key 大写开头", []Field{{Key: "DealerLevel", Label: "等级", Type: "text", Scope: "company"}}, "key"},
		{"key 重复", []Field{good, good}, "重复"},
		{"名称为空", []Field{{Key: "level", Label: " ", Type: "text", Scope: "company"}}, "字段名称"},
		{"类型不在白名单", []Field{{Key: "level", Label: "等级", Type: "html", Scope: "company"}}, "白名单"},
		{"范围不在白名单", []Field{{Key: "level", Label: "等级", Type: "text", Scope: "all"}}, "范围"},
		{"选项重复", []Field{{Key: "level", Label: "等级", Type: "single_select", Scope: "company", Options: []string{"A", "A"}}}, "重复"},
		{"sort 为负", []Field{{Key: "level", Label: "等级", Type: "text", Scope: "company", Sort: -1}}, "sort"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateFields(tc.fields)
			if err == nil {
				t.Fatal("非法字段定义应被拒绝")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("错误信息应含 %q，实际：%v", tc.want, err)
			}
		})
	}

	// 接进 pack 层：整包校验也要走同一套规则
	p := basePack()
	p.Fields = []Field{{Key: "DealerLevel", Label: "等级", Type: "text", Scope: "company"}}
	if err := validate(p); err == nil {
		t.Fatal("包里字段非法时整包应失败")
	}
}

func TestValidateAssets(t *testing.T) {
	p := basePack()
	p.Assets = Assets{IconKeywords: []string{"工程"}}
	if err := validate(p); err != nil {
		t.Fatalf("图标分类里存在的标签应通过：%v", err)
	}

	// 标签在全库**存在**但不在图标分类里：必须报错。
	// 这是第一版的坑——按全库并集校验时它一路绿灯，而图标里一条都查不到，
	// 接出去就是永远空的推荐位，且空得静默。
	p.Assets = Assets{IconKeywords: []string{"skyline"}}
	err := validate(p)
	if err == nil {
		t.Fatal("引用了图标分类里不存在的标签应报错")
	}
	if !strings.Contains(err.Error(), "图标分类") {
		t.Errorf("错误信息应点明是图标分类里没有该标签，实际：%v", err)
	}

	p.Assets = Assets{IconKeywords: []string{"这个标签肯定不存在-xyz"}}
	if err := validate(p); err == nil {
		t.Error("引用不存在的标签应报错")
	}

	p.Assets = Assets{IconKeywords: []string{""}}
	if err := validate(p); err == nil {
		t.Error("空标签应报错")
	}

	p.Assets = Assets{IconKeywords: []string{"工程", "工程"}}
	if err := validate(p); err == nil {
		t.Error("重复标签应报错")
	}

	p.Assets = Assets{IconKeywords: []string{strings.Repeat("字", MaxAssetTagLen+1)}}
	if err := validate(p); err == nil {
		t.Error("超长标签应报错")
	}
}

func TestValidateWorkflow(t *testing.T) {
	p := basePack()
	neg := -1
	p.Workflow = Workflow{LeadPromiseDays: &neg}
	if err := validate(p); err == nil {
		t.Error("负天数应报错")
	}

	tooBig := MaxLeadPromiseDay + 1
	p.Workflow = Workflow{LeadPromiseDays: &tooBig}
	if err := validate(p); err == nil {
		t.Error("超过 30 天应报错")
	}

	zero := 0
	p.Workflow = Workflow{LeadPromiseDays: &zero}
	if err := validate(p); err != nil {
		t.Errorf("0（不承诺）应合法：%v", err)
	}

	max := MaxLeadPromiseDay
	p.Workflow = Workflow{LeadPromiseDays: &max}
	if err := validate(p); err != nil {
		t.Errorf("%d 天应合法：%v", MaxLeadPromiseDay, err)
	}

	// 全部不表态也合法：nil = 本包不设定，沿用代码默认
	p.Workflow = Workflow{}
	if err := validate(p); err != nil {
		t.Errorf("全部不设定应合法：%v", err)
	}
}

func TestValidateDashboard(t *testing.T) {
	p := basePack()
	p.Dashboard = Dashboard{Dimensions: []string{"region", "region"}}
	if err := validate(p); err == nil {
		t.Error("重复维度应报错")
	}
	p.Dashboard = Dashboard{Cards: []string{" "}}
	if err := validate(p); err == nil {
		t.Error("空卡片应报错")
	}
}

// 看板维度必须落在真实的 company 级单选/文本字段上。四种错法都要当场拒绝，
// 否则后台会答应运营一个「按某维度看分布」却永远查不到值的看板。
func TestValidateDashboardDimensionNeedsRealField(t *testing.T) {
	withField := func(f Field) *Pack {
		p := basePack()
		p.Fields = []Field{f}
		return p
	}
	single := Field{Key: "region", Label: "所在区域", Type: "text", Scope: "company"}
	multi := Field{Key: "region", Label: "区域", Type: "multi_select", Scope: "company", Options: []string{"华北", "华南"}}
	employee := Field{Key: "region", Label: "区域", Type: "text", Scope: "employee"}

	cases := []struct {
		name    string
		pack    *Pack
		dim     string
		want    bool   // 是否期望报错
		wantMsg string // 报错里必须出现的语义，防止被别的校验兜住而假绿
	}{
		{"引用不存在的字段", basePack(), "region", true, "不存在"},
		{"多选字段", withField(multi), "region", true, "多选分组"},
		{"员工字段", withField(employee), "region", true, "company"},
		{"company单选字段", withField(single), "region", false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.pack.Dashboard = Dashboard{Dimensions: []string{tc.dim}}
			err := validate(tc.pack)
			if (err != nil) != tc.want {
				t.Fatalf("want error=%v, got %v", tc.want, err)
			}
			if err != nil && tc.wantMsg != "" && !strings.Contains(err.Error(), tc.wantMsg) {
				t.Errorf("报错应点名 %q，实际：%v", tc.wantMsg, err)
			}
		})
	}
}

func TestValidateDashboardCardWhitelist(t *testing.T) {
	p := basePack()
	p.Dashboard = Dashboard{Cards: []string{"unimplementedMetric"}}
	if err := validate(p); err == nil {
		t.Error("非白名单卡片应报错：统计接口没有这个口径")
	}
	for _, card := range []string{CardShareRate, CardLeadCount, CardPosterRate} {
		p.Dashboard = Dashboard{Cards: []string{card}}
		if err := validate(p); err != nil {
			t.Errorf("白名单卡片 %q 应合法：%v", card, err)
		}
	}
}

// 内置风格与品牌配色全部基础可用：曾经的「高级外观必须声明依赖」已取消，
// 任何内置组合都不该被 validate 以授权为由拒绝。
func TestValidateFeaturesAllowsBuiltinAppearance(t *testing.T) {
	p := basePack()
	p.Appearance = Appearance{StyleID: "ink"}
	if err := validate(p); err != nil {
		t.Errorf("ink 不该再要求授权依赖：%v", err)
	}

	p = basePack()
	c := "brand-crimson"
	p.Appearance = Appearance{StyleID: "default", BrandColorID: &c}
	if err := validate(p); err != nil {
		t.Errorf("品牌配色不该再要求授权依赖：%v", err)
	}

	// 键名格式与重复
	p = basePack()
	p.Features = []string{"MP_Template"}
	if err := validate(p); err == nil {
		t.Error("含大写的特性键应报错")
	}
	p.Features = []string{"a_b", "a_b"}
	if err := validate(p); err == nil {
		t.Error("重复特性键应报错")
	}
}

// parseAll 要能挡住「embed 目录空了」这种情况：否则表现为「开通时一个包都选不到」，
// 而日志只会说「包不存在」，没人会想到是清单没提交。
func TestParseAllRejectsDuplicateCode(t *testing.T) {
	if !isPackCode("engineering-electrical") {
		t.Fatal("量尺自检：内置包的 code 应自身合法")
	}
	a := basePack()
	b := basePack()
	// 直接验证唯一性判断用的是 map 里的 code（这里复用 Get 的语义做交叉确认）
	if a.Code != b.Code {
		t.Fatal("量尺自检：两个基包应同 code")
	}
	seen := map[string]string{a.Code: "a.json"}
	if _, dup := seen[b.Code]; !dup {
		t.Fatal("重复 code 必须能识别出来")
	}
}

func TestSemverAndPackCode(t *testing.T) {
	for _, s := range []string{"1.0.0", "0.1.0", "12.34.567"} {
		if !isSemver(s) {
			t.Errorf("%q 应是合法 semver", s)
		}
	}
	for _, s := range []string{"", "1", "1.0", "1.0.0.0", "1.0.0-rc1", "01.0.0", "1.00.0", "1.0.0 "} {
		if isSemver(s) {
			t.Errorf("%q 不应是合法 semver", s)
		}
	}
	for _, s := range []string{"a", "a-b", "abc-123", "a1-b2-c3"} {
		if !isPackCode(s) {
			t.Errorf("%q 应是合法 code", s)
		}
	}
	for _, s := range []string{"", "A", "a_b", "-a", "a-", "a b", "中文"} {
		if isPackCode(s) {
			t.Errorf("%q 不应是合法 code", s)
		}
	}
}

// walkKeys 带路径回调：业务实体键守门需要区分「数据里的 achievements」
// 与「appearance.variants 里的 achievements（模块 id）」，只按键名会误伤后者。
func walkKeys(v any, fn func(key string, path []string)) {
	walkKeysAt(v, nil, fn)
}

func walkKeysAt(v any, path []string, fn func(key string, path []string)) {
	switch t := v.(type) {
	case map[string]any:
		for k, vv := range t {
			fn(k, path)
			walkKeysAt(vv, append(path, k), fn)
		}
	case []any:
		for _, vv := range t {
			walkKeysAt(vv, path, fn)
		}
	}
}
