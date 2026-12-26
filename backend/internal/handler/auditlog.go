package handler

import (
	"net/http"
	"strconv"
	"time"

	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RegisterAuditLogs 平台超管查询操作审计日志（GET /api/admin/audit-logs）。
//
// 只提供**只读查询**：审计记录一旦可改就等于没有审计，所以本组不提供任何写接口。
// 支持按 action / actorType / actorId / result / from-to 过滤与按时间倒序分页，默认最近 20 条。
func RegisterAuditLogs(r *gin.Engine, db *gorm.DB) {
	plat := middleware.PlatformAdminMiddleware(db)

	r.GET("/api/admin/audit-logs", plat, func(c *gin.Context) {
		page, size := pageParams(c)

		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}
		// actorId 是 int64 列：传非法字符串交给数据库隐式转换会静默变 0 或直接报错，
		// 在入口挡掉，让「筛不到」和「参数错」分得清。
		var actorID int64
		if v := c.Query("actorId"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "操作人编号错误"})
				return
			}
			actorID = n
		}

		q := db.Model(&model.AuditLog{})
		if v := c.Query("action"); v != "" {
			q = q.Where("action = ?", v)
		}
		if v := c.Query("actorType"); v != "" {
			q = q.Where("actor_type = ?", v)
		}
		if v := c.Query("result"); v != "" {
			q = q.Where("result = ?", v)
		}
		if c.Query("actorId") != "" {
			q = q.Where("actor_id = ?", actorID)
		}
		// 与线索 / 统计同一套 from/to（YYYY-MM-DD）与闭开区间口径，
		// 避免按天筛选时把当天 23:59:59 的记录漏掉或把次日 00:00:00 算进来。
		if from != "" {
			q = q.Where("created_at >= ?", from+" 00:00:00")
		}
		if to != "" {
			end, err := time.ParseInLocation("2006-01-02", to, time.Local)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
				return
			}
			q = q.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
		}

		var rows []model.AuditLog
		total, page := pagedQuery(q, "id desc", &rows, page, size)
		pagedOK(c, rows, total, page, size)
	})
}

// atoiDefault 解析分页参数，非法回落缺省值（避免手写 strconv 的重复分支）。
func atoiDefault(s string, def int) int {
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return def
	}
	return n
}
