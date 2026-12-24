-- 0090：首页「头像 / Logo 点击弹码」开关（home_layouts）。
--
-- 背景：企业码与员工名片码的主要使用场景是线下出示给对方扫码，入口因此收敛到
-- 名片第一屏的员工头像（员工码）与企业 Logo / 无 Logo 时的企业简称（企业码），
-- 不往首页内容流插卡片——既不打断四套风格的版式，也把出示路径缩到一次点击。
--
-- 缺省 1 = 开启：加开关前头像与 Logo 只是静态展示，开启后是纯增量交互，
-- 不改变任何既有视觉。与 0079 的十个 bool 同构，刻意不依赖 GORM default tag
-- 存 false（带 default 的 bool 零值会被 INSERT 省略），由迁移 DEFAULT 1 +
-- 读取侧初始化 + 新行 created 显式赋值 + 写入侧 *bool 四处协作。
--
-- 列追加在表末，保持 information_schema.ordinal_position 与纯净基线一致。
-- SQLite（测试 / devserver）由 GORM AutoMigrate 按模型列补齐；
-- MySQL（生产 / parity）由本迁移补齐；全新安装由 0001_init.sql 建同构列。

ALTER TABLE home_layouts
  ADD COLUMN show_card_code_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片首页是否允许点员工头像 / 企业 Logo（无 Logo 用企业简称）弹出对应小程序码：1=开启（缺省），0=关闭';
