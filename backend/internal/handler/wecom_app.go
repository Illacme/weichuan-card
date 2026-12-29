package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 企业自建应用定向提醒（0103 企微 → 0104 扩展钉钉 → 0107 扩展飞书）：群机器人（0100）
// 按企业往一个群广播，自建应用则按厂商通讯录 userid 把「这条线索的负责人」或
// 「本企业管理员」精准触达。
//
// 与群机器人 / 订阅消息 / 站内红点并列，是第四条外部通道：
//   - 不占小程序一次性订阅配额（43101 那个坑与这里无关）；
//   - 不刷群，线索只推给绑定的那个人；
//   - 发送失败绝不影响留资与跟进业务，未配置 / 停用 / 成员未映射时静默跳过。
//
// 厂商差异：provider=wecom 走企微自建应用（corp_id=CorpID、agent_id=AgentID、secret_enc=Secret），
// provider=dingtalk 走钉钉企业内部应用（corp_id=AppKey、agent_id=AgentId、secret_enc=AppSecret），
// provider=feishu 走飞书自建应用（corp_id=App ID、无 AgentId、secret_enc=App Secret）；
// 三套成员标识分列存储（wecom_userid / dingtalk_userid / feishu_userid），绝不混发。
//
// 安全边界：
//   - 发送端点固定为 qyapi.weixin.qq.com / oapi.dingtalk.com / open.feishu.cn，
//     不接受用户传入 URL（无 SSRF 面）；
//   - corp_id / agent_id 是公开标识，secret 用 pii.Encrypt 加密落 secret_enc，
//     接口只回掩码，审计与日志绝不记原文；
//   - 消息内容只有事项与条数，不含访客姓名 / 手机号 / 需求原文（锁屏可见）。
//
//	GET    /api/admin/wecom-app       本企业配置 + 三平台成员 userid 映射（未配置 configured=false）
//	PUT    /api/admin/wecom-app       保存 / 启停凭据，或单独更新成员映射（留空表示不改）
//	DELETE /api/admin/wecom-app       解除应用绑定（删配置行，保留成员映射）
//	POST   /api/admin/wecom-app/test  往指定 userid 或已绑定管理员发一条测试消息
//
// 按 targetCompanyID 隔离（企业管理员固定本企业，平台超管按 ?companyId= 选企业）。

const (
	directedWecom    = "wecom"
	directedDingtalk = "dingtalk"
	directedFeishu   = "feishu"
)

var (
	wecomAppCorpIDRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{2,64}$`)
	wecomAppAgentIDRe = regexp.MustCompile(`^[0-9]{1,32}$`)
	wecomAppUserIDRe  = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
)

// 端点为包级 var，单测可以指向 httptest 验证实际请求体；生产恒为下面固定厂商域名（无 SSRF 面）。
var (
	wecomAppTokenEndpoint    = "https://qyapi.weixin.qq.com/cgi-bin/gettoken"
	wecomAppSendEndpoint     = "https://qyapi.weixin.qq.com/cgi-bin/message/send"
	dingtalkAppTokenEndpoint = "https://oapi.dingtalk.com/gettoken"
	dingtalkAppSendEndpoint  = "https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2"
	feishuAppTokenEndpoint   = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"
	feishuAppSendEndpoint    = "https://open.feishu.cn/open-apis/im/v1/messages"
)

// validDirectedProvider 归一化 provider：空串（0103 存量行）按 wecom 处理。
func validDirectedProvider(p string) (string, bool) {
	switch strings.TrimSpace(p) {
	case "", directedWecom:
		return directedWecom, true
	case directedDingtalk:
		return directedDingtalk, true
	case directedFeishu:
		return directedFeishu, true
	}
	return "", false
}

// directedUseridColumn 返回该厂商的成员映射列名（只返回受控常量，绝不拼接用户输入）。
func directedUseridColumn(provider string) string {
	switch provider {
	case directedDingtalk:
		return "dingtalk_userid"
	case directedFeishu:
		return "feishu_userid"
	}
	return "wecom_userid"
}

func directedProviderLabel(provider string) string {
	switch provider {
	case directedDingtalk:
		return "钉钉企业内部应用"
	case directedFeishu:
		return "飞书自建应用"
	}
	return "企业微信自建应用"
}

// directedMemberIDLabel 返回该厂商在提示文案里对成员标识的称呼。
func directedMemberIDLabel(provider string) string {
	if provider == directedFeishu {
		return "user_id"
	}
	return "userid"
}

// directedFieldLabels 返回该厂商在配置表单里的字段名（飞书没有 AgentId，中间项为空串）。
func directedFieldLabels(provider string) (corp, agent, secret string) {
	switch provider {
	case directedDingtalk:
		return "AppKey", "AgentId", "AppSecret"
	case directedFeishu:
		return "App ID", "", "App Secret"
	}
	return "CorpID", "AgentID", "Secret"
}

// directedNeedsAgent 该厂商是否需要 AgentId：只有飞书自建应用不需要。
func directedNeedsAgent(provider string) bool { return provider != directedFeishu }

// directedCredentialHint 返回该厂商需要填齐的凭据字段中文提示。
func directedCredentialHint(provider string) string {
	corp, agent, secret := directedFieldLabels(provider)
	if agent == "" {
		return corp + " 与 " + secret
	}
	return corp + "、" + agent + " 与 " + secret
}

// directedCredentialsFilled 判断本次提交是否给齐了该厂商所需凭据。
func directedCredentialsFilled(provider, corpID, agentID, secret string) bool {
	if corpID == "" || secret == "" {
		return false
	}
	if directedNeedsAgent(provider) && agentID == "" {
		return false
	}
	return true
}

// directedCredentialComplete 判断已保存的配置行凭据是否完整（供投递 / 健康检查 / 偏好共用）。
func directedCredentialComplete(row *model.CompanyWecomApp) bool {
	if row == nil || row.CorpID == "" || row.SecretEnc == "" {
		return false
	}
	provider, ok := validDirectedProvider(row.Provider)
	if !ok {
		return false
	}
	return !directedNeedsAgent(provider) || row.AgentID != ""
}

// wecomAppBinding 后台页展示的一条成员映射（ID + 姓名/用户名 + 三平台 userid + 本人偏好）。
type wecomAppBinding struct {
	ID             int64  `json:"id"`
	Name           string `json:"name"`
	WecomUserid    string `json:"wecomUserid"`
	DingtalkUserid string `json:"dingtalkUserid"`
	FeishuUserid   string `json:"feishuUserid"`
	DirectedNotify bool   `json:"directedNotify"`
}

// wecomAppPayload 后台页读到的配置（绝不回 secret 原文）。
type wecomAppPayload struct {
	Configured   bool              `json:"configured"`
	Enabled      bool              `json:"enabled"`
	Provider     string            `json:"provider"`
	CorpID       string            `json:"corpId"`
	AgentID      string            `json:"agentId"`
	SecretMasked string            `json:"secretMasked"`
	LastOKAt     *time.Time        `json:"lastOkAt"`
	LastError    string            `json:"lastError"`
	LastErrorAt  *time.Time        `json:"lastErrorAt"`
	CompanyID    int64             `json:"companyId"`
	Admins       []wecomAppBinding `json:"admins"`
	Employees    []wecomAppBinding `json:"employees"`
}

// maskWecomSecret 只保留前 4 后 4 位，中间打码（与群机器人掩码同口径）。
func maskWecomSecret(secret string) string {
	if len(secret) <= 8 {
		return "****"
	}
	return secret[:4] + "****" + secret[len(secret)-4:]
}

// wecomAppPayloadOf 把配置行 + 本企业成员映射拼成接口出参。
func wecomAppPayloadOf(db *gorm.DB, row *model.CompanyWecomApp, companyID int64) (wecomAppPayload, error) {
	out := wecomAppPayload{
		CompanyID: companyID, Provider: directedWecom,
		Admins: []wecomAppBinding{}, Employees: []wecomAppBinding{},
	}
	if row != nil {
		out.Enabled = row.Enabled
		out.Provider, _ = validDirectedProvider(row.Provider)
		out.CorpID = row.CorpID
		out.AgentID = row.AgentID
		out.LastOKAt = row.LastOKAt
		out.LastError = row.LastError
		out.LastErrorAt = row.LastErrorAt
		if plain, err := pii.Decrypt(row.SecretEnc); err == nil && plain != "" {
			out.Configured = row.ID > 0
			out.SecretMasked = maskWecomSecret(plain)
		}
	}
	if db == nil || companyID <= 0 {
		return out, nil
	}
	// 名单只回本企业成员：平台超管 ?companyId= 选谁就只看谁，绝不跨租户。
	// 三套 userid 一次回全，前端按当前 provider 切换展示与编辑列。
	var admins []model.Admin
	if err := db.Select("id, username, wecom_userid, dingtalk_userid, feishu_userid, directed_notify").
		Where("company_id = ?", companyID).Order("id ASC").Find(&admins).Error; err != nil {
		return out, err
	}
	for _, a := range admins {
		out.Admins = append(out.Admins, wecomAppBinding{
			ID: a.ID, Name: a.Username, WecomUserid: a.WecomUserid,
			DingtalkUserid: a.DingtalkUserid, FeishuUserid: a.FeishuUserid,
			DirectedNotify: a.DirectedNotify,
		})
	}
	// name 列是 PII 密文，Select 时必须带 name 列，AfterFind 会解密到 Employee.Name。
	var emps []model.Employee
	if err := db.Select("staff_id, name, wecom_userid, dingtalk_userid, feishu_userid, directed_notify").
		Where("company_id = ?", companyID).Order("staff_id ASC").Find(&emps).Error; err != nil {
		return out, err
	}
	for _, e := range emps {
		out.Employees = append(out.Employees, wecomAppBinding{
			ID: e.StaffID, Name: e.Name, WecomUserid: e.WecomUserid,
			DingtalkUserid: e.DingtalkUserid, FeishuUserid: e.FeishuUserid,
			DirectedNotify: e.DirectedNotify,
		})
	}
	return out, nil
}

// RegisterWecomAppAdmin 注册企微自建应用定向提醒的四条管理接口。
func RegisterWecomAppAdmin(r *gin.Engine, db *gorm.DB) {
	admin := middleware.AuthMiddleware(db, "admin")

	loadRow := func(companyID int64) (*model.CompanyWecomApp, error) {
		var row model.CompanyWecomApp
		err := db.Where("company_id = ?", companyID).First(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &row, nil
	}

	r.GET("/api/admin/wecom-app", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "读取定向提醒配置", "读取失败，请稍后重试", err)
			return
		}
		data, err := wecomAppPayloadOf(db, row, companyID)
		if err != nil {
			dbWriteFailed(c, "读取定向提醒配置", "读取失败，请稍后重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	r.PUT("/api/admin/wecom-app", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		var req struct {
			Provider     string            `json:"provider"`
			CorpID       string            `json:"corpId"`
			AgentID      string            `json:"agentId"`
			Secret       string            `json:"secret"`
			Enabled      *bool             `json:"enabled"`
			StaffUserids map[string]string `json:"staffUserids"`
			AdminUserids map[string]string `json:"adminUserids"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		provider, ok := validDirectedProvider(req.Provider)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "定向提醒厂商不支持"})
			return
		}
		corpLabel, agentLabel, secretLabel := directedFieldLabels(provider)
		corpID, agentID, secret := strings.TrimSpace(req.CorpID), strings.TrimSpace(req.AgentID), strings.TrimSpace(req.Secret)
		if corpID != "" && !wecomAppCorpIDRe.MatchString(corpID) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": corpLabel + " 格式不正确"})
			return
		}
		if !directedNeedsAgent(provider) && agentID != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "飞书自建应用无需填写 AgentId"})
			return
		}
		if agentID != "" && !wecomAppAgentIDRe.MatchString(agentID) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": agentLabel + " 必须是数字"})
			return
		}
		if secret != "" && (len(secret) < 8 || len(secret) > 256) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": secretLabel + " 长度应在 8~256 之间"})
			return
		}
		staffMap, staffIDs, err := parseWecomUseridMap(req.StaffUserids, provider)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		adminMap, adminIDs, err := parseWecomUseridMap(req.AdminUserids, provider)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
			return
		}
		// 成员归属校验：只许改本企业的员工 / 管理员，防止跨租户改映射。
		if len(staffIDs) > 0 {
			var n int64
			if e := db.Model(&model.Employee{}).Where("company_id = ? AND staff_id IN ?", companyID, staffIDs).Count(&n).Error; e != nil || n != int64(len(staffIDs)) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不属于当前企业"})
				return
			}
		}
		if len(adminIDs) > 0 {
			var n int64
			if e := db.Model(&model.Admin{}).Where("company_id = ? AND id IN ?", companyID, adminIDs).Count(&n).Error; e != nil || n != int64(len(adminIDs)) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员不属于当前企业"})
				return
			}
		}
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "保存定向提醒配置", "保存失败，请稍后重试", err)
			return
		}
		// 切换厂商必须同时给齐新应用的凭据（企微 / 钉钉三件套，飞书两件套），
		// 防止沿用上一家厂商的凭据误发。
		if row != nil && provider != row.Provider && !directedCredentialsFilled(provider, corpID, agentID, secret) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "切换" + directedProviderLabel(provider) + "请同时填写 " + directedCredentialHint(provider)})
			return
		}
		if corpID == "" && agentID == "" && secret == "" && req.Enabled == nil && len(staffMap) == 0 && len(adminMap) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		credentialChanged := false
		if corpID != "" || agentID != "" || secret != "" {
			if row == nil {
				if !directedCredentialsFilled(provider, corpID, agentID, secret) {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先填写 " + directedCredentialHint(provider)})
					return
				}
				row = &model.CompanyWecomApp{CompanyID: companyID, Provider: provider, Enabled: true}
			}
			if provider != row.Provider {
				row.Provider, credentialChanged = provider, true
				// 飞书没有 AgentId：切换过去时清掉上一家厂商残留的 AgentId，
				// 避免旧值留在配置里造成「飞书配置带 AgentId」的脏数据。
				if !directedNeedsAgent(provider) && row.AgentID != "" {
					row.AgentID = ""
				}
			}
			if corpID != "" && corpID != row.CorpID {
				row.CorpID, credentialChanged = corpID, true
			}
			if agentID != "" && agentID != row.AgentID {
				row.AgentID, credentialChanged = agentID, true
			}
			if secret != "" {
				enc, encErr := pii.Encrypt(secret)
				if encErr != nil {
					dbWriteFailed(c, "保存定向提醒配置", "保存失败，请稍后重试", encErr)
					return
				}
				row.SecretEnc = enc
				credentialChanged = true
			}
		} else if row == nil && (req.Enabled != nil || len(staffMap) > 0 || len(adminMap) > 0) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先配置 " + directedCredentialHint(provider)})
			return
		}
		if req.Enabled != nil {
			row.Enabled = *req.Enabled
		}
		if credentialChanged {
			// 换了凭据等于换了应用：旧的发送结果不再适用，且 access_token 必须重换。
			row.LastOKAt = nil
			row.LastError = ""
			row.LastErrorAt = nil
			wecomAppTokenCache.invalidateCompany(companyID)
		}
		now := time.Now()
		row.CompanyID, row.UpdatedAt = companyID, now
		if row.ID == 0 {
			row.CreatedAt = now
			if err := db.Create(row).Error; err != nil {
				dbWriteFailed(c, "保存定向提醒配置", "保存失败，请稍后重试", err)
				return
			}
		} else if err := db.Save(row).Error; err != nil {
			dbWriteFailed(c, "保存定向提醒配置", "保存失败，请稍后重试", err)
			return
		}
		// 成员映射与凭据分开写：只改当前厂商对应的 userid 单列，绝不碰 PII 加密列或另一厂商的映射。
		mappingChanged, err := saveDirectedUserids(db, companyID, provider, staffMap, adminMap)
		if err != nil {
			dbWriteFailed(c, "保存定向提醒成员映射", "保存失败，请稍后重试", err)
			return
		}
		if credentialChanged || req.Enabled != nil {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomAppSave, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
				Detail:   map[string]any{"enabled": row.Enabled, "credentialChanged": credentialChanged, "provider": provider},
			})
		}
		if mappingChanged > 0 {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomAppUserids, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
				Detail:   map[string]any{"changed": mappingChanged, "provider": provider},
			})
		}
		fresh, _ := loadRow(companyID)
		data, err := wecomAppPayloadOf(db, fresh, companyID)
		if err != nil {
			dbWriteFailed(c, "读取定向提醒配置", "保存成功但读取失败，请刷新重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	r.DELETE("/api/admin/wecom-app", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		res := db.Where("company_id = ?", companyID).Delete(&model.CompanyWecomApp{})
		if res.Error != nil {
			dbWriteFailed(c, "解除定向提醒绑定", "解除失败，请稍后重试", res.Error)
			return
		}
		wecomAppTokenCache.invalidateCompany(companyID)
		if res.RowsAffected > 0 {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomAppDelete, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
			})
		}
		data, _ := wecomAppPayloadOf(db, nil, companyID)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	r.POST("/api/admin/wecom-app/test", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "测试定向提醒", "测试失败，请稍后重试", err)
			return
		}
		if row == nil || !row.Enabled {
			provider := directedWecom
			if row != nil {
				provider, _ = validDirectedProvider(row.Provider)
			}
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先配置并启用" + directedProviderLabel(provider)})
			return
		}
		provider, _ := validDirectedProvider(row.Provider)
		_, _, secretLabel := directedFieldLabels(provider)
		secret, decErr := pii.Decrypt(row.SecretEnc)
		if decErr != nil || secret == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": secretLabel + " 无法读取，请重新填写"})
			return
		}
		var req struct {
			Userid string `json:"userid"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		userid := strings.TrimSpace(req.Userid)
		if userid != "" && !wecomAppUserIDRe.MatchString(userid) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "成员 " + directedMemberIDLabel(provider) + " 格式不正确"})
			return
		}
		var targets []string
		if userid != "" {
			targets = []string{userid}
		} else {
			var admins []model.Admin
			if err := db.Select("id, wecom_userid, dingtalk_userid, feishu_userid").
				Where("company_id = ? AND directed_notify = ?", companyID, true).Find(&admins).Error; err != nil {
				dbWriteFailed(c, "测试定向提醒", "测试失败，请稍后重试", err)
				return
			}
			for _, a := range admins {
				uid := directedUseridOf(a.WecomUserid, a.DingtalkUserid, a.FeishuUserid, provider)
				if uid != "" {
					targets = append(targets, uid)
				}
			}
		}
		if len(targets) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先在下方绑定管理员或员工的" + directedProviderLabel(provider) + " " + directedMemberIDLabel(provider) + "，或填写测试 " + directedMemberIDLabel(provider)})
			return
		}
		content := "【微传名片】" + directedProviderLabel(provider) + "定向提醒测试：新访客线索、到点跟进与超时提醒将定向发给对应负责人与管理员；消息不含访客姓名与手机号。"
		if err := deliverWecomApp(db, companyID, *row, secret, targets, content); err != nil {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomAppTest, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
				Detail:   map[string]any{"ok": false}, Result: audit.ResultFail,
			})
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "发送失败：" + err.Error()})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionWecomAppTest, TargetType: "company",
			TargetID: strconv.FormatInt(companyID, 10),
			Detail:   map[string]any{"ok": true},
		})
		fresh, _ := loadRow(companyID)
		data, _ := wecomAppPayloadOf(db, fresh, companyID)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})
}

func directedUseridOf(wecomUserid, dingtalkUserid, feishuUserid, provider string) string {
	switch provider {
	case directedDingtalk:
		return dingtalkUserid
	case directedFeishu:
		return feishuUserid
	}
	return wecomUserid
}

// parseWecomUseridMap 校验并拆分成员 userid 映射，返回 map、ID 列表与中文错误。
func parseWecomUseridMap(raw map[string]string, provider string) (map[int64]string, []int64, error) {
	out := map[int64]string{}
	ids := []int64{}
	for k, v := range raw {
		id, err := strconv.ParseInt(k, 10, 64)
		if err != nil || id <= 0 {
			return nil, nil, errors.New("成员 ID 格式不正确")
		}
		uid := strings.TrimSpace(v)
		if uid != "" && !wecomAppUserIDRe.MatchString(uid) {
			return nil, nil, errors.New(directedProviderLabel(provider) + " " + directedMemberIDLabel(provider) + " 只能包含字母、数字、下划线、点或连字符（1~64 位）")
		}
		out[id] = uid
		ids = append(ids, id)
	}
	return out, ids, nil
}

// saveDirectedUserids 按当前厂商的 userid 单列更新，不触发 Employee 的 PII 加密钩子，
// 也不碰 name / phone 密文列与另一厂商的映射。返回实际发生变化的成员数。
func saveDirectedUserids(db *gorm.DB, companyID int64, provider string, staffMap, adminMap map[int64]string) (int, error) {
	col := directedUseridColumn(provider)
	changed := 0
	for staffID, uid := range staffMap {
		res := db.Model(&model.Employee{}).Where("company_id = ? AND staff_id = ?", companyID, staffID).
			UpdateColumn(col, uid)
		if res.Error != nil {
			return changed, res.Error
		}
		changed += int(res.RowsAffected)
	}
	for adminID, uid := range adminMap {
		res := db.Model(&model.Admin{}).Where("company_id = ? AND id = ?", companyID, adminID).
			UpdateColumn(col, uid)
		if res.Error != nil {
			return changed, res.Error
		}
		changed += int(res.RowsAffected)
	}
	return changed, nil
}

// ---- 发送侧 ----

// wecomAppAPIError 自建应用业务错误（HTTP 200 但 errcode != 0），带厂商便于错误文案分流。
type wecomAppAPIError struct {
	Provider string
	Code     int
	Msg      string
}

func (e wecomAppAPIError) Error() string {
	return fmt.Sprintf("errcode=%d errmsg=%s", e.Code, e.Msg)
}

// sendDirectedApp 可测替换点（同 sendWecomWebhook）：测试里换成记录器，不依赖外网。
var sendDirectedApp = postDirectedAppMessage

// wecomAppTokenCache 按「企业 + provider + 应用标识 + secret」缓存 access_token（两家有效期均 7200s）。
// key 含 secret 只存在于进程内，绝不进日志或审计；换凭据 / 解绑时按企业整批失效。
type wecomAppTokenEntry struct {
	Token   string
	Expires time.Time
}

type wecomAppTokenStore struct {
	sync.Mutex
	items map[string]wecomAppTokenEntry
}

var wecomAppTokenCache = &wecomAppTokenStore{items: map[string]wecomAppTokenEntry{}}

func (c *wecomAppTokenStore) invalidateCompany(companyID int64) {
	prefix := strconv.FormatInt(companyID, 10) + "|"
	c.Lock()
	defer c.Unlock()
	for k := range c.items {
		if strings.HasPrefix(k, prefix) {
			delete(c.items, k)
		}
	}
}

func directedAppAccessToken(companyID int64, provider, corpID, secret string) (string, error) {
	key := strconv.FormatInt(companyID, 10) + "|" + provider + "|" + corpID + "|" + secret
	wecomAppTokenCache.Lock()
	hit, ok := wecomAppTokenCache.items[key]
	wecomAppTokenCache.Unlock()
	if ok && hit.Expires.After(time.Now().Add(60*time.Second)) {
		return hit.Token, nil
	}
	if provider == directedFeishu {
		return fetchFeishuTenantToken(key, corpID, secret)
	}
	endpoint, params := wecomAppTokenEndpoint, url.Values{"corpid": {corpID}, "corpsecret": {secret}}
	if provider == directedDingtalk {
		endpoint, params = dingtalkAppTokenEndpoint, url.Values{"appkey": {corpID}, "appsecret": {secret}}
	}
	req, err := http.NewRequest(http.MethodGet, endpoint+"?"+params.Encode(), nil)
	if err != nil {
		return "", err
	}
	resp, err := wecomHTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("网络异常：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var out struct {
		Errcode     int    `json:"errcode"`
		Errmsg      string `json:"errmsg"`
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", errors.New("响应无法解析")
	}
	if out.Errcode != 0 || out.AccessToken == "" {
		return "", wecomAppAPIError{Provider: provider, Code: out.Errcode, Msg: out.Errmsg}
	}
	ttl := out.ExpiresIn
	if ttl <= 0 || ttl > 7200 {
		ttl = 7200
	}
	wecomAppTokenCache.Lock()
	wecomAppTokenCache.items[key] = wecomAppTokenEntry{
		Token: out.AccessToken, Expires: time.Now().Add(time.Duration(ttl) * time.Second),
	}
	wecomAppTokenCache.Unlock()
	return out.AccessToken, nil
}

// fetchFeishuTenantToken 飞书自建应用获取 tenant_access_token：POST JSON 换令牌，
// 响应字段为 code / msg / tenant_access_token / expire（与企微、钉钉的 GET + errcode 不同）。
func fetchFeishuTenantToken(cacheKey, appID, appSecret string) (string, error) {
	payload, err := json.Marshal(map[string]string{"app_id": appID, "app_secret": appSecret})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequest(http.MethodPost, feishuAppTokenEndpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := wecomHTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("网络异常：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var out struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
		Expire            int    `json:"expire"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", errors.New("响应无法解析")
	}
	if out.Code != 0 || out.TenantAccessToken == "" {
		return "", wecomAppAPIError{Provider: directedFeishu, Code: out.Code, Msg: out.Msg}
	}
	ttl := out.Expire
	if ttl <= 0 || ttl > 7200 {
		ttl = 7200
	}
	wecomAppTokenCache.Lock()
	wecomAppTokenCache.items[cacheKey] = wecomAppTokenEntry{
		Token: out.TenantAccessToken, Expires: time.Now().Add(time.Duration(ttl) * time.Second),
	}
	wecomAppTokenCache.Unlock()
	return out.TenantAccessToken, nil
}

// postDirectedAppMessage 按 provider 分派到企微自建应用、钉钉企业内部应用或飞书自建应用。
func postDirectedAppMessage(companyID int64, provider, corpID, agentID, secret string, userIDs []string, content string) error {
	switch provider {
	case directedDingtalk:
		return postDingtalkAppMessage(companyID, corpID, agentID, secret, userIDs, content)
	case directedFeishu:
		return postFeishuAppMessage(companyID, corpID, secret, userIDs, content)
	}
	return postWecomAppMessage(companyID, corpID, agentID, secret, userIDs, content)
}

// postWecomAppMessage 用企微自建应用向一批 userid 发纯文本消息（每批最多 100 人）。
func postWecomAppMessage(companyID int64, corpID, agentID, secret string, userIDs []string, content string) error {
	agentNum, err := strconv.ParseInt(agentID, 10, 64)
	if err != nil {
		return errors.New("AgentID 必须是数字")
	}
	token, err := directedAppAccessToken(companyID, directedWecom, corpID, secret)
	if err != nil {
		return err
	}
	for start := 0; start < len(userIDs); start += 100 {
		end := start + 100
		if end > len(userIDs) {
			end = len(userIDs)
		}
		payload, err := json.Marshal(map[string]any{
			"touser":  strings.Join(userIDs[start:end], "|"),
			"msgtype": "text",
			"agentid": agentNum,
			"text":    map[string]string{"content": clipRunes(content, 2048)},
			"safe":    0,
		})
		if err != nil {
			return err
		}
		req, err := http.NewRequest(http.MethodPost, wecomAppSendEndpoint+"?"+url.Values{"access_token": {token}}.Encode(), bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := wecomHTTPClient.Do(req)
		if err != nil {
			return fmt.Errorf("网络异常：%v", err)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		var out struct {
			Errcode     int    `json:"errcode"`
			Errmsg      string `json:"errmsg"`
			InvalidUser string `json:"invaliduser"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			return errors.New("响应无法解析")
		}
		if out.Errcode == 40001 || out.Errcode == 42001 {
			wecomAppTokenCache.invalidateCompany(companyID)
		}
		if out.Errcode != 0 {
			return wecomAppAPIError{Provider: directedWecom, Code: out.Errcode, Msg: out.Errmsg}
		}
		if out.InvalidUser != "" {
			return fmt.Errorf("部分成员 userid 不在应用可见范围：%s", clipRunes(out.InvalidUser, 60))
		}
	}
	return nil
}

// postDingtalkAppMessage 用钉钉企业内部应用 asyncsend_v2 向一批 userid 发纯文本消息。
// 端点固定为 oapi.dingtalk.com，userid_list 逗号分隔且每批最多 100 人。
func postDingtalkAppMessage(companyID int64, appKey, agentID, appSecret string, userIDs []string, content string) error {
	agentNum, err := strconv.ParseInt(agentID, 10, 64)
	if err != nil {
		return errors.New("AgentId 必须是数字")
	}
	token, err := directedAppAccessToken(companyID, directedDingtalk, appKey, appSecret)
	if err != nil {
		return err
	}
	for start := 0; start < len(userIDs); start += 100 {
		end := start + 100
		if end > len(userIDs) {
			end = len(userIDs)
		}
		payload, err := json.Marshal(map[string]any{
			"agent_id":    agentNum,
			"userid_list": strings.Join(userIDs[start:end], ","),
			"msg": map[string]any{
				"msgtype": "text",
				"text":    map[string]string{"content": clipRunes(content, 2048)},
			},
		})
		if err != nil {
			return err
		}
		req, err := http.NewRequest(http.MethodPost, dingtalkAppSendEndpoint+"?"+url.Values{"access_token": {token}}.Encode(), bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := wecomHTTPClient.Do(req)
		if err != nil {
			return fmt.Errorf("网络异常：%v", err)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		var out struct {
			Errcode int    `json:"errcode"`
			Errmsg  string `json:"errmsg"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			return errors.New("响应无法解析")
		}
		if out.Errcode == 40001 || out.Errcode == 42001 {
			wecomAppTokenCache.invalidateCompany(companyID)
		}
		if out.Errcode != 0 {
			return wecomAppAPIError{Provider: directedDingtalk, Code: out.Errcode, Msg: out.Errmsg}
		}
	}
	return nil
}

// isFeishuTokenErr 飞书 access_token 失效类错误码：清缓存重取一次再发当前成员。
func isFeishuTokenErr(err error) bool {
	var apiErr wecomAppAPIError
	if errors.As(err, &apiErr) && apiErr.Provider == directedFeishu {
		switch apiErr.Code {
		case 99991661, 99991663, 99991664, 99991668:
			return true
		}
	}
	return false
}

// sendFeishuTextMessage 用 tenant_access_token 向单个飞书成员发纯文本消息。
// 飞书 im/v1/messages 一次只能一个 receive_id（按 user_id 发送），多人由上层循环单发。
func sendFeishuTextMessage(token, receiveID, content string) error {
	contentJSON, err := json.Marshal(map[string]string{"text": clipRunes(content, 2000)})
	if err != nil {
		return err
	}
	payload, err := json.Marshal(map[string]any{
		"receive_id": receiveID,
		"msg_type":   "text",
		"content":    string(contentJSON),
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost,
		feishuAppSendEndpoint+"?"+url.Values{"receive_id_type": {"user_id"}}.Encode(), bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := wecomHTTPClient.Do(req)
	if err != nil {
		return fmt.Errorf("网络异常：%v", err)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var out struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return errors.New("响应无法解析")
	}
	if out.Code != 0 {
		return wecomAppAPIError{Provider: directedFeishu, Code: out.Code, Msg: out.Msg}
	}
	return nil
}

// postFeishuAppMessage 用飞书自建应用向一批成员 user_id 发纯文本消息。
// 端点固定为 open.feishu.cn，逐人单发；token 失效时清缓存重取一次再发当前成员，
// 避免 2 小时缓存提前失效导致整批失败。
func postFeishuAppMessage(companyID int64, appID, appSecret string, userIDs []string, content string) error {
	token, err := directedAppAccessToken(companyID, directedFeishu, appID, appSecret)
	if err != nil {
		return err
	}
	for _, uid := range userIDs {
		err := sendFeishuTextMessage(token, uid, content)
		if err != nil && isFeishuTokenErr(err) {
			wecomAppTokenCache.invalidateCompany(companyID)
			fresh, tokErr := directedAppAccessToken(companyID, directedFeishu, appID, appSecret)
			if tokErr != nil {
				return tokErr
			}
			token = fresh
			err = sendFeishuTextMessage(token, uid, content)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// wecomAppErrText 把发送错误翻成管理员看得懂的一句话（落 last_error 用），不含 secret。
func wecomAppErrText(err error) string {
	var apiErr wecomAppAPIError
	if errors.As(err, &apiErr) {
		if apiErr.Provider == directedFeishu {
			switch apiErr.Code {
			case 10003, 10014:
				return "App ID / App Secret 无效，请重新填写飞书自建应用凭据"
			case 99991661, 99991663, 99991664, 99991668:
				return "飞书 access_token 已失效，请重试"
			case 230001, 230002, 230013:
				return "应用无权限访问该成员，请检查飞书应用的可用范围"
			case 11232, 99991400:
				return "发送过于频繁，请稍后重试"
			}
			return fmt.Sprintf("飞书返回错误 %d：%s", apiErr.Code, clipRunes(apiErr.Msg, 40))
		}
		if apiErr.Provider == directedDingtalk {
			switch apiErr.Code {
			case 40001, 40014:
				return "AppKey / AppSecret 无效，请重新填写钉钉企业内部应用凭据"
			case 41001:
				return "缺少 access_token，请重新保存应用配置"
			case 42001:
				return "access_token 已过期，请重试"
			case 60011, 60121:
				return "应用无权限访问该成员，请检查钉钉应用的通讯录可见范围"
			case 45009:
				return "发送过于频繁，请稍后重试"
			}
			return fmt.Sprintf("钉钉返回错误 %d：%s", apiErr.Code, clipRunes(apiErr.Msg, 40))
		}
		switch apiErr.Code {
		case 40001, 40014:
			return "Secret 无效，请重新填写自建应用 Secret"
		case 41001:
			return "缺少 access_token，请重新保存应用配置"
		case 42001:
			return "access_token 已过期，请重试"
		case 60011, 81013:
			return "应用无权限访问该成员，请检查企微自建应用的通讯录可见范围"
		case 45009:
			return "发送过于频繁，请稍后重试"
		}
		return fmt.Sprintf("企业微信返回错误 %d：%s", apiErr.Code, clipRunes(apiErr.Msg, 40))
	}
	return clipRunes(err.Error(), 80)
}

// wecomAppOf 取企业当前生效的自建应用配置与明文 secret；未配置 / 停用 / 解密失败都回 false（静默跳过）。
func wecomAppOf(db *gorm.DB, companyID int64) (model.CompanyWecomApp, string, bool) {
	var row model.CompanyWecomApp
	if db == nil || companyID <= 0 {
		return row, "", false
	}
	if err := db.Where("company_id = ? AND enabled = ?", companyID, true).First(&row).Error; err != nil {
		return row, "", false
	}
	if !directedCredentialComplete(&row) {
		return row, "", false
	}
	plain, err := pii.Decrypt(row.SecretEnc)
	if err != nil || plain == "" {
		log.Printf("[DIRECTED-APP] Secret 解密失败 company=%d err=%v", companyID, err)
		return row, "", false
	}
	row.Provider, _ = validDirectedProvider(row.Provider)
	return row, plain, true
}

// deliverWecomApp 往指定成员发一条消息并回写最近一次发送结果。
// 与群机器人各自独立按「企业 + 通道」3 秒节流：短时间连续来线索时顺延，
// 顺延超过上限则直接落失败，不触发厂商限频也不堆积协程。
func deliverWecomApp(db *gorm.DB, companyID int64, row model.CompanyWecomApp, secret string, userIDs []string, content string) error {
	if len(userIDs) == 0 {
		return nil
	}
	provider, _ := validDirectedProvider(row.Provider)
	err := wecomWaitForSlot(companyID, wecomChannelDirect)
	if err == nil {
		err = sendDirectedApp(companyID, provider, row.CorpID, row.AgentID, secret, userIDs, content)
	}
	// 瞬时故障自动重试一次（重试同样预约节流槽位）；只把最终结果落状态表。
	if err != nil && isTransientNotifyErr(err) {
		log.Printf("[DIRECTED-APP] 瞬时失败，重试一次 company=%d provider=%s err=%v", companyID, provider, err)
		if waitErr := wecomWaitForSlot(companyID, wecomChannelDirect); waitErr == nil {
			err = sendDirectedApp(companyID, provider, row.CorpID, row.AgentID, secret, userIDs, content)
		} else {
			err = waitErr
		}
	}
	now := time.Now()
	if err != nil {
		msg := wecomAppErrText(err)
		if db != nil {
			if e := db.Model(&model.CompanyWecomApp{}).Where("company_id = ?", companyID).
				Updates(map[string]any{"last_error": msg, "last_error_at": now}).Error; e != nil {
				log.Printf("[DIRECTED-APP] 记录发送失败状态失败 company=%d err=%v", companyID, e)
			}
		}
		recordNotifyDelivery(db, companyID, notifyChannelDirected, "", msg, now)
		return errors.New(msg)
	}
	if db != nil {
		if e := db.Model(&model.CompanyWecomApp{}).Where("company_id = ?", companyID).
			Updates(map[string]any{"last_ok_at": now, "last_error": "", "last_error_at": nil}).Error; e != nil {
			log.Printf("[DIRECTED-APP] 记录发送成功状态失败 company=%d err=%v", companyID, e)
		}
	}
	recordNotifyDelivery(db, companyID, notifyChannelDirected, "", "", now)
	return nil
}

// ---- 与统一调度对接 ----

// dispatchWecomAppTodo 异步把管理员待办按当前厂商的 userid 定向发给对应自建应用。
// 挂在 dispatchAdminTodo 上，因此新线索 / 开通申请 / 到点跟进 / SLA 超时 /
// 素材巡检 / 授权临期等所有管理员待办自动全覆盖，无 PII 泄漏面。
func dispatchWecomAppTodo(db *gorm.DB, n adminTodoNotice) {
	dispatch(func() {
		row, secret, ok := wecomAppOf(db, n.CompanyID)
		if !ok {
			return
		}
		provider, _ := validDirectedProvider(row.Provider)
		var admins []model.Admin
		if err := db.Select("id, wecom_userid, dingtalk_userid, feishu_userid").
			Where("company_id = ? AND directed_notify = ?", n.CompanyID, true).Find(&admins).Error; err != nil {
			log.Printf("[DIRECTED-APP] 查询管理员映射失败 company=%d err=%v", n.CompanyID, err)
			return
		}
		var targets []string
		for _, a := range admins {
			if uid := directedUseridOf(a.WecomUserid, a.DingtalkUserid, a.FeishuUserid, provider); uid != "" {
				targets = append(targets, uid)
			}
		}
		if len(targets) == 0 {
			return
		}
		content := "【微传名片】" + clipRunes(n.Subject, 20) + "：" + clipRunes(n.Summary, 60) +
			"。" + clipRunes(n.Remark, 60) + "（请登录管理后台或小程序查看）"
		if err := deliverWecomApp(db, n.CompanyID, row, secret, targets, content); err != nil {
			log.Printf("[DIRECTED-APP] 管理员待办定向提醒发送失败 company=%d provider=%s err=%v",
				n.CompanyID, provider, err)
		}
	})
}

// dispatchWecomAppEmployeeLead 异步把线索相关提醒定向发给名片主人本人。
// 挂在 dispatchEmployeeLead 上，覆盖新线索与到点跟进两类事件，
// 严格只查 n.StaffID 一个人（与订阅消息同口径，绝不按 company_id 群发）。
func dispatchWecomAppEmployeeLead(db *gorm.DB, n employeeLeadNotice) {
	dispatch(func() {
		row, secret, ok := wecomAppOf(db, n.CompanyID)
		if !ok {
			return
		}
		provider, _ := validDirectedProvider(row.Provider)
		var emp model.Employee
		res := db.Select("staff_id, wecom_userid, dingtalk_userid, feishu_userid").
			Where("staff_id = ? AND company_id = ? AND status = ? AND directed_notify = ?",
				n.StaffID, n.CompanyID, "enabled", true).Limit(1).Find(&emp)
		if res.Error != nil {
			log.Printf("[DIRECTED-APP] 查询员工映射失败 company=%d staff=%d err=%v",
				n.CompanyID, n.StaffID, res.Error)
			return
		}
		if res.RowsAffected == 0 {
			return
		}
		uid := directedUseridOf(emp.WecomUserid, emp.DingtalkUserid, emp.FeishuUserid, provider)
		if uid == "" {
			return
		}
		content := "【微传名片】" + clipRunes(n.Subject, 20) + "：" + clipRunes(n.Summary, 60) +
			"。" + clipRunes(n.Remark, 60) + "（请登录小程序「访客线索」查看）"
		if err := deliverWecomApp(db, n.CompanyID, row, secret, []string{uid}, content); err != nil {
			log.Printf("[DIRECTED-APP] 名片主人定向提醒发送失败 company=%d staff=%d provider=%s err=%v",
				n.CompanyID, n.StaffID, provider, err)
		}
	})
}
