// Package setting 系统运行参数的「后台可视化配置」基础设施。
//
// 设计目标（与产品诉求对齐）：
//   - 把过去散落在 config.go / main.go / storage.go / auth.go 等处的「写死值」
//     收敛为一张 sys_setting 表，平台超管可在 PC 后台「系统设置」界面统一维护。
//
// 配置项分三档（按「改错能否自愈」与「泄漏爆炸半径」划分，不是按「是否敏感」一刀切）：
//  1. 常规项：保存即时生效（运行时内存缓存 + 即时回写），如品牌名 / 上传上限 / 特性开关；
//  2. 需重启项（Restart）：云存储与 CDN 凭据、上传基址等。它们要在启动时建客户端，
//     保存后需重启进程才生效；凭据写错不会让系统不可达——改回来重启即可自愈；
//  3. 只读项（ReadOnly）：DB_DSN / JWT_KEY / Cookie 安全。它们一旦改错就会把
//     「改回来的入口」一起弄丢（连不上库 → 读不出配置；会话全失效 → 登不进后台），
//     因此只能在界面**掩码展示当前值**并提示改法，实际修改走环境变量 + 重启。
//
// 约定：
//   - 所有「可后台配置项」必须在 registry 登记（含类型与默认值），前端分组表单与之对应；
//     新增可配置项 = 在 registry 追加一行 + 前端加一项，缺省值会在 Init 时自动 seed 进库。
//   - 取值一律带默认值：库未初始化 / 该 key 缺失 时回落默认值，保证任意阶段调用都安全。
//   - 空串 = 「未在界面设置」，读取时回退同名环境变量（见 config.OverlayFromSettings）。
package setting

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"

	"weichuan/internal/pii"

	"gorm.io/gorm"
)

// Setting 系统设置表（key-value 带类型与分组）。
type Setting struct {
	ID          uint   `gorm:"primaryKey" json:"-"`
	Key         string `gorm:"uniqueIndex;size:64" json:"key"`
	Group       string `gorm:"size:32;index" json:"group"`
	Value       string `gorm:"type:text" json:"value"`
	Type        string `gorm:"size:16" json:"type"` // int | string | bool | string_slice
	Description string `gorm:"type:text" json:"description"`
}

// TableName 显式指定表名（避免 GORM 复数化）。
func (Setting) TableName() string { return "sys_setting" }

// def 单条可配置项的静态定义（类型契约 + 默认值 + 文案 + 生效方式元数据）。
type def struct {
	Key, Group, Type, Value, Desc string
	// Name 中文名：界面主标签。商业产品的配置页不能把 snake_case 的 key
	// 当标签甩给运营看（key 降级为次要灰字，排查日志/环境变量时仍可对照）。
	Name string
	// Secret：敏感项。接口只回传掩码（Mask），真实值永不出现在响应里；
	// 界面提交掩码或缺省表示「不改动」，提交空串表示「清掉、回退环境变量」。
	Secret bool
	// Restart：保存后需重启进程才生效（需在启动时建客户端的项，如对象存储 / CDN）。
	Restart bool
	// ReadOnly：只读项。不落库、不可通过接口修改，只能改环境变量后重启
	//（改错会把「改回来的入口」一起弄丢的项，见包注释第 3 档）。
	ReadOnly bool
	// EnvVar：对应环境变量名。界面据此提示改法；未设置时回退该环境变量。
	EnvVar string
	// Options 枚举候选值（可选）：界面据此渲染下拉而不是文本框，
	// 与 Validate 的 oneOf 同源——写在一处旁边，改值时一起改，
	// 避免出现「下拉能选、保存被拒」或反之（2026-10-22 用户实测：
	// storage_driver 有 oneOf 校验却渲染成文本框，填错只能靠保存时报错）。
	Options []string
	// PathKind 标记这是「服务端路径」类配置（node_bin / module_dir / source_dir），
	// 驱动界面在文本框旁渲染一个「浏览服务器目录」按钮（见 pathpick 包）。
	// 空串表示不是路径类。它解决的不是「能不能输入」，而是「在服务器上挑路径」——
	// 浏览器原生的文件框选的是客户端机器，对指向服务器的这些配置毫无意义。
	PathKind string
	// Validate 业务校验（可选）：**类型之外**的取值约束（上下限 / 枚举 / URL 前缀 /
	// 租户是否存在）。只给「填错会造成大面积故障或把自己锁住」的项加，不做普遍校验——
	// 处处拦截会让运营改个配置处处碰壁，不如让它自愈（见 validate.go 的包注释）。
	// 需要查库的校验也走这里，db 为当前库连接（未初始化时为 nil，校验需自行跳过）。
	Validate func(db *gorm.DB, value string) error
}

// Mask 敏感项在接口响应里的掩码（界面据此显示「已配置」，不回传真实值）。
const Mask = "******"

// KeyPlatformStorageProfileID 指向 platform_primary 内置档案的 sys_setting 指针。
// 连接信息本身在 storage_profiles 里，这里只回答「平台实例用哪一套」。
const KeyPlatformStorageProfileID = "platform_storage_profile_id"

// KeyPlatformDeliveryProfileID 指向 platform_primary 内置**分发**档案的指针（迁移 0060）。
// CDN 刷新凭据本身在 delivery_profiles 里，这里只回答「平台对象用哪一套刷新器」。
const KeyPlatformDeliveryProfileID = "platform_delivery_profile_id"

// 公开接口缓存的两项配置键（供 handler 读取，避免各处散落字符串字面量）。
// TTL 决定 Cache-Control 的 max-age / s-maxage（0 = 关闭缓存，回 no-store）；
// Version 由后台「立即刷新缓存」原子递增，小程序作为 ?cv=N 附加到被缓存的 GET 上，
// 用新缓存键绕过已缓存的旧副本（无需 CDN 厂商凭据）。
const (
	KeyPublicCacheTTL     = "public_cache_ttl_seconds"
	KeyPublicCacheVersion = "public_cache_version"
)

// Item 后台「系统设置」渲染用 DTO。
// 与 DB 模型 Setting 分开，避免把 secret 的真实值随表结构一并序列化出去。
type Item struct {
	Key         string `json:"key"`
	Name        string `json:"name"` // 中文名（界面主标签；为空时前端回落显示 key）
	Group       string `json:"group"`
	Type        string `json:"type"` // int | string | bool | string_slice
	Description string `json:"description"`
	// Value 当前值：敏感项恒为 Mask（已配置）或空串（未配置）。
	Value    string `json:"value"`
	Secret   bool   `json:"secret"`
	Restart  bool   `json:"restart"`
	ReadOnly bool   `json:"readOnly"`
	EnvVar   string `json:"envVar"`
	// Options 枚举候选值（仅枚举项有）：界面据此渲染下拉。omitempty 保证
	// 旧客户端（不认这个字段）与大多数项（无候选值）的响应形状不变。
	Options    []string `json:"options,omitempty"`
	PathKind   string   `json:"pathKind,omitempty"` // 服务端路径类配置（node_bin/module_dir/source_dir），驱动界面渲染浏览按钮
	Configured bool     `json:"configured"`         // 是否有有效值（库值 / 环境变量 / 进程内缺省）
}

// registry 全量「可后台配置项」清单：新增可配置项只在此追加一行即可。
// 分组（group）直接对应前端「系统设置」的分组表单：
//
//	general    通用（品牌名）
//	miniprogram 小程序（默认基址 / 独立版锁定租户）
//	upload     上传（单文件上限 / 允许扩展名 / 各类签名有效期）
//	wechat     微信（小程序码 TTL / AppID / AppSecret / 代码上传密钥）
//	mpupload   后台上传小程序代码（Node / miniprogram-ci / 源码目录 / 超时）
//	auth       登录与令牌（令牌有效期 / 登录与刷新限流）
//	storage    主存储（部署期目录 / 镜像总闸 / 配额与上传限制；连接信息在档案里）
//	stats      数据统计（埋点/审计日志保留与清理；均为可写项，别放在 security 只读组里）
//	security   安全与基础设施（只读：DB 连接串 / JWT 密钥 / Cookie / PII 密钥）
//	feature    特性开关（Prometheus 指标 / 独立版企业锁定）
//	license    授权（服务商自己的平台授权 + 新租户试用天数 / 席位 / 是否自动试用）
var registry = []def{
	{Key: "brand_name", Group: "general", Type: "string", Value: "微传名片",
		Name: "品牌名称",
		Desc: "显示在后台侧边栏、登录页和浏览器标签页上的名字。改完立即生效。"},
	{Key: "miniprogram_base_url", Group: "miniprogram", Type: "string",
		Name:     "小程序接口基址",
		Validate: httpURLOrEmpty(),
		// 说清「填错会怎样」比只说格式有用：这是首配最容易填错、且错了表现最远的一项。
		// 必须写 https：微信生产环境只收 https（http 仅本地开发关域名校验时可用），
		// 后端校验放行 http 是「可自愈」哲学，文案不能据此说 http 也能用——
		// 与向导的 httpsOnly 规则、悬浮提示同一口径（2026-10-22 全量核查统一）。
		Desc: "小程序访问后端的地址，必须是小程序能访问到的公网 https 地址（例：https://api.example.com；仅本地开发且关闭了域名校验才可用 http://）。留空则小程序用自己内置的地址——首次部署务必填对，填错小程序会连不上后端。"},
	// 缺省租户过去只存在于部署侧 DEFAULT_COMPANY_ID，运营在后台找不到入口。
	// 刻意不设 Value（seed 写入空串）=「未在界面设置」：升级时正式站既有的
	// DEFAULT_COMPANY_ID=101 继续生效，直到有人在界面显式填值才接管。
	{Key: "default_company_id", Group: "miniprogram", Type: "string", EnvVar: "DEFAULT_COMPANY_ID",
		Name:     "缺省租户",
		Validate: companyEnabledOrEmpty,
		Desc:     "访客直接打开平台版小程序（没有从扫码 / 分享链接进来、没带企业 ID）时看哪家企业的内容，访客自助提交的开通申请也归到这家企业。填「企业管理」里存在且启用的企业 ID；留空则使用部署环境的 DEFAULT_COMPANY_ID，部署也没配时默认 1 号企业。改完立即生效，不用重启。企业自有小程序在源码里写死了企业 ID，不受这一项影响。"},
	// ---- 平台小程序：访客自助注册企业 ----
	//
	// 只对平台级小程序（源码 SOURCE_COMPANY_ID=0）生效；企业自有小程序写死企业，
	// 端上据此不渲染注册入口，无需后端按企业拦截。默认关 = 运营主动开启才出现入口。
	{Key: "mp_register_enabled", Group: "miniprogram", Type: "bool", Value: "false",
		Name: "开放企业自助注册",
		Desc: "平台级小程序的「我的」页是否显示「注册我的企业」入口。默认关闭；开启后访客可提交企业注册申请。企业自有小程序不受此项影响（其源码写死企业，不显示该入口）。关闭只隐藏入口，不撤销已提交申请。"},
	{Key: "mp_register_auto_approve", Group: "miniprogram", Type: "bool", Value: "false",
		Name: "注册申请免审核自动开通",
		Desc: "访客提交企业注册申请后是否立即自动开通：建企业、建管理员账号（申请人自设的账号密码）、落试用授权，申请人马上能登录定制名片。默认关闭 = 申请进入平台超管审核队列，通过后开通。开启前请确认已配好审核结果订阅模板，否则申请人收不到开通通知。随时可改，只影响之后提交的申请。"},
	// ---- 公开接口缓存（小程序 / CDN / 反代共享）----
	//
	// 这两项管的是 /api/card、/api/achievements、/api/projects、/api/services、
	// /api/home-layout、/api/public/portal-companies 六条公开只读接口的 HTTP 缓存
	// 策略，与「存储与分发 → CDN 缓存刷新」（那是刷静态资源 URL）不是一层。缓存由
	// Cache-Control 的 max-age / s-maxage 控制：wx.request 不利用 HTTP 缓存，
	// 真正受益的是 CDN / 反代——同一个访客反复进出首页时，重复回源被挡在边缘。
	//
	// TTL 可填 0~3600；**0 = 关闭缓存**（回 no-store，而不是 max-age=0，
	// 后者在部分边缘节点上仍有缓存歧义）。默认刻意取 0：新装零外部前置，不必先配
	// EdgeOne 六条缓存规则就能用；需要挡重复回源再显式开启，并按需配边缘规则。
	{Key: "public_cache_ttl_seconds", Group: "miniprogram", Type: "int", Value: "0",
		Name:     "公开接口缓存时长",
		Validate: intRange(0, 3600),
		Desc:     "小程序名片 / 案例 / 服务 / 首页布局 / 门户可见企业这六条公开接口在 CDN / 反代上的缓存时长（秒），可填 0~3600，默认 0 = 关闭缓存（每次都回源、改完立刻可见）。填正数才启用缓存，把访客反复进出首页的重复请求挡在边缘，同时需在 EdgeOne 按六条精确路径建缓存规则。后台改了内容又不想等缓存过期，用本页顶部的「立即刷新缓存」。"},
	// 缓存版本号：端上把它作为 ?cv=N 附加到被缓存的公开 GET 上。HTTP 缓存没有
	// 「服务端主动失效」能力（除非接 CDN 厂商 purge API），新缓存键是唯一不依赖
	// 厂商凭据、本地 / 任意 CDN 都生效的刷新手段。Bump 用 SQL 原子递增，避免
	// 多人同时点刷新时互相覆盖。默认 1，由 seedDefaults 落库。
	//
	// 不把它塞进 SETTINGS registry 供界面改：它是「刷新动作」的内部状态，暴露成
	// 输入框只会让人手填乱版本。但必须在 registry 登记才能 seed + 走 Upsert 的
	// 类型契约，故登记但不放进前端分组展示（前端按 group 渲染，这里没有对应控件）。
	{Key: "public_cache_version", Group: "miniprogram", Type: "int", Value: "1",
		Name: "公开接口缓存版本",
		Desc: "内部使用：每次点「立即刷新缓存」自动 +1，小程序据此换缓存键绕过旧缓存。无需手工修改。"},
	{Key: "upload_max_mb", Group: "upload", Type: "int", Value: "10",
		Name:     "单张图片大小上限",
		Validate: intRange(1, 1024),
		Desc:     "单张图片最大能传多大（MB），可填 1~1024。超过这个大小的图片会被直接拒绝。"},
	{Key: "upload_allow_ext", Group: "upload", Type: "string_slice", Value: "png,jpg,jpeg,gif,webp,mp4",
		Name: "允许上传的文件类型",
		Desc: "允许上传的文件后缀，小写、用英文逗号分隔（例：png,jpg,webp,mp4）。不在这个名单里的文件会被拒绝。"},
	// 视频单独一个上限：图片 10MB 够用，视频动辄几十上百 MB。
	// 若复用 upload_max_mb，为迁就视频把上限拉到 100MB，等于把图片的限制一起放开
	// （误传超大图片、占满磁盘都更难收场），故两条线分开。
	//
	// 两条链路都要认这个值：直传预签名由对象存储直接收文件，服务端看不到内容，
	// 只能靠前端预校验；而**直传失败回退成 multipart 时**，服务端
	// storage.checkFile 会按扩展名改用这个上限（VideoUploadLimitBytes）。
	// 早先只做了前半段，结果后台填 100MB、界面也写「≤100MB」，
	// 用户选完文件却被服务端按图片的 10MB 拒掉，提示「文件过大，上限 10 MB」。
	{Key: "upload_video_max_mb", Group: "upload", Type: "int", Value: "100",
		Name:     "单个视频大小上限",
		Validate: intRange(1, 2048),
		Desc:     "单个视频最大能传多大（MB），可填 1~2048。视频单独设上限，图片仍受「单张图片大小上限」约束。"},
	// 签名有效期：直传 PUT 与私有桶 GET 的限时链接时长。太短前端还没传完就过期，
	// 太长等于把对象存储写成公开读，故留界面可调，但代码内有下限兜底。
	{Key: "presign_put_ttl_minutes", Group: "upload", Type: "int", Value: "15",
		Name: "直传链接有效期",
		// 兜底语义写准：填 0 / 负数不是夹到 1 分钟，而是回落 registry 的缺省值
		// （见 signTTL）。写「最短 1 分钟」会让人以为 0 会被当成 1，与实际不符。
		Desc: "上传文件时生成的临时直传链接能用多久（分钟）。太短可能传到一半就过期；填 0 或负数会回到默认 15 分钟。"},
	{Key: "sign_get_ttl_minutes", Group: "upload", Type: "int", Value: "30",
		Name: "签名下载链接有效期",
		Desc: "把对象地址换成限时下载链接的有效期（分钟）：小程序或第三方要临时地址时用到，与桶是否私有无关。填 0 或负数会回到默认 30 分钟。"},
	{Key: "wxacode_env_version", Group: "wechat", Type: "string", Value: "release",
		Name:     "小程序码环境版本",
		Options:  []string{"release", "trial", "develop"},
		Validate: oneOf("release", "trial", "develop"),
		// 为什么需要这一项：微信的 getwxacodeunlimit 按「环境版本」出码，并且会校验
		// page 是否存在于**该版本**（check_path 默认 true）。小程序还没发布正式版时，
		// 任何 release 码都会回 41030 invalid page——验收 / 内测阶段就卡在这里。
		// 出码时若选 trial/dev，同时关掉 page 校验（体验版与现网的页面集合不同，
		// 校验只会误拒），见 internal/wechat/wechat.go 的 WXACodeParams。
		Desc: "生成的码指向哪个版本的小程序：release=正式版（默认，要求小程序已发布，否则报 41030）、trial=体验版（**正式版未发布时选它**，仅体验成员可打开）、develop=开发版（开发者工具调试用）。"},
	{Key: "wxacode_ttl_hours", Group: "wechat", Type: "int", Value: "720",
		Name: "小程序码缓存时长",
		Desc: "生成的小程序码图片缓存多久（小时），到期后会自动重新生成。默认 720（约 30 天）；填 0 会回落到部署环境的 WXACODE_TTL_HOURS 或内置默认值，不会把缓存关掉。"},
	{Key: "wxacode_sign_ttl_minutes", Group: "wechat", Type: "int", Value: "60",
		Name: "小程序码签名链接有效期",
		Desc: "私有存储里小程序码的临时访问链接能用多久（分钟）。填 0 或负数会回到默认 60 分钟。"},
	{Key: "wxacode_rate_limit_per_min", Group: "wechat", Type: "int", Value: "30",
		Name: "微信公开接口频率限制",
		// 为什么要有这一项：小程序码接口是公开的（访客扫码看名片就要取，不能挂鉴权），
		// 微信身份换取（/api/wechat/openid）同样公开且 companyId 由客户端自填，
		// 而每次调用都会真打微信接口（有配额），staffId / code 又可枚举。
		// 按客户端 IP 计数：扫号正是靠换 staffId / code 放大调用量的，
		// 若按业务参数分桶，每个 id 各请求一次就绕过去了。
		// 两个端点共用这个阈值但各自独立计数：打开二维码不会吃掉登录配额。
		Desc: "同一个 IP 每分钟最多调用几次微信公开接口（小程序码 + 身份换取，各自独立计数），防止有人批量扫号把微信配额打光。正常分享点开远达不到这个频率。填 0 或负数会回到默认 30 次——不会把这道防护关掉。"},
	{Key: "wx_appid", Group: "wechat", Type: "string", EnvVar: "WX_APPID",
		Name: "小程序 AppID",
		Desc: "微信小程序的 AppID，用来生成小程序码和做微信登录。留空则使用部署环境里配置的值（环境变量 WX_APPID 或配置文件）。"},
	{Key: "wx_appsecret", Group: "wechat", Type: "string", Secret: true, EnvVar: "WX_APPSECRET",
		Name: "小程序 AppSecret",
		Desc: "微信小程序的 AppSecret，用来生成小程序码。属于敏感信息，界面不会显示已保存的内容，填新值即覆盖。留空则使用部署环境里配置的值（环境变量 WX_APPSECRET 或配置文件）。"},
	{Key: "wx_upload_key", Group: "wechat", Type: "string", Secret: true,
		Name: "小程序代码上传密钥",
		Desc: "在微信公众平台 → 开发管理 → 开发设置 → 小程序代码上传 下载的 .key 文件内容，整个粘贴进来。这是把代码传到微信的唯一凭证，与 AppSecret 不是同一把钥匙（AppSecret 只能调提审/发布接口，传不了代码）。企业独立版的小程序请在「企业管理 → 凭据」里各配各的，这里配的是平台全局那一份。属于敏感信息，界面不会显示已保存的内容。"},
	// ---- 微信消息推送（图片内容安全的结论从这里回来）----
	// 为什么要单独两项：图片检测只有异步接口，送出去只拿到 trace_id，
	// 判定结果由微信推回来。没有推送配置时「送检能成功、结论永远收不到」——
	// 记录会永久停在待结论，比不送检更容易误导人（见 mediachk.Plan）。
	// Token 用于验签（必填）；EncodingAESKey 只在安全模式下用来解密（明文模式可留空）。
	{Key: "wx_msg_token", Group: "wechat", Type: "string", EnvVar: "WX_MSG_TOKEN",
		Name: "消息推送 Token",
		Desc: "微信公众平台 → 开发管理 → 开发设置 → 消息推送 里自己填的 Token，用于校验回调确实来自微信。不填则图片内容安全不送检（因为收不到结论）。填完把本页显示的推送 URL 填到微信后台。"},
	{Key: "wx_msg_aeskey", Group: "wechat", Type: "string", Secret: true, EnvVar: "WX_MSG_AESKEY",
		Name: "消息推送 EncodingAESKey",
		Desc: "消息推送选「安全模式」时必填的 43 位密钥（微信后台随机生成，可点击随机获取）。选「明文模式」可留空。属于敏感信息，界面不会显示已保存的内容。"},
	// ---- 订阅消息（审核结果通知）----
	// 这是本项目唯一能主动触达用户的通道：员工提交开通申请后就关掉小程序了，
	// 审批通过时他在别处——不发这条，他永远不知道自己已经能用了。
	//
	// 为什么只有一个模板（而不是「开通」和「改资料」各一个）：微信一次性订阅
	// 的配额是**按模板累积**的，两个模板等于让用户点两次同意、拿两次配额，
	// 而这两件事的语义都是「审核结果」。合并成一个模板，运营只需申请一次。
	//
	// 字段名做成配置项而不是写死在代码里：模板是运营在公众平台「选」的，
	// 不同模板的字段名不同（thing1 / phrase2 / character_string3 …）。
	// 写死会导致「运营换个模板，代码就静默发不出去」——而现象只是
	// 「审批成功了但员工没收到通知」，极难往配置上想。
	{Key: "wx_tmpl_audit", Group: "wechat", Type: "string",
		Name: "审核结果通知模板 ID",
		Desc: "微信公众平台 → 订阅消息 → 我的模板 里「审核结果通知」类模板的 ID（形如 AbCdEf123...）。留空则不发送通知（审批照常成功）。注意选**一次性订阅**模板，不要选长期订阅（企业服务类目申请不到）。模板建议包含三项：事项名称、审核结果、备注说明。"},
	{Key: "wx_tmpl_audit_fields", Group: "wechat", Type: "string", Value: "thing1,phrase2,thing3",
		Name: "审核结果通知模板字段",
		Desc: "上面那个模板的三个字段名，按「事项名称、审核结果、备注说明」的顺序用英文逗号分隔，默认 thing1,phrase2,thing3。请**照抄模板详情里实际显示的字段名**（例如详情里写 {{thing6.DATA}} 就填 thing6）——名字对不上微信会回「字段不存在」导致发送失败。第二项的值只有「审核通过」「未通过」几个字，thing 类型（如本模板的 thing5）或 phrase 类型都容得下，不必强求 phrase。"},

	// ---- 订阅消息（管理员待办提醒）----
	// 与审核结果模板必须分开：收件人是管理员、跳转页是工作台、触发的是待办而非审批结果。
	// 微信一次性订阅按模板计配额，共用会让「同意了员工通知」的人收到管理员待办。
	// 管理员还要在小程序工作台里显式点「开启提醒」——绑定微信只代表可免密登录，
	// 不等于愿意收推送。没点开的管理员永远不会被发送。
	{Key: "wx_tmpl_admin_todo", Group: "wechat", Type: "string",
		Name: "管理员待办提醒模板 ID",
		Desc: "微信公众平台 → 订阅消息 → 我的模板 里「待办提醒 / 事项提醒」类模板的 ID。留空则不发送管理员待办提醒（业务不受影响）。一次性订阅，管理员在小程序工作台点「开启提醒」时授权；每条提醒消耗一次配额，用尽后需重新开启。"},
	{Key: "wx_tmpl_admin_todo_fields", Group: "wechat", Type: "string", Value: "thing1,thing2,thing3",
		Name: "管理员待办提醒模板字段",
		Desc: "上面那个模板的三个字段名，按「事项名称、待办摘要、备注说明」的顺序用英文逗号分隔，默认 thing1,thing2,thing3。请照抄模板详情里实际显示的字段名（如 {{thing6.DATA}} 就填 thing6）。"},

	// ---- 订阅消息（名片主人新线索提醒）----
	// 第三套模板：员工是收件人，跳转员工线索页；与审核结果（也是发给员工）和
	// 管理员待办（发给管理员）都不能共用——一次性订阅按模板计配额，共用会让
	// 「同意了审核结果」的人收到新线索，或者一个场景用尽另一个场景的配额。
	{Key: "wx_tmpl_lead_notify", Group: "wechat", Type: "string",
		Name: "新线索提醒模板 ID",
		Desc: "微信公众平台 → 订阅消息 → 我的模板 里「事项提醒 / 客户提醒」类模板的 ID。留空则不发送新线索提醒（留资照常成功）。一次性订阅，员工在小程序「我的」页点「开启提醒」时授权；每条提醒消耗一次配额，员工进「访客线索」页点「续期」可再攒一条。"},
	{Key: "wx_tmpl_lead_notify_fields", Group: "wechat", Type: "string", Value: "thing1,thing2,thing3",
		Name: "新线索提醒模板字段",
		Desc: "上面那个模板的三个字段名，按「事项名称、留言内容、备注说明」的顺序用英文逗号分隔，默认 thing1,thing2,thing3。第二项是留言内容，按 thing 类型最多显示 20 字符（不再兼容 phrase 的 5 字限制，避免留言被截成半截话）。请照抄模板详情里实际显示的字段名。"},

	// ---- 访客线索 SLA ----
	{Key: "lead_sla_days", Group: "leads", Type: "int", Value: "3",
		Name: "线索 SLA 天数",
		Desc: "线索停在「待联系」状态超过这个天数后，系统给已开启待办提醒的管理员发一条订阅消息；0 = 关闭 SLA 提醒。发过即标记 sla_notified_at，不再重复发。"},

	// ---- 每周经营周报（C2 周报提醒，迁移 0110）----
	// 三项一组：总开关 + 触发时刻（周几 / 几点）。周报汇总上一自然周
	// （周一 00:00 至本周一 00:00）的访客 / 新增线索 / 已跟进 / 成交计数，
	// 经既有通知通道发给各企业已开启待办提醒的管理员、群机器人与平台超管。
	// 收件人仍由各通道自己的开关决定（管理员 todo_subscribe、企业群机器人配置），
	// 没开的人不会收到；这里只控制周报任务发不发、什么时候发。
	{Key: "weekly_report_enabled", Group: "leads", Type: "bool", Value: "true",
		Name: "每周经营周报",
		Desc: "开启后每周固定时间自动汇总上一自然周（周一至周日）的经营数据：独立访客、新增线索、已跟进与成交，经「管理员待办提醒」「群机器人」「定向提醒」发给本企业已开启对应通知的人与群，平台超管另收一份全平台汇总。内容只有聚合计数，不含访客姓名与手机号。关闭 = 不生成也不发送周报（重启后任务启动时会读一次，改完无需重启也可在下次扫描生效）。"},
	{Key: "weekly_report_weekday", Group: "leads", Type: "int", Value: "1",
		Name:     "周报发送星期",
		Desc:     "每周哪一天发周报：1=周一、2=周二 … 7=周日，默认 1（周一）。报告覆盖的是发送日所在周的上一自然周，例如周一 09:00 发的是上周一至上周日的经营数据。到点时服务未运行会在本周内补发一次（同一周只发一次，重启不重发）。",
		Validate: intRange(1, 7)},
	{Key: "weekly_report_hour", Group: "leads", Type: "int", Value: "9",
		Name:     "周报发送时间（时）",
		Desc:     "发送星期当天的几点发（0~23 的整点，按服务端本地时区），默认 9（09:00）。超过该整点后首次扫描即发送；同一周只发一次。",
		Validate: intRange(0, 23)},

	// ---- 「每日换一张」员工端提醒（第二百零九轮）----
	// 不推送、不占订阅配额：员工当天还没保存海报时，在「我的」页「生成海报」
	// 入口旁显示「今日新」提示，点击直达海报页。口径与周报海报统计共用
	// stat_events.poster_save（stat_date 按服务端本地当天）。
	{Key: "poster_remind_enabled", Group: "feature", Type: "bool", Value: "true",
		Name: "每日换一张提醒",
		Desc: "开启后，员工当天尚未保存过海报时，小程序「我的」页「生成海报」入口显示「今日新」提示并引导进入海报页；不发送订阅消息、不消耗推送配额。关闭后所有员工入口均不再显示提示。"},

	// ---- 后台上传小程序代码（仅「后台直接传代码」这条路需要）----
	// 单独一组，不与 wx_* 那组混：那组回答「微信认谁」（凭据），这组回答
	// 「服务器上有什么」（Node / 模块 / 源码）。混在一组会让人以为配齐
	// AppSecret 就能传代码——两把钥匙 + 一套环境，缺一不可。
	{Key: "mp_node_bin", Group: "mpupload", Type: "string", EnvVar: "MP_NODE_BIN",
		Name: "Node 可执行文件", PathKind: "node_bin",
		Desc: "后台上传小程序代码要靠 Node 跑 miniprogram-ci。填 node（在 PATH 里）或绝对路径（例：/usr/local/bin/node；容器镜像里建议给绝对路径）。留空则用部署环境里配置的值（环境变量 MP_NODE_BIN 或配置文件），再留空用默认 node。不走「上传代码」这条路可以不用配。"},
	{Key: "mp_ci_module_dir", Group: "mpupload", Type: "string", EnvVar: "MP_CI_MODULE_DIR",
		Name: "miniprogram-ci 安装目录", PathKind: "module_dir",
		Desc: "服务器上装过 miniprogram-ci 的目录（在那个目录执行过 npm install miniprogram-ci）。它不随后端二进制分发，必须单独装一次。留空则改用「小程序源码目录」下找，再留空用环境变量 MP_CI_MODULE_DIR。"},
	{Key: "mp_source_dir", Group: "mpupload", Type: "string", EnvVar: "MP_SOURCE_DIR",
		Name: "小程序源码目录", PathKind: "source_dir",
		Desc: "服务器上小程序源码的根目录，里面要有 project.config.json。上传的就是这份代码——请确认它是你要发布的那一份（改完源码后不用在这里改什么）。留空则用部署环境里配置的值（环境变量 MP_SOURCE_DIR 或配置文件）。"},
	// 这一项给的是**界面缺省值**（不挂环境变量）：超时是运行期参数，
	// 没有「部署时才知道」的属性，挂在环境变量上只会出现「界面明明显示 300、
	// 实际却用环境变量里的值」这种对不上的情况。
	{Key: "mp_upload_timeout_sec", Group: "mpupload", Type: "int", Value: "300",
		Name: "上传超时（秒）",
		Desc: "等一次上传代码最长多久（秒），编译 + 传代码都算在里面，默认 300。上传是同步执行的，反代（nginx proxy_read_timeout）要设得比它大，否则会在传到一半时先返回 504。改完下一次上传就生效，不用重启服务。"},

	// ---- 登录与令牌（即时生效）----
	// 令牌有效期设太短会把人一直踢下线；代码内保留**安全下限**，
	// 界面填 0 / 负数时回落缺省，避免管理员把自己锁在系统外（改错可自愈）。
	{Key: "access_token_ttl_minutes", Group: "auth", Type: "int", Value: "15",
		Name: "登录凭证有效期",
		Desc: "登录后凭证能用多久（分钟），到期后需要换新的。改完对新登录的人立即生效，已经登录的人不受影响。填 0 或负数会回到默认 15 分钟。"},
	{Key: "refresh_token_ttl_days", Group: "auth", Type: "int", Value: "30",
		Name: "免登录保持时长",
		Desc: "「保持登录」最多能维持多少天，到期后必须重新登录。填 0 或负数会回到默认 30 天。"},
	{Key: "login_rate_limit_per_min", Group: "auth", Type: "int", Value: "10",
		Name: "登录尝试频率限制",
		Desc: "同一个 IP 每分钟最多允许试几次登录，用来防暴力破解。填 0 或负数会回到默认 10 次——不会把这道防护关掉。"},
	{Key: "refresh_rate_limit_per_min", Group: "auth", Type: "int", Value: "60",
		Name: "凭证刷新频率限制",
		Desc: "同一个 IP 每分钟最多允许刷新几次凭证。刷新比登录频繁，所以配额给得更宽。填 0 或负数会回到默认 60 次。"},
	{Key: "upload_rate_limit_per_min", Group: "auth", Type: "int", Value: "20",
		Name: "匿名上传频率限制",
		Desc: "同一个 IP 每分钟最多允许上传几次文件（申请开通页的访客头像上传走这条）。这个端点不需要登录，不限流就等于把对象存储开成免费网盘，也能批量把违规图刷到公开地址上。填 0 或负数会回到默认 20 次——不会把这道防护关掉。"},
	{Key: "apply_open_rate_limit_per_min", Group: "auth", Type: "int", Value: "10",
		Name: "开通申请提交频率限制",
		Desc: "同一个 IP 每分钟最多允许提交几次开通申请。这个端点不需要登录，一次提交会查手机号、调微信内容安全检测并写一条待审记录，不限流就能被脚本灌满待审列表、把内容安全配额打爆。填 0 或负数会回到默认 10 次——不会把这道防护关掉。"},
	{Key: "company_register_rate_limit_per_min", Group: "auth", Type: "int", Value: "5",
		Name: "企业注册提交频率限制",
		Desc: "同一个 IP 每分钟最多允许提交几次企业注册申请。这是无鉴权写库端点，一次提交会查重、调内容安全，自动开通模式下还会直接建企业；不限流就能被脚本批量造企业、灌满审核队列。填 0 或负数会回到默认 5 次——不会把这道防护关掉。"},

	// ---- 主存储（改后需重启：客户端在启动时构造）----
	// 主存储的**连接信息**（驱动 / 端点 / 桶 / 凭据 / 基址 / 公开读）已收进
	// storage_profiles 的内置档案 purpose=platform_primary（迁移 0059），这里不再
	// 重复登记：同一份配置放两处，必然出现「档案里自检通过、平台实际还在用旧桶」。
	//
	// sys_setting 只留一个指针和部署期目录事实。指针由
	// storageprofile.EnsureBuiltinPlatformPrimary 启动时自动写入，唯一合法目标是
	// 那套内置档案；前端分组不展示它（改连接信息去「存储与分发 → 文件存储」），
	// 留在 registry 是为了 Upsert 的类型契约，也让排障时能直接从设置接口看到指向。
	// 这里刻意写字面量而不是常量：settings_contract 的守门按 `Key: "..."` 解析
	// registry，常量引用会让它整条漏掉（夹具对账随之误报「夹具凭空造了」）。
	{Key: "platform_storage_profile_id", Group: "storage", Type: "string", Restart: true,
		Name: "主存储配置",
		Desc: "平台自己的文件（p/ 平台对象与未单独指定存储的企业）使用哪一套文件存储。由系统自动指向内置的「主存储」那一条，不需要手工修改；要改驱动 / 桶 / 凭据 / 访问基址请到「存储与分发 → 文件存储」编辑那一行，保存即生效、无需重启（只有 upload_dir / mirror_dir 这两个目录改动才需要重启）。"},
	{Key: "upload_dir", Group: "storage", Type: "string", Restart: true, EnvVar: "UPLOAD_DIR",
		Name: "服务器上传目录",
		Desc: "存储方式选 local 时，文件保存在服务器上的哪个目录（小程序码缓存也放这里）。换成其它存储方式后这一项不再起作用。改完要重启服务才生效。"},
	{Key: "mirror_dir", Group: "storage", Type: "string", Restart: true, EnvVar: "MIRROR_DIR",
		// 展示名跟「文件存储」列表里的「备份存储」那一行同构：管理员在这里看到的名字，
		// 就是他在列表里点开的那一行，不必再做一次「本地镜像目录 = 备份存储」的换算。
		Name: "备份存储目录",
		Desc: "「备份存储」那一行的目录：对象上传成功后，从云异步回拉的备份副本保存在这里（默认 ./storage/mirror）。**必须与本地上传目录完全分离**：否则私有桶对象经回拉后会落在 /uploads 静态路由下，等于对外公开；启动时若发现两个目录重叠会拒绝启动。改完要重启服务才生效，并请把新目录纳入备份。"},
	{Key: "local_mirror_enabled", Group: "storage", Type: "bool", Value: "true",
		Name: "备份存储开关",
		Desc: "「备份存储」这一行的总开关：是否开启「上传成功后从云异步回拉本地备份」。每家企业还要在「企业管理」里单独打开该租户的开关才生效。平台自身对象（小程序码、素材采用等 p/ 对象）只受本总闸控制。关闭只停止新增副本，已生成的副本不会删除。"},
	// CDN 刷新的厂商与凭据已收进 delivery_profiles 的内置档案 purpose=platform_primary
	// （迁移 0060）：那五个 cdn_* 与分发档案的 provider / access_key / secret_key /
	// resource_id / endpoint 是字段级重复，填两处必然漂移。这里只留指针——
	// 与上面 storage 的指针同一纪律，也不在前端分组里展示。
	{Key: "platform_delivery_profile_id", Group: "storage", Type: "string", Restart: true,
		Name: "平台自身 CDN 配置",
		Desc: "平台自己的文件（p/ 平台对象与未单独指定 CDN 分发的企业）用哪一套 CDN 刷新凭据。由系统自动指向内置的「平台自身 CDN」那一条，不需要手工修改；要改厂商 / 凭据请到「存储与分发 → CDN 分发」编辑那一行，保存后重启服务。"},

	// ---- 安全与基础设施（只读：只能改环境变量后重启）----
	// 这三项改错会把「改回来的入口」一起弄丢（连不上库 / 登不进后台），故界面只展示。
	{Key: "db_dsn", Group: "security", Type: "string", Secret: true, Restart: true, ReadOnly: true, EnvVar: "DB_DSN",
		Name: "数据库连接串",
		// 改法要写两条：环境变量**或**配置文件。多数部署走安装向导，DB_DSN 就
		// 落在 data/runtime.env 里而没有同名环境变量，只提环境变量等于指错路。
		// 「不保存在数据库里」必须说清：否则会被读成「连接串存在库里」，与本项
		// ReadOnly 不落库（seedDefaults 跳过、Set 拒绝）的实现正好相反。
		Desc: "当前服务连的是哪个数据库（下方可查看，密码部分已隐藏）。这一项在界面上不能改：其余配置都保存在数据库里，连接串一旦填错，重启后连不上数据库，连改回来的入口都会一起消失。如需修改，请到部署环境改环境变量 DB_DSN 或配置文件（默认 data/runtime.env），再重启服务。"},
	{Key: "jwt_key", Group: "security", Type: "string", Secret: true, Restart: true, ReadOnly: true, EnvVar: "JWT_KEY",
		Name: "登录签名密钥",
		Desc: "给登录凭证签名的密钥（下方可查看首尾，中间已隐藏）。这一项在界面上不能改：改错会让所有已登录的人立刻掉线，而且没法回退。如需修改，请到部署环境改环境变量 JWT_KEY 或配置文件（默认 data/runtime.env），再重启服务。"},
	{Key: "cookie_secure", Group: "security", Type: "bool", Restart: true, ReadOnly: true, EnvVar: "COOKIE_SECURE",
		Name: "登录 Cookie 强制 HTTPS",
		Desc: "登录 Cookie 是否只在 HTTPS 下传输。正式上线（HTTPS）应为「开」；本地 http 环境选「开」会导致登录不上。界面不能改，请到部署环境改环境变量 COOKIE_SECURE 或配置文件（默认 data/runtime.env）后重启。"},
	{Key: "cookie_domain", Group: "security", Type: "string", Restart: true, ReadOnly: true, EnvVar: "COOKIE_DOMAIN",
		Name: "登录 Cookie 作用域",
		Desc: "登录 Cookie 在哪个范围内有效。留空只对当前域名生效；需要在多个子域名之间共享登录状态时才填（例：.example.com）。界面不能改，请到部署环境改环境变量 COOKIE_DOMAIN 或配置文件（默认 data/runtime.env）后重启。"},
	// PII 加密密钥（C5）也归入只读档，但它与上面四项「改错锁死入口」不同：
	// 不许在界面改的真正原因是**不能落库 + 无重加密能力**——
	//   1. 它若能写进 sys_setting，库备份就自带解密钥匙，「数据库泄露也读不出明文」
	//      这条 C5 的核心承诺当场作废（密钥包 secrets-*.tar.gz.enc 与库备份分开保管
	//      的整个设计就是为了把钥匙挡在库外）；
	//   2. 换钥不会重加密存量密文（无 re-key），界面上「顺手换个新钥」等于把全部
	//      已写入的员工手机号/姓名变成再也解不开的死数据，且没有任何报错。
	// EnvVar 引用 pii.KeyEnvVar 而不是写字面量：两处各写一份早晚会漂移
	//（包级 init 读的就是那个常量）。
	{Key: "pii_enc_key", Group: "security", Type: "string", Secret: true, Restart: true, ReadOnly: true, EnvVar: pii.KeyEnvVar,
		Name: "个人信息加密密钥",
		Desc: "员工与开通申请里个人信息（姓名 / 手机号 / 邮箱等）的加密密钥，base64 编码的 32 字节（用 openssl rand -base64 32 生成）。这些字段在数据库里只存密文，数据库文件泄露也读不出明文——这把钥匙就是「读不出」的全部依仗。界面不能改：一是它绝不能存进数据库（否则库备份自带钥匙，加密形同虚设）；二是系统没有重加密能力，已用某把密钥写入的数据换钥后无法解密。如需设置或更换，请到部署环境改环境变量 PII_ENC_KEY 或配置文件（默认 data/runtime.env）后重启；该文件已包含在密钥备份包（secrets-*.tar.gz.enc）里，请随备份妥善保管、与库备份分开存放。未配置时系统用源码内置的开发密钥加密——形同明文，生产启动会被直接拒绝（仅本地联调可用 ALLOW_INSECURE=1 放行）；走安装向导的部署已在安装时自动生成并写入配置文件，一般无需手工设置。"},

	// 保留期两项都归 stats：它们都是**可写的即时生效项**，而 security 组在界面上
	// 明确标成「只读」，把可写项放进去等于让组导语（界面不能改）当场失真。
	// 默认 0 = 永不自动清理是刻意的：删审计/埋点不可逆，升级当天清掉等于把本来就
	// 有的证据变成再也拿不回来（与 B3 配额默认不限、B4 存量不补授权同一纪律）。
	// 清理动作本身记一条 purge 审计（操作者 = 系统），改完下一次 tick 即生效。
	{Key: "audit_retention_days", Group: "stats", Type: "int", Value: "0",
		Name:     "审计日志保留天数",
		Validate: intRange(0, 3650),
		Desc:     "审计日志（后台操作留痕）保留多少天，超期的自动删除。0 = 永不自动清理（默认）。填了才会清理，建议按合规要求填 180 或 365；删除不可恢复，请在「审计日志」页按需先导出留底。清理动作本身也会记一条审计（操作人显示为「系统」）。"},
	{Key: "stat_retention_days", Group: "stats", Type: "int", Value: "0",
		Name:     "统计数据保留天数",
		Validate: intRange(0, 3650),
		Desc:     "埋点原始数据（访问/拨打/保存/分享等）保留多少天，超期的自动删除。0 = 永不自动清理（默认）。统计按天聚合、历史趋势已落库，清理原始行不影响已展示的报表；删除不可恢复，建议按数据量与合规要求填 180 或 365。"},

	// 缺省空串 = 「未设置」，读取时回退环境变量 METRICS_ENABLED；
	// 一旦在界面显式设为 true/false 就以界面为准（避免升级后让既有部署的开关行为突变）。
	{Key: "metrics_enabled", Group: "feature", Type: "bool", EnvVar: "METRICS_ENABLED",
		Name: "开放监控指标",
		Desc: "是否开放 /metrics 监控接口，供 Prometheus 抓取数据。留空则使用部署环境里配置的值。"},
	// 默认开：UGC 内容安全是小程序提审的硬性要求，不该让运维「想起来才开」。
	// 开了也不会立刻产生副作用——没配小程序凭据、或提交人没有 openid 时一律跳过
	// （fail-open，只记日志），所以「配了凭据就自动生效」是安全的默认。
	{Key: "content_sec_enabled", Group: "feature", Type: "bool", Value: "true",
		Name: "内容安全检测",
		Desc: "员工提交名片修改、访客提交开通申请时，把姓名 / 职位 / 昵称等文字送微信内容安全接口检测，命中违规直接拒绝提交；员工上传的图片也会异步送检（需配「消息推送 Token」才生效，否则收不到结论）。依赖小程序 AppID / AppSecret，未配置时自动跳过，不影响提交。"},
	// 平台门户首页（方向 2 + 3）：企业入口范围 + 平台介绍文案。
	// 三档范围：all=所有运营中企业、platform=平台统一版（mp_mode=platform）
	// 运营中企业、custom=只列白名单（缺省，兼容原有行为）。正式站有 100 个空占位
	// 企业，所以默认绝不自动全列——选 all / platform 是运营的显式决定。
	// 无论哪档，接口都强制 status=enabled，停在停用企业上的入口会当场消失。
	{Key: "portal_company_scope", Group: "miniprogram", Type: "string", Value: "custom",
		Name:     "门户企业范围",
		Options:  []string{"all", "platform", "custom"},
		Validate: oneOf("all", "platform", "custom"),
		Desc:     "平台版小程序门户首页展示哪些企业：所有企业=列出全部运营中的企业（含自有小程序的企业，正式站的空占位企业也会列出来，请确认后再选）；平台企业=只列接入方式为「平台统一版」的运营中企业；自选企业=只列下方勾选的企业（默认）。停用的企业在任何范围下都不会展示。"},
	{Key: "portal_company_ids", Group: "miniprogram", Type: "string",
		Name:     "门户可见企业",
		Validate: portalCompanyIDs,
		Desc:     "仅「门户企业范围 = 自选企业」时生效：在系统设置里按企业简称搜索并勾选，保存后仍以逗号分隔的企业 ID 存储（如 101,102）。只能选「企业管理」里存在且启用的企业；留空则不显示企业列表，访客只能扫企业码进入。只有平台版小程序受这项影响，企业自有小程序不受影响。"},
	{Key: "portal_intro_desc", Group: "miniprogram", Type: "string",
		Name: "门户介绍文案",
		Desc: "平台版小程序门户首页品牌区显示的一句话介绍，留空则端上用内置文案。改完立即生效，不用重新发布小程序。"},
	// 开启后企业管理页整体只读：列表/管理员列表可查，但新建企业、编辑企业、
	// 启停企业、新建企业管理员一律拒绝（见 handler/companies.go 的 writeLocked）。
	{Key: "independent_lock", Group: "feature", Type: "bool", Value: "false",
		Name: "独立版企业锁定",
		Desc: "开启后企业管理页变成只读：不能新建、编辑、启停企业，也不能添加企业管理员。适合交付给单一企业使用的独立版。"},
	// 腾讯视频档开关：与 metrics_enabled 同一套路——界面显式设置优先，留空回退
	// 部署环境变量 MP_TENCENT_VIDEO（空串 = 未设置，见 Validate 的 bool 分支）。
	//
	// 为什么是「开关」而不是「自动可用」：该档依赖腾讯视频小程序插件，而插件必须在
	// app.json 静态声明，声明了却没在 MP 后台授权的插件会让**整个小程序编译失败**、
	// 连预览都传不上去。所以默认关，由运维确认「插件已授权 + 已声明」后打开——
	// 打开即等于自证前置条件已满足，描述里把这个责任讲清楚。
	// 放在界面而不是只留环境变量：运维不该为了开一个功能去登服务器改配置再重启。
	{Key: "video_tencent_enabled", Group: "feature", Type: "bool", EnvVar: "MP_TENCENT_VIDEO",
		Name: "腾讯视频档",
		Desc: "开启后「公司简介 → 视频来源」才可选「腾讯视频」档（视频托管在腾讯视频，小程序内原位播放、画面不带视频号角标，且能记播放统计）。前置条件在界面之外，需由部署方完成：① 小程序后台「设置 → 第三方服务 → 插件管理」添加腾讯视频插件并授权；② 小程序 app.json 已声明该插件（用 miniprogram/scripts/enable-tencent-video.mjs 打开）——缺任一项，小程序端该组件渲染不出来，会按兜底规则回落到封面图或兜底 MP4。留空则使用部署环境变量 MP_TENCENT_VIDEO 的值。即时生效，无需重启。"},

	// 授权分两块：服务商自己的平台授权（下面 4 项）+ 新租户默认试用（后面 3 项）。
	//
	// 平台授权这 4 项此前被 license/db.go 读取却没在 registry 登记：seed 不给默认值、
	// PUT 被「未知设置项」拒绝，license_expires_at 永远是空，于是 CollectExpiring 里
	// 平台全局那份授权到期永远不提醒——相关测试靠手工 SetCurrent 注入才全绿，正是
	// 「测了代理没测承诺」。产品未发布，不留这段死路径，正式登记进设置。
	{Key: "license_edition", Group: "license", Type: "string", Value: "platform",
		Name: "平台授权版本",
		Desc: "服务商自己的授权版本标识（例 platform）。只出现在授权提醒里便于辨认，平台模式不据此限制功能。"},
	{Key: "license_seats", Group: "license", Type: "int", Value: "0",
		Validate: intRange(0, 100000),
		Name:     "平台授权席位",
		Desc:     "服务商自己的授权席位上限，0 = 不限（默认）。平台模式不据此限制新建企业，仅供提醒时展示。"},
	{Key: "license_features", Group: "license", Type: "string",
		Name: "平台授权功能",
		Desc: "逗号分隔的功能标识（例 basic,storage）。仅供提醒与展示，不参与鉴权。"},
	{Key: "license_expires_at", Group: "license", Type: "string",
		Name: "平台授权到期时间",
		Desc: "RFC3339 格式（例 2027-11-24T23:59:59+08:00）。到期前会出现在授权提醒里；留空 = 不过期。格式写错会被静默忽略，请照例填写。"},
	// ---- 新租户默认试用（开通企业那一刻落到 tenant_license 行）----
	//
	// 为什么这三项要能在界面改：试用期是天数、席位是销售政策，随客户分层经常调整，
	// 不该让运营改一次代码重新发版。取值在**开通企业那一刻**落到 tenant_license 行，
	// 之后改这三项不会追溯影响已开通的企业（改的只是「以后新开的」）。
	{Key: "license_trial_enabled", Group: "license", Type: "bool", Value: "true",
		Name: "新租户自动试用",
		Desc: "开通新企业时自动写入一条试用授权（席位 + 到期日）。关闭后新企业不写授权行，行为回到「不限制」。已有企业不受影响。"},
	{Key: "license_trial_days", Group: "license", Type: "int", Value: "14",
		Name:     "试用天数",
		Validate: intRange(1, 3650),
		Desc:     "试用授权的有效天数，从开通企业当天起算。到期后该企业后台变为只读：仍可登录查看，但所有写操作被拒绝，续费后在「企业管理 → 授权」里延长即可恢复。"},
	{Key: "license_trial_seats", Group: "license", Type: "int", Value: "5",
		Name:     "试用员工席位",
		Validate: intRange(1, 100000),
		Desc:     "试用期最多能建多少个员工（管理员直接新增与审批开通申请两条路径合并计数）。超出后被拒绝，提示升级授权。"},

	// 存储配额：按租户累计上传字节数。默认 0 = 不限制——存量部署升级后行为不变，
	// 想按量计费或做成本封顶时再填（单企业上限，可被 tenant 级 override 覆盖）。
	{Key: "storage_quota_mb", Group: "storage", Type: "int", Value: "0",
		Name:     "企业存储配额",
		Validate: intRange(0, 1048576),
		Desc:     "单个企业可用的上传空间上限（MB）。0 = 不限制（默认）。超出后该企业再上传会被拒绝，并提示已用 / 上限；用量与配额可在「企业管理」列表查看（统计自本功能启用后新上传的文件）。"},
}

// registryByKey 供按 key 快速查类型。
var registryByKey = func() map[string]def {
	m := make(map[string]def, len(registry))
	for _, d := range registry {
		m[d.Key] = d
	}
	return m
}()

// publicKeys 公开接口仅下发这些非敏感项（小程序 / 前端引导用）。
var publicKeys = map[string]bool{
	"brand_name":           true,
	"miniprogram_base_url": true,
	"public_cache_version": true, // 小程序据此生成 ?cv=N 缓存键，绕过已缓存副本
	// 内容安全总闸：后台侧栏据此决定是否显示「内容安全」菜单（关掉后藏入口）。
	// 非敏感的功能开关，与品牌名同类供前端引导用；缺省 true 与 GetBool 一致（fail-open）。
	"content_sec_enabled": true,
	// 平台门户首页的介绍文案：端上拉取后写在品牌区；非敏感，缺省空串由小程序兜底。
	"portal_intro_desc": true,
}

// Store 内存缓存 + DB 持久化的设置存储。
type Store struct {
	db     *gorm.DB
	mu     sync.RWMutex
	values map[string]string
}

var (
	global *Store
	gmu    sync.RWMutex
)

// Init 首次启动时建表（AutoMigrate）、seed 缺省值、载入内存缓存，并置为全局实例。
// 必须在 handler 装配之前调用（cmd/server 与 devserver 均已接入）。
//
// 建表加 HasTable 门闩的原因（2026-10-21 实证，别改回去）：
// MySQL 下 sys_setting 由 migrations/0014 建（UNIQUE KEY uk_setting_key），
// 而模型 Key 用的是 uniqueIndex（gorm 自动名 uni_sys_setting_key）而非 unique
// tag——field.Unique=false。gorm 的 MigrateColumnUnique 看到「库里的 key 列带
// 唯一索引（column_key=UNI）而模型没有 unique tag」，误判为「模型删掉了唯一
// 约束」，按命名策略名执行 DROP CONSTRAINT uni_sys_setting_key；mysql driver
// v1.5.2 的 DropConstraint 无条件发 ALTER TABLE ... DROP FOREIGN KEY（v1.3.6
// 还有 nil 守卫，5.x 删了），而库里实际叫 uk_setting_key → Error 1091，
// 安装向导与 MySQL 形态启动全部卡死在这。
// 表已存在时跳过 AutoMigrate 即绕开该假阳性；MySQL 的表结构本就归 migrations
// 管（与 main.go 对 MySQL 不 AutoMigrate 同一策略），缺列应补迁移而非靠
// AutoMigrate 擅自改。SQLite 下 HasTable 恒同步，行为不变。
func Init(db *gorm.DB) error {
	s := &Store{db: db, values: map[string]string{}}
	if !db.Migrator().HasTable(&Setting{}) {
		if err := db.AutoMigrate(&Setting{}); err != nil {
			return fmt.Errorf("auto migrate sys_setting: %w", err)
		}
	}
	if err := s.seedDefaults(); err != nil {
		return err
	}
	if err := s.reload(); err != nil {
		return err
	}
	gmu.Lock()
	global = s
	gmu.Unlock()
	return nil
}

// seedDefaults 把 registry 中尚未落库的 key 以默认值写入（幂等）。
// 只读项（ReadOnly）不落库：它们只能由环境变量决定，写进库反而会造成「界面没改、库里有值」的误解。
func (s *Store) seedDefaults() error {
	for _, d := range registry {
		if d.ReadOnly {
			continue
		}
		var cnt int64
		// key 是 MySQL 保留字：必须用 map/struct 条件让 gorm 按方言加引号
		// （裸字符串 "key = ?" 不会被 gorm 补反引号，MySQL 直接 1064；
		// SQLite 宽容所以潜伏至今——2026-10-21 parity 首跑抓出）
		if err := s.db.Model(&Setting{}).Where(map[string]interface{}{"key": d.Key}).Count(&cnt).Error; err != nil {
			return err
		}
		if cnt > 0 {
			continue
		}
		if err := s.db.Create(&Setting{
			Key: d.Key, Group: d.Group, Value: d.Value, Type: d.Type, Description: d.Desc,
		}).Error; err != nil {
			return err
		}
	}
	return nil
}

// reload 全量载入当前值到内存（Put 后会调用，保证下次读取即时生效）。
func (s *Store) reload() error {
	var rows []Setting
	if err := s.db.Find(&rows).Error; err != nil {
		return err
	}
	m := make(map[string]string, len(rows))
	for _, r := range rows {
		m[r.Key] = r.Value
	}
	s.mu.Lock()
	s.values = m
	s.mu.Unlock()
	return nil
}

func (s *Store) getRaw(key string) (string, bool) {
	s.mu.RLock()
	v, ok := s.values[key]
	s.mu.RUnlock()
	return v, ok
}

// GetString 取字符串；缺失回落 def。
func (s *Store) GetString(key, def string) string {
	if v, ok := s.getRaw(key); ok {
		return v
	}
	return def
}

// GetInt 取整数；缺失 / 非法回落 def。
func (s *Store) GetInt(key string, def int) int {
	v, ok := s.getRaw(key)
	if !ok || v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

// GetBool 取布尔；缺失 / 非法回落 def（识别 1/true/yes/on 与 0/false/no/off）。
func (s *Store) GetBool(key string, def bool) bool {
	v, ok := s.getRaw(key)
	if !ok || v == "" {
		return def
	}
	return ParseBool(v, def)
}

// ParseBool 是系统设置布尔项的**唯一真值表**。
// 单独导出是为了让 storage-backfill 这类只读命令也能用同一套判定：它不初始化
// 全局 Store（Init 会 seedDefaults 写库），而是直接读 sys_setting 行再调这里。
// 若两边各写一份 switch，界面上写着 "on" 的 HTTPS 开关在回填命令里会被当成
// false，源端就会连到 http 端点——两边日志都不报错，只是读不到对象。
func ParseBool(v string, def bool) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

// GetStringSlice 取逗号分隔的切片；缺失 / 空回落 def。
func (s *Store) GetStringSlice(key string, def []string) []string {
	v, ok := s.getRaw(key)
	if !ok || v == "" {
		return def
	}
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		return def
	}
	return out
}

// Set 校验类型后写入 DB 并刷新内存（key 必须已在 registry 登记）。
// 用于后台「系统设置」提交；任何一项非法整体失败，由调用方提示。
func (s *Store) Set(key, value string) error {
	d, ok := registryByKey[key]
	if !ok {
		return fmt.Errorf("未知设置项: %s", key)
	}
	if d.ReadOnly {
		// 措辞不能只说「环境变量」：优先级是 环境变量 > 配置文件 > 内置缺省，
		// 而安装向导正是把 DB_DSN / JWT_KEY / COOKIE_* 写进配置文件（data/runtime.env）。
		// 走向导装的部署根本没有环境变量，说「只能改环境变量」会让人找不到东西改。
		return fmt.Errorf("%s 为只读项，只能改环境变量 %s 或配置文件（默认 data/runtime.env）后重启", key, d.EnvVar)
	}
	if d.Secret && value == Mask {
		return fmt.Errorf("%s 不能提交掩码值；留空表示回退环境变量", key)
	}
	if err := validateType(d.Type, value); err != nil {
		return fmt.Errorf("%s: %w", key, err)
	}
	// 业务校验（值域 / 枚举 / 租户存在性）：类型合法不代表取值合法，
	// 例如上传上限填 0 会让所有上传失败，基址漏写协议头会让小程序永远拿不到正确地址。
	if d.Validate != nil {
		if err := d.Validate(s.db, value); err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
	}
	err := s.db.Transaction(func(tx *gorm.DB) error {
		var existing Setting
		// 同 seedDefaults：key 是 MySQL 保留字，用 map 条件让 gorm 加引号
		if err := tx.Where(map[string]interface{}{"key": key}).First(&existing).Error; err == nil {
			existing.Value = value
			return tx.Save(&existing).Error
		} else if !isNotFound(err) {
			return err
		}
		return tx.Create(&Setting{
			Key: d.Key, Group: d.Group, Value: value, Type: d.Type, Description: d.Desc,
		}).Error
	})
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.values[key] = value
	s.mu.Unlock()
	return nil
}

func isNotFound(err error) bool {
	return err != nil && (err == gorm.ErrRecordNotFound ||
		strings.Contains(strings.ToLower(err.Error()), "record not found"))
}

func validateType(typ, value string) error {
	switch typ {
	case "int":
		if _, err := strconv.Atoi(value); err != nil {
			return fmt.Errorf("必须为整数，收到 %q", value)
		}
	case "bool":
		if strings.TrimSpace(value) == "" {
			// 空串 = 「未在界面设置」，由调用方回退环境变量（见 metrics_enabled）
			return nil
		}
		switch strings.ToLower(strings.TrimSpace(value)) {
		case "true", "false", "1", "0", "yes", "no", "on", "off":
		default:
			return fmt.Errorf("必须为布尔值(true/false)，收到 %q", value)
		}
	case "string_slice":
		if strings.TrimSpace(value) == "" {
			return fmt.Errorf("扩展名列表不能为空")
		}
	case "string", "":
		// 任意字符串均合法
	default:
		return fmt.Errorf("未知类型 %q", typ)
	}
	return nil
}

// ---- 包级便捷函数（读写全局实例；未初始化时读取安全回落默认值，写入报错） ----

func getStore() *Store {
	gmu.RLock()
	s := global
	gmu.RUnlock()
	if s == nil {
		return &Store{values: map[string]string{}}
	}
	return s
}

// GetString / GetInt / GetBool / GetStringSlice 包级封装。
func GetString(key, def string) string  { return getStore().GetString(key, def) }
func GetInt(key string, def int) int    { return getStore().GetInt(key, def) }
func GetBool(key string, def bool) bool { return getStore().GetBool(key, def) }
func GetStringSlice(key string, def []string) []string {
	return getStore().GetStringSlice(key, def)
}

// Reload 重新从 DB 载入内存（Put 已即时刷新，此处供外部强制刷新）。
func Reload() error { return getStore().reload() }

// envSnapshot 进程启动时的「环境变量类配置」实际值快照（仅用于只读项展示，不落库）。
// 由 handler.RegisterSettings 注入（见 SetEnvSnapshot）：DB_DSN 等项即使环境变量没设，
// 进程内也有缺省值，只有注入快照才能如实告诉管理员「当前到底配了什么」。
var (
	envSnapshot   = map[string]string{}
	envSnapshotMu sync.RWMutex
)

// SetEnvSnapshot 注入环境变量类配置项的当前实际值（键为 registry 的 key，如 db_dsn）。
func SetEnvSnapshot(m map[string]string) {
	envSnapshotMu.Lock()
	envSnapshot = m
	envSnapshotMu.Unlock()
}

func envValue(key, envVar string) string {
	envSnapshotMu.RLock()
	v, ok := envSnapshot[key]
	envSnapshotMu.RUnlock()
	if ok && v != "" {
		return v
	}
	if envVar == "" {
		return ""
	}
	return os.Getenv(envVar)
}

// All 返回全部可配置项（含类型 / 描述 / 当前值 / 生效方式），供后台「系统设置」渲染分组表单。
// 以 registry 为序，保证界面稳定；敏感项只回传掩码，真实值不出接口。
func All() []Item {
	g := getStore()
	out := make([]Item, 0, len(registry))
	for _, d := range registry {
		stored := g.GetString(d.Key, d.Value)
		// 只读项不落库，值一律取进程内的环境变量实际值（由 envSnapshot 注入）。
		if d.ReadOnly {
			stored = envValue(d.Key, d.EnvVar)
		}
		it := Item{
			Key: d.Key, Name: d.Name, Group: d.Group, Type: d.Type,
			Description: d.Desc,
			Secret:      d.Secret, Restart: d.Restart, ReadOnly: d.ReadOnly, EnvVar: d.EnvVar,
			Options: d.Options, PathKind: d.PathKind,
		}
		it.Configured = configured(d, stored)
		if d.Secret {
			// 敏感项：已配置的**可写项**回传掩码（界面显示「已配置」，填新值才覆盖）。
			// 只读项例外——它界面改不了，展示它的全部意义就是让人确认「当前配的是不是这个」，
			// 六颗星等于什么都没说，出问题时无法核对连的是哪个库 / 用的是哪个密钥。
			// 但也不能整串明文：连接串含数据库口令、JWT 密钥可伪造登录态。
			// 折中为「可辨认预览」：保留结构与首尾、只遮中段（与云厂商控制台同一做法）。
			if it.Configured {
				it.Value = Mask
				if d.ReadOnly {
					it.Value = preview(stored)
				}
			}
		} else {
			it.Value = stored
		}
		out = append(out, it)
	}
	return out
}

// preview 敏感值的「可辨认预览」：能核对是不是自己配的那一个，但不整串泄露。
//
// 只用于只读项（db_dsn / jwt_key）。它们界面改不了，展示的目的就是核对；
// 而六颗星无法核对，整串明文又是把数据库口令和签名密钥摊在页面上
// （截图、肩窥、录屏都会泄露）。折中规则：
//   - 连接串（user:pass@tcp(host:port)/db）：保留结构，只遮口令那一段；
//   - 无凭据形态（sqlite:///path 等含 "://"）：原样返回，本来就没有秘密；
//   - 其它（如密钥）：首尾各留 4 位，中间遮掉。
func preview(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return ""
	}
	// sqlite:///xxx、file:///xxx 这类不含凭据，直接显示更好核对
	if strings.Contains(v, "://") {
		return v
	}
	// user:password@tcp(host:port)/db?param → user:******@tcp(host:port)/db?param
	if at := strings.IndexByte(v, '@'); at > 0 {
		if c := strings.IndexByte(v[:at], ':'); c > 0 {
			return v[:c+1] + Mask + v[at:]
		}
	}
	// 露头尾的位数随长度伸缩：长密钥露 4 位足矣；短值（如 dev 缺省密钥）露多了
	// 约等于全文，只露 2 位，既保留「能认出是不是它」，又不至于几乎完整泄露。
	keep := 4
	if len(v) < 12 {
		keep = 2
	}
	if len(v) < 8 {
		// 太短：怎么露都约等于全文，退回掩码
		return Mask
	}
	return v[:keep] + "****" + v[len(v)-keep:]
}

// IsSecret 该项是否为敏感项（密钥 / 连接串）：接口只回传掩码，审计详情也不能记明文。
func IsSecret(key string) bool {
	d, ok := registryByKey[key]
	return ok && d.Secret
}

// IsRestart 该项保存后是否需重启进程才生效（云存储 / CDN 客户端在启动时构造）。
// PUT 接口据此在返回 message 里点名提示，避免管理员误以为「改了没生效」。
func IsRestart(key string) bool {
	d, ok := registryByKey[key]
	return ok && d.Restart
}

// configured 判断该项当前是否已有有效值：库值非空，或环境变量 / 进程快照非空。
// 布尔项只看「有没有被显式设置」——缺省 false 不应当显示成已配置。
func configured(d def, stored string) bool {
	if strings.TrimSpace(stored) != "" {
		return true
	}
	// 布尔项的「未设置」是空串而不是 "false"：缺省关的开关不应显示成已配置
	return envValue(d.Key, d.EnvVar) != ""
}

// Upsert 包级写入（校验类型）。未初始化时返回错误。
func Upsert(key, value string) error {
	s := getStore()
	if s.db == nil {
		return fmt.Errorf("系统设置未初始化")
	}
	return s.Set(key, value)
}

// Bump 把整数型设置项原子 +1，返回新值。用于「立即刷新缓存」这类计数动作：
// 用一条 SQL 完成递增，而不是「读-改-写」——后者在两人同时点刷新时会互相
// 覆盖，版本号原地踏步、端上根本察觉不到变化。
// 只允许 bump 已登记且类型为 int 的项，避免误操作其它配置。
//
// 方言差异（2026-11-28 PG 端到端实测抓到）：
//   - MySQL / SQLite：value 列虽是 TEXT，数值上下文会隐式 coercion，`value + 1` 直接可用；
//   - PostgreSQL：严格类型，`text + integer` 报 42883。必须显式 CAST 成 BIGINT 再加，
//     再 CAST 回 TEXT 写回列（否则类型不匹配）。
func Bump(key string) (int64, error) {
	s := getStore()
	if s.db == nil {
		return 0, fmt.Errorf("系统设置未初始化")
	}
	d, ok := registryByKey[key]
	if !ok || d.Type != "int" {
		return 0, fmt.Errorf("设置项 %s 不是可递增的整数项", key)
	}
	expr := "value + 1"
	if s.db.Dialector != nil && s.db.Dialector.Name() == "postgres" {
		expr = "CAST(CAST(value AS BIGINT) + 1 AS TEXT)"
	}
	// 单条 SQL 原子递增；WHERE 用 map 让 gorm 给 MySQL 的保留字 key 加引号。
	if err := s.db.Model(&Setting{}).
		Where(map[string]interface{}{"key": key}).
		Update("value", gorm.Expr(expr)).Error; err != nil {
		return 0, err
	}
	// 回读真值：不读内存缓存（它还是旧值）。
	var row Setting
	if err := s.db.Where(map[string]interface{}{"key": key}).First(&row).Error; err != nil {
		return 0, err
	}
	next, err := strconv.ParseInt(row.Value, 10, 64)
	if err != nil || next < 1 {
		next = 1
	}
	// 同步内存缓存，让下一次请求立刻读到新版本号。
	s.mu.Lock()
	s.values[key] = strconv.FormatInt(next, 10)
	s.mu.Unlock()
	return next, nil
}

// Public 返回非敏感公开项（小程序 / 前端引导用）。
func Public() map[string]string {
	g := getStore()
	m := make(map[string]string, len(publicKeys))
	for k := range publicKeys {
		m[k] = g.GetString(k, "")
	}
	return m
}
