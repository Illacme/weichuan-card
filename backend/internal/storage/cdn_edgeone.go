package storage

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// tencentEOVersion EdgeOne（产品代号 teo）的 API 版本，官方文档明确为 2022-09-01。
// 与「腾讯云 CDN」（cdn.tencentcloudapi.com / 2018-06-06）是**两个不同产品**：
// 端点、版本、Action、必填参数全都不同，不能复用同一份配置。
const tencentEOVersion = "2022-09-01"

// tencentEOService TC3 签名 credential scope 里的产品名：取接口域名前缀 teo。
// teo 是全局服务（Region 可选且不参与资源定位），scope 里不带地域段。
const tencentEOService = "teo"

// EdgeOneCDNRefresher EdgeOne 缓存刷新（CreatePurgeTask + TC3-HMAC-SHA256，纯标准库）。
//
// 与 TencentCDNRefresher 的三处关键差异（照抄腾讯云 CDN 会直接失败）：
//  1. 端点 teo.tencentcloudapi.com（不是 cdn.tencentcloudapi.com）；
//  2. 版本 2022-09-01（不是 2018-06-06）；
//  3. **ZoneId 必填**——EdgeOne 按「站点」隔离，不知道站点 ID 就无法刷新，
//     因此它和 Cloudflare / CloudFront 一样需要「资源标识」，不能留空。
//
// 刷新方式用 purge_url（URL 刷新，直接删除节点缓存）。不选 purge_host / purge_all：
// 那两个会把整个域名或整站缓存一起清掉，一次下架误伤全站命中率。
// 单次提交条数受计费套餐配额限制，这里保守按 100 条分批（多数套餐远高于此，
// 分批只会在超大列表时才发生，且失败即停，不浪费配额）。
type EdgeOneCDNRefresher struct {
	SecretID  string // 腾讯云 SecretId（对应通用配置里的 AccessKeyId）
	SecretKey string // 腾讯云 SecretKey
	ZoneID    string // 站点 ID，形如 zone-2noz78a8ev6k（对应「资源标识」）
	Endpoint  string // 默认 teo.tencentcloudapi.com
}

// NewEdgeOneCDNRefresher 构造刷新器；endpoint 为空时默认 teo.tencentcloudapi.com
func NewEdgeOneCDNRefresher(id, secret, zoneID, endpoint string) *EdgeOneCDNRefresher {
	return &EdgeOneCDNRefresher{
		SecretID:  id,
		SecretKey: secret,
		ZoneID:    strings.TrimSpace(zoneID),
		Endpoint:  cdnBaseURL(endpoint, "teo.tencentcloudapi.com"),
	}
}

// Refresh 刷新一组 URL（按 100 条分批；缺凭据或缺站点 ID 直接报错，不发请求）
func (e *EdgeOneCDNRefresher) Refresh(urls []string) error {
	if e.SecretID == "" || e.SecretKey == "" {
		return fmt.Errorf("EdgeOne 未配置 SecretId / SecretKey")
	}
	if e.ZoneID == "" {
		return fmt.Errorf("EdgeOne 需要填站点 ID（资源标识，形如 zone-xxx）")
	}
	return cdnBatch(urls, 100, e.refreshOnce)
}

func (e *EdgeOneCDNRefresher) refreshOnce(urls []string) error {
	payload, err := json.Marshal(map[string]interface{}{
		"ZoneId":  e.ZoneID,
		"Type":    "purge_url",
		"Targets": urls,
	})
	if err != nil {
		return fmt.Errorf("cdn refresh encode: %w", err)
	}
	host := hostOf(e.Endpoint)
	now := time.Now().UTC()
	date := now.Format("2006-01-02")
	ts := strconv.FormatInt(now.Unix(), 10)

	// 规范请求：参与签名的头只有 content-type 与 host（TC3 要求这两个必选）
	const signedHeaders = "content-type;host"
	canonical := strings.Join([]string{
		http.MethodPost,
		"/",
		"",
		"content-type:application/json",
		"host:" + host,
		"",
		signedHeaders,
		sha256Hex(payload),
	}, "\n")
	scope := date + "/" + tencentEOService + "/tc3_request"
	stringToSign := strings.Join([]string{
		"TC3-HMAC-SHA256",
		ts,
		scope,
		sha256Hex([]byte(canonical)),
	}, "\n")

	// 派生密钥：TC3+SecretKey → date → service → tc3_request
	k := hmacSHA256([]byte("TC3"+e.SecretKey), date)
	k = hmacSHA256(k, tencentEOService)
	k = hmacSHA256(k, "tc3_request")
	signature := hmacSHA256Hex(k, stringToSign)

	req, err := http.NewRequest(http.MethodPost, e.Endpoint+"/", strings.NewReader(string(payload)))
	if err != nil {
		return fmt.Errorf("cdn refresh request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Host = host
	req.Header.Set("X-TC-Action", "CreatePurgeTask")
	req.Header.Set("X-TC-Version", tencentEOVersion)
	req.Header.Set("X-TC-Timestamp", ts)
	req.Header.Set("Authorization", fmt.Sprintf(
		"TC3-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		e.SecretID, scope, signedHeaders, signature))

	body, err := cdnDo(req)
	if err != nil {
		return err
	}
	// 成功：{"Response":{"JobId":"...","FailedList":[],"RequestId":"..."}}
	// 失败：{"Response":{"Error":{"Code":"...","Message":"..."},"RequestId":"..."}}
	//
	// FailedList 是「任务已受理、但其中部分 URL 没刷成功」：HTTP 200 且无 Error，
	// 只刷成功一部分时它非空。这种情况必须报错——否则内容下架后个别 URL
	// 仍留在边缘，而下架流程以为成功了，是最难发现的一类「静默失败」。
	var r struct {
		Response struct {
			JobID      string `json:"JobId"`
			FailedList []struct {
				Reason string `json:"Reason"`
				Target string `json:"Target"`
			} `json:"FailedList"`
			Error struct {
				Code    string `json:"Code"`
				Message string `json:"Message"`
			} `json:"Error"`
		} `json:"Response"`
	}
	if json.Unmarshal(body, &r) == nil {
		if r.Response.Error.Code != "" {
			return fmt.Errorf("cdn refresh failed: %s %s", r.Response.Error.Code, r.Response.Error.Message)
		}
		if n := len(r.Response.FailedList); n > 0 {
			first := r.Response.FailedList[0]
			return fmt.Errorf("cdn refresh partial: %d 条未刷新（%s: %s）", n, first.Target, first.Reason)
		}
	}
	return nil
}
