package handler

// 企业行业包应用历史（只读，企业管理员看本企业）。
//
// 数据来自审计日志的四类记录：company.create_with_pack（按包开通）、
// pack_bind（手动绑定）、pack_upgrade（升级）、pack_switch（换包）。
// 为什么不另建一张历史表：这些动作发生时已经写了审计，Detail 里带齐
// fromVersion / toVersion / 包名等字段，再存一份只会多出「两份历史可能不一致」的问题。
//
// 关键坑：审计记录的 company_id 是**操作者**所属租户——平台超管代客户绑定/升级/换包时
// 它是 0，而目标企业写在 target_type='company' + target_id=企业id。
// 所以查「某企业的包历史」必须按 target_id 过滤，按 company_id 会查到 0 条。
// 这与统计接口经 employees 桥接 company_id 是同类问题：别拿操作者列当目标列。
//
// 只读、不收企业 id（从登录态取）、平台超管拒绝——与 my-industry-pack 同一套口径。

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type packHistoryEntry struct {
	ID        int64  `json:"id"`
	Action    string `json:"action"`
	CreatedAt string `json:"createdAt"`
	ActorName string `json:"actorName"`
	// PackCode 变更后的包 code（bind/switch 有，upgrade 为空表示同包）
	PackCode    string `json:"packCode"`
	FromCode    string `json:"fromCode"`
	FromVersion string `json:"fromVersion"`
	ToVersion   string `json:"toVersion"`
}

// myIndustryPackHistory GET /api/admin/my-industry-pack/history
//
// 只回展示所需字段，不把整条 Detail（含 keptCategories / addedFields 等内部数组）
// 透给企业侧——那些是平台运营的对账口径，企业管理员用不到，也不该看到。
func myIndustryPackHistory(c *gin.Context, db *gorm.DB) {
	if middleware.IsPlatformAdmin(c) {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "平台超管请到审计日志查看"})
		return
	}
	cid := middleware.CurrentCompanyID(c)
	if cid <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到当前企业"})
		return
	}

	page, size := pageParams(c)
	q := db.Model(&model.AuditLog{}).
		Where("target_type = ? AND target_id = ?", "company", strconv.FormatInt(cid, 10)).
		Where("action IN ?", []string{
			audit.ActionCompanyCreateWithPack,
			audit.ActionCompanyPackBind,
			audit.ActionCompanyPackUpgrade,
			audit.ActionCompanyPackSwitch,
		})
	var rows []model.AuditLog
	total, page := pagedQuery(q, "id desc", &rows, page, size)

	entries := make([]packHistoryEntry, 0, len(rows))
	for _, r := range rows {
		e := packHistoryEntry{
			ID:        r.ID,
			Action:    r.Action,
			CreatedAt: r.CreatedAt.Format(time.RFC3339),
			ActorName: r.ActorName,
		}
		// Detail 是 JSON 文本。解析失败不伪装成「版本为空」的正常记录：
		// 版本字段留空串，前端显示「—」，运营能看出这是缺数据的旧记录而不是 0 版本。
		var detail struct {
			IndustryPackCode     string `json:"industryPackCode"`
			ToIndustryPackCode   string `json:"toIndustryPackCode"`
			FromIndustryPackCode string `json:"fromIndustryPackCode"`
			FromVersion          string `json:"fromVersion"`
			ToVersion            string `json:"toVersion"`
			// 按包开通走的是 industryPackVersion，不是 toVersion（companies.go 的审计 Detail）
			IndustryPackVersion string `json:"industryPackVersion"`
		}
		if json.Unmarshal([]byte(r.Detail), &detail) == nil {
			e.PackCode = detail.IndustryPackCode
			if e.PackCode == "" {
				e.PackCode = detail.ToIndustryPackCode
			}
			e.FromCode = detail.FromIndustryPackCode
			e.FromVersion = detail.FromVersion
			e.ToVersion = detail.ToVersion
			if e.ToVersion == "" {
				e.ToVersion = detail.IndustryPackVersion
			}
		}
		entries = append(entries, e)
	}
	pagedOK(c, entries, total, page, size)
}
