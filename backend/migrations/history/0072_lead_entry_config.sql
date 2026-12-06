-- 0072：名片页留资模块开关 + 对外联系承诺天数（home_layouts）。
--
-- 两件事放一起，是因为它们同属「小程序设置 → 名片页面样式」页签、同一次保存：
--
--   1. show_lead_entry：名片页是否展示访客留资入口。
--      默认 1——这是既有的商机入口，加开关只为给不想被打扰的企业一个选择，
--      不能因为加了这个开关就默认关闭（那等于静默下掉所有企业的获客入口）。
--
--   2. lead_promise_days：留资成功页的对外联系承诺（「N 天内联系您」），0 = 不承诺。
--      默认 0：不能替企业许下它没答应的时限。
--      与内部 SLA（lead_sla_days，默认 3）刻意分成两列：前者调的是
--      「几天没联系要提醒管理员」，后者调的是「对访客说什么」——
--      合成一列，改内部提醒阈值就会悄悄改掉对外话术。
--
-- 全新安装由顶层纯净基线建同构列；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN show_lead_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片页是否展示访客留资入口，默认1=显示';

ALTER TABLE home_layouts
  ADD COLUMN lead_promise_days INT NOT NULL DEFAULT 0
  COMMENT '留资成功页对外联系承诺天数，0=不承诺只说尽快';
