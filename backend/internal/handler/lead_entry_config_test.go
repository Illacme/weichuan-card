package handler

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 0072：名片页「访客留资」两项配置——入口是否显示、对访客的时限承诺天数。
//
// 这两项都归「小程序设置 → 名片页面样式」页签，和背景图、LOGO 档位一起保存。
// 守两类静默故障：
//
//  1. 指针语义丢失：本页签的保存是「部分更新」，只改 LOGO 档位的那次请求若把
//     ShowLeadEntry 当成非指针 bool，会把客户开着的获客入口写成 false——
//     没有报错、后台开关看着也「正常」，只是名片页从此不再收线索。
//  2. 承诺天数原样上屏：这个数字会变成访客看到的「我会在 N 天内联系您」，
//     是企业的对外承诺。脏值 / 越界必须钳制，不能让 999 天跑到访客脸上。
func TestLeadEntryConfig(t *testing.T) {
	r, db := dbWriteEngine(t)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	// adminGet 读后台回显；publicGet 读小程序拿到的那一份（两条链路各写各的
	// 响应结构，漏接线时小程序端会是「配置存了但端上没变」）。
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

	t.Run("新租户缺省：显示入口 + 不承诺", func(t *testing.T) {
		d := adminGet()
		require.Equal(t, true, d["showLeadEntry"], "缺省必须显示：这是既有的获客入口，不能因多了个开关就默认关掉")
		require.EqualValues(t, 0, d["leadPromiseDays"], "缺省不承诺：不替企业许下它没答应的时限")

		pub := publicGet()
		require.Equal(t, true, pub["showLeadEntry"], "公开接口也要下发，否则小程序读不到、开关等于没接")
		require.EqualValues(t, 0, pub["leadPromiseDays"])
	})

	t.Run("只改 LOGO 档位不能把留资入口冲掉", func(t *testing.T) {
		// 客户先明确打开入口 + 承诺 3 天
		put(map[string]any{"showLeadEntry": true, "leadPromiseDays": 3})
		// 模拟「名片页面样式」页签只提交 LOGO 档位的那次保存
		put(map[string]any{"logoSize": "large", "logoAlign": "right"})

		d := adminGet()
		require.Equal(t, true, d["showLeadEntry"], "未提交该字段时必须保持原值，不能被静默写成 false")
		require.EqualValues(t, 3, d["leadPromiseDays"], "承诺天数同理：部分更新不能把它清零")
	})

	t.Run("关掉入口后能持久，且再保存其它字段不会自动打开", func(t *testing.T) {
		put(map[string]any{"showLeadEntry": false})
		require.Equal(t, false, adminGet()["showLeadEntry"], "关掉必须落库")
		require.Equal(t, false, publicGet()["showLeadEntry"], "公开接口也要跟着关，否则名片页照旧收线索")

		put(map[string]any{"logoSize": "small"})
		require.Equal(t, false, adminGet()["showLeadEntry"], "只改其它字段不能把入口重新打开")
	})

	t.Run("承诺天数 0 是合法值，不能被当成「未提交」", func(t *testing.T) {
		put(map[string]any{"leadPromiseDays": 5})
		require.EqualValues(t, 5, adminGet()["leadPromiseDays"])

		// 调到 0 = 关掉承诺。若写入侧用「零值即未提交」判断，这一步会存不进去，
		// 客户怎么点都关不掉——正是这个配置项最容易踩的坑。
		put(map[string]any{"leadPromiseDays": 0})
		require.EqualValues(t, 0, adminGet()["leadPromiseDays"], "0 必须能存进去")
		require.EqualValues(t, 0, publicGet()["leadPromiseDays"], "关掉承诺后小程序不应再收到天数")
	})

	t.Run("承诺天数越界钳到 0~30，不原样上屏", func(t *testing.T) {
		put(map[string]any{"leadPromiseDays": 999})
		require.EqualValues(t, model.MaxLeadPromiseDays, adminGet()["leadPromiseDays"],
			"999 天会变成「我会在 999 天内联系您」，比不承诺更劝退，必须钳制")

		put(map[string]any{"leadPromiseDays": -7})
		require.EqualValues(t, 0, adminGet()["leadPromiseDays"], "负数按不承诺处理")
	})

	t.Run("新建行也带缺省：显示入口 + 不承诺", func(t *testing.T) {
		// 换一个从未保存过配置的租户：新建行分支若不显式写缺省，
		// ShowLeadEntry 会落成 false，新客户的获客入口从第一天就是关的。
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
		require.Equal(t, true, data["showLeadEntry"], "新建行必须显式落 true")
		require.EqualValues(t, 0, data["leadPromiseDays"])
	})
}
