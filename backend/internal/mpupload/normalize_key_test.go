package mpupload

import "testing"

// 凭据弹窗曾用单行 password 框收代码上传密钥：粘贴多行 PEM 时换行被吞成空格，
// 库里就存成「-----BEGIN ...----- MIIxxx -----END ...-----」这种一行形态。
// 内容本身完好，normalizeKey 必须把标记后/前的空格还原成换行，
// 让这类存量密钥无需运营重填即可被 miniprogram-ci 使用。

func TestNormalizeKeyRestoresSwallowedPEMNewlines(t *testing.T) {
	swallowed := "-----BEGIN RSA PRIVATE KEY----- MIIabc -----END RSA PRIVATE KEY-----"
	want := "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"
	if got := normalizeKey(swallowed); got != want {
		t.Errorf("被吞换行的 PEM 应还原\n期望：%q\n实际：%q", want, got)
	}

	// 前后带空白 + CRLF 被吞的形态也要一并还原。
	swallowedMessy := "  -----BEGIN PRIVATE KEY----- MIIxyz -----END PRIVATE KEY-----  "
	wantMessy := "-----BEGIN PRIVATE KEY-----\nMIIxyz\n-----END PRIVATE KEY-----"
	if got := normalizeKey(swallowedMessy); got != wantMessy {
		t.Errorf("带空白的被吞 PEM 应还原\n期望：%q\n实际：%q", wantMessy, got)
	}
}

func TestNormalizeKeyLeavesValidPEMIntact(t *testing.T) {
	// 已经是合法换行的 PEM 不能被二次插入换行（否则 base64 正文被拆坏）。
	valid := "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"
	if got := normalizeKey(valid); got != valid {
		t.Errorf("合法 PEM 不应被改动\n期望：%q\n实际：%q", valid, got)
	}
}

func TestNormalizeKeyLeavesPlainTextIntact(t *testing.T) {
	// 无 BEGIN/END 标记的普通文本（如误贴的 AppSecret）不能被误改。
	plain := "a1b2 c3d4 e5f6"
	if got := normalizeKey(plain); got != plain {
		t.Errorf("普通文本不应被改动\n期望：%q\n实际：%q", plain, got)
	}
}
