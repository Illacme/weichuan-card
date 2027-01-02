package model

import (
	"log"
	"time"

	"gorm.io/gorm"

	"weichuan/internal/pii"
)

// Lead 访客主动留下的联系线索。
//
// 与 stat_events 的关系（刻意分开两张表）：
//   - stat_events 是匿名行为观察：visitor_bid / session_id 盲索引，无 PII，
//     不需要用户同意，只回答「来了多少人、看了什么」；
//   - leads 是访客**显式同意后**留下的身份信息：姓名 / 手机号 / 需求，
//     加密落库，后台按企业隔离查看与跟进。
//
// 把两者混在一张表里会让「匿名统计」变成「可识别个人信息」，统计接口稍有不慎
// 就把手机号带出去；分开后权限边界就是表边界，公开埋点接口永远碰不到 PII。
//
// PII 方案与 Employee / OpenApply 完全一致：明文 gorm:"-" 只在内存，
// 原名列存密文，需要检索的两列另存盲索引。BeforeCreate / AfterFind 负责
// 加解密；更新走显式 map，由 handler 调 pii.Encrypt，绝不写明文。
//
// RevokeBid 是撤回凭据的盲索引：提交时服务端生成一次性随机 token，
// 只把 HMAC 摘要落库，原文随响应交给访客本地保存。撤回接口凭原文等值命中，
// 服务端没有可逆的 token，库泄露也无法反推撤回链接。撤回执行物理删除，
// 不留 PII 墓碑行——PIPL 删除权要的是「删掉」，不是「标记已删但字段还在」。
type Lead struct {
	ID            int64      `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID     int64      `gorm:"column:company_id;index:idx_leads_company_status,priority:1" json:"companyId"`
	StaffID       int64      `gorm:"column:staff_id;index" json:"staffId"`
	VisitorBid    string     `gorm:"column:visitor_bid;type:varchar(64);not null;index" json:"-"`
	SessionID     string     `gorm:"column:session_id;type:varchar(64);not null" json:"-"`
	Source        string     `gorm:"column:source;type:varchar(16);not null;default:'unknown'" json:"source"`
	Status        string     `gorm:"column:status;type:varchar(16);not null;default:'new';index:idx_leads_company_status,priority:2" json:"status"`
	OwnerAdminID  int64      `gorm:"column:owner_admin_id;not null;default:0;index" json:"ownerAdminId"`
	RevokeBid     string     `gorm:"column:revoke_bidx;type:varchar(64);not null;uniqueIndex" json:"-"`
	SLANotifiedAt *time.Time `gorm:"column:sla_notified_at" json:"-"`
	// LastFollowAt / NextFollowAt 是跟进时间线的冗余摘要（0101）：每次新增跟进记录
	// 同步刷新，列表页不必逐条线索查 lead_follows 就能显示「最近跟进 / 下次跟进」。
	// NextFollowAt 为 NULL 表示当前没有约定的下次跟进（0102 到点提醒据此扫描）。
	LastFollowAt *time.Time `gorm:"column:last_follow_at" json:"lastFollowAt"`
	NextFollowAt *time.Time `gorm:"column:next_follow_at" json:"nextFollowAt"`
	// NextFollowNotifiedAt 到点跟进提醒最近一次已发送的时间（0102）。
	// 一次约定只提醒一次：发出后写入，新增跟进记录重设 next_follow_at 时清回 NULL。
	// json:"-"：纯内部去重状态，不出任何对外契约。
	NextFollowNotifiedAt *time.Time `gorm:"column:next_follow_notified_at" json:"-"`
	CreatedAt            time.Time  `gorm:"column:created_at;index" json:"createdAt"`
	UpdatedAt            time.Time  `gorm:"column:updated_at" json:"updatedAt"`

	// 明文只在内存里流转，绝不落库、绝不出现在日志。
	Name    string `gorm:"-" json:"name"`
	Phone   string `gorm:"-" json:"phone"`
	Need    string `gorm:"-" json:"need"`
	Company string `gorm:"-" json:"company,omitempty"`
	Note    string `gorm:"-" json:"note"`

	NameEnc    string `gorm:"column:name;type:varchar(512);not null" json:"-"`
	PhoneEnc   string `gorm:"column:phone;type:varchar(512);not null" json:"-"`
	NeedEnc    string `gorm:"column:need;type:text;not null" json:"-"`
	CompanyEnc string `gorm:"column:company;type:varchar(512);not null" json:"-"`
	// Note 是管理员跟进备注，用户可能顺手把手机号写进去，同样按 PII 加密。
	NoteEnc string `gorm:"column:note;type:text;not null" json:"-"`

	NameBidx  string `gorm:"column:name_bidx;type:varchar(64);not null;index" json:"-"`
	PhoneBidx string `gorm:"column:phone_bidx;type:varchar(64);not null;index" json:"-"`
}

// 线索状态：new = 待联系，following = 跟进中，won = 已成交，lost = 已放弃。
// 撤回走物理删除，不占一个 status 档位——让每个库里的状态都对应一条真实线索。
const (
	LeadStatusNew       = "new"
	LeadStatusFollowing = "following"
	LeadStatusWon       = "won"
	LeadStatusLost      = "lost"
)

var leadStatuses = map[string]bool{
	LeadStatusNew: true, LeadStatusFollowing: true,
	LeadStatusWon: true, LeadStatusLost: true,
}

// NormalizeLeadStatus 归一线索状态；非法值返回空串，由接口显式拒绝。
func NormalizeLeadStatus(s string) string {
	if leadStatuses[s] {
		return s
	}
	return ""
}

// 企业门户页访客留资的承接方（0124）。admin = 只进管理员待办，staff = 指定员工。
const (
	PortalLeadTargetAdmin = "admin"
	PortalLeadTargetStaff = "staff"
)

// NormalizePortalLeadTarget 归一门户留资承接方；空串 / 非法值返回空串，由接口显式拒绝。
func NormalizePortalLeadTarget(s string) string {
	if s == PortalLeadTargetAdmin || s == PortalLeadTargetStaff {
		return s
	}
	return ""
}

func (l *Lead) BeforeCreate(tx *gorm.DB) error {
	var err error
	for _, pair := range []struct {
		plain string
		dst   *string
	}{
		{l.Name, &l.NameEnc}, {l.Phone, &l.PhoneEnc}, {l.Need, &l.NeedEnc},
		{l.Company, &l.CompanyEnc}, {l.Note, &l.NoteEnc},
	} {
		if *pair.dst, err = pii.Encrypt(pair.plain); err != nil {
			return err
		}
	}
	l.NameBidx = pii.BlindIndex(l.Name)
	l.PhoneBidx = pii.BlindIndex(l.Phone)
	if l.Status == "" {
		l.Status = LeadStatusNew
	}
	return nil
}

func (l *Lead) AfterFind(tx *gorm.DB) error {
	dec := func(col, enc string) string {
		v, err := pii.Decrypt(enc)
		if err != nil {
			log.Printf("[PII][WARN] 线索 %d 的 %s 解密失败（已留空）：%v", l.ID, col, err)
			return ""
		}
		return v
	}
	l.Name = dec("name", l.NameEnc)
	l.Phone = dec("phone", l.PhoneEnc)
	l.Need = dec("need", l.NeedEnc)
	l.Company = dec("company", l.CompanyEnc)
	l.Note = dec("note", l.NoteEnc)
	return nil
}
