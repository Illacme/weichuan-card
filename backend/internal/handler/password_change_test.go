package handler

import (
	"bytes"
	"errors"
	"log"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 改密码接口两处历史缺陷的守门：
//  1. db.First 不判 Error —— DB 抖动 / 记录被删时拿空哈希去比，一律报「原密码错误」，
//     既让当事人反复怀疑记错密码，也让真正的 DB 故障没有任何日志留痕；
//  2. 失败分支不烧 CheckPasswordDummy —— 「查不到就快返回」是可测量的时序信号。
//
// staffId/adminId 来自已鉴权 token，不像登录那样可被字典枚举，所以这里允许
// 「记录不存在」与「DB 故障」用不同文案（前者统一成密码错误、不暴露内部状态，
// 后者单独报「修改失败」并留痕）。两条失败路径都必须烧一次 bcrypt 抹平时序。

// injectNthLookupFailure 让「针对 Dest 类型的第 n 次查询」失败。
// 鉴权中间件的 TokenVersion 与 handler 内 db.First 查的是同一张表同一条件，
// 无法靠 SQL 区分，只能靠调用顺序：中间件第 1 次、handler 第 2 次。
func injectNthLookupFailure(t *testing.T, db *gorm.DB, dest any, nth int32, err error) {
	t.Helper()
	const cb = "test:inject_password_lookup_failure"
	var hits int32
	require.NoError(t, db.Callback().Query().Before("gorm:query").Register(cb, func(tx *gorm.DB) {
		switch dest.(type) {
		case *model.Admin:
			if _, ok := tx.Statement.Dest.(*model.Admin); !ok {
				return
			}
		case *model.Employee:
			if _, ok := tx.Statement.Dest.(*model.Employee); !ok {
				return
			}
		}
		if atomic.AddInt32(&hits, 1) == nth {
			tx.AddError(err)
		}
	}))
	t.Cleanup(func() { _ = db.Callback().Query().Remove(cb) })
}

// 超管改密：handler 的 db.First 命中 DB 故障 → 报「修改失败」而非「原密码错误」，
// 且日志留痕（运维能看到真实原因），口令不得被写入。
func TestAdminPasswordChangeDBFailureNotMisreported(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	token := loginAdmin(t, c)

	injectNthLookupFailure(t, db, &model.Admin{}, 2, errors.New("injected db failure"))

	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(prev)

	_, body := c.do("PUT", "/api/admin/password", map[string]interface{}{
		"old": "admin123456", "new": "hacked123",
	}, token)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "修改失败，请稍后重试", body["msg"],
		"DB 故障不能伪装成「原密码错误」")
	require.Contains(t, buf.String(), "[ADMIN][ERROR] 修改密码", "DB 故障必须留痕：%q", buf.String())
	require.Contains(t, buf.String(), "injected db failure", "日志要带真实原因给运维：%q", buf.String())

	// 注入移除前先确认口令没被写坏：用老密码仍能登录
	probe := newTestClient(r, t)
	_, relogin := probe.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "admin", "password": "admin123456",
	}, "")
	require.EqualValues(t, 0, relogin["code"], "写库前的失败不能改动口令")
}

// 记录不存在（删除中的竞态）：对外与密码错误同文案，不暴露「账号记录已不存在」，
// 同样不得写库。用 gorm.ErrRecordNotFound 注入 handler 那次查询模拟。
func TestAdminPasswordChangeRecordNotFoundStaysOpaque(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	token := loginAdmin(t, c)

	injectNthLookupFailure(t, db, &model.Admin{}, 2, gorm.ErrRecordNotFound)

	_, body := c.do("PUT", "/api/admin/password", map[string]interface{}{
		"old": "admin123456", "new": "hacked123",
	}, token)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "原密码错误", body["msg"],
		"记录不存在要与密码错误同文案，不向端上暴露内部状态")
}

// 员工改密同样要判 db.First 错误，不能把 DB 故障报成「原密码错误」。
func TestEmployeePasswordChangeDBFailureNotMisreported(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, emp := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "改密测试", "phone": "13700000088", "title": "员工",
	}, adminToken)
	require.EqualValues(t, 0, emp["code"])
	initPwd := emp["initialPassword"].(string)

	// 用独立 client 登录员工，避免顶掉主 client 的 cookie jar
	empClient := newTestClient(r, t)
	_, login := empClient.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13700000088", "password": initPwd,
	}, "")
	require.EqualValues(t, 0, login["code"])
	access := login["token"].(string)
	require.NotEmpty(t, access)

	injectNthLookupFailure(t, db, &model.Employee{}, 2, errors.New("injected db failure"))

	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(prev)

	_, body := empClient.do("PUT", "/api/employee/password", map[string]interface{}{
		"old": initPwd, "new": "hacked123",
	}, access)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "修改失败，请稍后重试", body["msg"])
	require.Contains(t, buf.String(), "[EMPLOYEE][ERROR] 修改密码", "DB 故障必须留痕：%q", buf.String())
}

// 源码守门：响应耗时断言在 CI 会抖（见 login_enum_test.go 的说明），
// 这里钉住两条失败分支都显式调用了 CheckPasswordDummy，缺一处就红。
func TestPasswordChangeFailureBurnsDummyTime(t *testing.T) {
	src, err := os.ReadFile("apply.go")
	require.NoError(t, err)
	s := string(src)
	// 按注释锚点切出两个 handler 各自的片段，避免把别处的 db.First 算进来
	// （apply.go 里另有同形状的查询，不能拿全文件计数当尺子）。
	for _, tc := range []struct {
		marker string
		lookup string
		label  string
	}{
		{`r.PUT("/api/employee/password"`, `if err := db.First(&e, "staff_id = ?", staffID).Error; err != nil`, "员工改密"},
		{`r.PUT("/api/admin/password"`, `if err := db.First(&a, "id = ?", adminID).Error; err != nil`, "超管改密"},
	} {
		start := strings.Index(s, tc.marker)
		require.NotEqual(t, -1, start, "%s handler 锚点未找到", tc.label)
		// 两个 handler 体都在 1800 字符内结束，截取窗口不会跨到下一个 handler。
		end := start + 1800
		if end > len(s) {
			end = len(s)
		}
		seg := s[start:end]
		require.Contains(t, seg, tc.lookup, "%s 的 db.First 必须判 Error", tc.label)
		require.Contains(t, seg, "auth.CheckPasswordDummy(req.Old)",
			"%s 的失败分支必须烧一次等价 bcrypt（缺即有时序侧信道）", tc.label)
	}
}
