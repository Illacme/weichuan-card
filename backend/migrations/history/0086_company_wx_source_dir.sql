-- 0086：企业小程序源码目录（company_wx_app.source_dir）。
--
-- 背景：交付形态改为「客户专属小程序、单独发布」。品牌名编译期写进源码
-- （app.json 标题 = 客户名），一份源码只能产出一个品牌；多客户必须各自一份
-- 源码目录。后台「上传代码」要按企业选对应目录，不能全用全局 MP_SOURCE_DIR。
--
-- 语义：
--   - 空串（缺省）= 回落全局 MP_SOURCE_DIR（向后兼容，未配的企业行为不变）；
--   - 非空 = 该企业专属源码目录，上传时用这一份。
--
-- 目录内容不是密钥，接口回明文（管理员要能核对指向的是哪个工程）。
-- 路径存在性校验在上传前由 mpupload.CheckPath 做，不在这里约束。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层纯净基线 0001_init.sql
-- 建同构表。

ALTER TABLE company_wx_app
  ADD COLUMN source_dir VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '该企业专属小程序源码目录（含 project.config.json）；空=回落全局 MP_SOURCE_DIR';
