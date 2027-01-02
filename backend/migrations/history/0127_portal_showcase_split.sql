-- 0127：把门户页「精选案例与服务」拆成「精选案例」「业务服务」两个可独立显隐与排序的板块。
-- 新增两列默认 1，并回填为原 portal_show_showcase，关掉总开关的存量企业两颗都保持关，零突变。
-- 原 portal_show_showcase 列保留兼容（公开接口继续下发 showShowcase = 两者相与）。
-- 0126 已存的 4 键 portal_order 原位把 "showcase" 展开为 "projects","services"，顺序不丢。
ALTER TABLE home_layouts
  ADD COLUMN portal_show_projects TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例，默认 1',
  ADD COLUMN portal_show_services TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业务服务，默认 1',
  MODIFY COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→projects→services→staff）';

UPDATE home_layouts
  SET portal_show_projects = portal_show_showcase,
      portal_show_services = portal_show_showcase;

UPDATE home_layouts
  SET portal_order = REPLACE(portal_order, '"showcase"', '"projects","services"')
  WHERE portal_order <> '' AND portal_order LIKE '%"showcase"%';
