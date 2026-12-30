package handler

import (
	"errors"
	"fmt"
	"os"
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/model"
	"weichuan/internal/storage"
	"weichuan/internal/storageprofile"

	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 迁移执行器的核心性质：按前缀列举、逐对象复制、进度落库、不删除源对象。
func TestRunStorageMigrationLocal(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.StorageProfile{}, &model.DeliveryProfile{}, &model.StorageBinding{},
		&model.StorageMigrationJob{}, &model.StorageMigrationError{}))

	srcDir, err := os.MkdirTemp("", "wc-migration-src-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(srcDir) })
	dstDir, err := os.MkdirTemp("", "wc-migration-dst-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(dstDir) })

	src := &storage.LocalUploader{Dir: srcDir, AllowExt: storage.DefaultAllowExt}
	require.NoError(t, src.PutObject("t/5/a.png", []byte("a"), "image/png"))
	require.NoError(t, src.PutObject("t/5/b.png", []byte("b"), "image/png"))
	require.NoError(t, src.PutObject("t/6/other.png", []byte("c"), "image/png"))

	srcProfile := model.StorageProfile{Name: "src", Driver: "local", Version: 1, LocalDir: srcDir}
	dstProfile := model.StorageProfile{Name: "dst", Driver: "local", Version: 1, LocalDir: dstDir}
	require.NoError(t, db.Create(&srcProfile).Error)
	require.NoError(t, db.Create(&dstProfile).Error)
	job := model.StorageMigrationJob{TenantID: 5, SourceProfileID: srcProfile.ID, TargetProfileID: dstProfile.ID, Status: "running"}
	require.NoError(t, db.Create(&job).Error)

	resolver := storageprofile.NewWithLocal(db, srcDir)
	runStorageMigration(db, resolver, job.ID)

	var got model.StorageMigrationJob
	require.NoError(t, db.First(&got, job.ID).Error)
	require.Equal(t, "done", got.Status)
	require.EqualValues(t, 2, got.Total, "租户任务只搬 t/<cid>/，不带别家企业")
	require.EqualValues(t, 2, got.Done)
	require.EqualValues(t, 0, got.Failed)
	// 源对象必须还在（只复制不删除）。
	_, err = src.ReadObject("t/5/a.png")
	require.NoError(t, err)
}

// 进度写失败必须终止任务并写 failed 终态。旧实现 `_ = ...Updates(...).Error`
// 静默吞错：迁移继续跑完显示 done，运营以为成功，下次续跑却按旧 last_key 重来。
func TestRunStorageMigrationFailsWhenProgressWriteFails(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.StorageProfile{}, &model.DeliveryProfile{}, &model.StorageBinding{},
		&model.StorageMigrationJob{}, &model.StorageMigrationError{}))

	srcDir := t.TempDir()
	dstDir := t.TempDir()
	src := &storage.LocalUploader{Dir: srcDir, AllowExt: storage.DefaultAllowExt}
	// 30 个对象：让中途那次 processed%20==0 的进度写入真的发生。
	for i := 0; i < 30; i++ {
		require.NoError(t, src.PutObject(fmt.Sprintf("t/5/%02d.png", i), []byte("x"), "image/png"))
	}
	srcProfile := model.StorageProfile{Name: "src", Driver: "local", Version: 1, LocalDir: srcDir}
	dstProfile := model.StorageProfile{Name: "dst", Driver: "local", Version: 1, LocalDir: dstDir}
	require.NoError(t, db.Create(&srcProfile).Error)
	require.NoError(t, db.Create(&dstProfile).Error)
	job := model.StorageMigrationJob{TenantID: 5, SourceProfileID: srcProfile.ID, TargetProfileID: dstProfile.ID, Status: "running"}
	require.NoError(t, db.Create(&job).Error)

	// 只拦带 last_key 的进度更新；total 与 finish 的终态写入放行——
	// 否则测的是「终态也写不进去」，看不出进度失败有没有终止迁移。
	const cbName = "test:inject_migration_progress_error"
	require.NoError(t, db.Callback().Update().Before("gorm:update").Register(cbName, func(tx *gorm.DB) {
		if m, ok := tx.Statement.Dest.(map[string]any); ok {
			if _, isProgress := m["last_key"]; isProgress {
				tx.AddError(errors.New("injected progress write failure"))
			}
		}
	}))
	t.Cleanup(func() { _ = db.Callback().Update().Remove(cbName) })

	runStorageMigration(db, storageprofile.NewWithLocal(db, srcDir), job.ID)

	var got model.StorageMigrationJob
	require.NoError(t, db.First(&got, job.ID).Error)
	require.Equal(t, "failed", got.Status)
	require.Contains(t, got.Error, "写入迁移进度失败")

	dst := &storage.LocalUploader{Dir: dstDir, AllowExt: storage.DefaultAllowExt}
	var copied int
	require.NoError(t, dst.ListObjects("t/5/", func(_ string, _ int64) error { copied++; return nil }))
	require.Less(t, copied, 30, "进度写失败后必须停止迁移，不能悄悄搬完剩下的对象")
}

// 断点续跑必须重试失败对象：旧实现里失败对象也推进 last_key，
// 续跑那句 key <= last_key 会把它永久跳过——表面「零失败」实际对象从没搬过去。
func TestRunStorageMigrationRetriesFailedObject(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.StorageProfile{}, &model.DeliveryProfile{}, &model.StorageBinding{},
		&model.StorageMigrationJob{}, &model.StorageMigrationError{}))

	srcDir, err := os.MkdirTemp("", "wc-mig-retry-src-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(srcDir) })
	dstDir, err := os.MkdirTemp("", "wc-mig-retry-dst-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(dstDir) })

	src := &storage.LocalUploader{Dir: srcDir, AllowExt: storage.DefaultAllowExt}
	require.NoError(t, src.PutObject("t/7/a.png", []byte("a"), "image/png"))
	require.NoError(t, src.PutObject("t/7/b.png", []byte("b"), "image/png"))

	srcProfile := model.StorageProfile{Name: "src", Driver: "local", Version: 1, LocalDir: srcDir}
	dstProfile := model.StorageProfile{Name: "dst", Driver: "local", Version: 1, LocalDir: dstDir}
	require.NoError(t, db.Create(&srcProfile).Error)
	require.NoError(t, db.Create(&dstProfile).Error)
	job := model.StorageMigrationJob{TenantID: 7, SourceProfileID: srcProfile.ID, TargetProfileID: dstProfile.ID, Status: "running"}
	require.NoError(t, db.Create(&job).Error)

	// 第一次：让 b.png 失败，a.png 正常。
	failKey := "t/7/b.png"
	origCopy := migrationCopyObject
	t.Cleanup(func() { migrationCopyObject = origCopy })
	migrationCopyObject = func(copier storage.ObjectCopier, sink storage.ObjectStreamWriter, key string) error {
		if key == failKey {
			return os.ErrPermission
		}
		return copier.CopyObjectTo(sink, key)
	}
	resolver := storageprofile.NewWithLocal(db, srcDir)
	runStorageMigration(db, resolver, job.ID)

	var first model.StorageMigrationJob
	require.NoError(t, db.First(&first, job.ID).Error)
	require.EqualValues(t, 2, first.Total)
	require.EqualValues(t, 1, first.Done, "第一次只有 a 成功")
	require.EqualValues(t, 1, first.Failed, "b 失败应入账")
	var errs []model.StorageMigrationError
	require.NoError(t, db.Where("job_id = ?", job.ID).Find(&errs).Error)
	require.Len(t, errs, 1, "失败清单应记下 b")

	// 第二次：让 b 成功，模拟「修好源对象后续跑」。
	migrationCopyObject = origCopy
	require.NoError(t, db.Model(&model.StorageMigrationJob{}).Where("id = ?", job.ID).
		Updates(map[string]any{"status": "running", "finished_at": nil}).Error)
	runStorageMigration(db, resolver, job.ID)

	var second model.StorageMigrationJob
	require.NoError(t, db.First(&second, job.ID).Error)
	require.EqualValues(t, 2, second.Done, "续跑应重试 b 并补上 Done")
	require.EqualValues(t, 0, second.Failed, "b 重试成功后失败数归零")
	require.NoError(t, db.Where("job_id = ?", job.ID).Find(&errs).Error)
	require.Empty(t, errs, "重试成功后失败清单应清空")
	dst := &storage.LocalUploader{Dir: dstDir, AllowExt: storage.DefaultAllowExt}
	data, err := dst.ReadObject(failKey)
	require.NoError(t, err, "失败对象续跑后必须真的出现在目标桶")
	require.Equal(t, "b", string(data))
}

func TestCanRunMigration(t *testing.T) {
	cases := []struct {
		status string
		failed int64
		want   bool
	}{
		{"created", 0, true},
		{"canceled", 0, true},
		{"canceled", 3, true},
		{"running", 0, false},
		{"running", 5, false},
		{"done", 0, false},
		{"done", 2, true}, // 有失败对象必须允许续跑，否则失败清单里的对象没有重试入口
	}
	for _, tc := range cases {
		require.Equal(t, tc.want, canRunMigration(tc.status, tc.failed), "status=%s failed=%d", tc.status, tc.failed)
	}
}

// TestRunStorageMigrationStatusQueryFailure 区分「被取消」与「查状态失败」。
// 旧实现把两者合并成同一个 if 后直接 return：DB 抖动时 goroutine 静默退出，
// 任务永久停在 running，既没有错误提示也没有失败终态。
func TestRunStorageMigrationStatusQueryFailure(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.StorageProfile{}, &model.DeliveryProfile{}, &model.StorageBinding{},
		&model.StorageMigrationJob{}, &model.StorageMigrationError{}))

	srcDir := t.TempDir()
	dstDir := t.TempDir()
	src := &storage.LocalUploader{Dir: srcDir, AllowExt: storage.DefaultAllowExt}
	require.NoError(t, src.PutObject("t/5/a.png", []byte("a"), "image/png"))
	srcProfile := model.StorageProfile{Name: "src", Driver: "local", Version: 1, LocalDir: srcDir}
	dstProfile := model.StorageProfile{Name: "dst", Driver: "local", Version: 1, LocalDir: dstDir}
	require.NoError(t, db.Create(&srcProfile).Error)
	require.NoError(t, db.Create(&dstProfile).Error)
	job := model.StorageMigrationJob{TenantID: 5, SourceProfileID: srcProfile.ID, TargetProfileID: dstProfile.ID, Status: "running"}
	require.NoError(t, db.Create(&job).Error)

	// 精确命中状态查询失败：真实查询本身由默认实现覆盖在其它用例里。
	origStatus := migrationJobStatus
	t.Cleanup(func() { migrationJobStatus = origStatus })
	migrationJobStatus = func(*gorm.DB, int64) (string, error) {
		return "", errors.New("injected status query failure")
	}

	resolver := storageprofile.NewWithLocal(db, srcDir)
	runStorageMigration(db, resolver, job.ID)

	var got model.StorageMigrationJob
	require.NoError(t, db.First(&got, job.ID).Error)
	require.Equal(t, "failed", got.Status, "DB 错误必须写失败终态，不能让任务卡在 running")
	require.Contains(t, got.Error, "injected status query failure")
	require.NotNil(t, got.FinishedAt)

	// 反向对照：明确的 canceled 不能被 finish 覆盖成 failed。
	migrationJobStatus = func(*gorm.DB, int64) (string, error) { return "canceled", nil }
	require.NoError(t, db.Model(&model.StorageMigrationJob{}).Where("id = ?", job.ID).
		Updates(map[string]any{"status": "canceled", "error": ""}).Error)
	runStorageMigration(db, resolver, job.ID)
	var canceled model.StorageMigrationJob
	require.NoError(t, db.First(&canceled, job.ID).Error)
	require.Equal(t, "canceled", canceled.Status)
	require.Empty(t, canceled.Error)
}

// TestStorageMigrationRunRecordsAudit：创建与取消有审计，但真正复制整桶的是 run。
// 启动 / 续跑必须同样留痕，否则「谁在什么时候启动了迁移」在操作日志里是断档的。
func TestStorageMigrationRunRecordsAudit(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	token := loginAdmin(t, c)

	srcDir, err := os.MkdirTemp("", "wc-mig-audit-src-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(srcDir) })
	dstDir, err := os.MkdirTemp("", "wc-mig-audit-dst-")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(dstDir) })

	src := model.StorageProfile{Name: "audit-src", Driver: "local", Version: 1, LocalDir: srcDir, Status: "ok"}
	dst := model.StorageProfile{Name: "audit-dst", Driver: "local", Version: 1, LocalDir: dstDir, Status: "ok"}
	require.NoError(t, db.Create(&src).Error)
	require.NoError(t, db.Create(&dst).Error)
	job := model.StorageMigrationJob{TenantID: 0, SourceProfileID: src.ID, TargetProfileID: dst.ID,
		Status: "created", DryRun: true, AutoSwitch: false, CreatedBy: "admin"}
	require.NoError(t, db.Create(&job).Error)
	retryJob := model.StorageMigrationJob{TenantID: 0, SourceProfileID: src.ID, TargetProfileID: dst.ID,
		Status: "done", Failed: 2, DryRun: false, AutoSwitch: true, CreatedBy: "admin"}
	require.NoError(t, db.Create(&retryJob).Error)

	_, body := c.do("POST", fmt.Sprintf("/api/admin/storage-migration-jobs/%d/run", job.ID), nil, token)
	require.EqualValues(t, 0, body["code"], body["msg"])
	_, body = c.do("POST", fmt.Sprintf("/api/admin/storage-migration-jobs/%d/run", retryJob.ID), nil, token)
	require.EqualValues(t, 0, body["code"], body["msg"])

	var rows []model.AuditLog
	require.NoError(t, db.Where("action = ?", audit.ActionStorageMigration).Order("id ASC").Find(&rows).Error)
	require.Len(t, rows, 2, "两次 run 各写一条启动审计")
	require.Equal(t, "storage_migration_job", rows[0].TargetType)
	require.Equal(t, fmt.Sprintf("%d", job.ID), rows[0].TargetID)
	require.Contains(t, rows[0].Detail, `"start":true`)
	require.Contains(t, rows[0].Detail, `"retry":false`)
	require.Equal(t, fmt.Sprintf("%d", retryJob.ID), rows[1].TargetID)
	require.Contains(t, rows[1].Detail, `"retry":true`)
	require.Contains(t, rows[1].Detail, `"failedBefore":2`)
	require.Contains(t, rows[1].Detail, `"autoSwitch":true`)
}
