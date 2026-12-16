package model

// 方言守门：layout_variants 是「string 存 JSON 文本」的列，gorm tag 必须是 type:text。
//
// 2026-12-16 真实 PG parity 抓出的坑：第 1 期误标 type:json，PG 的 AutoMigrate
// 会真建成 json 列，而本列缺省写空串 —— PG 的 json 类型不接受空串（SQLSTATE
// 22P02: invalid input syntax for type json），导致所有新建 home_layouts 行的
// flow 集体失败；SQLite 不区分类型、MySQL 走迁移脚本建成 TEXT，两边全绿把它
// 掩盖了。项目里 IndustryPackSnapshot / Backgrounds / Layout 等同类列一律
// type:text，只有始终写合法 JSON 数组的 Order / Album 才用 type:json。
//
// 这条测试零依赖、在常规 go test 里就跑，把方言坑挡在 CI 的 PG job 之前。

import (
	"reflect"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestHomeLayoutVariantsColumnIsText(t *testing.T) {
	typ := reflect.TypeOf(HomeLayout{})
	f, ok := typ.FieldByName("LayoutVariants")
	require.True(t, ok, "HomeLayout 必须有 LayoutVariants 字段")

	tag := f.Tag.Get("gorm")
	require.Contains(t, tag, "column:layout_variants")
	require.Contains(t, tag, "type:text",
		"layout_variants 必须用 type:text：PG 的 json 列拒绝空串，缺省写入会 22P02 失败")
	for _, banned := range []string{"type:json", "type:jsonb"} {
		require.False(t, strings.Contains(tag, banned),
			"不能把存空串的 JSON 文本列标成 %s（PG 方言会炸）", banned)
	}
}
