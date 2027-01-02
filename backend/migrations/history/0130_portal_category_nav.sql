-- 0130：企业门户页业绩分类导航与精选案例分类胶囊（默认关闭，存量零突变）
-- 方案 1：portal_show_project_categories 控制精选案例白卡内的分类胶囊行；
-- 方案 2：portal_show_categories 控制独立可排序单元 categories（业绩分类导航），
--         并配一组标题显示开关与自定义名称；portal_order 注释同步六键默认顺序。
ALTER TABLE home_layouts
  ADD COLUMN portal_show_project_categories TINYINT(1) NOT NULL DEFAULT 0 COMMENT '门户页精选案例白卡内是否展示业绩分类胶囊，默认 0',
  ADD COLUMN portal_show_categories TINYINT(1) NOT NULL DEFAULT 0 COMMENT '门户页是否展示独立业绩分类导航，默认 0',
  ADD COLUMN portal_show_categories_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业绩分类导航标题，默认 1',
  ADD COLUMN portal_categories_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页业绩分类导航自定义标题，空串=默认名',
  MODIFY COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→projects→services→staff→categories）';
