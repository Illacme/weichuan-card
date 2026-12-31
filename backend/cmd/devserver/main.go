// devserver 是一个仅用于本地联调 / 演示的开发态后端：
//   - 用 SQLite（纯 Go，免 cgo）替代 MySQL，无需任何外部依赖即可 `go run` 起来；
//   - 复用与生产完全一致的路由装配（handler.New + 全部 Register*），保证联调即验证生产契约；
//   - 首次启动自动 seed 演示数据（超管 / 企业 / 企业信息与简介 / 8 分类 / 10 案例 /
//     4 项服务 / 首页布局 / 1 演示员工 / 1 企业管理员 + 27 张占位素材）。
//     种子实现在 internal/demoseed——与安装向导「加载演示企业数据」是同一份代码，
//     联调看到的内容与客户勾选演示后看到的一模一样。
//
// 生产部署仍走 cmd/server（MySQL + docker-compose），本文件不参与生产构建路径。
//
// 运行：
//
//	cd backend && go run ./cmd/devserver
//
// 然后小程序 app.ts 的 baseUrl 指向 http://<本机IP>:8080 （开发者工具需勾选"不校验合法域名"）。
// 上传/采用接口返回的是相对路径 /uploads/<name>，各端自行拼绝对——
// 浏览器/管理后台经 vite 代理或反向代理解析，小程序经 assetUrl 拼 baseUrl，
// 因此不再需要为手机端单独配 DEV_UPLOAD_BASE_URL（旧方案会把 127.0.0.1 写死进库导致裂图）。
package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"weichuan/internal/config"
	"weichuan/internal/dbopen"
	"weichuan/internal/demoseed"
	"weichuan/internal/handler"
	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/mirror"
	"weichuan/internal/model"
	"weichuan/internal/setting"
	"weichuan/internal/setup"
	"weichuan/internal/storage"
	"weichuan/internal/storageprofile"
)

// devModels devserver 的建表清单，直接取 model 包的权威清单（新增模型只改那里一处）。
// sys_setting 表由 setting.Init 自行 AutoMigrate，不在此列。
//
// 为什么曾经需要手工维护：漏加不报编译错，只在运行期查询时报「no such table」
// （曾漏加 RevokedSession 导致 devserver 下每次鉴权请求都被误判为「会话已吊销」
// 而 401，见 main_test.go 的守卫）。
var devModels = model.All()

// resolveDevDBPath 决定 devserver 用哪个 SQLite 文件库：
//   - 默认（DEV_DB_PATH 为空）：每次新建临时库，重启即重置为演示数据——联调首选，
//     保证每次启动都是干净可预期的初始态；
//   - 显式设置 DEV_DB_PATH：复用该路径（不存在则由 dbopen 建库），重启保留数据。
//     典型场景是改了 Go 代码要重启、但不想丢已配好的企业与设置。
//
// 抽成函数是为了可单测：两种分支的路径来源与「临时库 fd 必须关闭」都能被验证。
func resolveDevDBPath() (string, error) {
	if p := strings.TrimSpace(os.Getenv("DEV_DB_PATH")); p != "" {
		return p, nil
	}
	tmpDB, err := os.CreateTemp("", "weichuan-dev-*.db")
	if err != nil {
		return "", err
	}
	// 只是借它拿一个不冲突的路径，文件本身马上由 gorm 打开；关闭失败无后果。
	_ = tmpDB.Close()
	return tmpDB.Name(), nil
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	// SQLite 文件库（比内存库更稳，避免共享缓存连接断开后数据丢失）。
	// 默认每次启动新建临时库（重启即重置，联调首选）；显式设置 DEV_DB_PATH 时
	// 复用该文件——用于「改了 Go 代码需要重启、但想保留联调数据」的场景，
	// 免去重启后企业 / 设置全部变回演示数据的麻烦。
	dbPath, err := resolveDevDBPath()
	if err != nil {
		log.Fatalf("resolve dev db: %v", err)
	}
	log.Printf("dev db: %s", dbPath)
	// 如实回写 DB_DSN：本进程是拿 dbPath 直连 gorm 的，**不经过 DB_DSN 配置**，
	// 但 /api/setup/status（与生产同一套 StatusPayload）只认 DB_DSN——不回写就会
	// 报 configured=false，前端 main.ts 据此去挂安装引导页而不是后台 App，
	// 本地联调直接废掉（「接口查不到 → 按已配置」的兜底反而比「查到却说没配」安全）。
	// 缺的从来是「DB_DSN 这个环境变量」而不是数据库，故这里补上真实值。
	_ = os.Setenv("DB_DSN", dbPath) // 仅影响本进程；失败只会让联调页误判，故不中断

	// 走 dbopen（与生产同一条打开路径）：SQLite pragma（WAL/busy_timeout/外键）
	// 与 GORM 日志脱敏（ParameterizedQueries）都由它统一配好，
	// 避免 devserver 与生产在建表方式/日志形态上悄悄漂移。
	db, _, err := dbopen.Open(dbPath)
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	if err := db.AutoMigrate(devModels...); err != nil {
		log.Fatalf("auto migrate: %v", err)
	}
	// 存量 PII 回填（员工/开通申请/修改快照，加密 + 补盲索引）：幂等，仅处理未就绪的行。
	if err := model.BackfillPII(db); err != nil {
		log.Printf("[PII][ERROR] PII 存量回填失败：%v", err)
	}

	// 系统设置：seed 缺省值 + 载入内存缓存（后台「系统设置」界面维护运行参数）
	if err := setting.Init(db); err != nil {
		log.Fatalf("init settings: %v", err)
	}
	// 上传限制从系统设置读取（后台改上限即时生效、无需重启）
	storage.UploadLimitBytes = func() int64 {
		return int64(setting.GetInt("upload_max_mb", 10)) * 1024 * 1024
	}
	// 与生产同款：视频走单独上限，否则联调时视频上传的行为与线上不一致
	storage.VideoUploadLimitBytes = func() int64 {
		return int64(setting.GetInt("upload_video_max_mb", 100)) * 1024 * 1024
	}
	storage.AllowExtProvider = func() map[string]bool {
		sl := setting.GetStringSlice("upload_allow_ext", nil)
		if len(sl) == 0 {
			return storage.DefaultAllowExt
		}
		m := make(map[string]bool, len(sl))
		for _, e := range sl {
			m[e] = true
		}
		return m
	}

	// 复用与 cmd/server 一致的环境变量加载（ADMIN_USER / ADMIN_PASS 等可由 env 覆盖，
	// 避免把演示账号口令写死在代码里），仅本地联调相关字段（SQLite 上传目录 / 本地驱动 /
	// dev JWT 密钥）在此显式覆盖。
	cfg := config.Load()
	// 与生产一致：系统设置覆盖环境变量（界面留空则保留环境变量）。
	// 放在下面几个「开发态强制覆盖」之前，保证 devserver 仍然是本地磁盘 + 临时目录。
	cfg.OverlayFromSettings()

	// 按租户解析授权用的库连接（Phase 4）：与生产同路径，便于本地验证多租户授权。
	license.SetTenantDB(db)

	// 授权校验（Phase 1 地基）：开发态下即便私有模式也只告警不致命，避免卡住本地联调。
	if ent, err := license.Verify(context.Background()); err != nil {
		log.Printf("[LICENSE][WARN] 开发态忽略授权校验失败：%v", err)
	} else if st := license.StatusOf(ent, time.Now()); st.NeedsAttention() {
		// 与生产同口径：本地也能看到 [LICENSE][EXPIRING]，便于验证 alert_check 的 R5 规则
		log.Printf("[LICENSE][EXPIRING] scope=platform company=%d name=%q edition=%s expiresAt=%s daysLeft=%d level=%s",
			ent.TenantID, "", ent.Edition, st.ExpiresAtDate(), st.DaysLeft, st.Level)
	}
	// 到期扫描：devserver 是临时库，重启即重置，但「后台横幅 + 每日扫描」这条链
	// 要能在本地被点开看一眼（联调时不跑起来，等于这条功能只能等上线才发现问题）。
	license.RunExpiryReminderOnce(db, time.Now())
	stopLicenseRemind := license.StartExpiryReminder(db, cfg.LicenseRemindInterval,
		handler.LicenseReminderNotifier(db, cfg))
	defer stopLicenseRemind()

	// 线索 SLA 超时提醒（与生产同一套逻辑与扫描间隔）
	handler.CheckLeadSLA(db, cfg, time.Now())
	stopLeadSLARemind := handler.StartLeadSLAReminder(db, cfg, cfg.LeadSLARemindInterval)
	defer stopLeadSLARemind()

	// 线索到点跟进提醒（0102，与生产同一套逻辑与扫描间隔）
	handler.CheckLeadFollowDue(db, cfg, time.Now())
	stopLeadFollowRemind := handler.StartLeadFollowReminder(db, cfg, cfg.LeadFollowRemindInterval)
	defer stopLeadFollowRemind()

	// 每周经营周报（C2，与生产同一套逻辑与扫描间隔）
	handler.CheckWeeklyReport(db, cfg, time.Now())
	stopWeeklyReport := handler.StartWeeklyReportReminder(db, cfg, cfg.WeeklyReportRemindInterval)
	defer stopWeeklyReport()
	cfg.UploadDir = mustDir(filepath.Join(os.TempDir(), "weichuan-dev-uploads"))
	cfg.MirrorDir = mustDir(filepath.Join(os.TempDir(), "weichuan-dev-mirror"))
	cfg.UploadBaseURL = uploadBaseURL(port)
	if err := config.ValidateMirrorDirs(cfg.UploadDir, cfg.MirrorDir); err != nil {
		log.Fatalf("storage mirror config: %v", err)
	}
	cfg.StorageDriver = "local"
	cfg.StoragePublic = true
	cfg.JWTKey = "dev-jwt-key"
	// 与上面的 os.Setenv 成对：让 cfg 里的 DSN 也是真实值（后台「系统设置」展示、
	// 以及任何直接读 cfg.DBDSN 的地方都不会看到一个空串——那是「没连库」的假象）。
	cfg.DBDSN = dbPath
	log.Printf("dev server listening on :%s (storage=local, 上传返回相对路径 /uploads/<name>，由各端按源拼绝对)", port)
	handler.SeedAdmin(db, cfg)

	// 演示数据：与安装向导「加载演示企业数据」用的是同一个包（internal/demoseed），
	// 保证联调看到的内容与客户装完勾选演示后看到的一模一样。
	// 口令在此写死：联调要反复登录，随机口令只会让每次重启都得翻日志。
	if _, err := demoseed.Load(db, demoseed.Options{
		UploadDir:            cfg.UploadDir,
		EmployeePassword:     "weichuan123",
		CompanyAdminPassword: "langhui123",
	}); err != nil {
		// 演示数据不完整不该拦住联调（缺几张图也能看主流程），但必须留痕
		log.Printf("[DEMOSEED][WARN] 演示数据未完全写入：%v", err)
	}

	r := handler.New(db)
	// 与生产一致的可观测性中间件（请求 ID + 访问日志）
	r.Use(middleware.RequestID(), middleware.AccessLog())
	// 指标端点（与 cmd/server 一致）：开关由系统设置 metrics_enabled 控制，
	// 开发态默认留空 → 回退 METRICS_ENABLED 环境变量。
	metrics := middleware.NewMetrics()
	metrics.Enabled = func() bool {
		return setting.GetBool("metrics_enabled", cfg.MetricsEnabled)
	}
	r.Use(metrics.Middleware())
	r.GET("/metrics", metrics.Handler())
	handler.RegisterAuth(r, db, cfg)
	handler.RegisterApply(r, db, cfg)
	handler.RegisterSubscribe(r, db, cfg) // 订阅消息：GET /api/subscribe/config（审核结果通知的模板 ID）
	// 统计的两个「后加」端点：CSV 导出 + 埋点明细（/api/admin/stats 汇总本身在
	// RegisterApply 里，故统计页能开，但明细抽屉与导出会 404——2026-10-24 实测抓到）。
	// 漏注册不报编译错、只在点开功能时 404，正是下面 main_test.go 守门测试要钉住的漂移。
	handler.RegisterStatsExport(r, db)
	handler.RegisterStatsDetail(r, db)
	handler.RegisterLeads(r, db, cfg) // 访客线索闭环（公开留资 / 撤回 + 后台跟进）
	handler.RegisterContent(r, db, cfg)
	handler.RegisterMPEntry(r, db)           // 小程序默认入口：GET/PUT /api/admin/mp-entry（裸启动落到名片墙还是某位员工）
	handler.RegisterCompanyLicense(r, db)    // 按企业查看/设置授权（席位 / 到期 / 功能开关）
	handler.RegisterStorageQuota(r, db)      // 按租户存储用量与配额
	handler.RegisterCompanyWXApp(r, db)      // 租户小程序凭据：GET/PUT /api/admin/companies/:id/wechat
	handler.RegisterIndustryDashboard(r, db) // 平台跨企业行业看板（只读，按行业字段分组）
	handler.RegisterPlatformOverview(r, db)  // 平台超管跨企业运营看板（只读：活跃度 / 线索 / 到期 / 存储）
	handler.RegisterStylePresets(r, db)      // 风格系统 v2 预设清单（只读合同层，端上未渲染）
	handler.RegisterFields(r, db)            // P2 自定义字段：定义 CRUD + 企业/员工值读写
	// 每个部署都必须有一套不可删除的本地兜底档案：云桶欠费 / 凭据配错 / 网络不通时，
	// 管理员至少还能把默认切回本地，而不是连上传都救不回来。
	if _, err := storageprofile.EnsureBuiltinLocal(db, cfg.UploadDir, cfg.UploadBaseURL); err != nil {
		log.Printf("[STORAGE][WARN] 系统自带的本地文件存储不可用（不影响上传，但「存储与分发」缺少兜底）：%v", err)
	}
	mirrorProfile, mirrorErr := storageprofile.EnsureBuiltinMirror(db, cfg.MirrorDir)
	if mirrorErr != nil {
		log.Printf("[STORAGE][WARN] 备份存储文件存储不可用（本地备份功能将不可用）：%v", mirrorErr)
	}
	// 与生产同款：平台连接信息在内置档案里，本地联调也走同一条构造链，
	// 否则「档案配好了」只在线上生效，dev 永远用另一套，等于没验证。
	platformProfile, perr := storageprofile.EnsureBuiltinPlatformPrimary(db, cfg)
	if perr != nil {
		log.Fatalf("[STORAGE][FATAL] 主存储配置不可用：%v", perr)
	}
	storageprofile.ApplyPlatformConfig(&cfg, platformProfile)
	// 平台 CDN 档案同款：dev 也要生成这一行，否则「分发档案」页在联调环境里
	// 看不到内置行，界面分支只有线上才第一次跑。
	platformDelivery, perr := storageprofile.EnsureBuiltinPlatformDelivery(db, cfg)
	if perr != nil {
		log.Fatalf("[CDN][FATAL] 平台自身的 CDN 分发配置不可用：%v", perr)
	}
	storageprofile.ApplyPlatformDeliveryConfig(&cfg, platformDelivery)
	profiles := storageprofile.NewWithLocal(db, cfg.UploadDir)
	// 本地镜像管理器：按租户开关 + 平台总闸决定要不要回拉，失败只留痕。
	handler.SetMirrorManager(mirror.New(db, profiles, mirrorProfile))
	handler.SetProfileOriginResolver(profiles.OriginFor)
	handler.SetProfileOriginDiag(profiles.Diagnose)
	handler.SetProfileOwnerResolver(profiles.OwnerOf)
	handler.RegisterStorageProfiles(r, db, profiles)
	handler.RegisterStorageMigration(r, db, profiles)
	handler.RegisterMPRelease(r, db, cfg) // 小程序版本发布：登记 / 提审 / 查审核状态 / 发布 / 撤回（平台超管代租户）
	handler.RegisterAdmins(r, db)         // 平台超管账号管理（列表 / 新增 / 改用户名 / 重置密码 / 删除）
	handler.RegisterAuditLogs(r, db)      // 操作审计日志（只读查询：平台超管）
	handler.RegisterBackup(r, db, cfg)    // 备份面板：状态 / 异步触发 / 下载（密钥包不提供下载）
	handler.RegisterLicenseView(r, db)    // 授权到期视图：剩余天数 + 即将到期名单
	handler.RegisterURLProbe(r, db)       // 后台「测试地址」：与生产同一套 SSRF 受限 HEAD 探测

	up, upErr := storageprofile.BuildPlatformUploader(platformProfile, cfg)
	platformDriver := platformProfile.Driver
	if upErr != nil {
		log.Printf("[WARN] 主存储配置 %d 初始化失败，已降级为本地磁盘：%v", platformProfile.ID, upErr)
		up = storageprofile.LocalPlatformFallback(cfg)
		platformDriver = "local"
	}
	var refresher storage.CDNRefresher // 开发态不接 CDN
	refresher = storageprofile.NewDynamicCDN(refresher, profiles)
	// 与生产同构：私有桶租户的 /uploads/t/<cid>/ 走后端现签 302，不落本地盘。
	// dev 默认全是本地档案，注入后判定恒 false，中间件直接放行。
	handler.SetPrivateReadResolver(profiles.PrivateRead)
	r.Use(handler.PrivateObjectRedirect(profiles))
	// 联调期 /uploads 下的文件（含种子素材）经常被同名覆盖，浏览器按 Last-Modified
	// 启发式缓存会拿到旧图（症状：小程序已更新、后台还是旧图标）→ 开发态一律 no-cache。
	r.Use(func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/uploads/") {
			c.Header("Cache-Control", "no-cache")
		}
		c.Next()
	})
	r.Static("/uploads", cfg.UploadDir)
	// 与生产同一套解析：平台实例由 SetPlatform 注入，租户桶只看档案绑定。
	// 联调即验证契约，不能因为「dev 就固定走平台」让租户路由在生产才第一次跑。
	profiles.SetPlatform(up, platformDriver)
	// 与生产一致：基址 / 公开读在运行期由主存储档案决定（保存即生效）。
	handler.SetPlatformRuntime(profiles.PlatformBaseURL, profiles.PlatformPublic)
	var effective storage.Resolver = profiles
	// 开通企业与行业包写路径要复制分类默认封面到平台上传存储（p/library/），
	// 必须在解析器装配之后注册。
	handler.RegisterCompanies(r, db, effective, refresher)
	handler.RegisterCompanyRegister(r, db, cfg, effective, refresher) // 企业自助注册（公开提交 + 平台审核）
	handler.RegisterIndustryPacks(r, db, effective, refresher)
	handler.RegisterUpload(r, db, cfg, effective, refresher)
	handler.RegisterMediaCheck(r, db, cfg, effective, refresher)
	handler.RegisterStorage(r, db, effective, refresher, cfg)
	handler.RegisterAssets(r, db, effective, refresher)      // 常用素材库（内嵌图标/封面/LOGO）
	handler.RegisterWechat(r, db, cfg, effective, refresher) // 小程序码
	handler.RegisterSettings(r, db, cfg)                     // 系统设置：GET/PUT /api/admin/settings + GET /api/public/settings
	handler.RegisterClientError(r)                           // 前端报错上报（无鉴权公开端点，限流 + 日志关联 X-Request-Id）
	handler.RegisterPoster(r, db)                            // 海报个性化设置：GET/PUT /api/employee/poster-prefs
	handler.RegisterStaffStyle(r, db)                        // 员工端名片样式有限自助：GET/PUT /api/employee/style(-options)（0096）
	handler.RegisterStaffStyleAdmin(r, db)                   // 管理员侧员工样式覆盖：GET/DELETE /api/admin/staff-style/overrides
	handler.RegisterPosterTemplateAdmin(r, db)               // 企业海报模板：GET/PUT/DELETE /api/admin/poster-template
	handler.RegisterPosterFont(r, backendRoot())             // 海报楷体/仿宋动态字体子集：GET /api/public/poster-font-subset
	handler.RegisterWecomBotAdmin(r, db)                     // 企业微信群机器人通知：GET/PUT/DELETE /api/admin/wecom-bot + /test
	handler.RegisterWecomAppAdmin(r, db)                     // 企微自建应用定向提醒：GET/PUT/DELETE /api/admin/wecom-app + /test
	handler.RegisterNotifyHealthAdmin(r, db)                 // 通知通道投递状态：GET /api/admin/notify/health
	handler.RegisterNotifyPreference(r, db)                  // 本人提醒偏好：GET/PUT /api/me/notify-preference
	// 安装状态查询与 /setup 别名：必须与生产（cmd/server）一致。
	// 缺了前者会让前端启动探针 GET /api/setup/status 每次都吃 404——
	// 功能上无碍（前端把查不到按「已配置」处理，见 api/setup.ts 的注释），
	// 但既刷 [ACCESS] 404 噪声，也违背了本文件「复用与生产完全一致的路由装配，
	// 保证联调即验证生产契约」的承诺：联调少验证两个端点，生产才暴露差异。
	// devserver 一定有 DSN，故这里恒返回 configured=true，不会误触发安装向导。
	setup.RegisterStatus(r)
	setup.RegisterSetupAlias(r)

	log.Printf("dev server listening on :%s (storage=local, db=sqlite)", port)
	log.Printf("演示账号：\n  平台超管(PC 后台) %s/%s\n  企业管理员(PC 后台·朗汇) langhui/langhui123\n  企业员工(小程序·非 PC 后台) 手机 13832603521 / 密码 weichuan123（高立新，业务经理）", cfg.AdminUser, cfg.AdminPass)
	if err := r.Run(":" + port); err != nil {
		log.Fatal(err)
	}
}

func mustDir(name string) string {
	if err := os.MkdirAll(name, 0755); err != nil {
		log.Fatalf("mkdir %s: %v", name, err)
	}
	abs, _ := filepath.Abs(name)
	return abs
}

// uploadBaseURL 仅作为配置字段 UploadBaseURL 的填充值（本地驱动已不依赖它生成 URL）。
// 保留以兼容生产云存储（MinIO/OSS 用 BaseURL 拼绝对 CDN）与反向代理场景；
// 本地联调因上传返回相对路径 /uploads/<name>，DEV_UPLOAD_BASE_URL 已不再影响手机端取图。
func uploadBaseURL(port string) string {
	if v := strings.TrimSpace(os.Getenv("DEV_UPLOAD_BASE_URL")); v != "" {
		return strings.TrimRight(v, "/")
	}
	return "http://127.0.0.1:" + port + "/uploads"
}

// backendRoot 返回后端根目录（go run ./cmd/devserver 时 cwd 即 backend/）。
// 字体原件与子集脚本都放在该目录下，与生产 cmd/server 同口径。
func backendRoot() string {
	if exe, err := os.Executable(); err == nil {
		if dir := filepath.Dir(exe); dir != "" && filepath.Base(dir) == "backend" {
			return dir
		}
	}
	cwd, _ := os.Getwd()
	return cwd
}
