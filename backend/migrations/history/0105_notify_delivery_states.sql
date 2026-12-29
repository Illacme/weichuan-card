-- 0105：通知通道投递状态统一视图（notify_delivery_states）。
--
-- 背景：现有三条外部通知通道各自存「最近发送结果」——群机器人
-- company_wecom_bots.last_error、企微/钉钉定向提醒 company_wecom_apps.last_error、
-- 微信一次性订阅仅 43101 在 admins/employees 上落「补充授权」标记。
-- 订阅消息的其它失败（模板字段错、无效 openid、微信超时等）只写日志，
-- 管理员看到的现象只是「配好了却收不到」，无从排查。
--
--   - 按「企业 + 通道」一行，记录最近成功时间、最近失败原因、失败次数与事项标题；
--   - 失败文案只记受控中文提示或厂商错误描述，绝不写 webhook / Secret / openid /
--     访客姓名与手机号；last_subject 只存固定事项标题（如「线索到点跟进」）；
--   - 状态只用于后台可见性，不参与业务决策：任何发送失败都不阻断留资与跟进；
--   - 成功时清零失败计数与错误，避免历史错误长期误导管理员。

CREATE TABLE IF NOT EXISTS notify_delivery_states (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（0=平台超管通道）',
  channel        VARCHAR(24)  NOT NULL DEFAULT '' COMMENT '通道：bot=群机器人，directed_app=企微/钉钉定向提醒，wx_subscribe=微信一次性订阅',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败原因（不含 PII 与凭据）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  fail_count     INT          NOT NULL DEFAULT 0 COMMENT '连续失败次数（成功时清零）',
  last_subject   VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '最近一次失败的事项标题（固定文案，不含访客 PII）',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_notify_delivery_company_channel (company_id, channel)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通知通道投递状态（统一失败可见性，0105）';
