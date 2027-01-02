-- 0124：企业门户页访客留资承接方配置。
-- portal_lead_target：admin = 线索只进企业管理员待办与后台「访客线索」，不派给任何员工；
--                     staff = 线索派给 portal_lead_staff_id 指定的在职员工。
-- 存量企业默认 admin：门户页留资默认由企业管理员统一承接，不会悄悄把线索派给某位员工。
ALTER TABLE home_layouts
  ADD COLUMN portal_lead_target VARCHAR(16) NOT NULL DEFAULT 'admin' COMMENT '门户页访客留资承接方：admin=企业管理员，staff=指定员工',
  ADD COLUMN portal_lead_staff_id BIGINT NOT NULL DEFAULT 0 COMMENT '门户页指定承接员工编号（portal_lead_target=staff 时生效，0=未指定）';
