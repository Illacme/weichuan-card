-- 0103：企业微信自建应用定向提醒（company_wecom_apps + 个人 userid 映射）。
--
-- 背景：群机器人（0100）按企业往一个群广播，所有收到消息的人看到的是同一条；
-- 但线索有明确的名片主人（staff_id），管理员也有分工。自建应用消息可以按
-- 企微通讯录 userid 精准推送给「这条线索的负责人」或「本企业管理员」，
-- 且能带应用入口，不刷群。
--   - 一家企业一行（company_id 唯一），corp_id / agent_id 为公开标识，
--     secret 是发送凭据，用 pii.Encrypt 加密落到 secret_enc，接口只回掩码；
--   - enabled 缺省 1：保存即启用；停用后保留配置与 userid 映射，只是不再发；
--   - employees.wecom_userid / admins.wecom_userid 为个人映射（空串=不定向），
--     json:"-" 不进任何公开契约，只在本企业后台「企微定向提醒」页维护；
--   - last_ok_at / last_error / last_error_at 记录最近一次发送结果，不参与业务决策：
--     配置缺失、解密失败、微信接口报错一律静默降级，绝不影响留资与跟进。
--   - 应用端点固定为 qyapi.weixin.qq.com，不接受用户传入 URL（无 SSRF 面）。

CREATE TABLE IF NOT EXISTS company_wecom_apps (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  corp_id        VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '企业微信 CorpID',
  agent_id       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '自建应用 AgentID（数字串）',
  secret_enc     TEXT         NOT NULL COMMENT '自建应用 Secret（pii.Encrypt 密文）',
  enabled        TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '是否启用：1=启用，0=停用（保留配置不发消息）',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败的友好提示（不含 secret）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_company_wecom_app (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业微信自建应用定向提醒配置（0103）';

ALTER TABLE employees
  ADD COLUMN wecom_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '企业微信自建应用成员 userid（定向提醒用，0103）';

ALTER TABLE admins
  ADD COLUMN wecom_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '企业微信自建应用成员 userid（定向提醒用，0103）';
