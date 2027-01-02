-- 0126：企业门户页中间板块顺序可配。
-- 只作用于企业门户页中间四块（简介 / 资质荣誉 / 精选案例与服务 / 员工名片墙），
-- 不移动首屏身份卡与页尾留资卡片，也不改变员工名片页的 order 列。
-- 缺省空串 = 读侧回落默认顺序（intro→honors→showcase→staff），存量企业零突变。
ALTER TABLE home_layouts
  ADD COLUMN portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→showcase→staff）';
