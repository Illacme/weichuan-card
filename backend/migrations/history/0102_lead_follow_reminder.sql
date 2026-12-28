-- 0102：线索到点跟进提醒去重标记（leads.next_follow_notified_at）。
--
-- 背景：增长项 2「移动跟进闭环」期 B。0101 已把约定的下次跟进时间冗余在
-- leads.next_follow_at（有索引 idx_leads_next_follow），这里补一列去重标记：
-- 后台定时扫描 next_follow_at <= now 且本列为 NULL 的未终结线索（new / following），
-- 按企业给管理员发一条待办提醒、按（企业, 名片主人）给员工发一条线索提醒。
--   - 发出后写入本列，同一次约定只提醒一次（一次性订阅配额有限，不能反复推）；
--   - 新增跟进记录重设 next_follow_at 时由 createLeadFollow 清回 NULL，新约定重新计时；
--   - json:"-"，纯内部状态，不出任何对外契约，不记审计。

ALTER TABLE leads
  ADD COLUMN next_follow_notified_at DATETIME NULL
  COMMENT '到点跟进提醒最近一次已发送时间（0102，重设 next_follow_at 时清空）';
