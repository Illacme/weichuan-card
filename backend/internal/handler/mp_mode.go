package handler

import (
	"strings"

	"weichuan/internal/model"

	"gorm.io/gorm"
)

// 企业小程序接入方式（迁移 0087）。
//
// platform    平台统一版：所有企业共用一个平台小程序，访客企业身份来自扫码
//             scene / 分享 query 里的 companyId。凭据、版本、白标码都属于
//             平台级配置，挂在单个企业行上没有意义。
// independent 企业自有小程序：源码编译期写死 company_id，用自己的 AppID、
//             上传密钥、订阅模板与版本发布。
//
// 空串只出现在「模型零值 / 迁移前老库」里，按缺省 platform 处理；迁移后
// 生产库每一行都有显式值。
const (
	MPModePlatform     = "platform"
	MPModeIndependent  = "independent"
	defaultMPModeValue = MPModePlatform
)

// normalizeMPMode 只接受两个已知值，错的值一律回落缺省而不是原样落库——
// 未知 mode 落到库里会让前端按「非 independent」处理、后端也可能误放行。
func normalizeMPMode(raw string) (string, bool) {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" {
		return defaultMPModeValue, true
	}
	if v == MPModePlatform || v == MPModeIndependent {
		return v, true
	}
	return defaultMPModeValue, false
}

// companyMPMode 读企业接入方式；企业不存在、读库失败或字段为空时返回空串。
// 调用方只在「明确是 platform」时拦截写操作——迁移前老库 / 测试夹具没有
// 表达过形态，宁可放行也不要把存量调用全堵死。与 normalizeMPMode 不同，
// 那个函数处理的是**入参缺省**，这里处理的是**库里已持久化的事实**。
func companyMPMode(db *gorm.DB, companyID int64) string {
	if companyID <= 0 {
		return defaultMPModeValue
	}
	var row model.Company
	if err := db.Select("mp_mode").First(&row, companyID).Error; err != nil {
		return ""
	}
	// 空串 = 迁移前老库 / 测试夹具，没有表达过形态，按「不拦」处理。
	// 不能在这里套 normalizeMPMode 的缺省 platform——那会把全部存量用例
	// 和还没跑迁移的库一刀切成平台版，凭据/版本接口全被误拒。
	raw := strings.TrimSpace(row.MPMode)
	if raw == "" {
		return ""
	}
	v, ok := normalizeMPMode(raw)
	if !ok {
		return ""
	}
	return v
}

// wxCredentialsConfigured 是否有成对的企业自有小程序凭据。
// 切换回 platform 前必须清掉，否则会出现「界面按平台版隐藏凭据，运行期却
// 仍在用企业 AppID 生成码」的隐性串形态。
func wxCredentialsConfigured(db *gorm.DB, companyID int64) bool {
	if companyID <= 0 {
		return false
	}
	var row model.CompanyWXApp
	if err := db.Select("app_id", "app_secret").Where("company_id = ?", companyID).First(&row).Error; err != nil {
		return false
	}
	return strings.TrimSpace(row.AppID) != "" && strings.TrimSpace(row.AppSecret) != ""
}
