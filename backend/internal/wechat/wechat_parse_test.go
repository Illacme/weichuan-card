package wechat

import (
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 量尺自检：先证明「真实 errcode」仍然走老路径（带码带文案），
// 否则新守门可能连正常错误都抓不到，等于拿坏掉的尺子量。
func TestGetWXACodeKeepsRealErrCode(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			writeJSON(t, w, map[string]any{"errcode": 12345, "errmsg": "real wechat error"})
		}
	})

	_, err := GetWXACode(testCfg, WXACodeParams{Scene: "staffId=1", Page: "pages/index/index"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "12345")
	require.Contains(t, err.Error(), "real wechat error")
	require.NotContains(t, err.Error(), "err 0:")
}

// 微信网关 502 会回 HTML 错误页：既不是图片也不是 JSON。
// 以前 Unmarshal 吞错 → r 零值 → 报「wxacode err 0: 」，管理员既看不到状态码
// 也看不到原因，只能干猜。现在必须给出 HTTP 状态码 + 可识别的响应前缀。
func TestGetWXACodeReportsHTMLGatewayError(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, "<html><body>502 Bad Gateway from gateway</body></html>")
		}
	})

	_, err := GetWXACode(testCfg, WXACodeParams{Scene: "staffId=1", Page: "pages/index/index"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "无法解析")
	require.Contains(t, err.Error(), "HTTP 502")
	require.Contains(t, err.Error(), "502 Bad Gateway")
	require.NotContains(t, err.Error(), "err 0:")
}

// 空响应体：Unmarshal 报 unexpected end of JSON input，同样会被吞成 err 0。
func TestGetWXACodeReportsEmptyResponse(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			w.WriteHeader(http.StatusOK) // 不写 body
		}
	})

	_, err := GetWXACode(testCfg, WXACodeParams{Scene: "staffId=1", Page: "pages/index/index"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "无法解析")
	require.NotContains(t, err.Error(), "err 0:")
}

// 合法 JSON 但没有 errcode（如 {}）：成功必须是图片，这同样是异常，
// 不能再落回 err 0 的空文案。
func TestGetWXACodeReportsJSONWithoutErrCode(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			writeJSON(t, w, map[string]any{})
		}
	})

	_, err := GetWXACode(testCfg, WXACodeParams{Scene: "staffId=1", Page: "pages/index/index"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "既没返回图片也没返回错误码")
	require.NotContains(t, err.Error(), "err 0:")
}

// 超长错误页不许原样透到错误文案：只留前 120 字节的可读前缀。
func TestGetWXACodeTruncatesResponsePreview(t *testing.T) {
	const marker = "SHOULD-NOT-LEAK-IN-ERROR"
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, strings.Repeat("x", 5000)+marker)
		}
	})

	_, err := GetWXACode(testCfg, WXACodeParams{Scene: "staffId=1", Page: "pages/index/index"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "HTTP 502")
	require.NotContains(t, err.Error(), marker, "响应体尾部不许原样透到错误文案")
	require.Less(t, len(err.Error()), 500, "错误文案不能跟着响应体一起膨胀")
}

// postWX 的吞错更严重：r.ErrCode 留 0 → return b, nil → 网关 HTML 被当成
// 「提审 / 发布 / 内容安全调用成功」。必须返回 error，且不返回假 body。
func TestPostWXRejectsHTMLGatewayError(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, "<html><body>502 Bad Gateway</body></html>")
		}
	})

	b, err := postWX("/wxa/submit_audit", testCfg, map[string]any{}, true)
	require.Error(t, err)
	require.Nil(t, b, "解析失败时不能把网关 HTML 当成功响应交出去")
	require.Contains(t, err.Error(), "submit_audit")
	require.Contains(t, err.Error(), "无法解析")
	require.Contains(t, err.Error(), "HTTP 502")

	// 普通 error 不能被误判成微信业务错误（内容安全 87014 命中走的是另一条路）
	var ae *APIError
	require.False(t, errors.As(err, &ae), "网关故障不是微信业务错误")
}

// 回归：真实 errcode 仍走 APIError，调用方靠 errors.As 判断码。
func TestPostWXKeepsAPIError(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			writeJSON(t, w, map[string]any{"errcode": 87014, "errmsg": "risky content"})
		}
	})

	b, err := postWX("/wxa/msg_sec_check", testCfg, map[string]any{}, true)
	require.Error(t, err)
	require.NotNil(t, b, "业务错误仍回传原始 body，保持既有调用方行为")
	var ae *APIError
	require.True(t, errors.As(err, &ae))
	require.Equal(t, 87014, ae.Code)
}

// postWX 成功时 ErrCode=0 是正常路径（与 getWXACode 不同），不能一并报错。
func TestPostWXAcceptsZeroErrCodeSuccess(t *testing.T) {
	newFakeWX(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cgi-bin/token":
			writeJSON(t, w, map[string]any{"access_token": "tk-1", "expires_in": 7200})
		default:
			writeJSON(t, w, map[string]any{})
		}
	})

	b, err := postWX("/wxa/release", testCfg, map[string]any{}, true)
	require.NoError(t, err)
	require.Contains(t, string(b), "{}")
}

// 静态守门：不许再把 Unmarshal / ReadAll 的错误赋给 _。
func TestWXParseErrorsNotSwallowed(t *testing.T) {
	src, err := os.ReadFile("wechat.go")
	require.NoError(t, err)
	s := string(src)
	require.NotContains(t, s, "_ = json.Unmarshal", "wechat.go 里不许再吞 JSON 解析错误")

	for _, name := range []string{"getWXACode", "postWX"} {
		body := goFuncBody(s, name)
		require.NotEmpty(t, body, "找不到函数 "+name)
		require.NotContains(t, body, "b, _ := io.ReadAll", name+" 不许吞响应体读取错误")
		require.Contains(t, body, "if err := json.Unmarshal(b, &r); err != nil", name+" 必须显式判解析错误")
	}
}

// goFuncBody 按大括号配对取函数体。只用于源码守门，不处理字符串里的大括号——
// 这两个目标函数体里没有（注释里的 JSON 片段在别的函数）。
func goFuncBody(src, name string) string {
	start := strings.Index(src, "func "+name+"(")
	if start < 0 {
		return ""
	}
	brace := strings.Index(src[start:], "{")
	if brace < 0 {
		return ""
	}
	i := start + brace
	depth := 0
	for j := i; j < len(src); j++ {
		switch src[j] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return src[i : j+1]
			}
		}
	}
	return ""
}
