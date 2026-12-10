package storageprofile

import (
	"bytes"
	"errors"
	"log"
	"os"
	"sync/atomic"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 内置档案 ensure 时的回读：以前 `_ = db.First(...)` 吞掉失败，
// 调用方拿着更新前的快照去建上传实例 —— 租户写新目录、静态路由读旧目录，
// 全站裂图且无人报错。写成功但回读失败必须显式报错，宁可启动失败。

func TestEnsureBuiltinFailsWhenRereadFails(t *testing.T) {
	db := testDB(t)
	first, err := EnsureBuiltinLocal(db, "/data/uploads", "https://card.example.com/uploads")
	require.NoError(t, err)

	// 先制造一个「需要回读」的差异：目录被改掉
	require.NoError(t, db.Model(&model.StorageProfile{}).Where("id = ?", first.ID).
		Update("local_dir", "/mnt/wrong").Error)

	// 注入：只让第二次查询（回读）失败。ensureBuiltin 里先 Find 一次找档案，
	// Updates 之后再 First 回读；两次 Dest 都是 *StorageProfile，只能用计数区分。
	const cb = "test:inject_builtin_reread_error"
	var queries int32
	require.NoError(t, db.Callback().Query().Before("gorm:query").Register(cb, func(tx *gorm.DB) {
		if _, ok := tx.Statement.Dest.(*model.StorageProfile); ok {
			if atomic.AddInt32(&queries, 1) >= 2 {
				tx.AddError(errors.New("injected reread failure"))
			}
		}
	}))
	t.Cleanup(func() { _ = db.Callback().Query().Remove(cb) })

	_, err = EnsureBuiltinLocal(db, "/data/uploads", "https://card.example.com/uploads")
	require.Error(t, err, "写入成功但回读失败不能返回旧快照")
	require.Contains(t, err.Error(), "回读", "错误要能定位是回读阶段失败：%v", err)
}

// 量尺自检：正常路径仍返回纠正后的目录，没被上面的守门误伤。
func TestEnsureBuiltinSucceedsWithoutInjection(t *testing.T) {
	db := testDB(t)
	row, err := EnsureBuiltinLocal(db, "/data/uploads", "")
	require.NoError(t, err)
	require.Equal(t, "/data/uploads", row.LocalDir)
}

// 构造解析器时 reload 失败：保留「不阻止启动」语义，但必须留痕，
// 否则 DB 抖动期间的上传全走默认落点，事后没人知道为什么。
func TestNewWithLocalLogsOnInitialReloadFailure(t *testing.T) {
	db := testDB(t)
	const cb = "test:inject_initial_reload_error"
	require.NoError(t, db.Callback().Query().Before("gorm:query").Register(cb, func(tx *gorm.DB) {
		tx.AddError(errors.New("injected snapshot load failure"))
	}))
	t.Cleanup(func() { _ = db.Callback().Query().Remove(cb) })

	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(prev)

	r := NewWithLocal(db, t.TempDir())
	require.NotNil(t, r, "加载失败不阻止启动，后面请求会重试")
	out := buf.String()
	require.Contains(t, out, "[STORAGE_PROFILE][WARN]", "构造期加载失败必须留痕：%q", out)
	require.Contains(t, out, "后续请求会重试", "日志要说清降级语义：%q", out)
}

// 静态守门：两处不许再退回裸 `_ =`。
func TestSilentReadsNotSwallowedInSource(t *testing.T) {
	builtin, err := os.ReadFile("builtin.go")
	require.NoError(t, err)
	require.NotContains(t, string(builtin), "_ = db.First(&row, row.ID).Error")
	require.Contains(t, string(builtin), "回读系统自带文件存储失败")

	resolver, err := os.ReadFile("resolver.go")
	require.NoError(t, err)
	require.NotContains(t, string(resolver), "\t_ = r.reload()")
	require.Contains(t, string(resolver), "[STORAGE_PROFILE][WARN] 解析器构造时加载快照失败")
}
