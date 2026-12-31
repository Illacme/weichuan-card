package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RegisterPosterTemplateAdmin 注册企业管理员侧的海报模板接口（0097）：
//
//	GET    /api/admin/poster-template  本企业海报模板（未配置时回内置默认 + configured=false）
//	PUT    /api/admin/poster-template  保存企业海报模板（整份版式覆盖写）
//	DELETE /api/admin/poster-template  恢复默认（删掉本企业模板行，员工端回落内置默认版式）
//
// 按 targetCompanyID 隔离（企业管理员固定本企业，平台超管按 ?companyId= 选企业）。
// 刻意不用 scopeCond：平台超管下它会放开全表，DELETE 会误伤所有租户的模板。
func RegisterPosterTemplateAdmin(r *gin.Engine, db *gorm.DB) {
	admin := middleware.AuthMiddleware(db, "admin")

	r.GET("/api/admin/poster-template", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		layout, configured := companyPosterTemplate(db, companyID)
		// 朋友圈文案模板（0109）：企业未配置时回空数组（员工端会用系统通用模板），
		// 不在这里回通用模板——否则管理员一保存就把通用文案固化进企业行。
		copyItems := sanitizePosterCopywriting(companyPosterCopywriting(db, companyID))
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"layout": layout, "configured": configured, "copywriting": copyItems,
		}})
	})

	r.PUT("/api/admin/poster-template", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		var req struct {
			Layout posterLayoutPatch `json:"layout"`
			// Copywriting 朋友圈文案模板：nil = 老客户端没传，保持库里原值（向后兼容）；
			// 传空数组 = 清空企业文案（员工端回落系统通用模板）。
			Copywriting *[]string `json:"copywriting"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var copyItems []string
		writeCopy := false
		if req.Copywriting != nil {
			parsed, err := normalizePosterCopywritingStrict(*req.Copywriting)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
				return
			}
			copyItems, writeCopy = parsed, true
		}
		// 与员工端同一套白名单归一（脏值吸收成默认 / 夹紧），企业模板也不例外。
		layout := req.Layout.resolve()
		// 企业模板只管品牌级维度：版式 / 文字配色 / 默认字体 / 默认标语 / 元素显隐 / 头像与小程序码尺寸。
		// 默认标语作为员工未填个人标语时的兜底（填了个人标语就覆盖）；
		// 位移、标语样式、字体与当日日期样式恒归员工自己（见 mergePosterLayout），
		// 这里把个人维度清回默认，避免管理员填的值在库里像有用实际从不生效。
		// 与行业包应用共用 enterprisePosterLayout，保证两条写入路径同口径。
		layout = enterprisePosterLayout(layout)
		layoutJSON, _ := json.Marshal(layout)

		now := time.Now()
		var row model.PosterTemplate
		err := db.Where("company_id = ?", companyID).First(&row).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			row = model.PosterTemplate{CompanyID: companyID, Layout: string(layoutJSON), UpdatedAt: now}
			if writeCopy {
				row.Copywriting = encodePosterCopywriting(copyItems)
			}
			if err := db.Create(&row).Error; err != nil {
				dbWriteFailed(c, "保存企业海报模板", "保存失败，请稍后重试", err)
				return
			}
		case err != nil:
			dbWriteFailed(c, "保存企业海报模板", "保存失败，请稍后重试", err)
			return
		default:
			row.Layout, row.UpdatedAt = string(layoutJSON), now
			if writeCopy {
				row.Copywriting = encodePosterCopywriting(copyItems)
			}
			if err := db.Save(&row).Error; err != nil {
				dbWriteFailed(c, "保存企业海报模板", "保存失败，请稍后重试", err)
				return
			}
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionPosterTemplateSave, TargetType: "company",
			TargetID: strconv.FormatInt(companyID, 10),
			Detail:   map[string]any{"template": layout.Template, "copywriting": len(sanitizePosterCopywriting(companyPosterCopywriting(db, companyID)))},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"layout": layout, "configured": true,
			"copywriting": sanitizePosterCopywriting(companyPosterCopywriting(db, companyID)),
		}})
	})

	r.DELETE("/api/admin/poster-template", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		res := db.Where("company_id = ?", companyID).Delete(&model.PosterTemplate{})
		if res.Error != nil {
			dbWriteFailed(c, "恢复默认海报模板", "重置失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected > 0 {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionPosterTemplateReset, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
			})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"layout": DefaultPosterLayout(), "configured": false, "copywriting": []string{},
		}})
	})
}
