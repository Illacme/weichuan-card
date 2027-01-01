-- 0117：平台门户企业卡片展示字段（company_infos.portal_industry /
-- portal_tagline / portal_address）。
--
-- 背景：平台版小程序门户首页「选择企业」列表此前只有 LOGO + 简称 + 全称，
-- 企业多起来时访客只能逐家点进去才知道谁做什么。补充行业标签、一句话简介、
-- 区域地址三项，由企业在后台「公司信息 → 平台门户卡片展示」自行配置。
--
-- 三项全部默认空串 = 不展示，存量企业升级零视觉突变；只在
-- /api/public/portal-companies 与企业信息出参下发，不改任何名片页内容。
-- 与 company_infos.address（名片首页地址）/ company_profiles.intro_text（长简介）
-- 相互独立：门户卡片要的是短、可比、企业愿意公开给横向对比的信息。

ALTER TABLE company_infos
  ADD COLUMN portal_industry VARCHAR(20) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·行业标签（0117），空串=不展示' AFTER mp_org_tagline,
  ADD COLUMN portal_tagline VARCHAR(40) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·一句话简介（0117），空串=不展示' AFTER portal_industry,
  ADD COLUMN portal_address VARCHAR(40) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·区域/地址（0117），空串=不展示' AFTER portal_tagline;
