-- 0087：企业小程序接入方式（company.mp_mode）。
--
-- 背景：同一后台同时承载两种交付形态：
--   - platform    平台统一版：一个平台小程序服务所有企业，扫码 scene / 分享 query
--                 里的 companyId 决定访客看到哪家企业的名片；
--   - independent 企业自有小程序：源码编译期写死 company_id，用企业自己的
--                 AppID / 上传密钥 / 订阅模板 / 版本发布。
--
-- 过去靠「有没有配 company_wx_app 凭据」隐式推断形态，导致平台版企业在
-- 企业管理页也看到凭据、版本、白标码等一堆用不上的操作。现在把形态做成
-- 企业的一等属性：界面按它分发操作，后端按它拦截越形态的写请求。
--
-- 存量数据回填：已有成对 AppID + AppSecret 的企业按「实际正在用自有小程序」
-- 归入 independent；其余默认 platform。半配置（只有 AppID）仍归 platform，
-- 与 configuredWXCompanies 的口径一致。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层纯净基线 0001_init.sql
-- 建同构列。

ALTER TABLE company
  ADD COLUMN mp_mode VARCHAR(16) NOT NULL DEFAULT 'platform'
  COMMENT '小程序接入方式：platform=平台统一版 / independent=企业自有小程序';

UPDATE company c
  INNER JOIN company_wx_app w ON w.company_id = c.id AND w.app_id <> '' AND w.app_secret <> ''
  SET c.mp_mode = 'independent';
