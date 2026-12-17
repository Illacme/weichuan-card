package cattemplate

import (
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/assets"
)

// TestDefaultReturnsCopy 钉住「Default() 返回副本」这个契约。
//
// 为什么值得单独测：调用方（开通企业、演示数据）会拿这些分类塞进 model 结构体，
// 顺手改 Sort 是很自然的事。如果 Default() 直接返回包级切片，第一次开通时改过的
// 排序会留在里面，第二次开通拿到的就是被改过的模板——这种 bug 只在「连续开通两家
// 企业」时现形，本地点一次永远正常。
func TestDefaultReturnsCopy(t *testing.T) {
	a := Default()
	if len(a) == 0 {
		t.Fatal("模板不应为空")
	}
	a[0].Name = "被改过的名字"
	a[0].Sort = 999

	b := Default()
	if b[0].Name == "被改过的名字" || b[0].Sort == 999 {
		t.Fatalf("Default() 返回了共享切片：第二次调用拿到了被改过的值 %+v", b[0])
	}
}

// TestDefaultSortIsSequential 排序必须是 1..N 且无重复。
//
// 开通企业时分类顺序直接决定客户在「经典业绩」页与小程序里看到的 Tab 次序；
// 手写排序最容易出的是「两条都是 3」——列表按 sort asc 排，并列时次序由数据库决定，
// 换台机器就换个顺序，且不报错。
func TestDefaultSortIsSequential(t *testing.T) {
	list := Default()
	seen := map[int]bool{}
	for i, c := range list {
		if c.Name == "" {
			t.Fatalf("第 %d 条分类名称为空", i)
		}
		if c.Sort != i+1 {
			t.Fatalf("第 %d 条 sort 应为 %d，实际 %d（%s）", i, i+1, c.Sort, c.Name)
		}
		if seen[c.Sort] {
			t.Fatalf("sort %d 重复", c.Sort)
		}
		seen[c.Sort] = true
	}
}

// TestDefaultCategoriesHaveCoverIcons 钉住通用 8 类每类都声明了默认封面素材。
//
// 行业包的每个分类都有封面（pack_default_icon_optimization_test 钉住），
// 不选包的通用 8 类不该是「纯文字占位」的二等公民——复用素材库现成的 clean 档
// icon，开通时由 seedCategoryTemplate 复制成企业自己的图。这里钉住 id 与素材可用性，
// 防止改名字时漏改 icon、或引用了不存在的素材导致一排裂图。
func TestDefaultCategoriesHaveCoverIcons(t *testing.T) {
	want := map[string]string{
		"代表案例": "icon-award",
		"核心业务": "icon-briefcase",
		"服务客户": "icon-heart-handshake",
		"团队实力": "icon-users",
		"资质荣誉": "icon-badge-check",
		"合作品牌": "icon-handshake",
		"服务网络": "icon-globe",
		"客户评价": "icon-star",
	}
	list := Default()
	require.Len(t, list, len(want))
	for _, c := range list {
		id, ok := want[c.Name]
		require.True(t, ok, "分类 %q 不在封面清单里", c.Name)
		require.Equal(t, id, c.IconAssetID, "分类 %q 的默认封面素材不对", c.Name)
		item, err := assets.Find(c.IconAssetID)
		require.NoError(t, err, "分类 %q 的封面素材 %q 不存在", c.Name, c.IconAssetID)
		require.Equal(t, "icon", item.Category, "分类 %q 的封面素材必须是 icon", c.Name)
	}
}

// TestDefaultNamesAreIndustryNeutral 钉住默认 8 类必须是「跨行业通用骨架」。
// 老名单是工程建筑场景（居住住宅/政务办公/医院学校…），90% 的非工程客户
// 开通后第一眼就觉得「这不是我的分类」。新名单按业务动作命名，任何行业
// 客户改名即可对号入座。数量仍为 8：default 风格 4 列网格恰好两行排满。
func TestDefaultNamesAreIndustryNeutral(t *testing.T) {
	want := []string{
		"代表案例", "核心业务", "服务客户", "团队实力",
		"资质荣誉", "合作品牌", "服务网络", "客户评价",
	}
	got := Default()
	require.Len(t, got, len(want), "默认分类数量应保持 8（default 风格 4 列两行）")
	for i, name := range want {
		require.Equal(t, name, got[i].Name, "第 %d 条默认分类名不符合通用名单", i+1)
	}
	// 老的建筑行业词不得回潮——它们属于工程机电行业包，不属于通用模板。
	forbidden := []string{"居住住宅", "政务办公", "医院、学校", "商业、酒店", "公共交通", "生产制造", "仓储物流", "私人住宅"}
	for _, c := range got {
		for _, old := range forbidden {
			require.NotEqual(t, old, c.Name, "默认分类不应再用建筑行业词 %q", old)
		}
	}
}
