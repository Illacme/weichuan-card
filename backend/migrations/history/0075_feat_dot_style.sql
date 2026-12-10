-- 0075：精选案例分页指示条的形态 / 配色 / 尺寸 / 位置（home_layouts）。
--
-- 加配置前，端上写死的是「未选中的 12rpx 半透明圆点、当前页拉长成
-- 28rpx 主题主色条、整排居中」。四列的缺省值逐字对应这套观感，
-- 存量租户升级后不会有任何视觉变化：
--
--   1. feat_dot_style：形态。bar=当前页拉长成条（缺省）、dot=等大圆点、
--      number=数字 1、2、3。只存档位名，不存自由 CSS——小程序不能动态加载
--      WXSS，三种形态都是随包发布的固定规则。
--
--   2. feat_dot_color：高亮那条的颜色来源。theme=跟随主题主色 --wc-primary
--      （缺省，改造前行为）、amber=琥珀金、darkGray=深灰、lightGray=浅灰
--      （三者均不随主题）、capsule=紧凑深色胶囊 + 白色高亮（任意封面清晰）。
--      只影响高亮项，未选中的点仍走各自的底色。
--
--   3. feat_dot_size：尺寸。small / medium（缺省，保持 12/28rpx）/ large。
--
--   4. feat_dot_align：整排对齐。left / center（缺省）/ right。
--
-- 全新安装由顶层纯净基线建同构列；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate。

ALTER TABLE home_layouts
  ADD COLUMN feat_dot_style VARCHAR(16) NOT NULL DEFAULT 'bar'
  COMMENT '精选案例分页指示条形态：bar=当前页拉长成条（缺省）,dot=等大圆点,number=数字';

ALTER TABLE home_layouts
  ADD COLUMN feat_dot_color VARCHAR(16) NOT NULL DEFAULT 'theme'
  COMMENT '精选案例分页指示条配色：theme=跟随主题主色（缺省）,amber=琥珀金,darkGray=深灰,lightGray=浅灰,capsule=深色胶囊';

ALTER TABLE home_layouts
  ADD COLUMN feat_dot_size VARCHAR(16) NOT NULL DEFAULT 'medium'
  COMMENT '精选案例分页指示条尺寸：small=小,medium=中（缺省，保持原尺寸）,large=大';

ALTER TABLE home_layouts
  ADD COLUMN feat_dot_align VARCHAR(16) NOT NULL DEFAULT 'center'
  COMMENT '精选案例分页指示条对齐：left=左,center=中（缺省）,right=右';
