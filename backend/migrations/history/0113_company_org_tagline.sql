-- 0113：企业门面副标题（company_infos.mp_org_tagline）。
-- 独立版小程序「我的」未登录首屏在 LOGO + 企业名下方展示这行定位语；
-- 空串 = 回落默认「企业专属数字名片 · 连接每一次商务相遇」，存量租户零突变。
ALTER TABLE company_infos
  ADD COLUMN mp_org_tagline VARCHAR(80) NOT NULL DEFAULT ''
  COMMENT '独立版我的页企业门面副标题，空=默认文案（0113）';
