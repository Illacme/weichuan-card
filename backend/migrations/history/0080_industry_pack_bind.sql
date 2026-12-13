-- 0080：企业绑定行业包的三个记账列（company）。
--
-- 背景：开通企业时「一步到位」需要记住这家企业当初按哪个行业包、哪个版本开的。
-- 没有这三列，后续所有事都做不了：
--   - 不知道开的哪个包，就没法在后台列表里告诉运营「这家配的是工程机电」，
--     也没法做「这个包出了 1.1.0，谁需要升级」；
--   - 不知道开的哪个版本，就没法做升级 diff——包是编译内置的，随二进制演进，
--     升级时需要拿「当初应用的版本」与「当前版本」比，才知道该改哪几项；
--   - 不知道什么时候应用的，就没法在出问题时回答「是这次升级引起的吗」。
--
-- 三个列都是**记账**，不是运行时的真值源。开通时包里的内容会被复制成这家企业
-- 自己的行（外观进 home_layouts / 分类进 achievement_categories / 文案进
-- company_infos 等），运行期一律读那些行，小程序永远不读 industry_pack_code。
-- 这一条是本设计的核心约束：包退役、改版、甚至从二进制里删掉，都不影响已开通的
-- 企业——它们的行为已经完全落在自己的数据上了。
--
-- 缺省值口径：
--   industry_pack_code / _version 用 NOT NULL DEFAULT '' 而不是 NULL。空串是一个
--   明确的业务状态——「未绑定行业包」，对应两种情况：存量企业（本次升级前就存在，
--   当初没有包这回事）与「手动创建、不选包」。把它写成 NULL 会让每个读路径都要
--   多一层「nil 当什么」的三值判断，而这个判断在哪儿写都只可能得出「等同于未绑定」，
--   没有第二种答案，不值得。
--   industry_pack_applied_at 用 NULL 而不是零值 datetime：DATETIME 的零值
--   '0000-00-00' 在 MySQL 严格模式下根本插不进去，而 '1970-01-01' 会被当成
--   「1970 年应用过」。NULL 是唯一能如实表达「从未应用」的取值。
--
-- 不加索引：P0 只按 id 读写单家企业，没有任何「按包筛选企业」的查询。
-- 等后台真的做出「按包筛选」再加，那时才有索引选择依据。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。列必须追加在表末，否则
-- information_schema 的 ordinal_position 与纯净基线不一致，
-- TestCleanSchemaMatchesHistoryReplay 会红。
--
-- 全新安装由顶层纯净基线 0001_init.sql 建同构列，本文件只服务升级安装。

ALTER TABLE company
  ADD COLUMN industry_pack_code VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '开通企业时选用的行业包 code（空=未绑定：存量企业或手动创建未选包）。仅记账，运行时读各业务表的实际行';

ALTER TABLE company
  ADD COLUMN industry_pack_version VARCHAR(16) NOT NULL DEFAULT ''
  COMMENT '当初应用的包版本，如 1.0.0（空=未绑定）。用于升级时与当前版本比对做 diff';

ALTER TABLE company
  ADD COLUMN industry_pack_applied_at DATETIME NULL
  COMMENT '最近一次应用行业包的时间（NULL=从未应用）。用于判断某项配置是否由本次开通带出';
