package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

// 申请进度查询令牌：访客提交后没有登录态，靠服务端签名令牌回查自己的申请。
// 钉住三件事：能往返、不能拿普通登录令牌冒充、过期令牌必须失效。
// 令牌里不放 openid / 手机号 / 姓名——JWT 载荷只是 base64，谁拿到都能解。
func TestApplyProgressTokenRoundTrip(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	tok, err := IssueApplyProgressToken(42, 7)
	require.NoError(t, err)
	require.NotEmpty(t, tok)

	applyID, companyID, err := ParseApplyProgressToken(tok)
	require.NoError(t, err)
	require.EqualValues(t, 42, applyID)
	require.EqualValues(t, 7, companyID)

	// 载荷里不得出现任何 PII 字段或登录令牌的 typ/role。
	for _, forbidden := range []string{"openid", "phone", "name", "staffId", "access", "\"role\""} {
		require.NotContains(t, tok, forbidden)
	}
}

func TestApplyProgressTokenRejectsLoginToken(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	login, _, _, err := IssueTokens(1, "employee", 1, 7)
	require.NoError(t, err)
	_, _, err = ParseApplyProgressToken(login)
	require.Error(t, err, "登录令牌不能当进度查询凭证")

	// 更狠的一种：伪造一个带 applyId/companyId、但 kind 是登录令牌的载荷。
	// 只看 id 不看 kind 的实现会放行，那样任何登录 token 捏一下就能查进度。
	now := time.Now()
	forged := applyProgressClaims{
		ApplyID:   1,
		CompanyID: 7,
		Kind:      "access",
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
			IssuedAt:  jwt.NewNumericDate(now),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, forged).SignedString([]byte(testJWTKey))
	require.NoError(t, err)
	_, _, err = ParseApplyProgressToken(tok)
	require.Error(t, err, "kind 不符的令牌必须拒绝")
}

func TestApplyProgressTokenRejectsExpired(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	claims := applyProgressClaims{
		ApplyID:   1,
		CompanyID: 7,
		Kind:      applyProgressKind,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Minute)),
			IssuedAt:  jwt.NewNumericDate(time.Now().Add(-time.Hour)),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(testJWTKey))
	require.NoError(t, err)
	_, _, err = ParseApplyProgressToken(tok)
	require.Error(t, err, "过期凭证不能再查进度")
}

// 企业自助注册申请没有归属租户（提交时 company_id=0，建企业后才生成），
// 所以用独立的 kind 与独立的函数，绝不复用带 companyId 的开通申请凭证。
// 两条链路的申请存在不同表，凭证必须严格隔离：拿开通申请的 token 查不到
// 注册申请，反之亦然——否则同一自增 id 会串到另一条申请记录上。
func TestCompanyRegisterProgressTokenRoundTrip(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	tok, err := IssueCompanyRegisterProgressToken(42)
	require.NoError(t, err)
	require.NotEmpty(t, tok)

	applyID, err := ParseCompanyRegisterProgressToken(tok)
	require.NoError(t, err)
	require.EqualValues(t, 42, applyID)

	// 载荷里不得出现任何 PII、管理员账号或登录令牌字段。
	for _, forbidden := range []string{
		"openid", "phone", "contactName", "companyName", "adminUsername",
		"passwordHash", "staffId", "access", "\"role\"",
	} {
		require.NotContains(t, tok, forbidden)
	}
}

func TestCompanyRegisterProgressTokenIsolatedFromOpenApply(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	openTok, err := IssueApplyProgressToken(42, 7)
	require.NoError(t, err)
	_, err = ParseCompanyRegisterProgressToken(openTok)
	require.Error(t, err, "开通申请凭证不能查企业注册进度")

	regTok, err := IssueCompanyRegisterProgressToken(42)
	require.NoError(t, err)
	_, _, err = ParseApplyProgressToken(regTok)
	require.Error(t, err, "企业注册凭证不能查开通申请进度")

	// 普通登录令牌同样不能冒充
	login, _, _, err := IssueTokens(1, "employee", 1, 7)
	require.NoError(t, err)
	_, err = ParseCompanyRegisterProgressToken(login)
	require.Error(t, err, "登录令牌不能当注册进度凭证")

	// 伪造一个带 applyId、但 kind 是开通申请的载荷：只看 id 不看 kind 的实现会放行
	now := time.Now()
	forged := applyProgressClaims{
		ApplyID: 1,
		Kind:    applyProgressKind,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
			IssuedAt:  jwt.NewNumericDate(now),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, forged).SignedString([]byte(testJWTKey))
	require.NoError(t, err)
	_, err = ParseCompanyRegisterProgressToken(tok)
	require.Error(t, err, "kind 不符的令牌必须拒绝")
}

func TestCompanyRegisterProgressTokenRejectsExpired(t *testing.T) {
	t.Setenv("JWT_KEY", testJWTKey)

	claims := applyProgressClaims{
		ApplyID: 1,
		Kind:    companyRegisterProgressKind,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Minute)),
			IssuedAt:  jwt.NewNumericDate(time.Now().Add(-time.Hour)),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(testJWTKey))
	require.NoError(t, err)
	_, err = ParseCompanyRegisterProgressToken(tok)
	require.Error(t, err, "过期凭证不能再查进度")
}
