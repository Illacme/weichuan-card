package model

import (
	"encoding/json"
	"errors"
	"strings"
)

// 企业门户页中间四块的固定 key 与默认顺序（0126）。
// 身份卡 / 头图固定在首屏，底部留资卡片固定在页尾，均不参与排序。
const (
	PortalBlockIntro    = "intro"
	PortalBlockHonors   = "honors"
	PortalBlockShowcase = "showcase"
	PortalBlockStaff    = "staff"
)

// DefaultPortalBlocks 是门户页中间板块的默认顺序，与 0125 之前写死的 WXML 顺序逐字一致。
var DefaultPortalBlocks = []string{
	PortalBlockIntro, PortalBlockHonors, PortalBlockShowcase, PortalBlockStaff,
}

// ErrInvalidPortalOrder 表示写入了非法的门户页板块顺序（整单拒绝，不静默回落）。
var ErrInvalidPortalOrder = errors.New("门户页板块顺序不合法，请重新选择")

// IsValidPortalBlock 判断是否为可排序的中间板块 key。
func IsValidPortalBlock(k string) bool {
	switch k {
	case PortalBlockIntro, PortalBlockHonors, PortalBlockShowcase, PortalBlockStaff:
		return true
	default:
		return false
	}
}

// NormalizePortalOrder 归一化写入侧门户页板块顺序：
//   - 空串 / 纯空白 = 恢复默认（存 ""）；
//   - 否则必须是四个合法 key 各出现一次的全排列，规范化为紧凑 JSON 串；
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
// 空串 / 坏 JSON / 非全排列一律回落到 DefaultPortalBlocks，保证公开接口永远给出合法四键，
// 不让脏数据让访客端漏板块或崩溃。
func ResolvePortalBlocks(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return append([]string(nil), DefaultPortalBlocks...)
	}
	var arr []string
	if err := json.Unmarshal([]byte(s), &arr); err != nil {
		return append([]string(nil), DefaultPortalBlocks...)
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
