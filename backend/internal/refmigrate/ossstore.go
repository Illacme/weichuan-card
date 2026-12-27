package refmigrate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"weichuan/internal/storage"

	"github.com/aliyun/aliyun-oss-go-sdk/oss"
)

// 阿里云 OSS 真桶回填适配器（承接 s3store.go 的三条纪律）。
//
// 为什么 OSS 不能塞进 S3Store：OSS 的签名、分块与路径风格与 S3 不同，硬套
// minio-go 会写出「看似成功、控制台里没有」的对象。这里复用生产上传侧同一套
// storage.NewOssUploader 构造客户端，保证回填与线上写入打的是同一个桶、同一种
// 路径风格。S3Store 仍只处理 minio/s3，NewOSSStore 处理 oss，由 TenantTargetFor
// 按 driver 分派——两条链路都不会静默降级到平台盘。
//
// 凭据与桶方响应同样不进错误文本：oss.ServiceError.Message 可能回显 AccessKey
// 片段，回填命令的输出会被贴进工单长期留存，所以只压成「错误码 + HTTP 状态码」。

// NewOSSStore 构造一家租户的 OSS 回填适配器。只构造客户端，不发起网络请求；
// 「桶到底通不通」由 Stat / Put 的显式错误码报出来，绝不回退平台盘。
func NewOSSStore(cfg S3StoreConfig) (*OSSStore, error) {
	if cfg.CompanyID <= 0 {
		return nil, fmt.Errorf("company_id=%d 不是合法租户（0 是平台自身，没有自有桶）", cfg.CompanyID)
	}
	ep := strings.TrimSpace(cfg.Endpoint)
	bucket := strings.TrimSpace(cfg.Bucket)
	if ep == "" || bucket == "" {
		return nil, fmt.Errorf("企业 %d 的 OSS 桶地址不完整（endpoint / bucket 缺一）", cfg.CompanyID)
	}
	if strings.Contains(ep, "://") {
		return nil, fmt.Errorf("企业 %d 的 OSS endpoint=%q 带了 scheme："+
			"回填命令不经 nginx，这里只要 host[:port]（是否 HTTPS 由 useSsl 决定）",
			cfg.CompanyID, ep)
	}
	// 与 s3store.go 同一条约束：回填命令不经 nginx，无法改写 Host / TLS SNI。
	// OSS 上传侧用 SDK 默认的虚拟主机风格（<bucket>.<endpoint>），若 hostHeader
	// 配的是自有域名，直连就会把对象写向另一个域名或干脆连不上，而后台仍显示成功。
	if host := strings.TrimSpace(cfg.HostHeader); host != "" {
		want := bucket + "." + ep
		if host != want && host != ep {
			return nil, fmt.Errorf("企业 %d 的 hostHeader=%q 与 OSS endpoint=%q 不是同一个域名："+
				"回填命令不经 nginx，无法改写 Host/SNI；客户自有访问域名请配在 CDN 分发的 domain 上，不要改 hostHeader",
				cfg.CompanyID, host, ep)
		}
	}
	if strings.TrimSpace(cfg.AccessKey) == "" || strings.TrimSpace(cfg.SecretKey) == "" {
		return nil, fmt.Errorf("企业 %d 的自有桶凭据不完整（AccessKey / SecretKey 缺一）", cfg.CompanyID)
	}
	scheme := "https://"
	if !cfg.UseSSL {
		scheme = "http://"
	}
	up, err := storage.NewOssUploader(scheme+ep, cfg.AccessKey, cfg.SecretKey,
		bucket, "", 0, nil)
	if err != nil {
		// 构造失败只涉及 endpoint 形态，不含凭据；凭据绝不进错误文本。
		return nil, fmt.Errorf("企业 %d 的 OSS 客户端构造失败（endpoint=%q）：%v",
			cfg.CompanyID, ep, err)
	}
	return NewOSSStoreFromUploader(up)
}

// OSSStore 把一家租户的 OSS 桶实现成 ObjectStore。
type OSSStore struct {
	up *storage.OssUploader
}

// NewOSSStoreFromUploader 从已构造的 OssUploader 包出回填适配器。
// 生产路径由 NewOSSStore 调用；单测可注入指向本地假 OSS 的上传器。
func NewOSSStoreFromUploader(up *storage.OssUploader) (*OSSStore, error) {
	if up == nil || up.Bucket == nil {
		return nil, errors.New("OSS 上传器未初始化（Bucket 为空）")
	}
	return &OSSStore{up: up}, nil
}

// ossErrDigest 把 OSS SDK 错误压成「错误码 + 状态码」，不透出 Message / RequestID / XML。
func ossErrDigest(err error) string {
	var svc oss.ServiceError
	if errors.As(err, &svc) && svc.Code != "" && svc.StatusCode != 0 {
		return fmt.Sprintf("OSS 返回 %s（HTTP %d）", svc.Code, svc.StatusCode)
	}
	if errors.As(err, &svc) && svc.StatusCode != 0 {
		return fmt.Sprintf("OSS 返回 HTTP %d", svc.StatusCode)
	}
	if errors.As(err, &svc) && svc.Code != "" {
		return fmt.Sprintf("OSS 返回 %s", svc.Code)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "请求超时"
	}
	return "网络不可达或协议错误（原始信息未记录，避免把桶方响应体带出去）"
}

func isOSSMissingObject(err error) bool {
	var svc oss.ServiceError
	if errors.As(err, &svc) {
		switch svc.Code {
		case "NoSuchKey", "NotFound":
			return true
		case "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch":
			return false
		}
		return svc.StatusCode == http.StatusNotFound
	}
	return false
}

func (s *OSSStore) Stat(key string) (ObjectInfo, error) {
	if err := validateObjectKey(key); err != nil {
		return ObjectInfo{}, err
	}
	header, err := s.up.Bucket.GetObjectMeta(key)
	if err != nil {
		if isOSSMissingObject(err) {
			return ObjectInfo{}, nil
		}
		return ObjectInfo{}, fmt.Errorf("检查 OSS 对象 %q 失败：%s", key, ossErrDigest(err))
	}
	var size int64
	if v := header.Get("Content-Length"); v != "" {
		size, err = strconv.ParseInt(v, 10, 64)
		if err != nil {
			return ObjectInfo{}, fmt.Errorf("OSS 对象 %q 的 Content-Length 非法：%q", key, v)
		}
	}
	return ObjectInfo{Exists: true, Size: size}, nil
}

func (s *OSSStore) Open(key string) (io.ReadCloser, error) {
	if err := validateObjectKey(key); err != nil {
		return nil, err
	}
	body, err := s.up.Bucket.GetObject(key)
	if err != nil {
		return nil, fmt.Errorf("打开 OSS 对象 %q 失败：%s", key, ossErrDigest(err))
	}
	return body, nil
}

// Put 把对象写进租户 OSS 桶，写完立即回读 size。
// 与 S3Store 同理：挡住「请求打到了一个会回 200 但不真正存储的错误端点」。
func (s *OSSStore) Put(key string, r io.Reader, size int64, contentType string) error {
	if err := validateObjectKey(key); err != nil {
		return err
	}
	if size < 0 {
		return fmt.Errorf("对象 %q 的长度 %d 非法", key, size)
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	if err := s.up.Bucket.PutObject(key, r,
		oss.ContentType(contentType), oss.ContentLength(size)); err != nil {
		return fmt.Errorf("写入 OSS 对象 %q 失败：%s", key, ossErrDigest(err))
	}
	info, err := s.Stat(key)
	if err != nil {
		return fmt.Errorf("写入 %q 后回读失败：%w", key, err)
	}
	if !info.Exists {
		return fmt.Errorf("写入 %q 后回读不到对象（不要重跑，先查桶）", key)
	}
	if info.Size != size {
		return fmt.Errorf("写入 %q 后大小不符：期望 %d 字节，桶里是 %d 字节（不要重跑，先查桶）",
			key, size, info.Size)
	}
	return nil
}

var _ ObjectStore = (*OSSStore)(nil)

// OSSPlatformSource 是只读的平台自有 OSS 桶源（与 PlatformS3Source 对称）。
//
// 两条约束与 S3 源一致：源端只读（Put 显式拒绝），桶不存在必须报桶而不是退化成
// 「源对象不存在」——OSS 的 HEAD 响应同样不带 body，GetObjectMeta 的 404 分不出
// 是对象没有还是桶没有，因此第一次 Stat/Open 前用 IsBucketExist 探一次并缓存。
type OSSPlatformSource struct {
	inner     *OSSStore
	bucket    string
	once      sync.Once
	bucketErr error
}

// NewOSSPlatformSource 构造平台 OSS 源。endpoint 允许带 scheme（与
// cmd/storage-backfill.source_config 一致）或只给 host[:port]（与 ProbeBucket 一致）。
func NewOSSPlatformSource(cfg PlatformS3Config) (*OSSPlatformSource, error) {
	ep := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if ep == "" || strings.TrimSpace(cfg.Bucket) == "" ||
		strings.TrimSpace(cfg.AccessKey) == "" || strings.TrimSpace(cfg.SecretKey) == "" {
		return nil, fmt.Errorf("平台 OSS 源的 endpoint / bucket / AccessKey / SecretKey 不能为空：不回退本地盘")
	}
	if !strings.Contains(ep, "://") {
		scheme := "https://"
		if !cfg.UseSSL {
			scheme = "http://"
		}
		ep = scheme + ep
	}
	up, err := storage.NewOssUploader(ep, cfg.AccessKey, cfg.SecretKey, cfg.Bucket, "", 0, nil)
	if err != nil {
		return nil, fmt.Errorf("平台 OSS 客户端构造失败：%v", err)
	}
	inner, err := NewOSSStoreFromUploader(up)
	if err != nil {
		return nil, err
	}
	return &OSSPlatformSource{inner: inner, bucket: strings.TrimSpace(cfg.Bucket)}, nil
}

func (s *OSSPlatformSource) ensureBucket() error {
	s.once.Do(func() {
		ok, err := s.inner.up.Client.IsBucketExist(s.bucket)
		if err != nil {
			s.bucketErr = fmt.Errorf("平台 OSS 源桶探测失败：%s（检查端点 / 桶名 / 凭据 / 网络）",
				ossErrDigest(err))
			return
		}
		if !ok {
			s.bucketErr = fmt.Errorf("平台 OSS 源桶不存在：这不是「源对象不存在」，" +
				"请核对 storage_bucket / MINIO_BUCKET 是否指向存量对象所在的那个桶")
		}
	})
	return s.bucketErr
}

func (s *OSSPlatformSource) Stat(key string) (ObjectInfo, error) {
	if err := s.ensureBucket(); err != nil {
		return ObjectInfo{}, err
	}
	return s.inner.Stat(key)
}

func (s *OSSPlatformSource) Open(key string) (io.ReadCloser, error) {
	if err := s.ensureBucket(); err != nil {
		return nil, err
	}
	return s.inner.Open(key)
}

// Put 是接口要求的第三个动作，但源端永远不该写。显式拒绝，见文件头第 2 条。
func (s *OSSPlatformSource) Put(key string, _ io.Reader, _ int64, _ string) error {
	return fmt.Errorf("平台 OSS 源是只读的：拒绝写入 %q（回填绝不改动源桶）", key)
}

var _ ObjectStore = (*OSSPlatformSource)(nil)
