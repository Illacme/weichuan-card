package handler

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 租户小程序凭据的后台配置接口（平台超管）。
//
// 背景：小程序有两种形态，平台模式（一个 appid 服务所有企业）用
// sys_setting 的全局那一份就够；企业独立版（每企业一个 appid，共用同一套
// 后端）必须用该企业自己那份。本文件提供「给某个企业配它自己那份」的入口，
// 取值链见 wechat.go 的 wxAppOf。
//
// 由平台超管代填而不是企业管理员自填：现有后台权限模型里企业管理员的写接口
// 都限本租户，但没有「企业端设置页」这个入口；凭据又是阻塞性配置（不配就
// 出不了码），先让平台能代填把链路打通。

// RegisterCompanyWXApp 挂载租户小程序凭据的读写接口。
// 与 RegisterCompanies 分开注册，调用方需在两者都注册后路由才完整。
func RegisterCompanyWXApp(r *gin.Engine, db *gorm.DB) {
	plat := middleware.PlatformAdminMiddleware(db)
	// 读取：只回 appId 与「是否已配」。appSecret 永不回传——
	// 与 sys_setting.wx_appsecret 同策略，界面据此显示「已配置」而不是明文。
	r.GET("/api/admin/companies/:id/wechat", plat, func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var row model.CompanyWXApp
		err := db.Where("company_id = ?", id).First(&row).Error
		if err != nil {
			// 没配过 = 走全局凭据，不是错误
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
				"appId": "", "configured": false,
				// 没配凭据时也没有「关代发」这一说——代发走平台全局小程序，
				// 企业没表达过意见，默认允许（与 releaseEnabled 缺省值一致）。
				"releaseEnabled": true,
				// 上传密钥同理：没配过时回落平台全局那份（sys_setting.wx_upload_key）
				"uploadKeyConfigured": strings.TrimSpace(setting.GetString("wx_upload_key", "")) != "",
				// 订阅模板同理：没配过时回落平台全局那一份（sys_setting.wx_tmpl_audit）。
				// 这两个字段只回「配没配 + 内容」，模板 ID 不是密钥（微信授权弹窗里
				// 用户本来就能看到模板名），字段名（thing6 之类）更不是密钥，回明文无妨。
				"subscribeTmplId":         "",
				"subscribeTmplConfigured": false,
				"subscribeTmplFields":     "",
			"adminTodoTmplId":         "",
			"adminTodoTmplFields":     "",
				"leadNotifyTmplId":        "",
				"leadNotifyTmplFields":    "",
				// 没配源码目录 = 用全局 MP_SOURCE_DIR（界面显示空，提示回落）
				"sourceDir": "",
			}})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"appId":          row.AppID,
			"configured":     strings.TrimSpace(row.AppID) != "" && strings.TrimSpace(row.AppSecret) != "",
			"releaseEnabled": row.ReleaseEnabled,
			// 与 appSecret 同策略：只回「配没配」，永不明文回传。
			// 上传密钥是能把代码推到这个小程序上的凭证，泄漏了比 AppSecret 更难收场。
			"uploadKeyConfigured": strings.TrimSpace(row.UploadKey) != "",
			// 订阅模板：本企业独立版小程序用自己账号下的模板，内容回明文（非密钥）。
			"subscribeTmplId":         row.SubscribeTmplID,
			"subscribeTmplConfigured": strings.TrimSpace(row.SubscribeTmplID) != "",
			"subscribeTmplFields":     row.SubscribeTmplFields,
			"adminTodoTmplId":         row.AdminTodoTmplID,
			"adminTodoTmplFields":     row.AdminTodoTmplFields,
			"leadNotifyTmplId":        row.LeadNotifyTmplID,
			"leadNotifyTmplFields":    row.LeadNotifyTmplFields,
			// 源码目录不是密钥，回明文供管理员核对指向哪个工程
			"sourceDir": row.SourceDir,
		}})
	})

	// 写入：密钥字段用指针区分三种意图——
	//   nil（字段不出现）= 保持原值；空串 = 显式清空；非空 = 覆盖。
	// 密钥不可回读，前端打开弹窗时框是空的，那只是「没改」而不是「清空」。
	// 旧客户端传空串仍是清空，行为不变；新客户端不传字段即可安全地只改另一项。
	r.PUT("/api/admin/companies/:id/wechat", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			AppID          string  `json:"appId"`
			AppSecret      *string `json:"appSecret"`
			UploadKey      *string `json:"uploadKey"`
			ReleaseEnabled *bool   `json:"releaseEnabled"`
			// 订阅模板：仅企业独立版小程序需要（与 AppID 绑定）。
			// 平台模式（本企业无 own AppID）用全局 sys_setting.wx_tmpl_audit，这里留空即可。
			SubscribeTmplID     string `json:"subscribeTmplId"`
			SubscribeTmplFields string `json:"subscribeTmplFields"`
			AdminTodoTmplID     string `json:"adminTodoTmplId"`
			AdminTodoTmplFields string `json:"adminTodoTmplFields"`
			LeadNotifyTmplID    string `json:"leadNotifyTmplId"`
			LeadNotifyTmplFields string `json:"leadNotifyTmplFields"`
			// SourceDir 该企业专属源码目录。空串 = 清空、回落全局 MP_SOURCE_DIR。
			// 源码目录明文回传、打开弹窗会回填，留空就是用户主动删掉，
			// 与两个不可回读的密钥字段口径不同。
			SourceDir string `json:"sourceDir"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 平台统一版企业不需要也不允许配自有小程序凭据（迁移 0087）。
		// 前端已按模式隐藏入口，这里再拦一次，防止旧客户端 / 直接调接口
		// 把企业变成「界面看平台版、运行期用企业 AppID」的半混合态。
		if companyMPMode(db, id) == MPModePlatform {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该企业走平台统一版，请在企业管理切换为独立小程序后再配置凭据"})
			return
		}
		appID := strings.TrimSpace(req.AppID)
		if appID == "" {
			// AppID 留空 = 清空整份企业凭据，回落平台统一版（界面的「清空该企业全部凭据」走这里）。
			// 拦住「AppID 删了但密钥还填着」的自相矛盾提交：那既不是覆盖也不是清空。
			if wxCredentialProvided(req.AppSecret) || wxCredentialProvided(req.UploadKey) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "清空凭据时请同时清空 AppSecret 与上传密钥"})
				return
			}
			var row model.CompanyWXApp
			err := db.Where("company_id = ?", id).First(&row).Error
			if err == nil {
				// 用 map 才写得进空串（gorm 的 struct Updates 会跳过零值）。
				// RowsAffected==0 是幂等成功——本来就没配，不必报错。
				if e := db.Model(&model.CompanyWXApp{}).Where("company_id = ?", id).
					Updates(map[string]any{"app_id": "", "app_secret": "", "upload_key": ""}).Error; e != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
					return
				}
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "读取凭据失败"})
				return
			}
			clearWXAppCache(id)
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionCompanyUpdate, TargetType: "company_wx_app", TargetID: strconv.FormatInt(id, 10),
				Detail: map[string]any{"appId": "", "cleared": true},
			})
			c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
			return
		}
		// 只校验前缀不校验长度：微信侧是最终裁判，这里拦太严会让
		// 「换了个新形态的 appid」时后台先拒一次，反而耽误事。
		if !strings.HasPrefix(appID, "wx") || len(appID) < 8 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "AppID 格式不对，应以 wx 开头"})
			return
		}
		var row model.CompanyWXApp
		err := db.Where("company_id = ?", id).First(&row).Error
		if err != nil {
			row = model.CompanyWXApp{CompanyID: id}
			// 新建时开关缺省 true（允许代发）：与 migration 0026 的 DEFAULT 1 一致。
			// 指向针为 nil 表示前端没提这档事，不能因为「没传」就默认关掉——
			// 那会让所有只改 AppID 的既有调用静默关掉企业的代发权限。
			row.ReleaseEnabled = true
		}
		row.AppID = appID
		// releaseEnabled 用指针区分「没传（不动）」与「传了 false（要关）」。
		// 布尔字段的零值就是 false，不用指针的话「只改 AppID 不带这个字段」
		// 会被解释成「关闭代发」——一次普通的凭据更新就把企业权限关了。
		if req.ReleaseEnabled != nil {
			row.ReleaseEnabled = *req.ReleaseEnabled
		}
		// 密钥：nil = 保持原值；空串 = 显式清空；非空 = 覆盖。
		// 密钥不可回读，前端框空白只代表「没改」，把它当清空会误删别人的配置——
		// 这正是本次改造要修的问题。
		if req.AppSecret != nil {
			row.AppSecret = strings.TrimSpace(*req.AppSecret)
		}
		// 上传密钥同语义。不在这里校验 PEM 格式——格式校验放在真正上传前做
		// （mpupload.KeyProblems），那里能给出「缺 PRIVATE KEY 标记」这类具体到原因的提示。
		if req.UploadKey != nil {
			row.UploadKey = strings.TrimSpace(*req.UploadKey)
		}
		// 订阅模板同 appSecret 的「空串=清空」语义：该企业改回平台模式、或管理员
		// 只清空模板时，落回全局 sys_setting.wx_tmpl_audit（平台模式）或视为「不发」（独立版）。
		// 模板 ID 与字段名都不是密钥，但与 appSecret 同处理，让「只看不改点保存」= 清空，
		// 行为一致、可预期。
		if t := strings.TrimSpace(req.SubscribeTmplID); t != "" {
			row.SubscribeTmplID = t
		} else {
			row.SubscribeTmplID = ""
		}
		if f := strings.TrimSpace(req.SubscribeTmplFields); f != "" {
			row.SubscribeTmplFields = f
		} else {
			row.SubscribeTmplFields = ""
		}
		// 管理员待办模板同审核模板的空串=清空语义（见上方说明）。
		if t := strings.TrimSpace(req.AdminTodoTmplID); t != "" {
			row.AdminTodoTmplID = t
		} else {
			row.AdminTodoTmplID = ""
		}
		if f := strings.TrimSpace(req.AdminTodoTmplFields); f != "" {
			row.AdminTodoTmplFields = f
		} else {
			row.AdminTodoTmplFields = ""
		}
		// 新线索提醒模板同前两套的空串=清空语义。
		if t := strings.TrimSpace(req.LeadNotifyTmplID); t != "" {
			row.LeadNotifyTmplID = t
		} else {
			row.LeadNotifyTmplID = ""
		}
		if f := strings.TrimSpace(req.LeadNotifyTmplFields); f != "" {
			row.LeadNotifyTmplFields = f
		} else {
			row.LeadNotifyTmplFields = ""
		}
		// 源码目录同其余字段的空串=清空语义：留空即回落全局 MP_SOURCE_DIR。
		// 去首尾空白（从界面复制路径常带空格）；不做存在性校验——那是上传前
		// mpupload.CheckPath 的事，保存时拦会让「先存路径、稍后建目录」 impossible。
		row.SourceDir = strings.TrimSpace(req.SourceDir)
		if err := db.Save(&row).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		// 改完立刻生效：wxacode 的凭据缓存是 30s TTL，不等它自然过期
		clearWXAppCache(id)
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyUpdate, TargetType: "company_wx_app", TargetID: strconv.FormatInt(id, 10),
			// appSecret / uploadKey 都不进审计明细：脱敏规则按 key 名匹配（见 audit 包），
			// 这里连 key 都不出现，从源头杜绝泄漏。
			// 订阅模板不是密钥，回明细便于追溯「这家企业用的是哪套模板」
			Detail: map[string]any{
			"appId":                   appID,
			"releaseEnabled":          row.ReleaseEnabled,
			"sourceDir":               row.SourceDir,
			"uploadKeyConfigured":     row.UploadKey != "",
				"subscribeTmplConfigured": row.SubscribeTmplID != "",
				"subscribeTmplFields":     row.SubscribeTmplFields,
				"adminTodoTmplConfigured": row.AdminTodoTmplID != "",
				"adminTodoTmplFields":     row.AdminTodoTmplFields,
			},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
}

// wxCredentialProvided 密钥字段是否传了非空内容。
// 用于拦住「AppID 留空要清空整份凭据、密钥却还填着」的自相矛盾提交。
func wxCredentialProvided(p *string) bool {
	return p != nil && strings.TrimSpace(*p) != ""
}
