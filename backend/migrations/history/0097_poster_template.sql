-- 0097：企业级海报模板（poster_templates）+ 员工海报是否跟随企业模板（poster_prefs.follow_company）。
--
-- 背景：海报版式此前只有「每个员工各自调」一档，企业无法统一品牌——新员工
-- 打开海报页看到的是一套内置默认版式，运营改不了。这里补企业级默认模板：
--   - poster_templates：按企业唯一一行，存版式 / 文字配色 / 元素显隐 /
--     头像与二维码尺寸（JSON，写入前由 handler/poster.go 白名单归一）。
--     没有行 = 未配置，员工端回落内置默认版式（存量租户升级前后零变化）。
--   - poster_prefs.follow_company：true = 跟随企业模板（个人只保留标语、位移、
--     当日日期样式）；false = 员工自定义，整份版式生效。缺省 0：存量行都是
--     员工自己调过的，升级后保持原样；新员工（没有行）读取侧按跟随企业处理。

CREATE TABLE IF NOT EXISTS poster_templates (
  id          BIGINT      NOT NULL AUTO_INCREMENT,
  company_id  BIGINT      NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  layout      TEXT        NULL COMMENT '企业海报版式 JSON（白名单归一后写入）',
  updated_at  DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_poster_template_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业级海报模板（0097）';

ALTER TABLE poster_prefs
  ADD COLUMN follow_company TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否跟随企业海报模板：1=跟随（版式/配色/元素/尺寸用企业模板），0=员工自定义，缺省 0';
