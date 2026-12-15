-- 0082：企业记录「上次应用行业包的基线快照」（company.industry_pack_snapshot）。
--
-- 背景：行业包会随二进制升版本（1.0.0 → 1.1.0），升级必须只改客户没动过的项。
-- 判断「动过没有」需要知道上次包写下的默认值是什么；只拿新包默认值和现网行比会
-- 把「客户恰好改成新默认同值」误判成没改，旧默认值又已无处可查（包里只留当前版）。
-- 所以开通 / 升级成功时把当时的有效默认值（外观两轴、四个板块标题、留资入口与
-- 承诺天数，以及包给的分类骨架名称与排序）序列化进本列。
--
-- why TEXT NULL：
--   - 快照是 JSON（约 1KB 量级），用 TEXT 足够；
--   - MySQL 的 TEXT 列不能带 DEFAULT，且给存量行补 NOT NULL 会撞严格模式，
--     所以用 NULL 表达「没有基线」——存量已绑定包的企业在这里是 NULL，
--     升级接口据此拒绝自动升级（宁可不改，也不能把客户配置当没改过覆盖掉）。
--
-- 只在服务端读写，不进任何出参；模型上 json:"-"。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。列必须追加在表末，否则
-- information_schema 的 ordinal_position 与纯净基线不一致，
-- TestCleanSchemaMatchesHistoryReplay 会红。
--
-- 全新安装由顶层纯净基线 0001_init.sql 建同构列，本文件只服务升级安装。

ALTER TABLE company
  ADD COLUMN industry_pack_snapshot TEXT NULL
  COMMENT '上次成功应用行业包时的基线快照 JSON（NULL=无基线，如存量绑定）。升级时与现网行比较，客户改过的项不覆盖';
