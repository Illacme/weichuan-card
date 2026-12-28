package model

import (
	"log"
	"time"

	"gorm.io/gorm"

	"weichuan/internal/pii"
)

// LeadFollow 线索跟进记录（0101，增长项 2 移动跟进闭环期 A）。
//
// 一条记录 = 一次真实的跟进动作（电话 / 微信 / 到店 / 其他），由名片主人（员工）
// 或管理员在小程序 / 后台写下。与 leads.note 的区别：
//   - leads.note 是管理员可反复覆盖的单条「当前备注」，用于兼容旧后台与 CSV；
//   - lead_follows 是只增不改的时间线：每次跟进留一行，谁在什么时候联系了、
//     结果是什么状态、约了下次什么时候再跟进。
//
// 隐私边界：
//   - Content 是自由文本，员工可能顺手写下手机号 / 微信号，落库前用 pii.Encrypt
//     加密（content 列存密文，明文只在内存）；
//   - 只按企业 / 线索归属授权读取，无盲索引、不做全文检索；
//   - 访客撤回留资（DELETE /api/lead）时按 lead_id 物理级联删除，不留密文墓碑；
//   - 审计只记渠道 / 状态 / 是否约了下次跟进，不记内容原文。
//
// 只增不改：没有 UpdatedAt，也不提供编辑 / 删除单条记录的接口。
type LeadFollow struct {
	ID           int64      `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	CompanyID    int64      `gorm:"column:company_id;index:idx_lead_follows_lead,priority:1" json:"companyId"`
	LeadID       int64      `gorm:"column:lead_id;index:idx_lead_follows_lead,priority:2" json:"leadId"`
	ActorType    string     `gorm:"column:actor_type;type:varchar(16);not null;default:'admin'" json:"actorType"`
	ActorID      int64      `gorm:"column:actor_id;not null;default:0" json:"actorId"`
	ActorName    string     `gorm:"column:actor_name;type:varchar(64);not null;default:''" json:"actorName"`
	Channel      string     `gorm:"column:channel;type:varchar(16);not null;default:'phone'" json:"channel"`
	StatusAfter  string     `gorm:"column:status_after;type:varchar(16);not null;default:''" json:"statusAfter"`
	NextFollowAt *time.Time `gorm:"column:next_follow_at" json:"nextFollowAt"`
	CreatedAt    time.Time  `gorm:"column:created_at;index" json:"createdAt"`

	// Content 明文只在内存里流转，绝不落库、绝不出现在日志。
	Content string `gorm:"-" json:"content"`
	// ContentEnc 是 content 列的密文（pii.Encrypt）。
	ContentEnc string `gorm:"column:content;type:text;not null" json:"-"`
}

// 跟进人类型：employee = 名片主人（员工端），admin = 管理员（后台 / 管理端小程序）。
const (
	LeadFollowActorAdmin    = "admin"
	LeadFollowActorEmployee = "employee"
)

// 跟进渠道：员工/管理员实际联系访客的方式。默认 phone（拨号后记跟进）。
const (
	LeadChannelPhone  = "phone"
	LeadChannelWechat = "wechat"
	LeadChannelVisit  = "visit"
	LeadChannelOther  = "other"
)

var leadChannels = map[string]bool{
	LeadChannelPhone: true, LeadChannelWechat: true,
	LeadChannelVisit: true, LeadChannelOther: true,
}

// NormalizeLeadChannel 归一跟进渠道；空值按 phone（拨号后记跟进的默认路径），
// 非法值返回空串由接口显式拒绝。
func NormalizeLeadChannel(s string) string {
	if s == "" {
		return LeadChannelPhone
	}
	if leadChannels[s] {
		return s
	}
	return ""
}

func (f *LeadFollow) BeforeCreate(tx *gorm.DB) error {
	enc, err := pii.Encrypt(f.Content)
	if err != nil {
		return err
	}
	f.ContentEnc = enc
	if f.Channel == "" {
		f.Channel = LeadChannelPhone
	}
	return nil
}

func (f *LeadFollow) AfterFind(tx *gorm.DB) error {
	v, err := pii.Decrypt(f.ContentEnc)
	if err != nil {
		log.Printf("[PII][WARN] 跟进记录 %d 的内容解密失败（已留空）：%v", f.ID, err)
		return nil
	}
	f.Content = v
	return nil
}
