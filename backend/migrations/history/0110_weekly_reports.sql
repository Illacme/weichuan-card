-- 0110：每周经营周报快照与去重（weekly_reports）。
--
-- 背景：C2「周报提醒」。后台每周在固定时间（默认周一 09:00，由系统设置
-- weekly_report_weekday / weekly_report_hour 控制）汇总上一自然周
-- （周一 00:00 至本周一 00:00）每家企业与平台整体的经营数据，经既有通道
-- （管理员待办订阅消息 / 企微·钉钉·飞书群机器人 / 定向提醒）推送。
--
--   - 按「企业 + 周期（报告覆盖的上周一日期）」一行唯一，发送前先插入占位行：
--     插入成功才发通知，唯一键冲突说明本周已发过 → 重启 / 多副本 / 多次 tick
--     都不会重复推送（一次性订阅配额有限，群消息也不能刷屏）；
--   - 快照只存聚合计数（访客 / 线索 / 已跟进 / 成交 / 放弃），绝不含访客
--     姓名、手机号等 PII；company_id = 0 的行是平台超管周报（全平台汇总）；
--   - 仅作发送去重与留档，不参与权限 / 计费判断，也不对外暴露接口。

CREATE TABLE IF NOT EXISTS weekly_reports (
  id            BIGINT      NOT NULL AUTO_INCREMENT,
  company_id    BIGINT      NOT NULL DEFAULT 0 COMMENT '企业 id（0=平台整体周报）',
  period        VARCHAR(16) NOT NULL DEFAULT '' COMMENT '周期键：报告覆盖的上周一日期 YYYY-MM-DD',
  period_start  VARCHAR(10) NOT NULL DEFAULT '' COMMENT '报告区间起（周一）YYYY-MM-DD',
  period_end    VARCHAR(10) NOT NULL DEFAULT '' COMMENT '报告区间止（下周一，不含）YYYY-MM-DD',
  visitors      INT         NOT NULL DEFAULT 0 COMMENT '区间独立访客数',
  leads         INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索数',
  contacted     INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已跟进数',
  won           INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已成交数',
  lost          INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已放弃数',
  sent_at       DATETIME    NULL COMMENT '发送触发时间',
  created_at    DATETIME    NULL,
  updated_at    DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_weekly_report_company_period (company_id, period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='每周经营周报快照与去重（C2，0110）';
