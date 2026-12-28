package handler

import (
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/model"
)

// 名片卡背景图与遮罩（0095）：admin GET/PUT ↔ 公开 GET 往返。
// 守四件事：
//  1. 缺省无背景（空串）+ 遮罩 40，存量租户零突变；
//  2. 内置素材 /api/assets/file/cardbgs/... 原样保留（不归一成库内裸键）；
//  3. 上传后的资源引用走归一（/uploads/... → 裸键，出参补回）；
//  4. 指针语义：只改风格的保存不能把已配好的背景 / 遮罩冲掉。
func TestCardBgRoundTrip(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 1. 缺省：无背景 + 遮罩 40。
	_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.EqualValues(t, "", d["cardBgImage"], "缺省必须无背景（白底卡片）")
	require.EqualValues(t, 40, d["cardBgMask"], "缺省遮罩 40")

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "", body["cardBgImage"])
	require.EqualValues(t, 40, body["cardBgMask"])

	// 2. 内置素材：原样保留，不归一成裸键。
	builtin := "/api/assets/file/cardbgs/cbg-noir-gold.jpg"
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"cardBgImage": builtin, "cardBgMask": 55,
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", defaultCompanyID()).Error)
	require.Equal(t, builtin, hl.CardBgImage, "内置素材必须原样存库（不是上传对象，不该归一）")
	require.Equal(t, 55, hl.CardBgMask)

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	d = body["data"].(map[string]interface{})
	require.EqualValues(t, builtin, d["cardBgImage"])
	require.EqualValues(t, 55, d["cardBgMask"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, builtin, body["cardBgImage"])
	require.EqualValues(t, 55, body["cardBgMask"])

	// 3. 指针语义：只提交风格两轴，不能把已配好的背景 / 遮罩冲掉。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	d = body["data"].(map[string]interface{})
	require.EqualValues(t, builtin, d["cardBgImage"], "只改风格不得清空名片卡背景")
	require.EqualValues(t, 55, d["cardBgMask"], "只改风格不得重置遮罩")

	// 4. 上传后的资源引用：归一成库内裸键，出参补回 /uploads/。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"cardBgImage": "/uploads/t/1/card-bg.png",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	require.NoError(t, db.First(&hl, "company_id = ?", defaultCompanyID()).Error)
	require.Equal(t, "t/1/card-bg.png", hl.CardBgImage, "上传路径必须归一成带归属前缀的裸键")
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, "/uploads/t/1/card-bg.png",
		body["data"].(map[string]interface{})["cardBgImage"])

	// 5. 遮罩越界钳制到 0~100；空串清空背景。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"cardBgImage": "", "cardBgMask": 999,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "", body["cardBgImage"], "空串必须清空背景")
	require.EqualValues(t, 100, body["cardBgMask"], "遮罩越界必须钳到 100")
}
