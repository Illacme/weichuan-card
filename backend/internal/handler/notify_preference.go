package handler

import (
	"net/http"
	"strconv"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 按人通道偏好（0106）：本人可在小程序关闭 / 恢复「企微 / 钉钉定向提醒」，
// 而不必让管理员清空 userid 映射。微信一次性订阅已有 todo_subscribe /
// lead_notify 按人开关，这里一并返回其状态，让小程序用同一个接口渲染本人偏好卡。
//
// 严格边界：
//   - role / staffId / companyId 全部取自鉴权上下文，不接受前端传成员 ID，
//     因此不可能越权改他人偏好；
//   - 只写 directed_notify 单列，绝不碰 userid 映射、姓名 / 手机等 PII 密文列；
//   - 微信订阅额度必须走微信授权流程，PUT 只接收 directedNotify，不接受
//     wxSubscribed，避免程序绕过用户明示同意；
//   - 群机器人发到群，无个人偏好维度。

type notifyPreferencePayload struct {
	Role               string `json:"role"`
	WxSubscribed       bool   `json:"wxSubscribed"`
	WxLabel            string `json:"wxLabel"`
	DirectedNotify     bool   `json:"directedNotify"`
	DirectedProvider   string `json:"directedProvider"`
	DirectedConfigured bool   `json:"directedConfigured"`
	DirectedBound      bool   `json:"directedBound"`
}

func notifyPreferenceOf(db *gorm.DB, c *gin.Context) (notifyPreferencePayload, error) {
	role := c.GetString("role")
	id := c.GetInt64("staffId")
	companyID := c.GetInt64("companyId")
	out := notifyPreferencePayload{Role: role, DirectedProvider: directedWecom}
	if role != "employee" && role != "admin" {
		return out, nil
	}
	var wxUserid, dingUserid, feishuUserid string
	if role == "employee" {
		var emp model.Employee
		err := db.Select("lead_notify, directed_notify, wecom_userid, dingtalk_userid, feishu_userid").
			Where("staff_id = ? AND company_id = ? AND status = ?", id, companyID, "enabled").
			Limit(1).Find(&emp).Error
		if err != nil {
			return out, err
		}
		out.WxSubscribed = emp.LeadNotify
		out.WxLabel = "新线索提醒"
		out.DirectedNotify = emp.DirectedNotify
		wxUserid, dingUserid, feishuUserid = emp.WecomUserid, emp.DingtalkUserid, emp.FeishuUserid
	} else {
		var admin model.Admin
		err := db.Select("todo_subscribe, directed_notify, wecom_userid, dingtalk_userid, feishu_userid").
			Where("id = ? AND company_id = ?", id, companyID).Limit(1).Find(&admin).Error
		if err != nil {
			return out, err
		}
		out.WxSubscribed = admin.TodoSubscribe
		out.WxLabel = "待办提醒"
		out.DirectedNotify = admin.DirectedNotify
		wxUserid, dingUserid, feishuUserid = admin.WecomUserid, admin.DingtalkUserid, admin.FeishuUserid
	}
	if companyID > 0 {
		var row model.CompanyWecomApp
		err := db.Where("company_id = ?", companyID).First(&row).Error
		if err == nil {
			out.DirectedProvider, _ = validDirectedProvider(row.Provider)
			out.DirectedConfigured = row.Enabled && directedCredentialComplete(&row)
			out.DirectedBound = directedUseridOf(wxUserid, dingUserid, feishuUserid, out.DirectedProvider) != ""
		}
	}
	return out, nil
}

// RegisterNotifyPreference 暴露本人提醒偏好（GET / PUT /api/me/notify-preference）。
// 管理员与员工共用一条路径，身份只从鉴权令牌取，不记 userid 原文进审计。
func RegisterNotifyPreference(r *gin.Engine, db *gorm.DB) {
	anyRole := middleware.AuthMiddleware(db, "")
	r.GET("/api/me/notify-preference", anyRole, func(c *gin.Context) {
		data, err := notifyPreferenceOf(db, c)
		if err != nil {
			dbWriteFailed(c, "读取本人提醒偏好", "读取失败，请稍后重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})
	r.PUT("/api/me/notify-preference", anyRole, func(c *gin.Context) {
		var req struct {
			DirectedNotify *bool `json:"directedNotify"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || req.DirectedNotify == nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		role := c.GetString("role")
		id := c.GetInt64("staffId")
		companyID := c.GetInt64("companyId")
		var res *gorm.DB
		switch role {
		case "employee":
			res = db.Model(&model.Employee{}).
				Where("staff_id = ? AND company_id = ? AND status = ?", id, companyID, "enabled").
				UpdateColumn("directed_notify", *req.DirectedNotify)
		case "admin":
			res = db.Model(&model.Admin{}).
				Where("id = ? AND company_id = ?", id, companyID).
				UpdateColumn("directed_notify", *req.DirectedNotify)
		default:
			c.JSON(http.StatusOK, gin.H{"code": 403, "msg": "无权限"})
			return
		}
		if res.Error != nil {
			dbWriteFailed(c, "保存本人提醒偏好", "保存失败，请稍后重试", res.Error)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionNotifyPreferenceSave, TargetType: "company",
			TargetID: strconv.FormatInt(companyID, 10),
			Detail:   map[string]any{"directedNotify": *req.DirectedNotify},
		})
		data, err := notifyPreferenceOf(db, c)
		if err != nil {
			dbWriteFailed(c, "读取本人提醒偏好", "保存成功但读取失败，请刷新重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})
}
