// Package handler 接口集成测试（白盒 HTTP 层）。
//
// 设计说明：
//  1. 通过 handler.New(db) + 各 Register* 函数，用 httptest 把完整 Gin 路由跑起来，
//     覆盖「登录鉴权 / 审核流 / 员工管理 / 企业内容 / 上传存储」等全部 /api/* 接口。
//  2. 默认测试不依赖外部 MySQL：注入一个临时文件的 SQLite 库（纯 Go 驱动 glebarez/sqlite，
//     免 cgo），并用 GORM AutoMigrate 按模型建表。SQLite 把模型里的 JSON 列按 TEXT 存储，
//     与 MySQL JSON 列在读写字符串语义上等价，足以验证 handler 业务逻辑。
//  3. 生产契约一致性：设置 TEST_MYSQL_DSN / TEST_POSTGRES_DSN 后，TestAPIFlowMySQL /
//     TestAPIFlowPostgres 分别连真实 MySQL（应用 migrations/*.sql）与真实 PostgreSQL
//     （AutoMigrate 建表），再跑与 SQLite 完全相同的断言（runAPIFlow），三方 parity。
//  4. 鉴权中间件约定：未登录/无权限返回的是 HTTP 200 + {code:401|403}，而不是 HTTP 状态
//     码，因此本测试统一断言 body["code"]，不依赖状态码。
//  5. 存储增强的「成功分支」用 fake Presigner/Signer/CDNRefresher 覆盖（见 TestStorageEnhanceSuccess）；
//     本地驱动不支持预签名/签名的「回退分支 code:1」在 runAPIFlow 中覆盖。
//
// 运行：
//
//	cd backend && go test ./internal/handler/ -v
//	TEST_MYSQL_DSN='root:root@tcp(127.0.0.1:3306)/weichuan_test?charset=utf8mb4&parseTime=true' go test ./internal/handler/ -run TestAPIFlowMySQL -v
//	TEST_POSTGRES_DSN='host=127.0.0.1 port=5432 user=postgres password=pw dbname=weichuan_test sslmode=disable' go test ./internal/handler/ -run TestAPIFlowPostgres -v
package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/license"
	"weichuan/internal/migrate"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/setting"
	"weichuan/internal/storage"
	"weichuan/internal/storageprofile"
	"weichuan/internal/urlprobe"
	"weichuan/internal/wechat"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// testClient 对引擎发起一次 HTTP 调用并解析 JSON 响应体。
// 带 cookie jar：累积服务端 Set-Cookie（浏览器式），并记录最近一次响应的 Set-Cookie 供断言。
type testClient struct {
	r              *gin.Engine
	t              *testing.T
	cookies        map[string]string // cookie jar
	lastSetCookies []*http.Cookie    // 最近一次响应的 Set-Cookie
}

func newTestClient(r *gin.Engine, t *testing.T) *testClient {
	return &testClient{r: r, t: t, cookies: map[string]string{}}
}

// trackAnonVisitor / trackAnonSession 是埋点必填维度的合法测试值。
// 只测其它校验分支的用例经 trackDo 自动补齐，避免把「缺字段被拒」误当成别的错误。
const (
	trackAnonVisitor = "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
	trackAnonSession = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
)

func trackDo(c *testClient, fields map[string]interface{}, token string) (int, map[string]interface{}) {
	payload := map[string]interface{}{
		"visitor":   trackAnonVisitor,
		"sessionId": trackAnonSession,
	}
	for k, v := range fields {
		payload[k] = v
	}
	return c.do("POST", "/api/stat/track", payload, token)
}

// wxacodeDrop 清掉某个 staffId 的**全部**小程序码缓存条目（普通码 + 海报码）。
//
// 缓存是进程级全局 map，用例前后必须各自清干净；而缓存键是 staffId + 后缀，
// 按裸 staffId 删（delete(wxacodeCache, id)）已经删不到了——键类型都变了。
// 集中成一个 helper，是为了以后再加一种码（后缀多一个值）时只改这一处。
func wxacodeDrop(staffID int64) {
	wxacodeMu.Lock()
	defer wxacodeMu.Unlock()
	for _, suffix := range []string{"", "_poster"} {
		delete(wxacodeCache, wxacodeCacheKey(staffID, suffix))
	}
}

// wxacodeCompanyDrop 清掉某企业码的缓存条目，避免用例之间串扰。
func wxacodeCompanyDrop(companyID int64) {
	wxacodeMu.Lock()
	defer wxacodeMu.Unlock()
	delete(wxacodeCache, wxacodeCompanyCacheKey(companyID))
}

// do  Bearer 头鉴权调用（token 为空则不带头，也不带 cookie）。
func (c *testClient) do(method, path string, body interface{}, token string) (int, map[string]interface{}) {
	return c.doRaw(method, path, body, token, "")
}

// doWithCookie 携带 jar 中的 cookie（模拟浏览器自动携带），不发送 Bearer——用于验证 Cookie 鉴权路径。
func (c *testClient) doWithCookie(method, path string, body interface{}) (int, map[string]interface{}) {
	var pairs []string
	for k, v := range c.cookies {
		pairs = append(pairs, k+"="+v)
	}
	return c.doRaw(method, path, body, "", strings.Join(pairs, "; "))
}

func (c *testClient) doRaw(method, path string, body interface{}, token, cookieHeader string) (int, map[string]interface{}) {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		require.NoError(c.t, err)
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if cookieHeader != "" {
		req.Header.Set("Cookie", cookieHeader)
	}
	w := httptest.NewRecorder()
	c.r.ServeHTTP(w, req)

	// 累积 cookie：MaxAge<0 表示删除（浏览器行为）
	c.lastSetCookies = w.Result().Cookies()
	for _, ck := range c.lastSetCookies {
		if ck.MaxAge < 0 {
			delete(c.cookies, ck.Name)
		} else {
			c.cookies[ck.Name] = ck.Value
		}
	}

	var m map[string]interface{}
	if w.Body.Len() > 0 {
		require.NoError(c.t, json.Unmarshal(w.Body.Bytes(), &m))
	}
	return w.Code, m
}

// buildEngine 用给定的 db / 配置 / 存储实现装配与生产 main.go 等价的路由。
// 把「建库」与「装配」分离，便于 SQLite（AutoMigrate）与 MySQL（migrations SQL）复用同一套断言。
func buildEngine(t *testing.T, db *gorm.DB, cfg config.Config, up storage.Uploader, refresher storage.CDNRefresher, resolverOverride ...storage.Resolver) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)

	t.Setenv("JWT_KEY", cfg.JWTKey)

	SeedAdmin(db, cfg) // 首启 seed 初始超管

	// 按租户解析授权的库连接（与 cmd/server、cmd/devserver 的启动序列一致）。
	// 不注入的话 ResolveFor 永远回退全局 Current()，于是「企业管理员看到自己的到期日」
	// 这类按租户的逻辑在测试里根本走不到——测试通过而线上走的是另一条分支。
	license.SetTenantDB(db)

	// 系统设置：seed 缺省值 + 载入内存缓存（测试依赖公开/后台设置接口）
	require.NoError(t, setting.Init(db))

	r := New(db)
	RegisterAuth(r, db, cfg)
	RegisterApply(r, db, cfg)
	RegisterSubscribe(r, db, cfg) // 订阅消息：模板 ID 下发（审核结果通知）
	RegisterStatsExport(r, db)    // 统计 CSV 导出（与 /api/admin/stats 同口径）
	RegisterStatsDetail(r, db)    // 埋点明细列表（聚合的下钻）
	RegisterLeads(r, db, cfg)     // 访客线索闭环（公开留资 / 撤回 + 后台跟进 + 转化分析）
	RegisterContent(r, db, cfg)
	RegisterMPEntry(r, db)        // 小程序「默认进入」：名片墙 / 指定员工名片
	RegisterCompanyLicense(r, db) // 按企业查看/设置授权（B4：试用转正 / 延期 / 改席位）
	RegisterStorageQuota(r, db)   // 按租户存储用量与配额（B3）
	RegisterCompanyWXApp(r, db)
	RegisterIndustryDashboard(r, db) // 平台跨企业行业看板（只读）
	RegisterPlatformOverview(r, db)  // 平台超管跨企业运营看板（只读）
	RegisterStylePresets(r, db)      // 风格系统 v2 预设清单（只读合同层，第 0 期）
	RegisterFields(r, db)            // P2 自定义字段：定义 CRUD + 企业/员工值读写
	profiles := storageprofile.NewWithLocal(db, cfg.UploadDir)
	// 测试里关掉指纹节流：用例常常「建完档案立刻发请求断言」，
	// 生产默认的 700ms 节流会让它读到建档案之前的快照。
	profiles.SetFingerprintTTL(0)
	profiles.SetPlatform(up, cfg.StorageDriver)
	SetProfileOriginResolver(profiles.OriginFor)
	SetProfileOriginDiag(profiles.Diagnose)
	SetProfileOwnerResolver(profiles.OwnerOf)
	RegisterStorageProfiles(r, db, profiles)
	RegisterStorageMigration(r, db, profiles)
	RegisterMPRelease(r, db, cfg) // 小程序版本发布（代租户提审 / 发布 / 撤回）
	RegisterAdmins(r, db)         // 平台超管账号管理（列表 / 新增 / 改用户名 / 重置密码 / 删除）
	RegisterAuditLogs(r, db)      // 操作审计日志（只读查询）
	RegisterBackup(r, db, cfg)    // 备份与恢复面板（状态 / 立即备份 / 下载）
	RegisterLicenseView(r, db)    // 授权到期视图（企业管理员看自己 / 平台超管看汇总）
	RegisterURLProbe(r, db)       // 后台「测试地址」：进 runAPIFlow 才会被 SQLite/MySQL parity 覆盖
	// 海报个性化设置：GET/PUT /api/employee/poster-prefs + 公开快照 GET /api/poster-prefs。
	// 原先这里没注册（只在两个 cmd/main.go 里注册），于是任何带 DB 的海报接口测试
	// 都会拿到 gin 的 404 纯文本——JSON 解析报 "invalid character 'p' after top-level
	// value"（"404 page not found" 里的 p），看不出是路由缺失。
	RegisterPoster(r, db)
	RegisterStaffStyle(r, db)          // 员工端名片样式有限自助：GET/PUT /api/employee/style(-options)（0096）
	RegisterStaffStyleAdmin(r, db)     // 管理员侧员工样式覆盖：GET/DELETE /api/admin/staff-style/overrides
	RegisterPosterTemplateAdmin(r, db) // 企业海报模板：GET/PUT/DELETE /api/admin/poster-template
	RegisterPosterFont(r, "../..")     // 海报楷体/仿宋动态字体子集：GET /api/public/poster-font-subset（cwd 为 internal/handler）
	RegisterWecomBotAdmin(r, db)       // 企业微信群机器人通知：GET/PUT/DELETE /api/admin/wecom-bot + /test
	RegisterWecomAppAdmin(r, db)       // 企微自建应用定向提醒：GET/PUT/DELETE /api/admin/wecom-app + /test
	RegisterNotifyHealthAdmin(r, db)   // 通知通道投递状态：GET /api/admin/notify/health
	RegisterNotifyPreference(r, db)    // 本人提醒偏好：GET/PUT /api/me/notify-preference

	// 静态托管需要目录存在
	require.NoError(t, os.MkdirAll(cfg.UploadDir, 0755))
	r.Static("/uploads", cfg.UploadDir)
	// 与生产同一套解析：平台实例由 SetPlatform 注入，租户桶只看档案绑定。
	// 没有绑定档案的租户自动回落到 up，所以既有断言（都用本地存储）一行不用改。
	var effective storage.Resolver = profiles
	if len(resolverOverride) > 0 && resolverOverride[0] != nil {
		effective = resolverOverride[0]
	}
	effectiveCDN := storageprofile.NewDynamicCDN(refresher, profiles)
	// 开通企业 / 行业包（绑包 / 换包 / 升级）会用 effective.Platform() 复制分类默认封面，
	// 必须与 RegisterAssets 等装配同源传 effective，不能传裸 up。
	RegisterCompanies(r, db, effective, effectiveCDN)
	RegisterCompanyRegister(r, db, cfg, effective, effectiveCDN) // 企业自助注册（公开提交 + 平台审核）
	RegisterIndustryPacks(r, db, effective, effectiveCDN)        // 行业包：清单 / 详情 / 某企业当前包 / 绑包 / 换包 / 升级
	RegisterUpload(r, db, cfg, effective, effectiveCDN)
	RegisterStorage(r, db, effective, effectiveCDN, cfg)
	RegisterAssets(r, db, effective, effectiveCDN) // 常用素材库（内嵌 Lucide 图标 + 通用封面/LOGO）
	RegisterWechat(r, db, cfg, effective, effectiveCDN)
	RegisterMediaCheck(r, db, cfg, effective, effectiveCDN) // 图片内容安全：消息推送回调 / 记录列表 / 一键下架
	RegisterSettings(r, db, cfg)                            // 系统设置：GET/PUT /api/admin/settings + GET /api/public/settings
	// 前端报错上报是无鉴权公开端点，两个 cmd/main.go 都注册了。原先这里漏了，
	// 于是 buildEngine 声称「与生产等价」却根本没有 /api/client-error：
	// 集成测试里该路径只会拿到 gin 的 404 纯文本。补进来才能进 SQLite/MySQL parity。
	RegisterClientError(r)

	// setup 的两个端点与两个 cmd/main.go 的「已配置」分支等价：前端 main.ts 启动
	// 必探 /api/setup/status，404 被当成「已配置」吞掉；测试引擎原先没挂，
	// 于是这个探测在集成测试里永远走不到，和 buildEngine「与生产等价」的承诺冲突。
	// 不能直接调 setup.RegisterStatus：setup 包 import 了 handler（install.go 的
	// SeedAdmin），反向 import 会成环。这里按生产返回结构内联等价端点；生产的真实
	// 实现由 cmd/*/main.go 调用 setup 注册，并由 TestDevRoutesMatchProduction 守护。
	// 只挂状态与别名，不挂安装写接口——那属于未配置分支，两个 main 也不挂。
	r.GET("/api/setup/status", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"configured": true}})
	})
	r.GET("/setup", func(c *gin.Context) { c.Redirect(http.StatusFound, "/") })

	return r
}

// seedDefaultCompany 是 SQLite 与 MySQL parity **共用**的 1 号租户种子。
// 公开接口的缺省落点、以及所有 companyId=1 的后台断言都依赖它存在。
// 必须两侧都调：只在 SQLite 侧建的话，parity 会以「company 记录不存在」的形式
// 大面积假失败——CI 的 MySQL job 长期 skipped，这个缺口一直没人看见（2026-11-09 修）。
func seedDefaultCompany(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.Create(&model.Company{
		ID: 1, Name: "廊坊市朗汇机电设备有限公司", ShortName: "朗汇机电",
		Status: "enabled", LoginCode: "langhui",
	}).Error)
	// PostgreSQL 显式写入 id=1 不会推进序列（MySQL / SQLite 会）：后续经接口
	// 新建企业时会撞 company_pkey。测试里同步一次序列，让三方行为一致。
	// 只在 PG 上执行：其他驱动的 pg_get_serial_sequence 不存在。
	if db.Dialector.Name() == "postgres" {
		require.NoError(t, db.Exec(
			"SELECT setval(pg_get_serial_sequence('company', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM company), 1))",
		).Error)
	}
}

// setupSQLiteEngine 创建临时 SQLite 库 + AutoMigrate + 本地存储，返回引擎。
func setupSQLiteEngine(t *testing.T, mutate ...func(*config.Config)) *gin.Engine {
	t.Helper()
	r, _ := setupSQLiteEngineWithDB(t, mutate...)
	return r
}

// setupSQLiteEngineWithDB 与 setupSQLiteEngine 等价，但把 db 一起交还调用方。
// 资源引用回归用例要分别断言「出参已还原 /uploads/」与「库里仍是裸键」，
// 只有同时拿到引擎和 db 才能钉死这条边界，避免哪天有人图省事把解析值写回库。
func setupSQLiteEngineWithDB(t *testing.T, mutate ...func(*config.Config)) (*gin.Engine, *gorm.DB) {
	t.Helper()

	tmpDB, err := os.CreateTemp("", "weichuan-test-*.db")
	require.NoError(t, err)
	dbPath := tmpDB.Name()
	require.NoError(t, tmpDB.Close())
	t.Cleanup(func() { os.Remove(dbPath) })

	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(model.All()...))
	seedDefaultCompany(t, db)

	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://127.0.0.1:8080/uploads",
		StorageDriver: "local",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
	}
	// 个别用例要改配置（如打开腾讯视频档）：变参传入，其余用例不受影响
	for _, m := range mutate {
		m(&cfg)
	}
	up := &storage.LocalUploader{
		Dir:      cfg.UploadDir,
		BaseURL:  cfg.UploadBaseURL,
		MaxBytes: 10 * 1024 * 1024,
		AllowExt: storage.DefaultAllowExt,
	}
	var refresher storage.CDNRefresher
	return buildEngine(t, db, cfg, up, refresher), db
}

// loginAdmin 用 seed 的超管登录并返回 access 令牌值。
// PC 后台改为 Cookie 鉴权后，token 不再出现在响应体，而从 Set-Cookie 的 access_token 取。
func loginAdmin(t *testing.T, c *testClient) string {
	_, body := c.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, body["code"])
	tok := c.cookies["access_token"]
	require.NotEmpty(t, tok)
	return tok
}

// runAPIFlow 是 SQLite 与 MySQL parity 共用的核心断言集合。
func runAPIFlow(t *testing.T, c *testClient, adminToken string) {
	r := c.r

	// ===== 1. 公开接口（无需登录） =====
	t.Run("公开接口", func(t *testing.T) {
		code, body := c.do("GET", "/api/achievements", nil, "")
		require.Equal(t, 200, code)
		require.EqualValues(t, 0, body["code"])

		// 尚不存在的员工 → code:1
		_, body = c.do("GET", "/api/card?staffId=1", nil, "")
		require.EqualValues(t, 1, body["code"])

		// 提交开通申请 → code:0
		_, body = c.do("POST", "/api/apply/open", map[string]interface{}{
			"name": "张三", "phone": "13800000001", "email": "z@a.com", "title": "工程师",
		}, "")
		require.EqualValues(t, 0, body["code"])

		// 埋点：参数缺失 → code:1；员工不存在 → code:1（进水口校验，见 stat.go）
		_, body = trackDo(c, map[string]interface{}{"staffId": 1}, "")
		require.EqualValues(t, 1, body["code"])
		_, body = trackDo(c, map[string]interface{}{
			"staffId": 99999, "eventType": "visit",
		}, "")
		require.EqualValues(t, 1, body["code"], "不存在的员工不应计入统计")
		// 非法事件类型 → code:1（白名单外的值不进库）
		_, body = trackDo(c, map[string]interface{}{
			"staffId": 99999, "eventType": "hack",
		}, "")
		require.EqualValues(t, 1, body["code"])

		// 前端报错上报：无鉴权公开端点。buildEngine 漏注册时这里拿到的是 gin 的
		// 404 纯文本，JSON 解包会红在「看不出是路由缺失」的地方；补进 runAPIFlow
		// 才能让 SQLite 与 MySQL parity 都真正覆盖这条装配。
		code, body = c.do("POST", "/api/client-error", map[string]interface{}{
			"message": "parity smoke", "level": "error", "requestId": "parity-flow",
		}, "")
		require.Equal(t, 200, code)
		require.EqualValues(t, 0, body["code"])
	})

	// ===== 2. 超管登录与鉴权 =====
	t.Run("超管登录与鉴权", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/login", map[string]interface{}{
			"username": "admin", "password": "admin123456",
		}, "")
		require.EqualValues(t, 0, body["code"])
		require.Empty(t, body["token"])                // token 不再入响应体
		require.NotEmpty(t, c.cookies["access_token"]) // 改为下发 httpOnly Cookie

		// 错误密码 → code:1
		_, body = c.do("POST", "/api/admin/login", map[string]interface{}{
			"username": "admin", "password": "wrong",
		}, "")
		require.EqualValues(t, 1, body["code"])

		// 缺 token → code:401（HTTP 仍为 200）
		code, body := c.do("GET", "/api/admin/employees", nil, "")
		require.Equal(t, 200, code)
		require.EqualValues(t, 401, body["code"])

		// 非法 token → code:401
		_, body = c.do("GET", "/api/admin/employees", nil, "not.a.valid.token")
		require.EqualValues(t, 401, body["code"])
	})

	// ===== 3. 开通申请审核流（通过→自动建员工） =====
	var openApplyID int64
	var newStaffID int64
	t.Run("开通申请审核流", func(t *testing.T) {
		_, body := c.do("GET", "/api/admin/apply/open", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		list := body["data"].([]interface{})
		require.GreaterOrEqual(t, len(list), 1)
		openApplyID = int64(list[0].(map[string]interface{})["id"].(float64))

		_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", openApplyID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.NotEmpty(t, body["initialPassword"])
		require.NotEmpty(t, body["staffId"])
		newStaffID = int64(body["staffId"].(float64))

		// 员工已存在，此时上报才应被接受（后面统计汇总断言依赖这条 visit）。
		// 访客洞察的聚合子查询必须三方同形（MySQL / PG / SQLite）。
		_, body = trackDo(c, map[string]interface{}{
			"staffId": newStaffID, "eventType": "visit",
			"visitor":   "11111111-2222-4333-8444-555555555555",
			"sessionId": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
		}, "")
		require.EqualValues(t, 0, body["code"])

		// 重复审核已处理的申请 → code:1
		_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", openApplyID), nil, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 驳回接口对已是 approved 的记录同样返回 code:1
		_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/reject", openApplyID),
			map[string]interface{}{"reason": "x"}, adminToken)
		require.EqualValues(t, 1, body["code"])
	})

	// ===== 4. 员工管理 + 员工端自服务 =====
	t.Run("员工管理与员工端", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
			"name": "李四", "phone": "13900000002", "email": "l@a.com", "title": "销售",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		empID := int64(body["staffId"].(float64))
		require.NotEmpty(t, body["initialPassword"])

		// 创建即落库职位（曾疑「创建员工不保存职位」）：列表回读断言
		_, body = c.do("GET", "/api/admin/employees", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		var created bool
		for _, it := range body["data"].([]interface{}) {
			m := it.(map[string]interface{})
			if int64(m["staffId"].(float64)) != empID {
				continue
			}
			created = true
			require.Equal(t, "销售", m["title"])
			require.Equal(t, "l@a.com", m["email"])
		}
		require.True(t, created, "新建员工应出现在列表中")

		_, body = c.do("GET", "/api/admin/employees", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 超管编辑员工资料（即时生效，不经员工端审核流）——含座机、手机 2 字段
		_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d", empID), map[string]interface{}{
			"name": "李四四", "title": "高级销售", "phone": "13900000002",
			"phone2": "13900000022", "landline": "021-12345678", "email": "l4@a.com", "avatar": "http://x/a.png",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("GET", "/api/admin/employees", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		var found bool
		for _, it := range body["data"].([]interface{}) {
			m := it.(map[string]interface{})
			if int64(m["staffId"].(float64)) != empID {
				continue
			}
			found = true
			require.Equal(t, "李四四", m["name"])
			require.Equal(t, "高级销售", m["title"])
			require.Equal(t, "13900000022", m["phone2"])
			require.Equal(t, "021-12345678", m["landline"])
			require.Equal(t, "l4@a.com", m["email"])
		}
		require.True(t, found, "编辑后的员工应仍在列表中")

		// 手机 2 也要能被搜索命中（服务端关键字范围含 phone2）
		_, body = c.do("GET", "/api/admin/employees?keyword=13900000022", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		var hit2 bool
		for _, it := range body["data"].([]interface{}) {
			m := it.(map[string]interface{})
			if int64(m["staffId"].(float64)) == empID {
				hit2 = true
			}
		}
		require.True(t, hit2, "按手机 2 搜索应能查到该员工")

		// 编辑不存在的员工 / 姓名为空 → code:1
		_, body = c.do("PUT", "/api/admin/employees/999999", map[string]interface{}{
			"name": "x", "phone": "1",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d", empID), map[string]interface{}{
			"name": "", "phone": "13900000002",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 重置密码 → 返回新初始密码（覆盖创建时的初始密码，登录须用此值）
		_, body = c.do("POST", fmt.Sprintf("/api/admin/employees/%d/reset-password", empID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.NotEmpty(t, body["initialPassword"])
		resetPwd := body["initialPassword"].(string)

		// 禁用 / 启用
		_, body = c.do("POST", fmt.Sprintf("/api/admin/employees/%d/disable", empID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("POST", fmt.Sprintf("/api/admin/employees/%d/enable", empID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 全局名片统计：汇总 + 按员工 + 按天趋势（审核通过后上报过一次 visit）
		_, body = c.do("GET", "/api/admin/stats", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		stats := body["data"].(map[string]interface{})
		summary := stats["summary"].(map[string]interface{})
		require.GreaterOrEqual(t, int(summary["visit"].(float64)), 1)
		byStaff := stats["byStaff"].([]interface{})
		require.GreaterOrEqual(t, len(byStaff), 1)
		// 按员工列表须含 staffId/name 与三个计数，且总数与汇总一致
		var sumVisit int64
		for _, it := range byStaff {
			m := it.(map[string]interface{})
			require.Contains(t, m, "staffId")
			require.Contains(t, m, "name")
			sumVisit += int64(m["visit"].(float64))
		}
		require.EqualValues(t, summary["visit"], sumVisit)
		// 访客洞察：与次数口径同源但独立聚合，三方言都走同一套子查询形态。
		insight := stats["insight"].(map[string]interface{})
		require.EqualValues(t, 1, insight["uniqueVisitors"])
		require.EqualValues(t, 0, insight["returnVisitors"])
		funnel := insight["funnel"].(map[string]interface{})
		require.EqualValues(t, 1, funnel["visitSessions"])
		require.EqualValues(t, 0, funnel["contentSessions"])
		require.EqualValues(t, 0, funnel["actionSessions"])
		// 趋势按天升序，且至少包含今天（上面那条 visit 落在今天）
		trend := stats["trend"].([]interface{})
		require.GreaterOrEqual(t, len(trend), 1)
		last := trend[len(trend)-1].(map[string]interface{})
		require.Equal(t, time.Now().Format("2006-01-02"), last["date"])

		// 日期范围：只要今天 → 至少含上面那条 visit（MySQL 的 stat_date 是 DATE 列，
		// 字符串范围条件 + 扫进 string 字段的行为必须与 SQLite 一致，故进 parity 流）
		today := time.Now().Format("2006-01-02")
		_, body = c.do("GET", "/api/admin/stats?from="+today+"&to="+today, nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.GreaterOrEqual(t, int(body["data"].(map[string]interface{})["summary"].(map[string]interface{})["visit"].(float64)), 1)

		// 坏日期参数 → code:1（而不是静默按全部时间查）
		_, body = c.do("GET", "/api/admin/stats?from=2026-02-31", nil, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 埋点明细（汇总的下钻）：MySQL 上必须与 SQLite 同形——
		// ① stat_date 经 CAST 归一回 YYYY-MM-DD（DATE 列直扫会变成 RFC3339，
		//    2026-10-23 parity 首跑抓过，故这里守门）；
		// ② JOIN 带姓名 + 分页信封 {data,total,page,size} 形状一致
		_, body = c.do("GET", "/api/admin/stats/detail?from="+today+"&to="+today, nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.GreaterOrEqual(t, int(body["total"].(float64)), 1)
		detail := body["data"].([]interface{})
		first := detail[0].(map[string]interface{})
		require.Regexp(t, `^\d{4}-\d{2}-\d{2}$`, first["statDate"].(string))
		require.Regexp(t, `^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$`, first["createdAt"].(string))
		require.NotEmpty(t, first["name"], "JOIN 应带出员工姓名")

		// 按员工筛选：只放行该员工的事件
		_, body = c.do("GET", "/api/admin/stats/detail?staffId="+
			strconv.FormatInt(newStaffID, 10)+"&from="+today+"&to="+today, nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		for _, it := range body["data"].([]interface{}) {
			require.EqualValues(t, newStaffID, it.(map[string]interface{})["staffId"])
		}

		// 坏筛选参数 → code:1（白名单外事件类型 / 非数字 staffId）
		_, body = c.do("GET", "/api/admin/stats/detail?eventType=hack", nil, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/admin/stats/detail?staffId=abc", nil, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 员工登录（用重置后的密码）
		_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
			"phone": "13900000002", "password": resetPwd,
		}, "")
		require.EqualValues(t, 0, body["code"])
		empToken := body["token"].(string)

		// 员工本人名片 + 统计
		_, body = c.do("GET", "/api/employee/me", nil, empToken)
		require.EqualValues(t, 0, body["code"])
		// 新接口进 parity：未绑微信时开启提醒应被业务拒绝（code=1），
		// 路由若漏注册会拿到 404 纯文本——那就红在解包处，看不出是路由缺失。
		// 用独立变量，避免覆盖上面 /api/employee/me 的 body（后面还要断言 companyName）。
		_, notifyBody := c.do("POST", "/api/employee/lead-notify", map[string]interface{}{
			"accepted": true,
		}, empToken)
		require.EqualValues(t, 1, notifyBody["code"])
		require.Contains(t, notifyBody["msg"], "绑定微信")
		// 根级下发所属企业名称（小程序「个人信息」页展示「所属企业」用）：员工建在 1 号朗汇租户
		require.Equal(t, "廊坊市朗汇机电设备有限公司", body["companyName"])
		require.Equal(t, "朗汇机电", body["companyShortName"])
		_, body = c.do("GET", "/api/employee/me/stat", nil, empToken)
		require.EqualValues(t, 0, body["code"])
		// 员工端也下发同形状 insight，但只算本人：上面那条 visit
		// 属于另一位员工（张三），李四这里必须全是 0，不能串到别人的访客数据。
		empInsight := body["data"].(map[string]interface{})["insight"].(map[string]interface{})
		require.EqualValues(t, 0, empInsight["uniqueVisitors"])
		require.EqualValues(t, 0, empInsight["returnVisitors"])
		empFunnel := empInsight["funnel"].(map[string]interface{})
		require.EqualValues(t, 0, empFunnel["visitSessions"])
		require.EqualValues(t, 0, empFunnel["contentSessions"])
		require.EqualValues(t, 0, empFunnel["actionSessions"])

		// 权限越界：员工 token 调超管接口 → code:403（读与写都拦）
		_, body = c.do("GET", "/api/admin/employees", nil, empToken)
		require.EqualValues(t, 403, body["code"])
		_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d", empID), map[string]interface{}{
			"name": "越权改", "phone": "000",
		}, empToken)
		require.EqualValues(t, 403, body["code"])

		// 员工提交名片修改申请（含座机与手机 2，审核通过后应落到员工资料上）
		_, body = c.do("PUT", "/api/employee/me", map[string]interface{}{
			"title": "高级销售", "landline": "021-87654321", "phone2": "13900000222",
		}, empToken)
		require.EqualValues(t, 0, body["code"])

		// 有待审申请时 /api/employee/me 根级返回 pendingModify=true（编辑页「审核中」标签用）
		_, body = c.do("GET", "/api/employee/me", nil, empToken)
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, true, body["pendingModify"])

		// 超管审核名片修改
		_, body = c.do("GET", "/api/admin/apply/modify", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		mods := body["data"].([]interface{})
		require.GreaterOrEqual(t, len(mods), 1)
		modID := int64(mods[0].(map[string]interface{})["id"].(float64))
		_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/modify/%d/approve", modID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 审核处理后 pendingModify 回落 false
		_, body = c.do("GET", "/api/employee/me", nil, empToken)
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, false, body["pendingModify"])

		// 审核通过后快照生效：title / landline / phone2 都写到员工资料
		_, body = c.do("GET", "/api/admin/employees", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		for _, it := range body["data"].([]interface{}) {
			m := it.(map[string]interface{})
			if int64(m["staffId"].(float64)) != empID {
				continue
			}
			require.Equal(t, "高级销售", m["title"])
			require.Equal(t, "021-87654321", m["landline"])
			require.Equal(t, "13900000222", m["phone2"])
		}
	})

	// ===== 5. 分类与项目强校验（防止孤立数据 / 锁定保护） =====
	t.Run("分类与项目强校验", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/categories", map[string]interface{}{
			"name": "测试分类", "icon": "p/ic.png", "sort": 10, "isLocked": false,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		catID := int64(body["data"].(map[string]interface{})["id"].(float64))

		// 在该分类下建项目
		_, body = c.do("POST", "/api/admin/projects", map[string]interface{}{
			"categoryId": catID, "name": "案例A", "summary": "s", "detail": "d",
			"album": []string{"p/u1.png"}, "isHomeFeatured": false, "enabled": true, "sort": 1,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 公开列表接口回填 categoryName（跳转页文档 §4：免前端二次查询）
		_, pubBody := c.do("GET", fmt.Sprintf("/api/projects?categoryId=%d", catID), nil, "")
		require.EqualValues(t, 0, pubBody["code"])
		pubList := pubBody["data"].([]interface{})
		require.NotEmpty(t, pubList)
		pubItem := pubList[0].(map[string]interface{})
		require.Equal(t, "测试分类", pubItem["categoryName"])
		pubID := int64(pubItem["id"].(float64))

		// 公开详情接口含 categoryName + updatedAt（跳转页文档 §2.2）
		_, pubBody = c.do("GET", fmt.Sprintf("/api/projects/%d", pubID), nil, "")
		require.EqualValues(t, 0, pubBody["code"])
		pubDetail := pubBody["data"].(map[string]interface{})
		require.Equal(t, "测试分类", pubDetail["categoryName"])
		require.Contains(t, pubDetail, "updatedAt")
		require.NotEmpty(t, pubDetail["updatedAt"])

		// 分类下有项目 → 删除失败 code:1
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/categories/%d", catID), nil, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "项目")

		// 建一个锁定分类 → 删除失败 code:1（锁定保护）
		_, body = c.do("POST", "/api/admin/categories", map[string]interface{}{
			"name": "锁定分类", "isLocked": true,
		}, adminToken)
		lockID := int64(body["data"].(map[string]interface{})["id"].(float64))
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/categories/%d", lockID), nil, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "锁定")

		// 清理：先删项目，再删分类（此时无项目且非锁定）→ 成功
		_, body = c.do("GET", fmt.Sprintf("/api/admin/projects?categoryId=%d", catID), nil, adminToken)
		proj := body["data"].([]interface{})[0].(map[string]interface{})
		projID := int64(proj["id"].(float64))
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/projects/%d", projID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/categories/%d", catID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
	})

	// ===== 6. 业务服务 CRUD =====
	t.Run("业务服务 CRUD", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/services", map[string]interface{}{
			"title": "机电维保", "content": "<p>test</p>", "sort": 1,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		sid := int64(body["data"].(map[string]interface{})["id"].(float64))

		_, body = c.do("PUT", fmt.Sprintf("/api/admin/services/%d", sid), map[string]interface{}{
			"title": "机电维保2", "content": "<p>x</p>", "sort": 2,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 公开详情含 updatedAt（跳转页文档 §3.2）
		_, body = c.do("GET", fmt.Sprintf("/api/services/%d", sid), nil, "")
		require.EqualValues(t, 0, body["code"])
		require.Contains(t, body["data"].(map[string]interface{}), "updatedAt")

		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/services/%d", sid), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
	})

	// ===== 6.5 内容浏览埋点与 TOP 榜 =====
	// parity 重点：target_id 落库值、按 target 聚合 + LEFT JOIN 对象名
	// （COALESCE 回落「已删除」）、明细 targetId 筛选——这几种 SQL 形状
	// 在 MySQL 8.0 与 SQLite 上必须同结果，故进共用流（migrations/0021）。
	t.Run("内容浏览埋点与TOP榜", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/categories", map[string]interface{}{
			"name": "意向分类", "icon": "p/ic.png", "sort": 20, "isLocked": false,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		catID := int64(body["data"].(map[string]interface{})["id"].(float64))

		_, body = c.do("POST", "/api/admin/projects", map[string]interface{}{
			"categoryId": catID, "name": "意向案例", "summary": "s", "detail": "d",
			"album": []string{}, "isHomeFeatured": false, "enabled": true, "sort": 1,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		projID := int64(body["data"].(map[string]interface{})["id"].(float64))

		_, body = c.do("POST", "/api/admin/services", map[string]interface{}{
			"title": "意向服务", "content": "<p>t</p>", "sort": 5,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		svcID := int64(body["data"].(map[string]interface{})["id"].(float64))

		// 进水口：project_view 必须带合法 targetId（该值直接进 TOP 榜的 JOIN）
		_, body = trackDo(c, map[string]interface{}{
			"staffId": newStaffID, "eventType": "project_view",
		}, "")
		require.EqualValues(t, 1, body["code"])
		_, body = trackDo(c, map[string]interface{}{
			"staffId": newStaffID, "eventType": "project_view", "targetId": 999999,
		}, "")
		require.EqualValues(t, 1, body["code"])

		// 五类意向事件（project_view 两条同 target，share 带案例 id）
		for _, ev := range []map[string]interface{}{
			{"staffId": newStaffID, "eventType": "project_view", "targetId": projID},
			{"staffId": newStaffID, "eventType": "project_view", "targetId": projID},
			{"staffId": newStaffID, "eventType": "service_view", "targetId": svcID},
			{"staffId": newStaffID, "eventType": "video_play"},
			{"staffId": newStaffID, "eventType": "share", "targetId": projID},
			{"staffId": newStaffID, "eventType": "poster_save"},
		} {
			_, body = trackDo(c, ev, "")
			require.EqualValues(t, 0, body["code"])
		}

		// 汇总：意向五计数（别名 snake_case，Scan 才收得到——见 statRowsByStaff 注释）
		_, body = c.do("GET", "/api/admin/stats", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		sum := body["data"].(map[string]interface{})["summary"].(map[string]interface{})
		require.EqualValues(t, 2, sum["projectView"])
		require.EqualValues(t, 1, sum["serviceView"])
		require.EqualValues(t, 1, sum["videoPlay"])
		require.EqualValues(t, 1, sum["share"])
		require.EqualValues(t, 1, sum["posterSave"])

		// 趋势行同样带意向计数：新加的 5 个 SUM(CASE) 别名必须 snake_case 才扫得进来，
		// 写成驼峰会**静默恒 0**（不报错），parity 是唯一能稳定抓到它的地方
		tr := body["data"].(map[string]interface{})["trend"].([]interface{})
		require.NotEmpty(t, tr)
		lastDay := tr[len(tr)-1].(map[string]interface{})
		require.Equal(t, time.Now().Format("2006-01-02"), lastDay["date"])
		require.EqualValues(t, 2, lastDay["projectView"])
		require.EqualValues(t, 1, lastDay["serviceView"])
		require.EqualValues(t, 1, lastDay["videoPlay"])
		require.EqualValues(t, 1, lastDay["share"])
		require.EqualValues(t, 1, lastDay["posterSave"])

		// TOP 榜：LEFT JOIN + COALESCE 取对象名（服务取 title 列）
		top := body["data"].(map[string]interface{})["topProjects"].([]interface{})
		require.NotEmpty(t, top)
		require.Equal(t, "意向案例", top[0].(map[string]interface{})["name"])
		require.EqualValues(t, 2, top[0].(map[string]interface{})["count"])
		topSvc := body["data"].(map[string]interface{})["topServices"].([]interface{})
		require.NotEmpty(t, topSvc)
		require.Equal(t, "意向服务", topSvc[0].(map[string]interface{})["name"])
		require.EqualValues(t, 1, topSvc[0].(map[string]interface{})["count"])

		// 明细下钻：targetId 筛选 + 对象名列
		_, body = c.do("GET", fmt.Sprintf("/api/admin/stats/detail?eventType=project_view&targetId=%d", projID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.EqualValues(t, 2, body["total"])
		for _, it := range body["data"].([]interface{}) {
			m := it.(map[string]interface{})
			require.EqualValues(t, projID, m["targetId"])
			require.Equal(t, "意向案例", m["targetName"])
		}
		_, body = c.do("GET", "/api/admin/stats/detail?targetId=abc", nil, adminToken)
		require.EqualValues(t, 1, body["code"])

		// ===== 2.5 来源分布 + 裂变榜（迁移 0022，parity 重点）=====
		// 新建一名员工专供来源/裂变断言，避免与上面 newStaffID 既有的
		// 1 条 unknown 来源 visit 计数耦合。这两处 SQL 形状——
		//   * sourceDist：visit 按 source 分组，CASE WHEN source='' THEN 'unknown'
		//     归一（无法识别来源也要落进 unknown，不能静默丢）；
		//   * fissionTop：visit + source='share_card' 按 staff_id LEFT JOIN
		//     employees 取名字（员工硬删除、employees 表无 deleted_at，JOIN 不能带
		//     deleted_at IS NULL，否则 MySQL 直接报「无此列」）；
		// ——只在 MySQL 8.0 上与 SQLite 有差异，故必须进共用流（让 TestAPIFlowMySQL
		// 用真 MySQL 跑同一套断言）。scan/search/poster/share_card/other 这几种来源
		// 全工程只有本员工发，故可下精确值；unknown 含 newStaffID 的那条，只断存在。
		_, body = c.do("POST", "/api/admin/employees", map[string]interface{}{
			"name": "来源员工", "phone": "13700000111", "email": "src@a.com", "title": "推广",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		srcStaffID := int64(body["staffId"].(float64))

		for _, ev := range []map[string]interface{}{
			{"staffId": srcStaffID, "eventType": "visit", "source": "scan"},
			{"staffId": srcStaffID, "eventType": "visit", "source": "scan"},
			{"staffId": srcStaffID, "eventType": "visit", "source": "search"},
			{"staffId": srcStaffID, "eventType": "visit", "source": "share_card"},
			{"staffId": srcStaffID, "eventType": "visit", "source": "share_card"},
			{"staffId": srcStaffID, "eventType": "visit", "source": "poster"},
		} {
			_, body = trackDo(c, ev, "")
			require.EqualValues(t, 0, body["code"])
		}
		// 脏值 → other；空串 → unknown（normalizeSource 在进水口生效，source 只作统计维度）
		_, body = trackDo(c, map[string]interface{}{
			"staffId": srcStaffID, "eventType": "visit", "source": "DROP TABLE",
		}, "")
		require.EqualValues(t, 0, body["code"])
		_, body = trackDo(c, map[string]interface{}{
			"staffId": srcStaffID, "eventType": "visit",
		}, "")
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("GET", "/api/admin/stats", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		src := body["data"].(map[string]interface{})["sourceDist"].([]interface{})
		bySrc := map[string]int64{}
		for _, it := range src {
			m := it.(map[string]interface{})
			bySrc[m["source"].(string)] = int64(m["count"].(float64))
		}
		require.EqualValues(t, 2, bySrc["scan"])
		require.EqualValues(t, 1, bySrc["search"])
		require.EqualValues(t, 2, bySrc["share_card"])
		require.EqualValues(t, 1, bySrc["poster"])
		require.EqualValues(t, 1, bySrc["other"])
		require.GreaterOrEqual(t, bySrc["unknown"], int64(1), "空串来源必须归一进 unknown")

		fis := body["data"].(map[string]interface{})["fissionTop"].([]interface{})
		require.Len(t, fis, 1, "只有 srcStaff 发了 share_card 来源的 visit")
		require.EqualValues(t, srcStaffID, fis[0].(map[string]interface{})["staffId"])
		require.Equal(t, "来源员工", fis[0].(map[string]interface{})["name"])
		require.EqualValues(t, 2, fis[0].(map[string]interface{})["count"])

		// 对象删除后：TOP 榜名字回落「已删除」但计数不减（汇总与榜单可对账）
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/projects/%d", projID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/stats", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		top = body["data"].(map[string]interface{})["topProjects"].([]interface{})
		require.NotEmpty(t, top)
		require.Equal(t, "已删除", top[0].(map[string]interface{})["name"])
		require.EqualValues(t, 2, top[0].(map[string]interface{})["count"])

		// 清理：服务与分类（项目已删）
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/services/%d", svcID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/categories/%d", catID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
	})

	// ===== 7. 企业信息与首页布局 =====
	t.Run("企业内容与布局", func(t *testing.T) {
		_, body := c.do("PUT", "/api/admin/company-info", map[string]interface{}{
			"fullName": "朗汇机电", "address": "上海", "tel": "021-1", "logo": "p/logo.png",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/company-info", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
			"introText": "简介", "videoSource": "channels", "videoChannelId": "sph_abc",
			"videoFeedId": "feed123", "videoUrl": "", "videoFallbackUrl": false, "cover": "p/cover.png",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/company-profile", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		// 视频来源能力：界面据此禁用「腾讯视频」档（默认部署未开启，必须带原因）
		_, body = c.do("GET", "/api/admin/video-capability", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"service", "achievement"},
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 顶部品牌主色浓度默认 100（原色）——存量租户升级后零突变。
		// 这段在任何 PUT 之前读，确保缺省值由 admin GET 兜底而非依赖写过配置。
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 100, body["data"].(map[string]interface{})["bgGradientStrength"])
		// 0049 三项展示配置缺省：与加配置前一致（分类不截断、精选 3 张、静态平铺）
		require.EqualValues(t, 20, body["data"].(map[string]interface{})["categoryLimit"])
		require.EqualValues(t, 3, body["data"].(map[string]interface{})["featuredCount"])
		require.Equal(t, "static", body["data"].(map[string]interface{})["featuredEffect"])
		// 0066 裁切比例缺省 none：保持原图不裁切，升版零视觉突变。
		// 这条必须钉住——若默认变成某个固定比例，所有存量租户的精选封面当天就被裁掉两边。
		require.Equal(t, "none", body["data"].(map[string]interface{})["featuredRatio"])
		// 0050 两个名称开关缺省 false：封面图里已经画了名称，再渲染一行就是重复。
		// 这条必须钉住——若默认变成 true，所有存量租户的首页会立刻多出一行重复文字。
		require.EqualValues(t, false, body["data"].(map[string]interface{})["showCategoryName"])
		require.EqualValues(t, false, body["data"].(map[string]interface{})["showFeaturedName"])
		require.EqualValues(t, false, body["data"].(map[string]interface{})["showServiceName"])
		// 0053 LOGO 两档缺省 medium / center = 加配置前写死的 150×44 + aspectFit 居中。
		// 若这里变成 small / left，所有存量租户的名片 LOGO 会在升级当天莫名变小变位。
		require.Equal(t, "medium", body["data"].(map[string]interface{})["logoSize"])
		require.Equal(t, "center", body["data"].(map[string]interface{})["logoAlign"])
		// 0079 十一项缺省：九项显示 / 不截断 / 标题空串 = 加配置前的实际行为。
		// 这几条必须钉住——哪一项缺省写成「关闭」，所有存量租户升级当天首页就会
		// 少一块内容，而且后台分不清「是我关的」还是「升级关的」。
		for _, k := range []string{
			"showCompanyNameOnCard", "showCaseButton", "showProfileBlock",
			"showServiceBlock", "showMoreCases",
			"showContactPhone", "showContactLandline", "showContactEmail", "showContactAddress",
			"showPosterCard",
		} {
			require.EqualValues(t, true, body["data"].(map[string]interface{})[k],
				"0079 / 0108 缺省必须为 true（= 加配置前这些内容就在）：%s", k)
		}
		require.EqualValues(t, 0, body["data"].(map[string]interface{})["introClamp"],
			"0079 缺省不截断 = 加配置前的全文显示")
		require.Equal(t, "", body["data"].(map[string]interface{})["leadEntryTitle"],
			"0079 缺省空串 = 端上回落「留下联系方式」")

		// 0079 写一次再读回：SQLite 走 AutoMigrate、MySQL 走 ALTER，是两条独立的
		// 建表路径，只在其中一个上能存进去不足以说明这十一列接线完整。
		// 写完立刻还原，避免影响后续用例对缺省的判断。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"showProfileBlock": false, "showPosterCard": false, "introClamp": 2, "leadEntryTitle": "聊聊项目",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		d79 := body["data"].(map[string]interface{})
		require.EqualValues(t, false, d79["showProfileBlock"], "0079 布尔列必须能存 false")
		require.EqualValues(t, false, d79["showPosterCard"], "0108 海报卡片开关必须能存 false")
		require.EqualValues(t, 2, d79["introClamp"], "0079 行数列必须能存非零值")
		require.Equal(t, "聊聊项目", d79["leadEntryTitle"], "0079 标题列必须能存中文")
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"showProfileBlock": true, "showPosterCard": true, "introClamp": 0, "leadEntryTitle": "",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "0079 还原缺省失败：%v", body)

		// 0067 展示配置版本号：新建行版本为 1；之后每次成功保存都 +1（含空保存）。
		// 版本探针 /api/home-layout/version 必须与 admin GET 同号、且显式 no-store——
		// 版本号若被 CDN 缓存就永远晚一拍，自动刷新等于失效。
		versionBefore := int64(0)
		_, body = c.do("GET", "/api/home-layout/version", nil, "")
		require.EqualValues(t, 0, body["code"])
		versionBefore = int64(body["configVersion"].(float64))
		require.GreaterOrEqual(t, versionBefore, int64(1))
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, versionBefore, int64(body["data"].(map[string]interface{})["configVersion"].(float64)))
		// 空保存（不带任何可写字段）同样递增——管理员点保存就是「我改了」的语义。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/home-layout/version", nil, "")
		require.EqualValues(t, versionBefore+1, int64(body["configVersion"].(float64)), "空保存也应递增版本号")
		// 被拒请求不得递增版本（否则端上白白刷新一次，且配置没变）。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredRatio": "3:2",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/home-layout/version", nil, "")
		require.EqualValues(t, versionBefore+1, int64(body["configVersion"].(float64)), "被拒请求不得递增版本号")

		// 首页背景：写入 → 后台读回 → 公开接口下发
		bgKey := "p/library/bg-deepspace.jpg"
		bgURL := "/uploads/" + bgKey
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"service", "achievement"}, "bgImage": bgKey, "bgMask": 40,
			"bgGradientStrength": 75, "categoryLimit": 5, "featuredCount": 2, "featuredEffect": "flip",
			"featuredRatio": "16:9", "showCategoryName": true, "showFeaturedName": true, "showServiceName": true,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		hl := body["data"].(map[string]interface{})
		require.Equal(t, bgURL, hl["bgImage"])
		require.EqualValues(t, 40, hl["bgMask"])
		require.EqualValues(t, 75, hl["bgGradientStrength"])
		require.EqualValues(t, 5, hl["categoryLimit"])
		require.EqualValues(t, 2, hl["featuredCount"])
		require.Equal(t, "flip", hl["featuredEffect"])
		require.Equal(t, "16:9", hl["featuredRatio"])
		require.EqualValues(t, true, hl["showCategoryName"])
		require.EqualValues(t, true, hl["showFeaturedName"])
		require.EqualValues(t, true, hl["showServiceName"])

		// 公开接口根级下发（小程序按 order/bgImage/bgMask/bgGradientStrength 读取）
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, bgURL, body["bgImage"])
		require.EqualValues(t, 40, body["bgMask"])
		require.EqualValues(t, 75, body["bgGradientStrength"])
		require.EqualValues(t, 5, body["categoryLimit"], "小程序按公开接口的配置截断分类")
		require.EqualValues(t, 2, body["featuredCount"], "小程序按公开接口的配置截取精选")
		require.Equal(t, "flip", body["featuredEffect"], "小程序按公开接口的效果播放动画")
		require.Equal(t, "16:9", body["featuredRatio"], "小程序按公开接口的比例居中裁切封面")
		require.EqualValues(t, true, body["showCategoryName"], "小程序按公开接口决定是否在图下写分类名")
		require.EqualValues(t, true, body["showFeaturedName"], "小程序按公开接口决定是否在图下写精选案例名")
		require.EqualValues(t, true, body["showServiceName"], "小程序按公开接口决定是否在图下写服务名")
		require.EqualValues(t, []interface{}{"service", "achievement"}, body["order"])

		// 0053 LOGO 尺寸 / 位置：写入 → 后台读回 → 公开接口下发（三处都要）。
		// 只测后台读回不够：小程序读的是公开接口，漏一处就是「后台配了、端上没变」。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"logoSize": "large", "logoAlign": "right",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "large", body["data"].(map[string]interface{})["logoSize"])
		require.Equal(t, "right", body["data"].(map[string]interface{})["logoAlign"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "large", body["logoSize"], "小程序按公开接口的档位定 LOGO 尺寸")
		require.Equal(t, "right", body["logoAlign"], "小程序按公开接口的档位定 LOGO 位置")

		// 只提交 order（不带背景/浓度/展示数量）时全部保持——指针语义区分「未提供」与「清空」
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"achievement", "service"},
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, bgURL, body["data"].(map[string]interface{})["bgImage"], "未提供 bgImage 不应清空")
		require.EqualValues(t, 75, body["data"].(map[string]interface{})["bgGradientStrength"], "未提供浓度不应被冲掉")
		require.EqualValues(t, 5, body["data"].(map[string]interface{})["categoryLimit"], "未提供不应被冲掉")
		require.EqualValues(t, 2, body["data"].(map[string]interface{})["featuredCount"], "未提供不应被冲掉")
		require.Equal(t, "flip", body["data"].(map[string]interface{})["featuredEffect"], "未提供不应被冲掉")
		require.Equal(t, "16:9", body["data"].(map[string]interface{})["featuredRatio"], "未提供不应被改回 none")
		// 只提交 order 时两个名称开关必须保持 true——否则「改一下板块顺序」
		// 就会把客户刚打开的「显示名称」悄悄关掉，而界面上看不出来。
		require.EqualValues(t, true, body["data"].(map[string]interface{})["showCategoryName"], "未提供不应被关掉")
		require.EqualValues(t, true, body["data"].(map[string]interface{})["showFeaturedName"], "未提供不应被关掉")
		require.EqualValues(t, true, body["data"].(map[string]interface{})["showServiceName"], "未提供不应被关掉")
		// LOGO 两档同理：上面刚写成 large / right，这里只提交 order 不能把它们冲回缺省。
		// 断言「等于刚写的值」而不是「等于缺省」——后者无法区分「保留」与「被重置成缺省」。
		require.Equal(t, "large", body["data"].(map[string]interface{})["logoSize"], "未提供不应被冲回缺省")
		require.Equal(t, "right", body["data"].(map[string]interface{})["logoAlign"], "未提供不应被冲回缺省")

		// 非法档位归一成缺省而不是拒掉整次保存：纯展示偏好，最坏只是尺寸回到基线，
		// 不该让客户连同背景、顺序一起存不进去。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"logoSize": "huge", "logoAlign": "diagonal",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "非法档位不该拒掉整次保存：%v", body)
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "medium", body["data"].(map[string]interface{})["logoSize"])
		require.Equal(t, "center", body["data"].(map[string]interface{})["logoAlign"])

		// 显式传 false 才是「关闭」：布尔指针的经典坑——若用零值判断「未提交」，
		// 客户永远关不掉已经打开的开关。这里同时验证只关一个不影响另一个。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"showCategoryName": false,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, false, body["data"].(map[string]interface{})["showCategoryName"], "显式 false 应能关掉")
		require.EqualValues(t, true, body["data"].(map[string]interface{})["showFeaturedName"], "只关分类不应连带关掉精选")
		require.EqualValues(t, true, body["data"].(map[string]interface{})["showServiceName"], "只关分类不应连带关掉服务")
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.EqualValues(t, false, body["showCategoryName"], "公开接口同步反映关闭状态")

		// categoryLimit 0 是合法的「隐藏分类网格」，不能用 || 兜底成 20
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"categoryLimit": 0,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["data"].(map[string]interface{})["categoryLimit"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.EqualValues(t, 0, body["categoryLimit"])

		// 越界钳制：分类 0~20、精选 0~3
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"bgMask": 999, "bgGradientStrength": -5,
			"categoryLimit": 99, "featuredCount": 4,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 100, body["data"].(map[string]interface{})["bgMask"])
		require.EqualValues(t, 0, body["data"].(map[string]interface{})["bgGradientStrength"])
		require.EqualValues(t, 20, body["data"].(map[string]interface{})["categoryLimit"])
		require.EqualValues(t, 3, body["data"].(map[string]interface{})["featuredCount"])

		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredCount": -1,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["data"].(map[string]interface{})["featuredCount"])

		// 精选 0 是合法的「不显示」，公开接口也要下发 0，端上据此渲染空列表
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredCount": 0,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["data"].(map[string]interface{})["featuredCount"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.EqualValues(t, 0, body["featuredCount"])

		// 非法循环效果直接拒绝，不静默兜底成 static（否则后台看着存了、端上没动画）
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredEffect": "carousel-3d",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "flip", body["data"].(map[string]interface{})["featuredEffect"], "被拒请求不应改库")

		// 0066 裁切比例：四档逐一切换，后台与公开接口都要即时同步。
		for _, ratio := range []string{"4:3", "2:1", "1:1", "none", "16:9"} {
			_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
				"featuredRatio": ratio,
			}, adminToken)
			require.EqualValues(t, 0, body["code"], "比例 %s 应合法：%v", ratio, body)
			_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
			require.Equal(t, ratio, body["data"].(map[string]interface{})["featuredRatio"])
			_, body = c.do("GET", "/api/home-layout", nil, "")
			require.Equal(t, ratio, body["featuredRatio"], "小程序读的是公开接口，漏一处就是后台配了端上没变")
		}

		// 非法比例直接拒绝，不静默兜底成 none（否则后台看着存了、端上却是原图）。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredRatio": "3:2",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "16:9", body["data"].(map[string]interface{})["featuredRatio"], "被拒请求不应改库")

		// 显式传 none 应能关掉裁切——不能用 || 兜底成上一档。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featuredRatio": "none",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "none", body["featuredRatio"], "显式 none 应恢复原图不裁切")

		// 显式传空串即清除背景（恢复灰底布局）
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"achievement", "service"}, "bgImage": "", "bgMask": 0,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "", body["data"].(map[string]interface{})["bgImage"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "", body["bgImage"], "清空后公开接口应为空串，小程序据此不铺背景")

		// 首页视频下方文字四档：控件在样式页签，走 home-layout PUT 写、两个 GET 回显。
		// 进 runAPIFlow 让 MySQL parity 一起覆盖这两条跨表窄更新（列仍在各自表）。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"companyNameScale": "medium", "introFontScale": "hidden",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hlData := body["data"].(map[string]interface{})
		require.EqualValues(t, "medium", hlData["companyNameScale"])
		require.EqualValues(t, "hidden", hlData["introFontScale"])
		_, body = c.do("GET", "/api/admin/company-info", nil, adminToken)
		require.EqualValues(t, "medium", body["data"].(map[string]interface{})["companyNameScale"])
		_, body = c.do("GET", "/api/admin/company-profile", nil, adminToken)
		require.EqualValues(t, "hidden", body["data"].(map[string]interface{})["introFontScale"])
		// 不带档位字段的 company-info PUT 不得冲掉样式页设置
		_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{"fullName": "朗汇机电"}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/company-info", nil, adminToken)
		require.EqualValues(t, "medium", body["data"].(map[string]interface{})["companyNameScale"], "不带档位字段不得冲掉样式页设置")
		// 归一回 large，避免 parity 后续断言被 hidden 影响
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"companyNameScale": "large", "introFontScale": "large",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
	})

	// ===== 7b. 详情页「更新于」档位（项目案例 / 业务服务分开控制） =====
	t.Run("详情页时间档位", func(t *testing.T) {
		// 从未配置过时后台读到的是缺省档位，而不是空串——空串会让前端 radio 一个都不选中
		_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		hl := body["data"].(map[string]interface{})
		require.Equal(t, model.DefaultTimeMode, hl["projectTimeMode"])
		require.Equal(t, model.DefaultTimeMode, hl["serviceTimeMode"])

		// 建一条上架案例与一条服务：公开详情接口只对可见内容生效
		_, body = c.do("POST", "/api/admin/projects", map[string]interface{}{
			"name": "厂区光伏", "summary": "屋顶分布式", "detail": "<p>正文</p>", "enabled": true,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		pid := body["data"].(map[string]interface{})["id"]

		_, body = c.do("POST", "/api/admin/services", map[string]interface{}{
			"title": "运维托管", "content": "<p>季度巡检</p>",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		sid := body["data"].(map[string]interface{})["id"]

		// 后台两个列表的「更新时间」列靠这两个字段：后端漏发时列表只会显示「—」，
		// 不报错、不打日志，运营无从察觉（案例走显式 projectToMap、服务走整模型序列化，
		// 两条路径都可能被改丢）。
		_, body = c.do("GET", "/api/admin/projects", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.NotEmpty(t, body["data"], "刚创建的案例应出现在列表里")
		pRow := body["data"].([]interface{})[0].(map[string]interface{})
		require.Contains(t, pRow, "updatedAt")
		require.NotEmpty(t, pRow["updatedAt"], "案例列表应携带更新时间")

		_, body = c.do("GET", "/api/admin/services", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.NotEmpty(t, body["data"], "刚创建的服务应出现在列表里")
		sRow := body["data"].([]interface{})[0].(map[string]interface{})
		require.Contains(t, sRow, "updatedAt")
		require.NotEmpty(t, sRow["updatedAt"], "服务列表应携带更新时间")

		// 案例关掉、服务到分：两列独立，不能互相带偏
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order":           []string{"achievement", "service"},
			"projectTimeMode": "hidden", "serviceTimeMode": "minute",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("GET", fmt.Sprintf("/api/projects/%.0f", pid), nil, "")
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, "hidden", body["data"].(map[string]interface{})["timeMode"],
			"案例详情应按 projectTimeMode 下发")

		_, body = c.do("GET", fmt.Sprintf("/api/services/%.0f", sid), nil, "")
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, "minute", body["data"].(map[string]interface{})["timeMode"],
			"服务详情应按 serviceTimeMode 下发，不能与案例串")

		// 只提交案例那一栏：服务档位保持（指针语义区分「未提供」与「显式设置」）
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"achievement", "service"}, "projectTimeMode": "date",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "date", hl["projectTimeMode"])
		require.Equal(t, "minute", hl["serviceTimeMode"], "未提供 serviceTimeMode 不应被刷成缺省")

		// 非法档位一律拒绝：存进不认识的档位会让端上既不显示也不报错
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"achievement", "service"}, "serviceTimeMode": "seconds",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "minute", body["data"].(map[string]interface{})["serviceTimeMode"],
			"被拒绝的非法值不应落库")
	})

	// ===== 7c. 小程序整体风格模板（白名单 + 按租户授权 + 分块保存不串列） =====
	t.Run("小程序整体风格模板", func(t *testing.T) {
		// 授权是进程级全局量：显式置缺省放行，并在结束时还原，避免前面的用例
		// 遗留 Entitlement 让本子测试在「切高级款」这一步被意外拦下。
		prev := license.Current()
		license.SetCurrent(nil)
		defer license.SetCurrent(prev)

		// 先立一份可核对的基线：四个展示字段都是非缺省值，后面只提交 styleId
		// 时任何一个被冲掉都能被断言抓到（order 曾因无条件写库被冲成 null）。
		_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"service", "achievement"}, "bgMask": 25,
			"projectTimeMode": "hidden", "serviceTimeMode": "minute",
			"styleId": mptemplate.DefaultID,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		hl := body["data"].(map[string]interface{})
		require.Equal(t, mptemplate.DefaultID, hl["styleId"])
		require.Nil(t, hl["brandColorId"], "未选色系应返回 nil（用风格默认色）")
		require.Equal(t, true, hl["templateEntitled"], "缺省授权应视为全部开通")
		require.Len(t, hl["templates"], len(mptemplate.All()))
		require.Equal(t, mptemplate.DefaultID, hl["templates"].([]interface{})[0].(map[string]interface{})["id"])
		// 分组由服务端下发：缺 series 时后台会把全部款式挤进一组，且没人报错。
		brandCount := 0
		for _, raw := range hl["templates"].([]interface{}) {
			item := raw.(map[string]interface{})
			id := item["id"].(string)
			require.NotEmpty(t, item["series"], "%s 缺 series", id)
			if mptemplate.IsBrand(id) {
				brandCount++
				require.Equal(t, mptemplate.SeriesBrand, item["series"], id)
			} else {
				require.Equal(t, mptemplate.SeriesStyle, item["series"], id)
			}
		}
		require.Equal(t, 10, brandCount, "品牌配色 10 款都要随清单下发")

		// 风格系统 v2 预设清单（整套预设一键套用已开放）：进 runAPIFlow 让 SQLite/MySQL/Postgres
		// 三方 parity 一起覆盖「路由确实注册了」——独立 Register 漏挂任一环境都会 404。
		_, body = c.do("GET", "/api/admin/mp-style-presets", nil, adminToken)
		require.EqualValues(t, 0, body["code"], "预设清单应可读：%v", body["msg"])
		presetsData := body["data"].(map[string]interface{})
		require.NotContains(t, presetsData, "enabled", "旧后端 enabled 兼容字段已移除")
		require.Len(t, presetsData["variants"], 5, "5 个模块变体白名单")
		applyable := 0
		for _, raw := range presetsData["presets"].([]interface{}) {
			p := raw.(map[string]interface{})
			if p["legacyStyleId"] == nil || p["legacyStyleId"] == "" {
				require.NotEmpty(t, p["variants"], "可套用预设 %v 必须带非空组合", p["id"])
				applyable++
			}
		}
		require.GreaterOrEqual(t, applyable, 3, "至少三套可一键套用的成套预设")

		// 品牌配色款同样走白名单：选中的两轴值必须原样出现在公开接口根级，
		// 否则端上 normalizeTheme 会静默回 default，后台却显示「使用中」。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "default", "brandColorId": "brand-ocean",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "default", body["styleId"])
		require.Equal(t, "brand-ocean", body["brandColorId"])

		// 切到高级款：只提交 styleId（并显式清空色系），其余四列必须原样不动
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "ink", "brandColorId": "",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "ink", hl["styleId"])
		require.Nil(t, hl["brandColorId"])
		require.EqualValues(t, []interface{}{"service", "achievement"}, hl["order"])
		require.EqualValues(t, 25, hl["bgMask"])
		require.Equal(t, "hidden", hl["projectTimeMode"])
		require.Equal(t, "minute", hl["serviceTimeMode"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "ink", body["styleId"])
		require.Nil(t, body["brandColorId"])

		// 非法 id：直接拒绝且不落库
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{"styleId": "neon"}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "ink", body["styleId"], "被拒绝的非法值不应落库")
		require.Nil(t, body["brandColorId"])

		// 内置 14 款全部基础可用：即使授权白名单里没有 mp_template_advanced，
		// 新选风格 / 品牌配色也不再 403、不置灰，公开读路径也不再回落默认款。
		license.SetCurrent(&license.Entitlement{Features: []string{"content_sec"}})
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{"styleId": "warm"}, adminToken)
		require.EqualValues(t, 0, body["code"], "内置风格不该单独收费")
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "default", "brandColorId": "brand-ocean",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "内置品牌配色不该单独收费")
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		// templateEntitled 仍如实反映授权白名单（留给未来的增值模板用），
		// 但内置款不再看它：上面两次新选都已成功，前端也不会置灰。
		require.Equal(t, false, body["data"].(map[string]interface{})["templateEntitled"])

		// 受限授权下已选模板照常生效：不再出现「后台显示 ink、访客端回落 default」的错位。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "ink", "projectTimeMode": "date",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "ink", body["styleId"], "内置模板不再因授权回落")
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.Equal(t, "ink", body["data"].(map[string]interface{})["styleId"])
		license.SetCurrent(prev)
	})

	// ===== 7d. 风格两轴（styleId / brandColorId）：布局族 + 颜色层，P5 起全叉乘 =====
	t.Run("风格两轴 styleId/brandColorId", func(t *testing.T) {
		prev := license.Current()
		license.SetCurrent(nil)
		defer license.SetCurrent(prev)

		// 基线：经典蓝（default, nil），只提交 styleId 即写两轴列
		_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"achievement", "service"}, "styleId": "default",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		hl := body["data"].(map[string]interface{})
		require.Equal(t, "default", hl["styleId"])
		require.Nil(t, hl["brandColorId"], "未选色系应返回 nil（用风格默认色）")

		// 选品牌色系：挂在 default 之下，两轴值都下发
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "default", "brandColorId": "brand-ocean",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "default", hl["styleId"])
		require.Equal(t, "brand-ocean", hl["brandColorId"])

		// 公开接口根级同样下发两轴值
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "default", body["styleId"])
		require.Equal(t, "brand-ocean", body["brandColorId"])

		// 切到 ink 风格（无品牌色系）：styleId=ink、brandColorId=nil
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "ink",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "ink", hl["styleId"])
		require.Nil(t, hl["brandColorId"])

		// P5 全叉乘：ink 布局 + brand-ocean 色系必须能保存并原样读回。
		// 旧树形模型会回 code=1，客户只看到一句「保存失败」却不知道为什么。
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "ink", "brandColorId": "brand-ocean",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "跨风格叠加色系必须放行")
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "ink", hl["styleId"])
		require.Equal(t, "brand-ocean", hl["brandColorId"])

		// 公开接口同样下发两轴，访客端才能同时挂 .wc-style-ink 与 .wc-brand-ocean
		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.Equal(t, "ink", body["styleId"])
		require.Equal(t, "brand-ocean", body["brandColorId"])

		// 换一组风格 / 色系再验一次，确认不是只对 ink + ocean 特判
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "warm", "brandColorId": "brand-magenta",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "任意风格 × 任意色系都应放行")

		// 未知风格 / 未知色系一律拒绝
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "neon",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"brandColorId": "brand-neon",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 只提交 brandColorId（不提交 styleId）：缺省落到 default 风格
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"brandColorId": "brand-crimson",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "default", hl["styleId"], "未提交 styleId 时应默认 default")
		require.Equal(t, "brand-crimson", hl["brandColorId"])

		// 内置品牌配色全部基础可用：授权白名单不含 mp_template_advanced 也能新选。
		license.SetCurrent(&license.Entitlement{Features: []string{"content_sec"}})
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "default", "brandColorId": "brand-violet",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "内置品牌配色不该受授权 gate 约束")

		// 关键不变量「三个页签各存各的」：只提交样式页字段（不带任何风格字段）时，
		// 已选的高级风格 / 品牌色系三列都必须原样保留。否则后台不报错、访客端
		// 却悄悄回到 default，属于典型的静默数据丢失，必须靠断言钉住。
		license.SetCurrent(nil)
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "ink",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"order": []string{"service", "achievement"},
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "ink", hl["styleId"], "只改板块顺序不应冲掉风格")
		require.Nil(t, hl["brandColorId"])

		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"styleId": "default", "brandColorId": "brand-ocean",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"bgMask": 60,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		hl = body["data"].(map[string]interface{})
		require.Equal(t, "default", hl["styleId"], "只改遮罩不应冲掉风格")
		require.Equal(t, "brand-ocean", hl["brandColorId"], "只改遮罩不应冲掉品牌色系")
		license.SetCurrent(prev)
	})

	// ===== 8. 文件上传与存储增强（本地驱动回退分支） =====
	t.Run("上传与存储增强", func(t *testing.T) {
		// 构造 multipart/form-data 上传
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		part, err := mw.CreateFormFile("file", "a.png")
		require.NoError(t, err)
		// 写入合法 PNG 文件头（魔法字节），满足上传内容嗅探校验
		_, _ = part.Write([]byte("\x89PNG\r\n\x1a\n"))
		require.NoError(t, mw.Close())

		req := httptest.NewRequest("POST", "/api/admin/upload", &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+adminToken)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, 200, w.Code)
		var up map[string]interface{}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &up))
		require.EqualValues(t, 0, up["code"])
		urls := up["data"].(map[string]interface{})["urls"].([]interface{})
		require.NotEmpty(t, urls)

		// 本地驱动不支持预签名 → code:1（前端回退普通上传）
		_, body := c.do("GET", "/api/admin/upload/presign?ext=png", nil, adminToken)
		require.EqualValues(t, 1, body["code"])

		// CDN 未配置 → code:1
		_, body = c.do("POST", "/api/admin/cdn/refresh", map[string]interface{}{"urls": []string{"x"}}, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 私有签名：本地驱动无 Signer 能力 → code:1
		_, body = c.do("POST", "/api/admin/storage/sign", map[string]interface{}{"urls": []string{"x"}}, adminToken)
		require.EqualValues(t, 1, body["code"])

		// 小程序码未配置 WX_APPID → code:1
		_, body = c.do("GET", "/api/wechat/wxacode?staffId=1", nil, "")
		require.EqualValues(t, 1, body["code"])
	})

	// ===== 9. 超管修改自身密码（同时验证令牌吊销） =====
	t.Run("超管改密与令牌吊销", func(t *testing.T) {
		oldToken := adminToken
		_, body := c.do("PUT", "/api/admin/password", map[string]interface{}{
			"old": "admin123456", "new": "admin123456",
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 改密后旧令牌立即失效（安全戳自增）→ 401
		_, body = c.do("GET", "/api/admin/employees", nil, oldToken)
		require.EqualValues(t, 401, body["code"])

		// 重新登录拿到新令牌（密码未变）
		adminToken = loginAdmin(t, c)

		// 原密码错误 → code:1（用新令牌才能走到密码校验逻辑）
		_, body = c.do("PUT", "/api/admin/password", map[string]interface{}{
			"old": "wrong", "new": "admin123456",
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
	})

	// ===== 10. 后台「测试地址」：SSRF 边界 + 信封 =====
	// 这里全部用「不用联网就会被拦下」的输入：被拒的地址根本走不到拨号，
	// SQLite / MySQL parity 两次跑都不会访问外网。成功分支用 urlProbeFn 打桩覆盖。
	t.Run("地址探测的 SSRF 边界", func(t *testing.T) {
		// 一条用例要连打 8 次，别让门禁自己把测试卡成 429。
		oldLimit := urlProbeLimitFn
		urlProbeLimitFn = func() int { return 1000 }
		t.Cleanup(func() { urlProbeLimitFn = oldLimit })

		// 未登录先被 AuthMiddleware 挡掉，限流分桶都不该计数
		_, body := c.do("POST", "/api/admin/url-probe", map[string]interface{}{"url": "http://127.0.0.1/"}, "")
		require.EqualValues(t, 401, body["code"])

		cases := []struct {
			name, url, msg string
		}{
			{"空地址", "", "请先填写地址"},
			{"只支持 http/https", "javascript:alert(1)", "只支持"},
			{"站内相对路径", "/uploads/a.mp4", "只支持"},
			{"带用户名密码", "http://user:pass@cdn.example.com/a.mp4", "不能带用户名或密码"},
			{"云元数据地址", "http://169.254.169.254/latest/meta-data/", "不允许探测"},
			{"回环地址", "http://127.0.0.1:8080/admin", "不允许探测"},
			{"内网地址", "http://10.0.0.5/", "不允许探测"},
			{"localhost", "http://localhost/", "不允许探测"},
		}
		for _, tc := range cases {
			_, body = c.do("POST", "/api/admin/url-probe", map[string]interface{}{"url": tc.url}, adminToken)
			require.EqualValues(t, 1, body["code"], tc.name)
			require.Contains(t, fmt.Sprint(body["msg"]), tc.msg, tc.name)
		}
	})

	t.Run("地址探测成功信封", func(t *testing.T) {
		old := urlProbeFn
		urlProbeFn = func(_ context.Context, _ string) (urlprobe.Result, error) {
			return urlprobe.Result{
				Reachable: true, Status: 200, ContentType: "video/mp4",
				ContentLength: 1234, Message: "HTTP 200，地址可访问",
			}, nil
		}
		t.Cleanup(func() { urlProbeFn = old })

		_, body := c.do("POST", "/api/admin/url-probe",
			map[string]interface{}{"url": "https://cdn.example.com/aitel/a.mp4"}, adminToken)
		require.EqualValues(t, 0, body["code"])
		data, ok := body["data"].(map[string]interface{})
		require.True(t, ok, "data 必须是对象")
		require.EqualValues(t, true, data["reachable"])
		require.EqualValues(t, 200, data["status"])
		require.Equal(t, "video/mp4", data["contentType"])
		require.EqualValues(t, 1234, data["contentLength"])
		require.Contains(t, fmt.Sprint(data["message"]), "地址可访问")
	})

	// 绑定管理（P1）：三条端点必须进 runAPIFlow，才会被 TestAPIFlowMySQL 的
	// parity 一并覆盖——漏在这里就是「SQLite 全绿、MySQL 上才炸」。只做冒烟，
	// 不真的解绑任何账号，免得改动后面「移动端管理员登录与审核」依赖的状态。
	t.Run("微信绑定清单与反查", func(t *testing.T) {
		_, body := c.do("GET", "/api/admin/wechat/bindings?page=1&size=20", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		for _, k := range []string{"total", "page", "size"} {
			require.Contains(t, body, k, "清单必须走统一分页信封")
		}
		_, ok := body["data"].([]interface{})
		require.True(t, ok, "清单 data 必须是数组")

		// 非法 kind 按「全部」处理，不该把手拼的查询串变成空列表报错
		_, body = c.do("GET", "/api/admin/wechat/bindings?kind=hacker", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		// 反查：空值 / 超长挡在查询前；合法但查无此号返回空数组
		for _, bad := range []string{"", strings.Repeat("x", 129)} {
			_, b := c.do("POST", "/api/admin/wechat/lookup",
				map[string]interface{}{"openid": bad}, adminToken)
			require.EqualValues(t, 1, b["code"])
		}
		_, body = c.do("POST", "/api/admin/wechat/lookup",
			map[string]interface{}{"openid": "o-nobody-parity-0000"}, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.Empty(t, body["data"].([]interface{}))

		// 解绑：参数合法但账号不存在 → 明确拒绝，不落库
		_, body = c.do("POST", "/api/admin/wechat/unbind",
			map[string]interface{}{"kind": "employee", "id": 999999}, adminToken)
		require.EqualValues(t, 1, body["code"])
	})

	// 存储档案与绑定：进 runAPIFlow 才会被 TestAPIFlowMySQL 的 parity 一并覆盖。
	//
	// 只用 local 驱动：云驱动的 /check 会真发外网请求，parity 不该依赖网络。
	// 凭据回显的掩码契约在 storage_profile 的独立用例里测，这里只钉「不出参」。
	t.Run("存储档案与绑定", func(t *testing.T) {
		_, body := c.do("GET", "/api/admin/storage-profiles", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("POST", "/api/admin/storage-profiles", map[string]interface{}{
			"name": "parity-local", "driver": "local", "publicRead": true, "useSsl": true,
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		data := body["data"].(map[string]interface{})
		id := int64(data["id"].(float64))
		require.EqualValues(t, "local", data["driver"])
		require.NotContains(t, data, "secretKey", "SecretKey 永不出参")
		require.NotContains(t, fmt.Sprint(body), "parity-secret", "密文/明文都不得回显")

		_, body = c.do("PUT", "/api/admin/storage-bindings/companies/1", map[string]interface{}{
			"storageProfileId": id,
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])

		_, body = c.do("GET", "/api/admin/storage-bindings", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("DELETE", "/api/admin/storage-bindings/companies/1", nil, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("DELETE", fmt.Sprintf("/api/admin/storage-profiles/%d", id), nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
	})

	// 本行业常用素材（按行业包推荐）：平台超管没有所属企业，必须回空而不是报错。
	// 进 runAPIFlow 是为了让三方 parity 一起覆盖「路由确实注册了」——这条端点挂在
	// RegisterAssets 里，漏注册时只有打开素材弹窗才会发现（且只是少一排图，不报错）。
	t.Run("本行业常用素材（无企业身份回空）", func(t *testing.T) {
		_, body := c.do("GET", "/api/admin/assets/recommended", nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		data, ok := body["data"].(map[string]interface{})
		require.True(t, ok, "应回 data")
		require.NotContains(t, data, "category", "顶层单组兼容字段已移除")
		groups := data["groups"].([]interface{})
		require.Len(t, groups, 3, "无企业身份仍回三组空推荐")
		for _, raw := range groups {
			g := raw.(map[string]interface{})
			require.Empty(t, g["items"])
			require.Empty(t, g["keywords"])
		}
	})

	// 移动端管理员身份通路：放最后，因为它会往 sys_setting 写 wx_appid，
	// 提前执行会让前面的开通申请误判「凭据已配」而触发内容安全分支。
	// 进 runAPIFlow 才会被 TestAPIFlowMySQL 的 parity 一并覆盖。
	t.Run("移动端管理员登录与审核", func(t *testing.T) {
		runAdminMobileFlow(t, c, adminToken)
	})

	// 行业包快照 + 升级路由：按包开通会写 company.industry_pack_snapshot（0082），
	// 升级路由挂在 RegisterIndustryPacks 里。进 runAPIFlow 才能让 MySQL parity
	// 一起验证「0082 列真的加上了」与「升级端点确实注册了」——单测 SQLite 靠
	// AutoMigrate 建列，漏写迁移/schema 时 SQLite 照样绿。
	t.Run("行业包开通写快照与升级路由", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/companies", map[string]interface{}{
			"name": "pack parity 企业", "industryPackCode": packCode,
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "按包开通应成功：%v", body["msg"])
		data := body["data"].(map[string]interface{})
		cid := int64(data["id"].(float64))

		_, body = c.do("GET", fmt.Sprintf("/api/admin/companies/%d/industry-pack", cid), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		d := body["data"].(map[string]interface{})
		require.Equal(t, false, d["outdated"])

		// 刚按当前版本开通，再点预览 / 升级应被拒（证明路由存在且业务判断生效）
		_, body = c.do("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/preview", cid), nil, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "已是当前版本")
		_, body = c.do("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/upgrade", cid), nil, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "已是当前版本")

		// 企业列表项带 industryPackOutdated（未过时为 false）
		_, body = c.do("GET", "/api/admin/companies?keyword=parity", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		list := body["data"].([]interface{})
		require.NotEmpty(t, list)
		found := false
		for _, item := range list {
			m := item.(map[string]interface{})
			if int64(m["id"].(float64)) == cid {
				found = true
				require.Equal(t, false, m["industryPackOutdated"])
			}
		}
		require.True(t, found, "列表应包含刚开通的按包企业")

		// 首次绑包与换包路由：未绑定企业先绑工程机电，再换到制造业经销商；
		// 两个端点挂在 RegisterIndustryPacks，仅平台超管可调。
		_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{"name": "pack parity 未绑定"}, adminToken)
		require.EqualValues(t, 0, body["code"], "未绑定企业开通应成功：%v", body["msg"])
		unboundID := int64(body["data"].(map[string]interface{})["id"].(float64))
		_, body = c.do("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/bind", unboundID),
			map[string]interface{}{"industryPackCode": packCode}, adminToken)
		require.EqualValues(t, 0, body["code"], "首次绑包应成功：%v", body["msg"])
		_, body = c.do("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/switch", unboundID),
			map[string]interface{}{"industryPackCode": "manufacturing-dealer"}, adminToken)
		require.EqualValues(t, 0, body["code"], "换包应成功：%v", body["msg"])
		_, body = c.do("GET", fmt.Sprintf("/api/admin/companies/%d/industry-pack", unboundID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		d = body["data"].(map[string]interface{})
		require.Equal(t, "manufacturing-dealer", d["code"])
		require.Equal(t, false, d["outdated"])

		// 企业侧包详情与历史也挂在这里。进 runAPIFlow 让三方 parity 一起验证路由存在，
		// 且平台超管带 companyId 时读到的是指定企业（漏注册时是 404/非 JSON）。
		_, body = c.do("GET", fmt.Sprintf("/api/admin/my-industry-pack?companyId=%d", cid), nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		d = body["data"].(map[string]interface{})
		require.Equal(t, packCode, d["code"])

		_, body = c.do("GET", fmt.Sprintf("/api/admin/my-industry-pack/history?companyId=%d", cid), nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		require.NotNil(t, body["data"])

		// 包自身的版本历史是另一条只读路由（读归档快照，不是 audit_log）。
		// 放进 runAPIFlow 让三方 parity 一起守住路由装配与 JSON 信封。
		_, body = c.do("GET", "/api/admin/industry-packs/"+packCode+"/history", nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		versions := body["data"].([]interface{})
		require.NotEmpty(t, versions)
		require.Equal(t, true, versions[0].(map[string]interface{})["current"])
	})

	// 行业包启用 / 停用开关：走 runAPIFlow 才能让 SQLite / MySQL parity 一起验证
	// 0085 覆盖表真的建出来了、路由真的注册了（只跑单测 SQLite 靠 AutoMigrate 会漏报）。
	// 放在行业包段落里且最后恢复启用，避免影响后面的用例。
	t.Run("行业包启停开关", func(t *testing.T) {
		statusPath := "/api/admin/industry-packs/" + packCode + "/status"
		_, body := c.do("POST", statusPath, map[string]interface{}{"enabled": false}, adminToken)
		require.EqualValues(t, 0, body["code"], "停用应成功：%v", body["msg"])

		_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{"name": "pack status 未绑定"}, adminToken)
		require.EqualValues(t, 0, body["code"], "建未绑包企业应成功：%v", body["msg"])
		cid := int64(body["data"].(map[string]interface{})["id"].(float64))
		_, body = c.do("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/bind", cid),
			map[string]interface{}{"industryPackCode": packCode}, adminToken)
		require.EqualValues(t, 1, body["code"], "停用后不能绑包")
		require.Contains(t, body["msg"], "已被后台停用")

		_, body = c.do("POST", statusPath, map[string]interface{}{"enabled": true}, adminToken)
		require.EqualValues(t, 0, body["code"], "恢复启用应成功：%v", body["msg"])
	})

	// P2 自定义字段：定义与值三张表由 0083 增量建，SQLite 侧靠 AutoMigrate。
	// 放进 runAPIFlow 才能让 MySQL parity 抓住「迁移漏了表」与「漏注册路由」——
	// SQLite 单测两种漏法都会绿，只有客户升级后才在保存时撞 Unknown table。
	t.Run("自定义字段路由与表", func(t *testing.T) {
		_, body := c.do("GET", "/api/admin/fields", nil, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		list, ok := body["data"].([]interface{})
		require.True(t, ok, "字段列表应是数组（缺表时接口会 500 / code!=0）")

		_, body = c.do("POST", "/api/admin/fields", map[string]interface{}{
			"key": "parityField", "label": "对账字段", "type": "text", "scope": "company",
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		_, body = c.do("PUT", "/api/admin/fields/values", map[string]interface{}{
			"scope": "company", "values": map[string]interface{}{"parityField": "对账值"},
		}, adminToken)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		_, body = c.do("GET", "/api/admin/fields/values?scope=company", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		require.Equal(t, "对账值", body["data"].(map[string]interface{})["parityField"])

		// 公开名片多带一个 fields 数组；没有值时也必须给空数组，不能是 null
		_, body = c.do("GET", fmt.Sprintf("/api/card?staffId=%d", newStaffID), nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		_, ok = body["fields"].([]interface{})
		require.True(t, ok, "公开名片应带 fields 数组（不是 null）")
		_ = list
	})
}

// TestAPIFlow 默认用 SQLite 跑完整接口流程（无需外部 MySQL）。
func TestAPIFlow(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	runAPIFlow(t, c, adminToken)
}

// TestAdminHomeLayoutBgImageRefRoundTrip 钉死首页背景图的「入库裸键 / 出参可访问 URL」边界。
// 2026-11-25 用户反馈：上传后能显示，刷新后管理端变成 p/xxx 且裂图。
// 根因是写入侧归一成裸键没错，但管理端 GET 漏了 ResolveResourceRef——
// 公开接口一直有这一步，所以「小程序正常、后台裂图」特别容易被误判成上传失败。
func TestAdminHomeLayoutBgImageRefRoundTrip(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 本地上传接口回的就是这种 /uploads/ 相对地址；素材库采用也走同一形态。
	const uploadedURL = "/uploads/p/15698bab1e3a84fe62d51c2ae0f2f654.jpeg"
	const storedKey = "p/15698bab1e3a84fe62d51c2ae0f2f654.jpeg"

	_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"bgImage": uploadedURL, "bgMask": 25,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	// 库里只能存裸键：出参解析过的值一旦写回库，upload_base_url 改动又会波及存量。
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
	require.Equal(t, storedKey, hl.BgImage, "库内应保留归一裸键，不应写回 /uploads/ 地址")

	// 管理端刷新（GET）必须还原成同源可用的 /uploads/...，否则 <img src="p/...">
	// 会按当前后台路由相对解析，浏览器直接 404。
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, uploadedURL, body["data"].(map[string]interface{})["bgImage"],
		"管理端 GET 必须还原资源引用，不能把裸键直接吐给前端")

	// 访客侧同样要能取到可访问地址，且不能被管理端这次修复带偏。
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, uploadedURL, body["bgImage"])
}

// TestCompanyProfileVideoSource 钉死「视频多来源」的语义。
// 这几条一旦松动，小程序端就会出现「明明配了却播不出来」的疑难问题——
// 排查时根本看不出当前走的是哪一路，所以必须在服务端把档位收敛成显式枚举。
func TestCompanyProfileVideoSource(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	put := func(m map[string]interface{}) map[string]interface{} {
		_, body := c.do("PUT", "/api/admin/company-profile", m, adminToken)
		return body
	}
	get := func() map[string]interface{} {
		_, body := c.do("GET", "/api/admin/company-profile", nil, adminToken)
		require.EqualValues(t, 0, body["code"])
		return body["data"].(map[string]interface{})
	}

	// 1) 档位是显式枚举，不在枚举内一律拒绝
	require.EqualValues(t, 1, put(map[string]interface{}{"videoSource": "bilibili"})["code"])

	// 2) 腾讯视频档默认关闭：插件必须在 app.json 静态声明，未授权会让整个小程序编译失败，
	//    故由部署方用 MP_TENCENT_VIDEO 显式开启；默认就该拒，防前端置灰被绕过
	//    （开启后的行为见 TestCompanyProfileVideoSourceTencent）
	require.EqualValues(t, 1, put(map[string]interface{}{"videoSource": "tencent", "videoVid": "v001"})["code"])

	// 3) 视频号档：channelId 只作留档，真正定位视频的是 feedId；兜底开关独立
	require.EqualValues(t, 0, put(map[string]interface{}{
		"videoSource": "channels", "videoChannelId": "sph_abc", "videoFeedId": "feed_1",
		"videoFeedToken": "tok_1",
		"videoUrl":       "https://cdn.example.com/fallback.mp4", "videoFallbackUrl": true,
	})["code"])
	d := get()
	require.Equal(t, "channels", d["videoSource"])
	require.Equal(t, "sph_abc", d["videoChannelId"])
	require.Equal(t, "feed_1", d["videoFeedId"])
	require.Equal(t, "tok_1", d["videoFeedToken"])
	require.EqualValues(t, true, d["videoFallbackUrl"])
	// 播放方式列后加：老调用方不传时读回 embed，升级前后都是原位内嵌播放
	require.Equal(t, "embed", d["videoChannelPlayMode"])

	// 3.1) 只填 feed-token 也必须能保存：平台模式下客户视频号与我们小程序不同主体，
	//      feed-id 官方明确「仅同主体生效」，跨主体只能靠 feed-token
	require.EqualValues(t, 0, put(map[string]interface{}{
		"videoSource": "channels", "videoFeedId": "", "videoFeedToken": "tok_cross",
	})["code"])
	d = get()
	require.Equal(t, "", d["videoFeedId"])
	require.Equal(t, "tok_cross", d["videoFeedToken"])

	// 3.2) 跳转打开：wx.openChannelsActivity 要 finderUserName + feedId，读写必须往返
	require.EqualValues(t, 0, put(map[string]interface{}{
		"videoSource": "channels", "videoChannelId": " sph_jump ", "videoFeedId": " feed_jump ",
		"videoChannelPlayMode": "redirect",
	})["code"])
	d = get()
	require.Equal(t, "redirect", d["videoChannelPlayMode"])
	require.Equal(t, "sph_jump", d["videoChannelId"])
	require.Equal(t, "feed_jump", d["videoFeedId"])

	// 3.3) 前端置灰拦不住直接调接口：缺视频号 ID / feedId / 只有 feed-token 都要拒
	require.EqualValues(t, 1, put(map[string]interface{}{
		"videoSource": "channels", "videoFeedId": "feed_x", "videoChannelPlayMode": "redirect",
	})["code"])
	require.EqualValues(t, 1, put(map[string]interface{}{
		"videoSource": "channels", "videoChannelId": "sph_x", "videoChannelPlayMode": "redirect",
	})["code"])
	require.EqualValues(t, 1, put(map[string]interface{}{
		"videoSource": "channels", "videoChannelId": "sph_x", "videoFeedToken": "tok_x",
		"videoChannelPlayMode": "redirect",
	})["code"])

	// 3.4) 脏值收敛到 embed，不让一个展示偏好把整段简介保存拒掉
	require.EqualValues(t, 0, put(map[string]interface{}{
		"videoSource": "channels", "videoFeedId": "feed_1", "videoChannelPlayMode": "bogus",
	})["code"])
	require.Equal(t, "embed", get()["videoChannelPlayMode"])

	// 4) 外部直链档：videoUrl 是主源而非兜底
	require.EqualValues(t, 0, put(map[string]interface{}{
		"videoSource": "url", "videoUrl": "https://cdn.example.com/a.mp4",
	})["code"])
	d = get()
	require.Equal(t, "url", d["videoSource"])
	require.Equal(t, "https://cdn.example.com/a.mp4", d["videoUrl"])

	// 5) 空串归一为 none：该列后加，老客户端 / 脚本可能不带该字段
	require.EqualValues(t, 0, put(map[string]interface{}{"videoSource": ""})["code"])
	require.Equal(t, "none", get()["videoSource"])
}

// TestCompanyProfileVideoBackupURL 钉死「自托管 MP4 备用地址」是独立一列。
//
// videoFallbackUrl 四档共用，但地址分两槽：channels / tencent 用 video_url，
// upload / url 用 video_backup_url。若 req 或 fields map 把两者写混，界面上
// 两个输入框看着都有值，保存后主源会被备用地址覆盖（或备用地址被悄悄丢掉），
// 属于没有任何报错的静默失效，只能靠读写往返钉住。
func TestCompanyProfileVideoBackupURL(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	put := func(m map[string]interface{}) {
		_, body := c.do("PUT", "/api/admin/company-profile", m, tok)
		require.EqualValues(t, 0, body["code"])
	}
	get := func() map[string]interface{} {
		_, body := c.do("GET", "/api/admin/company-profile", nil, tok)
		require.EqualValues(t, 0, body["code"])
		return body["data"].(map[string]interface{})
	}

	// 1) 两个地址一起提交，各自落到自己的列
	put(map[string]interface{}{
		"videoSource":      "url",
		"videoUrl":         "https://cdn-a.example.com/main.mp4",
		"videoFallbackUrl": true,
		"videoBackupUrl":   "https://cdn-b.example.com/backup.mp4",
	})
	d := get()
	require.Equal(t, "https://cdn-a.example.com/main.mp4", d["videoUrl"])
	require.Equal(t, "https://cdn-b.example.com/backup.mp4", d["videoBackupUrl"])
	require.EqualValues(t, true, d["videoFallbackUrl"])

	// 2) 只改备用地址，主源不能跟着变；只改主源，备用也不能被冲掉
	put(map[string]interface{}{
		"videoSource":      "upload",
		"videoUrl":         "t/1/main.mp4",
		"videoFallbackUrl": true,
		"videoBackupUrl":   "https://cdn-c.example.com/new-backup.mp4",
	})
	d = get()
	require.Equal(t, "/uploads/t/1/main.mp4", d["videoUrl"])
	require.Equal(t, "https://cdn-c.example.com/new-backup.mp4", d["videoBackupUrl"])

	// 3) 升级前的老请求体不带这一列：按空串处理，不报错也不凭空造出地址。
	//    迁移 0038 只加列、默认空，升级不突变存量行为。
	put(map[string]interface{}{"videoSource": "url", "videoUrl": "https://cdn-a.example.com/only-main.mp4"})
	d = get()
	require.Equal(t, "https://cdn-a.example.com/only-main.mp4", d["videoUrl"])
	require.Equal(t, "", d["videoBackupUrl"])
	require.EqualValues(t, false, d["videoFallbackUrl"])
}

// TestCompanyProfileSaveFailureIsLogged 钉住「写库失败必须留下可排查的日志」。
//
// 2026-11-05 线上：升级只换了二进制、没同步 migrations/0038，表里缺
// video_backup_url，PUT 返回 code:1「保存失败」。前端只弹这句红条，而后端
// 当时一行日志都没打——MySQL 的 Unknown column 被整个吞掉，运维无从下手
// （2026-11-03 的 0035 事故同款）。msg 不回显 SQL 错误是对的（不泄露表结构），
// 但 err 必须进日志，否则「没人报错时用户是否无从察觉」这一关过不去。
func TestCompanyProfileSaveFailureIsLogged(t *testing.T) {
	src, err := os.ReadFile("content.go")
	require.NoError(t, err)
	// 源码守门先剥注释：注释里写了故障背景，不能把它当成实现
	clean := regexp.MustCompile(`(?m)//[^\n]*`).ReplaceAllString(string(src), "")
	for _, branch := range []string{"（更新）", "（新建）"} {
		require.Contains(t, clean,
			`log.Printf("[CONTENT][ERROR] 保存公司简介失败`+branch,
			"保存失败分支必须把 err 打进日志，否则线上只剩一句无信息的红条")
	}
	require.Equal(t, 2, strings.Count(clean, `"保存失败"`), "两个写库失败分支都要返回 code:1")
}

// TestCompanyProfileVideoSourceTencent 钉死腾讯视频档的「系统设置开关 + vid 必填」语义。
//
// 为什么单独一个用例：该档不是「配了就能播」——它依赖小程序侧静态声明插件，
// 声明了却没授权会让整个小程序编译失败，所以默认关、由运维在系统设置里显式打开。
// 重点不是「开关能存」而是「开关真的接到了校验上」：一度有配置项存得进去却不生效
// （死配置项），界面上看着开了，保存仍被拒或仍放行，排查只能靠猜。
func TestCompanyProfileVideoSourceTencent(t *testing.T) {
	capOf := func(r *gin.Engine, tok string) map[string]interface{} {
		_, body := newTestClient(r, t).do("GET", "/api/admin/video-capability", nil, tok)
		require.EqualValues(t, 0, body["code"])
		return body["data"].(map[string]interface{})
	}
	putProfile := func(r *gin.Engine, tok string, m map[string]interface{}) map[string]interface{} {
		_, body := newTestClient(r, t).do("PUT", "/api/admin/company-profile", m, tok)
		return body
	}
	putSetting := func(r *gin.Engine, tok, v string) {
		_, body := newTestClient(r, t).do("PUT", "/api/admin/settings", map[string]string{"video_tencent_enabled": v}, tok)
		require.EqualValues(t, 0, body["code"], "设置项应可保存（registry 里必须有 video_tencent_enabled）")
	}

	// ---- 默认关闭（界面未设、部署环境变量也未开）----
	r := setupSQLiteEngine(t)
	tok := loginAdmin(t, newTestClient(r, t))

	cap1 := capOf(r, tok)
	require.EqualValues(t, false, cap1["tencentVideo"])
	require.NotEmpty(t, cap1["tencentReason"]) // 必须给可执行指引，不能只留一个灰选项

	body := putProfile(r, tok, map[string]interface{}{"videoSource": "tencent", "videoVid": "n0041aa087e"})
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "系统设置")

	// ---- 在系统设置里开启：即时生效，不需要重启 ----
	putSetting(r, tok, "true")
	cap2 := capOf(r, tok)
	require.EqualValues(t, true, cap2["tencentVideo"])
	require.Equal(t, "", cap2["tencentReason"])

	// 开了档却没填 vid：vid 是这一档唯一的取片凭证，空着就是配了个永远播不出来的档
	body = putProfile(r, tok, map[string]interface{}{"videoSource": "tencent", "videoVid": "  "})
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "vid")

	body = putProfile(r, tok, map[string]interface{}{
		"videoSource": "tencent", "videoVid": " n0041aa087e ",
		"videoUrl": "https://cdn.example.com/fallback.mp4", "videoFallbackUrl": true,
	})
	require.EqualValues(t, 0, body["code"])

	_, gb := newTestClient(r, t).do("GET", "/api/admin/company-profile", nil, tok)
	require.EqualValues(t, 0, gb["code"])
	d := gb["data"].(map[string]interface{})
	require.Equal(t, "tencent", d["videoSource"])
	// 首尾空白要剥掉：从腾讯视频页面复制 vid 时极易带上换行/空格，原样存库等于配了个坏链
	require.Equal(t, "n0041aa087e", d["videoVid"])

	// ---- 部署环境变量已开的机器上，界面显式关掉必须以界面为准 ----
	// （否则运维在界面关了却仍放行，界面就成了摆设）
	r2 := setupSQLiteEngine(t, func(c *config.Config) { c.TencentVideo = true })
	tok2 := loginAdmin(t, newTestClient(r2, t))
	require.EqualValues(t, true, capOf(r2, tok2)["tencentVideo"], "未设置时应回退环境变量 MP_TENCENT_VIDEO")

	putSetting(r2, tok2, "false")
	cap3 := capOf(r2, tok2)
	require.EqualValues(t, false, cap3["tencentVideo"])
	require.Contains(t, cap3["tencentReason"], "系统设置") // 显式关掉与「从未设置」的措辞要能区分
	require.EqualValues(t, 1, putProfile(r2, tok2, map[string]interface{}{
		"videoSource": "tencent", "videoVid": "n0041aa087e",
	})["code"])
}

// TestCompanyProfileVideoAutoplay 腾讯视频「自动播放」开关要一路传到小程序。
//
// 为什么必须单独钉一条：腾讯视频插件的 <txv-video> **autoplay 默认是 true**
// （官方参数表如此，与微信原生 <video> 的 false 相反）。我们此前没显式传这个属性，
// 于是「腾讯视频档」一进名片页就带声音自己播——用户明确反馈这是负面体验。
// 这类问题的表现不是报错，而是「开关关了照样自动播」，任何一环漏字段都只能靠用例发现。
//
// 覆盖三段：① 保存后**立即回包新值**（GORM 的 map 更新不会写回结构体，曾回过旧值）；
// ② 后台读回一致；③ `/api/card` 的 profile 带该字段——那是小程序唯一的读取口径。
func TestCompanyProfileVideoAutoplay(t *testing.T) {
	r := setupSQLiteEngine(t, func(c *config.Config) { c.TencentVideo = true })
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// /api/card 需要真实员工才给 profile；建一个本租户的员工
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "张三", "phone": "13700000031", "email": "z@a.com", "title": "经理",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	staffID := int64(body["staffId"].(float64))

	put := func(autoplay bool) map[string]interface{} {
		payload := map[string]interface{}{
			"introText": "简介", "videoSource": "tencent", "videoVid": "n0041aa087e",
			"videoAutoplay": autoplay, "cover": "t/1/c.png",
		}
		_, b := c.do("PUT", "/api/admin/company-profile", payload, adminToken)
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
		return b["data"].(map[string]interface{})
	}
	cardProfile := func() map[string]interface{} {
		_, b := c.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
		return b["profile"].(map[string]interface{})
	}

	// 打开：保存的回包里就得是新值，不能是「改动前」的旧值
	require.EqualValues(t, true, put(true)["videoAutoplay"], "保存后回包应是新值")
	_, gb := c.do("GET", "/api/admin/company-profile", nil, adminToken)
	require.EqualValues(t, true, gb["data"].(map[string]interface{})["videoAutoplay"])
	require.EqualValues(t, true, cardProfile()["videoAutoplay"], "/api/card 必须带上，否则小程序不知道要传 false")

	// 关掉：插件默认 true，所以「能关掉」才是这个开关存在的意义
	require.EqualValues(t, false, put(false)["videoAutoplay"])
	require.EqualValues(t, false, cardProfile()["videoAutoplay"])

	// 老前端不带该字段时按 false 处理（默认不自动播放），不能因为字段缺省就变成 true
	_, b := c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
		"videoSource": "tencent", "videoVid": "n0041aa087e",
	}, adminToken)
	require.EqualValues(t, 0, b["code"])
	require.EqualValues(t, false, cardProfile()["videoAutoplay"])
}

// TestCompanyProfileIntroFontScale 钉死「简介文字四档展示」全链路。
//
// 控件归「小程序设置 → 名片页面样式」页签，故写入走 home-layout PUT；物理列仍在
// company_profiles（端上 /api/card 仍从这里读）。覆盖四段（漏任何一段客户都会看到
// 「后台选了、小程序没变」）：
//
//	① home-layout PUT 保存 → company-info/profile 两处 GET 读回一致；
//	② `/api/card` 的 profile 带该字段——这是小程序唯一读取口径；
//	③ company-profile PUT 不带档位字段时**不冲掉**样式页设的值（指针部分更新）；
//	④ 非法值归一成 large（现状 30rpx），脏值不落到端上。
func TestCompanyProfileIntroFontScale(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// /api/card 需要真实员工才给 profile
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "李四", "phone": "13700000041", "email": "l@a.com", "title": "经理",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	staffID := int64(body["staffId"].(float64))

	// 控件已归样式页：写走 home-layout PUT，回显走两个 GET + /api/card。
	put := func(scale string) {
		_, b := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"introFontScale": scale,
		}, adminToken)
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
	}
	profileScale := func() interface{} {
		_, b := c.do("GET", "/api/admin/company-profile", nil, adminToken)
		return b["data"].(map[string]interface{})["introFontScale"]
	}
	layoutScale := func() interface{} {
		_, b := c.do("GET", "/api/admin/home-layout", nil, adminToken)
		return b["data"].(map[string]interface{})["introFontScale"]
	}
	cardScale := func() interface{} {
		_, b := c.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
		return b["profile"].(map[string]interface{})["introFontScale"]
	}

	// 四档逐一往返：样式页写入、两个后台 GET、公开出参四处都必须是刚设的值。
	// hidden 尤其关键：端上完全靠这个值决定要不要渲染简介那一行。
	for _, scale := range []string{"large", "medium", "small", "hidden"} {
		put(scale)
		require.EqualValues(t, scale, profileScale(), "company-profile GET %s", scale)
		require.EqualValues(t, scale, layoutScale(), "home-layout GET 回显 %s", scale)
		require.EqualValues(t, scale, cardScale(), "/api/card 必须带 %s，否则小程序字号/关闭不生效", scale)
	}

	// 公司简介页现在不提交该字段：PUT 全量其它字段时，已设的档位必须原样保留（
	// 指针部分更新），不能被缺省 large 冲掉——这是控件搬迁最容易出的静默失败。
	_, b := c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
		"introText": "改了简介文字", "videoSource": "none",
	}, adminToken)
	require.EqualValues(t, 0, b["code"])
	require.EqualValues(t, "hidden", profileScale(), "不带档位字段不得冲掉样式页的设置")
	require.EqualValues(t, "hidden", cardScale(), "端上档位也不得被冲掉")

	// 非法值归一成 large，绝不把非法值下发到端上
	put("huge")
	require.EqualValues(t, "large", cardScale())
}

// TestCompanyNameScale 钉死首页视频下方「公司名称」四档展示全链路。
//
// 与简介文字是对称的两列：客户常只关其中一个（保留公司名、去掉长简介，或反过来）。
// 所以必须证明**两列互不串**——改公司名档位不能动简介档位。
//
// 覆盖：① 样式页 home-layout PUT 写入 → 后台 GET / `/api/card` 读回；
// ② company-info PUT 不带档位字段时不冲掉；③ 非法值归一 large；④ 改公司名不动简介。
func TestCompanyNameScale(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "王五", "phone": "13700000051", "email": "w@a.com", "title": "经理",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	staffID := int64(body["staffId"].(float64))

	put := func(scale string) {
		_, b := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"companyNameScale": scale,
		}, adminToken)
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
	}
	companyScale := func() interface{} {
		_, b := c.do("GET", "/api/admin/company-info", nil, adminToken)
		return b["data"].(map[string]interface{})["companyNameScale"]
	}
	cardCompany := func() map[string]interface{} {
		_, b := c.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
		require.EqualValues(t, 0, b["code"], "响应：%v", b)
		return b["company"].(map[string]interface{})
	}

	// 先把简介设成 small，后面每轮都断言它没被公司名的写入带跑
	_, pb := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"introFontScale": "small",
	}, adminToken)
	require.EqualValues(t, 0, pb["code"])

	for _, scale := range []string{"large", "medium", "small", "hidden"} {
		put(scale)
		require.EqualValues(t, scale, companyScale(), "company-info GET %s", scale)
		require.EqualValues(t, scale, cardCompany()["companyNameScale"], "/api/card 必须带 %s，否则端上关不掉/字号不生效", scale)
		_, cb := c.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
		require.EqualValues(t, "small", cb["profile"].(map[string]interface{})["introFontScale"], "改公司名档位不得影响简介档位")
	}

	// 公司信息页不带该字段：改企业全称时不得冲掉样式页设的档位。
	_, b := c.do("PUT", "/api/admin/company-info", map[string]interface{}{"fullName": "测试公司改名"}, adminToken)
	require.EqualValues(t, 0, b["code"])
	require.EqualValues(t, "hidden", companyScale(), "不带档位字段不得冲掉样式页的设置")
	require.EqualValues(t, "hidden", cardCompany()["companyNameScale"])

	// 脏值归一 large，端上不会收到不认识的值
	put("vanished")
	require.EqualValues(t, "large", cardCompany()["companyNameScale"])
}

// TestAPIFlowMySQL 生产契约 parity：连真实 MySQL、应用 migrations/*.sql，再跑同一套断言。
// 本地无 TEST_MYSQL_DSN 时跳过；CI 中用 MySQL service 容器提供 DSN。
func TestAPIFlowMySQL(t *testing.T) {
	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set TEST_MYSQL_DSN (e.g. root:root@tcp(127.0.0.1:3306)/weichuan_test?charset=utf8mb4&parseTime=true) to run MySQL parity")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	require.NoError(t, err)
	resetMySQLSchema(t, db)
	applyMigrations(t, db)
	// 与 setupSQLiteEngine 完全同构：迁移只建表结构，1 号租户由代码种子补齐。
	// 漏掉这行会让「公开接口 / 审核流 / 员工管理 / 分类 / 服务 / 统计 / 企业内容」
	// 七个 flow 集体因 company id=1 不存在而假失败。
	seedDefaultCompany(t, db)

	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://127.0.0.1:8080/uploads",
		StorageDriver: "local",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
	}
	up := &storage.LocalUploader{
		Dir:      cfg.UploadDir,
		BaseURL:  cfg.UploadBaseURL,
		MaxBytes: 10 * 1024 * 1024,
		AllowExt: storage.DefaultAllowExt,
	}
	var refresher storage.CDNRefresher
	r := buildEngine(t, db, cfg, up, refresher)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	runAPIFlow(t, c, adminToken)
}

// TestAPIFlowPostgres 生产契约 parity：连真实 PostgreSQL、AutoMigrate 建表，
// 再跑与 SQLite / MySQL **完全相同**的 runAPIFlow 断言集合。
//
// 本地无 TEST_POSTGRES_DSN 时跳过；CI 中用 postgres service 容器提供 DSN。
// 与 MySQL parity 的差异只有建表方式：PG 走 AutoMigrate（migrations/*.sql 是
// MySQL 方言，ENGINE/AUTO_INCREMENT/反引号 PG 都不认），MySQL 走迁移脚本。
// 三条 parity 共用一套断言，才能真正证明「换库不改业务语义」。
func TestAPIFlowPostgres(t *testing.T) {
	dsn := os.Getenv("TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("set TEST_POSTGRES_DSN (e.g. host=127.0.0.1 port=5432 user=postgres password=pw dbname=weichuan_test sslmode=disable) to run PostgreSQL parity")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	require.NoError(t, err)

	// 可重复跑：DROP SCHEMA public CASCADE 比逐表 TRUNCATE 更彻底——
	// AutoMigrate 可能留下历史版本的残留表，残留列会让下一次断言带偏。
	// 空库上这两条也安全（public schema 一定存在）。
	require.NoError(t, db.Exec("DROP SCHEMA public CASCADE").Error)
	require.NoError(t, db.Exec("CREATE SCHEMA public").Error)
	require.NoError(t, db.AutoMigrate(model.All()...))
	// 与 setupSQLiteEngine 完全同构：AutoMigrate 只建表结构，1 号租户由代码种子补齐。
	seedDefaultCompany(t, db)

	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://127.0.0.1:8080/uploads",
		StorageDriver: "local",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
	}
	up := &storage.LocalUploader{
		Dir:      cfg.UploadDir,
		BaseURL:  cfg.UploadBaseURL,
		MaxBytes: 10 * 1024 * 1024,
		AllowExt: storage.DefaultAllowExt,
	}
	var refresher storage.CDNRefresher
	r := buildEngine(t, db, cfg, up, refresher)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	runAPIFlow(t, c, adminToken)
}

// TestMySQLMigrations 只验证「连得上 MySQL + migrations 能建表」，不跑业务断言。
// 用于在 CI 中把「连接 / 建表失败」与「业务逻辑在 MySQL 下不等价」区分开。
func TestMySQLMigrations(t *testing.T) {
	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set TEST_MYSQL_DSN to run MySQL migrations check")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.Exec("SELECT 1").Error)
	// 与 TestAPIFlowMySQL 共库：先清回干净态，避免 parity 写下的埋点行触发
	// 0068 的「stat_events 必须空」前置检查，让一把跑（go test ./...）也稳定。
	resetMySQLSchema(t, db)
	applyMigrations(t, db)

	// 校验 migrations 确实建出了关键表（表名与 gorm 模型一致——复数；
	// 单数名是 2026-10-21 修掉的历史不一致，见 model 包的守门测试）
	//
	// storage_profiles / delivery_profiles / storage_bindings / storage_backfill_refs
	// 在列表里，是因为这几张表建不出来时失败模式特别安静：生成器只说「表不存在」、
	// 回填命令只说「台账为空」，而平台照常工作，直到某家租户上传完发现图全裂、
	// 或要回滚时发现没有 old_value。让 parity 在迁移阶段就撞出来。
	for _, tbl := range []string{"employees", "achievement_categories", "home_layouts", "project_cases", "admins", "open_applies", "card_modify_applies", "storage_profiles", "delivery_profiles", "storage_bindings", "storage_backfill_refs"} {
		var cnt int64
		require.NoError(t, db.Raw(
			"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", tbl,
		).Scan(&cnt).Error)
		require.EqualValues(t, 1, cnt, "table %s should exist after migrations", tbl)
	}

	// 反向断言：旧表必须**不存在**。迁移 0055 会 DROP 它，若哪天有人把 0055 删掉
	// 或改成「留着不删」，这里立刻红——旧表一旦复活，两套配置并存的老问题就回来了。
	for _, gone := range []string{"tenant_storage_configs"} {
		var cnt int64
		require.NoError(t, db.Raw(
			"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", gone,
		).Scan(&cnt).Error)
		require.EqualValues(t, 0, cnt, "table %s 应已被迁移 0055 删除", gone)
	}

	// 盲索引列存在 ≠ 查询用得上索引：直接查 information_schema 验证 0051 建出了索引，
	// 且 bidx 列在最左（登录按 phone_bidx 单列查，必须命中最左前缀）。
	assertPIIBlindIndexes(t, db)
}

// resetMySQLSchema 把共享测试库清回「刚建好、未曾迁移」的干净态。
//
// TestAPIFlowMySQL 与 TestMySQLMigrations 共用一个库，谁先跑结果不能不一样：
//   - parity 先跑会往 stat_events 写埋点，随后 migrations 重放 0068 的前置检查
//     （stat_events 必须空）就会失败。CI 把两个用例拆成独立 -run 进程、且 migrations
//     排在前面，所以从没踩到；但文档推荐的 `go test ./... -v` 一把跑必然踩。
//   - 反过来，上一次跑出的员工 / 申请也会把「尚不存在的员工 → code:1」断言带偏。
//
// 必须 DROP 而不是 TRUNCATE：TRUNCATE 只清行、留下旧表结构，而 schema_migrations
// 一清空，migrate.Apply 会按「全新库」只跑顶层 0001_init.sql——CREATE TABLE IF NOT
// EXISTS 对着已存在的表全是空操作，基线新增的列一个都不会建出来。表现有两种都很坏：
// ① 新列被读写 → Unknown column，看着像迁移写错；② 新列没被读写 → 测试全绿，
// 但跑的根本不是本次交付的 schema（2026-12-13 加 industry_pack_* 时踩过 ①）。
// 删表重建让每次都从唯一真值源长出结构，不存在残留态。
func resetMySQLSchema(t *testing.T, db *gorm.DB) {
	t.Helper()
	var tables []string
	require.NoError(t, db.Raw(
		"SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE()",
	).Scan(&tables).Error)
	// 不能断言 tables 非空：全新库（容器刚建、从未迁移）就是 0 张表，parity 必须
	// 能在这种库上独立跑——CI service 首启正是这个状态（曾因断言非空假失败）。
	// 空列表时 DROP 循环空转，随后 applyMigrations 建全量 schema，终态一致。
	require.NoError(t, db.Exec("SET FOREIGN_KEY_CHECKS = 0").Error)
	for _, tbl := range tables {
		require.NoError(t, db.Exec("DROP TABLE IF EXISTS `"+tbl+"`").Error)
	}
	require.NoError(t, db.Exec("SET FOREIGN_KEY_CHECKS = 1").Error)
}

// applyMigrations 顺序应用 migrations 下的建表 SQL。
// 实现委托给 internal/migrate.Apply——与安装向导（MySQL 分支）同一条代码路径，
// 测试即生产。Apply 自带幂等容错（Duplicate column / already exists /
// Duplicate entry 忽略），parity 用例可重复跑。
func applyMigrations(t *testing.T, db *gorm.DB) {
	require.NoError(t, migrate.Apply(db))
}

// ---- 存储增强「成功分支」测试：用 fake 实现覆盖预签名 / 私有签名 / CDN 刷新 ----

// fakeUploader 同时实现 Uploader + Presigner + Signer，用于验证成功路径。
type fakeUploader struct{}

func (fakeUploader) Save(*multipart.FileHeader, string) (string, error) {
	return "http://up/x.png", nil
}
func (fakeUploader) SaveBytes(key string, _ []byte, _ string) (string, error) {
	// 按 key 回 URL：素材采用 / 小程序码两条「固定对象名」路径都走这里，
	// 测试据此断言刷新的是刚覆盖写的那个对象，而不是上传的随机名对象。
	return "http://final/" + key, nil
}
func (fakeUploader) PresignPut(key, _ string, _ time.Duration) (string, string, error) {
	return "http://put/" + key, "http://final/" + key, nil
}
func (fakeUploader) SignGetURL(key string, _ time.Duration) (string, error) {
	return "http://signed/" + key, nil
}

// fakeRefresher 记录调用次数、每次刷新的 URL，并可按需返回错误（验证失败不冒泡）。
type fakeRefresher struct {
	calls int
	urls  []string
	err   error // 非 nil 时 Refresh 返回该错误
}

func (f *fakeRefresher) Refresh(urls []string) error {
	f.calls++
	f.urls = append(f.urls, urls...)
	return f.err
}

// TestStorageEnhanceSuccess 验证存储增强在对象存储驱动可用时的成功分支。
func TestStorageEnhanceSuccess(t *testing.T) {
	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://final", // sign 处理按此前缀反推 key
		StorageDriver: "minio",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
	}
	up := fakeUploader{}
	ref := &fakeRefresher{}
	r := buildEngine(t, newSeedDB(t), cfg, up, ref)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 预签名成功：返回 putUrl / url / key
	_, body := c.do("GET", "/api/admin/upload/presign?ext=png", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.NotEmpty(t, data["putUrl"])
	require.NotEmpty(t, data["url"])
	require.NotEmpty(t, data["key"])

	// 私有签名成功：返回 signed 映射（key 由 BaseURL 前缀反推）
	_, body = c.do("POST", "/api/admin/storage/sign",
		map[string]interface{}{"urls": []string{"http://final/t/1/abc.jpg"}}, adminToken)
	require.EqualValues(t, 0, body["code"])
	signed := body["data"].(map[string]interface{})["signed"].(map[string]interface{})
	require.Equal(t, "http://signed/t/1/abc.jpg", signed["http://final/t/1/abc.jpg"])

	// CDN 刷新成功：refresher 被调用且无错误
	_, body = c.do("POST", "/api/admin/cdn/refresh",
		map[string]interface{}{"urls": []string{"http://final/a.jpg"}}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, 1, ref.calls)
	require.Equal(t, []string{"http://final/a.jpg"}, ref.urls)
}

// TestCreateAdminRejectsOverlongPassword 钉住三处 `hash, _ := auth.HashPassword(...)`。
//
// bcrypt 的 GenerateFromPassword 在口令超过 72 字节时返回 error（且哈希为空串）。
// 旧实现把 error 丢掉，于是拿空串当哈希建账号，接口回「创建成功」——
// 建出来的是一个**永远登不进**的账号，而且没有任何报错，管理员只会以为密码记错了。
//
// 三处入口全测：平台管理员、企业管理员（单独新增）、建企业时顺带建管理员。
// 断言不只查 code，还要查库里确实没留下这个用户名——「回 code:1 但已经建了一半」
// 同样是缺陷。
func TestCreateAdminRejectsOverlongPassword(t *testing.T) {
	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	db := newSeedDB(t)
	cfg := config.Config{
		UploadDir: uploadDir,
		JWTKey:    "test-jwt-key",
		AdminUser: "admin",
		AdminPass: "admin123456",
	}
	r := buildEngine(t, db, cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 73 字节：刚好越过 bcrypt 的 72 字节上限
	tooLong := strings.Repeat("a", 73)

	adminCount := func(username string) int64 {
		var n int64
		require.NoError(t, db.Model(&model.Admin{}).Where("username = ?", username).Count(&n).Error)
		return n
	}

	t.Run("平台管理员", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/platform-admins", map[string]interface{}{
			"username": "longpw_platform", "password": tooLong,
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "72")
		require.Zero(t, adminCount("longpw_platform"), "口令过长时不能留下半个账号")
	})

	t.Run("企业管理员", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/companies/1/admins", map[string]interface{}{
			"username": "longpw_company", "password": tooLong,
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "72")
		require.Zero(t, adminCount("longpw_company"))
	})

	t.Run("建企业时顺带建管理员", func(t *testing.T) {
		_, body := c.do("POST", "/api/admin/companies", map[string]interface{}{
			"name": "口令过长测试企业", "contact": "张三", "phone": "13900000444",
			"adminUsername": "longpw_newco", "adminPassword": tooLong,
		}, adminToken)
		require.EqualValues(t, 1, body["code"])
		require.Contains(t, body["msg"], "72")
		require.Zero(t, adminCount("longpw_newco"))
	})
}

// TestCardModifyApproveRejectsUnusableSnapshot 钉住名片修改审批里的一条静默失败。
//
// 旧实现 `_ = json.Unmarshal([]byte(a.Snapshot), &patch)` 吞掉解析错误后：
// patch 为 nil → 逐个 patch[字段] 全部取不到 → updates 是空 map → **gorm 对空 map 的
// Updates 是「直接 return、不返回错误」**（callbacks/update.go:74 里 len(set)==0 就 return），
// 于是一路走到「状态改 approved + 回 code:0 ok」：管理员看到「已通过」，
// 员工资料却一个字没改，而且没有任何地方会报错。
//
// 两条路径都覆盖：① 快照密文损坏（换钥/写坏 → AfterFind 解密失败 → 空串 → 反序列化失败）；
// ② 快照是合法 JSON 但没有字段（updates 为空）。
//
// 断言不止看返回值：员工资料与申请状态都必须保持原样——只看 code 的话，
// 一个「回 code:1 但已经偷偷把状态改成 approved」的实现照样能过。
func TestCardModifyApproveRejectsUnusableSnapshot(t *testing.T) {
	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	db := newSeedDB(t)
	cfg := config.Config{
		UploadDir: uploadDir,
		JWTKey:    "test-jwt-key",
		AdminUser: "admin",
		AdminPass: "admin123456",
	}
	r := buildEngine(t, db, cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 员工走真实接口创建，PII 按生产路径加密，Title 是审批后要写回的目标列
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "王五", "phone": "13900000333", "title": "原职位",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))

	// ① 快照密文损坏：明文直插绕过 BeforeCreate，读回时 Decrypt 失败 → Snapshot 为空串
	require.NoError(t, db.Exec(
		"INSERT INTO card_modify_applies (company_id, staff_id, status, snapshot, created_at) VALUES (?, ?, ?, ?, ?)",
		1, staffID, "pending", "v1:not-a-valid-ciphertext", time.Now(),
	).Error)
	var broken model.CardModifyApply
	require.NoError(t, db.Last(&broken).Error)

	// ② 合法 JSON 但一个字段都没有
	empty := model.CardModifyApply{CompanyID: 1, StaffID: staffID, Status: "pending", Snapshot: "{}"}
	require.NoError(t, db.Create(&empty).Error)

	for _, tc := range []struct {
		name string
		id   int64
	}{
		{"快照密文损坏", broken.ID},
		{"快照为空对象", empty.ID},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, body := c.do("POST", fmt.Sprintf("/api/admin/apply/modify/%d/approve", tc.id), nil, adminToken)
			require.EqualValues(t, 1, body["code"], "不可生效的申请不能回 code:0")

			var e model.Employee
			require.NoError(t, db.First(&e, "staff_id = ?", staffID).Error)
			require.Equal(t, "原职位", e.Title, "审批被拒时员工资料不能被动过")

			var a model.CardModifyApply
			require.NoError(t, db.First(&a, "id = ?", tc.id).Error)
			require.Equal(t, "pending", a.Status, "审批被拒时申请必须留在 pending，否则会被当成已生效")
		})
	}
}

// TestCDNRefreshOnOverwritePaths 覆盖写路径的 CDN 刷新守门：
//  1. 素材采用（对象名 library/<素材ID>.<ext>）→ 刷新刚写入的 URL；
//  2. 小程序码重生成（对象名 wxacode/<staffID>.jpg）→ 刷新公开 URL；
//  3. 刷新失败只 [WARN] 记日志，接口仍返回 code:0（CDN 挂了不该让用户改图失败）。
//
// 背景（2026-10-23 修）：此前 refreshCDN 只挂在上传接口，而上传用随机对象名、
// 永不覆盖——真正会「同名换内容」的两条固定名路径反而一条都没接线。
// 未启用 CDN（refresher=nil）不炸由 TestAssetLibrary 覆盖：它用本地驱动 + nil
// refresher 走完整采用路径。
func TestCDNRefreshOnOverwritePaths(t *testing.T) {
	uploadDir, err := os.MkdirTemp("", "weichuan-upload-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })

	cfg := config.Config{
		UploadDir:     uploadDir,
		UploadBaseURL: "http://final",
		StorageDriver: "minio",
		StoragePublic: true, // 公开桶：小程序码返回公开 URL（私有桶的签名 URL 不该交给 CDN 刷）
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
		WXAppID:       "wx-appid-for-test",
		WXAppSecret:   "wx-secret-for-test",
	}

	// 小程序码要调微信外网接口：注入假生成器，只覆盖「生成 → 覆盖写 → 刷新」这条支线
	origGen := getWXACode
	getWXACode = func(wechat.Config, wechat.WXACodeParams) ([]byte, error) { return []byte("fake-jpeg"), nil }
	t.Cleanup(func() { getWXACode = origGen })

	ref := &fakeRefresher{}
	r := buildEngine(t, newSeedDB(t), cfg, fakeUploader{}, ref)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 1. 素材采用：对象名固定，重复采用 = 覆盖写 → 必须让 CDN 边缘失效
	_, body := c.do("POST", "/api/admin/assets/adopt", map[string]interface{}{"id": "icon-house"}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, []string{"http://final/p/library/icon-house.png"}, ref.urls,
		"采用后应刷新刚覆盖写的对象（而非上传的随机名对象）；写入侧接线后平台资源落 p/ 前缀")

	// 2. 小程序码：对象名固定 p/wxacode/<staffID>.jpg，TTL 到期重生成 = 覆盖写
	const staffID = 990001 // 偏僻 ID：小程序码缓存是进程级全局 map，避免与其它用例串扰
	t.Cleanup(func() { wxacodeDrop(staffID) })
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Equal(t, fmt.Sprintf("http://final/p/wxacode/%d.jpg?env=release", staffID),
		body["data"].(map[string]interface{})["url"])
	require.Equal(t, []string{
		"http://final/p/library/icon-house.png",
		fmt.Sprintf("http://final/p/wxacode/%d.jpg", staffID),
	}, ref.urls, "小程序码覆盖写后应刷新公开 URL（写入侧接线后带 p/ 前缀）")

	// 3. 刷新失败不冒泡：接口仍返回成功
	ref.err = errors.New("cdn down")
	_, body = c.do("POST", "/api/admin/assets/adopt", map[string]interface{}{"id": "icon-house"}, adminToken)
	require.EqualValues(t, 0, body["code"], "CDN 刷新失败不应让用户看到采用失败")
	require.Equal(t, 3, ref.calls, "失败也算一次尝试（有 [WARN] 日志可查）")
}

// TestWxacodeEnvVersionSettingDrivesParams 环境版本设置必须真的传到微信请求参数里，
// 并且 check_path 随之联动。
//
// 背景（2026-11-04）：小程序未发布正式版时，release + check_path=true 必然
// 41030 invalid page——验收期出不了码。设置项 `wxacode_env_version` 就是给这个
// 窗口用的：切 trial 后不再校验 page（体验版与现网页面集合不同，校验只会误拒）。
// 这条用例钉住「设置 → 参数」这段，避免设置项变成改了没反应的空开关。
func TestWxacodeEnvVersionSettingDrivesParams(t *testing.T) {
	cfg := config.Config{
		UploadDir:     t.TempDir(),
		UploadBaseURL: "http://final",
		StorageDriver: "minio",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
		WXAppID:       "wx-appid-for-test",
		WXAppSecret:   "wx-secret-for-test",
	}
	origGen := getWXACode
	var got []wechat.WXACodeParams
	getWXACode = func(_ wechat.Config, p wechat.WXACodeParams) ([]byte, error) {
		got = append(got, p)
		return []byte("fake-jpeg"), nil
	}
	t.Cleanup(func() { getWXACode = origGen })

	r := buildEngine(t, newSeedDB(t), cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	const staffID = 990003 // 偏僻 ID：小程序码缓存是进程级全局 map
	t.Cleanup(func() { wxacodeDrop(staffID) })

	// 缺省：release + 校验 page
	_, body := c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Len(t, got, 1)
	require.Equal(t, "release", got[0].EnvVersion)
	require.True(t, got[0].CheckPath, "正式版必须校验 page，否则配错页面要等用户扫码才发现")
	require.True(t, strings.HasSuffix(dataURL(body), "?env=release"),
		"码图 URL 必须带环境版本防缓存串版本：%v", body)

	// 同版本重复请求应命中缓存（不重复打微信）
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Len(t, got, 1, "同环境重复请求必须命中缓存")

	// 切体验版：不再校验 page（否则未发布正式版时又是 41030）；
	// 而且**不需要手工清缓存**——entry 记了生成时的 env，与当前设置不一致即视为未命中，
	// 否则后台改完设置要等 720 小时 TTL 才生效（「改了没反应」）。
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{
		"wxacode_env_version": "trial",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "写入设置失败：%v", body)

	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Len(t, got, 2, "切换环境版本后应自动重新生成，而不是等 TTL")
	require.Equal(t, "trial", got[1].EnvVersion)
	require.False(t, got[1].CheckPath, "体验版不该校验 page")
	require.True(t, strings.HasSuffix(dataURL(body), "?env=trial"),
		"切到体验版后 URL 必须换缓存键，不能让 CDN 继续喂正式版旧图：%v", body)
}

// TestPosterWxacodeUsesDistinctObjectKey 海报码与普通码必须落在**不同对象**上。
//
// 两者 scene 不同（普通码 staffId=N，海报码 &from=poster），共用
// wxacode/<staffID>.jpg 时后生成的那个会覆盖前者：海报码画完后，内存缓存里
// 默认码的 entry 仍指向同一对象 → 扫普通码被记成 poster（裂变榜虚高），
// 反过来则把海报流量记成普通扫码。**码都能打开、不报错**，只有对数据时才会发现。
//
// 内存缓存同样要分键（wxacodeCacheKey = staffId + 对象名后缀）：分键之前为了
// 躲开互相覆盖，海报码干脆不进缓存，代价是每次打开海报页都同步重走
// 「调微信 → 写对象存储 → 刷 CDN」——缓存分了键，两个目标一起满足。
func TestPosterWxacodeUsesDistinctObjectKey(t *testing.T) {
	cfg := config.Config{
		UploadDir:     t.TempDir(),
		UploadBaseURL: "http://final",
		StorageDriver: "minio",
		StoragePublic: true,
		JWTKey:        "test-jwt-key",
		AdminUser:     "admin",
		AdminPass:     "admin123456",
		WXAppID:       "wx-appid-for-test",
		WXAppSecret:   "wx-secret-for-test",
	}
	origGen := getWXACode
	var gotScenes []string
	getWXACode = func(_ wechat.Config, p wechat.WXACodeParams) ([]byte, error) {
		gotScenes = append(gotScenes, p.Scene)
		return []byte("fake-jpeg"), nil
	}
	t.Cleanup(func() { getWXACode = origGen })

	r := buildEngine(t, newSeedDB(t), cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)

	const staffID = 990002 // 偏僻 ID：小程序码缓存是进程级全局 map
	t.Cleanup(func() { wxacodeDrop(staffID) })

	// 普通码
	_, body := c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Equal(t, fmt.Sprintf("http://final/p/wxacode/%d.jpg?env=release", staffID),
		body["data"].(map[string]interface{})["url"])

	// 海报码：对象名带 _poster，且 scene 带来源标记
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d&from=poster", staffID), nil, "")
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.Equal(t, fmt.Sprintf("http://final/p/wxacode/%d_poster.jpg?env=release", staffID),
		body["data"].(map[string]interface{})["url"], "海报码不能复用普通码的对象名")

	// scene 口径：普通码只有 staffId，海报码多 &from=poster
	require.Equal(t, []string{
		fmt.Sprintf("staffId=%d", staffID),
		fmt.Sprintf("staffId=%d&from=poster", staffID),
	}, gotScenes)

	// 普通码重新请求仍走缓存（分键后海报码的 entry 顶不掉默认码的）
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d", staffID), nil, "")
	require.Equal(t, fmt.Sprintf("http://final/p/wxacode/%d.jpg?env=release", staffID),
		body["data"].(map[string]interface{})["url"])
	require.Len(t, gotScenes, 2, "第三次请求应命中缓存，不再调微信")

	// 海报码同样必须命中缓存：它是**每次打开海报页**都会请求的那个，
	// 一次 miss = 调微信 + 写存储 + 刷 CDN 三个同步外网往返，全压在海报页首屏上。
	// 分键之前这里每请求一次就多调一次微信（海报页「很慢」的直接原因）。
	_, body = c.do("GET", fmt.Sprintf("/api/wechat/wxacode?staffId=%d&from=poster", staffID), nil, "")
	require.Equal(t, fmt.Sprintf("http://final/p/wxacode/%d_poster.jpg?env=release", staffID),
		body["data"].(map[string]interface{})["url"])
	require.Len(t, gotScenes, 2, "海报码重复请求必须命中缓存（否则每次打开海报页都要重走一遍微信 + 存储 + CDN）")
}

// TestTokenRefresh 验证 refresh 端点（Body 流，小程序端）与令牌吊销：
//  1. 用 refresh 令牌换取新 access，且新 access 可用；
//  2. 垃圾 refresh / 把 access 当 refresh 均被拒绝（类型与签名校验）；
//  3. 员工改密后旧令牌立即失效（安全戳机制）。
//
// 注：PC 超管的 Cookie 流刷新由 TestCookieAuth 覆盖。
func TestTokenRefresh(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 建员工并登录，拿到双令牌（员工端 Body 流：token/refreshToken 在响应体）
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "王五", "phone": "13700000003", "email": "w@a.com", "title": "经理",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	empID := int64(body["staffId"].(float64))
	initPwd := body["initialPassword"].(string)

	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13700000003", "password": initPwd,
	}, "")
	require.EqualValues(t, 0, body["code"])
	access := body["token"].(string)
	refresh := body["refreshToken"].(string)
	require.NotEmpty(t, access)
	require.NotEmpty(t, refresh)
	require.EqualValues(t, 900, body["expiresIn"])

	// 用 refresh 换新的 access → 新 access 可访问员工接口
	_, body = c.do("POST", "/api/refresh", map[string]interface{}{"refreshToken": refresh}, "")
	require.EqualValues(t, 0, body["code"])
	newAccess := body["token"].(string)
	require.NotEmpty(t, newAccess)
	_, body = c.do("GET", "/api/employee/me", nil, newAccess)
	require.EqualValues(t, 0, body["code"])

	// 垃圾 refresh → 401
	_, body = c.do("POST", "/api/refresh", map[string]interface{}{"refreshToken": "not-a-token"}, "")
	require.EqualValues(t, 401, body["code"])

	// 把 access 当 refresh 用（类型不符）→ 401
	_, body = c.do("POST", "/api/refresh", map[string]interface{}{"refreshToken": access}, "")
	require.EqualValues(t, 401, body["code"])

	// 员工改密（用初始密码）→ 旧令牌立即失效
	_, body = c.do("PUT", "/api/employee/password", map[string]interface{}{
		"old": initPwd, "new": "newpass1",
	}, access)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/me", nil, access)
	require.EqualValues(t, 401, body["code"])

	_ = empID
}

// TestCookieAuth 验证 PC 后台的 httpOnly Cookie 鉴权路径：
//  1. 超管登录下发 access/refresh Cookie（HttpOnly + SameSite=Lax），且 body 不含 token；
//  2. 不带 Bearer、仅带 Cookie 即可访问受保护接口（浏览器自动携带的场景）；
//  3. /api/refresh 走 Cookie 流轮换新 access Cookie；
//  4. /api/logout 清除 Cookie，之后同 jar 访问 → 401。
func TestCookieAuth(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)

	// 1. 登录：下发 Cookie，body 无 token
	_, body := c.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, body["token"])
	var sawAccess bool
	for _, ck := range c.lastSetCookies {
		if ck.Name == "access_token" {
			sawAccess = true
			require.True(t, ck.HttpOnly, "access_token 必须 HttpOnly")
			require.Equal(t, http.SameSiteLaxMode, ck.SameSite, "SameSite=Lax 缓解 CSRF")
		}
		if ck.Name == "refresh_token" {
			require.True(t, ck.HttpOnly, "refresh_token 必须 HttpOnly")
		}
	}
	require.True(t, sawAccess, "应下发 access_token Cookie")

	// 2. 仅带 Cookie（无 Bearer）访问受保护接口 → 成功
	code, body := c.doWithCookie("GET", "/api/admin/employees", nil)
	require.Equal(t, 200, code)
	require.EqualValues(t, 0, body["code"])

	// 3. /api/refresh Cookie 流：轮换出新 access Cookie（不回传 token）
	_, body = c.doWithCookie("POST", "/api/refresh", nil)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, body["token"])
	_, body = c.doWithCookie("GET", "/api/admin/employees", nil)
	require.EqualValues(t, 0, body["code"])

	// 4. 登出：清 Cookie，之后同 jar 访问 → 401
	_, body = c.doWithCookie("POST", "/api/logout", nil)
	require.EqualValues(t, 0, body["code"])
	_, ok := c.cookies["access_token"]
	require.False(t, ok, "登出后 access_token 应从 jar 删除")
	_, body = c.doWithCookie("GET", "/api/admin/employees", nil)
	require.EqualValues(t, 401, body["code"])
}

// TestSingleDeviceRevocation 验证单设备精确吊销（会话黑名单，A3）：
//  1. 同一账号登录两次 = 两个独立会话（sid 不同），两个令牌均可用；
//  2. 设备 A 登出（携带其 Bearer）→ 只有 A 的 access 失效；
//  3. A 的 refresh 也失效（登出终结整条令牌链，刷新不换 sid）；
//  4. 设备 B 完全不受影响（与 token_version 账号级吊销的区别所在）。
func TestSingleDeviceRevocation(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 建员工（超管创建后需用初始密码登录）
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "赵六", "phone": "13600000004", "email": "z@a.com", "title": "技术",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	initPwd := body["initialPassword"].(string)

	login := func() (access, refresh string) {
		_, body := c.do("POST", "/api/employee/login", map[string]interface{}{
			"phone": "13600000004", "password": initPwd,
		}, "")
		require.EqualValues(t, 0, body["code"])
		return body["token"].(string), body["refreshToken"].(string)
	}

	// 设备 A / 设备 B 分别登录（两个会话）
	accessA, refreshA := login()
	accessB, refreshB := login()
	require.NotEqual(t, accessA, accessB, "两次登录应签发不同令牌")

	// 1. 两个令牌均可用
	_, body = c.do("GET", "/api/employee/me", nil, accessA)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/me", nil, accessB)
	require.EqualValues(t, 0, body["code"])

	// 2. 设备 A 登出 → 只吊销 A 的会话
	_, body = c.do("POST", "/api/logout", nil, accessA)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/me", nil, accessA)
	require.EqualValues(t, 401, body["code"], "登出设备的 access 应立即失效")

	// 3. A 的 refresh 同样失效（会话已终结，不能靠刷新绕过登出）
	_, body = c.do("POST", "/api/refresh", map[string]interface{}{"refreshToken": refreshA}, "")
	require.EqualValues(t, 401, body["code"], "登出设备的 refresh 应立即失效")

	// 4. 设备 B 不受影响
	_, body = c.do("GET", "/api/employee/me", nil, accessB)
	require.EqualValues(t, 0, body["code"])

	// B 的 refresh 仍可正常换发（其 sid 未被吊销），且换出的新 access 可用
	_, body = c.do("POST", "/api/refresh", map[string]interface{}{"refreshToken": refreshB}, "")
	require.EqualValues(t, 0, body["code"])
	newAccessB := body["token"].(string)
	require.NotEmpty(t, newAccessB)
	_, body = c.do("GET", "/api/employee/me", nil, newAccessB)
	require.EqualValues(t, 0, body["code"])
}

// newSeedDB 建一个 SQLite 库并 seed 超管，供成功路径测试装配路由。
func newSeedDB(t *testing.T) *gorm.DB {
	tmpDB, err := os.CreateTemp("", "weichuan-test-*.db")
	require.NoError(t, err)
	dbPath := tmpDB.Name()
	require.NoError(t, tmpDB.Close())
	t.Cleanup(func() { os.Remove(dbPath) })
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(model.All()...))
	require.NoError(t, db.Create(&model.Company{ID: 1, Name: "廊坊市朗汇机电设备有限公司", ShortName: "朗汇机电", Status: "enabled"}).Error)
	return db
}

// TestBuildEngineRegistersSetupRoutes 守 buildEngine 与两个 cmd/main.go 的路由装配对齐。
//
// cmd/devserver/main_test.go 的 TestDevRoutesMatchProduction 只比 server 与 devserver
// 两个入口，比不到这里——而 buildEngine 才是 SQLite/MySQL parity 与绝大多数集成测试
// 实际跑的引擎。setup.RegisterStatus 漏挂时，前端启动探测 /api/setup/status 拿到 404，
// 被当成「已配置」吞掉，测试全绿但线上那条探测分支从未被覆盖。行为级断言而非源码
// 断言：删掉注册即 404，本测试必红。
func TestBuildEngineRegistersSetupRoutes(t *testing.T) {
	r := setupSQLiteEngine(t)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/setup/status", nil))
	require.Equal(t, http.StatusOK, rec.Code, "buildEngine 必须挂 /api/setup/status")
	require.Contains(t, rec.Body.String(), `"configured"`)

	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/setup", nil))
	require.Equal(t, http.StatusFound, rec.Code, "buildEngine 必须挂安装向导的 /setup 别名")
	require.Equal(t, "/", rec.Header().Get("Location"))
}

// TestHealthzRootOK 根路径是纯索引页：恒 200、列出子端点，不做健康判断。
// 保留它不是为兼容，是为「发现」——人手 curl 时一眼看到该用哪个子端点；
// 同时给 Nginx 的 auto_redirect 一个 200 的落点（否则 301 会打回后端形成循环）。
func TestHealthzRootOK(t *testing.T) {
	db := newSeedDB(t)
	r := New(db)
	code, body := newTestClient(r, t).do("GET", "/healthz", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "ok", body["status"])
	require.Equal(t, true, body["configured"])
	require.Nil(t, body["db"], "索引页不查 DB，不应有 db 字段")
	eps, ok := body["endpoints"].(map[string]interface{})
	require.True(t, ok, "根路径应列出子端点")
	require.Equal(t, "/healthz/live", eps["live"])
	require.Equal(t, "/healthz/ready", eps["ready"])
}

// TestHealthzRootIgnoresDB 索引页在 DB 挂掉时仍返回 200——这是刻意的设计，不是缺陷。
//
// 反过来说：**绝不能拿 /healthz 做告警**，DB 挂了它照样绿，监控会静默失效。
// 告警与编排一律打 /healthz/ready。这条测试的作用就是把「恒 200」这个约定钉死，
// 将来有人「顺手」给索引页加一句 SELECT 1 时，它会立刻红。
func TestHealthzRootIgnoresDB(t *testing.T) {
	db := closedDB(t)
	r := New(db)
	code, body := newTestClient(r, t).do("GET", "/healthz", nil, "")
	require.Equal(t, http.StatusOK, code, "索引页不查 DB，DB 挂了也应 200")
	require.Equal(t, "ok", body["status"])
	require.Nil(t, body["db"])
}

// TestHealthzReadyOK 就绪探针：DB 可达时 200 且声明 db=up。
// docker-compose 的 backend healthcheck 与 alert_check.sh 的 R1 都依赖它。
func TestHealthzReadyOK(t *testing.T) {
	db := newSeedDB(t)
	r := New(db)
	code, body := newTestClient(r, t).do("GET", "/healthz/ready", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "ok", body["status"])
	require.Equal(t, "up", body["db"])
}

// closedDB 返回一个底层连接已关闭的库，使后续 Exec 必然失败。
func closedDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB.Close())
	return db
}

// TestHealthzReadyDBDown DB 不可达时就绪探针必须返回 503 且声明 db=down，
// 而不是伪装成健康的 200——否则负载均衡会把流量继续打给一个查不了库的实例。
func TestHealthzReadyDBDown(t *testing.T) {
	db := closedDB(t)
	r := New(db)
	code, body := newTestClient(r, t).do("GET", "/healthz/ready", nil, "")
	require.Equal(t, http.StatusServiceUnavailable, code)
	require.Equal(t, "degraded", body["status"])
	require.Equal(t, "down", body["db"])
}

// TestHealthzLiveIgnoresDB 存活探针绝不查 DB。
//
// 这是本次拆分的目的：DB 故障时进程本身是健康的，liveness 若也报错，
// 编排会不停重启容器——而重启对「数据库连不上」毫无帮助，只会让服务反复
// 起停、日志被冲掉、排障更难。K8s 官方文档明确要求 liveness 不检查外部依赖。
func TestHealthzLiveIgnoresDB(t *testing.T) {
	db := closedDB(t)
	r := New(db)
	code, body := newTestClient(r, t).do("GET", "/healthz/live", nil, "")
	require.Equal(t, http.StatusOK, code, "DB 挂了 liveness 仍须 200")
	require.Equal(t, "ok", body["status"])
	require.Nil(t, body["db"], "liveness 不应报告任何依赖状态")
}

// TestHealthzTrailingSlashAndHead 探活端点必须对尾斜杠和 HEAD 都返回 200，
// 不能 301。这是线上 ERR_TOO_MANY_REDIRECTS 的回归测试：
// 只注册 /healthz 时，上游收到 /healthz/ 会 301 回 /healthz；若反代又把
// /healthz 改写成 /healthz/（宝塔目标URL 末尾多一个 /），两边互相踢皮球，
// 浏览器在 20 次后放弃。所有组合都必须是终态 200，不能有跳转。
//
// 子端点（/healthz/live、/healthz/ready）在 Nginx 侧天然免疫该循环——它们比
// 反代前缀 /healthz/ 长，不是「父路径」，不会触发 auto_redirect。这里一并断言，
// 避免将来有人把它们改成只注册 GET 或只注册一个形态。
func TestHealthzTrailingSlashAndHead(t *testing.T) {
	db := newSeedDB(t)
	r := New(db)
	cli := newTestClient(r, t)

	for _, tc := range []struct{ method, path string }{
		{"GET", "/healthz"},
		{"GET", "/healthz/"},
		{"HEAD", "/healthz"},
		{"HEAD", "/healthz/"},
		{"GET", "/healthz/live"},
		{"HEAD", "/healthz/live"},
		{"GET", "/healthz/ready"},
		{"HEAD", "/healthz/ready"},
	} {
		code, _ := cli.do(tc.method, tc.path, nil, "")
		require.Equal(t, http.StatusOK, code,
			"%s %s 必须直接返回 200；若为 301 说明该组合没注册，反代改写路径时会与 Gin 的 RedirectTrailingSlash 形成死循环", tc.method, tc.path)
	}
}

// ===== 多租户第一期：数据隔离 + 两级后台 =====
//
// 覆盖点：
//  1. 平台超管登录 → isPlatform=true、companyId=0；可开通企业（一并建企业管理员）；
//  2. 企业管理员登录 → companyId=企业、isPlatform=false；只能看/改本企业数据；
//  3. 公开内容接口缺省落 1 号租户（朗汇），?companyId= 可切；企业停用即拒；
//  4. 越权防护：企业管理员访问企业管理接口 403、改不到别家分类/员工；
//  5. 申请流按租户归属：默认落朗汇，显式 companyId 落指定企业，审核后员工落到同企业。
func TestMultiTenantIsolation(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)

	// ===== 1. 平台超管登录与身份 =====
	_, body := plat.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["isPlatform"])
	require.EqualValues(t, 0, body["companyId"])

	_, body = plat.doWithCookie("GET", "/api/admin/me", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["data"].(map[string]interface{})["isPlatform"])

	// 平台超管在朗汇（缺省目标租户）建一个分类
	_, body = plat.doWithCookie("POST", "/api/admin/categories", map[string]interface{}{"name": "朗汇分类A"})
	require.EqualValues(t, 0, body["code"])
	weichuanCatID := int64(body["data"].(map[string]interface{})["id"].(float64))
	require.NotZero(t, weichuanCatID)

	// ===== 2. 开通企业 2（一并建企业管理员；简称种子公司信息 + 侧边栏品牌名） =====
	// 显式 seedCategories=false：本用例要验的是**租户隔离**，乙公司一开始就该是空的，
	// 后面每条断言（「看不到别家分类」「?companyId=2 只看到自己的」）都是拿 0/1 在数。
	// 让业绩分类模板进来会把这套计数全改成「8 + n」，隔离意图被淹掉。
	// 模板本身由 TestCreateCompanySeedsCategoryTemplate 专门覆盖（含「必须落在新企业名下」）。
	_, body = plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "测试乙公司", "shortName": "乙公司简称", "adminUsername": "comp2", "adminPassword": "comp2pass",
		"seedCategories": false,
	})
	require.EqualValues(t, 0, body["code"])
	comp2ID := int64(body["data"].(map[string]interface{})["id"].(float64))
	require.NotZero(t, comp2ID)
	require.Equal(t, "乙公司简称", body["data"].(map[string]interface{})["shortName"], "创建响应应回显企业简称")

	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.EqualValues(t, 0, body["code"])
	comps := body["data"].([]interface{})
	require.Len(t, comps, 2, "应有朗汇 + 乙公司两个租户")
	for _, item := range comps {
		m := item.(map[string]interface{})
		if int64(m["id"].(float64)) == comp2ID {
			require.Equal(t, "乙公司简称", m["shortName"], "企业列表应返回简称")
		}
	}

	// ===== 3. 企业管理员登录与隔离 =====
	comp2 := newTestClient(r, t)
	_, body = comp2.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "comp2", "password": "comp2pass",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["isPlatform"])
	require.EqualValues(t, comp2ID, body["companyId"])
	require.Equal(t, "测试乙公司", body["companyName"])
	require.Equal(t, "乙公司简称", body["companyShortName"], "登录响应应带企业简称（侧边栏品牌名）")

	// /api/admin/me 同样返回简称（页面刷新 hydration 用）
	_, body = comp2.doWithCookie("GET", "/api/admin/me", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "乙公司简称", body["data"].(map[string]interface{})["companyShortName"])

	// 开通时填写的简称种子为公司信息简称的初始值（企业管理员登录后在此基础上完善）
	_, body = comp2.doWithCookie("GET", "/api/admin/company-info", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "乙公司简称", body["data"].(map[string]interface{})["shortName"])

	// 企业管理员看不到朗汇的分类（空列表），也看不到企业管理入口
	_, body = comp2.doWithCookie("GET", "/api/admin/categories", nil)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, body["data"].([]interface{}), 0, "企业管理员不应看到别家分类")

	_, body = comp2.doWithCookie("GET", "/api/admin/companies", nil)
	require.EqualValues(t, 403, body["code"], "企业管理员不得访问企业管理接口")

	// 企业管理员在自己的租户里建分类 → 仅自己可见
	_, body = comp2.doWithCookie("POST", "/api/admin/categories", map[string]interface{}{"name": "乙分类"})
	require.EqualValues(t, 0, body["code"])
	_, body = comp2.doWithCookie("GET", "/api/admin/categories", nil)
	list := body["data"].([]interface{})
	require.Len(t, list, 1)
	require.Equal(t, "乙分类", list[0].(map[string]interface{})["name"])

	// 平台超管用 ?companyId=2 能看到乙公司的分类
	_, body = plat.doWithCookie("GET", "/api/admin/categories?companyId=2", nil)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, body["data"].([]interface{}), 1)

	// ===== 4. 公开内容接口：缺省朗汇，?companyId= 可切 =====
	_, body = plat.do("GET", "/api/achievements", nil, "")
	require.EqualValues(t, 0, body["code"])
	cats := body["categories"].([]interface{})
	require.Len(t, cats, 1)
	require.Equal(t, "朗汇分类A", cats[0].(map[string]interface{})["name"])

	_, body = plat.do("GET", "/api/achievements?companyId=2", nil, "")
	require.EqualValues(t, 0, body["code"])
	cats = body["categories"].([]interface{})
	require.Len(t, cats, 1)
	require.Equal(t, "乙分类", cats[0].(map[string]interface{})["name"])

	// 不存在的租户 → 明确拒绝
	_, body = plat.do("GET", "/api/achievements?companyId=99", nil, "")
	require.EqualValues(t, 1, body["code"])

	// 企业公开信息（小程序申请页展示申请目标用）：缺省朗汇，?companyId= 可切
	_, body = plat.do("GET", "/api/company", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "廊坊市朗汇机电设备有限公司", body["data"].(map[string]interface{})["name"])
	_, body = plat.do("GET", "/api/company?companyId=2", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "测试乙公司", body["data"].(map[string]interface{})["name"])
	_, body = plat.do("GET", "/api/company?companyId=99", nil, "")
	require.EqualValues(t, 1, body["code"])

	// ===== 5. 越权修改防护 =====
	// 企业管理员改不到朗汇的分类
	_, body = comp2.doWithCookie("PUT", "/api/admin/categories/"+fmt.Sprint(weichuanCatID), map[string]interface{}{"name": "被篡改"})
	require.EqualValues(t, 1, body["code"])
	_, body = plat.doWithCookie("GET", "/api/admin/categories", nil)
	cats = body["data"].([]interface{})
	require.Equal(t, "朗汇分类A", cats[0].(map[string]interface{})["name"], "别家分类不应被改")

	// 平台超管手动建一个朗汇员工；企业管理员禁不掉他
	_, body = plat.doWithCookie("POST", "/api/admin/employees", map[string]interface{}{
		"name": "朗汇员工", "phone": "13900000001", "title": "工程师",
	})
	require.EqualValues(t, 0, body["code"])
	weichuanStaff := int64(body["staffId"].(float64))

	_, body = comp2.doWithCookie("GET", "/api/admin/employees", nil)
	require.Len(t, body["data"].([]interface{}), 0, "企业管理员不应看到别家员工")

	_, body = comp2.doWithCookie("POST", "/api/admin/employees/"+fmt.Sprint(weichuanStaff)+"/disable", nil)
	// 现在越权禁用会明确报「未找到」（RowsAffected==0），而不是像从前那样回 ok 假装成功——
	// 静默成功的代价是管理员无从察觉自己的操作压根没生效。隔离本身不变：员工仍是 enabled。
	require.EqualValues(t, 1, body["code"])
	_, body = plat.doWithCookie("GET", "/api/admin/employees", nil)
	emps := body["data"].([]interface{})
	require.Equal(t, "enabled", emps[0].(map[string]interface{})["status"], "越权禁用不应生效")

	// 平台超管 ?companyId=1 只看朗汇员工
	_, body = plat.doWithCookie("GET", "/api/admin/employees?companyId=1", nil)
	require.Len(t, body["data"].([]interface{}), 1)

	// ===== 6. 申请流按租户归属 =====
	// 默认申请 → 落朗汇；企业管理员看不到
	_, body = plat.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "默认申请人", "phone": "13800000002", "title": "销售",
	}, "")
	require.EqualValues(t, 0, body["code"])
	_, body = comp2.doWithCookie("GET", "/api/admin/apply/open", nil)
	require.Len(t, body["data"].([]interface{}), 0)

	// 显式 companyId=2 的申请 → 企业管理员可见并可审核
	_, body = plat.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "乙公司申请人", "phone": "13800000003", "phone2": "13800000033", "title": "销售", "companyId": comp2ID,
	}, "")
	require.EqualValues(t, 0, body["code"])
	_, body = comp2.doWithCookie("GET", "/api/admin/apply/open", nil)
	applies := body["data"].([]interface{})
	require.Len(t, applies, 1)
	applyID := int64(applies[0].(map[string]interface{})["id"].(float64))

	_, body = comp2.doWithCookie("POST", "/api/admin/apply/open/"+fmt.Sprint(applyID)+"/approve", nil)
	require.EqualValues(t, 0, body["code"])
	newStaff := int64(body["staffId"].(float64))
	require.NotZero(t, newStaff)

	// 审核出的员工落在乙公司：企业管理员列表可见，朗汇列表不可见
	_, body = comp2.doWithCookie("GET", "/api/admin/employees", nil)
	require.Len(t, body["data"].([]interface{}), 1)
	_, body = plat.doWithCookie("GET", "/api/admin/employees?companyId=1", nil)
	require.Len(t, body["data"].([]interface{}), 1, "朗汇仍只有手动建的那个员工")

	// 公开名片按员工归属企业取公司信息（乙公司的 CompanyInfo 为空但可读）；
	// 同时校验申请里填的第二个手机号已随审核落到员工资料（名片联系表第二行要用）
	_, body = plat.do("GET", "/api/card?staffId="+fmt.Sprint(newStaff), nil, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, comp2ID, body["company"].(map[string]interface{})["companyId"])
	require.Equal(t, "13800000033", body["employee"].(map[string]interface{})["phone2"])

	// ===== 7. 企业停用：管理员不能登录 =====
	_, body = plat.doWithCookie("POST", "/api/admin/companies/"+fmt.Sprint(comp2ID)+"/status", map[string]interface{}{"status": "disabled"})
	require.EqualValues(t, 0, body["code"])

	_, body = comp2.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "comp2", "password": "comp2pass",
	}, "")
	require.EqualValues(t, 2, body["code"], "企业停用后管理员不能登录")

	// 停用企业的公开内容也被拒
	_, body = plat.do("GET", "/api/achievements?companyId=2", nil, "")
	require.EqualValues(t, 1, body["code"])

	// 恢复启用 → 可再登录
	_, body = plat.doWithCookie("POST", "/api/admin/companies/"+fmt.Sprint(comp2ID)+"/status", map[string]interface{}{"status": "enabled"})
	require.EqualValues(t, 0, body["code"])
	_, body = comp2.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "comp2", "password": "comp2pass",
	}, "")
	require.EqualValues(t, 0, body["code"])

	// ===== 8. 编辑企业（名称/简称）与简称解耦 =====
	_, body = plat.doWithCookie("PUT", "/api/admin/companies/"+fmt.Sprint(comp2ID), map[string]interface{}{
		"name": "测试乙公司改名后", "shortName": "乙司",
	})
	require.EqualValues(t, 0, body["code"])

	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.EqualValues(t, 0, body["code"])
	for _, item := range body["data"].([]interface{}) {
		m := item.(map[string]interface{})
		if int64(m["id"].(float64)) == comp2ID {
			require.Equal(t, "测试乙公司改名后", m["name"])
			require.Equal(t, "乙司", m["shortName"], "编辑后列表应返回新简称")
		}
	}

	// 公司信息里的简称不随编辑变化（两个简称相互独立：公司信息简称仅小程序展示）
	_, body = comp2.doWithCookie("GET", "/api/admin/company-info", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "乙公司简称", body["data"].(map[string]interface{})["shortName"], "编辑企业不应回写公司信息简称")

	// 企业管理员重新登录：侧边栏品牌名取改后的简称
	_, body = comp2.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "comp2", "password": "comp2pass",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "乙司", body["companyShortName"])
}

// TestHomeLayoutTenantIsolation 主题两轴（style_id / brand_color_id）的租户语义。
//
// 2026-11-12 用户提问触发：「每个企业初始都是默认的整体风格为标准均衡，品牌配色为默认色吧，
// 不会互相影响吧」——两件事都要用测试钉住，不能靠读代码的口头结论：
//
//  1. **初始值**：新建企业只写 CompanyID + Order（见 companies.go 的开通事务），
//     style_id 靠 DB 默认落 'default'，brand_color_id 保持 NULL。
//     注意 NULL 不是「没设置」，它的语义就是「用该风格的默认色」——端上
//     normalizeBrand(null) 同样返回 null，两处一致。若哪天有人把默认值改成字面量
//     "default"，前端 normalizeBrand 会把它当未知值丢掉（白名单里没有 default 这一档），
//     表面看没坏，实际是两套语义各说各话，所以这里把 NULL 显式断言下来。
//  2. **隔离**：三处合力——targetCompanyID 对企业管理员强制取 JWT 里的租户（不可用
//     ?companyId= 越权）、读写都带 company_id 条件、home_layouts 上有
//     uk_home_layout_company 唯一索引。改一家不能动另一家。
//
// 访客侧（/api/home-layout）也一并验：它走 publicCompanyID(?companyId=，缺省 1 号租户)，
// 与后台读的是同一张表的不同租户行。
func TestHomeLayoutTenantIsolation(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)

	_, body := plat.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	// 开通乙公司（不灌分类模板，本用例不关心分类）
	_, body = plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "主题隔离乙公司", "shortName": "乙司主题",
		"adminUsername": "theme2", "adminPassword": "theme2pass",
		"seedCategories": false,
	})
	require.EqualValues(t, 0, body["code"])
	comp2ID := int64(body["data"].(map[string]interface{})["id"].(float64))
	comp2Path := fmt.Sprintf("/api/admin/home-layout?companyId=%d", comp2ID)

	// ===== 1. 新企业初始值：标准均衡 + 默认色 =====
	_, body = plat.doWithCookie("GET", comp2Path, nil)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, "default", d["styleId"], "新企业的默认整体风格必须是标准均衡")
	require.Nil(t, d["brandColorId"], "默认色以 NULL 存储（= 用该风格自带默认色），不是字面量 \"default\"")
	// 新企业没有 home_layout 行，走的是 handler 的缺省兜底。裁切比例必须是 none——
	// 若默认改成某个固定比例，所有新企业从第一天起封面就被裁，且没有任何配置动作。
	require.Equal(t, "none", d["featuredRatio"], "新企业缺省裁切比例必须 none（原图不裁切）")
	require.True(t, d["templateEntitled"].(bool),
		"测试环境应默认全开通高级款（Features 为空 = 全开）；这条前提变了，下面访客侧断言要跟着改")

	// 1 号租户同样是 default / NULL（存量行也走同一默认）
	_, body = plat.doWithCookie("GET", "/api/admin/home-layout", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "default", body["data"].(map[string]interface{})["styleId"])
	require.Nil(t, body["data"].(map[string]interface{})["brandColorId"])

	// ===== 2. 改 1 号租户 → 乙公司不受影响 =====
	_, body = plat.doWithCookie("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "warm", "brandColorId": "brand-crimson",
	})
	require.EqualValues(t, 0, body["code"], "保存高级组合应成功（测试环境已全开通）")

	_, body = plat.doWithCookie("GET", comp2Path, nil)
	d = body["data"].(map[string]interface{})
	require.Equal(t, "default", d["styleId"], "改 1 号租户把乙公司的风格带跑了")
	require.Nil(t, d["brandColorId"], "改 1 号租户把乙公司的配色带跑了")

	// ===== 3. 改乙公司 → 1 号租户不受影响 =====
	_, body = plat.doWithCookie("PUT", comp2Path, map[string]interface{}{"styleId": "ink"})
	require.EqualValues(t, 0, body["code"])

	_, body = plat.doWithCookie("GET", "/api/admin/home-layout", nil)
	require.Equal(t, "warm", body["data"].(map[string]interface{})["styleId"],
		"改乙公司把 1 号租户的风格带跑了")
	require.Equal(t, "brand-crimson",
		body["data"].(map[string]interface{})["brandColorId"].(string),
		"改乙公司把 1 号租户的配色带跑了")

	// 乙公司只提交了 styleId，色系应保持 NULL（没提交的字段不能被顺手写脏）
	_, body = plat.doWithCookie("GET", comp2Path, nil)
	require.Equal(t, "ink", body["data"].(map[string]interface{})["styleId"])
	require.Nil(t, body["data"].(map[string]interface{})["brandColorId"],
		"只提交 styleId 时不该顺带写 brand_color_id")

	// ===== 4. 访客侧按租户分发（响应是根级，不在 data 里）=====
	guest := newTestClient(r, t)
	_, body = guest.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "warm", body["styleId"], "访客（缺省 1 号租户）应看到 1 号租户自己的主题")

	_, body = guest.do("GET", fmt.Sprintf("/api/home-layout?companyId=%d", comp2ID), nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "none", body["featuredRatio"], "乙公司未配过裁切比例，公开接口必须下发 none（原图不裁切）")
	require.Equal(t, "ink", body["styleId"], "访客带 companyId 时应看到该企业自己的主题")
	require.Nil(t, body["brandColorId"])
}

// TestCompanyShortNameDefault 企业简称缺省值：企业管理里未设置简称（留空/纯空白）时，
// company.short_name 回落「微传名片」（侧边栏品牌名）；公司信息简称不跟随该缺省值
// （留空 → 小程序顶栏展示企业全称），两个简称相互独立。
func TestCompanyShortNameDefault(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)

	_, body := plat.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	// 不填简称开通 → company.short_name 缺省「微传名片」
	_, body = plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "缺省简称公司", "adminUsername": "defcomp", "adminPassword": "defpass",
	})
	require.EqualValues(t, 0, body["code"])
	compID := int64(body["data"].(map[string]interface{})["id"].(float64))
	require.Equal(t, "微传名片", body["data"].(map[string]interface{})["shortName"], "未填简称应回落缺省值")

	// 企业管理员登录：companyShortName 取缺省值（侧边栏「微传名片 · 管理后台」）
	defc := newTestClient(r, t)
	_, body = defc.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "defcomp", "password": "defpass",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "微传名片", body["companyShortName"])

	// 公司信息简称不跟随缺省值：留空 → 小程序展示企业全称
	_, body = defc.doWithCookie("GET", "/api/admin/company-info", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "", body["data"].(map[string]interface{})["shortName"])

	// 编辑时清空（纯空白）简称 → 同样回落缺省值
	_, body = plat.doWithCookie("PUT", "/api/admin/companies/"+fmt.Sprint(compID), map[string]interface{}{
		"name": "缺省简称公司", "shortName": "   ",
	})
	require.EqualValues(t, 0, body["code"])
	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.EqualValues(t, 0, body["code"])
	for _, item := range body["data"].([]interface{}) {
		m := item.(map[string]interface{})
		if int64(m["id"].(float64)) == compID {
			require.Equal(t, "微传名片", m["shortName"], "清空简称后应回落缺省值")
		}
	}
}

// TestCompanyProfileRefSchemeTolerated 钉住「http 外链照常保存」与「非法时点名到字段」。
//
// 客户兜底视频是 `http://qiniu.../video-langhui.mp4`，平台基址是 https 的同一个域名。
// 本平台对象公开基址均为 https，这类 http 地址只可能是手工填写的第三方直链，
// 按外链原样保留；而同 host 的 https 地址若剥不出对象键，则是基址配错或历史形态，
// 必须显式拒绝（不再做 scheme 交换兼容）。顺带钉住「非法时点名到字段」——
// 三个字段共用一句文案，线上只能靠猜是哪一处。
func TestCompanyProfileRefSchemeTolerated(t *testing.T) {
	// 基址用域名根：七牛 / S3 那类部署就是这么配的（带 /uploads 路径的是本地磁盘形态，
	// 那种配置下「同 host 但不在该路径下」会被「绝不猜键」规则拒掉，属另一码事）。
	r := setupSQLiteEngine(t, func(c *config.Config) {
		c.UploadBaseURL = "https://cdn.example.com"
	})
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	put := func(videoURL string) map[string]interface{} {
		_, b := c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
			"introText":      "简介",
			"videoSource":    "channels",
			"videoChannelId": "sphABC",
			"videoFeedId":    "feed-1",
			"videoUrl":       videoURL,
		}, tok)
		return b
	}

	// ① 存量 http 址（与基址同 host、只差协议）：必须存得进去
	b := put("http://cdn.example.com/x.mp4")
	require.EqualValues(t, 0, b["code"], "存量 http 地址不该被拒，响应：%v", b)

	// ② 读回一致：剥出来的相对部分没有归属前缀（历史对象），按原值保留，不能凭空改写成键
	_, gb := c.do("GET", "/api/admin/company-profile", nil, tok)
	require.EqualValues(t, "http://cdn.example.com/x.mp4",
		gb["data"].(map[string]interface{})["videoUrl"])

	// ③ 同 host 的 https 址若剥不出键必须拒（不再交换 scheme 猜历史对象）
	require.EqualValues(t, 1, put("https://cdn.example.com/x.mp4")["code"])

	// ③-b 异域 https 外链照常保存
	require.EqualValues(t, 0, put("https://other.example.com/x.mp4")["code"])

	// ④ 真非法（路径穿越）时点名到「封面图」，而不是「视频或封面」让人猜
	_, b = c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
		"videoSource": "none", "cover": "../../etc/passwd",
	}, tok)
	require.EqualValues(t, 1, b["code"], "响应：%v", b)
	require.Contains(t, b["msg"], "封面图")
}

// TestCompanyProfileQiniuHTTPWithPathBase 钉住 2026-11-19 线上报障的接口级行为：
// 平台基址带七牛空间目录（https://<CDN>/aitel），客户兜底地址是同 host 根路径下的
// http 直链（http://<CDN>/video-langhui.mp4）——必须能保存且原样保留。
//
// 《TestCompanyProfileRefSchemeTolerated》用的是域名根基址，只覆盖了「仅协议不同」；
// 带路径基址时 host 相同、路径不同，仍会撞同源守门。这条用例打到 HTTP 出口，
// 测的是「点保存成功」这个承诺本身，不是只测归一工具函数。
func TestCompanyProfileQiniuHTTPWithPathBase(t *testing.T) {
	r := setupSQLiteEngine(t, func(c *config.Config) {
		c.UploadBaseURL = "https://qiniu.zhiyuanxingqiu.cn/aitel"
	})
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	const link = "http://qiniu.zhiyuanxingqiu.cn/video-langhui.mp4"
	_, b := c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
		"introText":        "简介",
		"videoSource":      "channels",
		"videoChannelId":   "sphABC",
		"videoUrl":         link,
		"videoFallbackUrl": true,
	}, tok)
	require.EqualValues(t, 0, b["code"], "线上这条 http 兜底直链必须存得进去，响应：%v", b)

	// 读回原样：不能被猜键改写成 /uploads/... 或补上 /aitel 前缀。
	_, gb := c.do("GET", "/api/admin/company-profile", nil, tok)
	require.EqualValues(t, link,
		gb["data"].(map[string]interface{})["videoUrl"])

	// 反向：同 host + 带路径基址下的 https 非法址仍要拒，放宽只给 http。
	_, bad := c.do("PUT", "/api/admin/company-profile", map[string]interface{}{
		"videoSource": "none",
		"videoUrl":    "https://qiniu.zhiyuanxingqiu.cn/other/x.mp4",
	}, tok)
	require.EqualValues(t, 1, bad["code"], "https 同源推不出键仍要拒：%v", bad)
}
