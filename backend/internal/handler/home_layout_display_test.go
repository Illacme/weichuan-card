package handler

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 0079：首页模块级开关、名片卡字段显隐、简介截断与留资入口标题，共十一项。
//
// 这批配置与 0072 / 0073 / 0075 / 0076 同属「小程序设置 → 名片页面样式」页签，
// 一次保存就把整页字段全量提交。它守四类静默故障：
//
//  1. 指针语义丢失：九个开关缺省都是 true。写入侧若把它们当成非指针 bool，
//     「只改 LOGO 档位」的那次保存会把它们全部写成 false——首页整块整块地消失，
//     后台开关看着也「正常」，只是客户配好的东西全没了。
//  2. 缺省值不等于现状：这批列的缺省必须逐项等于加配置前的实际行为
//     （显示 / 不截断 / 空标题）。偏一项，存量租户升级后就会莫名少一块内容。
//  3. 0 与空串被当成「未提交」：introClamp=0（不截断）和 leadEntryTitle=""
//     （用默认名）都是合法值，用零值判断「有没有提交」会让它们永远存不进去。
//  4. 只接 admin 漏 public：后台看着存了、小程序读不到，是最难查的一类错位。
func TestHomeLayoutDisplaySwitches(t *testing.T) {
	r, db := dbWriteEngine(t)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	adminGet := func() map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/home-layout", nil, tok)
		require.EqualValues(t, 0, body["code"], "后台回显失败：%v", body)
		data, ok := body["data"].(map[string]interface{})
		require.True(t, ok, "后台回显应带 data：%v", body)
		return data
	}
	publicGet := func() map[string]interface{} {
		t.Helper()
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/home-layout", nil))
		var body map[string]interface{}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.EqualValues(t, 0, body["code"], "公开配置失败：%v", body)
		return body
	}
	put := func(payload map[string]any) {
		t.Helper()
		_, body := c.do("PUT", "/api/admin/home-layout", payload, tok)
		require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	}

	// 九个开关的缺省与「关掉后能持久」都要逐项过，漏一项就是一个永远不会生效的开关。
	switches := []string{
		"showCompanyNameOnCard", "showCaseButton", "showProfileBlock",
		"showServiceBlock", "showMoreCases",
		"showContactPhone", "showContactLandline", "showContactEmail", "showContactAddress",
		"showCardCodeEntry", "showPosterCard",
	}

	t.Run("新租户缺省：九项显示、不截断、标题空串", func(t *testing.T) {
		d := adminGet()
		for _, k := range switches {
			require.Equal(t, true, d[k], "%s 缺省必须为 true：这批开关加之前这些内容就在，不能因多了开关就默认藏起来", k)
		}
		require.EqualValues(t, 0, d["introClamp"], "缺省不截断 = 加配置前的全文显示")
		require.Equal(t, "", d["leadEntryTitle"], "缺省空串 = 端上回落「留下联系方式」")

		// 公开接口必须逐项下发：漏一项，后台看着存了而小程序没变。
		pub := publicGet()
		for _, k := range switches {
			require.Equal(t, true, pub[k], "公开接口缺 %s，小程序端读不到就等于开关没接", k)
		}
		require.EqualValues(t, 0, pub["introClamp"])
		require.Equal(t, "", pub["leadEntryTitle"])
	})

	t.Run("只改 LOGO 档位不能把九个开关冲掉", func(t *testing.T) {
		// 客户先明确关掉两项
		put(map[string]any{"showProfileBlock": false, "showContactEmail": false, "showPosterCard": false})
		// 模拟「名片页面样式」页签里只提交 LOGO 档位的那次保存
		put(map[string]any{"logoSize": "large", "logoAlign": "right"})

		d := adminGet()
		require.Equal(t, false, d["showProfileBlock"], "未提交该字段时必须保持 false，不能被静默写回 true")
		require.Equal(t, false, d["showContactEmail"], "同上：部分更新不能把客户的关闭动作抹掉")
		require.Equal(t, false, d["showPosterCard"], "0108 海报卡片开关同样不能被局部保存冲回 true")
		require.Equal(t, false, publicGet()["showPosterCard"], "公开接口也必须保持关闭，否则小程序照旧显示")
		require.Equal(t, true, d["showContactPhone"], "其它项也不该被这次保存改动")
	})

	t.Run("LOGO 位置可选关闭（hidden）且能持久，公开接口同步下发", func(t *testing.T) {
		// 2026-12-28：LOGO 位置档新增 hidden = 关闭（右上角整块不渲染，含简称兜底）。
		// 不另加布尔列，与公司名 / 简介的 hidden 档同一形态；最怕的是写进去被归一成 center
		// 或只落库不下发，那样后台看着关了、小程序照旧显示。
		put(map[string]any{"logoAlign": "hidden"})
		require.Equal(t, "hidden", adminGet()["logoAlign"], "关闭档必须能存进去")
		require.Equal(t, "hidden", publicGet()["logoAlign"], "公开接口也要下发，小程序据此整块不渲染")
		// 再打开：选回任一位置档必须能恢复（hidden 不是单向不可逆的）
		put(map[string]any{"logoAlign": "right"})
		require.Equal(t, "right", adminGet()["logoAlign"], "从关闭改回靠右必须能恢复")
		require.Equal(t, "right", publicGet()["logoAlign"])
	})

	t.Run("关掉模块能持久，且公开接口跟着关", func(t *testing.T) {
		put(map[string]any{"showServiceBlock": false})
		require.Equal(t, false, adminGet()["showServiceBlock"], "关掉必须落库")
		require.Equal(t, false, publicGet()["showServiceBlock"], "公开接口也要跟着关，否则小程序照旧渲染整块")

		put(map[string]any{"logoSize": "small"})
		require.Equal(t, false, adminGet()["showServiceBlock"], "只改其它字段不能把模块重新打开")
	})

	t.Run("九个开关逐个能关能开", func(t *testing.T) {
		for _, k := range switches {
			put(map[string]any{k: false})
			require.Equal(t, false, adminGet()[k], "%s 关掉必须能存进去", k)
			put(map[string]any{k: true})
			require.Equal(t, true, adminGet()[k], "%s 再打开也必须能存进去", k)
		}
	})

	t.Run("introClamp 0 是合法值，越界钳到 0~8", func(t *testing.T) {
		put(map[string]any{"introClamp": 3})
		require.EqualValues(t, 3, adminGet()["introClamp"])

		// 0 = 关掉截断。若写入侧用「零值即未提交」判断，这一步会存不进去，
		// 客户怎么调都回不到全文显示。
		put(map[string]any{"introClamp": 0})
		require.EqualValues(t, 0, adminGet()["introClamp"], "0 必须能存进去")
		require.EqualValues(t, 0, publicGet()["introClamp"], "关掉截断后小程序不应再收到行数")

		// 999 行会变成 -webkit-line-clamp:999 → 简介被折成一行，看起来像内容丢了。
		put(map[string]any{"introClamp": 999})
		require.EqualValues(t, model.MaxIntroClamp, adminGet()["introClamp"], "越界必须钳到上限")
		put(map[string]any{"introClamp": -3})
		require.EqualValues(t, 0, adminGet()["introClamp"], "负数按不截断处理")
	})

	t.Run("leadEntryTitle 空串是合法值，超长按 rune 截断", func(t *testing.T) {
		put(map[string]any{"leadEntryTitle": "  聊聊您的项目  "})
		require.Equal(t, "聊聊您的项目", adminGet()["leadEntryTitle"], "写入侧要 trim")

		put(map[string]any{"leadEntryTitle": ""})
		require.Equal(t, "", adminGet()["leadEntryTitle"], "空串必须能存进去（= 回落默认名）")

		// 32 个汉字是完整字节的 96，按字节截会把最后一个字劈成乱码；
		// 按 rune 截断才不会出现半个汉字。
		long := strings.Repeat("需", 40)
		put(map[string]any{"leadEntryTitle": long})
		got := adminGet()["leadEntryTitle"].(string)
		require.Equal(t, strings.Repeat("需", 32), got, "必须按 rune 截 32 字，不能按字节")
	})

	t.Run("新建行也带缺省，不能落成「全关」", func(t *testing.T) {
		// 换一个从未保存过配置的租户：新建行分支若不显式写缺省，
		// 九个 bool 会落成 false，新客户的小程序首页从第一天就是残缺的。
		require.NoError(t, db.Create(&model.Company{
			ID: 2, Name: "第二家公司", ShortName: "第二家", Status: "enabled",
		}).Error)
		const cid2 = "2"
		_, body := c.do("PUT", "/api/admin/home-layout?companyId="+cid2,
			map[string]any{"logoSize": "small"}, tok)
		require.EqualValues(t, 0, body["code"], "新租户保存失败：%v", body)

		_, body = c.do("GET", "/api/admin/home-layout?companyId="+cid2, nil, tok)
		data, ok := body["data"].(map[string]interface{})
		require.True(t, ok)
		for _, k := range switches {
			require.Equal(t, true, data[k], "新建行必须显式落 true：%s", k)
		}
		require.EqualValues(t, 0, data["introClamp"])
		require.Equal(t, "", data["leadEntryTitle"])
	})
}
