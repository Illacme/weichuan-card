package handler

// 用户可见错误文案守门：后端 msg 会经前端 ElMessage / 小程序 wx.showToast
// 直接弹给企业客户或员工，不能把内部实现词和代码标识符带出去。

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestUserFacingMessagesAvoidInternalJargon(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	require.NotEmpty(t, files, "工作目录应是 internal/handler")

	// 抓 c.JSON / fail 等响应里的中文 msg 字面量，注释与日志不在其内
	msgRe := regexp.MustCompile(`"msg":\s*"([^"]*)"`)
	jargonRe := regexp.MustCompile(`租户|companyId|staffId|白名单|数据库错误|裸键|埋点|独立证书墙|互不重复|independent_lock|01\d{2}`)

	for _, name := range files {
		if filepath.Ext(name) != ".go" {
			continue
		}
		b, err := os.ReadFile(name)
		require.NoError(t, err)
		for _, m := range msgRe.FindAllStringSubmatch(string(b), -1) {
			require.False(t, jargonRe.MatchString(m[1]),
				"%s 的返回 msg %q 含内部术语，客户会直接看到（见 docs/commercial-readiness.md）", name, m[1])
		}
	}
}
