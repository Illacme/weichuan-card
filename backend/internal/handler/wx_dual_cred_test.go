package handler

import (
	"fmt"
	"testing"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 两套小程序凭据自动匹配：同一管理员可能从企业独立版小程序（企业 AppID）
// 或平台版小程序（平台 AppID）登录/授权。code 是微信按 AppID 签发的，
// 后端不能只按管理员所属企业选一套凭据——用逐套尝试、微信自己校验 appid
// 的方式识别来源，并把命中的 AppID 记下来，供下发时用同源模板与凭据。

func stubDualCreds(t *testing.T, calls *[]string) {
	t.Helper()
	orig := code2Session
	t.Cleanup(func() { code2Session = orig })
	code2Session = func(cfg wechat.Config, code string) (string, string, error) {
		*calls = append(*calls, cfg.AppID)
		switch cfg.AppID + "|" + code {
		case "wxent222|code-ent":
			return "openid-ent", "sk-ent", nil
		case "wx-test-appid|code-platform":
			return "openid-platform", "sk-platform", nil
		}
		return "", "", fmt.Errorf("jscode2session err 40029: invalid code")
	}
}

func seedEntWXApp(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.Create(&model.CompanyWXApp{
		CompanyID: 2, AppID: "wxent222", AppSecret: "secret222",
		SubscribeTmplID: "TPL-AUDIT-ENT", AdminTodoTmplID: "TPL-TODO-ENT",
		AdminTodoTmplFields: "thing7,thing8,thing9",
	}).Error)
	clearWXAppCache(2) // 进程内缓存跨用例共享，必须清掉
}

func TestResolveOpenIDAutoMatchesEnterpriseAndPlatform(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	calls := []string{}
	stubDualCreds(t, &calls)
	cfg := config.Config{}
	withWXCreds(&cfg)
	seedEntWXApp(t, db)

	// 企业 2 的管理员从平台版小程序授权：企业凭据试错后回落平台凭据
	openid, appID, fail := resolveOpenIDWithApp(db, cfg, 2, "code-platform")
	require.Nil(t, fail)
	require.Equal(t, "openid-platform", openid)
	require.Equal(t, "wx-test-appid", appID)
	require.Equal(t, []string{"wxent222", "wx-test-appid"}, calls, "应先企业凭据再平台凭据")

	calls = nil
	openid, appID, fail = resolveOpenIDWithApp(db, cfg, 2, "code-ent")
	require.Nil(t, fail)
	require.Equal(t, "openid-ent", openid)
	require.Equal(t, "wxent222", appID)

	calls = nil
	_, _, fail = resolveOpenIDWithApp(db, cfg, 2, "code-bad")
	require.NotNil(t, fail)
	require.EqualValues(t, 1, fail["code"])
}

func TestResolveOpenIDDedupWhenCredentialsSame(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	calls := []string{}
	stubDualCreds(t, &calls)
	cfg := config.Config{}
	withWXCreds(&cfg)
	// 企业 2 没配自有凭据：两套候选都是平台凭据，不能重复打微信接口
	clearWXAppCache(2)

	openid, appID, fail := resolveOpenIDWithApp(db, cfg, 2, "code-platform")
	require.Nil(t, fail)
	require.Equal(t, "openid-platform", openid)
	require.Equal(t, "wx-test-appid", appID)
	require.Len(t, calls, 1, "凭据相同只能尝试一次，否则第二个 code 会被微信判成已使用")
}

func TestAdminTodoSubscribeRecordsWXAppID(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t, withWXCreds)
	calls := []string{}
	stubDualCreds(t, &calls)
	seedEntWXApp(t, db)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	_, body := c.do("POST", "/api/admin/wechat/subscribe", map[string]interface{}{
		"code": "code-platform", "accepted": true,
	}, tok)
	require.EqualValues(t, 0, body["code"], "平台版小程序授权应成功：%v", body["msg"])

	var a model.Admin
	require.NoError(t, db.First(&a, "username = ?", "admin").Error)
	require.Equal(t, "openid-platform", a.WXOpenID)
	require.Equal(t, "wx-test-appid", a.WXAppID, "必须记住 openid 属于哪个小程序，否则下发会发错模板")
}

func TestNotifyAdminTodoUsesRecordedAppID(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	cfg := config.Config{}
	withWXCreds(&cfg)
	seedEntWXApp(t, db)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")

	// 同一企业两位管理员：一个在企业版小程序绑定，一个在平台版绑定
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: 2, Username: "todo-ent", WXOpenID: "o-ent", WXAppID: "wxent222",
		TodoSubscribe: true,
	}).Error)
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: 2, Username: "todo-platform", WXOpenID: "o-platform", WXAppID: "wx-test-appid",
		TodoSubscribe: true,
	}).Error)

	notifyAdminTodo(db, cfg, adminTodoNotice{
		CompanyID: 2, Subject: "待审核", Summary: "1 条", Remark: "点开处理", Page: "pages/admin/home/home",
	})()
	require.Len(t, *sent, 2)

	byOpenID := map[string]sentMsg{}
	for _, s := range *sent {
		byOpenID[s.msg.ToUser] = s
	}
	require.Equal(t, "TPL-TODO-ENT", byOpenID["o-ent"].msg.TemplateID, "企业版 openid 必须用企业模板")
	require.Equal(t, "wxent222", byOpenID["o-ent"].cfg.AppID)
	require.Equal(t, "TPL-TODO", byOpenID["o-platform"].msg.TemplateID, "平台版 openid 必须用平台模板")
	require.Equal(t, "wx-test-appid", byOpenID["o-platform"].cfg.AppID)
}
