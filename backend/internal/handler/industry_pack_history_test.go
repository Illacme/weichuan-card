package handler

import (
	"strconv"
	"testing"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 企业行业包应用历史守门。钉三件事：
//
//	① 按 target_id 过滤（审计的 company_id 是操作者、平台超管操作时为 0，
//	   按 company_id 查会 0 条——这是本接口最容易写错的地方）；
//	② 四类包应用都查得到（按包开通 / 手动绑定 / 升级 / 换包），别家企业的记录不串进来；
//	③ Detail 的 fromVersion/toVersion 解析出来，按包开通的 industryPackVersion 也要认，
//	   解析失败不伪装成正常版本。
func seedPackHistory(t *testing.T, db *gorm.DB, cid int64) {
	t.Helper()
	rows := []model.AuditLog{
		{
			ActorType: "admin", ActorName: "平台运营", CompanyID: 0,
			Action: audit.ActionCompanyCreateWithPack, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail:    `{"industryPackCode":"engineering-electrical","industryPackVersion":"0.9.0","name":"历史甲企业"}`,
			CreatedAt: time.Now().Add(-4 * time.Hour),
		},
		{
			ActorType: "admin", ActorName: "平台运营", CompanyID: 0,
			Action: audit.ActionCompanyPackBind, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail:    `{"industryPackCode":"engineering-electrical","fromVersion":"","toVersion":"1.0.0","appliedCount":8}`,
			CreatedAt: time.Now().Add(-3 * time.Hour),
		},
		{
			ActorType: "admin", ActorName: "平台运营", CompanyID: 0,
			Action: audit.ActionCompanyPackUpgrade, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail:    `{"fromVersion":"0.9.0","toVersion":"1.0.0","keptCount":2}`,
			CreatedAt: time.Now().Add(-2 * time.Hour),
		},
		{
			ActorType: "admin", ActorName: "平台运营", CompanyID: 0,
			Action: audit.ActionCompanyPackSwitch, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail:    `{"fromIndustryPackCode":"engineering-electrical","toIndustryPackCode":"manufacturing-dealer","fromVersion":"1.0.0","toVersion":"1.0.0"}`,
			CreatedAt: time.Now().Add(-1 * time.Hour),
		},
		// 别家企业 + 无关动作：都不该出现在结果里
		{
			ActorType: "admin", CompanyID: 0,
			Action: audit.ActionCompanyPackUpgrade, TargetType: "company", TargetID: "999999",
			Detail:    `{"fromVersion":"0.1.0","toVersion":"0.2.0"}`,
			CreatedAt: time.Now(),
		},
		{
			ActorType: "admin", CompanyID: 0,
			Action: audit.ActionCompanyLicense, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
			Detail: `{}`, CreatedAt: time.Now(),
		},
	}
	for _, r := range rows {
		require.NoError(t, db.Create(&r).Error)
	}
}

// openPackHistoryCompany 造一家真实启用企业并登录它的管理员，返回 (管理员客户端, 企业 id)。
// 不能直接用虚构 cid：loginCompanyAdmin 要求企业真实存在且启用，否则登录被拒。
func openPackHistoryCompany(t *testing.T, r *gin.Engine, db *gorm.DB, plat *testClient, name, username string) (*testClient, int64) {
	t.Helper()
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": name}))
	admin := newTestClient(r, t)
	loginCompanyAdmin(t, admin, db, cid, username)
	return admin, cid
}

func TestMyIndustryPackHistory(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	admin, cid := openPackHistoryCompany(t, r, db, plat, "历史甲企业", "history-admin")
	seedPackHistory(t, db, cid)

	_, body := admin.doWithCookie("GET", "/api/admin/my-industry-pack/history", nil)
	require.EqualValues(t, 0, body["code"], "应能读到本企业包历史：%v", body["msg"])
	require.EqualValues(t, 4, body["total"], "四类包应用各一条，别家与无关动作不计")
	data := body["data"].([]interface{})
	require.Len(t, data, 4)

	// 时间倒序：最新的是换包
	first := data[0].(map[string]interface{})
	require.Equal(t, audit.ActionCompanyPackSwitch, first["action"])
	require.Equal(t, "manufacturing-dealer", first["packCode"])
	require.Equal(t, "engineering-electrical", first["fromCode"])
	require.Equal(t, "1.0.0", first["toVersion"])

	// 绑定记录：industryPackCode 落 packCode
	bind := data[2].(map[string]interface{})
	require.Equal(t, audit.ActionCompanyPackBind, bind["action"])
	require.Equal(t, "engineering-electrical", bind["packCode"])
	require.Equal(t, "", bind["fromVersion"])
	require.Equal(t, "1.0.0", bind["toVersion"])

	// 升级记录：from/to 版本解析
	upgrade := data[1].(map[string]interface{})
	require.Equal(t, audit.ActionCompanyPackUpgrade, upgrade["action"])
	require.Equal(t, "0.9.0", upgrade["fromVersion"])
	require.Equal(t, "1.0.0", upgrade["toVersion"])

	// 按包开通：companies.go 写的是 industryPackVersion，不是 toVersion
	created := data[3].(map[string]interface{})
	require.Equal(t, audit.ActionCompanyCreateWithPack, created["action"])
	require.Equal(t, "engineering-electrical", created["packCode"])
	require.Equal(t, "0.9.0", created["toVersion"])
}

func TestMyIndustryPackHistoryIsolation(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	adminA, cidA := openPackHistoryCompany(t, r, db, plat, "历史甲企业", "hist-a")
	adminB, _ := openPackHistoryCompany(t, r, db, plat, "历史乙企业", "hist-b")

	require.NoError(t, db.Create(&model.AuditLog{
		ActorType: "admin", CompanyID: 0,
		Action: audit.ActionCompanyPackBind, TargetType: "company", TargetID: strconv.FormatInt(cidA, 10),
		Detail: `{"industryPackCode":"pack-a","toVersion":"1.0.0"}`, CreatedAt: time.Now(),
	}).Error)

	_, bodyB := adminB.doWithCookie("GET", "/api/admin/my-industry-pack/history", nil)
	require.EqualValues(t, 0, bodyB["code"])
	require.EqualValues(t, 0, bodyB["total"], "B 企业看不到 A 企业的包历史")
	require.Empty(t, bodyB["data"])

	_, bodyA := adminA.doWithCookie("GET", "/api/admin/my-industry-pack/history", nil)
	require.EqualValues(t, 1, bodyA["total"], "A 企业看得到自己的记录")
}

func TestMyIndustryPackHistoryPlatformAdminUsesCompanyScope(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "平台视角历史企业"}))
	require.NoError(t, db.Create(&model.AuditLog{
		ActorType: "admin", CompanyID: 0,
		Action: audit.ActionCompanyPackBind, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
		Detail: `{"industryPackCode":"retail-store","toVersion":"1.0.0"}`, CreatedAt: time.Now(),
	}).Error)

	// 平台超管按 companyId 看当前企业的历史，和企业管理员看到的内容同口径。
	_, body := plat.doWithCookie("GET",
		"/api/admin/my-industry-pack/history?companyId="+strconv.FormatInt(cid, 10), nil)
	require.EqualValues(t, 0, body["code"], "平台超管应能读当前企业历史：%v", body["msg"])
	require.EqualValues(t, 1, body["total"])
	data := body["data"].([]interface{})
	require.Equal(t, audit.ActionCompanyPackBind, data[0].(map[string]interface{})["action"])
}

func TestMyIndustryPackHistoryBadDetail(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	admin, cid := openPackHistoryCompany(t, r, db, plat, "历史坏数据企业", "hist-bad")
	require.NoError(t, db.Create(&model.AuditLog{
		ActorType: "admin", CompanyID: 0,
		Action: audit.ActionCompanyPackUpgrade, TargetType: "company", TargetID: strconv.FormatInt(cid, 10),
		Detail: `{not json`, CreatedAt: time.Now(),
	}).Error)

	_, body := admin.doWithCookie("GET", "/api/admin/my-industry-pack/history", nil)
	require.EqualValues(t, 0, body["code"], "脏 Detail 不能让整个历史接口 500")
	data := body["data"].([]interface{})
	require.Len(t, data, 1)
	item := data[0].(map[string]interface{})
	require.Equal(t, audit.ActionCompanyPackUpgrade, item["action"])
	require.Equal(t, "", item["toVersion"], "脏记录版本留空，前端显示「—」，不编造版本")
}
