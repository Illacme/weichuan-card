-- 0111：每周经营周报增加海报使用统计（第二百零七轮）。
--
-- 背景：周报原本只统计访客 / 线索 / 跟进 / 成交，员工「发朋友圈获客」这条
-- 主线的使用情况（保存海报 = 发朋友圈前最后一步，最强的代理信号）不在周报里，
-- 管理员每周复盘时看不到海报功能的渗透率与活跃度。
--
--   - poster_saves：区间内 poster_save 事件次数（stat_events，company_id 由
--     track 进水口按员工归属企业落好，直接分组即可）；
--   - poster_users：区间内保存过海报的去重员工数（渗透率：多少人真的在用）。
--   - 两列均从 stat_events 聚合写入快照，无独立数据源；只存聚合计数，无 PII。

ALTER TABLE weekly_reports
  ADD COLUMN poster_saves INT NOT NULL DEFAULT 0 COMMENT '区间海报保存次数（poster_save 事件数）',
  ADD COLUMN poster_users INT NOT NULL DEFAULT 0 COMMENT '区间保存过海报的去重员工数';
