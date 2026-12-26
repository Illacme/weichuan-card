-- 0093：精选案例手势滑动开关（home_layouts）。
--
-- 背景：首页精选案例多页时此前只能等 3.6 秒自动轮播、或点分页指示条翻页，
-- 访客无法用手直接左右滑动翻看。客户反馈希望「随手势滑动滚动」，同时管理后台
-- 要能按企业自行开关（有些企业偏好纯自动展示、不让访客手动打断）。
--
-- 缺省 1（开启）是纯增量交互：仅在多页且非 static 的轮播场景下生效，不改变
-- 任何版式、图片或自动轮播节奏；单页与静态平铺零变化。关闭后退回自动轮播 +
-- 指示条翻页，与加本列前完全一致。
--
-- 布尔列刻意不写 gorm default:true tag：GORM 对带 default 的 bool 零值(false)
-- 会在 INSERT 时省略该列、被数据库 DEFAULT 1 覆盖，导致客户关掉的开关存不进
-- false。缺省 true 由本迁移 DEFAULT 1 + 读取侧初始化 + 新行 created 显式赋值
-- 三处保证，写入侧才能如实存 false。
--
-- 列追加在表末，保持 information_schema.ordinal_position 与纯净基线一致；
-- 全新安装由 0001_init.sql 建同构列，SQLite 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN featured_swipe_enabled TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '精选案例手势左右滑动翻页开关：1=开启（缺省，多页轮播时可直接滑动），0=关闭（仅自动轮播与指示条翻页）';
