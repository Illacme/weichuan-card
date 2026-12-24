package handler

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/setting"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
)

// 企业码 + 员工名片码 / 海报码：三码必须分 scene、分 page、分对象键。
//
// 为什么写成一条契约用例：wechat.go 历史上出过「普通码与海报码共用一个对象名，
// 后生成的静默覆盖前者」的事故——码照样能打开、接口不报错，只有统计来源对不上
// 才会被发现。企业码再加进来时，三码的职责与键必须一次钉死。
func TestWXACodeKindIsolationContract(t *testing.T) {
	origGen := getWXACode
	var params []wechat.WXACodeParams
	getWXACode = func(_ wechat.Config, p wechat.WXACodeParams) ([]byte, error) {
		params = append(params, p)
		return []byte("fake-jpeg"), nil
	}
	t.Cleanup(func() { getWXACode = origGen })

	r := setupSQLiteEngine(t, func(c *config.Config) {
		c.WXAppID = "wx-appid-for-test"
		c.WXAppSecret = "wx-secret-for-test"
	})
	c := newTestClient(r, t)

	const staffID int64 = 990088
	wxacodeDrop(staffID)
	wxacodeCompanyDrop(1)
	t.Cleanup(func() { wxacodeDrop(staffID); wxacodeCompanyDrop(1) })

	// 互斥与必填：两个都传、都不传一律拒绝
	_, body := c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d&companyId=1", staffID), nil, "")
	require.EqualValues(t, 1, body["code"], "staffId 与 companyId 必须互斥：%v", body)
	_, body = c.do("GET", "/api/wechat/wxacode", nil, "")
	require.EqualValues(t, 1, body["code"], "缺少 staffId / companyId 必须拒绝：%v", body)

	// 客户端 page 不可信：按码类型固定，防止被拿去给任意页面出码
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d&page=pages/evil", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.True(t, strings.HasSuffix(dataURL(body), "/p/wxacode/990088.jpg?env=release"), "响应：%v", body)

	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d&from=poster&page=pages/evil", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.True(t, strings.HasSuffix(dataURL(body), "/p/wxacode/990088_poster.jpg?env=release"), "响应：%v", body)

	_, body = c.do("GET", "/api/wechat/wxacode?companyId=1&page=pages/evil", nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.True(t, strings.HasSuffix(dataURL(body), "/p/wxacode/company_1.jpg?env=release"), "响应：%v", body)

	require.Len(t, params, 3, "三码各自产生一次出码，不得共用缓存条目")
	require.Equal(t, wechat.WXACodeParams{
		Scene: "staffId=990088", Page: "pages/index/index", EnvVersion: "release", CheckPath: true,
	}, params[0])
	require.Equal(t, wechat.WXACodeParams{
		Scene: "staffId=990088&from=poster", Page: "pages/index/index", EnvVersion: "release", CheckPath: true,
	}, params[1])
	require.Equal(t, wechat.WXACodeParams{
		Scene: "companyId=1&from=company", Page: "pages/company-card/company-card", EnvVersion: "release", CheckPath: true,
	}, params[2])

	// 来源白名单三端一致：后端必须认 company
	require.True(t, normalizeSource("company") == "company", "来源白名单缺少 company")
}

func dataURL(body map[string]interface{}) string {
	d, _ := body["data"].(map[string]interface{})
	s, _ := d["url"].(string)
	return s
}

// 企业码只允许启用中的企业出码；企业换绑小程序凭据后缓存条目必须自动失效。
func TestCompanyWXACodeDisabledAndCredentialInvalidation(t *testing.T) {
	origGen := getWXACode
	var appIDs []string
	getWXACode = func(wc wechat.Config, _ wechat.WXACodeParams) ([]byte, error) {
		appIDs = append(appIDs, wc.AppID)
		return []byte("fake-jpeg"), nil
	}
	t.Cleanup(func() { getWXACode = origGen })

	r, db := setupSQLiteEngineWithDB(t, func(c *config.Config) {
		c.WXAppID = "wx-appid-for-test"
		c.WXAppSecret = "wx-secret-for-test"
	})
	c := newTestClient(r, t)
	wxacodeCompanyDrop(1)
	t.Cleanup(func() { wxacodeCompanyDrop(1) })

	// 停用企业出码失败
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 1).Update("status", "disabled").Error)
	_, body := c.do("GET", "/api/wechat/wxacode?companyId=1", nil, "")
	require.EqualValues(t, 1, body["code"], "停用企业不应出码：%v", body)
	require.Empty(t, appIDs, "停用企业不应调用微信出码接口")

	// 恢复启用后出码成功
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 1).Update("status", "enabled").Error)
	_, body = c.do("GET", "/api/wechat/wxacode?companyId=1", nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Equal(t, []string{"wx-appid-for-test"}, appIDs)

	// 换凭据后同请求必须重新生成（不能继续给旧 AppID 的码）
	oldID := setting.GetString("wx_appid", "")
	oldSecret := setting.GetString("wx_appsecret", "")
	t.Cleanup(func() {
		_ = setting.Upsert("wx_appid", oldID)
		_ = setting.Upsert("wx_appsecret", oldSecret)
	})
	require.NoError(t, setting.Upsert("wx_appid", "wx-appid-rotated"))
	require.NoError(t, setting.Upsert("wx_appsecret", "wx-secret-rotated"))
	_, body = c.do("GET", "/api/wechat/wxacode?companyId=1", nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Equal(t, []string{"wx-appid-for-test", "wx-appid-rotated"}, appIDs,
		"换 AppID 后旧缓存条目必须失效并重生成")
}

// 首页「头像 / Logo 点击弹码」开关必须有 HomeLayout 列（持久/下发由
// home_layout_display_test.go 的九项+1 清单守着）。
func TestHomeLayoutShowCardCodeEntryColumn(t *testing.T) {
	typ := reflect.TypeOf(model.HomeLayout{})
	f, ok := typ.FieldByName("ShowCardCodeEntry")
	require.True(t, ok, "HomeLayout 必须有 ShowCardCodeEntry 列")
	require.Equal(t, "bool", f.Type.Kind().String())
	require.Contains(t, f.Tag.Get("gorm"), "column:show_card_code_entry")
}
