package model

import "strings"

// 平台门户企业卡片展示字段（0117）。
//
// 平台版小程序门户首页「选择企业」列表里，企业卡片在名称与 LOGO 之外展示的三项
// 信息：行业标签 / 一句话简介 / 区域地址。全部由企业管理员在后台「公司信息」
// 自行配置，空串 = 不展示该项，存量企业升级零视觉突变。
//
// 刻意不复用 company_infos.address（名片首页地址）或 company_profiles.intro_text
// （长简介）：那两列是名片页内容，长度与口径都不同；门户列表是多家企业的横向对比，
// 需要短、可比、由企业自己决定给不给的信息，单独建列避免互相牵制。
const (
	// MaxPortalIndustryRunes 行业标签上限（如「工业除尘」）
	MaxPortalIndustryRunes = 20
	// MaxPortalTaglineRunes 一句话简介上限（如「专注车间除尘 20 年」）
	MaxPortalTaglineRunes = 40
	// MaxPortalAddressRunes 区域 / 地址上限（如「江苏苏州」）
	MaxPortalAddressRunes = 40
)

// NormalizePortalCardText 归一门户卡片文本：去首尾空白，连续空白（含换行、
// 制表符、全角空格——strings.Fields 按 unicode.IsSpace 切分）压成单个空格，
// 保证列表卡片单行展示不被换行打断。
func NormalizePortalCardText(v string) string {
	return strings.Join(strings.Fields(v), " ")
}
