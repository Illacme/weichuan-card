-- 0099：提醒未送达标记（admins.todo_notify_failed_at + employees.lead_notify_failed_at）。
--
-- 背景：微信一次性订阅「同意一次只能发一条」，额度用完后再发返回 43101，但微信
-- 不提供查余额接口。此前服务端只记一行日志，端上仍然显示「提醒已开启」，用户
-- 完全不知道后面的提醒一条都没送达。这里在「发送失败（43101）」时落一个时间戳，
-- 端上（工作台待办提醒 / 员工线索页新线索提醒）据此提示「上次未送达 · 补充授权」；
-- 发送成功或本人重新授权（开启/续期）后清回 NULL。
--   - 只记 43101（未授权或配额用尽）——补充授权能解决的那一类；模板错/网络失败
--     不记，否则会引导用户去做一件没用的事。
--   - 只记个人状态，不记审计，不进任何对外 DTO（json:"-"），经 /api/admin/me 与
--     /api/employee/me 的根级布尔 todoNotifyFailed / leadNotifyFailed 下发。

ALTER TABLE admins
  ADD COLUMN todo_notify_failed_at DATETIME NULL
  COMMENT '待办提醒最近一次未送达（43101）的时间（0099，补充授权后清除）';

ALTER TABLE employees
  ADD COLUMN lead_notify_failed_at DATETIME NULL
  COMMENT '新线索提醒最近一次未送达（43101）的时间（0099，补充授权后清除）';
