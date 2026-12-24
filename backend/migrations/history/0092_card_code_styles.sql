-- 0092：小程序码入口标识样式 + 弹码弹层背景（home_layouts）。
--
-- 背景：0090 的点击弹码开关上线后，首批客户反馈两件事：
--   ① 头像 / LOGO 上常驻的扫码角标对老员工是多余提示，常驻视觉也破坏名片观感，
--      希望能换更克制的标识，甚至完全不显示；员工本来就知道哪里能点；
--   ② 线下出示 / 印刷物料场景希望弹层背景能与品牌调性一致，而不是只有一种纯白卡片。
--
-- 两列均为纯增量、缺省等于 0090 上线时的既有行为（corner / classic），
-- 存量租户与旧库零视觉突变；读侧与写侧均做白名单归一，挡住绕过后台写库的脏值。
-- 无论弹层背景选哪一档，小程序码本身始终落在纯白安全区上，保证扫码识别率。
--
-- 列追加在表末，保持 information_schema.ordinal_position 与纯净基线一致。
-- SQLite（测试 / devserver）由 GORM AutoMigrate 按模型列补齐；
-- MySQL（生产 / parity）由本迁移补齐；全新安装由 0001_init.sql 建同构列。

ALTER TABLE home_layouts
  ADD COLUMN card_code_badge_style VARCHAR(16) NOT NULL DEFAULT 'corner'
  COMMENT '小程序码入口标识样式（show_card_code_entry=1 时生效）：corner=主题色扫码角标（缺省）、dot=极简圆点、pill=码字小药丸、none=不显示标识';

ALTER TABLE home_layouts
  ADD COLUMN code_modal_style VARCHAR(16) NOT NULL DEFAULT 'classic'
  COMMENT '小程序码弹层背景：classic=纯白卡片浅主题码衬底（缺省）、brand=主题浅渐变、frost=磨砂浅卡片、ink=深墨蓝卡片（码区恒为纯白安全区）';
