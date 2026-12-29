package handler

import (
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/license"
	"weichuan/internal/model"
	"weichuan/internal/safego"
	"weichuan/internal/setting"
	"weichuan/internal/wechat"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 审核结果的订阅消息通知。
//
// 为什么需要：员工在小程序里提交开通申请后就关掉了小程序，审批往往几小时后才发生。
// 没有这条通知，他永远不会知道自己已经能用了——「功能做完了但没人用」的典型形态，
// 而且管理员还得另外用微信/电话告诉他初始密码。
//
// 为什么只做「审核结果」这一类：微信的一次性订阅是**用户同意一次只能下发一条**，
// 长期订阅又只对政务/医疗等类目开放。所以「名片被访问就通知员工」这类高频事件
// 在这里做不出来——用户同意一次只收到第一条，之后再也不响，看起来就是坏的。
// 与其做一个会让人误解的功能，不如不做（README 里已把这条限制写清）。
//
// 审核结果是低频、用户强预期的事件，正好落在一次性订阅的适用区间里。

// auditNotice 一条审核结果通知的素材。
//
// 刻意只放「事实」，不放模板字段名：字段名由运营在公众平台选模板时决定，
// 存在 sys_setting 里（wx_tmpl_audit_fields），这里按顺序填三个值。
type auditNotice struct {
	CompanyID int64
	// OpenID 接收者。空串表示这个人没绑微信，没有可送达的通道，直接跳过。
	OpenID string
	// Subject 事项名称（模板第一项，thing 类型，≤20 字符）
	Subject string
	// Approved 审核是否通过，决定模板第二项（phrase 类型，≤5 个汉字）
	Approved bool
	// Remark 备注说明（模板第三项，thing 类型，≤20 字符）
	Remark string
	// Page 点开卡片后跳转的小程序页面（不带前导斜杠）
	Page string
}

// dispatch 异步执行 fn。
//
// 抽成变量不是为了「可替换」，而是为了**可测**：通知必须在 goroutine 里发
// （postWX 用的 http.Post 没有超时，微信侧卡住时会把审批接口一起拖死），
// 但测试需要同步等待，否则断言与 goroutine 竞争、时快时慢。
var dispatch = func(fn func()) { safego.Run("subscribe.notify", fn) }

// sendSubscribe 是 wechat.SendSubscribe 的间接层，唯一目的是可测（同 code2Session）。
var sendSubscribe = wechat.SendSubscribe

// templateFor 按统一口径解析「某类订阅消息」的模板 ID 与字段名。
//
// 字段名可配而不是写死：模板是运营在公众平台**选**的，不同模板的字段名不同
// （thing1 / phrase2 / character_string3 …）。写死会让「运营换个模板，代码就
// 静默发不出去」——现象只是「事情办完了但用户没收到」，极难往配置上想。
//
// 取值链（两级），与 wxAppOf 的凭据解析保持一致：
//  1. 企业独立版小程序：company_wx_app 里配了 own AppID **且** AppSecret（即
//     真正走自己凭据的），用自家账号下的模板。模板与 access_token 同属一个
//     AppID，必须一致，否则微信回「模板不存在」静默发不出去。
//     若自家配了凭据却没配模板 → 视为「该企业不发」（不回落平台模板，那是另一个 AppID 的）。
//  2. 平台模式（companyID=0，或本企业无 own 凭据）→ 用对应的全局 sys_setting。
func templateFor(db *gorm.DB, companyID int64, own func(model.CompanyWXApp) (string, string), globalKey, globalFieldsKey string) (tplID string, fields []string) {
	if companyID != 0 && db != nil {
		var row model.CompanyWXApp
		// 与 wxAppOf 同口径：AppID 与 AppSecret 都非空才算「走自己凭据」。
		if err := db.Where("company_id = ?", companyID).First(&row).Error; err == nil &&
			strings.TrimSpace(row.AppID) != "" && strings.TrimSpace(row.AppSecret) != "" {
			ownID, ownFields := own(row)
			if tpl := strings.TrimSpace(ownID); tpl != "" {
				return tpl, parseTemplateFields(ownFields)
			}
			// 自有凭据却没配模板：不回落平台模板（AppID 不同必失败），直接视为关闭
			return "", nil
		}
	}
	// 平台模式 / 回落：全局模板
	tplID = strings.TrimSpace(setting.GetString(globalKey, ""))
	raw := setting.GetString(globalFieldsKey, "thing1,phrase2,thing3")
	return tplID, parseTemplateFields(raw)
}

func auditTemplate(db *gorm.DB, companyID int64) (string, []string) {
	return templateFor(db, companyID, func(row model.CompanyWXApp) (string, string) {
		return row.SubscribeTmplID, row.SubscribeTmplFields
	}, "wx_tmpl_audit", "wx_tmpl_audit_fields")
}

// adminTodoTemplate 解析「管理员待办提醒」的模板。
// 与审核模板走同一条解析链，避免「审核模板修了回落口径，待办模板还留着旧 bug」。
func adminTodoTemplate(db *gorm.DB, companyID int64) (string, []string) {
	return templateFor(db, companyID, func(row model.CompanyWXApp) (string, string) {
		return row.AdminTodoTmplID, row.AdminTodoTmplFields
	}, "wx_tmpl_admin_todo", "wx_tmpl_admin_todo_fields")
}

// leadNotifyTemplate 解析「名片主人新线索提醒」的模板。
// 第三套模板，与审核结果、管理员待办各走一条独立的解析链：三者的收件人、
// 跳转页、一次性订阅配额都不同，任何一套共用都会串味。
func leadNotifyTemplate(db *gorm.DB, companyID int64) (string, []string) {
	return templateFor(db, companyID, func(row model.CompanyWXApp) (string, string) {
		return row.LeadNotifyTmplID, row.LeadNotifyTmplFields
	}, "wx_tmpl_lead_notify", "wx_tmpl_lead_notify_fields")
}

// parseTemplateFields 把「thing1,phrase2,thing3」拆成去空格的非空切片。
// 留空时给默认 thing1,phrase2,thing3（企业独立版模板大多也是这个布局）。
func parseTemplateFields(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		s = "thing1,phrase2,thing3"
	}
	var fields []string
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f != "" {
			fields = append(fields, f)
		}
	}
	return fields
}

// clipRunes 按**字符数**截断（微信的 thing ≤20 字符、phrase ≤5 字符都是按字符算）。
// 按字节切会把一个汉字劈成半个，微信收到非法 UTF-8 会回 47003，
// 而现象是「明明配好了却发不出去」。
func clipRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max])
}

// notifyAudit 组装并投递一条审核结果通知，返回待执行的函数。
//
// 返回函数而不是直接起 goroutine：调用方决定时机（`dispatch(notifyAudit(...))`），
// 测试也能同步跑完。所有失败路径都只记日志——**通知失败绝不能影响审批本身**，
// 审批成功与否是业务事实，通知只是锦上添花。
func notifyAudit(db *gorm.DB, cfg config.Config, n auditNotice) func() {
	return func() {
		openid := strings.TrimSpace(n.OpenID)
		if openid == "" {
			return // 没绑微信：没有可送达的通道，静默跳过
		}
		tplID, fields := auditTemplate(db, n.CompanyID)
		if tplID == "" {
			return // 未配置模板 = 功能未启用，静默跳过（不是错误）
		}
		if len(fields) != 3 {
			log.Printf("[SUBSCRIBE] 模板字段配置有误：需要 3 项（事项/结果/备注），实际 %d 项 %v", len(fields), fields)
			return
		}
		result := "审核通过"
		if !n.Approved {
			result = "未通过"
		}
		data := map[string]string{
			fields[0]: clipRunes(n.Subject, 20),
			fields[1]: clipRunes(result, 5),
			fields[2]: clipRunes(n.Remark, 20),
		}
		err := sendSubscribe(wxAppOf(db, n.CompanyID, cfg), wechat.SubscribeMsg{
			ToUser:     openid,
			TemplateID: tplID,
			Page:       n.Page,
			Data:       data,
		})
		switch {
		case err == nil:
			// 送达成功，无需日志（高频路径，日志只留异常）
		case wechat.IsSubscribeNotGranted(err):
			// 43101：用户没同意 / 一次性订阅的配额已用完。这是**正常现象**，
			// 不是故障——记 warn 会让人以为出错了，而它每天都会发生很多次。
			log.Printf("[SUBSCRIBE] 未送达（用户未订阅或配额已用尽）company=%d", n.CompanyID)
		default:
			log.Printf("[SUBSCRIBE] 发送失败 company=%d err=%v；%s", n.CompanyID, err, wechat.SubscribeErrHint(err))
		}
	}
}

// notifyUnbound 在微信被解绑后给「被解绑者」发一条提醒。
//
// 为什么复用审核模板通道而不是新开一套：一次性订阅的额度是按「用户 + 模板 + AppID」
// 计的，服务端无法在解绑瞬间请求授权，只能消费用户提前攒下的额度。管理员/员工
// 登录时攒的是审核模板那条额度（见端上 requestUnbindSubscribe），而审核结果通知
// 只发给申请人（另一个 openid），两者天然不挤占。若日后要换独立模板，只需改这里
// 的 template 解析与端上的预取，一处收口。
//
// 与 notifyAudit 一样：所有失败只记日志，绝不影响已经写库成功的解绑本身。
func notifyUnbound(db *gorm.DB, companyID int64, openid, who string) func() {
	return func() {
		// 解绑端点深埋在 admins 组内（registerWechatAdmin 无 cfg 参数），
		// 为一条通知把 cfg 穿过四个函数签名不值得；config 是进程级单例，
		// Load() 与调用方传参等价。
		cfg := config.Load()
		openid = strings.TrimSpace(openid)
		if openid == "" {
			return // 没绑微信（理论上解绑前都有），没有送达通道
		}
		tplID, fields := auditTemplate(db, companyID)
		if tplID == "" {
			return // 未配模板 = 功能未启用，静默跳过
		}
		if len(fields) != 3 {
			log.Printf("[SUBSCRIBE] 解绑提醒模板字段配置有误：需要 3 项，实际 %d 项 %v", len(fields), fields)
			return
		}
		// 模板字段：事项 / 结果 / 备注。备注里只说补救动作，不写是谁解的绑、
		// 不写 openid / 账号名——卡片可能出现在锁屏上，不该带任何身份信息。
		data := map[string]string{
			fields[0]: clipRunes("微信解绑通知", 20),
			fields[1]: clipRunes("已解绑", 5),
			fields[2]: clipRunes("请重新用账号密码登录并绑定微信", 20),
		}
		page := "pages/admin/login/login"
		if who == "employee" {
			page = "pages/employee/login/login"
		}
		err := sendSubscribe(wxAppOf(db, companyID, cfg), wechat.SubscribeMsg{
			ToUser:     openid,
			TemplateID: tplID,
			Page:       page,
			Data:       data,
		})
		switch {
		case err == nil:
		case wechat.IsSubscribeNotGranted(err):
			log.Printf("[SUBSCRIBE] 解绑提醒未送达（用户未订阅或配额已用尽）company=%d", companyID)
		default:
			log.Printf("[SUBSCRIBE] 解绑提醒发送失败 company=%d err=%v；%s", companyID, err, wechat.SubscribeErrHint(err))
		}
	}
}

// rejectRemark 驳回通知的备注。
//
// 管理员填了理由就用理由（那才是用户想知道的东西），没填给一句中性的说明。
// 不追加「请联系管理员」之类的套话：备注是 thing 类型（≤20 字符），
// 套话会把真正有用的理由挤掉——理由一长，用户就只看到「请联系管理员」。
func rejectRemark(reason string) string {
	if r := strings.TrimSpace(reason); r != "" {
		return r
	}
	return "未填写理由，请联系管理员"
}

// adminTodoNotice 一条管理员待办提醒的素材。
//
// 与 auditNotice 刻意分开：模板不同、收件人不同、跳转页不同。
// 收件人不是调用方传的，而是下面按 company_id 查「显式开过提醒且绑了微信」的管理员——
// 绑定微信只代表能免密登录，不能推断他愿意收推送。
type adminTodoNotice struct {
	CompanyID int64
	// Subject 事项名称（模板第一项，thing ≤20 字符）
	Subject string
	// Summary 待办摘要（模板第二项，≤20 字符）
	Summary string
	// Remark 备注说明（模板第三项，≤20 字符）
	Remark string
	// Page 点开卡片后跳转的小程序页面（不带前导斜杠）
	Page string
}

// wxSourceOf 按绑定时记录的 AppID 判断 openid 属于企业小程序还是平台小程序，
// 返回可直接喂给 wxAppOf / adminTodoTemplate / leadNotifyTemplate 的租户维度：
// 企业自有 AppID → 企业维度；平台 AppID → 0（全局）。
// 老数据没有 AppID 记录时沿用企业维度，升级不会突然打断既有绑定。
func wxSourceOf(db *gorm.DB, cfg config.Config, companyID int64, boundAppID string) int64 {
	if boundAppID == "" || companyID <= 0 {
		return companyID
	}
	if wxAppOf(db, companyID, cfg).AppID == boundAppID {
		return companyID
	}
	return 0
}

// subscribeDeliveryError 把订阅消息发送错误翻成一句不含 PII 的中文提示，
// 落 notify_delivery_states 供「消息通知」页展示（0105）。
func subscribeDeliveryError(err error) string {
	if wechat.IsSubscribeNotGranted(err) {
		return "微信一次性订阅额度已用尽或未授权，请在小程序补充授权"
	}
	if hint := wechat.SubscribeErrHint(err); hint != "" {
		return clipRunes(hint, 120)
	}
	return clipRunes(err.Error(), 120)
}

// markAdminTodoNotifyFailed 记录 / 清除管理员待办提醒的「未送达」标记（0099）。
//
// 只服务 43101（未授权或一次性订阅额度用尽）——这是补充授权能解决的那一类。
// 发送成功时顺手清掉：若之前记过失败，工作台的「补充授权」提示随之消失。
// 写失败只记日志，绝不反过来影响业务接口（通知只是增强）。
func markAdminTodoNotifyFailed(db *gorm.DB, adminID int64, failed bool) {
	if db == nil || adminID <= 0 {
		return
	}
	q := db.Model(&model.Admin{}).Where("id = ?", adminID)
	var err error
	if failed {
		err = q.UpdateColumn("todo_notify_failed_at", time.Now()).Error
	} else {
		err = q.Where("todo_notify_failed_at IS NOT NULL").
			UpdateColumn("todo_notify_failed_at", nil).Error
	}
	if err != nil {
		log.Printf("[SUBSCRIBE] 更新管理员待办提醒送达标记失败 admin=%d failed=%v err=%v",
			adminID, failed, err)
	}
}

// markEmployeeLeadNotifyFailed 记录 / 清除员工新线索提醒的「未送达」标记（0099）。
// 口径与 markAdminTodoNotifyFailed 完全一致，只是落在 employees 表。
func markEmployeeLeadNotifyFailed(db *gorm.DB, staffID int64, failed bool) {
	if db == nil || staffID <= 0 {
		return
	}
	q := db.Model(&model.Employee{}).Where("staff_id = ?", staffID)
	var err error
	if failed {
		err = q.UpdateColumn("lead_notify_failed_at", time.Now()).Error
	} else {
		err = q.Where("lead_notify_failed_at IS NOT NULL").
			UpdateColumn("lead_notify_failed_at", nil).Error
	}
	if err != nil {
		log.Printf("[SUBSCRIBE] 更新员工新线索提醒送达标记失败 staff=%d failed=%v err=%v",
			staffID, failed, err)
	}
}

// notifyAdminTodo 给本企业所有「已开启待办提醒」的管理员下发一条通知。
//
// 发不出去不是故障：微信一次性订阅按模板计配额，且没有查配额接口——
// 同意过一次只够发一条，之后 43101 是正常现象。这里只记一行说明性日志，
// 绝不把通知失败反馈到业务接口上（申请照常提交，违规照常落库）。
func notifyAdminTodo(db *gorm.DB, cfg config.Config, n adminTodoNotice) func() {
	return func() {
		if db == nil || n.CompanyID <= 0 {
			return
		}
		var admins []model.Admin
		if err := db.Where("company_id = ? AND todo_subscribe = ? AND wx_openid <> ?",
			n.CompanyID, true, "").Find(&admins).Error; err != nil {
			log.Printf("[SUBSCRIBE] 查询待办提醒收件人失败 company=%d err=%v", n.CompanyID, err)
			return
		}
		if len(admins) == 0 {
			return
		}
		var deliveryErr string
		for _, a := range admins {
			// 同一个企业的两位管理员可能分别从企业版/平台版小程序绑定：
			// openid 与模板都按 AppID 隔离，必须逐个按绑定来源选同源模板与凭据。
			source := wxSourceOf(db, cfg, n.CompanyID, a.WXAppID)
			tplID, fields := adminTodoTemplate(db, source)
			if tplID == "" {
				continue // 该来源未配模板 = 这一路不启用
			}
			if len(fields) != 3 {
				deliveryErr = "待办提醒模板字段配置有误：需要 3 项（事项/摘要/备注），请检查模板字段名"
				log.Printf("[SUBSCRIBE] 待办提醒模板字段配置有误：需要 3 项（事项/摘要/备注），实际 %d 项 %v", len(fields), fields)
				continue
			}
			data := map[string]string{
				fields[0]: clipRunes(n.Subject, 20),
				fields[1]: clipRunes(n.Summary, 20),
				fields[2]: clipRunes(n.Remark, 20),
			}
			err := sendSubscribe(wxAppOf(db, source, cfg), wechat.SubscribeMsg{
				ToUser:     a.WXOpenID,
				TemplateID: tplID,
				Page:       n.Page,
				Data:       data,
			})
			switch {
			case err == nil:
				// 送达成功：清掉之前可能记过的「未送达」标记（无标记时是一条空更新）
				markAdminTodoNotifyFailed(db, a.ID, false)
			case wechat.IsSubscribeNotGranted(err):
				// 43101：配额用尽 / 未授权。落标记让工作台提示「补充授权」，不再静默失败
				markAdminTodoNotifyFailed(db, a.ID, true)
				deliveryErr = subscribeDeliveryError(err)
				log.Printf("[SUBSCRIBE] 待办提醒未送达（用户未订阅或配额已用尽）company=%d admin=%d", n.CompanyID, a.ID)
			default:
				deliveryErr = subscribeDeliveryError(err)
				log.Printf("[SUBSCRIBE] 待办提醒发送失败 company=%d admin=%d err=%v；%s",
					n.CompanyID, a.ID, err, wechat.SubscribeErrHint(err))
			}
		}
		recordNotifyDelivery(db, n.CompanyID, notifyChannelSubscribe, n.Subject, deliveryErr, time.Now())
	}
}

// dispatchAdminTodo 异步投递一条待办提醒。所有触发点都走这里，
// 这样「不阻断主流程」与「可同步测试」由同一处保证。
func dispatchAdminTodo(db *gorm.DB, cfg config.Config, n adminTodoNotice) {
	dispatch(notifyAdminTodo(db, cfg, n))
	// 企微自建应用定向提醒（0103）：与订阅消息并列的第四条通道，
	// 按企业配置与管理员 userid 映射决定是否发；未配置时静默跳过。
	dispatchWecomAppTodo(db, n)
}

// notifyPlatformAdminTodo 给平台超管（company_id = 0）里「显式开启待办提醒」的
// 账号下发一条通知。
//
// 为什么不能复用 notifyAdminTodo：那条按 company_id 查收件人，而平台超管的
// company_id 恒为 0，函数开头 `n.CompanyID <= 0` 就直接 return —— 企业自助注册
// 的申请没有归属企业，让平台超管永远收不到「有人注册了」的提醒。
//
// 收件人口径与 notifyAdminTodo 完全一致：只看 todo_subscribe（主动意愿）+ 已绑
// 微信（送达通道，wx_openid 非空）。只绑过微信未免密登录不算同意收推送。
// 模板与凭据按绑定来源选：平台超管只可能从平台版小程序绑定 → source=0 → 全局模板。
func notifyPlatformAdminTodo(db *gorm.DB, cfg config.Config, n adminTodoNotice) func() {
	return func() {
		if db == nil {
			return
		}
		var admins []model.Admin
		if err := db.Where("company_id = ? AND todo_subscribe = ? AND wx_openid <> ?",
			0, true, "").Find(&admins).Error; err != nil {
			log.Printf("[SUBSCRIBE] 查询平台超管待办提醒收件人失败 err=%v", err)
			return
		}
		if len(admins) == 0 {
			return
		}
		var deliveryErr string
		for _, a := range admins {
			source := wxSourceOf(db, cfg, 0, a.WXAppID)
			tplID, fields := adminTodoTemplate(db, source)
			if tplID == "" {
				continue // 未配平台待办模板 = 这一路不启用
			}
			if len(fields) != 3 {
				deliveryErr = "平台待办提醒模板字段配置有误：需要 3 项（事项/摘要/备注），请检查模板字段名"
				log.Printf("[SUBSCRIBE] 平台待办提醒模板字段配置有误：需要 3 项（事项/摘要/备注），实际 %d 项 %v", len(fields), fields)
				continue
			}
			data := map[string]string{
				fields[0]: clipRunes(n.Subject, 20),
				fields[1]: clipRunes(n.Summary, 20),
				fields[2]: clipRunes(n.Remark, 20),
			}
			err := sendSubscribe(wxAppOf(db, source, cfg), wechat.SubscribeMsg{
				ToUser:     a.WXOpenID,
				TemplateID: tplID,
				Page:       n.Page,
				Data:       data,
			})
			switch {
			case err == nil:
				markAdminTodoNotifyFailed(db, a.ID, false)
			case wechat.IsSubscribeNotGranted(err):
				markAdminTodoNotifyFailed(db, a.ID, true)
				deliveryErr = subscribeDeliveryError(err)
				log.Printf("[SUBSCRIBE] 平台待办提醒未送达（用户未订阅或配额已用尽）admin=%d", a.ID)
			default:
				deliveryErr = subscribeDeliveryError(err)
				log.Printf("[SUBSCRIBE] 平台待办提醒发送失败 admin=%d err=%v；%s",
					a.ID, err, wechat.SubscribeErrHint(err))
			}
		}
		recordNotifyDelivery(db, 0, notifyChannelSubscribe, n.Subject, deliveryErr, time.Now())
	}
}

// dispatchPlatformAdminTodo 异步投递一条平台超管待办提醒。
func dispatchPlatformAdminTodo(db *gorm.DB, cfg config.Config, n adminTodoNotice) {
	dispatch(notifyPlatformAdminTodo(db, cfg, n))
}

// employeeLeadNotice 一条「名片主人收到新线索」的素材。
//
// 与 adminTodoNotice 刻意分开：收件人是**单个员工**（不是全企业管理员），
// 由 staffID 指定；模板、跳转页也都是独立的第三套。
type employeeLeadNotice struct {
	CompanyID int64
	StaffID   int64
	// Subject 事项名称（模板第一项，thing ≤20 字符）
	Subject string
	// Summary 线索摘要（模板第二项，≤5 字符，phrase / thing 都能容下）
	Summary string
	// Remark 备注说明（模板第三项，thing ≤20 字符）
	Remark string
	// Page 点开卡片后跳转的小程序页面（不带前导斜杠）
	Page string
}

// notifyEmployeeLead 给这条线索对应的名片主人下发一条通知。
//
// 三条硬条件，缺一不发：
//  1. 员工本人显式开过提醒（lead_notify=1）——绑定 openid 只代表能免密登录，
//     不能推断他愿意收推送。这一条是「明确不要 vs 没表态」里的前者。
//  2. openid 非空——没有可送达的通道。
//  3. 本企业配了 lead notify 模板——未配置视为功能未启用。
//
// 只发给 StaffID 一个人，绝不按 company_id 群发：访客是冲着某个人来的，
// 把他的线索推给全公司，既打扰无关员工，也会把一次性配额浪费在错误的人身上。
//
// 发不出去不是故障：一次性订阅按模板计配额且无查询接口，43101 是正常现象。
// 所有失败只记日志，绝不回退到留资接口上——线索已经落库，通知只是增强。
func notifyEmployeeLead(db *gorm.DB, cfg config.Config, n employeeLeadNotice) func() {
	return func() {
		if db == nil || n.CompanyID <= 0 || n.StaffID <= 0 {
			return
		}
		var emp model.Employee
		res := db.Select("staff_id, company_id, openid, open_app_id, status, lead_notify").
			Where("staff_id = ? AND company_id = ? AND lead_notify = ? AND openid <> ? AND status = ?",
				n.StaffID, n.CompanyID, true, "", "enabled").
			Limit(1).Find(&emp)
		if res.Error != nil {
			log.Printf("[SUBSCRIBE] 查询新线索提醒收件人失败 company=%d staff=%d err=%v",
				n.CompanyID, n.StaffID, res.Error)
			return
		}
		// 正常三态（没开提醒 / 没绑微信 / 已禁用）用 RowsAffected 判，
		// 不打「查不到」日志——那会每来一条线索就刷一行，把真正的故障淹掉。
		if res.RowsAffected == 0 {
			return
		}
		source := wxSourceOf(db, cfg, n.CompanyID, emp.OpenAppID)
		tplID, fields := leadNotifyTemplate(db, source)
		if tplID == "" {
			return // 未配置模板 = 功能未启用
		}
		if len(fields) != 3 {
			msg := "新线索提醒模板字段配置有误：需要 3 项（事项/摘要/备注），请检查模板字段名"
			log.Printf("[SUBSCRIBE] %s，实际 %d 项 %v", msg, len(fields), fields)
			recordNotifyDelivery(db, n.CompanyID, notifyChannelSubscribe, n.Subject, msg, time.Now())
			return
		}
		data := map[string]string{
			fields[0]: clipRunes(n.Subject, 20),
			// 新线索模板第二项是「留言内容」（thing 类型，≤20 字符）：按 20 截断，
			// 不再为兼容 phrase（≤5）牺牲可读性——5 字会把真实留言截成半截话。
			fields[1]: clipRunes(n.Summary, 20),
			fields[2]: clipRunes(n.Remark, 20),
		}
		sendErr := sendSubscribe(wxAppOf(db, source, cfg), wechat.SubscribeMsg{
			ToUser:     emp.OpenID,
			TemplateID: tplID,
			Page:       n.Page,
			Data:       data,
		})
		var deliveryErr string
		switch {
		case sendErr == nil:
			// 送达成功：清掉之前可能记过的「未送达」标记
			markEmployeeLeadNotifyFailed(db, n.StaffID, false)
		case wechat.IsSubscribeNotGranted(sendErr):
			// 43101：配额用尽 / 未授权。落标记让员工线索页提示「补充授权」
			markEmployeeLeadNotifyFailed(db, n.StaffID, true)
			deliveryErr = subscribeDeliveryError(sendErr)
			log.Printf("[SUBSCRIBE] 新线索提醒未送达（用户未订阅或配额已用尽）company=%d staff=%d",
				n.CompanyID, n.StaffID)
		default:
			deliveryErr = subscribeDeliveryError(sendErr)
			log.Printf("[SUBSCRIBE] 新线索提醒发送失败 company=%d staff=%d err=%v；%s",
				n.CompanyID, n.StaffID, sendErr, wechat.SubscribeErrHint(sendErr))
		}
		recordNotifyDelivery(db, n.CompanyID, notifyChannelSubscribe, n.Subject, deliveryErr, time.Now())
	}
}

// dispatchEmployeeLead 异步投递一条新线索提醒。与 dispatchAdminTodo 并列，
// 两条链路互不依赖：管理员那条失败不影响员工这条，反之亦然。
func dispatchEmployeeLead(db *gorm.DB, cfg config.Config, n employeeLeadNotice) {
	dispatch(notifyEmployeeLead(db, cfg, n))
	// 企微自建应用定向提醒（0103）：只发给 n.StaffID 一位（不是全企业）。
	dispatchWecomAppEmployeeLead(db, n)
}

// LicenseReminderNotifier 把授权临期扫描接到管理员待办提醒。
//
// 平台全局那份授权（companyID=0）没有「本企业管理员」这个收件人集合——
// 那由运维日志 / webhook 负责（见 license/remind.go 的三层提醒）。
// 这里只处理租户授权，避免给平台超管的小程序重复发「某客户快到期了」。
func LicenseReminderNotifier(db *gorm.DB, cfg config.Config) license.ReminderNotifier {
	return func(r license.Reminder) {
		if r.Scope != "tenant" || r.CompanyID <= 0 {
			return
		}
		levelLabel := "授权临期"
		switch r.Status.Level {
		case license.ExpiryLevelUrgent:
			levelLabel = "授权即将到期"
		case license.ExpiryLevelExpired:
			levelLabel = "授权已到期"
		}
		// 模板第二项通常限 20 字符，完整的 Text() 会被截断，反而看不清关键信息。
		summary := fmt.Sprintf("还剩 %d 天", r.Status.DaysLeft)
		if r.Status.Level == license.ExpiryLevelExpired {
			summary = fmt.Sprintf("已过期 %d 天", -r.Status.DaysLeft)
		}
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: r.CompanyID,
			Subject:   levelLabel,
			Summary:   summary,
			Remark:    license.RenewHint(license.PrivateMode()),
			Page:      "pages/admin/home/home",
		})
	}
}

// RegisterSubscribe 注册订阅消息相关接口。
func RegisterSubscribe(r *gin.Engine, db *gorm.DB, cfg config.Config) {
	// 小程序在调 wx.requestSubscribeMessage 之前要知道模板 ID。
	//
	// 公开接口，理由：模板 ID 不是密钥——用户在微信授权弹窗里本来就能看到模板名称，
	// 而访客在提交开通申请**之前**还没有任何身份，挂鉴权等于这个功能对最需要它的人
	// （还没开通的员工）不可用。响应里只有模板 ID，不含任何凭据。
	//
	// 未配置时回空串：小程序据此跳过授权请求，不弹一个「没有任何模板」的窗
	// （微信对空 tmplIds 会直接 fail，用户看到的是点了没反应）。
	r.GET("/api/subscribe/config", func(c *gin.Context) {
		// companyId 来自小程序端（getCompanyId）：企业独立版用它拿到自己账号下的模板；
		// 平台模式传 0 / 不传则回落全局模板。该接口公开——模板 ID 不是密钥
		// （用户授权弹窗里本就可见），泄露无妨，且访客提交申请前尚无身份不能挂鉴权。
		companyID, _ := strconv.ParseInt(c.Query("companyId"), 10, 64)
		if companyID < 0 {
			companyID = 0
		}
		tplID, _ := auditTemplate(db, companyID)
		adminTodoTplID, _ := adminTodoTemplate(db, companyID)
		leadNotifyTplID, _ := leadNotifyTemplate(db, companyID)
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"auditTemplateId":      tplID,
				"adminTodoTemplateId":  adminTodoTplID,
				"leadNotifyTemplateId": leadNotifyTplID,
			},
		})
	})
}
