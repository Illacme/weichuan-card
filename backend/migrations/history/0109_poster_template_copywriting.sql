-- 0109：企业海报模板增加「朋友圈文案模板」（poster_templates.copywriting）。
--
-- 背景：P0-1 行业包已带 3~5 条朋友圈文案模板（Poster.Copywriting，只读展示），
-- 但小程序端海报页没有入口，员工发朋友圈要自己想文案。这里把文案从行业包
-- 「复制」进企业自己的海报模板行，企业管理员可改，员工端海报页按当前员工
-- 姓名 / 公司 / 电话替换占位符后一键复制。
--
-- 字段形态：JSON 字符串数组（如 ["我是{{company}}的{{name}}…", ...]），
-- 写入前由 handler/poster_copywriting.go 校验归一（最多 5 条、单条 ≤80 字、去重）。
-- 缺省 NULL = 未配置：员工端回落到系统通用模板，存量租户升级零配置即用。
-- 与 layout 分列而不是塞进 layout JSON：文案是给员工复制传播的素材，不是
-- 渲染参数，也不参与海报版式合并 / 员工覆盖逻辑。

ALTER TABLE poster_templates
  ADD COLUMN copywriting TEXT NULL COMMENT '朋友圈文案模板 JSON 数组（0109），空=使用系统通用模板';
