-- 0121：企业门户页「资质荣誉」区块的分类配置（company_infos）。
-- 端上门户页的实力摘要卡会展示「资质荣誉」块（0120）；本列让企业在后台显式
-- 选择展示哪个业绩分类，替代纯端上按分类名猜的隐式行为：
--   0  = 自动识别（端上按分类名含「资质 / 荣誉」关键词回落，0120 行为，缺省零回归）
--   -1 = 关闭（不展示资质荣誉区块）
--   >0 = 指定本企业某个业绩分类 ID（后台「小程序设置 → 企业门面」下拉选择，
--        写入侧校验分类必须存在且属于本企业）
ALTER TABLE company_infos
  ADD COLUMN portal_honor_category_id BIGINT NOT NULL DEFAULT 0 AFTER portal_address;
