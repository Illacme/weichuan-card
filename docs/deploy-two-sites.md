# 双站部署：weichuan（测试） + wecard（正式）

> 2026-12-12 定的拓扑。两站都在 `ziyuanxingqiu.cn` 下，共用一套 DNSPod 账号、一个 EdgeOne
> 免费版站点（`zone-3y1hwxfcvo5`）和一台源站 `123.56.154.49`（宝塔 11.6 / nginx 1.26.3）；
> **数据库与运行时状态完全隔离**：`weichuan` 用源站本机 MySQL（给企业做线上测试），
> `wecard` 用 RDS MySQL 8（正式网站）。域名迁移的取证与回滚见
> [dns-migration-edgeone.md](dns-migration-edgeone.md)；网络层现行判据见
> [deploy-runbook.md §5.0](deploy-runbook.md)。
>
> ⚠️ **两站不是「两个域名指向同一个后端」**。每个站都有自己的后端进程、工作目录、密钥、
> 上传目录、备份和告警状态。任何一项复用，都会让「测试数据进正式库」或「正式站被测试配置带偏」
> 变成零报错的静默事故。

## 一、配置矩阵（每次改动都按这张表逐列核对）

| 项 | `weichuan.ziyuanxingqiu.cn`（测试） | `wecard.ziyuanxingqiu.cn`（正式） |
|---|---|---|
| DNS | DNSPod 已有记录 → EdgeOne CNAME（已生效） | DNSPod 新增 CNAME → `*.eo.dnse2.com`，用 DNSPod 托管接入到**同一个 EdgeOne 站点** |
| EdgeOne 回源 | `123.56.154.49:443`，回源 HOST = 加速域名 | 同左（新增加速域名，不动旧站） |
| 源站证书 | LE ECC，`/www/server/panel/vhost/cert/weichuan.ziyuanxingqiu.cn/` | **另签一张** `wecard`，落到 `cert/wecard.ziyuanxingqiu.cn/`；不要复用 weichuan 证书目录 |
| 宝塔站点目录 | `/www/wwwroot/weichuan.ziyuanxingqiu.cn/` | `/www/wwwroot/wecard.ziyuanxingqiu.cn/` |
| 后端进程 / 端口 | 宝塔 Go 项目托管，`:8080`（现状） | **独立进程**，建议 `:8081`；工作目录 `/www/wwwroot/wecard.ziyuanxingqiu.cn/backend/` |
| 日志 | `/www/wwwlogs/go/weichuan.log` | `/www/wwwlogs/go/wecard.log`（告警 `LOG_FILE` 必须跟着换） |
| 数据库 | 本机 MySQL，库 `weichuan` | **RDS MySQL 8**，库名如 `wecard`；`DB_DSN` 指向 RDS 内网/公网地址，服务器 IP 加白名单；SSL 在安装向导 MySQL 卡片里选 `require` 或 `verify-*`（`verify-*` 需填服务进程可读的 CA 根证书路径） |
| 迁移 | 顶层基线 + `history/` 全量已同步 | **同版本全量同步**；空库首次可用 `--fresh-install` 放宽 history，但上线前仍建议补齐 |
| `PII_ENC_KEY` | 现有值，**独立备份、不可轮换** | **必须新生成**，在写入任何 PII 之前定死并单独备份（无 re-key 通道） |
| `JWT_KEY` / `ADMIN_PASS` | 现有值 | 各自强随机生成（缺省值会被启动门槛拒绝） |
| `COOKIE_SECURE` / HTTPS | `true` / LE 证书 | `true` / LE 证书；`COOKIE_DOMAIN` 默认按主机名，跨子域登录才需要显式设 |
| `PUBLIC_BASE_URL` / `UPLOAD_BASE_URL` | `https://weichuan.ziyuanxingqiu.cn` | `https://wecard.ziyuanxingqiu.cn`（上传基址必须真能取到图） |
| 后台 `miniprogram_base_url` | 测试基址 | 正式基址（决定小程序拉到的后端） |
| 存储 / CDN 档案 | 后台「存储与分发」现有配置 | **每站各自一套**：主存储、租户退路、备份存储、平台 CDN（厂商 EdgeOne + 站点 ID `zone-3y1hwxfcvo5`） |
| 备份目录 | `/www/backup/database/mysql/crontab_backup/weichuan` | 独立目录，如 `/www/backup/database/mysql/crontab_backup/wecard`；RDS 备份见 §四 |
| 告警任务 | 现有宝塔任务 id=8（`STATE_DIR=/var/tmp/weichuan-alert`） | **另建一条**宝塔任务，`STATE_DIR=/var/tmp/wecard-alert`、`EXTERNAL_URL=https://wecard.ziyuanxingqiu.cn/healthz/ready` |
| 小程序 | 体验版/开发者工具走测试 | 正式版走正式；两类域名都要进微信合法域名白名单（见 §五） |

## 二、新站落地顺序（按依赖，别跳步）

1. **DNS / 证书**：DNSPod 加 `wecard` CNAME（DNSPod 托管接入 EdgeOne 自动生成）；
   在源站用 acme.sh + `dns_dp` 新签 `wecard` 证书并部署到对应目录，
   `/etc/init.d/nginx reload`（这台机 `systemctl` 不管 nginx）。
   NS 早已切完，**不用** `--dnssleep 0`；`DOH_USE='4'` 与 `SAVED_DP_*` 已在 `account.conf` 里。
2. **nginx**：以 [EdgeOne 版配置模板](../deploy/baota/nginx-site.live.conf) 为底，替换
   `server_name` / `root` / cert 路径 / access_log / include 路径；保留 `EO-Connecting-IP`
   防直连与 `real_ip` 设置。`nginx -t` 通过后 reload。对照 migration 文档 §六的三路验证：
   经 EdgeOne 200 / 直连 403 / 其他域名不受影响。
3. **后端**：把同 revision 的 `server-linux-amd64`、`backend/migrations/`（顶层 + history）
   放到 wecard 工作目录；写独立的 `data/runtime.env`，至少含
   `DB_DSN`（RDS）、`JWT_KEY`、`ADMIN_PASS`、**新的 `PII_ENC_KEY`**、`TZ=Asia/Shanghai`、
   `UPLOAD_DIR`、`UPLOAD_BASE_URL`、`COOKIE_SECURE=true`；用宝塔 Go 项目托管启动，
   确认启动日志是 `[MIGRATE] 已应用 N 个迁移` 或「已是最新」且**无 `[MIGRATE][FATAL]`**
   （迁移失败 fail-open，端口能听不等于表齐）。
4. **首次配置**：走安装向导（或显式 `DB_DSN` + `ADMIN_PASS` seed）。向导的 MySQL
   分支自带四档 SSL：RDS 强制加密就选 `require`，要校验证书链再选 `verify-ca` /
   `verify-full` 并填 CA 根证书路径（路径须对后端进程可见）——**不必跳过向导手写 DSN**。
   之后在后台把存储/CDN/小程序/微信凭据逐项配齐；保存后用 `preflight.sh`
   （在该站环境注入变量）+ 只读探测块验收。
5. **发版**：两站分别发，见 §三。

## 三、发版：两个目标，别靠默认值

`scripts/deploy_frontend.sh` 的默认值全是 weichuan（`DEFAULT_DEPLOY_HOST`、
`DEPLOY_PATH`、`DEPLOY_URL` 见脚本 77–83 行）。**wecard 发版必须四个变量显式传齐**：

```bash
# 测试站（保持默认即可，但显式写出来更不容易发错）
DEPLOY_HOST=root@123.56.154.49 \
DEPLOY_PATH=/www/wwwroot/weichuan.ziyuanxingqiu.cn/frontend \
DEPLOY_URL=https://weichuan.ziyuanxingqiu.cn \
./scripts/deploy_frontend.sh --build

# 正式站（空库首次部署才加 --fresh-install；升级发版去掉它，走硬门禁）
DEPLOY_HOST=root@123.56.154.49 \
DEPLOY_PATH=/www/wwwroot/wecard.ziyuanxingqiu.cn/frontend \
DEPLOY_URL=https://wecard.ziyuanxingqiu.cn \
DEPLOY_MIGRATIONS_DIR=/www/wwwroot/wecard.ziyuanxingqiu.cn/backend/migrations \
./scripts/deploy_frontend.sh --build --fresh-install
```

- 脚本会读远端 `dist/` 的 `index-*.js` hash 与本地比对，两站**必须各自显示「壳已切换」**；
  只发一站就只验一站，别把 weichuan 的 hash 当 wecard 的。
- **脚本只上传 `dist/` 与 `migrations/`，不传 `scripts/`**。`alert_check.sh`、
  `backup*.sh` 等运维脚本改动要单独 scp 到两站各自的工作目录。
- 升级发版时 `migrations/` 顶层基线 + `history/` 任一缺失都会拒发；空库首次才放宽。
- 缓存策略变更 / 缩略图规格变更：每站各自在 EdgeOne 清对应路径（`<域名>/uploads/`、
  `<域名>/theme-previews/`），并验「首次 MISS」。

## 四、RDS 专章：备份与恢复不能再照搬仓库脚本

`docs/database-selection.md` 对「正式对外 + 长期升级 → MySQL 8」的推荐仍然成立；
但仓库里的备份链**假设数据库在容器里**：

- `scripts/backup.sh:68` 要求 `docker` 存在，`:81` 用 `docker exec ... mysqldump`；
  `scripts/restore.sh` / `restore_drill.sh` / `backup_binlog.sh` 同形态。
- **这些脚本不能原样用于 RDS**。正式站必须改用下面两条之一，并写进运维交接：

| 方案 | 做法 | 判据 |
|---|---|---|
| A. RDS 托管备份（推荐） | 开启 RDS 自动备份 + binlog，保留期按合规要求设置；用控制台做快照恢复 / PITR | 控制台能看到最近一次成功备份；演练一次恢复到临时实例并核对表数与关键行 |
| B. 自管逻辑备份 | 在能连 RDS 的机器上用 `mysqldump -h <rds-host> -u<user> --single-transaction --quick --routines --events --default-character-set=utf8mb4 <db> \| gzip > "$BACKUP_DIR/<db>-$(date +%s).sql.gz"`；凭据走环境变量，不进命令行历史 | `.sql.gz` 落在 wecard 的 `BACKUP_DIR`，告警 R3 认这个后缀；演练一次恢复 |

> 无论选哪条，**密钥包的三件套依然要做**：`backup_files.sh` 用 `BACKUP_ENC_KEY` 加密
> `data/runtime.env`（里面有 `PII_ENC_KEY`），与库备份分开保管。RDS 托管备份不会帮你备份
> 本机 `runtime.env` 与 `uploads/`。
>
> 告警 R3 只按后缀（`*.sql.gz` / `*.db.gz` / `*.dump.gz`）找最新文件，不认文件名前缀，
> 所以 wecard 用独立 `BACKUP_DIR` 即可；**`STATE_DIR` 必须分开**，否则两站的 R4/R6 偏移量会互相吞告警。

## 五、小程序：两套域名，一套代码

`miniprogram/utils/config.ts` 的 `DEFAULT_BASE_URL` 当前仍是 `https://weichuan.ziyuanxingqiu.cn`，
运行时优先级是「develop/trial 允许 Storage 覆盖 → develop+devtools 走回环 →
trial/release 走种子 + 后台下发」，`release` **忽略手动覆盖**（见文件头注释）。

上线前必须定一条规则并写进发布说明，推荐：

- **正式版**：`DEFAULT_BASE_URL` 改为 `https://wecard.ziyuanxingqiu.cn`，并重新打包提审；
  后台「系统设置 → 小程序 → 小程序接口地址」也填正式基址（清缓存后复核）。
- **体验版 / 开发者工具**：用 Storage `mpBaseUrlOverride` 指向 `https://weichuan.ziyuanxingqiu.cn`；
  `develop + devtools` 仍走 `http://127.0.0.1:8080`（仅开发者工具，审核版不会误走）。
- **微信公众平台**：`request` / `uploadFile` / `downloadFile` 三类合法域名**同时登记两个域名**；
  域名每月修改次数有限，一次填对。真机复核见 `docs/real-device-acceptance.md` §0.5。

## 六、两站验收（都不能省）

对每站各跑一遍 `docs/launch-checklist.md` 的「一键只读探测」，把 `BASE` 换成该站域名；
另外单列几条双站专属判据：

```bash
for BASE in https://weichuan.ziyuanxingqiu.cn https://wecard.ziyuanxingqiu.cn; do
  echo "== $BASE =="
  curl -sS --noproxy '*' "$BASE/healthz/ready"                    # 必须 JSON，不是 HTML
  curl -sSI --noproxy '*' -H 'Accept: text/html' "$BASE/login"    # SPA 兜底 200
  curl -sSI --noproxy '*' "$BASE/uploads/__probe__.png"           # 404 + no-store
  curl -sS  --noproxy '*' "$BASE/api/public/settings"             # miniprogram_base_url 对本部署
done
```

- 两站的 `index-*.js` hash 各自与本地构建一致；wecard 的公开接口 `cache-control` 与命中行为
  按 runbook §5.0 验证（EdgeOne 没有 `cf-cache-status`）。
- 两站访问日志第一列都是真实访客 IP，不是 EdgeOne 节点 IP；直连源站 IP + 对应 Host 均 403。
- `wecard` 启动日志无 `[MIGRATE][FATAL]`，RDS 备份任务首次产出后 R3 不报；
  两站告警日志互不串（`STATE_DIR` 分开）。
- **跨站隔离抽查**：在 weichuan 建一条测试员工，wecard 后台看不到；在 wecard 上传一张图，
  weichuan 的 `/uploads/` 取不到。任一条不成立就别发布。

## 七、明确的待决策项（不是「默认就好」）

- HSTS：CF 时代的 HSTS 头随 NS 迁走已消失，nginx 刻意没写（见
  `deploy/baota/security-headers.snippet.conf:118`）。要在两站恢复需在 nginx 显式加，
  且不开 `includeSubDomains`。
- EdgeOne 免费版无法用官方回源 IP 段做源站防护，当前靠 `EO-Connecting-IP` 存在性 403
  缓解，头可伪造；正式站若要求更强隔离，需评估付费套餐或回源双向认证。
- 其他子域（app / faka / km / 主域 / m / ylb）仍直连源站；是否接 EdgeOne 属独立决策，
  不要顺手把 weichuan 的防直连规则套过去。
