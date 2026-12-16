-- 0084：首页布局模块变体组合列（home_layouts.layout_variants）。
--
-- 背景：风格系统 v2 把「整页模板」拆成「模块变体 + 预设组合」。第 0 期只落了
-- 合同层（stylepreset 包：模块/变体白名单 + 4 个兼容预设），端上零改动；
-- 本期（第 1 期）落读/下发管道：本列存 {module: variant} 的 JSON 串，公开接口
-- 下发已解析的组合，端上据此挂 .mv-* 类。后台写入口与行业包绑定留第 2 期。
--
-- 为什么空值用 NOT NULL DEFAULT ('')：
--   - 空串 = 没有覆盖，端上沿用 style_id 的兼容版式，视觉零突变，存量行升级
--     逐像素不变；
--   - 与同表的 style_id / order_col 等列一致用 NOT NULL，避免在每个读路径上
--     多一层 nil 判断；GORM 用 string 映射，空串即缺省。
--   - 脏 JSON（绕过后台直接改库）由 stylepreset.ParseVariantMap 在读取侧兜底
--     回落空组合，不让一条装饰性坏数据打不开名片页。
--
-- 默认值必须写成表达式 DEFAULT ('')：MySQL 8.0 拒绝 TEXT/BLOB/JSON 列用
-- 字面量 DEFAULT ''（Error 1101），SQLite 两种写法都接受。括号版是两边唯一
-- 都合法且 information_schema.column_default 一致的写法，并由真实 MySQL parity
-- （TestCleanSchemaMatchesHistoryReplay）对账钉住。
-- MySQL 的 JSON 列不能带 DEFAULT，故用 TEXT 而非 JSON 类型；内容仍是合法 JSON。
-- 方言：SQLite / PostgreSQL 由 GORM AutoMigrate 按模型 tag 补列；
-- MySQL（生产 / parity）由本迁移补。裸 DDL + 忽略 1060 实现幂等（不用 IF NOT EXISTS）。
-- 列必须追加在表末，否则 information_schema 的 ordinal_position 与纯净基线
-- 不一致，TestCleanSchemaMatchesHistoryReplay 会红。
-- 全新安装由顶层 0001_init.sql 建同构列，本文件只服务升级安装。

ALTER TABLE home_layouts
  ADD COLUMN layout_variants TEXT NOT NULL DEFAULT ('')
  COMMENT '模块变体组合 JSON，空串=沿用 style_id 兼容版式零突变，第2期开放写入';
