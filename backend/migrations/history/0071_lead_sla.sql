-- 0071：线索 SLA 超时标记（leads.sla_notified_at）。
--
-- 背景：线索停在「待联系」超过可配置天数后，系统给已开启待办提醒的管理员
-- 发一条订阅消息；发过就记时间戳，后续每日扫描不再重复发——避免每天给
-- 同一批线索刷通知，把一次性订阅配额耗光。
--
-- 全新安装由顶层纯净基线建同构列；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE leads
  ADD COLUMN sla_notified_at DATETIME NULL
  COMMENT 'SLA 超时通知已发送的时间；NULL = 尚未通知过';
