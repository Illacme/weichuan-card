package model

import (
	"time"

	"gorm.io/gorm"
)

// CompanyHonor 企业资质荣誉（0122）：独立于业绩分类，专供企业门户页「证书墙」展示。
//
// 为什么不复用业绩分类（0120 / 0121 的教训）：
//   - 资质证书是「凭证」而非「项目案例」，挂在业绩分类下会让同一张证书同时出现在
//     员工名片页「经典业绩」和企业门户页，客户无法只在门户展示；
//   - 复用项目案例的行列表形态（封面 + 名称 + 简介 → 项目详情）也表达不出证书的
//     颁发机构 / 获得时间 / 全屏验真，客户不接受。
type CompanyHonor struct {
	ID          int64          `gorm:"primaryKey;column:id" json:"id"`
	CompanyID   int64          `gorm:"column:company_id;index" json:"companyId"`
	Name        string         `gorm:"column:name;size:60;not null;default:''" json:"name"`
	Issuer      string         `gorm:"column:issuer;size:60;not null;default:''" json:"issuer"`
	IssuedAt    string         `gorm:"column:issued_at;size:20;not null;default:''" json:"issuedAt"`
	Certificate string         `gorm:"column:certificate;size:500;not null;default:''" json:"certificate"`
	Sort        int            `gorm:"column:sort;not null;default:0" json:"sort"`
	CreatedAt   time.Time      `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt   time.Time      `gorm:"column:updated_at" json:"updatedAt"`
	DeletedAt   gorm.DeletedAt `gorm:"column:deleted_at" json:"-"`
}

const (
	MaxHonorNameRunes   = 60
	MaxHonorIssuerRunes = 60
	MaxHonorIssuedRunes = 20
)
