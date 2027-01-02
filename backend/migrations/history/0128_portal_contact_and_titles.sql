-- 0128：门户页「联系电话 / 企业地址」拆成两颗独立显隐开关；四块中间板块标题开放显示开关与自定义名称。
-- 两颗联系开关默认 1 并回填原 portal_show_contact，兼容列保留且恒等于两者相与，存量零突变。
-- 四块标题与员工名片页「板块标题」同口径：show*=0 只收标题、内容照常显示；title 留空用默认名。
ALTER TABLE home_layouts
  ADD COLUMN portal_show_tel TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示联系电话，默认 1',
  ADD COLUMN portal_show_address TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示企业地址，默认 1',
  ADD COLUMN portal_show_honors_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示资质荣誉标题，默认 1',
  ADD COLUMN portal_honors_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页资质荣誉自定义标题，空串=默认名',
  ADD COLUMN portal_show_projects_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例标题，默认 1',
  ADD COLUMN portal_projects_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页精选案例自定义标题，空串=默认名',
  ADD COLUMN portal_show_services_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业务服务标题，默认 1',
  ADD COLUMN portal_services_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页业务服务自定义标题，空串=默认名',
  ADD COLUMN portal_show_staff_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示员工名片墙标题，默认 1',
  ADD COLUMN portal_staff_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页员工名片墙自定义标题，空串=默认名';

UPDATE home_layouts
  SET portal_show_tel = portal_show_contact,
      portal_show_address = portal_show_contact;
