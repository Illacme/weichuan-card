-- 0096：分享封面（home_layouts） + 员工端有限自助（企业开关 + 员工覆盖表）。
--
-- 背景：竞品把「名片样式 / 分享封面」做成两个可配项，员工还能在企业允许的
-- 范围内自己换模板与背景。我们保持 B 端治理边界：企业管理员先开开关（白名单），
-- 员工只能改被允许的维度，企业关掉开关后员工覆盖保留但不再生效（企业锁定优先）。
--
-- share_cover：转发名片给微信好友时的封面图（微信按 5:4 居中裁切），空串 =
--   沿用微信默认（截取当前页面）。与 card_bg_image 同样支持内置素材
--   /api/assets/file/... 与运营上传后的资源引用（写入侧归一）。
-- staff_style_enabled / staff_card_bg_enabled：企业级白名单开关，缺省 0 = 关闭，
--   存量租户升级前后行为零变化（员工端不出现自助入口）。
-- staff_style_overrides：员工个人覆盖（按 staff_id 唯一）。只有企业开关打开时
--   才在公开名片接口生效；品牌配色不在员工可改范围（企业 VI 由企业统一控制）。

ALTER TABLE home_layouts
  ADD COLUMN share_cover VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '分享封面图：空串=微信默认截屏；内置素材 /api/assets/file/... 或上传后的资源引用';

ALTER TABLE home_layouts
  ADD COLUMN staff_style_enabled TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否允许员工在员工端自选整体风格（品牌配色仍跟随企业），缺省 0';

ALTER TABLE home_layouts
  ADD COLUMN staff_card_bg_enabled TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否允许员工在员工端自选名片卡背景与遮罩，缺省 0';

CREATE TABLE IF NOT EXISTS staff_style_overrides (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '员工归属企业 id',
  staff_id       BIGINT       NOT NULL DEFAULT 0 COMMENT '员工 id（一个员工一行）',
  style_id       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '员工自选整体风格：空=跟随企业',
  card_bg_mode   VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '名片卡背景覆盖：空=跟随企业 / none=无背景 / image=用内置素材',
  card_bg_image  VARCHAR(512) NOT NULL DEFAULT '' COMMENT '员工选的内置名片卡背景（/api/assets/file/cardbgs/xxx.jpg）',
  card_bg_mask   INT          NOT NULL DEFAULT 40 COMMENT '员工选的背景遮罩浓度 0~100',
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_staff_style_staff (staff_id),
  KEY idx_staff_style_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工对名片样式的有限自助覆盖（0096）';
