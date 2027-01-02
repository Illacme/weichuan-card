package model

import (
	"encoding/json"
	"errors"
	"strings"
)

// 企业门户页中间六块的固定 key 与默认顺序（0126 / 0127 / 0130）。
// 身份卡 / 头图固定在首屏，底部留资卡片固定在页尾，均不参与排序。
// 0130 新增 categories（业绩分类导航），默认关闭，排在末尾；存量五键顺序读侧补 categories，
// 因新单元默认关闭，存量企业渲染顺序与升级前逐字一致。
const (
	PortalBlockIntro      = "intro"
	PortalBlockHonors     = "honors"
	PortalBlockProjects   = "projects"
	PortalBlockServices   = "services"
	PortalBlockStaff      = "staff"
	PortalBlockCategories = "categories"
)

// DefaultPortalBlocks 是门户页中间板块的默认顺序，与升级前写死的 WXML 顺序逐字一致。
var DefaultPortalBlocks = []string{
	PortalBlockIntro, PortalBlockHonors,
	PortalBlockProjects, PortalBlockServices, PortalBlockStaff,
	PortalBlockCategories,
}

// ErrInvalidPortalOrder 表示写入了非法的门户页板块顺序（整单拒绝，不静默回落）。
var ErrInvalidPortalOrder = errors.New("门户页板块顺序不合法，请重新选择")

// IsValidPortalBlock 判断是否为可排序的中间板块 key。
func IsValidPortalBlock(k string) bool {
	switch k {
	case PortalBlockIntro, PortalBlockHonors, PortalBlockProjects, PortalBlockServices, PortalBlockStaff, PortalBlockCategories:
		return true
	default:
		return false
	}
}

// NormalizePortalOrder 归一化写入侧门户页板块顺序：
//   - 空串 / 纯空白 = 恢复默认（存 ""）；
//   - 否则必须是六个合法 key 各出现一次的全排列，规范化为紧凑 JSON 串；
//   - 重复 / 缺项 / 未知 key / 坏 JSON 一律返回 ErrInvalidPortalOrder，调用方整单拒绝。
func NormalizePortalOrder(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	var arr []string
	if err := json.Unmarshal([]byte(s), &arr); err != nil {
		return "", ErrInvalidPortalOrder
	}
	if len(arr) != len(DefaultPortalBlocks) {
		return "", ErrInvalidPortalOrder
	}
	seen := make(map[string]bool, len(DefaultPortalBlocks))
	for _, k := range arr {
		if !IsValidPortalBlock(k) || seen[k] {
			return "", ErrInvalidPortalOrder
		}
		seen[k] = true
	}
	b, err := json.Marshal(arr)
	if err != nil {
		return "", ErrInvalidPortalOrder
	}
	return string(b), nil
}

// ResolvePortalBlocks 解析读侧门户页板块顺序：
//   - 空串 / 坏 JSON / 非法全排列一律回落到 DefaultPortalBlocks；
//   - 兼容 0126 的四键旧值：把 "showcase" 原位展开为 "projects","services"，再补 categories；
//   - 兼容 0127 的五键旧值：末尾补 categories（新单元默认关闭，存量渲染零突变）。
func ResolvePortalBlocks(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return append([]string(nil), DefaultPortalBlocks...)
	}
	var arr []string
	if err := json.Unmarshal([]byte(s), &arr); err != nil {
		return append([]string(nil), DefaultPortalBlocks...)
	}
	// 0126 四键旧值兼容：其余三键 + 一个 showcase
	if len(arr) == 4 {
		showcaseAt := -1
		seen := make(map[string]bool, 4)
		for i, k := range arr {
			if k == "showcase" {
				if showcaseAt >= 0 {
					return append([]string(nil), DefaultPortalBlocks...)
				}
				showcaseAt = i
				continue
			}
			if !IsValidPortalBlock(k) || seen[k] || k == PortalBlockProjects || k == PortalBlockServices {
				return append([]string(nil), DefaultPortalBlocks...)
			}
			seen[k] = true
		}
		if showcaseAt >= 0 && len(seen) == 3 {
			out := make([]string, 0, 6)
			out = append(out, arr[:showcaseAt]...)
			out = append(out, PortalBlockProjects, PortalBlockServices)
			out = append(out, arr[showcaseAt+1:]...)
			out = append(out, PortalBlockCategories)
			return out
		}
	}
	// 0127 五键旧值兼容：末尾补 categories，不打扰已选的五块顺序
	if len(arr) == 5 {
		seen := make(map[string]bool, 5)
		for _, k := range arr {
			if !IsValidPortalBlock(k) || seen[k] || k == PortalBlockCategories {
				return append([]string(nil), DefaultPortalBlocks...)
			}
			seen[k] = true
		}
		if len(seen) == 5 {
			return append(append([]string(nil), arr...), PortalBlockCategories)
		}
	}
	if len(arr) != len(DefaultPortalBlocks) {
		return append([]string(nil), DefaultPortalBlocks...)
	}
	seen := make(map[string]bool, len(DefaultPortalBlocks))
	for _, k := range arr {
		if !IsValidPortalBlock(k) || seen[k] {
			return append([]string(nil), DefaultPortalBlocks...)
		}
		seen[k] = true
	}
	return arr
}
