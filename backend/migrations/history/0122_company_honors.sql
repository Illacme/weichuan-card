-- 0122：资质荣誉独立成一套数据，与业绩分类彻底解耦（v2 修正）。
-- 0120/0121 把资质荣誉塞进「业绩分类」，导致同一份证书在员工名片页「经典业绩」
-- 与企业门户页重复出现，且只能沿用项目案例的行列表形态，客户不接受。
-- 本迁移：
--   1) 下线 0121 刚加的 portal_honor_category_id（上线当日全为默认值 0，无数据损失）；
--   2) 新建 company_honors 独立表：名称 / 颁发机构 / 获得时间 / 证书图片 / 排序。
-- 门户页用专属「证书墙」呈现（横滑证书卡 + 全屏看大图），不再与经典业绩共用数据或布局。
ALTER TABLE company_infos
  DROP COLUMN portal_honor_category_id;

CREATE TABLE company_honors (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id BIGINT NOT NULL COMMENT '所属企业 ID（与 companies.id 同口径）',
  name VARCHAR(60) NOT NULL DEFAULT '' COMMENT '资质 / 荣誉名称',
  issuer VARCHAR(60) NOT NULL DEFAULT '' COMMENT '颁发机构 / 评定单位',
  issued_at VARCHAR(20) NOT NULL DEFAULT '' COMMENT '获得时间（自由文本，如 2024 / 2024-06；空=不展示）',
  certificate VARCHAR(500) NOT NULL DEFAULT '' COMMENT '证书图片资源引用（空=文字徽章卡）',
  sort INT NOT NULL DEFAULT 0 COMMENT '展示顺序，升序',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL DEFAULT NULL,
  INDEX idx_company_honors_company (company_id),
  INDEX idx_company_honors_deleted (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业资质荣誉（独立证书墙，与业绩分类解耦）';
