package customfield

// 自定义字段的类型白名单与值校验（P2）。
//
// 这个包不碰数据库、不碰 HTTP：只回答「字段定义的类型 / 范围 / 选项合法吗」
// 和「这个值按该类型能不能存、落库前归一化成什么」。后台写接口、行业包解析、
// 公开出参三处共用同一份规则——任何一处自己写一份，都会出现「包说合法、
// 后台存不进去」或「后台存进去了、端上渲染不了」这种只在客户身上现形的漂移。
//
// 不支持富文本 / 任意 HTML：值是纯文本，端上用 {{value}} 渲染（自动转义）。
// 「显示格式」由类型决定，不由客户写 markup 决定。

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Type 字段类型白名单。新增类型必须同步这里、行业包校验、管理端表单与小程序渲染。
type Type string

const (
	TypeText   Type = "text"
	TypeSingle Type = "single_select"
	TypeMulti  Type = "multi_select"
	TypeDate   Type = "date"
	TypeNumber Type = "number"
)

// Scope 决定值落在哪张表、公开名片上取谁的值：
// company = 企业字段（ company_field_values），employee = 员工字段（ employee_field_values）。
type Scope string

const (
	ScopeCompany  Scope = "company"
	ScopeEmployee Scope = "employee"
)

const (
	MaxKeyLen      = 48
	MaxLabelLen    = 32
	MaxOptions     = 20
	MaxOptionLen   = 40
	MaxTextLen     = 500
	MaxNumberLen   = 32
	MaxStoredValue = 2000
)

var keyPattern = regexp.MustCompile(`^[a-z][a-zA-Z0-9_]{0,47}$`)

func ValidType(v string) bool {
	switch Type(v) {
	case TypeText, TypeSingle, TypeMulti, TypeDate, TypeNumber:
		return true
	}
	return false
}

func ValidScope(v string) bool {
	return Scope(v) == ScopeCompany || Scope(v) == ScopeEmployee
}

func ValidateKey(key string) error {
	if !keyPattern.MatchString(key) {
		return fmt.Errorf("字段 key %q 不合法：小写字母开头，只含字母 / 数字 / 下划线，1~%d 字符", key, MaxKeyLen)
	}
	return nil
}

func ValidateLabel(label string) error {
	n := len([]rune(strings.TrimSpace(label)))
	if n == 0 || n > MaxLabelLen {
		return fmt.Errorf("字段名称 %q 不合法：1~%d 个字", label, MaxLabelLen)
	}
	return nil
}

// NormalizeOptions 解析并校验选项 JSON（数组元素只能是短字符串）。
// NULL / 空串 / null 都归一成 []，让出参稳定是数组而不是 null。
func NormalizeOptions(raw *string) ([]string, error) {
	text := ""
	if raw != nil {
		text = strings.TrimSpace(*raw)
	}
	if text == "" || text == "null" {
		return []string{}, nil
	}
	var opts []string
	if err := json.Unmarshal([]byte(text), &opts); err != nil {
		return nil, fmt.Errorf("选项必须是 JSON 字符串数组：%w", err)
	}
	return validateOptions(opts)
}

func validateOptions(opts []string) ([]string, error) {
	out := make([]string, 0, len(opts))
	seen := map[string]bool{}
	for _, o := range opts {
		o = strings.TrimSpace(o)
		if o == "" || len([]rune(o)) > MaxOptionLen {
			return nil, fmt.Errorf("选项 %q 不合法：1~%d 个字", o, MaxOptionLen)
		}
		if seen[o] {
			return nil, fmt.Errorf("选项 %q 重复", o)
		}
		seen[o] = true
		out = append(out, o)
	}
	if len(out) > MaxOptions {
		return nil, fmt.Errorf("选项有 %d 项，最多 %d 项", len(out), MaxOptions)
	}
	return out, nil
}

// EncodeOptions 把已校验的选项写成稳定的 JSON；非选项类型落库统一为 []。
func EncodeOptions(t Type, opts []string) (string, error) {
	if t != TypeSingle && t != TypeMulti {
		opts = []string{}
	}
	norm, err := validateOptions(opts)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(norm)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// ValidateValue 校验并按类型归一化一个值；空串表示「没填」，任何类型都允许（字段可不填）。
// 返回值即落库值；多选统一为 JSON 数组字符串，数字统一为最短十进制表示。
func ValidateValue(t Type, opts []string, raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", nil
	}
	switch t {
	case TypeText:
		if len([]rune(v)) > MaxTextLen {
			return "", fmt.Errorf("文本超过 %d 个字", MaxTextLen)
		}
		return v, nil
	case TypeDate:
		if _, err := time.Parse("2006-01-02", v); err != nil {
			return "", fmt.Errorf("日期必须是 YYYY-MM-DD 且是真实日期：%q", v)
		}
		return v, nil
	case TypeNumber:
		if len(v) > MaxNumberLen {
			return "", fmt.Errorf("数字过长（最多 %d 字符）", MaxNumberLen)
		}
		n, err := strconv.ParseFloat(v, 64)
		if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
			return "", fmt.Errorf("不是合法数字：%q", v)
		}
		return strconv.FormatFloat(n, 'f', -1, 64), nil
	case TypeSingle:
		for _, o := range opts {
			if v == o {
				return v, nil
			}
		}
		return "", fmt.Errorf("取值 %q 不在选项里", v)
	case TypeMulti:
		var picked []string
		if err := json.Unmarshal([]byte(v), &picked); err != nil {
			return "", fmt.Errorf("多选值必须是 JSON 字符串数组：%w", err)
		}
		norm := make([]string, 0, len(picked))
		seen := map[string]bool{}
		for _, p := range picked {
			p = strings.TrimSpace(p)
			if p == "" || seen[p] {
				continue
			}
			allowed := false
			for _, o := range opts {
				if p == o {
					allowed = true
					break
				}
			}
			if !allowed {
				return "", fmt.Errorf("取值 %q 不在选项里", p)
			}
			seen[p] = true
			norm = append(norm, p)
		}
		if len(norm) == 0 {
			return "", nil
		}
		out, err := json.Marshal(norm)
		if err != nil {
			return "", err
		}
		return string(out), nil
	}
	return "", fmt.Errorf("未知字段类型 %q", t)
}

// DecodeMulti 供端上出参把落库的多选 JSON 还原成数组（保证 [] 而不是 null）。
func DecodeMulti(raw string) []string {
	out := []string{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	if out == nil {
		return []string{}
	}
	return out
}
