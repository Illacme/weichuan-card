# 两站存量资源盘点：只读命令与判据

> 目的：在决定是否把 `wecard`（正式站，RDS）切到租户自有桶之前，先摸清两站库里
> 到底有多少资源引用还躺在平台盘、多少已经是 `t/<cid>/` 键、多少是平台/外链。
> **本页全部命令只读**：`plan` 不 UPDATE、不 INSERT、不访问对象存储（设计依据见
> `tenant-storage-design.md` §P3）。备份、搬迁、切量都是后续独立决策。
>
> 前置：迁移已应用到当前版本（`storage_backfill_refs` 等表存在）；能读到每站的
> `runtime.env`（含 `DB_DSN`、`UPLOAD_BASE_URL`）。两站**必须分开跑**——库不同、
> 上传目录不同、`PII_ENC_KEY` 不同，混一份计划会串号。

## 一、安全读取配置（不要让口令进命令行历史）

`runtime.env` 是 `KEY=VALUE` 行式文件（解析规则见 `backend/internal/config/file.go`）。
用一个小函数取值，DSN 只在 shell 变量里传递，**不要写进命令字面量**：

```bash
CFG=/www/wwwroot/<站点>/backend/data/runtime.env
cfg_get() {
  awk -v k="$1" '
    /^[[:space:]]*#/ { next }
    index($0,"=")==0 { next }
    { i=index($0,"="); key=substr($0,1,i-1); gsub(/^[[:space:]]+|[[:space:]]+$/,"",key)
      if (key!=k) next
      v=substr($0,i+1); gsub(/^[[:space:]]+|[[:space:]]+$/,"",v)
      if (length(v)>=2 && ((substr(v,1,1)=="\"" && substr(v,length(v),1)=="\"") || (substr(v,1,1)=="\047" && substr(v,length(v),1)=="\047"))) v=substr(v,2,length(v)-2)
      print v; exit
    }' "$CFG"
}
DB_DSN="$(cfg_get DB_DSN)"
UPLOAD_BASE_URL="$(cfg_get UPLOAD_BASE_URL)"
test -n "$DB_DSN" || { echo "DB_DSN 读不到，检查 CFG 路径"; exit 1; }
```

> `wecard` 若用 RDS + `verify-ca` / `verify-full`，`DB_DSN` 里带的是自定义 TLS 名
> `tls=weichuan_install_verify_ca`（或 `_full`）。**新版二进制**已从 `runtime.env`
> 读 `MYSQL_SSL_ROOT_CERT` 重建注册，所以盘点命令能连上；老二进制会在解析 DSN 时
> 报 `invalid value / unknown config name`——遇到这个错误先升级二进制，不要改 DSN。

## 二、编译盘点工具（一次性）

在有 Go 环境的机器上构建，然后 scp 到两站各自的工作目录（`deploy_frontend.sh`
**不传** `scripts/` 和二进制，必须单独送）：

```bash
cd backend && go build -o /tmp/storage-backfill ./cmd/storage-backfill
scp /tmp/storage-backfill root@123.56.154.49:/www/wwwroot/<站点>/backend/
```

## 三、跑只读盘点（两站各一次）

```bash
cd /www/wwwroot/<站点>/backend
./storage-backfill plan \
  --dsn "$DB_DSN" \
  --base-url "$UPLOAD_BASE_URL" \
  --out "./data/refplan-$(date +%F).json" \
  --fail-on-problem > "./data/refplan-$(date +%F).txt" 2>&1
echo "退出码=$?"
cat "./data/refplan-$(date +%F).txt"
```

- `--dsn` **无默认值**（刻意的，避免误连生产）；`--base-url` 填该站的
  `UPLOAD_BASE_URL`，用于从历史绝对 URL 反推对象键。
- `--out` 写出的计划 JSON 权限 0600，含业务数据的位置信息，别传到公共位置。
- 只盘点一家试点：`--company <企业id>`。
- `--fail-on-problem` 让「库里有串号/非法值」以退出码 2 结束（CI 用）；
  不加也能在报告里看到，只是退出码仍是 0。

## 四、判据（怎么读报告）

报告直接给出分类合计，逐项含义：

| 报告项 | 含义 | 处置 |
| --- | --- | --- |
| 待搬迁 N 条（去重后 M 个对象） | 无归属前缀的历史对象，物理上还在平台盘 | **这是主要的债**。M 个对象才是要复制的量，不是 N |
| 已就绪 N 条 | 已是 `t/<cid>/` 新键 | 库不用改；**但本命令不联网查桶**，对象是否真在客户桶需另行核对 |
| 平台对象 N 条（永不搬） | `p/` 前缀，归属平台，不属于任何租户 | 正常，不搬 |
| 外域直链 N 条（原样保留） | 视频外链等 | 正常，不搬 |
| 需要人工处理 N 条（串号 / 非法） | A 租户键出现在 B 租户字段、或不安全引用 | **脚本不猜**，逐条人工确认 |

退出码：

- `0`：盘点跑通（即使有待搬迁项）；
- `1`：命令出错（连不上库、参数错、表缺失）——去看 stderr，**不要重跑了事**；
- `2`：跑通但发现串号/非法值（`--fail-on-problem`）——去处理数据，不是重跑命令。

**验收口径**：把两站的 `待搬迁 / 已就绪 / 平台 / 外链 / 人工` 五个数字记入工单。
只要 `待搬迁 > 0`，就说明该站仍有资源留在平台盘，切自有桶后这批图会从平台入口
取、新图从客户桶取（出参按对象归属分流，不会裂图，但数据主权承诺只兑现一半）。
`人工 > 0` 时先别谈搬迁，串号是安全隐患。

## 五、盘点之后（不在本次范围）

拿到计划 JSON 后，`apply` / `rollback` 消费**同一份**计划、不重扫库；
对象只复制不删，失败可重跑。命令形态（真实执行前另写变更单）：

```bash
# 离线演练：本地目录互拷，零云凭据
./storage-backfill apply --plan "$PLAN" --dsn "$DB_DSN" \
  --source-dir /www/wwwroot/<站点>/backend/uploads \
  --target-dir /tmp/ref-target --dry-run
# 真桶目标（需该站正确的 PII_ENC_KEY）：
./storage-backfill apply --plan "$PLAN" --dsn "$DB_DSN" \
  --source-store s3 --target-store tenant --dry-run
```

两站的 `PII_ENC_KEY` 不同、备份不同；`wecard` 的密钥**绝不能**用 `weichuan` 的。
`--source-store s3` 的桶/凭据取自 `storage_profiles` 里 `purpose=platform_primary`
那一行，与生产上传同源，命令只读不写表。

## 六、相关文件

- `backend/cmd/storage-backfill/main.go` — 命令定义与 `usage()`，参数权威来源；
- `backend/internal/refmigrate/plan.go` — `Inventory()` 13 列与 `Class` 分类判据；
- `docs/tenant-storage-design.md` §P3 — 计划层 / 执行层拆分与真实 MySQL 取证；
- `docs/deploy-two-sites.md` — 两站路径、DSN、密钥隔离矩阵。
