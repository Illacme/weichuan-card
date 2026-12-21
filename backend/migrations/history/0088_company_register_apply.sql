-- 0088：访客自助注册企业申请（company_register_applies）。
--
-- 背景：平台级小程序（SOURCE_COMPANY_ID=0）的访客看到企业名片后，想注册自己的
-- 企业名片。本表承载这类「创建全新企业」的申请，与 open_applies（员工加入已有
-- 企业）严格分开：
--   - open_applies           申请归属某家企业，通过后建员工；
--   - company_register_applies 无归属租户，通过后建 company + 管理员 + 试用授权。
--
-- 两个后台开关（sys_setting，随 0088 由 seed 补默认值）控制行为：
--   - mp_register_enabled      平台小程序是否显示「注册我的企业」入口；
--   - mp_register_auto_approve 提交后是否免审核自动开通（默认关 = 进平台超管审核队列）。
--
-- PII 口径：联系人姓名 / 手机号存 AES-GCM 密文，配套盲索引供按手机查重；
-- 企业名称 / 简称 / 管理员账号非个人信息，明文存。密码提交时当场 hash，
-- 明文不落库、不出参。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层 0001_init.sql 建同构表。

CREATE TABLE IF NOT EXISTS company_register_applies (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  company_name    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '申请注册的企业全称',
  short_name      VARCHAR(128) NOT NULL DEFAULT '' COMMENT '企业简称',
  admin_username  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '申请自设的管理员账号（全局唯一）',
  password_hash   VARCHAR(255) NOT NULL DEFAULT '' COMMENT '管理员密码 bcrypt 哈希，明文不落库',
  openid          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '提交者微信 openid，用于回发审核结果通知',
  contact_name    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '联系人姓名密文',
  phone           VARCHAR(512) NOT NULL DEFAULT '' COMMENT '联系人手机号密文',
  contact_name_bidx VARCHAR(64) NOT NULL DEFAULT '' COMMENT '联系人姓名盲索引',
  phone_bidx      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '联系人手机号盲索引，供查重',
  status          VARCHAR(16)  NOT NULL DEFAULT 'pending' COMMENT 'pending/approved/rejected',
  reject_reason   VARCHAR(255) NOT NULL DEFAULT '' COMMENT '驳回理由',
  company_id      BIGINT       NOT NULL DEFAULT 0 COMMENT '开通后落成的企业 id，0=未开通',
  created_at      DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_cra_status (status),
  KEY idx_cra_phone_bidx (phone_bidx),
  KEY idx_cra_username (admin_username),
  KEY idx_cra_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='平台小程序访客自助注册企业申请';
