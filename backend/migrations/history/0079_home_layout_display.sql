-- 0079：首页模块级开关、名片卡字段显隐、简介截断与留资入口标题（home_layouts）。
--
-- 背景：加这批配置前，首页只有「板块标题」能关，模块本身关不掉，名片卡的
-- 联系方式也是「有值就渲染」，没有任何开关。这带来两类行业化诉求无法满足。
--
--   ① 整块关不掉：公司简介区（含视频 / 封面）与业务服务区只能清空内容，
--      而清空内容是不可逆的运营动作。「更多案例」入口则恒显示，
--      没有案例的行业点进去是空列表。
--   ② 字段关不掉：律所 / 咨询不愿把手机号放在第一眼，零售门店不要邮箱那两行，
--      工程机电必须保留地址与座机。端上按「有值即渲染」，客户只能删数据。
--
-- 这十一条列的缺省值一律等于**加配置前的实际行为**（显示 / 不截断 / 空标题），
-- 因此存量租户升级后逐像素不变，不出现「升个版本首页自己少了一块」。
-- 缺省用 NOT NULL DEFAULT 而不是 NULL：本表已有 12 个同类布尔列都是这个写法，
-- 保持同构才能让 GORM 映射、纯净基线对账与出参归一三处只有一套语义，
-- 不必在每个读路径上多一层「nil 当什么」的三值判断。
--
-- 副手机号刻意**没有**独立开关：它是「手机」那一格的第二行，端上用空标签占位
-- 对齐。关掉手机却留着副号会渲染出一个没有标签的号码，故它跟随 show_contact_phone。
--
-- 全新安装由顶层纯净基线 0001_init.sql 建同构列；本文件服务升级安装（MySQL）。
-- 列必须追加在表末，否则 information_schema 的 ordinal_position 与基线不一致，
-- TestCleanSchemaMatchesHistoryReplay 会红。SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN show_company_name_on_card TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡内是否显示公司全称：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_case_button TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡「查看案例」入口：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_profile_block TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '公司简介整块（视频或封面 + 公司名 + 简介）：1=显示（缺省），0=整块移除';

ALTER TABLE home_layouts
  ADD COLUMN show_service_block TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '业务服务整块：1=显示（缺省），0=整块移除';

ALTER TABLE home_layouts
  ADD COLUMN show_more_cases TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '经典业绩标题右侧「更多案例」入口：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_contact_phone TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡手机号（含副号）行：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_contact_landline TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡座机行（员工座机缺省回落公司电话）：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_contact_email TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡邮箱行：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN show_contact_address TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡公司地址行：1=显示（缺省），0=隐藏';

ALTER TABLE home_layouts
  ADD COLUMN intro_clamp INT NOT NULL DEFAULT 0
  COMMENT '公司简介最多显示行数 0~8，0=不截断（缺省），超出折叠为「展开」';

ALTER TABLE home_layouts
  ADD COLUMN lead_entry_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '名片页留资入口标题，空串=用默认名「留下联系方式」';
