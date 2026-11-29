-- 0068：访客洞察数据地基（stat_events.visitor_bid / session_id）。
--
-- 背景：现有 8 类埋点回答的是「发生了多少次」——访问数、点击数、浏览 TOP 榜，
-- 全是次数口径。次数不等于人数：同一个人反复进名片会记多条 visit，
-- 后台看不出「来了多少独立的人」「有多少人回头」「看完之后有没有联系」。
--
-- 两列都是埋点的必填维度，与事件同批落库：
--   1. visitor_bid：匿名访客盲索引。端上本地生成一个随机 UUID（不取 openid、
--      不要求授权），服务端用 pii.BlindIndex 做 HMAC-SHA256 后落 64 位十六进制，
--      原文不入库、不出接口，也不参与权限 / 租户 / 计费判断。
--   2. session_id：一次小程序冷启动到退出的会话标识。visit 的「页面实例去重」
--      回答来了几次，session 用来串「访问 → 内容浏览 → 联系/保存」路径。
--
-- 两列 NOT NULL 且无空串兜底：进水口校验 UUID 形状，非法请求直接拒绝，
-- 保证洞察表的每一行都能进入人数与漏斗统计。本迁移只允许在空埋点表上执行；
-- 非空表由 migrate.migrationPreflight 显式拒绝，不依赖 MySQL sql_mode 去决定
-- 是报错还是默填空串。
--
-- 索引按查询形态选列序：
--   idx_stat_visitor (visitor_bid, stat_date)
--       独立访客按日期范围 COUNT(DISTINCT visitor_bid)；回访还要比较同一
--       访客在其他日期的行，bid 打头才能命中最左前缀。
--   idx_stat_session (session_id, event_type)
--       漏斗按 session 分组、用 MAX(CASE WHEN event_type=...) 汇聚。
--
-- 方言：本文件只在 MySQL（生产 / parity）执行；SQLite / PostgreSQL 走 GORM
-- AutoMigrate，按模型 tag 建同名索引，口径与这里一致。

ALTER TABLE stat_events
  ADD COLUMN visitor_bid VARCHAR(64) NOT NULL AFTER source,
  ADD COLUMN session_id VARCHAR(64) NOT NULL AFTER visitor_bid,
  ADD INDEX idx_stat_visitor (visitor_bid, stat_date),
  ADD INDEX idx_stat_session (session_id, event_type);
