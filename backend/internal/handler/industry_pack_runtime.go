package handler

// 行业包的运行时启用/停用覆盖。
//
// 包内容本身是编译内置的只读资产；这里只多一层「这个包现在还让不让选」的运营开关。
// 唯一的判据是 packRuntimeEnabled：缺覆盖行 = 跟随清单 status，有覆盖行 = 按行的值，
// 但清单已退役的包无论覆盖成什么都不能复活。所有把包套到企业上的入口（开通 / 首次
// 绑定 / 换包 / 升级）都必须走 packDisabledReason，否则「后台停用、前端还开得出来」
// 这种半接线是最危险的状态。
//
// 已绑定企业不受影响：运行期读的是租户自己的行，这里只拦「选用」动作。

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// loadPackRuntime 读入全部覆盖行，code → enabled。
// 读失败必须向上报：静默回落成「没有任何覆盖」会让后台停用形同虚设。
func loadPackRuntime(db *gorm.DB) (map[string]bool, error) {
	var rows []model.IndustryPackSetting
	if err := db.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(rows))
	for _, r := range rows {
		out[r.Code] = r.Enabled
	}
	return out, nil
}

// packRuntimeEnabled 是「这个包现在能不能被选用」的唯一判据。
// 清单 status 优先于覆盖行：退役包是发版层决定的下线，运营开关不能把它复活。
func packRuntimeEnabled(p *industrypack.Pack, overrides map[string]bool) bool {
	if p.Status != industrypack.StatusStable {
		return false
	}
	if enabled, ok := overrides[p.Code]; ok {
		return enabled
	}
	return true
}

// packDisabledReason 返回可直接展示给运营的停用原因；第二个返回值非 nil 表示读库失败。
// 已退役与后台停用分开说，是因为两者的恢复方式完全不同：前者要改包清单并发版，
// 后者在后台点一下「启用」即可。
func packDisabledReason(db *gorm.DB, p *industrypack.Pack) (string, error) {
	overrides, err := loadPackRuntime(db)
	if err != nil {
		return "", fmt.Errorf("读取行业包启用状态失败：%w", err)
	}
	if packRuntimeEnabled(p, overrides) {
		return "", nil
	}
	if p.Status != industrypack.StatusStable {
		return fmt.Sprintf("行业包 %q 已退役（status=%s）", p.Code, p.Status), nil
	}
	return fmt.Sprintf("行业包 %q 已被后台停用", p.Code), nil
}

// checkPackRuntimeEnabled 给「已经取到包」的写入口用；动词由调用方给，错误消息只在这一处拼。
func checkPackRuntimeEnabled(db *gorm.DB, p *industrypack.Pack, verb string) error {
	reason, err := packDisabledReason(db, p)
	if err != nil {
		return err
	}
	if reason != "" {
		return fmt.Errorf("%s，不能%s", reason, verb)
	}
	return nil
}

// setIndustryPackStatusReq 用指针区分「没传」和「明确传 false」：
// 布尔零值无法表达缺省，而「缺少 enabled 就当停用」会是一次危险的误操作。
type setIndustryPackStatusReq struct {
	Enabled *bool `json:"enabled"`
}

// setIndustryPackStatus 平台超管启用 / 停用内置行业包。
//
// 只写数据库覆盖行，不改编译清单；对已绑定企业没有任何影响，也不触发端上的缓存刷新
// （端上读的是企业自己的配置，与包当前开关无关）。
func setIndustryPackStatus(c *gin.Context, db *gorm.DB) {
	code := strings.TrimSpace(c.Param("code"))
	p, err := industrypack.Get(code)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "行业包不存在"})
		return
	}
	if p.Status != industrypack.StatusStable {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "已退役的行业包不能通过开关重新启用"})
		return
	}
	var req setIndustryPackStatusReq
	if c.ShouldBindJSON(&req) != nil || req.Enabled == nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误：请明确指定启用或停用"})
		return
	}

	now := time.Now()
	staffID := c.GetInt64("staffId")
	err = db.Transaction(func(tx *gorm.DB) error {
		var row model.IndustryPackSetting
		err := tx.Where("code = ?", code).First(&row).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			// Create 会显式写 false（没有 gorm default tag），这里不用担心零值被吞。
			row = model.IndustryPackSetting{
				Code: code, Enabled: *req.Enabled, UpdatedAt: &now, UpdatedBy: staffID,
			}
			return tx.Create(&row).Error
		case err != nil:
			return err
		default:
			// Updates(map) 才会把 false 写进去；传结构体时 gorm 会跳过零值字段，
			// 那种写法会让「停用」看起来成功、库里却一直是启用。
			return tx.Model(&model.IndustryPackSetting{}).Where("code = ?", code).Updates(map[string]any{
				"enabled": *req.Enabled, "updated_at": now, "updated_by": staffID,
			}).Error
		}
	})
	if err != nil {
		dbWriteFailed(c, "设置行业包启用状态", "设置失败，请稍后重试", err)
		return
	}

	audit.Record(db, c, audit.Entry{
		Action:     audit.ActionIndustryPackStatus,
		TargetType: "industry_pack",
		TargetID:   code,
		Detail:     map[string]any{"code": code, "enabled": *req.Enabled},
	})
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"code": code, "enabled": *req.Enabled}})
}
