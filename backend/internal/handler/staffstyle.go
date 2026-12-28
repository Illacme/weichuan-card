package handler

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/assets"
	"weichuan/internal/audit"
	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/repository"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 0096：员工端「有限自助」——企业白名单 + 员工覆盖。
//
// 产品口径（与竞品纯 C 端自助的区别）：
//   - 企业管理员先开开关（home_layouts.staff_style_enabled / staff_card_bg_enabled），
//     员工端才出现「名片样式」入口；没开时页面解释「企业已统一配置」。
//   - 员工可改的维度只有两个：整体风格（4 套之一，品牌配色仍跟随企业 VI）、
//     名片卡背景（跟随企业 / 无背景 / 内置 cardbg 素材 + 遮罩浓度）。
//   - 企业关掉开关后员工覆盖保留但不再生效（企业锁定优先，重新打开时选择还在）。
//   - 公开名片接口 /api/card 把生效的覆盖合并成根级 cardStyle 下发，端上直接采用，
//     不要求旧版小程序理解覆盖表。

// staffCardBgPrefix 员工可选的背景素材路径前缀（内置 cardbg 分类，只读直连）。
const staffCardBgPrefix = "/api/assets/file/"

// staffCardBgRefs 返回内置 cardbg 素材允许的完整引用（/api/assets/file/cardbgs/xxx.jpg）。
// 员工只能从这份清单里选：不接受任意外链 / 上传对象，避免把未审核图片带进名片。
func staffCardBgRefs() map[string]bool {
	out := map[string]bool{}
	for _, it := range assets.All("cardbg") {
		out[staffCardBgPrefix+it.File] = true
	}
	return out
}

// staffCardBgOptions 小程序「名片样式」页用的背景清单（file 为原图，thumb 为缩略图）。
func staffCardBgOptions() []gin.H {
	items := assets.All("cardbg")
	out := make([]gin.H, 0, len(items))
	for _, it := range items {
		thumb := it.Thumb
		if thumb == "" {
			thumb = it.File
		}
		out = append(out, gin.H{
			"id":    it.ID,
			"name":  it.Name,
			"file":  staffCardBgPrefix + it.File,
			"thumb": staffCardBgPrefix + thumb,
		})
	}
	return out
}

// cardStyleResp 是 /api/card 根级 cardStyle 的形状：只带「员工覆盖生效」的字段。
// CardBgImage 用 *string 是为了让「明确无背景」能下发空串（omitempty 只省略 nil 指针，
// 指向空串的指针仍会序列化成 ""）；端上据此清掉企业背景。
type cardStyleResp struct {
	StyleID     string  `json:"styleId,omitempty"`
	CardBgImage *string `json:"cardBgImage,omitempty"`
	CardBgMask  *int    `json:"cardBgMask,omitempty"`
}

// effectiveCardStyle 计算某员工此刻生效的样式覆盖；无覆盖 / 企业未开启时返回 nil。
// 出参 CardBgImage 已按该员工归属企业的 origin 解析成可直取 URL。
func effectiveCardStyle(c *gin.Context, db *gorm.DB, staffID, companyID int64, origin model.Origin) *cardStyleResp {
	var hl model.HomeLayout
	res := db.Select("company_id", "staff_style_enabled", "staff_card_bg_enabled").
		Limit(1).Find(&hl, "company_id = ?", companyID)
	if res.Error != nil || res.RowsAffected == 0 {
		return nil
	}
	if !hl.StaffStyleEnabled && !hl.StaffCardBgEnabled {
		return nil
	}
	var ov model.StaffStyleOverride
	if db.First(&ov, "staff_id = ? AND company_id = ?", staffID, companyID).Error != nil {
		return nil
	}
	out := &cardStyleResp{}
	if hl.StaffStyleEnabled && ov.StyleID != "" {
		if sid := mptemplate.NormalizeStyle(ov.StyleID); sid != "" {
			// 未来若出现高级风格：授权未开通时忽略员工覆盖（回落企业当前风格），
			// 与公开 /api/home-layout 的高级款回落口径一致。
			if !mptemplate.IsAdvancedCombo(sid, nil) ||
				license.ResolveFor(c.Request.Context(), companyID).HasFeature(mptemplate.FeatureAdvanced) {
				out.StyleID = sid
			}
		}
	}
	if hl.StaffCardBgEnabled {
		switch ov.CardBgMode {
		case "none":
			empty := ""
			m := 40
			out.CardBgImage = &empty
			out.CardBgMask = &m
		case "image":
			img := strings.TrimSpace(ov.CardBgImage)
			if staffCardBgRefs()[img] {
				resolved := model.ResolveResourceRef(img, origin)
				m := clampMask(ov.CardBgMask)
				out.CardBgImage = &resolved
				out.CardBgMask = &m
			}
		}
	}
	if out.StyleID == "" && out.CardBgImage == nil {
		return nil
	}
	return out
}

// RegisterStaffStyle 注册员工端名片样式有限自助接口：
//
//	GET /api/employee/style-options  可选项 + 企业当前值 + 本人覆盖 + 两个白名单开关
//	PUT /api/employee/style          保存本人覆盖（按企业开关校验，越权直接拒绝）
//
// 两个端点都要求员工登录态；只能读写本人（staffId 来自令牌，不接受参数）。
func RegisterStaffStyle(r *gin.Engine, db *gorm.DB) {
	emp := middleware.AuthMiddleware(db, "employee")

	r.GET("/api/employee/style-options", emp, func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var e model.Employee
		if db.First(&e, "staff_id = ?", staffID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		allowStyle, allowCardBg := false, false
		if l, err := repository.GetHomeLayout(db, e.CompanyID); err == nil {
			allowStyle, allowCardBg = l.StaffStyleEnabled, l.StaffCardBgEnabled
		}
		// 企业当前风格（「跟随企业」选项的说明用）：与公开接口同一套授权回落。
		companyStyle, companyBrand := mptemplate.DefaultID, (*string)(nil)
		if l, err := repository.GetHomeLayout(db, e.CompanyID); err == nil {
			companyStyle, companyBrand = effectiveStyleBrand(l)
			companyStyle, companyBrand = publicStyleBrand(c, e.CompanyID, companyStyle, companyBrand)
		}
		var ov model.StaffStyleOverride
		override := gin.H{"styleId": "", "cardBgMode": "", "cardBgImage": "", "cardBgMask": 40}
		if db.First(&ov, "staff_id = ? AND company_id = ?", staffID, e.CompanyID).Error == nil {
			override = gin.H{
				"styleId":     ov.StyleID,
				"cardBgMode":  ov.CardBgMode,
				"cardBgImage": ov.CardBgImage,
				"cardBgMask":  clampMask(ov.CardBgMask),
			}
		}
		// 风格清单只给整体风格（SeriesStyle），不给品牌色系：配色由企业统一控制。
		styles := make([]gin.H, 0, 4)
		for _, t := range mptemplate.All() {
			if t.Series != mptemplate.SeriesStyle {
				continue
			}
			styles = append(styles, gin.H{
				"id":          t.ID,
				"name":        t.Name,
				"description": t.Description,
				"advanced":    t.Advanced,
			})
		}
		entitled := license.ResolveFor(c.Request.Context(), e.CompanyID).HasFeature(mptemplate.FeatureAdvanced)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"allowStyle":  allowStyle,
			"allowCardBg": allowCardBg,
			"company": gin.H{
				"styleId":      companyStyle,
				"brandColorId": companyBrand,
			},
			"override": override,
			"styles":   styles,
			"cardBgs":  staffCardBgOptions(),
			// 高级款授权态：端上把 advanced 且未开通的选项置灰（当前内置 4 款恒 false，
			// 与后台一致地保留这个字段，未来新增高级风格时不用改端上契约）。
			"entitled": entitled,
		}})
	})

	r.PUT("/api/employee/style", emp, func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var e model.Employee
		if db.First(&e, "staff_id = ?", staffID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 指针语义（与 /api/admin/home-layout 同口径）：只提交了哪一维就只改哪一维，
		// 传空串才是「明确清除」。否则员工端只改背景的保存会把已选风格清掉，
		// 未来新增客户端字段时也不会互相覆盖。
		var req struct {
			StyleID     *string `json:"styleId"`
			CardBgMode  *string `json:"cardBgMode"`
			CardBgImage *string `json:"cardBgImage"`
			CardBgMask  *int    `json:"cardBgMask"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		allowStyle, allowCardBg := false, false
		if l, err := repository.GetHomeLayout(db, e.CompanyID); err == nil {
			allowStyle, allowCardBg = l.StaffStyleEnabled, l.StaffCardBgEnabled
		}

		// 先取本人已有覆盖（同企业才沿用；换过企业则重建），在其上合并本次提交。
		var cur model.StaffStyleOverride
		styleID, mode, bgImage, mask := "", "", "", 40
		if db.First(&cur, "staff_id = ?", staffID).Error == nil && cur.CompanyID == e.CompanyID {
			styleID, mode, bgImage, mask = cur.StyleID, cur.CardBgMode, cur.CardBgImage, clampMask(cur.CardBgMask)
		}
		if req.StyleID != nil {
			styleID = strings.TrimSpace(*req.StyleID)
		}
		if req.CardBgMode != nil {
			mode = strings.TrimSpace(*req.CardBgMode)
		}
		if req.CardBgImage != nil {
			bgImage = strings.TrimSpace(*req.CardBgImage)
		}
		if req.CardBgMask != nil {
			mask = clampMask(*req.CardBgMask)
		}
		bgTouched := req.CardBgMode != nil || req.CardBgImage != nil || req.CardBgMask != nil

		if styleID != "" {
			if !allowStyle {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业未开放员工自选整体风格"})
				return
			}
			sid := mptemplate.NormalizeStyle(styleID)
			if sid == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "整体风格无效"})
				return
			}
			if mptemplate.IsAdvancedCombo(sid, nil) &&
				!license.ResolveFor(c.Request.Context(), e.CompanyID).HasFeature(mptemplate.FeatureAdvanced) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "当前授权未开通高级风格模板，请联系服务商升级"})
				return
			}
			styleID = sid
		}

		if bgTouched {
			switch mode {
			case "", "none":
				// 跟随企业 / 明确无背景：都不存图，遮罩回缺省。
				bgImage, mask = "", 40
			case "image":
				if !staffCardBgRefs()[bgImage] {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "名片卡背景无效，请重新选择"})
					return
				}
			default:
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "名片卡背景模式无效"})
				return
			}
			if mode != "" && !allowCardBg {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业未开放员工自选名片卡背景"})
				return
			}
		}

		now := time.Now()
		if cur.ID != 0 && cur.CompanyID != e.CompanyID {
			// 员工换过企业（极少见）：覆盖行跟着重建，避免把旧企业的选择带过去。
			if err := db.Where("staff_id = ?", staffID).Delete(&model.StaffStyleOverride{}).Error; err != nil {
				dbWriteFailed(c, "保存员工名片样式", "保存失败，请稍后重试", err)
				return
			}
			cur = model.StaffStyleOverride{}
		}
		if cur.ID == 0 {
			row := model.StaffStyleOverride{
				CompanyID: e.CompanyID, StaffID: staffID,
				StyleID: styleID, CardBgMode: mode, CardBgImage: bgImage, CardBgMask: mask,
				UpdatedAt: now,
			}
			if err := db.Create(&row).Error; err != nil {
				dbWriteFailed(c, "保存员工名片样式", "保存失败，请稍后重试", err)
				return
			}
		} else {
			err := db.Model(&model.StaffStyleOverride{}).Where("id = ?", cur.ID).Updates(map[string]interface{}{
				"style_id":      styleID,
				"card_bg_mode":  mode,
				"card_bg_image": bgImage,
				"card_bg_mask":  mask,
				"updated_at":    now,
			}).Error
			if err != nil {
				dbWriteFailed(c, "保存员工名片样式", "保存失败，请稍后重试", err)
				return
			}
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已保存"})
	})
}

// RegisterStaffStyleAdmin 注册企业管理员侧的员工自助样式管理接口：
//
//	GET    /api/admin/staff-style/overrides  本企业「已自定义名片样式」的员工数
//	DELETE /api/admin/staff-style/overrides  一键清空本企业全部员工覆盖（全部恢复跟随企业）
//
// 按 targetCompanyID 隔离（企业管理员固定本企业，平台超管按 ?companyId= 选企业）。
// 刻意不用 scopeCond：平台超管下它会放开全表，DELETE 会误伤所有租户的数据。
func RegisterStaffStyleAdmin(r *gin.Engine, db *gorm.DB) {
	admin := middleware.AuthMiddleware(db, "admin")
	// 「已自定义」= 至少有一维真的改了：style_id 非空，或背景选了 none / image。
	// 只存了一行空值（曾经保存后又改回跟随企业）不算自定义，否则数字会虚高。
	customized := func(q *gorm.DB, companyID int64) *gorm.DB {
		return q.Model(&model.StaffStyleOverride{}).
			Where("company_id = ?", companyID).
			Where("style_id <> '' OR card_bg_mode <> '' OR card_bg_image <> ''")
	}

	r.GET("/api/admin/staff-style/overrides", admin, func(c *gin.Context) {
		var n int64
		if err := customized(db, targetCompanyID(c)).Count(&n).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"count": n}})
	})

	r.DELETE("/api/admin/staff-style/overrides", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		var n int64
		if err := customized(db, companyID).Count(&n).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 清空该企业全部覆盖行（含空值行）：恢复后员工端读到的就是「跟随企业」
		if err := db.Where("company_id = ?", companyID).Delete(&model.StaffStyleOverride{}).Error; err != nil {
			dbWriteFailed(c, "重置员工名片样式", "重置失败，请稍后重试", err)
			return
		}
		if n > 0 {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionStaffStyleReset, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
				Detail:   map[string]any{"cleared": n},
			})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"cleared": n}})
	})
}
