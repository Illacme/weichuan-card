-- 0073：封面图名称的位置与字体（home_layouts）。
--
-- 「封面图名称」模块下三个名称开关（业绩分类 / 精选案例 / 业务服务）各自独立，
-- 但对齐方式与字体是整组统一的一套视觉语言，所以只加两列、对三处名称同时生效：
--
--   1. cover_name_align：左 / 中 / 右。缺省 'default' = 跟随当前整体风格，
--      不加对齐规则，存量租户升级后逐像素不变（四风格里有的居中、有的左对齐）。
--      绝不把缺省设成 left 或 center——那会让所有存量客户第二天集体变版式。
--
--   2. cover_name_font：字体族。缺省 'default' = 不写 font-family，跟随系统字体。
--      可选宋体 / 黑体 / 微软雅黑 / 楷体 / 仿宋，对应端上写死的字体栈；小程序不能
--      动态加载 WXSS，字体只能随包发布，所以这里存的是档位而不是自由 CSS 值。
--
--   3. cover_name_weight：字重。缺省 'default' = 不写 font-weight，跟随当前风格
--      （存量零突变）；bold 显式加粗、normal 显式取消（抹掉某风格自带的加粗）。
--
--   4. cover_name_style：倾斜。缺省 'default' = 不写 font-style，跟随当前风格；
--      italic 显式倾斜、normal 显式取消。
--
--   5. cover_name_size：字号。缺省 'medium' = 不写 font-size，保持三处名称现有
--      字号（24/26rpx），存量零突变；large / small 显式放大缩小。
--      加这一档是因为名称字号只有 12–13px，bold 在该尺寸下视觉差异太弱——
--      放大字号比加粗更能让访客看清名称。
--
-- 全新安装由顶层纯净基线建同构列；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN cover_name_align VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称对齐档：default=跟随风格,left/center/right';

ALTER TABLE home_layouts
  ADD COLUMN cover_name_font VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称字体档：default=系统字体,serif=宋体,sans=黑体,yahei=微软雅黑,kai=楷体,fangsong=仿宋';

ALTER TABLE home_layouts
  ADD COLUMN cover_name_weight VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称字重档：default=跟随风格,bold=加粗,normal=常规';

ALTER TABLE home_layouts
  ADD COLUMN cover_name_style VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称倾斜档：default=跟随风格,italic=斜体,normal=常规';

ALTER TABLE home_layouts
  ADD COLUMN cover_name_size VARCHAR(16) NOT NULL DEFAULT 'medium'
  COMMENT '封面图名称字号档：large=大,medium=中（保持原字号）,small=小';
