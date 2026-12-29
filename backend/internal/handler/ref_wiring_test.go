package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/storage"
	"weichuan/internal/storage/testsupport"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// stubSigner 满足 storage.Uploader + storage.Signer，仅供 signHandler 测试。
type stubSigner struct {
	*storage.LocalUploader
}

func newStubSigner() *stubSigner {
	return &stubSigner{LocalUploader: &storage.LocalUploader{}}
}

func (stubSigner) SignGetURL(key string, _ time.Duration) (string, error) {
	return "SIGNED:" + key, nil
}

// TestSignHandlerRejectsLegacyUploadsRelative 钉住存量清零后，signHandler 不再为
// "/uploads/x.jpg" 这类无归属前缀的历史相对路径签发 URL（必须带 p/ 或 t/<cid>/）。
func TestSignHandlerRejectsLegacyUploadsRelative(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cfg := config.Config{UploadBaseURL: ""}
	// signHandler 拿的是 Resolver：桩用 testsupport.StaticResolver 包一层，
	// 这样本用例仍然只验证「URL → key 反推 + 归属校验」这一件事，不被租户分流干扰。
	h := signHandler(testsupport.NewStaticResolver(newStubSigner(), ""), cfg)

	body, _ := json.Marshal(map[string][]string{"urls": {"/uploads/x.jpg"}})
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/employee/storage/sign", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	h(c)

	require.Equal(t, http.StatusOK, w.Code)
	var resp struct {
		Code int `json:"code"`
		Data struct {
			Signed map[string]string `json:"signed"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp), "响应应为 JSON")
	require.Equal(t, 1, resp.Code, "历史 /uploads/ 相对路径必须拒绝，不能再签发")
	require.Empty(t, resp.Data.Signed)
}
