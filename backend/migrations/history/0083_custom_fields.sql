-- 0083：P2 自定义字段定义与值（行业包 fields 的租户落地）。
--
-- 背景：行业包的 fields 只能描述「结构」，不能当运行期真值源——包随二进制改版，
-- 已开通客户必须保持自己的字段与已填的值。所以字段定义与值都是租户自己的行：
--   - company_field_defs       字段定义（key / 名称 / 类型 / 范围 / 选项 / 排序）
--   - company_field_values     企业级字段值（一家企业一个字段一行）
--   - employee_field_values    员工级字段值（一个员工一个字段一行）
--
-- 包按 field_key 幂等补定义：已存在同名 key 一律不覆盖（那是客户自己的字段）；
-- 值以 field_id 关联，改名称不会让已填值失联；删定义时显式删值。
-- 类型白名单 text / single_select / multi_select / date / number 由 customfield 包校验，
-- 不支持富文本：值是纯文本，端上按 {{value}} 渲染并自动转义。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层 0001_init.sql 建同构表。

CREATE TABLE IF NOT EXISTS company_field_defs (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  company_id BIGINT       NOT NULL COMMENT '字段归属租户',
  field_key  VARCHAR(48)  NOT NULL COMMENT '租户内唯一标识，包按它幂等补字段',
  label      VARCHAR(32)  NOT NULL COMMENT '后台与名片上展示的字段名',
  field_type VARCHAR(16)  NOT NULL COMMENT 'text/single_select/multi_select/date/number',
  scope      VARCHAR(16)  NOT NULL COMMENT 'company=企业字段 employee=员工字段',
  options    TEXT         NULL COMMENT '选项 JSON 数组，非选项类型恒为 []',
  sort       INT          NOT NULL DEFAULT 0 COMMENT '展示顺序，小的在前',
  created_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cfd_company_key (company_id, field_key),
  KEY idx_cfd_company_scope (company_id, scope, sort)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业自定义字段定义：包只提供默认值，运行期以本表为准';

CREATE TABLE IF NOT EXISTS company_field_values (
  id         BIGINT NOT NULL AUTO_INCREMENT,
  company_id BIGINT NOT NULL COMMENT '字段值归属租户',
  field_id   BIGINT NOT NULL COMMENT '指向 company_field_defs.id',
  value      TEXT   NOT NULL COMMENT '按字段类型归一化后的纯文本值',
  PRIMARY KEY (id),
  UNIQUE KEY uk_cfv_company_field (company_id, field_id),
  KEY idx_cfv_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业级字段值：一家企业一个字段一行';

CREATE TABLE IF NOT EXISTS employee_field_values (
  id         BIGINT NOT NULL AUTO_INCREMENT,
  company_id BIGINT NOT NULL COMMENT '字段值归属租户，与员工归属一致',
  staff_id   BIGINT NOT NULL COMMENT '员工编号',
  field_id   BIGINT NOT NULL COMMENT '指向 company_field_defs.id',
  value      TEXT   NOT NULL COMMENT '按字段类型归一化后的纯文本值',
  PRIMARY KEY (id),
  UNIQUE KEY uk_efv_staff_field (staff_id, field_id),
  KEY idx_efv_company (company_id),
  KEY idx_efv_staff (staff_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工级字段值：一个员工一个字段一行';
