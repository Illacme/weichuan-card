-- 0076：三个模块标题的显示开关与自定义名称（home_layouts）。
--
-- 加配置前，端上写死三个区块标题：「公司简介」（叠在封面图左上角）、
-- 「经典业绩」「业务服务」（板块顶部）。本迁移给每块加一对列：
--
--   1. show_*_title：是否显示标题。缺省 true——加开关前的既有版式，
--      存量租户升级后不会有任何视觉变化；只给「想极简、不要区块标题」的
--      企业一个关闭选择。
--   2. *_title：自定义名称。缺省空串 = 端上回落写死的默认名，
--      同样零视觉突变；企业改名后由公开接口下发新名，端上优先用它。
--      开关与名称拆成两列：只关显示不该丢掉已改的名字，再打开时还在。
--
-- 名称列用 VARCHAR(32)：模块标题是短词（4~8 字常见），32 字节足够，
-- 过长由写入侧截断，避免脏值把端上标题撑破版式。
--
-- 全新安装由顶层纯净基线建同构列；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN show_intro_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示公司简介模块标题：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_achievement_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示经典业绩模块标题：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_service_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示业务服务模块标题：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN intro_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '公司简介模块自定义标题，空串=用默认名「公司简介」';

ALTER TABLE home_layouts
  ADD COLUMN achievement_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '经典业绩模块自定义标题，空串=用默认名「经典业绩」';

ALTER TABLE home_layouts
  ADD COLUMN service_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '业务服务模块自定义标题，空串=用默认名「业务服务」';
