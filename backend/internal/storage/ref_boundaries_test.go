package storage

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// P0b 的边界清单见 docs/tenant-storage-url-boundaries.md。
//
// 这些断言**不依赖运行时行为**，纯源码对账：接入 NormalizeRef / ResolveRef 时
// 最容易出事的不是函数写错，是漏点——漏一个就是「同一张图 A 页面新键、
// B 页面旧绝对 URL」或后台表单把绝对 URL 写回库，页面全 200 无人报错。
// 所以清单必须是可执行的：新增写入点 / 公开接口 / 资源字段 / 端上消费点，一律先红。
//
// 与 TestRefWiringGate 一样，真正开始接线时这些断言会提示「按清单逐点接入并把断言改成已接入」，
// 不是让人删断言。

const (
	handlerDir = "../handler"
	modelDir   = "../model"
	frontSrc   = "../../../frontend/src"
	miniRoot   = "../../../miniprogram"
)

type boundaryToken struct {
	file  string
	token string
	why   string
}

// boundaryTokens 是清单里每个点的「锚」。代码挪走 / 改名 / 重写后锚必须还在，
// 否则说明清单腐了，先更新清单再谈接入。
var boundaryTokens = []boundaryToken{
	{handlerDir + "/upload.go", "up.Save(fh, objKey)", "W1 上传主入口（写入侧已接：落带前缀键）"},
	{handlerDir + "/upload.go", "storage.ObjectKeyFor(scope, cid, randName)", "W1 生成带前缀键（写入侧接线，第五十四轮）"},
	{handlerDir + "/upload.go", "submitMediaCheck(db, cfg, c, u)", "W1→W6 送检写 url / object_key"},
	{handlerDir + "/assets.go", "up.SaveBytes(objKey, data, assets.ContentType(item.File))", "W2 素材采用（固定平台 scope）"},
	{handlerDir + "/assets.go", "storage.ObjectKeyFor(storage.ScopePlatform, 0, rel)", "W2 平台资源落 p/ 前缀（写入侧接线，第五十四轮）"},
	{handlerDir + "/wechat.go", `up.SaveBytes(key, b, "image/jpeg")`, "W3 小程序码（固定平台 scope）"},
	{handlerDir + "/wechat.go", "storage.ObjectKeyFor(storage.ScopePlatform, 0, rel)", "W3 小程序码落 p/ 前缀（写入侧接线，第五十四轮）"},
	{handlerDir + "/wechat.go", `gin.H{"url": url}`, "R10 小程序码出参"},
	{handlerDir + "/media_check.go", "up.SaveBytes(row.ObjectKey, data, contentType)", "W4 下架占位图覆盖（将来必须带 row.CompanyID）"},
	{handlerDir + "/media_check.go", "func submitMediaCheck(", "W6 送检入口"},
	{handlerDir + "/media_check.go", "ObjectKey: d.Key", "W6 落库对象键"},
	{handlerDir + "/storage.go", `"url": finalURL`, "W5 直传 finalURL 回端上"},
	{handlerDir + "/storage.go", "storage.ObjectKeyFor(scope, cid, name)", "W5 预签名落带前缀键（写入侧接线，第五十四轮）"},
	{handlerDir + "/content.go", "func projectToMap(", `R12 album 展开（模型是 json:"-" 的隐藏边界）`},
	{handlerDir + "/handler.go", `"album":`, "R5/R6 案例详情 album 数组出参（已接 ResolveResourceRef）"},
	{handlerDir + "/handler.go", "ResolveResourceRef(ci.Logo, origin)", "R2/R3 企业 logo 出参（已接 ResolveResourceRef，按租户 origin）"},
	{handlerDir + "/handler.go", "ResolveResourceRef(e.Avatar, origin)", "R3 名片墙 avatar 白名单出参（已接 ResolveResourceRef，按租户 origin）"},
	{handlerDir + "/handler.go", "ResolveResourceRef(p.Cover, origin)", "R6 案例详情 cover 出参（已接 ResolveResourceRef，按租户 origin）"},
	{handlerDir + "/handler.go", "ResolveResourceRef(bgImage, origin)", "R9 首页背景出参（已接 ResolveResourceRef，按租户 origin）"},
	{handlerDir + "/handler.go", "model.BizService", "R8 服务详情内嵌整个模型（含 icon，已接 ResolveRefs）"},
	{modelDir + "/models.go", "column:album;type:json", "§2 Album 隐藏列：存的是 URL 数组"},
	{modelDir + "/media_check.go", `json:"objectKey"`, "§2 MediaCheck.ObjectKey：从 URL 反推的裸键"},
	{frontSrc + "/api/uploadFile.ts", "return p.data.url", "W7 直传 URL 回流业务表单"},
	{frontSrc + "/components/UploadField.vue", "(res.data.urls || [])[0]", "W8 multipart URL 回流"},
	{frontSrc + "/components/AssetPicker.vue", "emit('picked', resp.data.url)", "W9 素材采用 URL 回流"},
	{frontSrc + "/utils/thumb.ts", "thumbnailURL", "C2 缩略图派生契约"},
	{miniRoot + "/utils/request.ts", "function assetUrl", "C1 端上 assetUrl 契约"},
}

func TestP0bBoundaryTokensStillExist(t *testing.T) {
	for _, b := range boundaryTokens {
		data, err := os.ReadFile(b.file)
		require.NoError(t, err, "清单锚点文件不存在：%s（%s）", b.file, b.why)
		require.Contains(t, string(data), b.token,
			"%s 缺少 %q —— %s；代码挪走后必须先更新边界清单", b.file, b.token, b.why)
	}
}

// TestP0bUploaderWriteSitesMatchBoundaryList 钉住 W1–W4：
// 后端只有这四个文件真正调 Uploader 写对象并拿到 URL。
// 新增第五个写入点（比如某个新 handler 直接 up.Save）必须显式登记。
func TestP0bUploaderWriteSitesMatchBoundaryList(t *testing.T) {
	call := regexp.MustCompile(`\bup\.Save(Bytes)?\(`)
	got := map[string]bool{}
	entries, err := os.ReadDir(handlerDir)
	require.NoError(t, err)
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") || strings.HasSuffix(e.Name(), "_test.go") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(handlerDir, e.Name()))
		require.NoError(t, err)
		if call.Match(b) {
			got[e.Name()] = true
		}
	}
	want := map[string]bool{
		"upload.go":      true, // W1
		"assets.go":      true, // W2
		"wechat.go":      true, // W3
		"media_check.go": true, // W4
	}
	require.Equal(t, want, got,
		"写入侧文件集合变了：新增/删除上传写入点必须先更新 docs/tenant-storage-url-boundaries.md §1")
}

// TestP0bPublicGetRoutesMatchBoundaryList 钉住 §3.1 的 9 条下发资源 URL 的公开 GET。
// 0067 新增的版本探针是第 10 条公开 GET，但只回整数、无资源 URL，单独钉在下方。
//
// 关键事实：带 60 秒边缘缓存的只有 5 条，另外 4 条（company / team /
// projects/:id / services/:id）同样下发资源 URL 却没有缓存头。按「那五条」
// 去接 ResolveRef 就会漏一半出参。
func TestP0bPublicGetRoutesMatchBoundaryList(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(handlerDir, "handler.go"))
	require.NoError(t, err)
	src := string(b)

	routeRe := regexp.MustCompile(`r\.GET\("(/api/[a-zA-Z0-9/:_-]+)"`)
	got := map[string]bool{}
	for _, m := range routeRe.FindAllStringSubmatch(src, -1) {
		got[m[1]] = true
	}
	// 0122 资质荣誉 /api/honors 也下发证书资源 URL，纳入边界清单。
	// 0067 版本探针是第 10 条公开 GET，但只回整数、无资源 URL，刻意不进 §3.1
	// 的「下发资源 URL 9 条」清单；先摘出来，下面单独钉它的存在与 no-store。
	probeInSrc := got["/api/home-layout/version"]
	delete(got, "/api/home-layout/version")
	want := map[string]bool{
		"/api/card":         true,
		"/api/company":      true,
		"/api/team":         true,
		"/api/achievements": true,
		"/api/projects":     true,
		"/api/projects/:id": true,
		"/api/services":     true,
		"/api/services/:id": true,
		"/api/honors":       true,
		"/api/home-layout":  true,
	}
	require.Equal(t, want, got,
		"公开 GET 路由集合变了：新增公开接口必须确认是否下发资源 URL，并登记到边界清单 §3.1")

	// 0122 资质荣誉 /api/honors 也下发证书资源 URL，纳入边界清单。
	// 0067 版本探针是第 10 条公开 GET，但它只回一个整数版本号、不携带任何资源 URL，
	// 所以**刻意不进**上面的 §3.1 出参清单（那 9 条都是要过 ResolveRef 的）。
	// 单独钉死它的存在与语义：一旦有人往这个响应里塞 bgImage 之类的资源字段，
	// 这条守门就要同步更新并接 ResolveRef——正是本测试想逼出的那次决策。
	require.True(t, probeInSrc,
		"0067 版本探针 /api/home-layout/version 必须存在（端上靠它自动刷新配置）")
	probeSrc, err := os.ReadFile(filepath.Join(handlerDir, "handler.go"))
	require.NoError(t, err)
	probeBlock := ""
	if i := strings.Index(string(probeSrc), `r.GET("/api/home-layout/version"`); i >= 0 {
		end := strings.Index(string(probeSrc)[i:], "\n\t})")
		if end > 0 {
			probeBlock = string(probeSrc)[i : i+end]
		}
	}
	require.NotEmpty(t, probeBlock, "必须定位到版本探针的路由块")
	require.Contains(t, probeBlock, "no-store", "版本探针必须 no-store，否则版本号被缓存、端上永远检测不到变化")
	require.NotContains(t, probeBlock, "bgImage", "版本探针只回版本号，不得夹带资源 URL（否则须接入 ResolveRef 并更新 §3.1）")

	// 只数真正的代码行，不算注释里解释「刻意不设」的那一句。
	// TTL 已从写死 60 秒改成后台可配（cdnCache(c) 内部读 setting），这里钉住调用形态
	// 与数量：六条公开 GET（0122 新增 /api/honors）仍必须过 cdnCache，且 ResolveRef 出现在它之前。
	cacheCall := regexp.MustCompile(`(?m)^\s*cdnCache\(c\)\s*$`)
	require.Len(t, cacheCall.FindAllString(src, -1), 6,
		"P1 的六条边缘缓存接口数量变了；ResolveRef 必须在这五条的 cdnCache 之前完成")
	require.NotContains(t, src, "cdnCache(c, 60)",
		"TTL 已收敛到后台配置，不允许再写死 60 秒调用（读 cdnCache 内部）")
}

// TestP0bResourceJSONFieldsMatchBoundaryList 钉住 §2 的字段集合。
// 名字里带 url/image/logo/cover/avatar/icon/bg/file/album 的 json 字段，
// 必须是「8 个资源字段 + 8 个已写明理由的非资源字段」——新增同类字段必红。
//
// 这条守门在第五十八轮真拦下过一次：新增的存储配置模型带了 publicBaseUrl，
// 没人会主动想到「配置表里的基址算不算资源引用」。红一次，逼着把
// 「它是 origin 的候选值、是解析器输入」写进清单，比事后回忆可靠。
// 第七十五轮该模型被删除，字段随之消失——清单同步收紧，不是放宽。
func TestP0bResourceJSONFieldsMatchBoundaryList(t *testing.T) {
	tagRe := regexp.MustCompile(`json:"([^"]+)"`)
	kw := regexp.MustCompile(`(?i)(url|image|logo|cover|avatar|icon|bg|file|album)`)
	got := map[string]bool{}
	err := filepath.WalkDir(modelDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		if filepath.Ext(p) != ".go" || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		for _, m := range tagRe.FindAllStringSubmatch(string(b), -1) {
			name := strings.Split(m[1], ",")[0]
			if name == "" || name == "-" {
				continue
			}
			if kw.MatchString(name) {
				got[name] = true
			}
		}
		return nil
	})
	require.NoError(t, err)

	want := map[string]bool{
		// 8 个真资源字段
		"avatar": true, "logo": true, "videoUrl": true, "videoBackupUrl": true,
		"cover": true, "icon": true, "bgImage": true, "url": true,
		// 0095：名片卡背景图是真资源字段（内置 /api/assets/file/... 只读直连或上传归一，
		// 出参统一过 ResolveResourceRef）；cardBgMask 是 0~100 的遮罩浓度整数，与 bgMask 同类。
		"cardBgImage": true,
		"cardBgMask":  true,
		// 0096：分享封面（微信转发封面图）同样是资源字段：内置素材 /api/assets/file/...
		// 只读直连或上传归一，出参统一过 ResolveResourceRef。
		"shareCover": true,
		// 0096：以下两个含 bg 前缀但不是资源引用——cardBgMode 是 ''/none/image 枚举，
		// staffCardBgEnabled 是 bool 开关（与 bgMask / videoFallbackUrl 同类）。
		"cardBgMode":         true,
		"staffCardBgEnabled": true,
		// 8 个同名但不是「资源引用」的白名单（理由见清单 §2）
		"videoFallbackUrl":   true, // bool 开关
		"bgMask":             true, // int 蒙层浓度
		"bgGradientStrength": true, // int 顶部主色浓度（含 bg 前缀但非 URL，与 bgMask 同类）
		"bgId":               true, // 内置背景 id
		"files":              true, // 存储用量累计文件数
		// logoSize / logoAlign（0053）是「档位枚举」，带 logo 前缀但值是 small|medium|large
		// 与 left|center|right，不是地址。真正的地址字段是不带后缀的 logo 本身。
		// 第七十轮新增时被这条守门抓到，登记在案。
		"logoSize":  true,
		"logoAlign": true,
		// 0073 同理：coverName* 五个字段带 cover 前缀（正则命中），但都是档位枚举
		// （对齐 default|left|center|right、字体 default|serif|sans|yahei|kai|fangsong、
		// 字重 default|bold|normal、倾斜 default|italic|normal、字号 large|medium|small），
		// 不是封面地址；真正地址是不带后缀的 cover。已登记到边界清单 §2。
		"coverNameAlign":  true,
		"coverNameFont":   true,
		"coverNameWeight": true,
		"coverNameStyle":  true,
		"coverNameSize":   true,
		// 0054 存储档案化新增：四个 *ProfileId 是外键整数（正则命中了 profile 里的 file），
		// baseUrl 是上传返回基址——解析器的**输入**，不是资源字段。
		"storageProfileId": true, "deliveryProfileId": true,
		"sourceProfileId": true, "targetProfileId": true, "baseUrl": true,
		// 0057 一键回滚新增：两个 previous*ProfileId 同样是外键整数
		// （正则命中 Profile 里的 file），不是资源地址；只作回滚游标，不进任何 URL。
		"previousStorageProfileId": true, "previousDeliveryProfileId": true,
		// 0079 新增：showProfileBlock 是「公司简介整块是否显示」的布尔开关，
		// 正则命中 Profile 里的 file 才被扫出来；它不是地址，也不需要解析。
		// 同批另外十个字段（showCaseButton / showContact* / showMoreCases /
		// showCompanyNameOnCard / introClamp / leadEntryTitle）都不含 file 子串，
		// 不会被这条守门扫到，故不必登记。
		"showProfileBlock": true,
	}
	require.Equal(t, want, got,
		"资源相关 json 字段集合变了：新增字段必须判断是不是 URL，并登记到边界清单 §2")

	// 两个「扫 json tag 必然漏掉」的隐藏边界，单独钉住。
	modelsGo, err := os.ReadFile(filepath.Join(modelDir, "models.go"))
	require.NoError(t, err)
	require.Regexp(t, `Album\s+string.*json:"-"`, string(modelsGo),
		"ProjectCase.Album 是 json:\"-\" 的 URL 数组列，靠 projectToMap 展开；不许悄悄改成直接出参")

	mediaCheckGo, err := os.ReadFile(filepath.Join(modelDir, "media_check.go"))
	require.NoError(t, err)
	require.Contains(t, string(mediaCheckGo), `column:object_key`,
		"MediaCheck.ObjectKey 是送检时反推的裸键；P0 之后 mediachk.ObjectKey 应退休")
}

// TestP0bMiniProgramAssetUrlConsumersMatchBoundaryList 钉住端上消费点：
// 小程序里凡是用 assetUrl 拼绝对资源地址的 .ts 文件都在这里，
// 新增页面用到资源 URL 就要重新确认 C1/C2 契约。
func TestP0bMiniProgramAssetUrlConsumersMatchBoundaryList(t *testing.T) {
	got := map[string]bool{}
	err := filepath.WalkDir(miniRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			switch d.Name() {
			case "node_modules", "miniprogram_npm", "dist", ".git":
				return fs.SkipDir
			}
			return nil
		}
		if filepath.Ext(p) != ".ts" {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		if strings.Contains(string(b), "assetUrl(") {
			rel, err := filepath.Rel(miniRoot, p)
			if err != nil {
				return err
			}
			got[filepath.ToSlash(rel)] = true
		}
		return nil
	})
	require.NoError(t, err)

	want := map[string]bool{
		// 平台版「所属企业」切换组件：企业 LOGO 来自 /api/public/portal-companies
		// 与 /api/company，后端已解析为绝对 URL，assetUrl 对绝对 URL 原样返回、
		// 只兜底老数据的相对键；与门户页 /api/team 同一口径。
		"components/company-switch/index.ts": true,
		// 第一百二十一轮：小程序内容安全页预览送检图。MediaCheck.URL 是送检时的
		// 绝对地址（换域名后仍是旧绝对 URL，assetUrl 原样返回），裸相对键则按
		// C1 拼 baseUrl；与后台 ContentSec.vue 的 ImageThumb 同一口径。
		"pages/admin/company/company.ts": true,
		// 管理员工作台企业码弹层：/api/wechat/wxacode 在本地存储驱动下返回
		// /uploads/p/wxacode/company_<cid>.jpg 相对路径，<image> 与保存相册
		// 必须拼绝对地址（与海报页 qrUrl 同一口径）。
		"pages/admin/home/home.ts":       true,
		"pages/admin/content/content.ts": true,
		"pages/admin/sec/sec.ts":         true,
		"pages/admin/style/style.ts":     true,
		"pages/apply/open/open.ts":       true,
		// 第二百零六轮：管理员名片修改审核卡片预览头像。后端 GET /api/admin/apply/modify
		// 出参已把快照里的裸键经 ResolveResourceRef(PlatformOrigin) 解析成 avatarUrl
		// （相对 /uploads/...），端上过 assetUrl 拼绝对地址给 <image>；绝对 URL 原样返回。
		"pages/admin/apply/apply.ts": true,
		// 企业码独立企业名片页：/api/team 的 company.logo 与员工 avatar
		// 在本地存储驱动下是 /uploads/... 相对路径，<image> 必须过 assetUrl
		// 拼绝对地址（与 pages/team/team.ts 同一口径）。
		"pages/company-card/company-card.ts": true,
		"pages/employee/edit/edit.ts":        true,
		"pages/employee/login/login.ts":      true,
		"pages/employee/me/me.ts":            true,
		// 0096：名片样式页的背景缩略图来自 /api/assets/file/thumbs/cardbgs/...（内置素材，
		// 只读直连），端上仍统一经 assetUrl 拼绝对地址（与其它页面同一口径）。
		"pages/employee/style/style.ts": true,
		"pages/index/index.ts":          true,
		"pages/mydata/mydata.ts":        true,
		// 平台门户可见企业共享缓存：门户首页与「我的」切换组件共用，企业 LOGO
		// 来自 /api/public/portal-companies，后端已按企业归属解析成绝对 URL
		//（公网域名原样、裸键补 /uploads/），与 /api/team 的 avatar 同一口径。
		// assetUrl 对绝对 URL 原样返回，只兜底老数据的相对键。
		"utils/portalCompanies.ts":       true,
		"pages/poster/poster.ts":         true,
		"pages/project/detail/detail.ts": true,
		"pages/project/list/list.ts":     true,
		"pages/team/team.ts":             true,
		// 企业名片页契约用例：断言精选项目封面与 LOGO 都经 assetUrl/thumbnailURL
		// 拼成绝对地址，故同样出现在本清单里（非页面消费点）。
		"tests/company_card.spec.ts":  true,
		"tests/company_video.spec.ts": true,
		// 第一百三十轮：缩略图本地缓存把 assetUrl 的结果当缓存键。
		// 绝对 CDN URL 原样返回，键里带完整 URL，换 base 后自然不再命中旧缓存。
		"tests/poster.spec.ts":      true,
		"utils/posterAssetCache.ts": true,
		// 第六十九轮：直接测真实 assetUrl 的端上契约（不 mock），
		// 钉住「绝对客户域名 URL 不被二次拼接」。它不是页面消费点，
		// 但同样引用 assetUrl，必须登记在本清单里。
		"tests/public_origin_asset_url.spec.ts": true,
		// 动态海报字体子集：后端下发字体文件相对路径（/api/assets/poster-fonts/...），
		// wx.loadFontFace 的 source 必须是完整 URL，故经 assetUrl 拼绝对地址；
		// 绝对 URL 原样返回，只兜底相对键（与其它端上资源同一口径）。
		"utils/posterFontLoader.ts": true,
		"utils/request.ts":          true,
		"utils/team.ts":             true,
	}
	require.Equal(t, want, got,
		"小程序 assetUrl 消费文件集合变了：新增消费点必须确认端上 URL 形态契约")
}
