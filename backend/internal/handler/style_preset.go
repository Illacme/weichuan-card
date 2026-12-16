package handler

// 风格系统 v2 预设清单（只读，第 0 期合同层）。
//
// 这个接口只暴露「端上将来会支持什么」的数据定义：模块变体枚举 + 预设组合。
// 它不改任何数据、不写数据库、不下发到小程序，也不影响现有 44 组风格观感——
// 管理端拿到后可以展示「未来将支持按模块组合」，但保存与端上渲染都要等第 1 期。
//
// 为什么现在就开这个只读接口而不是全做完再开：
//  1. 让合同层（internal/stylepreset）有一个真实的、可测的消费出口，
//     否则那套枚举和校验就成了没人读的摆设（半接线）；
//  2. 前端可以先把只读展示接上，第 1 期只需把「展示」换成「可选 + 保存」，
//     不必再重新定义数据形状。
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
	// Variants 每个模块的变体白名单。前端据此渲染「将来可选」的说明，
	// 第 0 期不提供单模块选择控件。
	Variants []variantDefView `json:"variants"`
	// Enabled 恒 false：第 0 期只是合同层，端上尚未渲染这些变体。
	// 前端据此把区块标为「即将支持」而不是让用户以为现在就能选。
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
			Presets: pv, Variants: vv, Enabled: false,
		}})
	})
}
