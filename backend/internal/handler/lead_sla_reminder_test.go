package handler

import (
	"sync"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
)

// 线索 SLA 超时提醒的周期调度（0103）守门：
// 此前 CheckLeadSLA 只在启动时扫一次，服务长期运行不重启就会漏掉「超时 N 天」提醒。
// 这里钉住：ticker 真的会触发扫描并发出通知、落 sla_notified_at 去重，
// stop() 之后不再有任何一次扫描，且非法间隔（0）不会让 time.NewTicker panic。

func TestStartLeadSLAReminderFiresAndStopsCleanly(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	useSetting(t, "lead_sla_days", "3")
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	seedTodoAdmin(t, db, 1, "o-sla-ticker", true)

	// 带互斥锁的同步桩：ticker 在 goroutine 里投递，断言要安全读取。
	var mu sync.Mutex
	sent := []wechat.SubscribeMsg{}
	oldSend, oldDispatch := sendSubscribe, dispatch
	sendSubscribe = func(cfg wechat.Config, m wechat.SubscribeMsg) error {
		mu.Lock()
		sent = append(sent, m)
		mu.Unlock()
		return nil
	}
	dispatch = func(fn func()) { fn() }
	t.Cleanup(func() { sendSubscribe, dispatch = oldSend, oldDispatch })

	stale := model.Lead{
		CompanyID: 1, StaffID: 1, Status: model.LeadStatusNew,
		VisitorBid: "v-sla-ticker", SessionID: "s-sla-ticker", Source: "scan",
		CreatedAt: time.Now().AddDate(0, 0, -5),
		Name:      "旧访客", Phone: "13800138000", Need: "旧需求",
		RevokeBid: "revoke-sla-ticker",
	}
	require.NoError(t, db.Create(&stale).Error)

	stop := StartLeadSLAReminder(db, config.Config{}, 10*time.Millisecond)
	defer stop()

	require.Eventually(t, func() bool {
		var row model.Lead
		if err := db.First(&row, "id = ?", stale.ID).Error; err != nil {
			return false
		}
		return row.SLANotifiedAt != nil
	}, 2*time.Second, 10*time.Millisecond, "周期 ticker 应触发 SLA 扫描并标记超时线索")

	mu.Lock()
	require.Len(t, sent, 1)
	require.Equal(t, "o-sla-ticker", sent[0].ToUser)
	require.Equal(t, "TPL-TODO", sent[0].TemplateID)
	require.Equal(t, "pages/admin/home/home", sent[0].Page)
	require.Contains(t, sent[0].Data["thing8"], "超过 3 天")
	mu.Unlock()

	// stop 后不再触发；重复 stop 幂等。
	require.NotPanics(t, stop)
	time.Sleep(40 * time.Millisecond)
	mu.Lock()
	require.Len(t, sent, 1, "stop 之后不应再发送任何通知")
	mu.Unlock()

	// 非法间隔回落默认值，不 panic。
	stopZero := StartLeadSLAReminder(db, config.Config{}, 0)
	require.NotPanics(t, stopZero)
}
