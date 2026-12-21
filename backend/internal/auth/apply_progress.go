package auth

import (
	"errors"
	"time"

	"weichuan/internal/config"

	"github.com/golang-jwt/jwt/v5"
)

// 申请进度查询凭证：访客提交开通申请后没有登录态，审核在 PC 后台完成，
// 一次性订阅消息只能送一条且用户可能没同意，所以提交时回一个签名凭证，
// 让他在成功页主动回查 pending/approved/rejected。
//
// 载荷只放 applyId / companyId / kind / 有效期：JWT 只是 base64，
// 放 openid、手机号、姓名就等于把 PII 明文塞进用户手机和聊天记录。
// kind 必须是独立值，普通登录令牌不能拿来查别人的申请进度。
const applyProgressKind = "apply-progress"

const applyProgressTTL = 30 * 24 * time.Hour

type applyProgressClaims struct {
	ApplyID   int64  `json:"applyId"`
	CompanyID int64  `json:"companyId"`
	Kind      string `json:"kind"`
	jwt.RegisteredClaims
}

// IssueApplyProgressToken 签发进度查询凭证。签发失败不应阻断提交主流程，
// 调用方拿到空串时只是不显示查询按钮（通知仍可能送达）。
func IssueApplyProgressToken(applyID, companyID int64) (string, error) {
	if applyID <= 0 {
		return "", errors.New("invalid apply id")
	}
	now := time.Now()
	claims := applyProgressClaims{
		ApplyID:   applyID,
		CompanyID: companyID,
		Kind:      applyProgressKind,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(now.Add(applyProgressTTL)),
			IssuedAt:  jwt.NewNumericDate(now),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(config.Load().JWTKey))
}

// ParseApplyProgressToken 校验签名、有效期与 kind，返回申请 id 与所属租户。
// 租户随凭证走，查询时按 (id, companyId) 取行，改 URL 参数换租户也没用。
func ParseApplyProgressToken(token string) (applyID, companyID int64, err error) {
	claims := &applyProgressClaims{}
	parsed, err := jwt.ParseWithClaims(token, claims, func(tk *jwt.Token) (interface{}, error) {
		if _, ok := tk.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return []byte(config.Load().JWTKey), nil
	})
	if err != nil || !parsed.Valid {
		return 0, 0, errors.New("invalid progress token")
	}
	if claims.Kind != applyProgressKind || claims.ApplyID <= 0 || claims.CompanyID <= 0 {
		return 0, 0, errors.New("invalid progress token claims")
	}
	return claims.ApplyID, claims.CompanyID, nil
}

// 企业自助注册申请没有归属租户：提交时 company_id=0，审核通过后才落成企业。
// 因此它的进度凭证用独立 kind，载荷里 companyId 恒为 0，不复用开通申请的签发/解析。
//
// 两条链路严格隔离是安全边界：两张表的自增 id 会各自从 1 开始，若凭证
// 只校验 applyId，拿 A 链路的凭证就能查到 B 链路相同 id 的申请记录。
const companyRegisterProgressKind = "company-register-progress"

// IssueCompanyRegisterProgressToken 签发企业注册申请的进度查询凭证。
// 签发失败不阻断提交：只是不显示查询入口，订阅通知仍可能送达。
func IssueCompanyRegisterProgressToken(applyID int64) (string, error) {
	if applyID <= 0 {
		return "", errors.New("invalid apply id")
	}
	now := time.Now()
	claims := applyProgressClaims{
		ApplyID:   applyID,
		CompanyID: 0, // 注册申请无归属租户，不把任何企业 id 塞进载荷
		Kind:      companyRegisterProgressKind,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(now.Add(applyProgressTTL)),
			IssuedAt:  jwt.NewNumericDate(now),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(config.Load().JWTKey))
}

// ParseCompanyRegisterProgressToken 只接受企业注册进度 kind 的凭证。
// 同时确认 companyId=0，防止有人构造带租户的同类载荷绕过隔离。
func ParseCompanyRegisterProgressToken(token string) (applyID int64, err error) {
	claims := &applyProgressClaims{}
	parsed, err := jwt.ParseWithClaims(token, claims, func(tk *jwt.Token) (interface{}, error) {
		if _, ok := tk.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return []byte(config.Load().JWTKey), nil
	})
	if err != nil || !parsed.Valid {
		return 0, errors.New("invalid progress token")
	}
	if claims.Kind != companyRegisterProgressKind || claims.ApplyID <= 0 || claims.CompanyID != 0 {
		return 0, errors.New("invalid progress token claims")
	}
	return claims.ApplyID, nil
}
