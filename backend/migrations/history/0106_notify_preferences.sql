-- 0106：按人通道偏好（employees / admins.directed_notify）。
--
-- 背景：定向提醒（0103 企微 → 0104 钉钉）由企业启用 + 按人 userid 映射控制，
-- 一旦管理员把某人的 userid 填进映射，这个人就会被动收到全部定向提醒，
-- 本人没有关闭入口；清空 userid 又得找管理员，且会丢掉映射。
--
--   - directed_notify 缺省 1：存量行行为完全不变，向后兼容；
--   - 本人可在小程序关闭 / 恢复定向提醒，只更新这一布尔列，
--     绝不碰 userid 映射、姓名 / 手机等 PII 密文列；
--   - 微信一次性订阅已有 todo_subscribe / lead_notify 按人开关，不重复造；
--     群机器人是发到群的消息，无个人偏好维度。

ALTER TABLE employees
  ADD COLUMN directed_notify TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否接收企微 / 钉钉定向提醒（本人可关闭，0106）';

ALTER TABLE admins
  ADD COLUMN directed_notify TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否接收企微 / 钉钉定向提醒（本人可关闭，0106）';
