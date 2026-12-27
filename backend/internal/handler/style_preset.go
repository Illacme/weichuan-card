package handler

// 风格系统 v2 预设清单（只读合同层，整套预设一键套用已开放）。
//
// 返回模块变体枚举 + 预设组合清单：compat-* 是旧 4 套风格的兼容映射（空组合，
// 零突变基线），preset-* 是可一键套用的成套变体组合。本接口本身只读、不改数据；
// 管理端选中某套预设后把它的 variants 展开进 PUT /api/admin/home-layout 的
// layoutVariants 字段，仍走同一份白名单校验，不另设「已选预设」列。
//
// 鉴权：企业管理员可读（与现有 /api/admin/home-layout 下发 templates 同一批人），
// 不收 companyId——这份清单是全局合同，不按租户变化。

import (
	"net/http"

	"weichuan/internal/middleware"
	"weichuan/internal/stylepreset"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type stylePresetView struct {
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	Description   string            `json:"description"`
	LegacyStyleID string            `json:"legacyStyleId,omitempty"`
	Variants      map[string]string `json:"variants"`
}

type variantDefView struct {
	Module   string   `json:"module"`
	Variants []string `json:"variants"`
}

type stylePresetsData struct {
	// Presets 预设组合清单：4 个兼容预设在前，顺序稳定。
	Presets []stylePresetView `json:"presets"`
	// Variants 每个模块的变体白名单。前端据此渲染「风格模板」第 4 步的单模块选择。
	Variants []variantDefView `json:"variants"`
	// Enabled 表示「整套预设一键套用」已开放；单模块变体选择不受此项控制。
	// 旧后端仍返回 false 时，管理端保留只读展示，不把整套预设当成可选。
	Enabled bool `json:"enabled"`
}

// RegisterStylePresets 挂载风格预设只读接口。
// 单独成 Register 是项目惯例：新增 RegisterX 要同步 main.go / devserver/main.go /
// handler_test.go 三处装配，缺一处会让对应环境 404 而本地单测照绿。
func RegisterStylePresets(r *gin.Engine, db *gorm.DB) {
	r.GET("/api/admin/mp-style-presets", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		presets := stylepreset.AllPresets()
		pv := make([]stylePresetView, 0, len(presets))
		for _, p := range presets {
			pv = append(pv, stylePresetView{
				ID: p.ID, Name: p.Name, Description: p.Description,
				LegacyStyleID: p.LegacyStyleID, Variants: map[string]string(p.Variants),
			})
		}
		modules := stylepreset.Modules
		vv := make([]variantDefView, 0, len(modules))
		for _, m := range modules {
			vv = append(vv, variantDefView{Module: m, Variants: stylepreset.VariantList(m)})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": stylePresetsData{
			Presets: pv, Variants: vv, Enabled: true,
		}})
	})
}
