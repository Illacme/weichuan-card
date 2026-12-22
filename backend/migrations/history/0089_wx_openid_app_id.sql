-- 0089：记录微信 openid 所属的小程序 AppID（两套凭据自动匹配）。
--
-- 背景：同一管理员可能从朗汇自有小程序（企业 AppID）或平台版小程序（平台 AppID）
-- 登录 / 授权订阅。openid 是「用户 × 小程序」维度的，两套小程序拿到的是不同 openid；
-- 过去绑定时只按管理员所属企业选一套凭据换取，在平台版小程序里就会失败或绑错。
--
-- 现在后端逐套尝试凭据、由微信校验 appid 与 code 是否同属一个小程序，并把命中的
-- AppID 记在绑定记录上。下发订阅消息时必须用同一个 AppID 的凭据与模板，否则
-- 「模板不存在 / openid 无效」会让通知永远发不到，日志里还看不出根因。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层 0001_init.sql 建同构表。

ALTER TABLE admins
  ADD COLUMN wx_app_id VARCHAR(64) NOT NULL DEFAULT '' COMMENT 'wx_openid 所属小程序 AppID，空=老数据按企业口径处理',
  ADD INDEX idx_admins_wx_app_id (wx_app_id);

ALTER TABLE employees
  ADD COLUMN open_app_id VARCHAR(64) NOT NULL DEFAULT '' COMMENT 'openid 所属小程序 AppID，空=老数据按企业口径处理',
  ADD INDEX idx_emp_open_app_id (open_app_id);
