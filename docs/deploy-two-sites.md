# 双站部署：weichuan（测试） + wecard（正式）

> 2026-12-12 定拓扑，**2026-12-13 修正为两阶段**：
>
> - **阶段 A（当前）**：`weichuan` 已接 EdgeOne；`wecard` 是 DNSPod A 记录**直连源站**
>   `123.56.154.49`，证书已部署、HSTS 已开，但后端/前端尚未部署，**暂时不接 EdgeOne**。
>   必须先把 wecard 自己的前端、独立后端、反代、RDS 与验收全部做通，才进入阶段 B。
> - **阶段 B（部署后的目标，阶段 A 验收通过后执行）**：把 `wecard` 作为加速域名加入
>   同一个 EdgeOne 免费版站点 `zone-3y1hwxfcvo5`，此时才启用 EO 回源头 `real_ip` 与
>   `EO-Connecting-IP` 防直连。**当前事实**以
>   [dns-migration-edgeone.md §九](dns-migration-edgeone.md) 为准：wecard 此刻是 A 记录
>   直连、没有 EO 防直连规则；但直连只是阶段性状态，不是终态。阶段 A 未验收前不能把
>   weichuan 的 EdgeOne 模板整份套过去。
>
> 两站共用 DNSPod 账号与源站，但**数据库与运行时状态完全隔离**：`weichuan` 用本机 MySQL
> （企业线上测试），`wecard` 用 RDS MySQL 8（正式网站）。域名迁移取证见
> [dns-migration-edgeone.md](dns-migration-edgeone.md)；网络层判据见
> [deploy-runbook.md §5.0](deploy-runbook.md)。
>
> ⚠️ **两站不是「两个域名指向同一个后端」**。每个站都有自己的后端进程、工作目录、密钥、
> 上传目录、备份和告警状态。阶段 A 期间 wecard 的 `/healthz/ready` 若返回 200，
> 必须先确认来自 wecard 自己的 `:8081`，而不是 weichuan 的 `:8080`——否则是零报错的串站。

## 一、配置矩阵（每次改动都按这张表逐列核对）

| 项 | `weichuan.ziyuanxingqiu.cn`（测试） | `wecard.ziyuanxingqiu.cn`（正式） |
|---|---|---|
| DNS | DNSPod 已有记录 → EdgeOne CNAME（已生效） | 阶段 A：DNSPod A 记录 → `123.56.154.49`（已生效）；阶段 B 才改 CNAME 接入同一个 EdgeOne 站点 |
| EdgeOne 回源 | `123.56.154.49:443`，回源 HOST = 加速域名 | 阶段 A：**无**（直连源站 443）；阶段 B：`123.56.154.49:443`，回源 HOST = 加速域名 |
| EO 防直连 | `EO-Connecting-IP` 缺失 → 403（已生效） | 阶段 A：**不加**，否则直连访问全 403；阶段 B 接入后才加 |
| 源站证书 | LE ECC，`/www/server/panel/vhost/cert/weichuan.ziyuanxingqiu.cn/` | 已签 **ZeroSSL EC-256**，有效 `2026-12-13 ~ 2027-03-13`，落到 `cert/wecard.ziyuanxingqiu.cn/`；acme.sh 是唯一续期来源（宝塔自带续签不认 ZeroSSL），不要复用 weichuan 证书目录 |
| 宝塔站点目录 | `/www/wwwroot/weichuan.ziyuanxingqiu.cn/` | `/www/wwwroot/wecard.ziyuanxingqiu.cn/` |
| 后端进程 / 端口 | 宝塔 Go 项目托管，`:8080`（现状） | **独立进程**，建议 `:8081`；工作目录 `/www/wwwroot/wecard.ziyuanxingqiu.cn/backend/` |
| 日志 | `/www/wwwlogs/go/weichuan.log` | `/www/wwwlogs/go/wecard.log`（告警 `LOG_FILE` 必须跟着换） |
| 数据库 | 本机 MySQL，库 `weichuan` | **RDS MySQL 8**，库名如 `wecard`；`DB_DSN` 指向 RDS 内网/公网地址，服务器 IP 加白名单；SSL 在安装向导 MySQL 卡片里选 `require` 或 `verify-*`（`verify-*` 需填服务进程可读的 CA 根证书路径） |
| 迁移 | 顶层基线 + `history/` 全量已同步 | **同版本全量同步**；空库首次可用 `--fresh-install` 放宽 history，但上线前仍建议补齐 |
| `PII_ENC_KEY` | 现有值，**独立备份、不可轮换** | **必须新生成**，在写入任何 PII 之前定死并单独备份（无 re-key 通道） |
| `JWT_KEY` / `ADMIN_PASS` | 现有值 | 各自强随机生成（缺省值会被启动门槛拒绝） |
| `COOKIE_SECURE` / HTTPS | `true` / LE 证书 | `true` / ZeroSSL 证书；nginx 已开 HSTS `max-age=31536000`（未开 `includeSubDomains`）；`COOKIE_DOMAIN` 默认按主机名，跨子域登录才需要显式设 |
| `PUBLIC_BASE_URL` / `UPLOAD_BASE_URL` | `https://weichuan.ziyuanxingqiu.cn` | `https://wecard.ziyuanxingqiu.cn`（上传基址必须真能取到图） |
| 后台 `miniprogram_base_url` | 测试基址 | 正式基址（决定小程序拉到的后端） |
| 存储 / CDN 档案 | 后台「存储与分发」现有配置 | **每站各自一套**：主存储、租户退路、备份存储；阶段 A 平台 CDN 留空即同源可用，阶段 B 接入 EdgeOne 后才填厂商/站点 ID `zone-3y1hwxfcvo5` |
| 备份目录 | `/www/backup/database/mysql/crontab_backup/weichuan` | 独立目录，如 `/www/backup/database/mysql/crontab_backup/wecard`；RDS 备份见 §四 |
| 告警任务 | 现有宝塔任务 id=8（`STATE_DIR=/var/tmp/weichuan-alert`） | **另建一条**宝塔任务，`STATE_DIR=/var/tmp/wecard-alert`、`EXTERNAL_URL=https://wecard.ziyuanxingqiu.cn/healthz/ready` |
| 小程序 | 体验版/开发者工具走测试 | 正式版走正式；两类域名都要进微信合法域名白名单（见 §五） |

## 二、新站落地顺序（按依赖，别跳步）

### 阶段 A · 直连部署（当前要做的事）

0. **先止损：摘掉 wecard 面板反代里指向 `:8080` 的三条**。
   2026-12-13 只读核查发现，`wecard.ziyuanxingqiu.cn.conf` 的面板 proxy includes 中
   `location ^~ /api/`、`^~ /uploads/`、`^~ /healthz/` 全部
   `proxy_pass http://127.0.0.1:8080/...`；而 `:8080` 是 **weichuan 的后端进程**。
   所以现在 wecard 的 `/healthz/ready` 返回 `200 {"db":"up","status":"ok"}`
   **来自测试站后端**，是零报错串站，不能当正式站可用的证据。
   部署 wecard 自己的后端之前，先把这三条 include 注释/删除；期间 wecard 只有证书和空
   `frontend/`，`/` 返回 403、接口 404 都是正确表现，不要为了「看着有 200」把它们接回去。
1. **DNS / 证书：已完成，别重做**。A 记录 → `123.56.154.49`；ZeroSSL EC-256 已装到
   `cert/wecard.ziyuanxingqiu.cn/`，443 + HTTP 301 + TLS 1.2/1.3 + HSTS 1 年已生效，
   续期只认 acme.sh（宝塔自带续签不识别 ZeroSSL）。取证见
   [dns-migration-edgeone.md §九](dns-migration-edgeone.md)。
   **阶段 A 不能套 [EdgeOne 版模板](../deploy/baota/nginx-site.live.conf) 的
   `EO-Connecting-IP` 防直连**，否则所有直连访问 403；也不要给它配 EO `real_ip`。
2. **后端**：同 revision 的 `server-linux-amd64`、`backend/migrations/`（顶层 + history）
   放到 wecard 工作目录；独立 `data/runtime.env`，至少含 `DB_DSN`（RDS）、`JWT_KEY`、
   `ADMIN_PASS`、**新生成的 `PII_ENC_KEY`**、`TZ=Asia/Shanghai`、`UPLOAD_DIR`（独立于
   weichuan）、`UPLOAD_BASE_URL=https://wecard.ziyuanxingqiu.cn`、`COOKIE_SECURE=true`、
   `LOG_FILE=/www/wwwlogs/go/wecard.log`。用宝塔 Go 项目托管启动在 `:8081`
   （防火墙只放行 127.0.0.1 访问该端口）。确认启动日志是
   `[MIGRATE] 已应用 N 个迁移` 或「已是最新」且**无 `[MIGRATE][FATAL]`**
   （迁移失败 fail-open，端口能听不等于表齐）。
3. **首次配置**：走安装向导（或显式 `DB_DSN` + `ADMIN_PASS` seed）。向导的 MySQL
   分支自带四档 SSL：RDS 强制加密就选 `require`，要校验证书链再选 `verify-ca` /
   `verify-full` 并填 CA 根证书路径（路径须对后端进程可见）——**不必跳过向导手写 DSN**。
   之后在后台把存储/小程序/微信凭据逐项配齐；阶段 A 平台 CDN 留空即可，公开接口缓存
   产品默认 0（`no-store`），不需要预先配 EdgeOne 规则。保存后用 `preflight.sh`
   （在该站环境注入变量）+ 只读探测块验收。
4. **前端**：按 §三把 `dist/` 发到 wecard 的 `frontend/`，核对 `index-*.js` hash
   与本地构建一致。**只发前端不会让接口通**——接口要等下一步的手写反代。
5. **手写反代**（面板 include 保持注释，别让面板再生成一遍）：以
   [EdgeOne 版模板](../deploy/baota/nginx-site.live.conf) 的 `/healthz`、`/api/`、
   `/uploads/` 三段为底，只改两处：`proxy_pass` 端口 `:8080` → `:8081`，
   并**删掉** `if ($http_eo_connecting_ip = "") { return 403; }` 与 `real_ip` 段。
   三条硬约束：
   - `proxy_pass http://127.0.0.1:8081;` **不带路径、不带尾斜杠**；
     `/api/` 内嵌的上传长超时 location 与其余 API location 都要改端口。
   - `proxy_set_header Host $host;`（以及 `/api/` 内的 `X-Forwarded-Host $host;`）
     不能删，删掉会让安装向导的同源检查 403。
   - `location ^~ /healthz`（不带尾斜杠）+ `proxy_connect_timeout 2s` /
     `proxy_read_timeout 2s` 保持原样；带尾斜杠会触发 nginx 自动 301 与 Gin 互踢。
   `nginx -t` 通过后 `/etc/init.d/nginx reload`（这台机 `systemctl` 不管 nginx）。
6. **阶段 A 验收**：见 §六的双站专属判据。重点是证明 `/healthz/ready` 来自 wecard 自己的
   `:8081`，而不是 weichuan 的 `:8080`——只看 JSON 200 不够。

### 阶段 B · EdgeOne 接入（部署后的目标，阶段 A 验收通过后执行）

- 阶段 A 的 1–12 项全绿后，在 DNSPod 把 wecard A 记录改为 CNAME 接入同一个 EdgeOne
  站点 `zone-3y1hwxfcvo5`；此时才把源站配置切回 [EdgeOne 版模板](../deploy/baota/nginx-site.live.conf)：
  启用 `EO-Connecting-IP` 防直连与 `real_ip`，并保留 `:8081` 的后端端口。
- 接入后按 [dns-migration-edgeone.md §六](dns-migration-edgeone.md) 做三路验证：
  经 EdgeOne 200 / 直连 403 / 其他域名不受影响；缓存判据看 `Cache-Control` 原样透传，
  不看 `cf-cache-status`。
- 这一步会改变 DNS 与防直连判据，必须与阶段 A 的验收记录分开留档；不要把「现在直连」
  写进长期运维手册当成终态。

### 阶段 A 部署前 checklist（本地已完善 vs 服务器待做）

| # | 项 | 本地 / 服务器 | 判据 | 当前状态 |
|---|---|---|---|---|
| 1 | 两阶段口径（直连 → EdgeOne）与配置矩阵 | 本地文档 | 本文顶部 + §一；与 `dns-migration-edgeone.md §九` 不冲突 | ✅ 已完善 |
| 2 | wecard 反代硬约束（`:8081`、无路径尾斜杠、Host 不删、`/healthz` 无尾斜杠） | 本地文档 | §二 步骤 5 | ✅ 已完善 |
| 3 | MySQL 向导四档 TLS + 重启后注册恢复 | 本地代码 | 两套安装向导 + `dbopen.EnsureMySQLTLS` 守门 | ✅ 已完善 |
| 4 | 公开接口缓存默认 0（`no-store`） | 本地代码 | seed 与运行时兜底都是 0，EO 规则变成可选项 | ✅ 已完善 |
| 5 | 存储总览只消费后端 Diagnose | 本地代码 | 不再前端重算访客地址 | ✅ 已完善 |
| 6 | **摘掉 wecard 面板反代里三条指向 `:8080` 的 include** | 服务器 | `grep proxy_pass .../wecard...conf` 无 `:8080` | ⬜ **最高优先，先做** |
| 7 | 独立 `data/runtime.env` + 新 `PII_ENC_KEY` / `JWT_KEY` / `ADMIN_PASS` | 服务器 | 与 weichuan 无共用值；密钥单独备份 | ⬜ 待做 |
| 8 | 同 revision 后端 + 全量 migrations，启动 `:8081` | 服务器 | `ss -ltnp` 见 `:8081`；启动日志无 `[MIGRATE][FATAL]` | ⬜ 待做 |
| 9 | RDS 连通 / 白名单 / TLS 档位 | 服务器 | 用向导装完能登录，后台能看到空库初始化后的系统设置 | ⬜ 待做 |
| 10 | 前端 `dist/` 发布 | 服务器 | wecard 的 `index-*.js` hash 与本地一致 | ⬜ 待做 |
| 11 | 手写 `/api/`、`/uploads/`、`/healthz` 反代到 `:8081` | 服务器 | `nginx -t` 通过；§六四步来源证明成立 | ⬜ 待做 |
| 12 | RDS 备份 + 独立 `STATE_DIR` 告警 | 服务器 | R3 首次产出、两站告警不互吞 | ⬜ 待做 |
| 13 | EdgeOne 接入 | 服务器 + 面板 | **阶段 B（部署后的目标）**：1–12 全绿后执行，届时再启用 EO 防直连 | ⏸ 阶段 A 验收后执行 |

> 1–5 是部署前能在本地完成的全部改动；6 是**止损**，不做的话后面每一步的「200」都可能是
> weichuan 的响应。7–12 才是真正的部署动作；13 是部署完成后的既定目标，本轮不提前做。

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
- 缓存策略变更 / 缩略图规格变更：`weichuan`（已接 EO）在 EdgeOne 清
  `<域名>/uploads/`、`<域名>/theme-previews/` 并验「首次 MISS」；`wecard` 阶段 A 直连，
  改完 nginx 后 reload + 浏览器强刷验证即可，没有 EO 缓存可清（阶段 B 接入后再按同法处理）。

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

- 两站的 `index-*.js` hash 各自与本地构建一致；公开接口 `cache-control` 与命中行为
  按 runbook §5.0 验证（EO 站点没有 `cf-cache-status`；wecard 阶段 A 直连时只看源站发出的头）。

**阶段 A 专属：证明 wecard 的 200 来自自己的后端**

```bash
# 1) 端口：wecard 后端必须在 :8081，且 :8080 仍只属于 weichuan
ss -ltnp | grep -E ':8080|:8081'

# 2) 反代配置：wecard vhost 中三处 proxy_pass 都必须是 :8081 且不带路径/尾斜杠
grep -n 'proxy_pass' /www/server/panel/vhost/nginx/wecard.ziyuanxingqiu.cn.conf
# 期望：http://127.0.0.1:8081;   不应出现 8080，也不应出现 :8081/api/ 之类

# 3) :8081 进程的工作目录必须落在 wecard，不是 weichuan
PID=$(ss -ltnp | awk '/:8081 /{match($0,/pid=[0-9]+/); print substr($0,RSTART+4,RLENGTH-4); exit}')
readlink "/proc/$PID/cwd"      # 期望 .../wecard.ziyuanxingqiu.cn/backend

# 4) 请求确实进了 wecard vhost（access_log 路径从 vhost 里读，别猜）
WC_LOG=$(grep -E '^[[:space:]]*access_log' /www/server/panel/vhost/nginx/wecard.ziyuanxingqiu.cn.conf | awk '{print $2; exit}')
tail -n 1 "$WC_LOG"
curl -sS --noproxy '*' https://wecard.ziyuanxingqiu.cn/healthz/ready
tail -n 3 "$WC_LOG"            # 期望新增一条 /healthz/ready 的 200
```

后端 `AccessLog` 走进程 stderr，具体文件由宝塔 Go 托管决定；`LOG_FILE` 是 `alert_check.sh`
的变量，不是后端日志路径，所以别拿它当来源判据。上面四步串起来（vhost → `:8081` → 进程
cwd → access_log）才足以证明不是串站。只看响应体不够：两边 `/healthz/ready` 都是一模一样的
`{"db":"up","status":"ok"}`。

- `wecard` 启动日志无 `[MIGRATE][FATAL]`，RDS 备份任务首次产出后 R3 不报；
  两站告警日志互不串（`STATE_DIR` 分开）。
- **跨站隔离抽查**：在 weichuan 建一条测试员工，wecard 后台看不到；在 wecard 上传一张图，
  weichuan 的 `/uploads/` 取不到。任一条不成立就别发布。
- 直连源站 IP + 对应 Host 返回 403 只适用于已接 EO 的 weichuan；**wecard 阶段 A 直连时这条
  必须不成立**，否则证书/反代配置错了。阶段 B 接入 EO 后才按同一条验收。

## 七、明确的待决策项（不是「默认就好」）

- HSTS：`weichuan` 的 nginx 仍未写 HSTS（CF 时代随 NS 迁走已消失，见
  `deploy/baota/security-headers.snippet.conf:118`）；`wecard` 阶段 A 已按
  [dns-migration-edgeone.md §九](dns-migration-edgeone.md) 开启 `max-age=31536000`
  且**未开** `includeSubDomains`。要给 weichuan 恢复同样策略需在 nginx 显式加，别顺手
  加 `includeSubDomains`/`preload`。
- EdgeOne 免费版无法用官方回源 IP 段做源站防护，已接 EO 的站点靠 `EO-Connecting-IP`
  存在性 403 缓解，头可伪造；阶段 B 把 wecard 接入 EO 时同样要接受这个取舍，
  正式站若要求更强隔离需评估付费套餐或回源双向认证。
- 其他子域（app / faka / km / 主域 / m / ylb）仍直连源站；是否接 EdgeOne 属独立决策，
  不要顺手把 weichuan 的防直连规则套过去。
