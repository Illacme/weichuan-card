-- 0074：名片主人「新线索提醒」订阅配置。
--
-- 背景：访客留资只通知企业管理员，名片主人（员工）完全不知道有人冲着自己
-- 留了联系方式。端上虽然有「访客线索」入口和未读角标，但那要主动打开小程序
-- 才看得见——与「服务通知」里那条可点的卡片不是一回事。
--
-- 三列各有职责：
--   1. employees.lead_notify：员工是否明确同意接收新线索提醒。默认 0，
--      只有本人在小程序里点「开启提醒」并授权后才置 1。已绑定微信只代表
--      能免密登录，不能推断他愿意收推送，所以绝不按 openid 非空盲发。
--   2/3. company_wx_app 两列：企业独立版小程序用自家 AppID，订阅模板必须是
--      那个账号下的，不能借用平台模板（AppID 不同会静默发不出去）。
--      配了凭据却没配模板时视为该企业不发，不回落平台模板。
--
-- 与管理员待办模板（0069）刻意分列：收件人不同、跳转页不同、一次性订阅
-- 按模板计配额，共用会让「开过管理员待办」的人收不到本类通知，语义也乱。
--
-- 新增列都带 DEFAULT，存量行自动补齐为「不开提醒 / 未配模板」，与产品默认一致。
--
-- 方言：本文件只在 MySQL（生产 / parity）执行；SQLite（测试 / devserver）走
-- GORM AutoMigrate，按模型 default tag 建列，口径与这里一致。

ALTER TABLE employees
  ADD COLUMN lead_notify TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否明确同意接收新访客线索提醒（0=不发，1=按一次性订阅发送）';

ALTER TABLE company_wx_app
  ADD COLUMN lead_notify_tmpl_id VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '名片主人新线索提醒订阅模板 ID（仅企业独立版小程序用，与 AppID 绑定）',
  ADD COLUMN lead_notify_tmpl_fields VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '新线索提醒模板字段名，逗号分隔，顺序=事项/摘要/备注';
