package model

import (
	"strings"
	"time"

	"gorm.io/gorm"
)

// Employee 员工即名片主体；staff_id 为对外唯一编号
// Landline（座机）为员工个人办公电话，与 company_info.tel（公司总机）是两个层级：
// 小程序名片「座机」行优先展示本人的，为空时回退到公司总机。
// CompanyID 为租户外键：员工归属企业；登录令牌携带该值实现后台按租户隔离。
type Employee struct {
	StaffID   int64  `gorm:"primaryKey;autoIncrement;column:staff_id" json:"staffId"`
	CompanyID int64  `gorm:"column:company_id;index" json:"companyId"`
	Title     string `gorm:"column:title" json:"title"`       // 职位（对外展示）
	Avatar    string `gorm:"column:avatar" json:"avatar"`     // 头像
	Landline  string `gorm:"column:landline" json:"landline"` // 座机（办公号，按业务电话处理，不加密）
	OpenID    string `gorm:"column:openid" json:"openid"`     // 微信 openid（登录时采集，供后台核实身份）
	// OpenAppID：openid 所属小程序的 AppID（与 Admin.WXAppID 同口径，下发新线索提醒用）。
	OpenAppID string `gorm:"column:open_app_id;index" json:"-"`
	// WecomUserid 企业微信自建应用通讯录里的成员 userid（0103）。
	// 只在本企业后台「企微定向提醒」页维护，供按 staff_id 定向派单；
	// json:"-" 不进公开 /api/team 等任何契约；空串=不通过企微应用收提醒。
	WecomUserid string `gorm:"column:wecom_userid;size:64;not null;default:''" json:"-"`
	// DingtalkUserid 钉钉通讯录成员 userid（0104），与 WecomUserid 独立，绝不混发。
	DingtalkUserid string `gorm:"column:dingtalk_userid;size:64;not null;default:''" json:"-"`
	// FeishuUserid 飞书通讯录成员 user_id（0107），与另两家独立，绝不混发。
	FeishuUserid string `gorm:"column:feishu_userid;size:64;not null;default:''" json:"-"`
	// DirectedNotify 本人是否接收企微 / 钉钉 / 飞书定向提醒（0106）。
	// 缺省 true 保证存量行为不变；关闭只影响这一人的定向提醒，不清 userid 映射。
	DirectedNotify bool   `gorm:"column:directed_notify;not null;default:true" json:"-"`
	PasswordHash   string `gorm:"column:password_hash" json:"-"`
	Status         string `gorm:"column:status;default:enabled" json:"status"` // enabled / disabled
	TokenVersion   int    `gorm:"column:token_version;default:0" json:"-"`     // 安全戳：改密/禁用自增，令旧令牌失效
	// ---- 小程序「我的」页菜单授权（四项，按员工逐个授权）----
	// 产品口径：海报 / 统计是「本职功能」默认给（true）；团队成员 / 管理员登录是
	// 「额外能力」默认拒绝（false）。管理员在员工列表「操作 → 功能授权」弹窗里逐个勾选。
	// 这四列不塞进编辑资料接口：授权与资料是两件事，混在一起保存会把授权误清零。
	// 名片墙本身不受这些开关影响——访客扫码仍能看到墙，这里只管员工端菜单的显隐。
	ShowPosterEntry bool `gorm:"column:show_poster_entry;default:true" json:"showPosterEntry"`
	ShowTeamEntry   bool `gorm:"column:show_team_entry;default:false" json:"showTeamEntry"`
	ShowStatEntry   bool `gorm:"column:show_stat_entry;default:true" json:"showStatEntry"`
	ShowAdminEntry  bool `gorm:"column:show_admin_entry;default:false" json:"showAdminEntry"`
	// ShowLeadEntry 员工「我的」页是否显示「访客线索」入口（0077），默认不显示。
	// 与 HomeLayout.ShowLeadEntry（名片页访客留资入口，默认显示）是两个不同概念：
	// 那个控制访客能否留资，这个控制员工能否看到自己收到的线索菜单。
	// 默认 false 是零值，gorm default:false 不会踩「显式 false 存不进去」的坑。
	ShowLeadEntry bool `gorm:"column:show_lead_entry;default:false" json:"showLeadEntry"`
	// LeadNotify 是否在小程序里同意过「新访客线索提醒」。
	//
	// 与 Admin.TodoSubscribe 同口径：绑定 openid 是「能免密登录」的被动能力，
	// 不能推断他愿意收推送，必须本人显式授权后才置 1。默认 false 表达
	// 「明确不要」——这里不用 *bool，新增字段没有「没表态=默认开」的历史包袱。
	// json:"-"：不出 Employee 契约，公开接口 /api/team 等绝不携带这个开关；
	// 端上从 /api/employee/me 的根级 leadNotify 读（与 wechatBound 同位置）。
	LeadNotify bool `gorm:"column:lead_notify;default:false" json:"-"`
	// LeadNotifyFailedAt 新线索提醒最近一次未送达（微信 43101：未授权或一次性订阅
	// 额度用尽）的时间（0099）。与 Admin.TodoNotifyFailedAt 同口径：只记补充授权
	// 能解决的失败，发送成功或员工重新授权后清回 NULL。
	LeadNotifyFailedAt *time.Time `gorm:"column:lead_notify_failed_at" json:"-"`
	CreatedAt          time.Time  `gorm:"column:created_at" json:"createdAt"`

	// ---- PII 明文：只存在内存，不落库（gorm:"-"）。读写由 pii 钩子在边界加解密，
	//      因此 handler 仍按普通字符串使用这些字段，无感。JSON 名保持不变（对外契约不变）。
	Name     string `gorm:"-" json:"name"`
	Phone    string `gorm:"-" json:"phone"`    // 手机（主号，同时是登录账号）
	Phone2   string `gorm:"-" json:"phone2"`   // 手机 2（选填）：名片「手机」行下方并列展示，不参与登录
	Email    string `gorm:"-" json:"email"`    // 邮箱
	Nickname string `gorm:"-" json:"nickname"` // 微信昵称（登录时授权采集）

	// ---- PII 密文：落库到**原列名**（保证存量列/迁移列一致）+ 盲索引（等值检索用）。
	//      盲索引是 HMAC 派生值，不可逆、泄露「相等」这一点信息，用于登录/后台检索。
	NameEnc      string `gorm:"column:name" json:"-"`
	PhoneEnc     string `gorm:"column:phone" json:"-"`
	Phone2Enc    string `gorm:"column:phone2" json:"-"`
	EmailEnc     string `gorm:"column:email" json:"-"`
	NicknameEnc  string `gorm:"column:nickname" json:"-"`
	NameBidx     string `gorm:"column:name_bidx" json:"-"`
	PhoneBidx    string `gorm:"column:phone_bidx" json:"-"`
	Phone2Bidx   string `gorm:"column:phone2_bidx" json:"-"`
	EmailBidx    string `gorm:"column:email_bidx" json:"-"`
	NicknameBidx string `gorm:"column:nickname_bidx" json:"-"`
}

// Company 租户（企业）。多租户第一期：朗汇机电为 1 号租户，存量数据全部归属。
// 与 CompanyInfo 是 1:1——CompanyInfo.company_id 指向本表主键，企业基础信息
// （全称/简称/地址/电话/LOGO）按租户隔离。
// status: enabled / disabled；停用后该企业的管理员与员工均不能登录（见 handler/auth.go）。
type Company struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	Name      string `gorm:"column:name" json:"name"`
	ShortName string `gorm:"column:short_name" json:"shortName"` // 企业简称：PC 后台侧边栏品牌名 + 公司信息简称的初始值；公司信息里的简称仅用于小程序展示，两者相互独立
	// LoginCode 登录页白标码（登录页根路径 /<白标码>）：小写字母/数字/连字符 slug，不能与后台路径同名，仅精确匹配。
	// 命中 enabled 企业时，公开接口回传该企业 ShortName 作为登录页品牌名；未命中回落全局 brand_name。
	// 空串 = 未配置（多数企业不配，登录页回落全局品牌）。唯一性由后端写入时校验（见 handler/companies.go）。
	LoginCode string `gorm:"column:login_code" json:"loginCode"`
	Status    string `gorm:"column:status;default:enabled" json:"status"`
	// MPMode 小程序接入方式（迁移 0087）：platform=平台统一版（员工从平台小程序
	// 进入，靠扫码/分享参数识别企业）；independent=企业自有小程序（源码编译期
	// 写死 company_id，用自己的 AppID/密钥/版本）。默认 platform。
	//
	// 这是**产品交付形态**，不是凭据有无的推论：没配凭据也可能后来才补，
	// 配了凭据的企业也可能正在回退到平台版。界面按这一列决定显示哪些操作，
	// 后端按这一列拦截不属于该形态的写请求（见 handler/mp_mode.go）。
	// 刻意不写 gorm default tag：直接 Create(&Company{}) 的测试/工具会写入空串，
	// 表示「迁移前老数据/未表达形态」，按兼容路径放行；API 新建一律显式填值。
	MPMode string `gorm:"column:mp_mode;size:16" json:"mpMode"`
	// LocalMirrorEnabled 该企业是否开启「上传成功后从云异步回拉本地镜像」（迁移 0056）。
	// 默认 false：镜像会占额外磁盘，且只对云桶租户有意义，必须逐家显式打开。
	// 平台对象（cid=0）不受这一列约束，只看系统总闸 local_mirror_enabled。
	LocalMirrorEnabled bool      `gorm:"column:local_mirror_enabled" json:"localMirrorEnabled"`
	CreatedAt          time.Time `gorm:"column:created_at" json:"created_at"`

	// IndustryPackCode 开通时选用的行业包 code（迁移 0080）。空 = 未绑定。
	//
	// 这三个字段是**记账**，不是运行时真值源：开通时包里的内容已经复制成这家
	// 企业自己的行（外观 / 分类 / 文案 / 开关），运行期一律读那些行。所以包退役、
	// 改版、甚至从二进制里删掉，都不影响已开通的企业。
	IndustryPackCode string `gorm:"column:industry_pack_code" json:"industryPackCode"`
	// IndustryPackVersion 当初应用的包版本（如 1.0.0），用于升级时与当前版本 diff。
	IndustryPackVersion string `gorm:"column:industry_pack_version" json:"industryPackVersion"`
	// IndustryPackAppliedAt 最近一次应用时间。nil = 从未应用。
	// 用指针是为了让「从未应用」可表达：零值 time.Time 写进 MySQL DATETIME 会变成
	// '0000-00-00'（严格模式下插不进去）或 '1970-01-01'（看着像真有这回事）。
	IndustryPackAppliedAt *time.Time `gorm:"column:industry_pack_applied_at" json:"industryPackAppliedAt"`
	// IndustryPackSnapshot 上次成功应用行业包时的基线快照 JSON（迁移 0082）。
	// 记录「按当时版本应用后应有值」；升级时与现网行比较，客户改过的项不覆盖。
	// nil = 该企业是在加这列之前开通 / 未绑定：没有基线就拒绝自动升级，宁可不改。
	// 不进任何出参（含客户配置摘要），json:"-"。
	IndustryPackSnapshot *string `gorm:"column:industry_pack_snapshot;type:text" json:"-"`
}

// DefaultMPOrgTagline 独立版「我的」页企业门面副标题缺省文案（0113）。
// 与小程序端缺省值同文案：老后端 / 未配置企业都落这一句，后台留空即恢复默认。
const DefaultMPOrgTagline = "企业专属数字名片 · 连接每一次商务相遇"

// EffectiveMPOrgTagline 返回实际展示的门面副标题，空配置回落默认。
func EffectiveMPOrgTagline(custom string) string {
	if s := strings.TrimSpace(custom); s != "" {
		return s
	}
	return DefaultMPOrgTagline
}

// TableName 显式指定单数表名：GORM 默认会把 Company 复数化为 companies，
// 与 migrations/0011 的 company 表不一致（开发/生产两张名）。
func (Company) TableName() string { return "company" }

// CompanyInfo 企业基础信息（首页固定展示）。
// company_id 为租户外键（唯一）：一个企业一行；历史 id=1 单行迁移为 company_id=1（朗汇）。
type CompanyInfo struct {
	ID        int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	FullName  string `gorm:"column:full_name" json:"fullName"`
	ShortName string `gorm:"column:short_name" json:"shortName"` // 企业简称（小程序顶栏居中展示）
	// CompanyNameScale 首页视频下方「公司名称」的展示档位（见 TextScale* 四档）。
	// 与简介文字各自独立一列：客户常只关其中一个（例如保留公司名、去掉长简介）。
	// 历史行空串归一成 large，保持现有字号/显示，升级零视觉突变。
	CompanyNameScale string `gorm:"column:company_name_scale;size:16;default:large" json:"companyNameScale"`
	Address          string `gorm:"column:address" json:"address"`
	Tel              string `gorm:"column:tel" json:"tel"`
	Logo             string `gorm:"column:logo" json:"logo"`
	// MPOrgTagline 独立版小程序「我的」未登录首屏的企业门面副标题（0113）。
	// 空串 = 用 DefaultMPOrgTagline，存量租户升级零视觉突变。
	MPOrgTagline string `gorm:"column:mp_org_tagline;size:80;not null;default:''" json:"mpOrgTagline"`

	// ---- 小程序「默认进入」（0034 / 0114 语义收口）：裸启动落到企业门户页还是某个员工的名片 ----
	//
	// 裸启动 = 扫微信「体验版二维码」/ 直接打开小程序，微信不带任何参数，
	// 端上拿不到 staffId，只能由服务端告诉它该去哪个页面。
	//
	// 缺省 portal（企业门户页，0114 起）：先看企业门面，点谁看谁。
	// 历史值 wall（0034 的「名片墙」）：名片墙已降级为员工内部页，
	// 这个值由 NormalizeMpEntryMode 按 portal 读，存量企业升级不需要迁移配置。
	MpEntryMode    string `gorm:"column:mp_entry_mode;default:portal" json:"mpEntryMode"`
	MpEntryStaffID int64  `gorm:"column:mp_entry_staff_id;default:0" json:"mpEntryStaffId"`

	// ---- 平台门户企业卡片展示字段（0117，见 model/portal_card.go） ----
	// 三项都只用于平台版小程序门户首页「选择企业」列表的企业卡片；
	// 企业在后台「公司信息」配置，空串 = 不展示该项，存量企业升级零视觉突变。
	PortalIndustry string `gorm:"column:portal_industry;size:20;not null;default:''" json:"portalIndustry"`
	PortalTagline  string `gorm:"column:portal_tagline;size:40;not null;default:''" json:"portalTagline"`
	PortalAddress  string `gorm:"column:portal_address;size:40;not null;default:''" json:"portalAddress"`
}

// 小程序裸启动落地页的两种取值（company_infos.mp_entry_mode，0114 起）。
const (
	// MpEntryPortal 企业门户页：先看企业门面（LOGO / 简介 / 电话 / 地址 / 精选项目），
	// 门户底部是否展示员工宫格由「门户员工名片墙」开关（show_team_wall）单独决定。
	// 缺省值。
	MpEntryPortal = "portal"
	// MpEntryStaff 直接进指定员工的名片（「一张名片打天下」的用法）
	MpEntryStaff = "staff"
	// MpEntryLegacyWall 0034 的历史值：当时落地页是名片墙（pages/team/team）。
	// 只用于读侧归一与写侧兼容（老后台壳仍会提交 wall），不再写回库。
	MpEntryLegacyWall = "wall"
)

// NormalizeMpEntryMode 归一 mp_entry_mode：空串（历史行）/ 旧值 wall 一律按 portal。
//
// 不做「未知值报错」而是回落：这一列只影响落地页，遇到脏数据时把访客
// 送到企业门户页（总能打开）比让他看到错误页合理。
func NormalizeMpEntryMode(mode string) string {
	if mode == MpEntryStaff {
		return MpEntryStaff
	}
	return MpEntryPortal
}

// CompanyProfile 公司简介 + 视频（按租户隔离，company_id 唯一）
//
// videoSource 决定小程序端渲染哪一档（取值见下方 VideoSource* 常量，空串等同 none）：
//
//	none     不展示视频，显示封面占位（默认）
//	channels 微信视频号：<channel-video feed-id>；存储与流量全由微信承担，且官方声明「组件调用无资质要求」
//	         同主体填 videoFeedId（可自动播放）；跨主体改填 videoFeedToken——
//	         feed-id 官方明确「仅同主体时生效」，跨主体必须走 feed-token（基础库 2.31.1+，
//	         非个人主体小程序，且强制 autoplay=false）。两者二选一，feedId 优先。
//	upload   云存储上传：文件落在已配置的对象存储（OSS/COS/MinIO），直传不经应用服务器
//	url      外部 MP4 直链：客户自备 URL，流量与视听类目资质由客户自行承担
//	tencent  腾讯视频插件（provider wxa75efa648b60994b）：小程序端 <txv-video vid>，原位播放、
//	         画面无视频号角标，且插件自带 bindplay——video_play 埋点也能记上（视频号档记不了）。
//	         门槛在部署侧：插件须在 app.json 静态声明，未授权会让整个小程序编译失败，
//	         故由 config.TencentVideo（MP_TENCENT_VIDEO）显式开启，默认关。
//
// videoUrl 由 upload / url 两档共用，同时充当 channels / tencent 开启 videoFallbackUrl 时的兜底源。
// videoBackupUrl 只服务 upload / url 两档：主 MP4 加载失败时切换的备用地址。
// 两者不能共用一列——否则后台填的备用地址会在保存主视频源时被覆盖。
type CompanyProfile struct {
	ID        int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	IntroText string `gorm:"column:intro_text;type:text" json:"introText"`
	// IntroFontScale 简介文字字号档位（见下方 IntroFont* 常量）。空串等同 large：
	// 该列后加，历史行的简介按 large 渲染；large 现为 30rpx（2026-11-18 从 28rpx
	// 上调，把三档区间从 2rpx 拉到 4rpx，否则真机几乎看不出差别）。
	// 归一成 large 让升级前后档位语义一致，也免得每个消费端各写一遍兜底。
	IntroFontScale string `gorm:"column:intro_font_scale;size:16;default:large" json:"introFontScale"`
	VideoSource    string `gorm:"column:video_source" json:"videoSource"`
	VideoChannelID string `gorm:"column:video_channel_id" json:"videoChannelId"`
	// VideoChannelPlayMode 决定视频号档在小程序里是内嵌播放还是跳转打开（见下方常量）。
	// 该列后加，历史行空串归一成 embed，升级前后视觉一致。
	VideoChannelPlayMode string `gorm:"column:video_channel_play_mode;size:16;default:embed" json:"videoChannelPlayMode"`
	VideoFeedID          string `gorm:"column:video_feed_id" json:"videoFeedId"`
	// 跨主体兜底：视频号与我们小程序不同主体时，feed-id 无效，必须改用 feed-token。
	// 二者二选一，feedId 优先（同主体可自动播放，体验更好）。
	VideoFeedToken   string `gorm:"column:video_feed_token" json:"videoFeedToken"`
	VideoVid         string `gorm:"column:video_vid" json:"videoVid"`
	VideoURL         string `gorm:"column:video_url" json:"videoUrl"`
	VideoFallbackURL bool   `gorm:"column:video_fallback_url;default:false" json:"videoFallbackUrl"`
	// VideoBackupURL：自托管 MP4（upload / url）档的备用地址。
	// videoUrl 是这一档的主视频源；channels / tencent 档反过来把 videoUrl 当兜底源。
	// 启用与否统一由 VideoFallbackURL 控制。独立一列，避免主源与备用地址互相覆盖。
	// 空串=没配备用；迁移 0038 只加列、默认空，升级不突变存量。
	VideoBackupURL string `gorm:"column:video_backup_url" json:"videoBackupUrl"`
	// VideoAutoplay 进页面就自动播放。**默认 false**（与微信原生 <video> 一致）。
	//
	// 为什么需要这个字段：腾讯视频插件的 <txv-video> **autoplay 默认是 true**
	// （官方参数表如此，与原生 video 相反）。我们原来没显式传，于是腾讯视频档
	// 一进名片页就带声音自己播——对「只想看一眼名片」的访客是负面体验。
	// 现在由后台显式控制，默认不自动播放（迁移 0037）。
	//
	// 目前只作用于腾讯视频档；mp4 档（upload / url）本就默认不自动播放，
	// 要放开时在 company-video 的 mp4 分支绑同一个属性即可，无需再加字段。
	VideoAutoplay bool   `gorm:"column:video_autoplay;default:false" json:"videoAutoplay"`
	Cover         string `gorm:"column:cover" json:"cover"`
}

// 视频来源枚举（company_profile.video_source）。
// 新增档位必须同步：handler/content.go 的 PUT 入参、小程序 company-video 组件、后台 CompanyProfile.vue。
const (
	VideoSourceNone     = "none"     // 不展示视频，显示封面占位
	VideoSourceChannels = "channels" // 微信视频号（推荐：零存储零流量零资质）
	VideoSourceUpload   = "upload"   // 云存储上传（对象存储，客户自有账号）
	VideoSourceURL      = "url"      // 外部 MP4 直链
	VideoSourceTencent  = "tencent"  // 腾讯视频插件（需 MP_TENCENT_VIDEO=1 才可选）
)

// 视频号档的播放方式。embed 是历史行为（<channel-video> 内嵌），redirect 走
// wx.openChannelsActivity 跳到视频号视频页（无主体限制，但会离开小程序页）。
// 新增取值必须同步后端归一、后台单选、小程序组件与 OpenAPI enum。
const (
	VideoChannelPlayModeEmbed    = "embed"
	VideoChannelPlayModeRedirect = "redirect"
	DefaultVideoChannelPlayMode  = VideoChannelPlayModeEmbed
)

// NormalizeVideoChannelPlayMode 把空串与非法值收敛到 embed：
// 老数据没有这一列，且展示偏好不该因为一个脏值让整段简介保存失败。
func NormalizeVideoChannelPlayMode(v string) string {
	if v == VideoChannelPlayModeRedirect {
		return VideoChannelPlayModeRedirect
	}
	return DefaultVideoChannelPlayMode
}

// 首页「视频下方文字区」（公司名 + 简介文字）共用的四档展示档位。
// 前三个是字号档；hidden 是关闭——端上用 wx:if **移除节点**，不是 display:none，
// 所以关闭后那一行连高度都不占，客户能真正腾出屏幕空间。
//
// 两处字段各自独立（company_profiles.intro_font_scale / company_infos.company_name_scale），
// 但共用这一套取值与归一函数：客户常只关其中一个，共用档位语义不会串。
//
// large 不写死 rpx：端上沿用各风格基线字号（default/warm 36rpx、ink/teal 30rpx），
// 升级存量零视觉突变；medium / small 才显式调小。ink/teal 的基线是 30rpx，
// 中/小档必须再单独覆盖（26/22），否则「大」与「中」会同字号。
const (
	TextScaleLarge  = "large"  // 基线字号（缺省，历史观感）
	TextScaleMedium = "medium" // 中
	TextScaleSmall  = "small"  // 小
	TextScaleHidden = "hidden" // 关闭：该区域不渲染
)

// DefaultTextScale 缺省档位。选 large 是因为两处存量都按基线渲染，
// 升级时改小或关掉等于把客户已经认可的首页偷偷改掉（见 0047 / 0048 迁移注释）。
const DefaultTextScale = TextScaleLarge

// IntroFont* 与 CompanyNameScale* 都是 TextScale* 的别名：
// 保留两套业务命名让调用点一眼看出改的是哪一处，但取值归一只有一份真值源。
const (
	IntroFontLarge  = TextScaleLarge
	IntroFontMedium = TextScaleMedium
	IntroFontSmall  = TextScaleSmall
	IntroFontHidden = TextScaleHidden

	CompanyNameScaleLarge  = TextScaleLarge
	CompanyNameScaleMedium = TextScaleMedium
	CompanyNameScaleSmall  = TextScaleSmall
	CompanyNameScaleHidden = TextScaleHidden
)

// DefaultIntroFontScale 保留旧名，供上一轮的调用点与守门继续引用。
const DefaultIntroFontScale = DefaultTextScale

// NormalizeTextScale 把外部传入的档位归一；空串与非法值都落回缺省档。
// 非法值不报错而是归一，是因为这是**纯展示偏好**：直接调接口塞了个脏值，
// 最坏也只是字大一点或没关掉，不该让整段内容保存失败（展示字段一律宽松）。
func NormalizeTextScale(v string) string {
	switch v {
	case TextScaleLarge, TextScaleMedium, TextScaleSmall, TextScaleHidden:
		return v
	default:
		return DefaultTextScale
	}
}

// NormalizeIntroFontScale / NormalizeCompanyNameScale 是同一归一函数的两个业务别名。
func NormalizeIntroFontScale(v string) string   { return NormalizeTextScale(v) }
func NormalizeCompanyNameScale(v string) string { return NormalizeTextScale(v) }

// IsValidVideoSource 校验 video_source 取值。空串按 none 处理：
// 该列是后加的，历史行没有值，不能因为缺省就把保存整个拒掉。
func IsValidVideoSource(s string) bool {
	switch s {
	case "", VideoSourceNone, VideoSourceChannels, VideoSourceUpload, VideoSourceURL, VideoSourceTencent:
		return true
	}
	return false
}

// AchievementCategory 经典业绩分类（种子 8 类，按租户隔离）
type AchievementCategory struct {
	ID        int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index" json:"companyId"`
	Name      string `gorm:"column:name" json:"name"`
	Icon      string `gorm:"column:icon" json:"icon"`
	Sort      int    `gorm:"column:sort" json:"sort"`
	IsLocked  bool   `gorm:"column:is_locked;default:false" json:"isLocked"`
	// Enabled 分类是否对外启用（0081）。true = 正常；false = 整组隐藏：分类不出现在
	// 首页分类墙与「更多案例」分类条，其下案例不进精选/示例/按分类查询，详情按已下架处理。
	// 后台列表照常包含停用项（否则停掉就找不回来）。
	//
	// 刻意不写 gorm default:true tag：GORM 对带 default 的 bool 零值(false)会在 INSERT
	// 时省略该列、被数据库 DEFAULT 1 覆盖，导致「新建时就停用」存不进去。缺省 true 由
	// 迁移 DEFAULT 1 + 创建点显式赋值两处保证，写入侧（Updates map）才能如实存 false。
	Enabled   bool           `gorm:"column:enabled" json:"enabled"`
	DeletedAt gorm.DeletedAt `gorm:"column:deleted_at" json:"-"`
}

// ProjectCase 项目案例（按租户隔离）
type ProjectCase struct {
	ID         int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID  int64  `gorm:"column:company_id;index" json:"companyId"`
	CategoryID int64  `gorm:"column:category_id;index" json:"categoryId"`
	Name       string `gorm:"column:name" json:"name"`
	Summary    string `gorm:"column:summary" json:"summary"`
	// type:text 是方言通用写法：SQLite / PostgreSQL 的 AutoMigrate 都认；
	// MySQL 生产表的 detail 列由 migrations/0001_init.sql 定义为 MEDIUMTEXT，不受此 tag 影响。
	Detail         string         `gorm:"column:detail;type:text" json:"detail"`
	Cover          string         `gorm:"column:cover" json:"cover"`
	Album          string         `gorm:"column:album;type:json" json:"-"` // 存 JSON 数组字符串
	IsHomeFeatured bool           `gorm:"column:is_home_featured;default:false" json:"isHomeFeatured"`
	Enabled        bool           `gorm:"column:enabled;default:true" json:"enabled"`
	Sort           int            `gorm:"column:sort" json:"sort"`
	CreatedAt      time.Time      `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt      time.Time      `gorm:"column:updated_at" json:"updatedAt"`
	DeletedAt      gorm.DeletedAt `gorm:"column:deleted_at" json:"-"`

	// CategoryName 非持久化：列表/详情接口回填分类名，避免前端二次查询
	// （见《跳转页组件与接口字段映射》§4）。gorm:"-" 让 GORM 忽略它。
	CategoryName string `gorm:"-" json:"categoryName,omitempty"`
}

// BizService 业务服务（富文本含视频号块，按租户隔离）
type BizService struct {
	ID        int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index" json:"companyId"`
	Title     string `gorm:"column:title" json:"title"`
	Icon      string `gorm:"column:icon" json:"icon"` // 业务服务图标（首页服务区卡片展示）
	// type:text 同上：方言通用；MySQL 生产表 content 列为 MEDIUMTEXT（由迁移脚本定义）。
	Content   string         `gorm:"column:content;type:text" json:"content"`
	Sort      int            `gorm:"column:sort" json:"sort"`
	CreatedAt time.Time      `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt time.Time      `gorm:"column:updated_at" json:"updatedAt"`
	DeletedAt gorm.DeletedAt `gorm:"column:deleted_at" json:"-"`
}

// 详情页「更新于」的展示档位（home_layouts.project_time_mode / service_time_mode）。
//
// 为什么需要它：详情页原先硬编码显示 content 行的 updated_at，精确到秒。这个值是
// 「运营最后一次保存的时间」而非「案例交付时间」——批量整理内容会让全站案例在同一天
// 集体显示「更新于」，秒级精度对访客也只是噪音。档位交给租户自选，两端都按它渲染。
const (
	TimeModeHidden = "hidden" // 不显示
	TimeModeDate   = "date"   // 只到日：2026-11-10
	TimeModeMinute = "minute" // 到分：2026-11-10 14:34
)

// DefaultTimeMode 缺省档位。
//
// 选 date 而不是 hidden：升级时存量租户的时间显示**不消失**，只是不再暴露秒级，
// 属于「变干净」而非「东西不见了」；要彻底隐藏可以在后台一键关掉。
const DefaultTimeMode = TimeModeDate

// NormalizeTimeMode 把外部传入的档位归一；非法值返回空串，由调用方决定报错。
//
// 空串按缺省处理：新建 home_layouts 行时没显式给值，应落到 DefaultTimeMode，
// 而不是变成「不认识的值」。
func NormalizeTimeMode(v string) string {
	switch v {
	case "":
		return DefaultTimeMode
	case TimeModeHidden, TimeModeDate, TimeModeMinute:
		return v
	default:
		return ""
	}
}

// 首页精选案例的循环呈现效果（home_layouts.featured_effect）。
//
// 小程序端不能动态加载 WXSS，效果是随包内置的四套动画，后台只下发 id 选择：
//   - static 静态平铺（升级前行为，存量租户零视觉突变）
//   - fade   淡入淡出轮播
//   - scroll 横向滚动轮播
//   - flip   3D 翻转轮播
//
// 非法值归一为空串由调用方拒绝写入，避免端上落到「既不是静态也不是轮播」的空白态。
const (
	FeaturedEffectStatic = "static"
	FeaturedEffectFade   = "fade"
	FeaturedEffectScroll = "scroll"
	FeaturedEffectFlip   = "flip"
)

// 首页精选案例封面图的裁切比例（home_layouts.featured_ratio）。
//
// 小程序不能动态加载 WXSS，比例档位随包内置，后台只下发 id 选择：
//   - none 不裁切（升级前行为，图片按原比例 widthFix 自适应，存量租户零视觉突变）
//   - 16:9 / 4:3 / 2:1 / 1:1 固定比例容器 + aspectFill 居中裁切：
//     图片等比放大到短边贴合容器，长边溢出部分居中裁掉。
//
// 非法值归一为空串由调用方拒绝写入，避免端上落到「既不是原图也不是任何档位」的空白态。
const (
	FeaturedRatioNone = "none"
	FeaturedRatio16x9 = "16:9"
	FeaturedRatio4x3  = "4:3"
	FeaturedRatio2x1  = "2:1"
	FeaturedRatio1x1  = "1:1"
)

// DefaultFeaturedRatio 缺省不裁切，与加配置前完全一致。
const DefaultFeaturedRatio = FeaturedRatioNone

// NormalizeFeaturedRatio 归一裁切比例；非法值返回空串由调用方拒绝。
func NormalizeFeaturedRatio(v string) string {
	switch v {
	case "":
		return DefaultFeaturedRatio
	case FeaturedRatioNone, FeaturedRatio16x9, FeaturedRatio4x3, FeaturedRatio2x1, FeaturedRatio1x1:
		return v
	default:
		return ""
	}
}

// DefaultFeaturedEffect 缺省效果：静态平铺，与加配置前完全一致。
const DefaultFeaturedEffect = FeaturedEffectStatic

// 首页展示数量的缺省值。分类取上限 20 = 不截断，效果取 static = 升级前的平铺；
// 精选只能取配置上限 3（范围 0~3 仍无法表达「不限」，0 的语义是不显示精选），
// 超出 3 张的租户会收敛到排序最前的 3 张——数据不丢，管理员可用案例的
// 「首页精选」开关改选呈现哪几张。
const (
	DefaultCategoryLimit = 20
	DefaultFeaturedCount = 3
)

// NormalizeFeaturedEffect 归一循环效果；非法值返回空串由调用方拒绝。
func NormalizeFeaturedEffect(v string) string {
	switch v {
	case "":
		return DefaultFeaturedEffect
	case FeaturedEffectStatic, FeaturedEffectFade, FeaturedEffectScroll, FeaturedEffectFlip:
		return v
	default:
		return ""
	}
}

// 名片卡右上角企业 LOGO 的显示档位（home_layouts.logo_size / logo_align）。
//
// 为什么需要它：LOGO 原来是写死的 150×44rpx + aspectFit。aspectFit 会把图片
// **按比例缩到框内并居中**，所以一张正方形 LOGO 只占 44rpx 宽，左右各留约 53rpx
// 空白——在右上角看起来「浮在偏左的位置」，小尺寸图尤其明显。客户换图后只能接受
// 这个观感，没有可调的地方。
//
// 两端的分工：后端只存两个档位字符串，不做任何像素计算；具体 rpx 尺寸、对齐方式
// 全在 miniprogram/app.wxss 与 employee-card 组件里（小程序不能动态加载 WXSS，
// 与精选案例的循环效果同一套路）。
//
// 升级零视觉突变：缺省 Size=medium（= 原来的 150×44）、Align=center
// （= aspectFit 原本的居中行为），存量租户看到的画面一字不变。
const (
	LogoSizeSmall  = "small"  // 小：36rpx 高，区块宽 110rpx
	LogoSizeMedium = "medium" // 中：44rpx 高，区块宽 150rpx（原值，缺省）
	LogoSizeLarge  = "large"  // 大：52rpx 高，区块宽 190rpx
)

// LOGO 在「右上角区块」内的水平对齐。语义边界必须先说清，否则客户会以为
// 「靠左」是把 LOGO 挪到姓名旁边：
//   - 只影响**内容宽度小于区块宽度**的图（方块 / 竖版 LOGO）；
//   - 横版长条 LOGO 会撑满整个区块，三档看起来完全一样。
//
// 之所以只在这个小区块内对齐、而不是整行：整行对齐会让 LOGO 跑到姓名旁边或屏幕正中，
// 那就不是「右上角 LOGO」了。客户要的是几像素级的微调，不是换版式。
const (
	LogoAlignLeft   = "left"   // 靠区块左缘
	LogoAlignCenter = "center" // 居中（缺省，= 原 aspectFit 的观感）
	LogoAlignRight  = "right"  // 靠区块右缘（= 贴卡片右边缘）
	// LogoAlignHidden 关闭：名片卡右上角整块不渲染（LOGO 图与「无图时用企业简称兜底」
	// 一起收掉）。不另加布尔列，与 companyNameScale / introFontScale 的 hidden 档同一形态。
	LogoAlignHidden = "hidden"
)

// 缺省档位：两者都取「加配置前」的表现。
const (
	DefaultLogoSize  = LogoSizeMedium
	DefaultLogoAlign = LogoAlignCenter
)

// NormalizeLogoSize 归一尺寸档；空串与非法值都落回缺省档。
//
// 与时间档位（非法即拒）不同：这是纯展示偏好，端上拿到不认识的档只会让 class 落空、
// 退回基线尺寸，不会「东西不见了」。归一成 medium 保证语义一致。
func NormalizeLogoSize(v string) string {
	switch v {
	case LogoSizeSmall, LogoSizeMedium, LogoSizeLarge:
		return v
	default:
		return DefaultLogoSize
	}
}

// NormalizeLogoAlign 归一位置档（含 hidden = 关闭不显示）；空串与非法值都落回 center（原观感）。
func NormalizeLogoAlign(v string) string {
	switch v {
	case LogoAlignLeft, LogoAlignCenter, LogoAlignRight, LogoAlignHidden:
		return v
	default:
		return DefaultLogoAlign
	}
}

// 封面图名称（业绩分类 / 精选案例 / 业务服务三处）的对齐与字体档位（0073）。
//
// 为什么有 default 档：这三处名称在不同整体风格下对齐方式本就不同（default/ink/teal
// 左对齐、warm 继承居中），字体则全部跟随系统。缺省必须「不加任何规则」，
// 存量租户升级后逐像素不变——把缺省设成 left/center 或某款字体都会造成静默改版。
const (
	CoverNameAlignDefault = "default"
	CoverNameAlignLeft    = "left"
	CoverNameAlignCenter  = "center"
	CoverNameAlignRight   = "right"
)

// 字体档位只存档名，不存自由 CSS。小程序不能动态加载 WXSS，字体族随包发布；
// 存档名才能端上映射成完整字体栈（含 iOS/Android 回退），自由值会注入失败。
// 楷体 / 仿宋 / 雅黑 / 得意黑 / 圆体 / 毛笔楷 / 行书走动态 WOFF 子集，覆盖各机型系统字库差异。
const (
	CoverNameFontDefault  = "default"  // 不写 font-family，跟随系统
	CoverNameFontSerif    = "serif"    // 宋体
	CoverNameFontSans     = "sans"     // 黑体
	CoverNameFontYaHei    = "yahei"    // 雅黑（开源替代子集）
	CoverNameFontKai      = "kai"      // 楷体（开源子集）
	CoverNameFontFangSong = "fangsong" // 仿宋（开源子集）
	CoverNameFontSmiley   = "smiley"   // 得意黑（开源子集）
	CoverNameFontRound    = "round"    // 圆体（寒蝉全圆体开源子集）
	CoverNameFontMaShan   = "mashan"   // 毛笔楷（马善政毛笔楷书开源子集）
	CoverNameFontZhiMang  = "zhimang"  // 行书（钟齐志莽行书开源子集）
)

// 粗体 / 斜体与对齐、字体同一套 default 语义（0073）：
// default = 不写规则、跟随当前风格（存量租户零突变）；
// bold/italic 显式开；normal 显式关（用于某风格自带加粗/倾斜时要抹掉）。
const (
	CoverNameWeightDefault = "default"
	CoverNameWeightBold    = "bold"
	CoverNameWeightNormal  = "normal"

	CoverNameStyleDefault = "default"
	CoverNameStyleItalic  = "italic"
	CoverNameStyleNormal  = "normal"
)

// 字号档（0073 增量）：large / medium / small，缺省 medium = 不写 font-size
// 规则、保持三处名称现有字号（24/26rpx），存量租户零突变。
// 之所以用 medium 而不是 default 作缺省档名：后台 radio 上「中」就是默认，
// 无需一个额外的「跟随」档；端上遇到 medium 直接不写 font-size。
const (
	CoverNameSizeLarge  = "large"
	CoverNameSizeMedium = "medium"
	CoverNameSizeSmall  = "small"
)

func NormalizeCoverNameAlign(v string) string {
	switch v {
	case CoverNameAlignDefault, CoverNameAlignLeft, CoverNameAlignCenter, CoverNameAlignRight:
		return v
	default:
		return CoverNameAlignDefault
	}
}

func NormalizeCoverNameFont(v string) string {
	switch v {
	case CoverNameFontDefault, CoverNameFontSerif, CoverNameFontSans, CoverNameFontYaHei,
		CoverNameFontKai, CoverNameFontFangSong, CoverNameFontSmiley, CoverNameFontRound,
		CoverNameFontMaShan, CoverNameFontZhiMang:
		return v
	default:
		return CoverNameFontDefault
	}
}

// 海报版式模板（12 款，与小程序 pages/poster/poster.ts 的 TEMPLATES 一一对应）。
// 放在 model 是为了让 industrypack 的包清单校验与 handler 的白名单共用同一份常量：
// 行业包里的推荐版式写错时必须在加载清单时就报错，而不是应用后才被归一成经典。
const (
	PosterTemplateClassic = "classic" // 经典名片：头像左上，右侧姓名职位，下方公司/地址/电话
	PosterTemplateCenter  = "center"  // 居中：头像居中、文字居中
	PosterTemplateMinimal = "minimal" // 极简：只姓名 + 职位 + 码
	PosterTemplateCard    = "card"    // 卡片：信息装进半透明卡片
	PosterTemplateSplit   = "split"   // 分栏：头像在左，文字全部右对齐
	PosterTemplateLeft    = "left"    // 大字：姓名 27px 独占一行 + 主色短线
	PosterTemplateStack   = "stack"   // 清单：每行「标签 + 值」两列对齐
	PosterTemplatePoster  = "poster"  // 画报：内容下沉到中下部，上方留给背景主体
	PosterTemplateGrid    = "grid"    // 双栏：联系方式拆两列「小标签 + 值」，信息密度最高
	PosterTemplateBanner  = "banner"  // 横幅：顶部主色刊头承载头像与姓名职位，下方信息左对齐
	PosterTemplateBadge   = "badge"   // 环徽：头像套主色圆环，信息居中紧凑收拢
	PosterTemplateOverlay = "overlay" // 压卡：头像骑跨圆角信息卡上沿，卡内信息居中
)

// 海报文字配色。auto = 按背景自动（有背景图用浅色字，白底用深色字）。
// 其余为「色系档」，每档都带明暗归属，换色不换可读性：
//   - 浅字系（用于深色图底）：light 白、warm 暖白；
//   - 深字系（用于浅色白底）：dark 墨黑、navy 墨蓝、forest 墨绿。
const (
	PosterTextAuto   = "auto"
	PosterTextLight  = "light"
	PosterTextWarm   = "warm"
	PosterTextDark   = "dark"
	PosterTextNavy   = "navy"
	PosterTextForest = "forest"
)

// NormalizePosterTemplate 把未知版式归一到经典；包校验另用 ValidPosterTemplate 拒绝未知值。
func NormalizePosterTemplate(v string) string {
	switch v {
	case PosterTemplateClassic, PosterTemplateCenter, PosterTemplateMinimal, PosterTemplateCard,
		PosterTemplateSplit, PosterTemplateLeft, PosterTemplateStack, PosterTemplatePoster,
		PosterTemplateGrid, PosterTemplateBanner, PosterTemplateBadge, PosterTemplateOverlay:
		return v
	default:
		return PosterTemplateClassic
	}
}

// ValidPosterTemplate 校验版式是否在白名单内（行业包校验用：未知值必须报错，不静默归一）。
func ValidPosterTemplate(v string) bool {
	switch v {
	case PosterTemplateClassic, PosterTemplateCenter, PosterTemplateMinimal, PosterTemplateCard,
		PosterTemplateSplit, PosterTemplateLeft, PosterTemplateStack, PosterTemplatePoster,
		PosterTemplateGrid, PosterTemplateBanner, PosterTemplateBadge, PosterTemplateOverlay:
		return true
	default:
		return false
	}
}

// NormalizePosterTextColor 未知文字配色归一到自动。
func NormalizePosterTextColor(v string) string {
	switch v {
	case PosterTextAuto, PosterTextLight, PosterTextWarm, PosterTextDark, PosterTextNavy, PosterTextForest:
		return v
	default:
		return PosterTextAuto
	}
}

// ValidPosterTextColor 校验文字配色是否在白名单内。
func ValidPosterTextColor(v string) bool {
	switch v {
	case PosterTextAuto, PosterTextLight, PosterTextWarm, PosterTextDark, PosterTextNavy, PosterTextForest:
		return true
	default:
		return false
	}
}

func NormalizeCoverNameWeight(v string) string {
	switch v {
	case CoverNameWeightDefault, CoverNameWeightBold, CoverNameWeightNormal:
		return v
	default:
		return CoverNameWeightDefault
	}
}

func NormalizeCoverNameStyle(v string) string {
	switch v {
	case CoverNameStyleDefault, CoverNameStyleItalic, CoverNameStyleNormal:
		return v
	default:
		return CoverNameStyleDefault
	}
}

func NormalizeCoverNameSize(v string) string {
	switch v {
	case CoverNameSizeLarge, CoverNameSizeMedium, CoverNameSizeSmall:
		return v
	default:
		return CoverNameSizeMedium
	}
}

// 精选案例分页指示条四档（0075）。缺省值逐字等于加配置前写死的观感：
// bar + theme + medium + center = 「未选中的 12rpx 半透明圆点、当前页拉长成
// 28rpx 主题主色条、整排居中」。存量租户升级后逐像素不变。
//
// 只存档位名不存自由 CSS：小程序不能动态加载 WXSS，形态/配色/尺寸/位置
// 都是随包发布的固定规则，自由值既注入不了也守不住对比度。
const (
	FeatDotStyleBar    = "bar"    // 当前页拉长成条（缺省，改造前行为）
	FeatDotStyleDot    = "dot"    // 等大圆点，只换颜色区分当前页
	FeatDotStyleNumber = "number" // 数字 1、2、3
)
const (
	FeatDotColorTheme     = "theme"     // 当前页用 --wc-primary（缺省）
	FeatDotColorAmber     = "amber"     // 琥珀金，不随主题
	FeatDotColorDarkGray  = "darkGray"  // 深灰，不随主题
	FeatDotColorLightGray = "lightGray" // 浅灰，不随主题
	FeatDotColorCapsule   = "capsule"   // 深色胶囊 + 白色高亮，任意主题下都清晰
)
const (
	FeatDotSizeSmall  = "small"
	FeatDotSizeMedium = "medium" // 缺省，保持 12/28rpx
	FeatDotSizeLarge  = "large"
)
const (
	FeatDotAlignLeft   = "left"
	FeatDotAlignCenter = "center" // 缺省
	FeatDotAlignRight  = "right"
)

func NormalizeFeatDotStyle(v string) string {
	switch v {
	case FeatDotStyleBar, FeatDotStyleDot, FeatDotStyleNumber:
		return v
	default:
		return FeatDotStyleBar
	}
}

func NormalizeFeatDotColor(v string) string {
	switch v {
	case FeatDotColorTheme, FeatDotColorAmber, FeatDotColorDarkGray, FeatDotColorLightGray, FeatDotColorCapsule:
		return v
	default:
		return FeatDotColorTheme
	}
}

func NormalizeFeatDotSize(v string) string {
	switch v {
	case FeatDotSizeSmall, FeatDotSizeMedium, FeatDotSizeLarge:
		return v
	default:
		return FeatDotSizeMedium
	}
}

func NormalizeFeatDotAlign(v string) string {
	switch v {
	case FeatDotAlignLeft, FeatDotAlignCenter, FeatDotAlignRight:
		return v
	default:
		return FeatDotAlignCenter
	}
}

// MaxLeadPromiseDays 对外承诺天数的上限（0072）。
//
// 为什么要有上限：这个数字会直接写进留资成功页的「我会在 N 天内联系您」，
// 是给访客看的对外承诺。后台数字框没有上限时，手滑多打一个 0 就变成
// 「我会在 30 天内联系您」——一句比不承诺更劝退的话，而且看起来是官方口径。
// 30 天既覆盖了长周期项目（装修 / 企业采购）的合理回访节奏，又不至于许出空头支票。
const MaxLeadPromiseDays = 30

// MaxIntroClamp 公司简介最多显示行数的上限（0079）。
//
// 为什么要有上限：这个数字会变成端上的行数截断（-webkit-line-clamp），
// 后台手滑打成 999 时简介会被折成一行，看起来像内容丢了，而后台看不出问题。
// 8 行已覆盖手机竖屏一屏内可读的极限，再多还不如选择「不截断」（0）。
const MaxIntroClamp = 8

// ClampLeadPromiseDays 钳制承诺天数到 [0, MaxLeadPromiseDays]；0 = 不承诺。
//
// 不返回错误而是静默钳制：这是纯展示偏好，与数量档位同一处理原则——
// 拒绝整次保存会让客户改了半天的版式一起丢掉，代价远大于把 999 变成 30。
func ClampLeadPromiseDays(v int) int {
	if v < 0 {
		return 0
	}
	if v > MaxLeadPromiseDays {
		return MaxLeadPromiseDays
	}
	return v
}

// 0092：小程序码入口标识样式与弹层背景枚举。
const (
	CardCodeBadgeCorner  = "corner" // 主题色圆形扫码角标（缺省，存量零突变）
	CardCodeBadgeDot     = "dot"    // 右下角极简圆点
	CardCodeBadgePill    = "pill"   // 右下角「码」小药丸
	CardCodeBadgeNone    = "none"   // 不显示任何标识，头像与 LOGO 仍可点击弹码
	DefaultCardCodeBadge = CardCodeBadgeCorner

	CodeModalClassic = "classic" // 纯白卡片 + 浅主题码衬底（缺省）
	CodeModalBrand   = "brand"   // 主题浅渐变卡片 + 白底码安全区
	CodeModalFrost   = "frost"   // 磨砂浅卡片 + 白底码安全区
	CodeModalInk     = "ink"     // 深墨蓝卡片 + 白底码安全区
	DefaultCodeModal = CodeModalClassic
)

// NormalizeCardCodeBadgeStyle 归一入口标识档；空串与非法值落回 corner（原观感）。
func NormalizeCardCodeBadgeStyle(v string) string {
	switch v {
	case CardCodeBadgeCorner, CardCodeBadgeDot, CardCodeBadgePill, CardCodeBadgeNone:
		return v
	default:
		return DefaultCardCodeBadge
	}
}

// NormalizeCodeModalStyle 归一弹层背景档；空串与非法值落回 classic（原观感）。
func NormalizeCodeModalStyle(v string) string {
	switch v {
	case CodeModalClassic, CodeModalBrand, CodeModalFrost, CodeModalInk:
		return v
	default:
		return DefaultCodeModal
	}
}

// HomeLayout 小程序展示配置（按租户隔离，company_id 唯一）。
//
// 名字里的 Home 是历史包袱：它最早只装首页板块顺序与首页背景，现在还承载详情页
// 的时间展示档位与小程序整体风格模板。改名要搬数据、要动公开接口路径，收益不抵风险，
// 故保留表名并在此说明——新增「展示类」配置可以继续放这里，但涉及权限/业务数据的不要塞进来。
type HomeLayout struct {
	ID        int64  `gorm:"primaryKey;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	Order     string `gorm:"column:order_col;type:json" json:"order"`
	// BgImage 小程序首页全屏背景图 URL（可取自内置素材库「首页背景」分类）。
	// 空串表示不设置背景——保持原有灰底布局（背景是可选增强，不是必填项）。
	BgImage string `gorm:"column:bg_image" json:"bgImage"`
	// BgMask 背景遮罩浓度 0~100：背景图上叠加的黑色蒙层不透明度，
	// 用于压暗花哨的背景、突出白色内容卡片与文字（0=不压暗，默认）。
	BgMask int `gorm:"column:bg_mask;default:0" json:"bgMask"`
	// BgGradientStrength 首页顶部品牌主色浓度 0~100（默认 100=原色，零突变）。
	// 控制无背景图时 .page 渐变顶部的品牌主色 alpha：管理员可在「名片页面样式」
	// 页签滑杆自选，100 即 var(--wc-primary) 原色、0 则几乎不显主色。
	// 与 bgMask 同属「页面样式」页签，和风格两轴分开写，互不冲掉。
	BgGradientStrength int `gorm:"column:bg_gradient_strength;default:100" json:"bgGradientStrength"`
	// CategoryLimit 首页「经典业绩」板块最多渲染的业绩分类数量，0~20。
	// 0 = 不渲染分类网格（精选案例不受影响，只隐藏分类图标墙）；缺省 20 = 不截断。
	CategoryLimit int `gorm:"column:category_limit;default:20" json:"categoryLimit"`
	// FeaturedCount 首页精选案例默认呈现数量 0~3（0=不显示精选）；实际精选不足时按实际数量渲染。
	FeaturedCount int `gorm:"column:featured_count;default:3" json:"featuredCount"`
	// FeaturedEffect 精选案例的循环呈现效果，取值见 FeaturedEffect* 常量。
	FeaturedEffect string `gorm:"column:featured_effect;size:16;default:static" json:"featuredEffect"`
	// FeaturedRatio 精选案例封面图的裁切比例，取值见 FeaturedRatio* 常量。
	// 缺省 none = 按原图比例展示（加配置前行为），四档比例走固定容器 + aspectFill 居中裁切。
	FeaturedRatio string `gorm:"column:featured_ratio;size:16;default:none" json:"featuredRatio"`
	// ShowCategoryName / ShowServiceName 是否在封面图**下方**再渲染一行文字名称（0050）。
	//
	// 缺省一律 false，因为设计稿把名称直接画进了封面图（业绩分类是「居住住宅」这类
	// 带字方图，业务服务是竖版卡），再渲染一行就是重复。客户换成不带字的封面图时，
	// 打开这两个开关即可让端上补回名称。
	//
	// 拆成两列而不是一个总开关：业绩分类与业务服务往往不是同一批素材风格，
	// 常见情况是「分类图换了素图、服务卡仍是带字卡」，共用一列会逼客户二选一。
	// ShowFeaturedName 精选案例封面图下方是否显示名称（0065），与 0050 的分类/服务开关同构。
	// 设计稿把名称画进封面图，默认不重复渲染；换成素图后打开即可补回。
	// 单独一列而非复用 show_category_name——三块素材的更换节奏彼此独立。
	ShowFeaturedName bool `gorm:"column:show_featured_name;default:false" json:"showFeaturedName"`
	ShowCategoryName bool `gorm:"column:show_category_name;default:false" json:"showCategoryName"`
	ShowServiceName  bool `gorm:"column:show_service_name;default:false" json:"showServiceName"`
	// ProjectTimeMode / ServiceTimeMode 项目案例与业务服务详情页的「更新于」档位。
	// 刻意分成两列：案例带「交付年份」的语义、服务更像常青内容，两者该不该显示
	// 时间往往不是一个答案，共用一个开关会逼客户二选一。
	ProjectTimeMode string `gorm:"column:project_time_mode;size:16;default:date" json:"projectTimeMode"`
	ServiceTimeMode string `gorm:"column:service_time_mode;size:16;default:date" json:"serviceTimeMode"`
	// StyleID 整体风格（布局族）：default/ink/warm/teal，缺省 default
	// （0042 迁移 MySQL 端 DEFAULT 'default'；SQLite 走 GORM AutoMigrate 同一默认值）。
	// 两轴模型第一轴，决定小程序各模块布局语言；与 BrandColorID 共同构成唯一存储真值，
	// 0043 已删除 0041 的 template_id 兼容派生列，不再有单列近似。
	StyleID string `gorm:"column:style_id;size:32;default:default" json:"styleId"`
	// BrandColorID 品牌色系（颜色层），叠加在所选风格之上；nil = 用该风格默认色。
	// 两轴模型第二轴；P5 起全叉乘，全部品牌色系可叠加在任意风格上。
	BrandColorID *string `gorm:"column:brand_color_id;size:32" json:"brandColorId"`
	// LayoutVariants 模块变体组合 JSON（风格系统 v2 第 1 期，0084）。
	// 空串 = 没有覆盖，端上沿用 style_id 的兼容版式，视觉零突变；非空时是
	// {module: variant} 的 map。用 string 而非 map：脏值原样留在库里，由
	// stylepreset.ParseVariantMap 在读取侧兜底，不让一条脏 JSON 打不开名片页。
	//
	// 列类型必须是 text，不是 json：本列缺省写空串，而 PG 的 json 列只接受合法
	// JSON / NULL，空串会报 22P02（AutoMigrate 建表时 type:json 会真建成 json）。
	// MySQL 侧迁移本就是 TEXT，SQLite 不区分；项目里 IndustryPackSnapshot /
	// Backgrounds / Layout 等「string 存 JSON 文本」的列也一律 type:text。
	// 对比 Order / Album 用 type:json 是因为它们始终写合法 JSON 数组，从不写空串。
	LayoutVariants string `gorm:"column:layout_variants;type:text" json:"layoutVariants"`
	// ConfigVersion 小程序展示配置版本号（0067）。每次成功保存展示配置都 +1。
	//
	// 为什么单独一列：公开 /api/home-layout 在显式开启缓存后带 HTTP 缓存（默认关闭、TTL 后台可调），
	// 版本号若塞在那个响应体里也会被缓存，端上永远晚一拍。端上改用独立 no-store 探针
	// /api/home-layout/version 读这个号，发现变化就重新拉一次配置。
	// 缺省 1：存量行升级即为 1，端上首次记录后不会因升级本身误触发刷新。
	ConfigVersion int64 `gorm:"column:config_version;default:1" json:"configVersion"`
	// LogoSize / LogoAlign 名片卡右上角企业 LOGO 的显示档位（见 LogoSize* / LogoAlign*）。
	// 为什么不跟 company_infos.logo 放一起：那一列答的是「用哪张图」（公司信息），
	// 这两列答的是「这张图怎么摆」（页面样式），与其它展示偏好同属本表，改版式时一处配齐。
	// 历史行空串由 Normalize 归一成 medium / center，升级前后观感一致。
	LogoSize  string `gorm:"column:logo_size;size:16;default:medium" json:"logoSize"`
	LogoAlign string `gorm:"column:logo_align;size:16;default:center" json:"logoAlign"`
	// ShowLeadEntry 名片页是否展示访客留资入口（0072）。
	//
	// 缺省 true：这是既有的商机入口，加开关只为给「不想在名片上收线索」的企业
	// 一个选择，不能因为多了一个开关就默认关掉所有企业的获客入口。
	ShowLeadEntry bool `gorm:"column:show_lead_entry;default:true" json:"showLeadEntry"`
	// LeadPromiseDays 留资成功页的对外联系承诺天数（0072），0 = 不承诺、只说「尽快」。
	//
	// 与 sys_setting 的 lead_sla_days 刻意分开：那一个是「几天没联系要提醒管理员」，
	// 这一个是「对访客承诺几天内联系」。合成一处，改内部提醒阈值就会悄悄改掉对外话术。
	// 缺省 0：不替企业许下它没答应的时限。
	LeadPromiseDays int `gorm:"column:lead_promise_days;default:0" json:"leadPromiseDays"`
	// CoverNameAlign / CoverNameFont / CoverNameWeight / CoverNameStyle 封面图名称的
	// 对齐、字体、粗细、倾斜（0073），对「封面图名称」模块下三个名称开关同时生效。
	// 缺省 default = 跟随风格 / 系统字体 / 原字重，零视觉突变。
	CoverNameAlign  string `gorm:"column:cover_name_align;size:16;default:default" json:"coverNameAlign"`
	CoverNameFont   string `gorm:"column:cover_name_font;size:16;default:default" json:"coverNameFont"`
	CoverNameWeight string `gorm:"column:cover_name_weight;size:16;default:default" json:"coverNameWeight"`
	CoverNameStyle  string `gorm:"column:cover_name_style;size:16;default:default" json:"coverNameStyle"`
	CoverNameSize   string `gorm:"column:cover_name_size;size:16;default:medium" json:"coverNameSize"`
	// 精选案例分页指示条的形态 / 配色 / 尺寸 / 位置（0075）。缺省
	// bar/theme/medium/center 逐字等于加配置前写死的观感，存量零突变。
	FeatDotStyle string `gorm:"column:feat_dot_style;size:16;default:bar" json:"featDotStyle"`
	FeatDotColor string `gorm:"column:feat_dot_color;size:16;default:theme" json:"featDotColor"`
	FeatDotSize  string `gorm:"column:feat_dot_size;size:16;default:medium" json:"featDotSize"`
	FeatDotAlign string `gorm:"column:feat_dot_align;size:16;default:center" json:"featDotAlign"`
	// 三个模块标题的显示开关与自定义名称（0076）。
	//
	// Show*Title 缺省 true：这三个标题是加配置前端上就有的版式，加开关只为给
	// 「想极简、不要区块标题」的企业一个选择，不能因为多了开关就默认关掉所有企业。
	// *Title 名称缺省空串 = 端上回落写死的默认名（经典业绩 / 业务服务 / 公司简介），
	// 存量行空串升级前后逐字一致；企业改名后由公开接口下发新名，端上优先用它。
	// 名称与开关拆两列：只关显示不该丢掉已改的名字，再打开时还在。
	// 注意：这三个 bool 刻意不写 gorm default:true tag——GORM 对带 default 的 bool
	// 零值(false)会在 INSERT 时省略该列、被数据库 DEFAULT 1 覆盖，导致客户关掉的
	// 标题存不进去（GET1 就读出 true）。缺省 true 由迁移 DEFAULT 1 + 读取侧初始化
	// + 新行 created 显式赋值三处保证，写入侧则能如实存 false。
	ShowIntroTitle       bool   `gorm:"column:show_intro_title" json:"showIntroTitle"`
	ShowAchievementTitle bool   `gorm:"column:show_achievement_title" json:"showAchievementTitle"`
	ShowServiceTitle     bool   `gorm:"column:show_service_title" json:"showServiceTitle"`
	IntroTitle           string `gorm:"column:intro_title;size:32;default:''" json:"introTitle"`
	AchievementTitle     string `gorm:"column:achievement_title;size:32;default:''" json:"achievementTitle"`
	ServiceTitle         string `gorm:"column:service_title;size:32;default:''" json:"serviceTitle"`
	// 模块级开关、名片卡字段显隐、简介截断与留资入口标题（0079）。
	//
	// 这批列的缺省值一律等于**加配置前的实际行为**（显示 / 不截断 / 空标题），
	// 所以存量租户升级后逐像素不变，不会出现「升个版本首页自己少了一块」。
	//
	// 九个 bool 同样刻意不写 gorm default:true tag，理由与上面三个标题开关完全相同：
	// GORM 对带 default 的 bool 零值(false) 会在 INSERT 时省略该列、被数据库 DEFAULT 1
	// 覆盖，导致客户关掉的东西根本存不进去。缺省 true 由迁移 DEFAULT 1 + 读取侧
	// 初始化 + 新行 created 显式赋值三处保证，写入侧才能如实存 false。
	//
	// 副手机号没有独立开关：它是「手机」那一格的第二行，端上用空标签占位对齐，
	// 关掉手机却留着副号会渲染出一个没有标签的号码，故跟随 ShowContactPhone。
	ShowCompanyNameOnCard bool `gorm:"column:show_company_name_on_card" json:"showCompanyNameOnCard"`
	ShowCaseButton        bool `gorm:"column:show_case_button" json:"showCaseButton"`
	ShowProfileBlock      bool `gorm:"column:show_profile_block" json:"showProfileBlock"`
	ShowServiceBlock      bool `gorm:"column:show_service_block" json:"showServiceBlock"`
	ShowMoreCases         bool `gorm:"column:show_more_cases" json:"showMoreCases"`
	ShowContactPhone      bool `gorm:"column:show_contact_phone" json:"showContactPhone"`
	ShowContactLandline   bool `gorm:"column:show_contact_landline" json:"showContactLandline"`
	ShowContactEmail      bool `gorm:"column:show_contact_email" json:"showContactEmail"`
	ShowContactAddress    bool `gorm:"column:show_contact_address" json:"showContactAddress"`
	// ShowCardCodeEntry 名片首页是否允许点击「员工头像 / 企业 Logo（无 Logo 为企业简称）」弹出对应小程序码（0090）。
	// 缺省 true：加开关前头像与 Logo 是静态展示，开启后纯增量、零视觉突变；
	// 同样刻意不写 gorm default:true tag，理由与上面九个开关完全一致——
	// GORM 会省略带 default 的 bool 零值，导致客户关掉后存不进 false。
	ShowCardCodeEntry bool `gorm:"column:show_card_code_entry" json:"showCardCodeEntry"`
	// 0092：弹码开启时的入口标识样式与弹层背景，缺省 corner / classic = 0090 原观感。
	CardCodeBadgeStyle string `gorm:"column:card_code_badge_style;default:'corner'" json:"cardCodeBadgeStyle"`
	CodeModalStyle     string `gorm:"column:code_modal_style;default:'classic'" json:"codeModalStyle"`
	// IntroClamp 公司简介最多显示行数 0~8，0=不截断（缺省，等于加配置前的全文显示）。
	// 工程 / 咨询类简介常上千字，零售门店几十字，一个档位无法同时满足，故给行数上限。
	IntroClamp int `gorm:"column:intro_clamp;default:0" json:"introClamp"`
	// LeadEntryTitle 留资入口标题，空串=端上回落默认名「留下联系方式」。
	// 副标题不单独开列：它由 lead_promise_days 拼出「我会在 N 天内联系您」，
	// 再给一个自由文本框会和承诺天数打架（客户写「尽快」而天数填 7 时以谁为准）。
	LeadEntryTitle string `gorm:"column:lead_entry_title;size:32;default:''" json:"leadEntryTitle"`
	// 0124：企业门户页访客留资的承接方。
	//   - PortalLeadTargetAdmin：线索只进管理员待办与后台「访客线索」，不派给任何员工；
	//   - PortalLeadTargetStaff：线索派给 PortalLeadStaffID 指定的在职员工。
	// 存量企业默认 admin，管理员显式选择员工后才把线索派下去。
	PortalLeadTarget  string `gorm:"column:portal_lead_target;size:16;default:'admin'" json:"portalLeadTarget"`
	PortalLeadStaffID int64  `gorm:"column:portal_lead_staff_id;default:0" json:"portalLeadStaffId"`
	// 0125：企业门户页专属门面配置，只作用于企业门户页（pages/company-card）。
	// 缺省与加配置前逐字一致：头图空 / 遮罩 40 / 标语空 / 四项展示全开。
	// 刻意不写 gorm default:true tag，原因同 ShowTeamWall：GORM 会省略带 default 的
	// bool 零值(false)，导致客户关掉的开关存不进 false。
	PortalHero         string `gorm:"column:portal_hero;size:500;default:''" json:"portalHero"`
	PortalHeroMask     int    `gorm:"column:portal_hero_mask;default:40" json:"portalHeroMask"`
	PortalHeadline     string `gorm:"column:portal_headline;size:40;default:''" json:"portalHeadline"`
	PortalShowContact  bool   `gorm:"column:portal_show_contact" json:"portalShowContact"`
	PortalShowIntro    bool   `gorm:"column:portal_show_intro" json:"portalShowIntro"`
	PortalShowHonors   bool   `gorm:"column:portal_show_honors" json:"portalShowHonors"`
	PortalShowShowcase bool   `gorm:"column:portal_show_showcase" json:"portalShowShowcase"`
	// 0127：把「精选案例与服务」拆成两个独立显隐开关；列保留兼容旧版小程序。
	PortalShowProjects bool `gorm:"column:portal_show_projects" json:"portalShowProjects"`
	PortalShowServices bool `gorm:"column:portal_show_services" json:"portalShowServices"`
	// 0128：联系电话 / 企业地址各自独立显隐；portal_show_contact 保留兼容列（两者相与）。
	PortalShowTel     bool `gorm:"column:portal_show_tel" json:"portalShowTel"`
	PortalShowAddress bool `gorm:"column:portal_show_address" json:"portalShowAddress"`
	// 0128：四块中间板块标题的显示开关与自定义名称（与员工名片页「板块标题」同口径）。
	// show*=false 只收标题、内容照常显示；title 空串 = 用默认名。
	PortalShowHonorsTitle   bool   `gorm:"column:portal_show_honors_title" json:"portalShowHonorsTitle"`
	PortalHonorsTitle       string `gorm:"column:portal_honors_title;size:32;default:''" json:"portalHonorsTitle"`
	PortalShowProjectsTitle bool   `gorm:"column:portal_show_projects_title" json:"portalShowProjectsTitle"`
	PortalProjectsTitle     string `gorm:"column:portal_projects_title;size:32;default:''" json:"portalProjectsTitle"`
	PortalShowServicesTitle bool   `gorm:"column:portal_show_services_title" json:"portalShowServicesTitle"`
	PortalServicesTitle     string `gorm:"column:portal_services_title;size:32;default:''" json:"portalServicesTitle"`
	PortalShowStaffTitle    bool   `gorm:"column:portal_show_staff_title" json:"portalShowStaffTitle"`
	PortalStaffTitle        string `gorm:"column:portal_staff_title;size:32;default:''" json:"portalStaffTitle"`
	// 0130：方案 1 精选案例白卡内分类胶囊；方案 2 独立业绩分类导航单元及标题。
	// 两项均默认关闭，存量企业零突变。
	PortalShowProjectCategories bool   `gorm:"column:portal_show_project_categories" json:"portalShowProjectCategories"`
	PortalShowCategories        bool   `gorm:"column:portal_show_categories" json:"portalShowCategories"`
	PortalShowCategoriesTitle   bool   `gorm:"column:portal_show_categories_title" json:"portalShowCategoriesTitle"`
	PortalCategoriesTitle       string `gorm:"column:portal_categories_title;size:32;default:''" json:"portalCategoriesTitle"`
	// 0126 / 0127 / 0130：门户页中间六块顺序（JSON 数组）；空串 = 默认
	// intro→honors→projects→services→staff→categories（categories 默认关闭）。
	PortalOrder string `gorm:"column:portal_order;size:128;default:''" json:"portalOrder"`
	// FeaturedSwipeEnabled 精选案例多页轮播时是否允许访客左右手势滑动翻页（0093）。
	// 缺省 true：纯增量交互，只在 cycleOn（多页且非 static）时生效，不改版式与
	// 自动轮播节奏；关闭后退回自动轮播 + 分页指示条翻页。
	// 刻意不写 gorm default:true tag，理由与 ShowIntroTitle 等缺省 true 的开关相同：
	// GORM 会省略带 default 的 bool 零值(false)，导致客户关掉的开关存不进 false。
	// 缺省 true 由迁移 DEFAULT 1 + 读取侧初始化 + 新行 created 显式赋值三处保证。
	FeaturedSwipeEnabled bool `gorm:"column:featured_swipe_enabled" json:"featuredSwipeEnabled"`
	// ShowTeamWall 门户员工名片墙开关（0094，0114 语义收口，0115 起新企业默认关闭）：
	// 只控制「企业门户页（pages/company-card）是否展示员工名片宫格」与随之而来的
	// 「匿名访客能不能拿到全员名单」——关着时 /api/team 对匿名访客也不吐名单
	// （只回门面字段），否则绕过页面直接调接口照样能拿到全员名录。
	// 新企业由 defaultHomeLayout 建行时显式写 false（不公开全员名单是隐私默认），
	// 管理员在后台开启后才露出；0094 之前没有布局行的历史企业读侧仍按 true 回落。
	//
	// 与 Employee.ShowTeamEntry（员工「我的」页「团队成员」菜单授权）是两个概念：
	// 那个管员工端菜单：有菜单就能看到全员（/api/team 对员工令牌始终放行），
	// 跟门户宫格开关无关。员工从「我的 → 团队成员」进的是员工内部页，
	// 不受本开关影响；门户宫格关闭时，已授权员工的入口与名单都不受影响。
	// 刻意不写 gorm default:true tag，理由同 FeaturedSwipeEnabled。
	ShowTeamWall bool `gorm:"column:show_team_wall" json:"showTeamWall"`
	// CardBgImage 名片卡背景图（0095）：空串 = 无背景（白底卡片，存量默认）。
	// 取值两种：内置素材 /api/assets/file/cardbgs/xxx.jpg（随二进制内嵌，只读，
	// 写入侧不做资源归一）；或运营自行上传后的资源引用（写入侧归一成库内裸键）。
	// 出参侧统一过 ResolveResourceRef：内置相对路径原样返回，裸键补回 /uploads/。
	CardBgImage string `gorm:"column:card_bg_image;size:512;default:''" json:"cardBgImage"`
	// CardBgMask 名片卡背景遮罩浓度 0~100：背景图上叠的黑色蒙层，保证卡上白字可读。
	// 缺省 40；无背景图时该值不生效。
	CardBgMask int `gorm:"column:card_bg_mask;default:40" json:"cardBgMask"`
	// ShareCover 分享封面（0096）：转发名片给微信好友时的封面图（微信按 5:4 居中裁切）。
	// 空串 = 沿用微信默认（截取当前页面）；支持内置素材与运营上传后的资源引用。
	ShareCover string `gorm:"column:share_cover;size:512;default:''" json:"shareCover"`
	// ShareTitleTemplate 转发标题模板（0116）：员工名片首页 / 海报页 / 企业门户页 /
	// 团队成员页转发给微信好友时的标题模板，支持占位符 {{name}} 姓名、{{title}} 职位、
	// {{company}} 企业简称（无简称回落全称）。空串 = 端上使用内置默认模板
	// 「{{name}} · {{title}} | {{company}}」，缺字段自动收敛多余分隔符。
	// 写入侧走 model.NormalizeShareTitleTemplate（去首尾空白、折叠空白、按 rune 截 60 字），
	// 读侧同样归一一次，挡住绕过后台直接写库的脏值把标题撑爆。
	ShareTitleTemplate string `gorm:"column:share_title_template;size:60;default:''" json:"shareTitleTemplate"`
	// StaffStyleEnabled 是否允许员工在员工端自选「整体风格」（0096），缺省 false。
	// 品牌配色不在员工可改范围：VI 主色由企业统一控制，员工只能换版式族。
	// 刻意不写 gorm default:true tag（缺省 false 与零值一致，无历史包袱）。
	StaffStyleEnabled bool `gorm:"column:staff_style_enabled" json:"staffStyleEnabled"`
	// StaffCardBgEnabled 是否允许员工在员工端自选「名片卡背景与遮罩」（0096），缺省 false。
	StaffCardBgEnabled bool `gorm:"column:staff_card_bg_enabled" json:"staffCardBgEnabled"`
	// ShowPosterCard 名片首页「生成名片海报」卡片是否显示（0108），缺省 true。
	// 与 Employee.ShowPosterEntry（员工「我的」页入口权限）刻意分开：那个是员工级授权，
	// 这个是访客在名片首页能否看到海报卡片，企业按需整块收起。
	// 刻意不写 gorm default:true tag，理由同 FeaturedSwipeEnabled——否则 GORM 会
	// 省略 false 零值，客户关掉的开关存不进库。
	ShowPosterCard bool `gorm:"column:show_poster_card" json:"showPosterCard"`
}

// StaffStyleOverride 员工对名片样式的有限自助覆盖（0096）。
//
// 生效前提：企业级白名单开关打开（home_layouts.staff_style_enabled /
// staff_card_bg_enabled）。企业关掉开关后本行保留但不再生效——企业锁定优先，
// 重新打开时员工之前的选择还在。品牌配色不在可改范围（VI 由企业统一控制）。
// 公开名片接口（/api/card）按此表把覆盖合并成 cardStyle 下发，端上直接采用。
type StaffStyleOverride struct {
	ID        int64 `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID int64 `gorm:"column:company_id;index" json:"companyId"`
	StaffID   int64 `gorm:"column:staff_id;uniqueIndex" json:"staffId"`
	// StyleID 员工自选整体风格：'' = 跟随企业；否则为内置风格 id（4 套之一）。
	StyleID string `gorm:"column:style_id;size:32;default:''" json:"styleId"`
	// CardBgMode 名片卡背景覆盖模式：'' = 跟随企业；none = 明确不要背景；image = 用下面的内置素材。
	// 用显式模式而不是拿空串表示「不要背景」：空串同时是「没选过 / 跟随企业」的缺省值，
	// 员工在企业有背景时主动选「无背景」必须能和「没改过」区分开。
	CardBgMode string `gorm:"column:card_bg_mode;size:16;default:''" json:"cardBgMode"`
	// CardBgImage 员工选的内置名片卡背景（/api/assets/file/cardbgs/xxx.jpg），仅 mode=image 生效。
	CardBgImage string `gorm:"column:card_bg_image;size:512;default:''" json:"cardBgImage"`
	// CardBgMask 员工选的背景遮罩浓度 0~100，仅 mode=image 生效。
	CardBgMask int       `gorm:"column:card_bg_mask;default:40" json:"cardBgMask"`
	UpdatedAt  time.Time `gorm:"column:updated_at" json:"updatedAt"`
}

// StatEvent 埋点原始事件
type StatEvent struct {
	ID      int64 `gorm:"primaryKey;column:id;autoIncrement" json:"id"`
	StaffID int64 `gorm:"column:staff_id;index" json:"staffId"`
	// CompanyID 事件归属企业（迁移 0091）：员工事件=员工所属企业；企业名片页
	// 视频播放（staff_id=0、event_type=video_play）=企业码对应企业。两类行互斥，
	// 统计侧据此按企业统一圈租户，不必把企业视频挂到某位员工名下污染个人统计。
	CompanyID int64  `gorm:"column:company_id;default:0;index:idx_stat_events_company_date,priority:1" json:"companyId"`
	EventType string `gorm:"column:event_type;index;index:idx_stat_session,priority:2" json:"eventType"`
	// TargetID 关联业务对象的 id（案例 / 服务），无关联对象的事件记 0。
	// 事件类型清单与各类型的 target 约定见 stat.go 的 statEventTypes 注释；
	// 列由 migrations/0021 增加（MySQL），SQLite 走 AutoMigrate。
	TargetID int64 `gorm:"column:target_id;default:0" json:"targetId"`
	// Source 流量来源（扫码 / 转发 / 搜索 / 海报 / 兜底）。仅作统计维度，
	// 永不参与权限 / 租户 / 计费判断。取值由后端 normalizeSource 白名单归一，
	// 列由 migrations/0022 增加（MySQL），SQLite 走 AutoMigrate。
	Source string `gorm:"column:source;default:''" json:"source"`
	// VisitorBid 匿名访客盲索引：端上生成本地匿名 UUID，服务端用 pii.BlindIndex
	// 计算 HMAC-SHA256 后落库（64 位小写十六进制），原文不入库、也不出接口。
	// 不取 openid / 手机号，不需要授权；只用于「独立访客 / 回访」计数，
	// 永不参与权限、租户、计费判断（与 Source 同口径）。每条埋点必填，
	// 进水口校验 UUID 形状后直接落库，口径见 handler/stat.go。
	VisitorBid string `gorm:"column:visitor_bid;type:varchar(64);not null;index:idx_stat_visitor,priority:1" json:"-"`
	// SessionID 一次小程序冷启动到退出的会话标识（端上生成、无登录态）。
	// visit 的页面实例去重回答「来了几次」，session 用来串起
	// 「访问 → 内容浏览 → 联系/保存」的路径，回答「来了之后做了什么」。
	// 与 VisitorBid 同为必填维度，每条埋点都参与会话漏斗。
	SessionID string    `gorm:"column:session_id;type:varchar(64);not null;index:idx_stat_session,priority:1" json:"-"`
	StatDate  string    `gorm:"column:stat_date;index;index:idx_stat_visitor,priority:2" json:"statDate"` // YYYY-MM-DD
	CreatedAt time.Time `gorm:"column:created_at" json:"createdAt"`
}

// Admin 后台管理员（账号 + 密码登录，非微信 openid）。
// 两级角色（多租户第一期）：
//   - company_id = 0：平台超级管理员，可见/管理全部租户（企业管理入口仅对其开放）；
//   - company_id > 0：企业管理员，仅可见/管理本企业的数据（登录时校验企业未停用）。
type Admin struct {
	ID           int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID    int64  `gorm:"column:company_id;index" json:"companyId"` // 0=平台超管
	Username     string `gorm:"column:username" json:"username"`
	PasswordHash string `gorm:"column:password_hash" json:"-"`
	TokenVersion int    `gorm:"column:token_version;default:0" json:"-"` // 安全戳：改密自增，令旧令牌失效
	// WXOpenID：小程序端管理员免密登录用的微信 openid。
	// 与 Employee.OpenID 同构（明文列、覆盖写），但绝不出现在任何响应体里——
	// 它是「持有这个微信号即可签发管理员令牌」的凭据，泄露等于口令泄露。
	WXOpenID string `gorm:"column:wx_openid;index" json:"-"`
	// WXAppID：wx_openid 所属小程序的 AppID（两套凭据自动匹配时记录命中哪套）。
	// 下发订阅消息时必须用同一个 AppID 的凭据与模板，否则 openid 跨小程序对不上。
	WXAppID string `gorm:"column:wx_app_id;index" json:"-"`
	// WecomUserid 企业微信自建应用通讯录里的成员 userid（0103），与 Employee.WecomUserid 同口径。
	// 供管理员待办定向触达；json:"-" 不进任何对外契约。
	WecomUserid string `gorm:"column:wecom_userid;size:64;not null;default:''" json:"-"`
	// DingtalkUserid 钉钉通讯录成员 userid（0104），与 WecomUserid 独立。
	DingtalkUserid string `gorm:"column:dingtalk_userid;size:64;not null;default:''" json:"-"`
	// FeishuUserid 飞书通讯录成员 user_id（0107），与另两家独立。
	FeishuUserid string `gorm:"column:feishu_userid;size:64;not null;default:''" json:"-"`
	// DirectedNotify 本人是否接收企微 / 钉钉 / 飞书定向提醒（0106），缺省 true 兼容存量。
	DirectedNotify bool `gorm:"column:directed_notify;not null;default:true" json:"-"`
	// TodoSubscribe 是否在小程序里同意过「管理员待办提醒」。
	//
	// 为什么不能只看 WXOpenID：绑定微信是为了免密登录，那是被动能力；
	// 订阅消息是主动推送，必须用户明确同意，否则会给所有绑过微信的管理员
	// 盲发通知——他们只想要免密登录，却天天收到待办卡片，只会把小程序关掉。
	// 一次性订阅的配额微信不提供查询接口，这里记的是「用户开过提醒」这个
	// 产品意愿，不是「还剩几条配额」；发不出去由微信 43101 兜底，不阻断业务。
	TodoSubscribe bool `gorm:"column:todo_subscribe;default:false" json:"-"`
	// LeadSeenAt 该管理员上次「看过访客线索」的时间水位（0098）。
	//
	// 未读 = 本企业（或平台超管所选企业）内 status=new 且 created_at 晚于这个时间
	// 的线索数。按管理员各记各的：两位管理员谁先打开线索页，只清自己的红点。
	// NULL = 从没看过，所有待联系线索都算未读。只是个人阅读状态，不记审计。
	LeadSeenAt *time.Time `gorm:"column:lead_seen_at" json:"-"`
	// TodoNotifyFailedAt 待办提醒最近一次未送达（微信 43101：未授权或一次性订阅
	// 额度用尽）的时间（0099）。
	//
	// 只记「补充授权能解决」的失败：发送成功或管理员重新授权后清回 NULL。
	// 端上据此在工作台提示「上次未送达 · 补充授权」，不让配额静默耗尽。
	TodoNotifyFailedAt *time.Time `gorm:"column:todo_notify_failed_at" json:"-"`
	CreatedAt          time.Time  `gorm:"column:created_at" json:"createdAt"`
}

// RevokedSession 已吊销会话黑名单（单设备精确吊销）。
// 一次登录对应一个 sid（见 auth.Claims.SID，access/refresh 共享）；登出时把 sid 写入本表，
// 之后该会话签发的所有令牌立即失效。与 token_version 互补：
//   - token_version：账号级，改密/禁用后该用户所有设备全部失效；
//   - 本表：会话级，只失效指定设备，同一账号的其他登录不受影响。
//
// expires_at 仅用于后台按时间清理过期记录，不参与吊销判定（判定只看 sid 是否存在）。
type RevokedSession struct {
	SID       string    `gorm:"primaryKey;column:sid" json:"sid"`
	UserType  string    `gorm:"column:user_type" json:"userType"` // admin / employee
	UserID    int64     `gorm:"column:user_id" json:"userId"`     // admin.id 或 employee.staff_id
	ExpiresAt time.Time `gorm:"column:expires_at;index" json:"expiresAt"`
	CreatedAt time.Time `gorm:"column:created_at" json:"createdAt"`
}

// OpenApply 员工自助开通申请（审核流，按租户隔离：申请归属企业，审核后员工落到同企业）
type OpenApply struct {
	ID           int64     `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID    int64     `gorm:"column:company_id;index" json:"companyId"`
	Title        string    `gorm:"column:title" json:"title"`
	Landline     string    `gorm:"column:landline" json:"landline"` // 座机（选填）
	Avatar       string    `gorm:"column:avatar" json:"avatar"`
	OpenID       string    `gorm:"column:openid" json:"openid"`                 // 提交申请时的微信 openid
	Status       string    `gorm:"column:status;default:pending" json:"status"` // pending/approved/rejected
	RejectReason string    `gorm:"column:reject_reason" json:"rejectReason"`
	CreatedAt    time.Time `gorm:"column:created_at" json:"createdAt"`

	// ---- PII 明文（gorm:"-" 不落库）+ 密文（原列名）+ 盲索引：与 Employee 同一套方案 ----
	Name     string `gorm:"-" json:"name"`
	Phone    string `gorm:"-" json:"phone"`
	Phone2   string `gorm:"-" json:"phone2"` // 手机 2（选填），审核通过后一并写入员工资料
	Email    string `gorm:"-" json:"email"`
	Nickname string `gorm:"-" json:"nickname"` // 提交申请时的微信昵称

	NameEnc      string `gorm:"column:name" json:"-"`
	PhoneEnc     string `gorm:"column:phone" json:"-"`
	Phone2Enc    string `gorm:"column:phone2" json:"-"`
	EmailEnc     string `gorm:"column:email" json:"-"`
	NicknameEnc  string `gorm:"column:nickname" json:"-"`
	NameBidx     string `gorm:"column:name_bidx" json:"-"`
	PhoneBidx    string `gorm:"column:phone_bidx" json:"-"`
	Phone2Bidx   string `gorm:"column:phone2_bidx" json:"-"`
	EmailBidx    string `gorm:"column:email_bidx" json:"-"`
	NicknameBidx string `gorm:"column:nickname_bidx" json:"-"`
}

// CompanyRegisterApply 访客自助注册企业申请（仅平台级小程序）。
//
// 与 OpenApply 的区别（别混）：OpenApply 是「员工申请加入已有企业」，通过后建员工；
// 本模型是「访客申请创建一家全新企业」，通过后建 company + 管理员账号 + 试用授权。
// 提交时用户自设管理员账号与密码，密码当场 hash 落库、审核/自动开通时直接用该 hash
// 建管理员——明文密码不落申请单，也不出现在任何出参里。
//
// PII：联系人姓名 / 手机号按 Employee 同一套加密 + 盲索引（手机用于查重）。
// 企业名称 / 简称 / 管理员账号不是个人信息，明文存。
type CompanyRegisterApply struct {
	ID            int64     `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyName   string    `gorm:"column:company_name" json:"companyName"`
	ShortName     string    `gorm:"column:short_name" json:"shortName"`
	AdminUsername string    `gorm:"column:admin_username" json:"adminUsername"`
	PasswordHash  string    `gorm:"column:password_hash" json:"-"`
	OpenID        string    `gorm:"column:openid" json:"openid"`                 // 提交者微信，用于回发审核结果通知
	Status        string    `gorm:"column:status;default:pending" json:"status"` // pending/approved/rejected
	RejectReason  string    `gorm:"column:reject_reason" json:"rejectReason"`
	CompanyID     int64     `gorm:"column:company_id" json:"companyId"` // 开通后落成的企业 id，0=未开通
	CreatedAt     time.Time `gorm:"column:created_at" json:"createdAt"`

	// PII 明文（gorm:"-" 不落库）+ 密文（原列名）+ 盲索引
	ContactName string `gorm:"-" json:"contactName"`
	Phone       string `gorm:"-" json:"phone"`

	ContactNameEnc  string `gorm:"column:contact_name" json:"-"`
	PhoneEnc        string `gorm:"column:phone" json:"-"`
	ContactNameBidx string `gorm:"column:contact_name_bidx" json:"-"`
	PhoneBidx       string `gorm:"column:phone_bidx" json:"-"`
}

// CardModifyApply 员工名片信息修改申请（审核流，对外仍显示旧信息直到通过）。
// company_id 冗余自员工归属租户：后台按企业隔离列表时免 join。
type CardModifyApply struct {
	ID           int64     `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID    int64     `gorm:"column:company_id;index" json:"companyId"`
	StaffID      int64     `gorm:"column:staff_id;index" json:"staffId"`
	Status       string    `gorm:"column:status;default:pending" json:"status"`
	RejectReason string    `gorm:"column:reject_reason" json:"rejectReason"`
	CreatedAt    time.Time `gorm:"column:created_at" json:"createdAt"`

	// Snapshot 明文（gorm:"-"）：变更字段 JSON {avatar,name,title,phone,landline,email}。
	// 整段作为单个 PII 密文落库（列改 LONGTEXT：密文不是合法 JSON，不能存 JSON 列）。
	Snapshot    string `gorm:"-" json:"snapshot"`
	SnapshotEnc string `gorm:"column:snapshot;type:text" json:"-"`
}

// AuditLog 管理操作审计日志。
//
// 定位：回答「谁在什么时候、对什么对象、做了什么、成功没有」。
// 覆盖后台的**写操作**（含失败/被拒的尝试）与登录失败——只读查询不记，否则日志量会淹没有用信息。
//
// 设计取舍：
//   - actor_name 冗余存一份用户名：账号被删除后仍能追溯是谁干的（只存 id 就成了悬空引用）。
//   - detail 只记**变更摘要**，且敏感值（密钥 / 密码 / 连接串）一律不落库，只记「已修改」。
//     否则审计表本身会变成新的泄密面——这与其存在的初衷相悖。
//   - 本表只追加不修改：审计记录被篡改就等于没有审计。
type AuditLog struct {
	ID         int64     `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	ActorType  string    `gorm:"column:actor_type;size:16;index" json:"actorType"` // admin / employee / anonymous / system
	ActorID    int64     `gorm:"column:actor_id;index" json:"actorId"`             // admin.id 或 employee.staff_id
	ActorName  string    `gorm:"column:actor_name;size:64" json:"actorName"`       // 冗余用户名（账号删除后仍可追溯）
	CompanyID  int64     `gorm:"column:company_id;index" json:"companyId"`         // 操作者所属租户（0=平台）
	Action     string    `gorm:"column:action;size:32;index" json:"action"`        // 见 internal/audit 的动作常量
	TargetType string    `gorm:"column:target_type;size:32" json:"targetType"`     // setting / admin / company / employee ...
	TargetID   string    `gorm:"column:target_id;size:64" json:"targetId"`         // 目标标识（字符串以便覆盖非数字主键）
	Detail     string    `gorm:"column:detail;type:text" json:"detail"`            // JSON 变更摘要（敏感值只记「已修改」）
	IP         string    `gorm:"column:ip;size:64" json:"ip"`
	Result     string    `gorm:"column:result;size:16" json:"result"` // success / fail
	CreatedAt  time.Time `gorm:"column:created_at;index" json:"createdAt"`
}

// TableName 显式指定表名（避免 GORM 复数化）。
func (AuditLog) TableName() string { return "audit_log" }

// RateLimitHit 限流计数（多副本共享用）。一行 = 一个分桶键在一个时间窗口内的累计次数。
//
// 为什么需要它：进程内限流器在多副本下每个副本各有一份桶，实际阈值会变成
// 「单副本阈值 × 副本数」——防爆破从 10 次/分悄悄变成 30 次/分，而且不报错。
// 把计数落到同一张表后，同一窗口内所有副本打的是同一行，阈值才与副本数无关。
//
// 设计取舍：
//   - window_start 用 Unix 秒（对齐到窗口边界）而不是时间戳字符串：同一窗口内
//     必然是同一个整数，天然成为主键的一部分，也不需要额外计算「窗口是否变化」。
//   - 列名用 bucket_key 而不是 key：KEY 在 MySQL 属关键字，裸用要靠反引号兜底。
//   - 只增不修：计数靠 UPSERT 自增，没有任何 UPDATE 业务字段的路径。
//   - 单机（SQLite）形态也用这张表：行为一致，免得出现「MySQL 限流准、SQLite 不准」
//     这种难以解释的差异；代价是每次登录多两次 IO，对登录接口无感。
type RateLimitHit struct {
	BucketKey   string `gorm:"primaryKey;column:bucket_key;size:191" json:"-"`
	WindowStart int64  `gorm:"primaryKey;column:window_start" json:"-"`
	Hits        int    `gorm:"column:hits" json:"-"`
}

// PosterPref 员工的海报个性化设置（每员工一行）。
//
// 为什么单独一张表、而不是塞进 employee：
//   - employee 的写入走「提交 → 待审 → 通过才生效」的审核流（见 CardModifyApply），
//     而海报版式是纯个人偏好，让员工调个字号还要等管理员审批很荒谬；
//   - 海报设置是高频小写入（每次改版式都存一次），不该把审核链路的行锁带上。
//
// 字段存 JSON 文本而非拆列：版式可选项会随需求增删（模板/开关/配色/位移），
// 拆成列每加一项都要写迁移；JSON 只在 handler 层用白名单校验归一，
// 脏数据进不来（校验见 handler/poster.go normalizePosterLayout）。
//
// backgrounds 与 bgId 分开存：前者是「我的素材库」（可增删），
// 后者是「当前选中的是哪张」（可以是内置素材 id，也可以是自定义背景 id）。
type PosterPref struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	StaffID   int64  `gorm:"column:staff_id;uniqueIndex" json:"-"`
	CompanyID int64  `gorm:"column:company_id;index" json:"-"` // 租户冗余：后台按企业清理/统计时不必回表 employee
	BgID      string `gorm:"column:bg_id;size:64" json:"bgId"` // 当前背景："" = 白底 / poster-* = 内置 / c-* = 自定义
	// Backgrounds 自定义背景图 JSON 数组：[{"id":"c-1a2b3c4d","name":"我的照片","file":"/uploads/..."}]
	Backgrounds string `gorm:"column:backgrounds;type:text" json:"-"`
	Layout      string `gorm:"column:layout;type:text" json:"-"` // 版式 JSON（见 handler/poster.go）
	// FollowDaily 是否跟随「当日海报」：每天自动换成本日风格（节日/节气优先）。
	// 列 NOT NULL DEFAULT 1——老员工升级后默认开启，无需迁移脚本回填。
	// 员工手选背景时由客户端显式写 false 关掉；重新开启走设置项。
	FollowDaily bool `gorm:"column:follow_daily;default:1" json:"-"`
	// FollowCompany 是否跟随企业海报模板（0097）：
	//   true  = 版式 / 配色 / 元素显隐 / 头像与二维码尺寸用企业模板，
	//           个人只保留 customText、位移与当日日期样式；
	//   false = 员工自定义，整份 Layout 生效。
	// 列 NOT NULL DEFAULT 0：存量行都是「员工自己调过的」，升级后行为不变；
	// 新员工（没有本行）在读取侧按跟随企业处理。
	FollowCompany bool      `gorm:"column:follow_company" json:"-"`
	CreatedAt     time.Time `gorm:"column:created_at" json:"-"`
	UpdatedAt     time.Time `gorm:"column:updated_at" json:"-"`
}

// PosterTemplate 企业级海报模板（0097）：企业管理员统一配置的员工默认海报版式。
//
// 一家企业最多一行（company_id 唯一）；没有行 = 未配置，员工端回落内置默认版式。
// 只管「版式 / 文字配色 / 元素显隐 / 头像与二维码尺寸」这类品牌级维度；
// 个人标语（customText）、位移与当日日期样式始终归员工自己（见 handler/poster.go
// 的 mergePosterLayout），所以本表里的 Layout 存的是完整合法版式但个人项恒为默认值。
type PosterTemplate struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	CompanyID int64  `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	Layout    string `gorm:"column:layout;type:text" json:"-"` // 版式 JSON（见 handler/poster.go）
	// Copywriting 朋友圈文案模板 JSON 数组（0109）。企业级物料：员工端海报页
	// 「朋友圈文案」一键复制时逐条替换占位符。空串 = 未配置，员工端回落到
	// 系统通用模板（见 handler/poster_copywriting.go），不会出现「有的企业没有入口」。
	Copywriting string    `gorm:"column:copywriting;type:text" json:"-"`
	UpdatedAt   time.Time `gorm:"column:updated_at" json:"updatedAt"`
}

// CompanyWecomBot 企业微信「群机器人」通知配置（0100；按企业唯一一行）。
//
// 为什么单独一张表而不是塞 sys_setting：webhook 按企业各配各的（一家企业一个
// 销售群），sys_setting 没有租户维度；也不放 company_wx——那是小程序凭据，
// 权限与变更频率都不同。
//
// 安全边界：webhook 地址里的 key 等于「往这个群发消息」的凭据，落库前用
// pii.Encrypt 加密，接口只回掩码；发送只允许发往 qyapi.weixin.qq.com 的
// webhook/send（handler/wecom.go 严格校验，防 SSRF）。
// LastError / LastOKAt 只记最近一次发送结果，供后台页提示「上次发送失败」，
// 不参与任何对外 DTO 之外的通知决策。
type CompanyWecomBot struct {
	ID          int64      `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	CompanyID   int64      `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	WebhookEnc  string     `gorm:"column:webhook_enc;type:text;not null" json:"-"`
	Enabled     bool       `gorm:"column:enabled;not null;default:true" json:"enabled"`
	LastOKAt    *time.Time `gorm:"column:last_ok_at" json:"lastOkAt"`
	LastError   string     `gorm:"column:last_error;type:varchar(255);not null;default:''" json:"lastError"`
	LastErrorAt *time.Time `gorm:"column:last_error_at" json:"lastErrorAt"`
	CreatedAt   time.Time  `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"column:updated_at" json:"updatedAt"`
}

// CompanyWecomApp 企业自建应用定向提醒配置（0103 企微 → 0104 扩展钉钉 → 0107 扩展飞书）。
//
// 与 CompanyWecomBot（群机器人广播）并列的外部通道：按厂商通讯录 userid
// 定向发消息给线索负责人 / 本企业管理员，不刷群、不占小程序一次性订阅配额；
// 不替代站内红点与订阅消息。
//
// Provider 取 wecom（企业微信自建应用）、dingtalk（钉钉企业内部应用）或 feishu（飞书自建应用）：
//   - corp_id：企微 CorpID / 钉钉 AppKey / 飞书 App ID（cli_xxx）；
//   - agent_id：企微自建应用 AgentId / 钉钉企业内部应用 AgentId（均为数字串），飞书留空；
//   - secret_enc：对应 Secret / AppSecret 的 pii.Encrypt 密文；
//   - 成员映射按平台分列（wecom_userid / dingtalk_userid / feishu_userid），绝不混发。
//
// 安全边界：发送端点固定为官方域名，不接收用户传入 URL；失败只记 last_error，
// 绝不影响留资与跟进业务。
type CompanyWecomApp struct {
	ID          int64      `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	CompanyID   int64      `gorm:"column:company_id;uniqueIndex" json:"companyId"`
	Provider    string     `gorm:"column:provider;size:16;not null;default:'wecom'" json:"provider"`
	CorpID      string     `gorm:"column:corp_id;size:64;not null;default:''" json:"corpId"`
	AgentID     string     `gorm:"column:agent_id;size:32;not null;default:''" json:"agentId"`
	SecretEnc   string     `gorm:"column:secret_enc;type:text;not null" json:"-"`
	Enabled     bool       `gorm:"column:enabled;not null;default:true" json:"enabled"`
	LastOKAt    *time.Time `gorm:"column:last_ok_at" json:"lastOkAt"`
	LastError   string     `gorm:"column:last_error;type:varchar(255);not null;default:''" json:"lastError"`
	LastErrorAt *time.Time `gorm:"column:last_error_at" json:"lastErrorAt"`
	CreatedAt   time.Time  `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"column:updated_at" json:"updatedAt"`
}

// TableName 显式指定表名，与 migrations/history/0103 对齐。
func (CompanyWecomApp) TableName() string { return "company_wecom_apps" }

// NotifyDeliveryState 按「企业 + 通道」聚合的通知投递状态（0105）。
//
// 只存受控中文失败提示与固定事项标题，绝不写 webhook / Secret / openid /
// 访客姓名与手机号；成功时清零失败计数与错误。仅用于后台可见性，
// 不参与业务决策，写失败只记日志。
type NotifyDeliveryState struct {
	ID          int64      `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	CompanyID   int64      `gorm:"column:company_id;uniqueIndex:uniq_notify_delivery_company_channel;not null;default:0" json:"companyId"`
	Channel     string     `gorm:"column:channel;uniqueIndex:uniq_notify_delivery_company_channel;size:24;not null;default:''" json:"channel"`
	LastOKAt    *time.Time `gorm:"column:last_ok_at" json:"lastOkAt"`
	LastError   string     `gorm:"column:last_error;type:varchar(255);not null;default:''" json:"lastError"`
	LastErrorAt *time.Time `gorm:"column:last_error_at" json:"lastErrorAt"`
	FailCount   int        `gorm:"column:fail_count;not null;default:0" json:"failCount"`
	LastSubject string     `gorm:"column:last_subject;type:varchar(64);not null;default:''" json:"lastSubject"`
	CreatedAt   time.Time  `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"column:updated_at" json:"updatedAt"`
}

// TableName 显式指定表名，与 migrations/history/0105 对齐。
func (NotifyDeliveryState) TableName() string { return "notify_delivery_states" }

// WeeklyReport 每周经营周报快照与去重（0110，C2「周报提醒」）。
//
// 每家企业每周一行（platform 整体周报 company_id = 0），唯一键
// (company_id, period) 同时承担「同一周只发一次」的去重：发送前先插入占位行，
// 插入成功才发通知，冲突说明本周已发过（重启 / 多副本 / 多次 tick 都不重复推）。
// 只存聚合计数（访客 / 线索 / 已跟进 / 成交 / 放弃），绝不含访客姓名、手机号
// 等 PII；仅作发送去重与留档，不参与权限 / 计费判断，也不对外暴露接口。
type WeeklyReport struct {
	ID          int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID   int64  `gorm:"column:company_id;uniqueIndex:uniq_weekly_report_company_period;not null;default:0" json:"companyId"`
	Period      string `gorm:"column:period;uniqueIndex:uniq_weekly_report_company_period;size:16;not null;default:''" json:"period"`
	PeriodStart string `gorm:"column:period_start;size:10;not null;default:''" json:"periodStart"`
	PeriodEnd   string `gorm:"column:period_end;size:10;not null;default:''" json:"periodEnd"`
	Visitors    int    `gorm:"column:visitors;not null;default:0" json:"visitors"`
	Leads       int    `gorm:"column:leads;not null;default:0" json:"leads"`
	Contacted   int    `gorm:"column:contacted;not null;default:0" json:"contacted"`
	Won         int    `gorm:"column:won;not null;default:0" json:"won"`
	Lost        int    `gorm:"column:lost;not null;default:0" json:"lost"`
	// PosterSaves / PosterUsers 海报使用统计（0111，第二百零七轮）：区间内
	// poster_save 事件次数与去重员工数，从 stat_events 聚合写入快照。
	// 「保存海报」是员工发朋友圈前最后一步，是海报功能使用率最强的代理信号。
	PosterSaves int `gorm:"column:poster_saves;not null;default:0" json:"posterSaves"`
	PosterUsers int `gorm:"column:poster_users;not null;default:0" json:"posterUsers"`
	// Shares 发起分享次数（0112，第二百零八轮）：区间内 share 事件总数。
	// 含名片转发与海报分享（showShareImageMenu 只回「面板打开」，微信不回传
	// 用户最终选项，分不出渠道，故合并按次计）。
	Shares    int       `gorm:"column:shares;not null;default:0" json:"shares"`
	SentAt    time.Time `gorm:"column:sent_at" json:"sentAt"`
	CreatedAt time.Time `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt time.Time `gorm:"column:updated_at" json:"updatedAt"`
}

// TableName 显式指定表名，与 migrations/history/0110 对齐。
func (WeeklyReport) TableName() string { return "weekly_reports" }

// CompanyWXApp 租户的小程序凭据（一个企业一个小程序）。
//
// 为什么单独一张表而不是塞进 company / sys_setting：
//   - sys_setting 是全局 key-value，没有租户维度——企业独立版小程序
//     每家企业一个 AppID，共用一个后端时全局那一份只能服务一个小程序；
//   - company 表是租户主数据，凭据属于「集成配置」，变更频率与权限粒度都不同。
//
// 取值链三级回落：本表 → sys_setting 的 wx_appid / wx_appsecret → 环境变量。
// 平台模式（一个小程序服务所有企业）不给租户配，自动落到第二级。
type CompanyWXApp struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"-"`
	CompanyID int64  `gorm:"column:company_id;uniqueIndex" json:"-"`
	AppID     string `gorm:"column:app_id;size:64" json:"appId"`
	AppSecret string `gorm:"column:app_secret;size:128" json:"-"` // 只写不读：接口层只回掩码
	// UploadKey 小程序「代码上传密钥」（private.key 的 PEM 原文）。
	// 与 AppSecret 是两把不同的钥匙：AppSecret 换 access_token 调提审/发布接口，
	// UploadKey 才能把代码传到微信（miniprogram-ci 只认它，不认 AppSecret）。
	// 同样只写不读——接口层只回「是否已配置」。
	UploadKey string `gorm:"column:upload_key;size:2048" json:"-"`
	// ReleaseEnabled 该企业是否允许平台代发小程序版本（默认 true）。
	// 企业独立版的小程序归企业自己管，平台不该有单方面推送上线的能力——
	// 企业把这项关掉后，一切代发动作（提审 / 发布 / 撤回）一律拒绝。
	// 平台自有小程序（company_id=0，不落本表）没有这个开关。
	ReleaseEnabled bool `gorm:"column:release_enabled" json:"releaseEnabled"`
	// SubscribeTmplID 该企业「审核结果通知」订阅消息模板 ID。
	//
	// 为什么放在这里而不是只靠全局 sys_setting：企业独立版小程序用的是企业
	// 自己的 AppID，订阅模板必须配在**那个** AppID 的微信账号下——模板与
	// access_token 同属一个 app，用平台的模板（不同 app）会被微信回
	// 「模板不存在」而静默发不出去。所以走「本表有就用自己的」这条线。
	//
	// 取值链：本企业配了（且本企业是独立 AppID 形态）→ 用本列；否则回落到
	// 全局 sys_setting.wx_tmpl_audit。注意回落只对「用平台 AppID 的小程序」有效，
	// 本企业若已是独立 AppID 却没配模板，则视为「该企业不发订阅通知」（不应回落，
	// 回落会发错模板）。详见 internal/handler/subscribe.go 的 auditTemplate。
	SubscribeTmplID string `gorm:"column:subscribe_tmpl_id;size:128" json:"-"`
	// SubscribeTmplFields 模板字段名（对齐公众平台模板详情里显示的 {{thing6.DATA}}），
	// 逗号分隔，顺序 = 事项 / 结果 / 备注。留空 = 用默认 thing1,phrase2,thing3。
	// 字段名必须与本企业那个模板**实际显示的**一致，否则微信回「字段不存在」。
	SubscribeTmplFields string `gorm:"column:subscribe_tmpl_fields;size:128" json:"-"`
	// AdminTodoTmplID / AdminTodoTmplFields 是「管理员待办提醒」模板。
	//
	// 为什么不复用审核结果模板：收件人、跳转页、字段语义都不同（审核结果发给员工，
	// 待办提醒发给管理员）。更关键的是微信一次性订阅按模板计配额——两个场景共用
	// 一个模板会让「已同意审核结果」的员工顺带收到管理员待办，语义完全错乱。
	// 与审核模板同构：企业独立版用自己的 AppID，就必须配自己账号下的模板；
	// 本企业配了凭据却没配这个模板时视为「该企业不发待办提醒」，不回落平台模板。
	AdminTodoTmplID     string `gorm:"column:admin_todo_tmpl_id;size:128" json:"-"`
	AdminTodoTmplFields string `gorm:"column:admin_todo_tmpl_fields;size:128" json:"-"`
	// LeadNotifyTmplID / LeadNotifyTmplFields 是「名片主人新线索提醒」模板。
	// 第三套模板，与审核结果、管理员待办都不共用：收件人是员工本人、跳转页是
	// 员工线索页，且微信一次性订阅按模板计配额，共用会串味并抢配额。
	LeadNotifyTmplID     string `gorm:"column:lead_notify_tmpl_id;size:128" json:"-"`
	LeadNotifyTmplFields string `gorm:"column:lead_notify_tmpl_fields;size:128" json:"-"`
	// SourceDir 该企业专属小程序源码目录（含 project.config.json）。
	// 客户专属小程序把品牌名编译期写进源码，多客户必须各自一份源码目录；
	// 空串 = 回落全局 MP_SOURCE_DIR（向后兼容未配的存量企业）。
	// 路径不是密钥，GET 接口回明文供管理员核对。
	SourceDir string    `gorm:"column:source_dir;size:512" json:"sourceDir"`
	CreatedAt time.Time `gorm:"column:created_at" json:"-"`
	UpdatedAt time.Time `gorm:"column:updated_at" json:"-"`
}

// TableName 显式指定单数表名，与 migrations/0024 对齐（见 migrations_guard_test.go）。
func (CompanyWXApp) TableName() string { return "company_wx_app" }

// MPRelease 小程序版本发布记录（平台代租户上传 / 提审 / 发布）。
//
// 为什么需要一张表而不是「每次都去问微信」：
//  1. 微信只认 auditid，不认我们的业务语义。提审返回的 auditid 得存下来，
//     否则查状态时不知道该查哪一单；
//  2. 提审**消耗审核额度且撤回不返还**（官方约束），所以必须留下完整痕迹：
//     谁提的、什么时候提的、为什么驳回、发布了哪一版。事后扯皮时这是唯一证据；
//  3. 「当前线上是哪一版」要能一眼答出来，不能靠人去公众平台翻。
//
// 状态机见 mp_release.go 的 CanTransition——**只有白名单内的流向才允许**，
// 非法流转一律在 service 层拒掉，不依赖调用方自觉。
type MPRelease struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index" json:"companyId"` // 租户；0 = 平台自有小程序
	AppID     string `gorm:"column:app_id;size:64" json:"appId"`       // 本次发布打到哪个小程序
	// UserVersion 上传代码时自定义的版本号（微信侧 user_version，长度 ≤ 64）。
	// 由 CI 上传后登记进来，不是我们生成的——微信拿它标识一个代码版本。
	UserVersion string `gorm:"column:user_version;size:64" json:"userVersion"`
	UserDesc    string `gorm:"column:user_desc;size:255" json:"userDesc"` // 版本说明，展示在后台
	// Status 状态机当前态，取值见 mp_release.go 的常量。
	Status string `gorm:"column:status;size:32;index" json:"status"`
	// AuditID 微信审核单 id（提审时返回）。未提审为 0。
	AuditID int64 `gorm:"column:audit_id" json:"auditId"`
	// AuditReason 驳回 / 延后原因（微信原样透出，不翻译——翻译会丢信息，
	// 而排查的人需要按原文去搜）。
	AuditReason string `gorm:"column:audit_reason;size:500" json:"auditReason"`
	// Source 登记来源：ci = 外部 CI 上传后登记，manual = 后台手工登记。
	// 留这个字段是为了将来能回答「这一版是谁推的」。
	Source     string `gorm:"column:source;size:32" json:"source"`
	OperatorID int64  `gorm:"column:operator_id" json:"operatorId"` // 最后一步操作人（admin.id）
	// 三个时间戳用指针而不是 time.Time：零值 time.Time 会被 JSON 序列化成
	// "0001-01-01T00:00:00Z"，前端得判空串；指针序列化成 null，语义直白。
	SubmittedAt *time.Time `gorm:"column:submitted_at" json:"submittedAt"`
	ReleasedAt  *time.Time `gorm:"column:released_at" json:"releasedAt"`
	CreatedAt   time.Time  `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"column:updated_at" json:"updatedAt"`
}

// TableName 显式指定单数表名，与 migrations/0025 对齐。
func (MPRelease) TableName() string { return "mp_release" }

// ===== P2 自定义字段（行业包 fields 落地） =====
//
// 包只提供字段定义的默认值；真正被子公司读写的是这三张租户表。
// 运行期一律读本租户的行，不读 industrypack 包清单——包改版 / 退役不影响存量客户。
// 值与定义的关联用 field_id（而不是 field_key）：改名 / 调整 label 不会让已填的值失联；
// 删除定义时显式删值，不留孤儿行。

// CompanyFieldDef 一个租户的一条字段定义。field_key 在租户内唯一：
// 包按 key 幂等补字段（已存在就不覆盖），后台编辑只改 label/options/sort。
type CompanyFieldDef struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index;uniqueIndex:uk_cfd_company_key" json:"companyId"`
	FieldKey  string `gorm:"column:field_key;size:48;uniqueIndex:uk_cfd_company_key" json:"fieldKey"`
	Label     string `gorm:"column:label;size:32" json:"label"`
	FieldType string `gorm:"column:field_type;size:16" json:"fieldType"`
	Scope     string `gorm:"column:scope;size:16" json:"scope"`
	// Options JSON 字符串数组，非选项类型恒为 []。内部列，出参由 handler 转成 []string。
	Options   *string   `gorm:"column:options;type:text" json:"-"`
	Sort      int       `gorm:"column:sort;default:0" json:"sort"`
	CreatedAt time.Time `gorm:"column:created_at" json:"createdAt"`
}

func (CompanyFieldDef) TableName() string { return "company_field_defs" }

// CompanyFieldValue 企业级字段值（一个企业一个字段一行）。
type CompanyFieldValue struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index;uniqueIndex:uk_cfv_company_field" json:"companyId"`
	FieldID   int64  `gorm:"column:field_id;uniqueIndex:uk_cfv_company_field" json:"fieldId"`
	Value     string `gorm:"column:value;type:text" json:"value"`
}

func (CompanyFieldValue) TableName() string { return "company_field_values" }

// EmployeeFieldValue 员工级字段值（一个员工一个字段一行）。
type EmployeeFieldValue struct {
	ID        int64  `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID int64  `gorm:"column:company_id;index" json:"companyId"`
	StaffID   int64  `gorm:"column:staff_id;index;uniqueIndex:uk_efv_staff_field" json:"staffId"`
	FieldID   int64  `gorm:"column:field_id;uniqueIndex:uk_efv_staff_field" json:"fieldId"`
	Value     string `gorm:"column:value;type:text" json:"value"`
}

func (EmployeeFieldValue) TableName() string { return "employee_field_values" }
