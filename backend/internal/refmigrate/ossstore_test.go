package refmigrate

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/nginxsnippet"
	"weichuan/internal/storage"
	"weichuan/internal/storageprofile"

	"github.com/aliyun/aliyun-oss-go-sdk/oss"
	"github.com/stretchr/testify/require"
)

// fakeOSS 只实现 HEAD/PUT/GET 的最小 OSS 端点，不验签名。
// 故意把凭据片段写进错误 XML，用来证明错误文本不会把它带出去（与 fakeS3 同口径）。
type fakeOSS struct {
	mu            sync.Mutex
	objects       map[string][]byte
	headCode      string
	headStatus    int
	putCode       string
	putStatus     int
	bucketMissing bool
	paths         []string
}

func (f *fakeOSS) handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.paths = append(f.paths, r.Method+" "+r.URL.Path)
		w.Header().Set("x-oss-request-id", "fake-request-id")
		// OSS SDK 的 IsBucketExist 走 GET /?prefix=<bucket>&max-keys=1。
		if r.Method == http.MethodGet && r.URL.Path == "/" {
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusOK)
			if f.bucketMissing {
				_, _ = io.WriteString(w, "<ListAllMyBucketsResult><Buckets></Buckets></ListAllMyBucketsResult>")
			} else {
				_, _ = io.WriteString(w, "<ListAllMyBucketsResult><Buckets><Bucket><Name>weichuan</Name></Bucket></Buckets></ListAllMyBucketsResult>")
			}
			return
		}
		key := strings.TrimPrefix(r.URL.Path, "/weichuan/")
		switch r.Method {
		case http.MethodHead:
			if f.headCode != "" {
				w.Header().Set("Content-Type", "application/xml")
				w.WriteHeader(f.headStatus)
				_, _ = io.WriteString(w, "<Error><Code>"+f.headCode+"</Code><Message>"+leakCanary+"</Message></Error>")
				return
			}
			body, ok := f.objects[key]
			if !ok {
				w.Header().Set("Content-Type", "application/xml")
				w.WriteHeader(http.StatusNotFound)
				_, _ = io.WriteString(w, "<Error><Code>NoSuchKey</Code><Message>"+leakCanary+"</Message></Error>")
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(http.StatusOK)
		case http.MethodPut:
			if f.putCode != "" {
				w.Header().Set("Content-Type", "application/xml")
				w.WriteHeader(f.putStatus)
				_, _ = io.WriteString(w, "<Error><Code>"+f.putCode+"</Code><Message>"+leakCanary+"</Message></Error>")
				return
			}
			body, _ := io.ReadAll(r.Body)
			f.objects[key] = body
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			body, ok := f.objects[key]
			if !ok {
				w.Header().Set("Content-Type", "application/xml")
				w.WriteHeader(http.StatusNotFound)
				_, _ = io.WriteString(w, "<Error><Code>NoSuchKey</Code><Message>"+leakCanary+"</Message></Error>")
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(body)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}
}

// newTestOSSStore 注入指向本地假 OSS 的上传器（ForcePathStyle，免真实 DNS）。
func newTestOSSStore(t *testing.T, srv *httptest.Server) *OSSStore {
	t.Helper()
	client, err := oss.New(strings.TrimPrefix(srv.URL, "http://"), "ak", "sk", oss.ForcePathStyle(true))
	require.NoError(t, err)
	b, err := client.Bucket("weichuan")
	require.NoError(t, err)
	st, err := NewOSSStoreFromUploader(&storage.OssUploader{Client: client, Bucket: b})
	require.NoError(t, err)
	return st
}

func TestOSSStorePutStatOpen(t *testing.T) {
	f := &fakeOSS{objects: map[string][]byte{}}
	srv := httptest.NewServer(f.handler())
	defer srv.Close()
	st := newTestOSSStore(t, srv)

	info, err := st.Stat("t/7/hello.png")
	require.NoError(t, err)
	require.False(t, info.Exists, "空桶里对象不存在应当返回 Exists=false 而不是错误")

	payload := []byte("hello oss backfill")
	require.NoError(t, st.Put("t/7/hello.png", bytes.NewReader(payload), int64(len(payload)), "image/png"))

	info, err = st.Stat("t/7/hello.png")
	require.NoError(t, err)
	require.True(t, info.Exists)
	require.Equal(t, int64(len(payload)), info.Size)

	rc, err := st.Open("t/7/hello.png")
	require.NoError(t, err)
	got, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.NoError(t, rc.Close())
	require.Equal(t, payload, got)
	require.Contains(t, f.paths, "PUT /weichuan/t/7/hello.png")
}

func TestOSSStorePutChecksSizeAfterWrite(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("x-oss-request-id", "fake-request-id")
		if r.Method == http.MethodHead {
			w.Header().Set("Content-Length", "3")
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	client, err := oss.New(strings.TrimPrefix(srv.URL, "http://"), "ak", "sk", oss.ForcePathStyle(true))
	require.NoError(t, err)
	b, err := client.Bucket("weichuan")
	require.NoError(t, err)
	st, err := NewOSSStoreFromUploader(&storage.OssUploader{Client: client, Bucket: b})
	require.NoError(t, err)

	err = st.Put("t/7/hello.png", bytes.NewReader([]byte("hello")), 5, "image/png")
	require.ErrorContains(t, err, "大小不符")
}

func TestOSSStoreErrorsDoNotLeakCredentials(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("x-oss-request-id", "fake-request-id")
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, "<Error><Code>InvalidAccessKeyId</Code><Message>"+leakCanary+"</Message></Error>")
	}))
	defer srv.Close()
	client, err := oss.New(strings.TrimPrefix(srv.URL, "http://"), "ak", "sk", oss.ForcePathStyle(true))
	require.NoError(t, err)
	b, err := client.Bucket("weichuan")
	require.NoError(t, err)
	st, err := NewOSSStoreFromUploader(&storage.OssUploader{Client: client, Bucket: b})
	require.NoError(t, err)

	// HEAD 响应按规范不带 body，OSS SDK 可能只拿到状态码；无论哪种都不透出 XML 里的凭据片段。
	_, err = st.Stat("t/7/hello.png")
	require.Error(t, err)
	require.Contains(t, err.Error(), "403")
	require.NotContains(t, err.Error(), leakCanary)

	err = st.Put("t/7/hello.png", bytes.NewReader([]byte("x")), 1, "image/png")
	require.Error(t, err)
	require.Contains(t, err.Error(), "InvalidAccessKeyId")
	require.NotContains(t, err.Error(), leakCanary)

	_, err = st.Open("t/7/hello.png")
	require.Error(t, err)
	require.NotContains(t, err.Error(), leakCanary)
}

func TestOSSStoreRejectsBadKeyWithoutRequest(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	client, err := oss.New(strings.TrimPrefix(srv.URL, "http://"), "ak", "sk", oss.ForcePathStyle(true))
	require.NoError(t, err)
	b, err := client.Bucket("weichuan")
	require.NoError(t, err)
	st, err := NewOSSStoreFromUploader(&storage.OssUploader{Client: client, Bucket: b})
	require.NoError(t, err)

	_, err = st.Stat("../escape.png")
	require.Error(t, err)
	_, err = st.Open("../escape.png")
	require.Error(t, err)
	err = st.Put("../escape.png", bytes.NewReader([]byte("x")), 1, "image/png")
	require.Error(t, err)
}

func TestNewOSSStoreValidatesConfig(t *testing.T) {
	base := S3StoreConfig{
		CompanyID: 7, Driver: "oss", Endpoint: "oss-cn-hangzhou.aliyuncs.com",
		Bucket: "wc-t7", UseSSL: true, AccessKey: "ak", SecretKey: "sk",
	}
	_, err := NewOSSStore(base)
	require.NoError(t, err)

	cases := []struct {
		name   string
		mutate func(*S3StoreConfig)
	}{
		{"company_id=0", func(c *S3StoreConfig) { c.CompanyID = 0 }},
		{"endpoint 为空", func(c *S3StoreConfig) { c.Endpoint = "" }},
		{"bucket 为空", func(c *S3StoreConfig) { c.Bucket = "" }},
		{"endpoint 带 scheme", func(c *S3StoreConfig) { c.Endpoint = "https://oss-cn-hangzhou.aliyuncs.com" }},
		{"凭据缺一", func(c *S3StoreConfig) { c.SecretKey = "" }},
		{"hostHeader 是自有 CDN 域名", func(c *S3StoreConfig) { c.HostHeader = "img.customer.example.com" }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := base
			c.mutate(&cfg)
			_, err := NewOSSStore(cfg)
			require.Error(t, err)
		})
	}
	// 虚拟主机风格下，hostHeader 允许等于 endpoint 或 <bucket>.<endpoint>。
	cfg := base
	cfg.HostHeader = "wc-t7.oss-cn-hangzhou.aliyuncs.com"
	_, err = NewOSSStore(cfg)
	require.NoError(t, err)
}

func TestTenantTargetForDispatchesOSS(t *testing.T) {
	db := newTenantDB(t)
	sp := model.StorageProfile{
		Name: "客户 OSS", Driver: nginxsnippet.DriverOSS,
		Endpoint: "oss-cn-hangzhou.aliyuncs.com", Bucket: "wc-t7",
		UseSSL: true, AccessKey: "ak", SecretKey: "sk", PublicRead: true,
		Status: "active", Version: 1,
	}
	require.NoError(t, db.Create(&sp).Error)
	require.NoError(t, db.Create(&model.StorageBinding{TenantID: 7, StorageProfileID: sp.ID}).Error)
	prof := storageprofile.New(db)

	st, err := TenantTargetFor(prof)(7)
	require.NoError(t, err, "driver=oss 应走 OSSStore 而不是报暂不支持")
	_, ok := st.(*OSSStore)
	require.True(t, ok)
}

func TestOSSPlatformSourceReadOnly(t *testing.T) {
	f := &fakeOSS{objects: map[string][]byte{"shared-logo.png": []byte("logo")}}
	srv := httptest.NewServer(f.handler())
	defer srv.Close()

	st, err := NewPlatformSource(PlatformS3Config{
		Driver: "oss", Endpoint: strings.TrimPrefix(srv.URL, "http://"),
		Bucket: "weichuan", AccessKey: "ak", SecretKey: "sk", UseSSL: false,
	})
	require.NoError(t, err)
	_, ok := st.(*OSSPlatformSource)
	require.True(t, ok)

	info, err := st.Stat("shared-logo.png")
	require.NoError(t, err)
	require.True(t, info.Exists)
	require.Equal(t, int64(4), info.Size)

	rc, err := st.Open("shared-logo.png")
	require.NoError(t, err)
	got, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.NoError(t, rc.Close())
	require.Equal(t, []byte("logo"), got)

	err = st.Put("shared-logo.png", bytes.NewReader([]byte("mutated")), 7, "image/png")
	require.ErrorContains(t, err, "只读")
	require.Equal(t, []byte("logo"), f.objects["shared-logo.png"], "源桶绝不能被回填改写")
}

func TestOSSPlatformSourceBucketMissingIsNotObjectMissing(t *testing.T) {
	f := &fakeOSS{objects: map[string][]byte{}, bucketMissing: true}
	srv := httptest.NewServer(f.handler())
	defer srv.Close()

	st, err := NewOSSPlatformSource(PlatformS3Config{
		Driver: "oss", Endpoint: srv.URL + "/", // 带 scheme 也接受，与 CLI 档案口径一致
		Bucket: "weichuan", AccessKey: "ak", SecretKey: "sk",
	})
	require.NoError(t, err)
	_, err = st.Stat("shared-logo.png")
	require.ErrorContains(t, err, "源桶不存在")
	require.NotContains(t, err.Error(), leakCanary)
}
