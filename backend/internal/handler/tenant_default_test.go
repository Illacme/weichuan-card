package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 缺省租户从环境变量覆盖，默认 1（第一期朗汇）；正式站克隆成 101 后设 101。
// 这条量尺盯住：配置写错不能把公开接口打到不存在的企业。
func TestDefaultCompanyIDFromEnv(t *testing.T) {
	t.Run("未设置回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "")
		require.EqualValues(t, 1, defaultCompanyID())
	})
	t.Run("合法正整数生效", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "101")
		require.EqualValues(t, 101, defaultCompanyID())
	})
	t.Run("带空白也能解析", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "  101  ")
		require.EqualValues(t, 101, defaultCompanyID())
	})
	t.Run("零和负数回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "0")
		require.EqualValues(t, 1, defaultCompanyID())
		t.Setenv("DEFAULT_COMPANY_ID", "-3")
		require.EqualValues(t, 1, defaultCompanyID())
	})
	t.Run("非数字回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "abc")
		require.EqualValues(t, 1, defaultCompanyID())
	})
}
