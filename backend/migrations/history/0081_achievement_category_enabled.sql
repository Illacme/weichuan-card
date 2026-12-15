-- 0081：业绩分类的启用开关（achievement_categories.enabled）。
--
-- 背景：分类多了以后需要一个「暂时不对外」的开关，用来把还没准备好的分类
-- （例如行业包一次给了九类，客户只做了三类的内容）先停掉，而不用删掉它
-- 再重新建、也不用把它的 sort 调到很靠后来绕。停用后该分类整组不对访客显示：
--   - 不出现在 /api/achievements 的分类列表（首页分类图标墙与「更多案例」
--     分类切换条同源，两处一起消失）；
--   - 其下案例不出现在首页精选、「全部案例」列表，按该分类查询返回空；
--   - 案例详情直链按「已下架」处理（与下架案例同一个出口）。
-- 后台的「业绩分类」与「项目案例」页面照常列出（含停用项），否则停掉就找不回来。
--
-- 为什么不并入 is_locked：锁定 = 「不可删除」（保设计稿），与「对外是否可见」
-- 是两件事。锁定的分类恰恰最需要能临时停用，合成一列会逼客户二选一。
--
-- 缺省值口径：NOT NULL DEFAULT 1。存量分类升级后**逐字保持现状**（全部启用），
-- 不会出现「升个版本首页业绩分类全没了」。与 home_layouts 的布尔列同构（0079），
-- 读写语义只有一套，不在每个读路径上多一层「nil 当什么」的三值判断。
--
-- 为什么不写 GORM default:true tag（模型侧注释也写了）：GORM 对带 default 的 bool
-- 零值(false) 会在 INSERT 时省略该列，被数据库 DEFAULT 1 覆盖——「新建时就停用」
-- 就存不进去。缺省 true 由本迁移的 DEFAULT 1 + 各创建点显式赋值两处保证，
-- 写入侧（Updates map）才能如实存 false。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。列必须追加在表末，否则
-- information_schema 的 ordinal_position 与纯净基线不一致，
-- TestCleanSchemaMatchesHistoryReplay 会红。
--
-- 全新安装由顶层纯净基线 0001_init.sql 建同构列，本文件只服务升级安装。

ALTER TABLE achievement_categories
  ADD COLUMN enabled TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '分类是否对外启用：1=启用（缺省），0=整组隐藏（首页分类墙、更多案例分类条、案例列表与详情均不可见）';
