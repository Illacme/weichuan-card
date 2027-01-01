-- 0114：小程序裸启动入口语义收口（company_infos.mp_entry_mode）。
--
-- 背景：门户员工名片墙（show_team_wall）现在只管「企业门户页是否对匿名访客露出员工名单」，
-- 名牌墙（pages/team/team）已降级为员工内部页（从「我的 → 团队成员」进入，需员工令牌）。
-- 裸启动设置的两个选项收口为「企业门户页 / 指定员工名片页」，存量企业的默认落点从
-- 名片墙改为企业门户页，所以旧值 'wall' 一律归一成 'portal'。
--
-- 数据迁移 + 列默认值：新企业默认进企业门户页（后端口径 NormalizeMpEntryMode 同样把
-- 空串 / 'wall' 读成 'portal'，这里只是把存量行清成规范值，避免库里两种写法并存）。
UPDATE company_infos SET mp_entry_mode = 'portal' WHERE mp_entry_mode = 'wall' OR mp_entry_mode = '';
ALTER TABLE company_infos
  MODIFY COLUMN mp_entry_mode VARCHAR(16) NOT NULL DEFAULT 'portal'
  COMMENT '小程序裸启动落地页：portal=企业门户页 / staff=指定员工名片';
