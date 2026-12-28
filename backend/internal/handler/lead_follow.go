package handler

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"weichuan/internal/audit"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 线索跟进记录（0101，增长项 2 移动跟进闭环期 A）：
//
//   GET  /api/admin/leads/:id/follows        管理员看某条线索的跟进时间线
//   POST /api/admin/leads/:id/follows        管理员记一条跟进
//   GET  /api/employee/leads/:id/follows     名片主人看自己线索的跟进时间线
//   POST /api/employee/leads/:id/follows     名片主人拨号后记一条跟进
//
// 权限边界与既有线索接口同口径：管理端走 scopeCond 按企业隔离；员工端只按
// staff_id 归属（别人的线索连存在与否都不区分，统一回「线索不存在」）。
// 记录内容按 PII 加密落库（模型 BeforeCreate），出参只给授权方明文；
// 审计只记渠道 / 状态 / 是否约了下次跟进，不记内容原文。

const (
	leadFollowMaxContent = 500
	leadFollowListLimit  = 200
)

type leadFollowDTO struct {
	ID           int64      `json:"id"`
	LeadID       int64      `json:"leadId"`
	ActorType    string     `json:"actorType"`
	ActorID      int64      `json:"actorId"`
	ActorName    string     `json:"actorName"`
	Channel      string     `json:"channel"`
	StatusAfter  string     `json:"statusAfter"`
	Content      string     `json:"content"`
	NextFollowAt *time.Time `json:"nextFollowAt"`
	CreatedAt    time.Time  `json:"createdAt"`
}

type leadFollowInput struct {
	Content      string `json:"content"`
	Channel      string `json:"channel"`
	Status       string `json:"status"`
	NextFollowAt string `json:"nextFollowAt"`
}

type leadFollowParsed struct {
	content string
	channel string
	status  string
	next    *time.Time
}

// parseLeadFollowInput 校验并归一跟进记录入参；失败时返回给用户看的中文原因。
//   - content 必填、去首尾空白后 1..500 字；
//   - channel 缺省按 phone（拨号后记跟进的默认路径），非法值拒绝；
//   - status 可空（空 = 不改状态；线索仍是待联系时后端自动推进到跟进中）；
//   - nextFollowAt 可空（空 = 清空下次跟进计划），接受 RFC3339 或 YYYY-MM-DD
//     （纯日期按本地时间当天 09:00 落库，避免 UTC 零点在东八区变成前一天）。
func parseLeadFollowInput(c *gin.Context) (leadFollowParsed, string) {
	var req leadFollowInput
	if err := c.ShouldBindJSON(&req); err != nil {
		return leadFollowParsed{}, "参数错误"
	}
	out := leadFollowParsed{content: strings.TrimSpace(req.Content)}
	if out.content == "" || utf8.RuneCountInString(out.content) > leadFollowMaxContent {
		return leadFollowParsed{}, fmt.Sprintf("请填写跟进内容（最多 %d 字）", leadFollowMaxContent)
	}
	out.channel = model.NormalizeLeadChannel(strings.TrimSpace(req.Channel))
	if out.channel == "" {
		return leadFollowParsed{}, "联系渠道参数错误"
	}
	if raw := strings.TrimSpace(req.Status); raw != "" {
		out.status = model.NormalizeLeadStatus(raw)
		if out.status == "" {
			return leadFollowParsed{}, "状态参数错误"
		}
	}
	if raw := strings.TrimSpace(req.NextFollowAt); raw != "" {
		t, err := parseLeadNextFollow(raw)
		if err != nil {
			return leadFollowParsed{}, "下次跟进时间格式错误"
		}
		out.next = &t
	}
	return out, ""
}

func parseLeadNextFollow(s string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, nil
	}
	if t, err := time.ParseInLocation("2006-01-02", s, time.Local); err == nil {
		return time.Date(t.Year(), t.Month(), t.Day(), 9, 0, 0, 0, time.Local), nil
	}
	return time.Time{}, fmt.Errorf("无法解析时间：%s", s)
}

func leadFollowDTOOf(r model.LeadFollow) leadFollowDTO {
	return leadFollowDTO{
		ID: r.ID, LeadID: r.LeadID,
		ActorType: r.ActorType, ActorID: r.ActorID, ActorName: r.ActorName,
		Channel: r.Channel, StatusAfter: r.StatusAfter,
		Content: r.Content, NextFollowAt: r.NextFollowAt, CreatedAt: r.CreatedAt,
	}
}

func leadFollowList(db *gorm.DB, lead model.Lead) ([]leadFollowDTO, error) {
	var rows []model.LeadFollow
	if err := db.Where("company_id = ? AND lead_id = ?", lead.CompanyID, lead.ID).
		Order("created_at DESC").Order("id DESC").
		Limit(leadFollowListLimit).Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]leadFollowDTO, 0, len(rows))
	for _, r := range rows {
		out = append(out, leadFollowDTOOf(r))
	}
	return out, nil
}

// createLeadFollow 写一条跟进记录并同步刷新线索摘要（同一事务）：
//   - 新增 lead_follows 行（内容由模型钩子加密）；
//   - leads.last_follow_at = 本次时间；next_follow_at = 本次约定（无则清空——
//     刚跟完这一轮，上一轮约的时间已经完成）；
//   - status：显式传入优先；未传且线索仍为待联系时自动推进到跟进中（真联系过
//     就不该继续躺在「待联系」里），其它状态保持不动。
//
// 审计在事务成功后写，失败只记日志，不影响接口返回。
func createLeadFollow(db *gorm.DB, c *gin.Context, lead model.Lead, actorType string, actorID int64, actorName string, in leadFollowParsed) (model.LeadFollow, string) {
	statusAfter := lead.Status
	if in.status != "" {
		statusAfter = in.status
	} else if lead.Status == model.LeadStatusNew {
		statusAfter = model.LeadStatusFollowing
	}
	now := time.Now()
	row := model.LeadFollow{
		CompanyID: lead.CompanyID, LeadID: lead.ID,
		ActorType: actorType, ActorID: actorID, ActorName: actorName,
		Channel: in.channel, StatusAfter: statusAfter,
		Content: in.content, NextFollowAt: in.next, CreatedAt: now,
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		return tx.Model(&model.Lead{}).Where("id = ?", lead.ID).Updates(map[string]any{
			"status":         statusAfter,
			"last_follow_at": now,
			"next_follow_at": in.next,
			// 新约定重新计时（0102）：清掉上一次到点提醒的去重标记，
			// 否则改约到更晚时间后，到点时会被旧标记挡住不再提醒。
			"next_follow_notified_at": nil,
			"updated_at":              now,
		}).Error
	})
	if err != nil {
		return model.LeadFollow{}, "保存失败"
	}
	auditType := ""
	if actorType == model.LeadFollowActorEmployee {
		auditType = audit.ActorEmployee
	}
	audit.Record(db, c, audit.Entry{
		Action:     audit.ActionLeadFollowCreate,
		TargetType: "lead",
		TargetID:   strconv.FormatInt(lead.ID, 10),
		ActorType:  auditType,
		Detail: map[string]any{
			"channel": in.channel,
			"status":  statusAfter,
			"hasNext": in.next != nil,
		},
	})
	return row, ""
}

func adminLeadFollowListHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var lead model.Lead
		if err := db.Scopes(scopeCond(c)).First(&lead, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		out, err := leadFollowList(db, lead)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": out})
	}
}

func adminLeadFollowCreateHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		in, msg := parseLeadFollowInput(c)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		var lead model.Lead
		if err := db.Scopes(scopeCond(c)).First(&lead, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		adminID := c.GetInt64("staffId")
		actorName := "管理员"
		if adminID > 0 {
			var a model.Admin
			if err := db.Select("id, username").First(&a, "id = ?", adminID).Error; err == nil && strings.TrimSpace(a.Username) != "" {
				actorName = a.Username
			}
		}
		row, msg := createLeadFollow(db, c, lead, model.LeadFollowActorAdmin, adminID, actorName, in)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": leadFollowDTOOf(row)})
	}
}

func employeeLeadFollowListHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var lead model.Lead
		if err := db.Where("id = ? AND staff_id = ?", id, staffID).First(&lead).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		out, err := leadFollowList(db, lead)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": out})
	}
}

func employeeLeadFollowCreateHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		in, msg := parseLeadFollowInput(c)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		// staff_id 同时是越权检查：记不到别人的线索，也记不到不存在的线索。
		var lead model.Lead
		if err := db.Where("id = ? AND staff_id = ?", id, staffID).First(&lead).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		actorName := "员工"
		var emp model.Employee
		if err := db.Select("staff_id, name").First(&emp, "staff_id = ?", staffID).Error; err == nil && strings.TrimSpace(emp.Name) != "" {
			actorName = emp.Name
		}
		row, msg := createLeadFollow(db, c, lead, model.LeadFollowActorEmployee, staffID, actorName, in)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": leadFollowDTOOf(row)})
	}
}
