-- 0100：企业微信群机器人通知配置（company_wecom_bots）。
--
-- 背景：增长项 1「线索提醒可靠触达」的外部通道。微信一次性订阅额度有限、
-- 且只能推给个人；企业销售团队日常在企微群里，群里加一个机器人（webhook）
-- 就能在有人留资时立刻收到提醒，零成员映射、零通讯录权限。
--   - 一家企业一行（company_id 唯一），webhook 地址含发送凭据，用 pii.Encrypt
--     加密存储；接口只回掩码，发送只允许 qyapi.weixin.qq.com 的 webhook/send。
--   - enabled 缺省 1：保存即启用；停用后不再发送，但保留配置不用重新贴地址。
--   - last_ok_at / last_error / last_error_at 记录最近一次发送结果，后台页据此
--     提示「上次发送失败」；不参与业务决策（发送失败绝不影响留资成功）。
--   - 消息内容对访客姓名 / 手机号脱敏，完整联系方式回后台 / 小程序查看。

CREATE TABLE IF NOT EXISTS company_wecom_bots (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  webhook_enc    TEXT         NOT NULL COMMENT '企业微信群机器人 webhook 地址（pii.Encrypt 密文）',
  enabled        TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '是否启用：1=启用，0=停用（保留配置不发消息）',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败的友好提示（不含 webhook）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_company_wecom_bot (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业微信群机器人通知配置（0100）';
