package model

import "time"

// IndustryPackSetting 行业包的运行时运营覆盖（当前只有启用/停用一项）。
//
// 与 industrypack 编译清单的边界：
//   - 包内容（分类、标题、素材、版本、变体）只来自 go:embed 的 packs/*.json，
//     后台读得到、改不了，也不会因为这张表而多出「编辑包内容」的入口；
//   - 这里只存「某个包在运行时是否允许用于开通/绑定/换包/升级」的覆盖行。
//
// 为什么缺行表示「跟随清单」而不是补一行 true：
// 包随二进制发版，新包第一次出现时如果数据库里没有它的行就必须天然可用，
// 否则每次加包都要先跑一次数据初始化，漏了就变成「后台看得到却开不了」。
// 显式停用是一行 enabled=false，显式启用是一行 enabled=true。
//
// Enabled 不加 gorm default tag：显式写 false 必须真的落库，不能被数据库
// 默认值覆盖成 true（与 home_layouts 上那 9 个显示开关同一个坑）。
type IndustryPackSetting struct {
	Code      string     `gorm:"primaryKey;size:64;column:code" json:"-"`
	Enabled   bool       `gorm:"not null;column:enabled" json:"-"`
	UpdatedAt *time.Time `gorm:"column:updated_at" json:"-"`
	UpdatedBy int64      `gorm:"not null;default:0;column:updated_by" json:"-"`
}

func (IndustryPackSetting) TableName() string { return "industry_pack_settings" }
