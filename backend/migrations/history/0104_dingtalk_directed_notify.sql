-- 0104：定向提醒扩展至钉钉企业内部应用（provider + 按平台分列的成员 userid）。
--
-- 背景：0103 已做企业微信自建应用定向提醒。钉钉企业内部应用与企微同构
-- （appKey/appSecret 换 access_token + agentId + 通讯录 userid 批量发送），
-- 但两套平台的 userid 与凭据互不通用，绝不能共用一列或混发。
--   - company_wecom_apps 增 provider（wecom / dingtalk，缺省 wecom 保证存量行继续生效）：
--     corp_id 存企微 CorpID 或钉钉 AppKey，agent_id 存自建应用 / 企业内部应用 AgentId，
--     secret_enc 存对应 Secret / AppSecret（仍用 pii.Encrypt 加密、只回掩码）；
--   - employees / admins 增 dingtalk_userid，与既有 wecom_userid 并列，二者独立维护；
--   - 无任何数据搬迁：存量企微配置与映射原样保留，切换 provider 即刻生效。

ALTER TABLE company_wecom_apps
  ADD COLUMN provider VARCHAR(16) NOT NULL DEFAULT 'wecom'
  COMMENT '定向提醒厂商：wecom=企业微信自建应用，dingtalk=钉钉企业内部应用（0104）';

ALTER TABLE employees
  ADD COLUMN dingtalk_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '钉钉通讯录成员 userid（定向提醒用，与 wecom_userid 独立，0104）';

ALTER TABLE admins
  ADD COLUMN dingtalk_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '钉钉通讯录成员 userid（定向提醒用，与 wecom_userid 独立，0104）';
