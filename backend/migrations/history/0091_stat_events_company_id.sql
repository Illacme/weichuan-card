-- 0091：埋点表补企业维度 company_id（企业名片页视频播放）。
--
-- 背景：企业码落独立企业名片页后，访客可直接播放企业视频；此时没有具体员工
-- staffId，现有 /api/stat/track 要求 staffId>0，且统计全部按员工子查询圈租户。
-- 若借某位员工的 staffId 上报会污染该员工个人统计，若不报则「企业视频播放」
-- 在后台静默消失。
--
-- 方案：stat_events 加 company_id 列，员工事件写入员工所属企业，企业视频播放
-- （仅 video_play 且 staffId=0）写入企业码对应企业；历史行按 employees 回填。
-- 查询侧用「员工事件走员工子查询 OR 企业事件走 company_id」统一圈租户，
-- 两类行互斥，不会重复计数。
--
-- MySQL（生产 / parity）由本迁移补齐；SQLite（测试 / devserver）由 GORM
-- AutoMigrate 按模型列补齐；全新安装由 0001_init.sql 建同构列。

ALTER TABLE stat_events
  ADD COLUMN company_id BIGINT NOT NULL DEFAULT 0
  COMMENT '事件归属企业：员工事件=员工所属企业；企业名片页视频播放（staff_id=0）=企业码对应企业';

UPDATE stat_events se
  INNER JOIN employees e ON se.staff_id = e.staff_id
  SET se.company_id = e.company_id
  WHERE se.company_id = 0;

ALTER TABLE stat_events
  ADD INDEX idx_stat_events_company_date (company_id, stat_date);
