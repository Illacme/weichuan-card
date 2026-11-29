-- 0069：小程序「管理员待办提醒」订阅配置。
--
-- 背景：管理员工作台已有统一待办清单，但管理员必须主动打开小程序才看得到。
-- 审核结果通知只发给员工（模板 / 收件人 / 跳转页都不同），不能借用它给管理员
-- 发待办——微信一次性订阅按模板计配额，语义也会完全错乱。
--
-- 三列各有职责：
--   1. admins.todo_subscribe：管理员是否明确开过提醒。绑定微信是为了免密登录，
--      不能据此推断他愿意收推送；默认 0，只有点了「开启提醒」并同意授权才置 1。
--   2/3. company_wx_app 两列：企业独立版小程序用自家 AppID，订阅模板必须是
--      那个账号下的，不能借用平台模板（AppID 不同会静默发不出去）。
--      配了凭据却没配模板时视为该企业不发，不回落平台模板。
--
-- 新增列都带 DEFAULT，存量行自动补齐为「不开提醒 / 未配模板」，与产品默认一致。
--
-- 方言：本文件只在 MySQL（生产 / parity）执行；SQLite（测试 / devserver）走
-- GORM AutoMigrate，按模型 default tag 建列，口径与这里一致。

ALTER TABLE admins
  ADD COLUMN todo_subscribe TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否在小程序里同意过管理员待办提醒（0=不发，1=按一次性订阅发送）';

ALTER TABLE company_wx_app
  ADD COLUMN admin_todo_tmpl_id VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '管理员待办提醒订阅模板 ID（仅企业独立版小程序用，与 AppID 绑定）',
  ADD COLUMN admin_todo_tmpl_fields VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '管理员待办提醒模板字段名，逗号分隔，顺序=事项/摘要/备注';
