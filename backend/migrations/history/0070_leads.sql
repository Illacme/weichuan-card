-- 0070：访客线索闭环（leads）。
--
-- 背景：访客洞察（0068）回答「来了多少人、看了什么」，但名片页面的终点一直是
-- 「拨号 / 存通讯录」——企业看不到谁有意向，也不能跟进。leads 是访客在同意后
-- 主动留下的联系信息，与匿名埋点分表存储：
--
--   stat_events：匿名、无需同意、无 PII，只做人数与漏斗；
--   leads：明确同意、可撤回、PII 加密，只做业务跟进。
--
-- 分表是权限边界：公开埋点接口永远碰不到 PII，后台线索接口永远不做匿名统计。
--
-- 列口径：
--   name / phone / need / company / note 存 AES-GCM 密文（v1: 前缀）；
--   name_bidx / phone_bidx 存 HMAC 盲索引，仅供后台按姓名 / 手机号精确检索；
--   visitor_bid / session_id 与埋点同维度（盲索引 + 会话键），用于把线索
--   放回「访问 → 浏览 → 留资」路径；原文不落库。
--   revoke_bidx 是撤回凭据的盲索引：提交时下发一次性随机 token，只存摘要；
--   撤回成功即物理删除整行，不留可识别信息的墓碑。
--
-- 全新安装由顶层纯净基线建同构表；本文件服务升级安装（MySQL）。
-- SQLite / PostgreSQL 走 GORM AutoMigrate，按模型 tag 建同名索引。

CREATE TABLE IF NOT EXISTS leads (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    company_id      BIGINT       NOT NULL COMMENT '线索归属租户，取自员工所属企业',
    staff_id        BIGINT       NOT NULL COMMENT '访客当时查看的员工编号',
    visitor_bid     VARCHAR(64)  NOT NULL COMMENT '匿名访客盲索引，与 stat_events 同口径',
    session_id      VARCHAR(64)  NOT NULL COMMENT '一次冷启动的会话标识',
    source          VARCHAR(16)  NOT NULL DEFAULT 'unknown' COMMENT '流量来源，仅统计维度',
    status          VARCHAR(16)  NOT NULL DEFAULT 'new' COMMENT 'new/following/won/lost',
    owner_admin_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '跟进负责人；0=未分配',
    revoke_bidx     VARCHAR(64)  NOT NULL COMMENT '撤回凭据盲索引，原文只下发一次',
    name            VARCHAR(512) NOT NULL COMMENT '姓名密文',
    phone           VARCHAR(512) NOT NULL COMMENT '手机号密文',
    need            TEXT         NOT NULL COMMENT '需求描述密文',
    company         VARCHAR(512) NOT NULL COMMENT '来访单位密文，可为空串',
    note            TEXT         NOT NULL COMMENT '跟进备注密文，可为空串',
    name_bidx       VARCHAR(64)  NOT NULL COMMENT '姓名盲索引，精确检索',
    phone_bidx      VARCHAR(64)  NOT NULL COMMENT '手机号盲索引，精确检索',
    created_at      DATETIME     NULL,
    updated_at      DATETIME     NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_leads_revoke (revoke_bidx),
    KEY idx_leads_company_status (company_id, status),
    KEY idx_leads_staff (staff_id),
    KEY idx_leads_visitor (visitor_bid),
    KEY idx_leads_name_bidx (name_bidx),
    KEY idx_leads_phone_bidx (phone_bidx),
    KEY idx_leads_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='访客留资线索：PII 加密落库，可凭 token 撤回删除';
