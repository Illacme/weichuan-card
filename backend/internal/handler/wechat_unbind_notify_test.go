package handler

// 解绑微信后要给「被解绑者」发一条提醒（用户明确诉求）。
//
// 硬约束先讲清楚：微信一次性订阅的额度必须在用户本人在场、手势点击时提前攒下，
// 服务端不能在解绑发生的瞬间临时请求授权。管理端登录时攒的那条额度属审核模板通道，
// 这里复用它下发解绑提醒——额度按用户 openid + 模板 + AppID 隔离，管理员/员工
// 本来就不会收到审核结果通知（那条只发给申请人），所以不挤占别人的额度。
//
// 守门重点：
//   - 解绑成功必须向被解绑者（不是操作者）下发一条通知，用被解绑者 openid；
//   - 通知内容说清「已解绑 + 需重新登录绑定」，且不泄漏 openid / 姓名 / 手机号；
//   - 通知失败绝不能影响解绑本身（解绑已写库成功就是既成事实）；
//   - 没配模板 / 没绑微信时静默跳过，不报错。

import (
	"errors"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestWechatUnbindNotifiesUnboundUser(t *testing.T) {
	f := newWechatAdminFixture(t)
	enableAuditTemplate(t, "thing1,phrase2,thing3")
	got := stubSubscribe(t, nil)

	// 平台超管解绑企业 1 管理员：接收者应是 entboss（wxaEntOpenID），不是操作者 plat。
	_, body := f.c.do("POST", "/api/admin/wechat/unbind",
		map[string]interface{}{"kind": "admin", "id": f.entAdminID}, f.platToken)
	require.EqualValues(t, 0, body["code"])

	require.Len(t, *got, 1, "解绑成功必须下发一条提醒")
	msg := (*got)[0].msg
	require.Equal(t, wxaEntOpenID, msg.ToUser, "接收者必须是被解绑者，不是操作者")
	require.Equal(t, "TPL-AUDIT", msg.TemplateID)
	// 内容要说清事项 / 结果 / 补救动作，且不泄漏 PII
	data := ""
	for _, v := range msg.Data {
		data += v
	}
	require.Contains(t, data, "解绑")
	require.NotContains(t, data, wxaEntOpenID)
	require.NotContains(t, data, "entboss")
	require.NotContains(t, data, "13500000051")
}

func TestWechatUnbindNotifyFailureDoesNotBlockUnbind(t *testing.T) {
	f := newWechatAdminFixture(t)
	enableAuditTemplate(t, "thing1,phrase2,thing3")
	stubSubscribe(t, errors.New("微信侧故障"))

	// 微信侧下发失败：解绑本身仍须成功（先写库、通知只是增强）。
	_, body := f.c.do("POST", "/api/admin/wechat/unbind",
		map[string]interface{}{"kind": "admin", "id": f.entAdminID}, f.platToken)
	require.EqualValues(t, 0, body["code"])

	var a model.Admin
	require.NoError(t, f.db.First(&a, "id = ?", f.entAdminID).Error)
	require.Empty(t, a.WXOpenID, "通知失败不能回滚已经完成的解绑")
}
