-- 0095：名片卡背景图 + 遮罩浓度（home_layouts）。
--
-- 背景：竞品名片支持在卡片上铺一张背景图（黑金流纹 / 纹理 / 科技格线等），
-- 名片卡从纯白卡片变成「有底图 + 白字」的视觉样式，C 端可感知的个性化程度
-- 明显更强。本迁移只加两列，不动现有四套整体风格与模块变体。
--
-- card_bg_image 两种取值：
--   ① 内置素材 /api/assets/file/cardbgs/xxx.jpg（随二进制内嵌、公开只读）；
--   ② 运营自行上传后的资源引用（写入侧归一成库内裸键，与 bg_image 同一套）。
--   空串 = 无背景，保持原有白底卡片观感（存量租户零突变）。
-- card_bg_mask 遮罩浓度 0~100，缺省 40：背景图上叠黑色蒙层保证卡上白字可读。
--
-- 列追加在表末，保持 information_schema.ordinal_position 与纯净基线一致。
-- SQLite（测试 / devserver）由 GORM AutoMigrate 按模型列补齐；
-- MySQL（生产 / parity）由本迁移补齐；全新安装由 0001_init.sql 建同构列。

ALTER TABLE home_layouts
  ADD COLUMN card_bg_image VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '名片卡背景图：空串=无背景（白底卡片）；内置素材 /api/assets/file/cardbgs/xxx.jpg 或上传后的资源引用';

ALTER TABLE home_layouts
  ADD COLUMN card_bg_mask INT NOT NULL DEFAULT 40
  COMMENT '名片卡背景遮罩浓度 0~100：背景图上叠黑色蒙层保证卡上白字可读，缺省 40';
