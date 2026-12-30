-- 0108：名片首页「生成名片海报」卡片显隐开关（home_layouts）。
--
-- 背景：0096 把海报入口前置到名片首页内容流后，这张卡片一直恒显示，运营无法按企业
-- 关掉。它与 employees.show_poster_entry 不是同一件事：后者控制员工「我的」页的入口
-- 权限（员工级），本列控制访客在名片首页是否看到「生成名片海报」卡片（企业级）。
-- 缺省 1 = 显示，与加开关前的实际行为一致，存量租户升级零视觉突变。

ALTER TABLE home_layouts
  ADD COLUMN show_poster_card TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片首页是否显示生成名片海报卡片，默认1=显示（0108）';
