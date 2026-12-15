package customfield

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidateKeyAndLabel(t *testing.T) {
	for _, key := range []string{"ab", "dealerLevel", "store_name2", "a"} {
		require.NoError(t, ValidateKey(key))
	}
	for _, key := range []string{"", "1abc", "Abc", "a-b", "a b", "中文"} {
		require.Error(t, ValidateKey(key), "key %q 必须拒绝", key)
	}
	require.NoError(t, ValidateLabel("代理级别"))
	require.Error(t, ValidateLabel("  "))
}

func TestNormalizeAndEncodeOptions(t *testing.T) {
	opts, err := NormalizeOptions(nil)
	require.NoError(t, err)
	require.Equal(t, []string{}, opts, "NULL 选项必须归一成 [] 而不是 null")

	raw := `["华东", "华南", "华东"]`
	_, err = NormalizeOptions(&raw)
	require.Error(t, err, "重复选项必须拒绝")

	encoded, err := EncodeOptions(TypeSingle, []string{"华东", "华南"})
	require.NoError(t, err)
	require.Equal(t, `["华东","华南"]`, encoded)

	// 非选项类型不偷存选项，避免「以后改成单选时突然冒出旧选项」
	encoded, err = EncodeOptions(TypeText, []string{"华东"})
	require.NoError(t, err)
	require.Equal(t, `[]`, encoded)
}

func TestValidateValueByType(t *testing.T) {
	opts := []string{"华东", "华南"}
	cases := []struct {
		name  string
		typ   Type
		value string
		want  string
		ok    bool
	}{
		{"文本去空白", TypeText, "  门店一号  ", "门店一号", true},
		{"日期真实校验", TypeDate, "2026-02-30", "", false},
		{"日期合法", TypeDate, "2026-12-15", "2026-12-15", true},
		{"数字归一化", TypeNumber, "0012.500", "12.5", true},
		{"数字拒绝 NaN", TypeNumber, "NaN", "", false},
		{"单选不在选项里", TypeSingle, "华北", "", false},
		{"单选命中", TypeSingle, "华东", "华东", true},
		{"多选归一化与去重", TypeMulti, `["华南","华东","华南"]`, `["华南","华东"]`, true},
		{"多选越界", TypeMulti, `["华北"]`, "", false},
		{"多选空数组", TypeMulti, `[]`, "", true},
		{"空串任何类型都合法", TypeDate, "", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ValidateValue(tc.typ, opts, tc.value)
			if !tc.ok {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
		})
	}
	require.Equal(t, []string{"a", "b"}, DecodeMulti(`["a","b"]`))
	require.Equal(t, []string{}, DecodeMulti(""))
}
