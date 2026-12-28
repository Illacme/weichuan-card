-- 0101：线索跟进记录时间线（lead_follows）+ leads 最近/下次跟进摘要。
--
-- 背景：增长项 2「移动跟进闭环」期 A。此前线索只有一个可覆盖的 note 字段，
-- 员工在小程序里拨完号没有地方记录「打了、说了什么、约了什么时候再联系」，
-- 管理员也看不到跟进过程。这里把「一次跟进」落成一条只增不改的记录：
--   - lead_follows 按 lead_id 归属，company_id 冗余用于租户隔离与后续统计；
--   - content 是自由文本（可能含手机号 / 微信号），用 pii.Encrypt 加密落库；
--   - actor_type/actor_id/actor_name 记录是名片主人（employee）还是管理员（admin）；
--   - channel 记录联系渠道（phone/wechat/visit/other），status_after 记录本次跟进后
--     线索所处的状态，next_follow_at 是约定的下次跟进时间（期 B 到点提醒的扫描列）；
--   - leads.last_follow_at / next_follow_at 是冗余摘要，列表页直接显示，不必逐条查子表；
--   - 访客撤回留资时按 lead_id 物理级联删除，不留密文墓碑。

CREATE TABLE IF NOT EXISTS lead_follows (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  company_id      BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（租户隔离）',
  lead_id         BIGINT       NOT NULL COMMENT '所属线索 id',
  actor_type      VARCHAR(16)  NOT NULL DEFAULT 'admin' COMMENT '跟进人类型：admin / employee',
  actor_id        BIGINT       NOT NULL DEFAULT 0 COMMENT '管理员 id 或员工 staff_id',
  actor_name      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '跟进人姓名快照（账号改名后仍可追溯）',
  channel         VARCHAR(16)  NOT NULL DEFAULT 'phone' COMMENT '联系渠道：phone/wechat/visit/other',
  status_after    VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '本次跟进后线索状态（new/following/won/lost）',
  content         TEXT         NOT NULL COMMENT '跟进内容密文（pii.Encrypt）',
  next_follow_at  DATETIME     NULL COMMENT '约定的下次跟进时间；NULL = 未约定',
  created_at      DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_lead_follows_lead (company_id, lead_id),
  KEY idx_lead_follows_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='线索跟进记录时间线（0101）';

ALTER TABLE leads
  ADD COLUMN last_follow_at DATETIME NULL
  COMMENT '最近一次跟进时间（0101，由新增跟进记录同步刷新）';

ALTER TABLE leads
  ADD COLUMN next_follow_at DATETIME NULL
  COMMENT '约定的下次跟进时间（0101；NULL = 未约定，期 B 到点提醒扫描列）';

ALTER TABLE leads
  ADD INDEX idx_leads_next_follow (next_follow_at);
