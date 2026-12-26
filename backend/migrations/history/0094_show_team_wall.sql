-- 0094：门户员工名片墙开关（home_layouts）。
--
-- 背景：平台版门户点击企业进入企业门户页，页面底部展示「员工名片」宫格与
-- 「查看全部同事」入口。部分企业（合规监管、客户资产归公司、统一品牌门面等诉求）
-- 不希望对外列出员工个人名片，需要按企业自行关闭这一块。
--
-- 缺省 1（显示）保证存量企业零视觉突变。关闭后企业门户页收起员工宫格整块，
-- 且 /api/team 下发空名单与 showTeamWall=false，避免直接调接口或直访名片墙绕过。
-- 企业主体信息（LOGO / 电话 / 地址 / 简介 / 视频 / 精选项目 / 业务服务）不受影响。
--
-- 布尔列刻意不写 gorm default:true tag：GORM 对带 default 的 bool 零值(false)
-- 会在 INSERT 时省略该列、被数据库 DEFAULT 1 覆盖，导致客户关掉的开关存不进
-- false。缺省 true 由本迁移 DEFAULT 1 + 读取侧初始化 + 新行 created 显式赋值
-- 三处保证，写入侧才能如实存 false。
--
-- 列追加在表末，保持 information_schema.ordinal_position 与纯净基线一致；
-- 全新安装由 0001_init.sql 建同构列，SQLite 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN show_team_wall TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '门户员工名片墙开关：1=显示（缺省，企业门户页与名片墙展示员工宫格和查看全部同事），0=隐藏（仅展示企业主体信息，不列出员工个人名片）';
