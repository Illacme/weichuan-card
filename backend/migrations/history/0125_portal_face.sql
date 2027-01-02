-- 0125：企业门户页专属门面配置。
-- 只作用于企业门户页（pages/company-card），不改变员工名片页与「企业门面」页签原有四项。
-- 缺省值与加配置前逐字一致（头图空、遮罩 40、标语空、四项展示全开），存量企业零突变。
ALTER TABLE home_layouts
  ADD COLUMN portal_hero VARCHAR(500) NOT NULL DEFAULT '' COMMENT '门户页顶部头图资源引用（空=沿用默认顶部样式）',
  ADD COLUMN portal_hero_mask INT NOT NULL DEFAULT 40 COMMENT '门户页头图遮罩浓度 0~80',
  ADD COLUMN portal_headline VARCHAR(40) NOT NULL DEFAULT '' COMMENT '门户页一句话介绍（空=不展示）',
  ADD COLUMN portal_show_contact TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示联系电话与企业地址',
  ADD COLUMN portal_show_intro TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示企业视频与简介',
  ADD COLUMN portal_show_honors TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示资质荣誉',
  ADD COLUMN portal_show_showcase TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例与服务';
