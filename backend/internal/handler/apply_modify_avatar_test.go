package handler

// 名片修改审核列表的头像预览出参（TestCardModifyListExposesAvatarURL）。
//
// 快照里的头像在提交时已归一成裸键（t/<cid>/...），旧列表只回「头像：已更换」级别的
// 文字信息，管理员在手机上审核时根本看不到换成了什么图，等于闭着眼审批。
// 列表出参现在按后台出参纪律（model/refs.go 头注，PlatformOrigin）附加 avatarUrl，
// 端上 assetUrl 拼基址后即可直接 <image> 预览。
//
// 本用例钉住三条边界：正常裸键解析、无头像回空串、脏快照（密文损坏）不崩列表——
// 预览只是锦上添花，绝不能因为一条脏数据把整个审核队列拖挂。

import (
	"fmt"
	"os"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestCardModifyListExposesAvatarURL(t *testing.T) {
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

	// 员工走真实接口创建（PII 按生产路径加密），快照经模型 Create 走 BeforeCreate 加密
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "王五", "phone": "13900000333",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))

	// ① 正常快照：avatar 是归一后的裸键 → avatarUrl 应回相对 /uploads/ 路径
	withAvatar := model.CardModifyApply{
		CompanyID: 1, StaffID: staffID, Status: "pending",
		Snapshot: `{"avatar":"t/1/avatar/abc.jpg","name":"李四"}`,
	}
	require.NoError(t, db.Create(&withAvatar).Error)
	// ② 无头像快照（只改姓名）→ avatarUrl 空串，卡片退回纯文字
	noAvatar := model.CardModifyApply{
		CompanyID: 1, StaffID: staffID, Status: "pending",
		Snapshot: `{"name":"王五"}`,
	}
	require.NoError(t, db.Create(&noAvatar).Error)
	// ③ 快照密文损坏：明文直插绕过 BeforeCreate，读回时 Decrypt 失败 → Snapshot 空串
	//    → avatarUrl 空串，且列表本身必须照常返回
	require.NoError(t, db.Exec(
		"INSERT INTO card_modify_applies (company_id, staff_id, status, snapshot, created_at) VALUES (?, ?, ?, ?, ?)",
		1, staffID, "pending", "v1:not-a-valid-ciphertext", time.Now(),
	).Error)

	code, list := c.do("GET", "/api/admin/apply/modify?status=all", nil, adminToken)
	require.Equal(t, 200, code)
	require.EqualValues(t, 0, list["code"])
	rows, ok := list["data"].([]interface{})
	require.True(t, ok, "data 应为数组")
	require.Len(t, rows, 3)

	byID := func(id int64) map[string]interface{} {
		for _, row := range rows {
			m, _ := row.(map[string]interface{})
			if int64(m["id"].(float64)) == id {
				return m
			}
		}
		return nil
	}

	first := byID(withAvatar.ID)
	require.NotNil(t, first, "找不到带头像的申请行")
	require.Equal(t, "/uploads/t/1/avatar/abc.jpg", first["avatarUrl"],
		"裸键应解析成相对 /uploads/ 路径（PlatformOrigin，后台同源可达）")
	require.Equal(t, `{"avatar":"t/1/avatar/abc.jpg","name":"李四"}`, first["snapshot"],
		"snapshot 原文必须原样出参，头像预览不得改写快照")

	second := byID(noAvatar.ID)
	require.NotNil(t, second, "找不到无头像的申请行")
	require.Empty(t, second["avatarUrl"], "无头像快照的 avatarUrl 必须是空串")

	broken := byID(-1)
	_ = broken // 占位：脏快照行没有稳定 id，按 staffId 匹配兜底检查
	brokenCount := 0
	for _, row := range rows {
		m, _ := row.(map[string]interface{})
		if int64(m["id"].(float64)) == withAvatar.ID || int64(m["id"].(float64)) == noAvatar.ID {
			continue
		}
		brokenCount++
		require.Empty(t, m["avatarUrl"], "脏快照的 avatarUrl 必须是空串")
		require.NotEmpty(t, fmt.Sprint(m["id"]))
	}
	require.Equal(t, 1, brokenCount, "应恰好有一行密文损坏的申请")
}
