-- 0116：企业级转发标题模板（home_layouts.share_title_template）。
--
-- 背景：员工把名片转发到微信时，标题此前只取企业简称/全称（「朗汇机电」），
-- 聊天列表里看不出是谁发的、什么岗位。改用模板后默认渲染为
-- 「张伟 · 销售总监 | 朗汇机电」，企业可在后台「外观风格 → 分享设置」自定义措辞。
--
-- 占位符：{{name}} 姓名、{{title}} 职位、{{company}} 企业简称（无简称回落全称）。
-- 空串 = 端上使用内置默认模板（不配置也立刻生效，存量企业零改动）。
-- 列默认空串，只新增列、不动任何存量行。

ALTER TABLE home_layouts
  ADD COLUMN share_title_template VARCHAR(60) NOT NULL DEFAULT ''
  COMMENT '转发标题模板（0116）：占位符 {{name}} 姓名 / {{title}} 职位 / {{company}} 企业简称（无简称回落全称）；空串=端上使用内置默认模板「{{name}} · {{title}} | {{company}}」'
  AFTER share_cover;
