package model

import "strings"

// 转发标题模板（0116，home_layouts.share_title_template）。
//
// 背景：员工把名片转发给微信好友时，默认标题此前只写企业简称/全称，对方在聊天列表
// 里只看到「朗汇机电」——不知道是谁发的、也不知道是什么岗位。改成「姓名 · 职位 |
// 企业简称」后，聊天列表里一眼就能认出「张伟 · 销售总监 | 朗汇机电」，点开意愿更高。
//
// 占位符约定（与海报朋友圈文案同一套双花括号风格）：
//   - {{name}}    员工姓名
//   - {{title}}   员工职位
//   - {{company}} 企业简称（无简称时端上回落企业全称）
//
// 空串 = 端上使用内置默认模板（DefaultShareTitleTemplate）。
// 端上的收敛规则：某个占位符对应的字段为空时，连同它旁边多余的分隔符一起去掉，
// 避免出现「张伟 ·  | 朗汇机电」这种断在中间的标题（实现见 miniprogram/utils/share.ts）。
const (
	// DefaultShareTitleTemplate 默认转发标题模板（与端上 utils/share.ts 的常量逐字一致）。
	// 后端不负责渲染（渲染需要员工姓名/职位，端上本来就有），只作为后台说明与契约锚点。
	DefaultShareTitleTemplate = "{{name}} · {{title}} | {{company}}"
	// MaxShareTitleTemplateRunes 模板最大字符数（按 rune 计，与 VARCHAR(60) 对齐）。
	// 微信聊天列表会把长标题截断，60 已经远超实际可读长度，再长只会被裁掉。
	MaxShareTitleTemplateRunes = 60
)

// NormalizeShareTitleTemplate 清洗转发标题模板：去首尾空白、把换行/制表符/连续空白
// 折叠成单个空格、按 rune 截断到 MaxShareTitleTemplateRunes。
//
// 空串是合法值（= 用端上默认模板），调用方靠指针区分「本次没提交」与「显式提交空串」。
// 按 rune 而非 byte：列是 VARCHAR(60) 按字符计，按字节截断会把一个汉字劈成两半。
func NormalizeShareTitleTemplate(v string) string {
	s := strings.Join(strings.Fields(v), " ")
	r := []rune(s)
	if len(r) > MaxShareTitleTemplateRunes {
		return strings.TrimSpace(string(r[:MaxShareTitleTemplateRunes]))
	}
	return s
}
