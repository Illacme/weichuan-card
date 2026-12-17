-- 0085：行业包运行时启用/停用覆盖（industry_pack_settings）。
--
-- 背景：行业包清单是编译内置的资产，后台不能编辑；但运营需要临时把某个包
-- 从「可用于开通」里摘下来，例如包内某个默认封面素材下架、文案需要紧急撤回，
-- 而重新发版来不及。覆盖层只记录每个包 code 的启用状态，不改包内容本身。
--
-- 语义：
--   - 表里**没有**这行 = 未配置覆盖，有效性跟随清单 status（stable 即可用）；
--   - 有这行且 enabled=0 = 后台停用：禁止新开通 / 首次绑定 / 换包 / 升级到该包；
--   - 有行且 enabled=1 = 后台显式启用：仍要求清单 status=stable，退役包不能靠开关复活。
-- 已开通企业不受影响：运行期读的是租户自己的行，这里只拦「把包套到企业上」的入口。
--
-- 为什么不用 INSERT 预置 12 行：新包随二进制发版，预置行漏一个就会让新包
-- 在装了旧版本的库里不可用；「无行 = 跟随清单」才是安全的默认态。
--
-- 方言：SQLite（测试 / devserver）由 GORM AutoMigrate 按模型 tag 补齐；
-- MySQL（生产 / parity）由本迁移补齐。全新安装由顶层纯净基线 0001_init.sql
-- 建同构表。注释里不写半角分号，避免 MySQL 客户端把 COMMENT 截断。

CREATE TABLE IF NOT EXISTS industry_pack_settings (
  code       VARCHAR(64) NOT NULL COMMENT '行业包 code，与编译内置清单一一对应',
  enabled    TINYINT(1) NOT NULL COMMENT '运行时是否允许新开通 / 绑定 / 换包 / 升级',
  updated_at DATETIME NULL COMMENT '最近一次启用或停用的时间',
  updated_by BIGINT NOT NULL DEFAULT 0 COMMENT '操作管理员 staff_id，系统操作为 0',
  PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='行业包运行时启用状态覆盖，未配置行表示跟随编译清单的 status';
