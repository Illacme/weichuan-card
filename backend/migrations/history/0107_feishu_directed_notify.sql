-- 0107：定向提醒扩展至飞书自建应用（provider=feishu + 成员 feishu_userid）。
--
-- 背景：0103 企微自建应用、0104 钉钉企业内部应用之后，第三家厂商飞书自建应用
-- 同样支持按成员 user_id 发应用消息，但成员标识与凭据与另两家互不通用，绝不混用。
--   - company_wecom_apps.provider 增加 feishu：corp_id 存飞书 App ID（cli_xxx），
--     agent_id 对飞书留空（飞书自建应用没有 AgentId），secret_enc 存 App Secret
--     （仍用 pii.Encrypt 加密、接口只回掩码）；
--   - employees / admins 增 feishu_userid，与 wecom_userid / dingtalk_userid 并列；
--   - 无任何数据搬迁：存量企微 / 钉钉配置与映射原样保留，切换 provider 即刻生效；
--   - 发送端点固定为 open.feishu.cn，不接收用户传入 URL（无 SSRF 面）。

ALTER TABLE employees
  ADD COLUMN feishu_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '飞书通讯录成员 user_id（定向提醒用，与 wecom_userid / dingtalk_userid 独立，0107）';

ALTER TABLE admins
  ADD COLUMN feishu_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '飞书通讯录成员 user_id（定向提醒用，与 wecom_userid / dingtalk_userid 独立，0107）';
