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
