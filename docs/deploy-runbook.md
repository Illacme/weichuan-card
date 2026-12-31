# 生产上线 Runbook（从零到发布）

> 适用场景：首次部署到生产服务器。联调 / 日常开发见《部署与联调.md》，本文只讲生产路径。  
> **没有 Docker，或想先跑起来测试？** 直接看下方「无 Docker 部署」一节（四条路径，A 路径十分钟可跑通；小体量上线可用 D 路径的 SQLite 单机方案，免装数据库）；就绪后再按第 0 节起的 Docker 主流程上生产。  
> 预计耗时：服务器与域名就绪后 1–2 小时（不含微信审核等待）。  
> **还没定数据库？** 先看[数据库选型建议](database-selection.md)：正式生产推荐 MySQL 8，
> 单机小体量默认 SQLite（路径 D），已有 PG 体系走路径 E。本文只讲怎么装。
>
> **当前网络基线（2026-12-12 起）**：DNSPod + EdgeOne，Cloudflare 已退役；本文 §5.1～§5.6
> 中 CF 相关内容均为历史/回滚参考，现行判据在 [§5.0](#50-当前网络基线dnspod--edgeone2026-12-12-起先读这一节)。
> 一台机上同时部署「测试站 weichuan + 正式站 wecard（RDS）」见[双站部署矩阵](deploy-two-sites.md)。

## 无 Docker 部署（先测试 / 无 Docker 环境）

本项目不依赖 Docker 也能完整运行：后端 `cmd/devserver` 用纯 Go SQLite（免 cgo、免 MySQL），前端 vite dev server 自带 `/api` 代理。  
前置：**Go ≥ 1.26**（`go.mod` 要求，`go version` 确认）+ **Node ≥ 20**。

### A. 先跑起来测（同机，约 10 分钟）

```bash
# 终端 1：后端 —— SQLite + 演示数据，不需要 MySQL
cd backend && go run ./cmd/devserver          # 监听 :8080

# 终端 2：PC 管理后台 —— vite 自动把 /api 代理到 8080
cd frontend && npm install && npm run dev     # 打开 http://localhost:5173
```

- 演示账号：超管 `admin/admin123456`；员工手机 `13800000001` / 密码 `demo1234`
- **小程序**：开发者工具导入 `miniprogram/`，`app.ts` 的 `baseUrl` 指向 `http://<电脑局域网IP>:8080`（`urlCheck:false` 已配，http 可直接连）
- **手机看 PC 后台**：同一 WiFi 下开 `http://<电脑IP>:5173`（vite 绑定 `0.0.0.0`）
- **真机测上传**：设 `DEV_UPLOAD_BASE_URL=http://<电脑IP>:8080/uploads` 再启动 devserver——否则返回给端的头像 URL 写死 `127.0.0.1`，手机取不到图（启动日志里的 `upload base url:` 会显示当前生效值）
- 已知限制：SQLite 库在系统临时目录，**重启即丢数据**（每次重新 seed 演示数据）——功能测试无所谓，要持久化走 B/C

### B. 编译二进制 + nginx（贴近生产的运行形态，仍免 MySQL）

> ⚠️ 下面这条 `cmd/devserver` 只为「免 MySQL 快速验证」存在：它每次启动都重建
> 临时 SQLite，**重启即丢全部数据**，不能用于任何需要保留数据的部署。
> 要保留数据请走路径 D（`cmd/server` + `DB_DSN=sqlite://<路径>`，表由启动时
> AutoMigrate 维护）。生产上线一律用 `cmd/server`，不要用 devserver。

```bash
cd backend && go build -o weichuan ./cmd/devserver   # 产出单文件二进制
cd frontend && npm run build                         # 产物在 frontend/dist
```

nginx（即 Docker 版 `frontend/nginx.conf` 的配置，仅把 `backend:8080` 换成 `127.0.0.1:8080`、root 指向 dist）：

```nginx
server {
    listen 80;
    root /path/to/weichuan-card/frontend/dist;
    index index.html;
    client_max_body_size 50m;

    # 必须单列一条：不能让它落到下面的 SPA 兜底。try_files 会把 /healthz/ready
    # 回退成 index.html 并返回 200，于是后端已死、数据库连不上，这个地址照样 200——
    # alert_check 的 R1/R4、preflight 第 10 节、LB 探针全部永远绿，最该报的故障不报。
    #
    # 用 `^~ /healthz`（结尾不带 /）一条覆盖 /healthz、/healthz/、/healthz/live、
    # /healthz/ready 四个路径。写成 `^~ /healthz/` 会触发 nginx 的目录语义
    # （auto_redirect 把 /healthz 301 到 /healthz/），与后端 RedirectTrailingSlash
    # 互踢成死循环；proxy_pass 也必须不带路径，否则前缀替换会改写上游 URI。
    location ^~ /healthz {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_connect_timeout 3s;
        proxy_read_timeout 5s;
    }

    location / { try_files $uri $uri/ /index.html; }

    # 后台上传小程序代码：同步执行、分钟级（编译 + 传代码都在这一次请求里跑完）。
    # 不单列的话它落到下面 60s 的 /api/，会在上传途中先返回 504——而代码可能
    # 已经传到微信了：前端看到失败、后台没有 draft 记录，运营再点一次就撞上
    # 「版本号已占用」。正则 location 优先于前缀 location，故这里单独放宽。
    # （只有真的用「上传代码」那条路才需要；仅走 CI 上传可删掉这段。）
    location ~ ^/api/admin/companies/[0-9]+/releases/upload$ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        # 覆盖而非追加（$proxy_add_x_forwarded_for）：追加会把客户端自带的伪造值
        # 留在链左侧，后端「跳过可信代理取第一个不可信地址」时正好取到它——
        # 登录限流遂可被绕过（等效于超管口令可无限爆破）。详见 frontend/nginx.conf。
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 60s;
    }

    location /uploads/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
    }
}
```

> 若这一层前面还有 CDN / 公网 LB：请用 `set_real_ip_from <CDN网段>; real_ip_header
> X-Forwarded-For; real_ip_recursive on;` 让 `$remote_addr` 变成真实客户端 IP，
> 上面两行不用改。**切勿 `set_real_ip_from 0.0.0.0/0`**——那等于让客户端自己决定
> 他是谁，限流又回到可以随便换桶的状态。

### 排障：刷新或直接访问 `/login`、`/companies` 等页面返回 nginx 404

**现象**：登录后站内跳转一切正常；但「刷新页面」或在地址栏直接输入某个路由（如 `/login`、`/companies`、`/langhui`）就得到 nginx 的 `404 Not Found`。

**原因**：Vue 用 history 路由，这些路径在服务端并没有对应文件。线上宝塔站点**漏了 SPA 兜底** `location / { try_files $uri $uri/ /index.html; }`——站内跳转是浏览器端路由（不发 HTTP 请求），所以看不出问题；刷新/直连才会真正向 nginx 要 `/login` 这个文件，找不到就是 404。用 `curl` 一眼可辨：

```bash
curl -sI https://<域名>/ | head -1          # 200  → root/index 正常
curl -sI https://<域名>/login | head -1     # 404  → 缺兜底（本条就是）
```

若 `/` 也是 404，则先查 `root` 是否指向 `dist`（里面必须有 `index.html`）、以及 `index index.html;` 是否生效。

**修复**：在宝塔「网站 → 站点 → 配置文件」的 `server { }` 内，把下面这段放在 `/api/`、`/uploads/`、`^~ /healthz` 三条 location **之后**：

```nginx
location / { try_files $uri $uri/ /index.html; }
```

保存后 `nginx -t && nginx -s reload`（或面板「重载配置」）。前面若有 Cloudflare/其它 CDN：这类 HTML 响应通常是 `cf-cache-status: DYNAMIC`（不缓存），改完即时生效；若曾缓存过 404，清一下对应 URL 缓存即可。

> 顺序不能反：`^~ /healthz` 必须**单列且结尾不带斜杠**，否则会被 `try_files` 兜成 `index.html` 恒返回 200——后端进程已死、数据库连不上，这个探针照样绿，监控静默失效（见上方注释）。

后端常驻，二选一：

```bash
nohup /path/to/weichuan-card/backend/weichuan > /var/log/weichuan.log 2>&1 &   # 最简
```

```ini
# /etc/systemd/system/weichuan.service（推荐：崩溃自拉起、开机自启）
[Unit]
Description=weichuan backend (dev mode)
After=network.target

[Service]
WorkingDirectory=/path/to/weichuan-card/backend
Environment=DEV_UPLOAD_BASE_URL=http://192.168.1.10:8080/uploads
ExecStart=/path/to/weichuan-card/backend/weichuan
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now weichuan
```

- 数据持久化同 A（临时库重启丢）；要真持久化用路径 C。日后如需 devserver 持久库，可加 `DEV_DB_PATH` 环境变量（当前未实现）。
- `DEV_UPLOAD_BASE_URL` 设为局域网 IP 后，内网同事 / 真机的上传与头像均正常。

### C. 完整生产（MySQL 原生 + systemd + HTTPS，不用 Docker）

1. 安装 MySQL 8.0（`apt install mysql-server` 或 yum），建库 `weichuan`，手动应用迁移（命令见第 4 节，与 Docker 无关完全适用）。
2. `go build -o weichuan-server ./cmd/server`，环境变量：`DB_DSN` / `JWT_KEY` / `ADMIN_USER` / `ADMIN_PASS` / `UPLOAD_BASE_URL` / `COOKIE_SECURE=true`；开启本地镜像再加 `MIRROR_DIR`（**必须与 `UPLOAD_DIR` 分开**，见 §9）。  
   **`UPLOAD_BASE_URL` 填对外访问基址，不是 S3 端点**：七牛 S3 兼容端点写入的对象会落在 `<S3 空间名>/` 目录下（控制台里是 `aitel/xxx.mp4`），基址必须带同一层（`https://<CDN域名>/aitel`），只填裸域名会拼出 404 的播放地址。自测：对同一个已上传对象分别 `curl -I http://<CDN域名>/<对象名>` 和 `curl -I http://<CDN域名>/aitel/<对象名>`，哪个 200 就按哪个填；同时确认该 CDN 域名已启用 HTTPS（未启用时 `https://` 返回 `403` + `X-Error-Info: httpsDisabled`，小程序里表现为视频黑屏 00:00）。**改完重启只影响新上传**，已入库的完整 URL 要重新上传或改库记录。详见 `backend/README.md` 存储章节。
   **更省事的替代**：`DB_DSN` / `JWT_KEY` / `ADMIN_PASS` 全留空，首次访问走安装向导（§2.2，二进制路径的前置与坑都在那里）。
3. systemd 常驻（unit 同 B，`ExecStart` 换二进制、补 `Environment=` 行）。
4. nginx 反代（同 B）+ HTTPS：前置 Caddy 自动证书（配置见第 5 节）。
5. **MySQL parity 验证照常执行（第 6 节）**——与是否用 Docker 无关，生产用 MySQL 就必须跑。

### D. SQLite 单机生产（免装数据库，但**真持久化**）

`cmd/server` 按 `DB_DSN` 形态自动选驱动：默认 MySQL，写成下面任意一种即走 SQLite——  
**同一个二进制，不用换包**：

```bash
DB_DSN=sqlite:///var/lib/weichuan/weichuan.db
DB_DSN=file:/var/lib/weichuan/weichuan.db      # 等价的 URI 写法
DB_DSN=/var/lib/weichuan/weichuan.db           # 裸路径兜底（仅认 .db/.sqlite/.sqlite3 结尾）
```

### E. PostgreSQL 生产（自建 / 国产化环境）

同样只靠 `DB_DSN` 形态切换，无需换二进制。两种写法都认：

```bash
DB_DSN=postgres://user:pass@127.0.0.1:5432/weichuan?sslmode=disable
DB_DSN='host=127.0.0.1 port=5432 user=postgres password=pass dbname=weichuan sslmode=disable'
```

- **建库**：PG 不提供向导里的「自动创建数据库」，请先用 `CREATE DATABASE weichuan;` 建好。
- **SSL / 云端托管**：本机 / 内网实例保持 `sslmode=disable`；腾讯云 CloudBase 等托管实例
  通常要求 TLS，把 DSN 改成 `sslmode=require` 即可，服务端账号需有建表权限（不要用 RLS
  下的 `anon` / `authenticated` 角色跑后端）。安装向导 PG 分支提供同样的四档选择。
- **建表**：启动服务时按模型 AutoMigrate（PG 不认 MySQL 方言的 `migrations/*.sql`），
  日志首行会打印 `database driver=postgres`；`server migrate` 对 PG 无需手工执行。
- **备份**：`DB_DRIVER=postgres scripts/backup.sh`（容器内 `pg_dump -Fc` 在线一致性快照，
  与文件/密钥三件套共用一套轮转）；`server backup` 只做 SQLite 的 VACUUM INTO，
  传 PG DSN 会明确拒绝并给出正确工具。PG 恢复用 `pg_restore`（自定义格式归档）。
- **恢复与演练**：`scripts/restore.sh <备份>.dump.gz`（自动备份当前库 + `pg_restore --clean
  --if-exists --no-owner` + 表数校验）；`scripts/restore_drill.sh <备份>.dump.gz` 建临时库
  导入后对比表清单、报告核心表行数并删库，不碰生产。PG 没有 SQLite 的 `integrity_check`，
  演练判据是「`pg_restore` 成功 + 表清单覆盖生产」。
- **上线前**：与 MySQL 一样跑三方 parity（§6），确认 `TestAPIFlowPostgres` /
  `TestBumpPostgres` / `TestOpenPostgres` / `TestInstallPostgresEndToEnd` 真 PASS，而不是 SKIP。
  最后一项是真连 PG 跑安装向导全流程（预建空库 → 连接测试 → AutoMigrate → 种子超管 → 落配置），
  不是只拼 DSN 的单测。

下方命令块是 SQLite 路径的示例；PG 部署只需把 `DB_DSN` 换成上面的 PG 写法
（其余 `JWT_KEY` / `UPLOAD_DIR` / `TZ` 等完全相同），最后一行日志会打印 `database driver=postgres`。

```bash
cd backend && go build -o weichuan-server ./cmd/server
sudo mkdir -p /var/lib/weichuan /var/lib/weichuan/uploads /var/lib/weichuan/mirror
export DB_DSN=sqlite:///var/lib/weichuan/weichuan.db
export JWT_KEY=$(openssl rand -base64 32)     # 上线前必改
export ADMIN_PASS=$(openssl rand -base64 12)  # 上线前必改
export UPLOAD_DIR=/var/lib/weichuan/uploads
# 本地镜像备份落点：必须与 UPLOAD_DIR 分离。/uploads 是免鉴权静态服务，
# 私有桶对象回拉到它下面就等于公开可读。不开启镜像可以留空。
export MIRROR_DIR=/var/lib/weichuan/mirror
export COOKIE_SECURE=true
export TZ=Asia/Shanghai                        # 统计按服务端本地日期落库，见下方说明
./weichuan-server                              # 日志首行会打印 database driver=sqlite
```

> **TZ 与「今日」口径**：埋点的 `stat_date` 由服务端 `time.Now()` 按**本地时区**写日期。
> 不设 `TZ` 时 Go 读不到系统时区数据库就**静默按 UTC**——表现是北京时间每天
> 00:00–08:00 产生的访问落到前一天的桶里，数字悄悄错位且无人察觉（不报错）。
> 故：Docker 部署 compose 已默认 `TZ=Asia/Shanghai`（运行镜像装了 tzdata）；
> 原生部署（路径 C/D）请在 systemd unit 或环境里显式设 `TZ`，并把系统时区配对。
> 管理后台的日期筛选按浏览器本地日期取「今天」，两边同处东八区时一致；
> 跨时区运营以各自本地日期为准。

与路径 A/B 的 devserver 区别：devserver 用**临时库 + 强制 seed 演示数据 + 写死 JWT 密钥**，  
只能测功能；本路径是**真正的生产入口**，数据持久、走 `InsecureGates` 安全门槛。

建表无需手工执行 `migrations/*.sql`（那是 MySQL 方言，`ENGINE=InnoDB` / `AUTO_INCREMENT` /  
反引号 SQLite 都不认）：SQLite 下服务启动时按模型 `AutoMigrate` 自动建表，  
`sys_setting` 由 `setting.Init` 自建。启动时会自动补三项必需 pragma：

| pragma         | 值      | 不设会怎样                                    |
| -------------- | ------ | ---------------------------------------- |
| `journal_mode` | `WAL`  | 一次写挡住所有读，名片页与后台并发时大面积卡顿                  |
| `busy_timeout` | `5000` | 并发写直接报 `database is locked`（SQLite 是单写者） |
| `foreign_keys` | `1`    | SQLite 默认**关闭**外键约束，配了等于没配               |

想覆盖默认值就在 DSN 里显式写同名 pragma，例如  
`sqlite:///var/lib/weichuan/weichuan.db?_pragma=busy_timeout(15000)`——  
只覆盖你写的那一项，其余仍取默认值。

**边界（上生产前请确认都能接受）**：

- **单机单进程**。SQLite 不支持多副本 / 多实例同时写同一个库文件。要横向扩展就回 MySQL（路径 C）。
- **库文件必须在本地磁盘**。NFS / SMB 等网络文件系统上 SQLite 的文件锁不可靠，会静默损坏数据。
- **备份用 `VACUUM INTO`，不要 `cp`**。WAL 模式下裸拷贝可能拿到残缺快照：
  ```bash
  sqlite3 /var/lib/weichuan/weichuan.db "VACUUM INTO '/backup/weichuan-$(date +%F).db'"
  ```
  没有 `sqlite3` 客户端时，可用后端自带驱动跑一次性 Go 脚本，或直接停服后拷贝（简单但会中断）。
- **不需要跑第 6 节的 MySQL parity 验证**（那是 MySQL 生产路的检查项）。
- `db_dsn` 是系统设置里的**只读项**：改错会连不上库、把「改回来的入口」一起弄丢，  
  所以库路径只能在启动时定好（环境变量 `DB_DSN`，或安装向导写入的配置文件
  `data/runtime.env`；优先级 环境变量 > 配置文件 > 内置缺省），改完重启才生效。

### 五条路径对比

|            | A 先跑起来                    | B 二进制 + nginx | C 完整生产                 | D SQLite 单机  | E PostgreSQL 生产 |
| ---------- | ------------------------- | ------------- | ---------------------- | ------------ | ---------------- |
| 数据库        | 无（devserver 临时 SQLite）    | 同 A           | MySQL（原生安装）            | SQLite（本地文件） | PostgreSQL（自建 / 国产化） |
| 数据持久       | 重启丢                       | 重启丢           | 持久                     | **持久**       | 持久 |
| 真机 / 内网上传  | ✅ 设 `DEV_UPLOAD_BASE_URL` | ✅ 同 A         | ✅ `UPLOAD_BASE_URL` 可配 | ✅ 同 C        | ✅ 同 C |
| HTTPS      | 无                         | 无（可加 Caddy）   | ✅                      | ✅ 同 C        | ✅ 同 C |
| 多副本 / 横向扩展 | —                         | —             | ✅                      | ❌ 单机单进程      | ✅ |
| 适合         | 功能测试 / 演示                 | 内网部署 / 给同事看   | 上线（标准）                 | 上线（小体量免运维）   | 上线（已有 PG 基建） |

## 0. 前置条件

| 项      | 要求                         | 说明                                                                                    |
| ------ | -------------------------- | ------------------------------------------------------------------------------------- |
| 服务器    | Linux x86_64，2C4G+，磁盘 40G+ | 默认形态 backend + frontend 两容器（选 SQLite）；MySQL 形态（`--profile mysql`）三容器。名片类应用流量小，2C4G 足够 |
| Docker | Docker 24+ 与 compose 插件    | `docker compose version` 验证                                                           |
| 域名     | **已 ICP 备案**，A 记录指向服务器     | 微信小程序合法域名的硬性要求，未备案域名配不了                                                               |
| 小程序备案 | ✅ **已通过**（用户 2026-11-10 确认）；主体已在工信部完成「小程序备案」（微信公众平台 → 小程序管理 → 备案），备案号需公示在关于页 | 与域名 ICP 备案**相互独立**的强制要求（2024 年起）：只备了域名、没备小程序，提审会在最后一步被驳回、无法上线对外提供服务。**换主体 / 新开小程序须重新备案**，审核周期通常数日、材料不齐会退回重走，那时它又会成为最长串行项 |
| 端口     | 80 / 443 对外                | 只有 frontend 的 8080（→80）该对外。mysql 的 3306 与 backend 的 8090 在 compose 里**已绑 127.0.0.1**：docker 端口映射会把所有外部来源 NAT 成桥接网关，而网关落在后端的可信反代网段里——端口一旦对外，谁都能自带伪造的 `X-Forwarded-For` 绕过登录限流。不需要直连调试就把这两行删掉 |
| 微信     | 正式 AppID（提审阶段必须）           | 联调期可用测试号；`channel-video` 视频号渲染还需绑定视频号                                                 |
| 隐私保护指引 | 已在微信公众平台配置《小程序用户隐私保护指引》并声明用到的隐私类型 | **平台侧未声明的隐私类型会直接禁用对应接口**（`errno: 112`），代码再对也调不通。需声明：收集你的昵称、头像；收集你选中的照片或视频信息；使用你的相册（仅写入）权限；读取你的剪切板；使用你的通讯录（仅写入）权限；以及 openid 所属的「用户标识信息」。小程序代码侧已开启 `__usePrivacyCheck__` 并接入自绘授权弹窗，声明项须与代码实际调用一致 |
| 授权公钥 | 私有 / 独立部署需注入发行方自己的 Ed25519 公钥（环境变量 `LICENSE_PUB`） | 在**签发环境**跑 `scripts/license_setup.sh` 一键生成密钥对并把公钥写进 `data/runtime.env` 的 `LICENSE_PUB`（私钥落盘 `license-private.key`，0600）；手工做法是 `license keygen` 后自行填。**私钥只留在签发环境**。仓库内嵌的那把是占位演示密钥（配对私钥公开），私有部署带着它会**拒绝启动**。集中 / 平台模式不验本地许可证，不受此限 |

## 1. 获取代码与配置

```bash
git clone git@github.com:Illacme/weichuan-card.git
cd weichuan-card
cp .env.example .env
```

生成强随机值（**不要用默认值**，启动时的 `[SECURITY]` 告警必须全部消除）：

```bash
openssl rand -base64 48   # → JWT_KEY
openssl rand -base64 24   # → MYSQL_ROOT_PASSWORD（仅 --profile mysql 形态需要）
openssl rand -base64 12   # → ADMIN_PASS（或自定义强口令）
```

> 走 **§2.1 安装向导**的话：`JWT_KEY` 与初始超管口令由向导现场随机生成并写进配置文件，这两行可以跳过；  
> `MYSQL_ROOT_PASSWORD` 只有 **MySQL 形态**（`docker compose --profile mysql up`）才必须自己给，  
> 默认的 SQLite 形态连这个都不用填。

编辑 `.env`：`COOKIE_SECURE=true`（HTTPS 生产必须，见第 5 节）是唯一无条件必改项；  
`JWT_KEY` / `ADMIN_PASS` 不给就由向导生成；`MYSQL_ROOT_PASSWORD` 仅 MySQL 形态必填。  
可选按需：`WX_APPID/WX_APPSECRET`（小程序码）、`MINIO_*`/`OSS_*`（对象存储）、`METRICS_ENABLED=1`。

> **三处「忘了改就出事」的项，已由代码强制把关**（不是靠人记住）：
>
> 1. `MYSQL_ROOT_PASSWORD` 在 `docker-compose.yml` 里是**必填变量**（仅 MySQL 形态），  
>    只在你显式启用 MySQL 形态（`docker compose --profile mysql up`）时才校验——  
>    未设置则 mysql 容器启动即报错退出（日志有明确提示）、不会带默认值悄悄启动，  
>    backend/frontend 属默认形态照常运行；默认 SQLite 形态不起 mysql，完全不碰这个变量；  
>    `DB_DSN` / `JWT_KEY` / `ADMIN_PASS` 则刻意放宽为**可选**——留空即进入安装向导，  
>    由向导现场生成强随机值并写进 `/app/data/runtime.env`（见 §2.1），  
>    这样「忘记生成密钥」这件事从根上不存在；
> 2. 后端 `cmd/server` 启动时若检测到 `JWT_KEY` 仍是缺省值 `change-me`（或长度 < 16）、  
>    或 `ADMIN_PASS` 仍是内置缺省口令，会**拒绝启动**并打印 `[SECURITY][FATAL]`  
>    （这两个默认值连同演示账号写进了公开文档，等于已知凭据）；  
>    本地联调确需放行加 `ALLOW_INSECURE=1`，**切勿用于生产**；
> 3. 部署前可先跑一遍静态自检（服务不必先启动），它会逐项列出还差什么：
>    ```bash
>    scripts/preflight.sh                 # 有 FAIL 则退出码 1
>    PREFLIGHT_STRICT=1 scripts/preflight.sh   # WARN 也算失败（接发布流水线用）
>    ```

### 小程序端必改（容易漏，且只影响真机）

`miniprogram/utils/config.ts` 的 `DEFAULT_BASE_URL` 是小程序**首次**拉配置用的引导种子：
空着或连不通，就永远拿不到后台下发的正确基址（后台配置只有在种子能连通一次之后才生效），
届时只能重新打包提审。

本仓库是已上线部署仓，`DEFAULT_BASE_URL` **已预填生产域名**
`https://weichuan.ziyuanxingqiu.cn`——首次冷启动即可连后端，无需再改代码即可发出首个请求；
之后正式基址由后台「系统设置 → 小程序 → 小程序接口地址」（`miniprogram_base_url`）下发覆盖。
若换域名，改这一处（或后台下发）并重新打包小程序即可。

- 生产：种子已预填 `https://weichuan.ziyuanxingqiu.cn`；如需换域名改这一处后重新打包
- 真机联调：可临时把种子改回电脑局域网 IP（如 `http://192.168.1.20:8080`），跑 preflight 时加
  `PREFLIGHT_ALLOW_PRIVATE=1`，**别把这段改动提交**
- 守卫：`scripts/preflight.sh` 第 3 节对「`127.0.0.1` / 私有网段 / 明文 http」直接判 FAIL；
  `miniprogram/tests/config.spec.ts`（内网 IP / 非 https 明文即红）是第二道闸

`preflight.sh` 第 3 项会检查这一处；未改时判 FAIL。

## 2. 启动

compose 提供两种内置形态任选其一（数据库引擎进了安装向导还能再改）；
PostgreSQL 生产不走 compose profile，按 §2.E 自备实例 + `DB_DSN` 切换：

```bash
# 形态一：零依赖起步（默认）——只起 backend + frontend，向导里选 SQLite，不需要任何口令
docker compose up -d --build
docker compose ps        # backend / frontend 两服务；没有 mysql 是正常的

# 形态二：生产 MySQL——额外起 mysql 容器（MYSQL_ROOT_PASSWORD 必填，见第 1 节；
# --profile 是顶层标志，必须放在 up 之前）
docker compose --profile mysql up -d --build
docker compose ps        # mysql / backend / frontend 三服务均 healthy
```

MySQL 形态首启时（`mysql_data` 卷为空），mysql 容器自动按序执行 `backend/migrations/` 下**全部**
`.sql`（0001–0019）建表 + 种子。安装向导在 MySQL 分支也会按序应用同一批迁移（幂等：已应用过的
语句按 Duplicate column / already exists / Duplicate key name / Duplicate entry 忽略），
因此卷被预建、initdb 未执行的场景照样装得上。  
backend 刻意**不**依赖 mysql 的 healthy 状态：安装模式下它根本不连库，连不连得上由安装向导  
在「装」的那一步决定；硬绑 `service_healthy` 反而会让纯 SQLite 部署（mysql 不启）时  
backend 永远起不来。MySQL 形态装完自重启时，mysql 早已就绪。

> **2026-10-21 表名对齐修复（只影响 2026-10-21 之前初始化过的 MySQL 库）**：  
> migrations 建的表名原为单数（`employee` / `admin` / `company_info`…），而业务代码（gorm 模型）
> 用的是复数（`employees` / `admins` / `company_infos`…）——旧版 MySQL 形态下 migrations 建的表
> 根本没有业务使用，且安装向导会另建一套复数空表，系统是残的（`sys_setting` 还会直接报
> Error 1091 装不上）。现已把 migrations 全部改为复数表名，并有守门测试
> （`internal/model/migrations_guard_test.go`）永久钉住两边一致。  
> **存量旧库处理**：那种库从未真正跑起来过（无业务数据），建议 `docker compose down -v` 删卷
> 重建；确要保留卷则手动改名：`RENAME TABLE employee TO employees, admin TO admins, ...`
> （清单见 migrations 各文件），并补执行 0019。

> **backend 镜像自带 migrations（2026-10-21 修）**：运行镜像把 `migrations/` 拷到
> `/app/migrations`（与二进制同级），安装向导的 MySQL 分支直接按序应用——曾因镜像只含
> 二进制、`runtime.Caller` 在容器里只返回编译期 `/src` 路径，MySQL 安装报
> 「读取 migrations 目录失败」。自建镜像/改布局时可用环境变量
> `WEICHUAN_MIGRATIONS_DIR` 显式指定目录（候选顺序：该变量 → 可执行同级
> `migrations/` → 源码树路径 → CWD 下 `migrations/`）。

## 2.1 首次访问：安装向导（推荐路径）

`.env` 里 `DB_DSN` / `JWT_KEY` / `ADMIN_PASS` 全部留空时（`MYSQL_ROOT_PASSWORD` 按形态给：  
SQLite 形态不用给，MySQL 形态必须给），服务起来会进入「未配置模式」：  
浏览器打开 `http://<服务器IP>:8080`（nginx 发布端口）会直接落到安装页，  
不用再回头改 `.env`、也不用记环境变量名。

页面三步：

1. **选数据库**：MySQL / SQLite / PostgreSQL 三种都支持，前两种与启动时的 compose 形态对应即可（向导里也能改）。<br>
   MySQL 形态（`--profile mysql`）下会检测到编排环境并预填  
   主机 `mysql` / 端口 `3306` / 用户 `root` / 库名 `weichuan`，  
   口令仍需自己填 `.env` 里的 `MYSQL_ROOT_PASSWORD`（响应与日志都不回显口令）；<br>
   MySQL 也可选 **SSL 模式**：本机 / 内网用默认 `disable`；RDS 等云数据库要求加密时选
   `require`（驱动 `tls=skip-verify`，只加密不校验证书）；要校验证书链用 `verify-ca`、
   连主机名一起校验用 `verify-full`，后两档需另填服务进程可读的 CA 根证书路径。<br>
   SQLite 形态下直接选 SQLite，库文件落在 `/app/data`（`data_data` 卷持久化）；<br>
   PG 形态需先在目标实例上 `CREATE DATABASE`，向导不提供「自动创建数据库」（与 MySQL 不同）；<br>
   PG 还可选择 **SSL 模式**：本地 / 内网用默认 `disable`；云端托管实例（如腾讯云 CloudBase PG）
   选 `require`；`verify-ca` / `verify-full` 需另填服务进程可见的 CA 根证书路径（校验 CA /
   校验 CA + 域名）。不用向导时可在 `DB_DSN` 里直接写 `sslmode=require`；
2. **填管理员账号**：用户名 + 口令（≥8 位，两次一致）。JWT 密钥留空由服务端随机生成；  
   勾选「Cookie 强制 HTTPS」后才写 `COOKIE_SECURE=true`；
3. **初始数据（默认不装任何数据）**：不勾选 = 装完是一个**干净的空系统**——没有企业、  
   没有业绩分类、没有员工，由平台超管登录后先在「企业管理」新建企业，再逐步录入内容。  
   勾选「装载演示企业数据」则写入一整套朗汇机电样板（企业信息 + 8 个业绩分类 +  
   10 个项目案例 + 4 项服务 + 27 张配套占位图），并额外生成 2 个演示登录账号；  
   **口令只在安装完成页显示一次**（库里存哈希），离开页面就找不回来了。  
   演示数据与本地开发环境（`go run ./cmd/devserver`）用的是同一个包 `internal/demoseed`；
4. **测试连接 → 开始安装**：连通性通过后确认一次即执行。

安装动作（服务端一次做完，任何一步失败都不会留下半配置）：

| 步骤     | MySQL                                                                          | SQLite         | PostgreSQL |
| ------ | ------------------------------------------------------------------------------ | -------------- | ---------- |
| 建库     | 勾选「自动创建」时 `CREATE DATABASE IF NOT EXISTS`（utf8mb4）                             | 目录自动创建         | 需预先建好，向导不代劳 |
| 建表     | 按 `migrations/*.sql` 顺序应用（幂等：Duplicate column/already exists 忽略）              | 按模型 `AutoMigrate` | 按模型 `AutoMigrate` |
| 初始数据   | `sys_setting` 缺省值 + 初始超管（bcrypt 哈希）+ 签发 `PII_ENC_KEY`；演示数据仅在勾选时写入                 | 同              | 同 |
| 落配置    | 写入 `CONFIG_FILE`（compose 里是 `/app/data/runtime.env`），权限 0600、临时文件 + rename 原子写 | 同              | 同 |
| 生效     | `syscall.Exec` 原地自重启（Linux）；Windows / 手动托管时提示人工重启                              | 同              | 同 |

> **`PII_ENC_KEY` 为什么排在「写演示数据」之前**：员工的手机号盲索引是用当时的密钥算的，
> 先写数据后换钥 = 这条记录再也查不到（小程序登录报「账号不存在」），且报错与密钥毫无关联。
> 顺序不可调换，`install_test.go` 的 `TestInstallWithDemoData` 钉住了它。

> **迁移里没有业务种子数据**（`migrations/0001` 曾硬插 7 条业绩分类、`0011` 曾硬插朗汇企业，
> 都已摘除）。守卫用例 `TestMigrationsCarryNoBusinessData` 会拦住任何 `INSERT` 回退。
> 已上线的库不受影响：迁移按文件名记账（`schema_migrations`），不会重放。

装完页面自动轮询 `/api/setup/status`，一旦 `configured=true` 就倒计时跳转登录页。

> **边界与安全**（这几条是刻意的，改动前先看测试 `backend/internal/setup/install_test.go`）：
>
> - 只有在「`DB_DSN` 未提供」时才有安装入口；装完进程内一次性锁生效，  
>   正常模式连写接口都不挂（`/setup` 只返回 302 回首页），不存在「重放安装页重置系统」；
> - `admins` 表已有数据的库直接拒绝安装（不会接管在用系统）；
> - 写接口带同源检查（Origin/Referer 与 Host 比对），挡跨站 CSRF 与 DNS rebinding；
> - 响应与日志一律掩码，口令与完整 DSN 不落明文；
> - 配置写进**配置文件**而非环境变量。完整取值链只有一条：
>   **界面设置 > 环境变量 > 配置文件 > 内置缺省**——界面上留空的项才继续往下找，
>   且只有登记了环境变量名的项才会去找环境变量 / 配置文件（详见 README「取值优先级」）。
>   已在 `.env` 里显式给过值的老部署行为完全不变。

排查：装完却没跳登录页 → 先看 `docker compose logs backend | grep SETUP`；  
容器里自重启失败（非 Linux、或进程被托管）→ 手动 `docker compose restart backend`，  
页面会提示「重新检测」。想重新走一次向导：停服务后删掉 `data_data` 卷  
（`docker compose down -v` 会连 MySQL / uploads 一起删，别在已上线环境用）。

## 2.2 二进制 / 宝塔部署的安装向导（§2.1 同一套代码，前置不同）

**向导不是 Docker 专属**：`DB_DSN` 留空（环境变量与配置文件都没有）时，
`cmd/server` 首次访问同样落安装页——朗汇机电线上（宝塔 + Go 二进制）就是这么装的。
§C/§D 里「手动设环境变量」的路线仍然可用，二选一即可，**别两边混写**
（取值优先级 界面 > 环境变量 > 配置文件，混用只会在排障时多一层迷惑）。

二进制路径的四个前置（Docker 里 compose 已替你做好，裸机要自己确认）：

| 前置 | 不满足的表现 |
| --- | --- |
| `DB_DSN` 留空（`.env`/环境变量/配置文件三处都没有） | 给了值就不进向导，直接按该 DSN 连库 |
| `CONFIG_FILE` 所在目录可写（缺省 `./data/runtime.env`，**相对 WorkingDirectory**） | 装到最后一步报「写入配置文件失败」——库已建好、超管已存在，要按报错提示手工补配置文件（见下方「不可重试」） |
| `UPLOAD_DIR` 可写（勾选演示数据时） | 演示图片素材写不进去——**只降级为告警**，安装仍成功，后台补传即可 |
| systemd unit 必须设 `WorkingDirectory` | 不设的话 runtime.env 会落到服务根目录 `/data/`，与备份口径对不上 |

HTTPS 站点（宝塔 + 证书）**必须勾「Cookie 强制 HTTPS」**：向导会写 `COOKIE_SECURE=true`。
漏勾的表现是「装完能登录，换浏览器 / 走反代后丢登录态」，极难关联到安装页这一步。

**RDS 场景不必跳过向导手写 `DB_DSN`**：MySQL 卡片里同样有四档 SSL（见 §2.1）；
只要求加密选 `require`，要校验证书链选 `verify-ca` / `verify-full` 并填 CA 根证书路径
（路径必须对后端进程可读，宝塔 Go 项目托管要核对工作目录与权限）。
预览里的 `tls=` 值就是真正写进配置文件的取值，装前可直接核对。

装完**立即备份** `data/runtime.env`（0600 那份）：里面同时有 `JWT_KEY`、`ADMIN_PASS`
（初始超管口令）与 `PII_ENC_KEY` 三把密钥——**PII 密钥丢了 = 库里全部敏感信息永远解不开**
（**没有任何 re-key 通道**，业务 PII 一旦换钥即不可解）。业务 PII 解密失败现在会打 `[PII][WARN]`，但不会自愈。

**安装中途失败不可重试**（新鲜库守卫：`admins` 表非空即拒）。这是刻意的——
守卫若改成「清空重装」，重放安装页就成了重置系统漏洞。半配置状态（库已建、
配置文件没写上）的正确处理：按报错信息手工创建配置文件后重启；
演示数据写不全则不算失败，安装照常完成、warnings 里给原因。
以上行为全部有测试钉住（`backend/internal/setup/install_test.go`：
`TestInstallConfigFileWriteFailureNotRetryable` / `TestInstallDemoDataFailureDegradesToWarning` /
`TestInstallKeepsExistingPIIKey`）。

## 3. 首次验证清单（按顺序过一遍）

- [ ] `curl http://127.0.0.1:8090/healthz/ready` → `{"status":"ok","db":"up"}`（8090 是后端直连调试端口；  
  安装模式下这里返回 503 + `"db":"unknown"` 是**正常**的，装完才会变 200）
- [ ] `docker compose logs backend | grep SECURITY` **无输出**（有输出说明密钥还是默认值，回第 1 步）
- [ ] 浏览器开 `http://<服务器IP>:8080`：未配置时先出安装页（§2.1），装完落到登录页；  
  用安装时填的管理员口令（或 `.env` 的 `ADMIN_USER/ADMIN_PASS`）登录 PC 后台，**立即改密码**
- [ ] `docker compose ps` 里 backend 是 healthy（安装期间判据放宽为「进程活着」，装完恢复按 `db` 判）
- [ ] 表结构齐全（MySQL 形态）：`docker exec -i weichuan-mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" weichuan -e "show tables;"` —— 应包含 `revoked_sessions`（0005）等全部迁移产物（复数表名：`employees`/`admins`/`company_infos`…）；SQLite 形态可跳过此项（`AutoMigrate` 自动建表，库在 `data_data` 卷里）
- [ ] `docker compose logs backend | grep MIGRATE`：期望是「已应用 N 个迁移」或「数据库已是最新」，**不能**出现 `[MIGRATE][FATAL]`（详见 §4）
- [ ] 迁移记账表已建立（MySQL 形态）：`SELECT COUNT(*) FROM schema_migrations;`，全新部署应为 **1**（对应顶层唯一的 `0001_init.sql`；`history/` 归档不参与）
- [ ] **传输优化生效**（宝塔部署必查，Docker 部署的 `frontend/nginx.conf` 自带）：
  ```bash
  # 静态资源必须带长缓存 + gzip；拿任一 /assets/ 下的 js 实测
  curl -sI -H 'Accept-Encoding: gzip' https://<域名>/assets/<任一hash文件名>.js \
    | grep -iE 'content-encoding|cache-control'
  # 期望：Content-Encoding: gzip 且 Cache-Control: public, max-age=31536000, immutable
  curl -sI https://<域名>/index.html | grep -i cache-control   # 期望 no-cache
  # 安全头：宝塔默认配置里一个都没有，必须确认这四行都在
  curl -sI https://<域名>/index.html | grep -iE 'x-content-type-options|x-frame-options|referrer-policy|x-robots-tag'
  ```
  安全头的**可粘贴片段**在 `deploy/baota/security-headers.snippet.conf`（每个带 `add_header` 的
  location 都要重复声明整组，一处都别漏，尤其 `location = /index.html` 与 `location ~* ^/assets/`
  ——nginx 的 `add_header` 继承陷阱：location 里只要有一个 `add_header`，server 级的整组都不再继承）。
  **判断 gzip 是否生效只能看实测的 `content-encoding`，不能只看面板开关**：gzip 过去
  只由宝塔面板 `性能调整 → gzip` 的全局开关提供（写进 `nginx.conf` 的 `http` 块），站点配置
  里搜不到——2026-11-03 起 `nginx-site.live.conf` 已补**站点级 gzip 兜底段**（对齐参考版）：
  换机器 / 重装面板 / 全局开关被关时本站不再裸奔。全局开着时两者行为一致（同名指令
  重新定义即覆盖），判断依据仍是实测 `content-encoding`。若 HEAD 请求没返回 `content-encoding`
  （部分 CDN 对 HEAD 不压缩），改用 `curl -sS -o /dev/null -D- --compressed <url>` 复测。
  缺长缓存则每次刷新几十个资源都要回源校验——这是「感觉整体很慢」最常见的原因。
- [ ] **全站不可索引**（后台被搜索引擎收录 = 白送一份后台结构图）：
  ```bash
  curl -s https://<域名>/robots.txt | head -3      # 期望 User-agent: * / Disallow: /
  curl -sI https://<域名>/index.html | grep -i x-robots-tag
  # 期望 X-Robots-Tag: noindex, nofollow, noarchive
  curl -s https://<域名>/robots.txt -o /dev/null -w '%{content_type}\n'   # 期望 text/plain
  ```
  `robots.txt` 之前返回的是 `index.html`（`200 text/html`）——那是 SPA 兜底把不存在的路径
  也兜成了壳，`content_type` 是唯一的判据。三道防线与「以后要开官网时怎么放行」见 §5.5。
- [ ] 上传一张图片（公司信息/封面），确认返回 URL 可访问（`uploads_data` 卷已挂载）
- [ ] **零数据核对**：没勾「装载演示企业数据」时，后台「企业管理」应为空、企业内容页**看不到任何分类/案例/服务**。
  接着做一遍「从零起步」：企业管理 → 新建企业（可一并填企业管理员账号）→ 顶栏**选择该企业** →
  录公司信息 / 分类 / 案例 / 服务 → 小程序能打开对应名片。  
  新建企业默认会复制**业绩分类模板**（经典业绩 8 类，只有名称、图标为空、可改名可删）；
  开通时取消勾选则不建任何分类，企业管理员得先自建分类才能录案例。  
  平台超管在**未选企业**时，企业内容 / 数据统计 / 审核管理 / 员工管理会显示「请先选择要管理的企业」空态——
  这是刻意的：这几页一次只能对着某一家企业操作，不选就会被后端兜到 1 号企业或「全部企业」。
- [ ] **小程序落地页核对**：微信「体验版二维码」扫进去应看到**名片墙**（公司抬头 + 全员宫格），
  不是「输入员工编号」的弹窗；点任一同事能进他的名片。想看**某个具体员工**的名片，
  必须扫后台生成的员工小程序码（`scene=staffId=`）或员工转发的名片卡片——见 §3.1。  
  例外：企业若在「企业内容 → 小程序设置 → 访客先看到谁」里把默认入口改成「指定员工的名片」，
  裸启动会直接进那位员工——这是**配置生效**，不是串号。


### 3.1 小程序的三种「入口」及其参数（验收时最常踩的坑）

微信小程序**没有任何办法**让「体验版二维码」带上参数——那是微信的机制，不是本项目的缺陷。
弄错入口，就会得到「扫进去怎么让我输员工编号 / 怎么是别人的名片」这种结论。

| 入口 | 谁生成 | 是否带 `staffId` | 落地页 | 用途 |
|---|---|---|---|---|
| 微信「体验版二维码」/ 直接打开 | 微信后台、开发者工具 | ❌ 不带（裸启动） | **按企业设置**：名片墙（缺省）或指定员工名片 | 验证「小程序能打开、能跑通」 |
| 员工小程序码 | PC 后台「员工管理 → 小程序码」/ 海报页 | ✅ `scene=staffId=<id>` | 该员工的名片 | 验证「某人的名片长什么样」、真实分发 |
| 名片卡片转发 | 员工点右上角转发 / 海报分享 | ✅ `?staffId=<id>` | 该员工的名片 | 真实裂变 |

- 裸启动的落点可在后台**「企业内容 → 小程序设置 → 访客先看到谁」**里改（`company_infos.mp_entry_mode`，
  迁移 0034）：`wall`=名片墙（缺省，升级后行为不变），`staff`=直接进指定员工的名片。
  企业管理员自己能改，不必找平台。同页第二个页签「名片首页样式」管的是**那一页长什么样**
  （板块顺序 / 背景图 / 遮罩）——两项是不同接口、各自保存，菜单合并成一项只是因为它们
  回答同一个问题「客户打开小程序看到什么」。旧路径 `/content/home-layout` 与
  `/content/mp-entry` 仍可访问（重定向到对应页签）。
- 只影响裸启动。员工小程序码与转发卡片**永远**进对应员工的名片，改这个设置不动它们。
- 指定的员工被**停用/删除**时，服务端会把裸启动**回落**到名片墙（不会让访客看到一张
  停用的废页），但**不改配置原值**——员工重新启用后设置自动恢复生效。后台此时会显示
  黄色告警（「指定的员工已停用 / 已不存在」），看到告警就去换人或改回名片墙。
- `GET /api/team` 随列表一起下发 `entry { mode, staffId }`（**生效值**），且**不走 CDN 缓存**：
  改完设置立刻扫码就能验，一旦被缓存就会被误判成「没保存成功」。
- 裸启动落到名片墙是 `app.json` 的 `entryPagePath`（`pages/team/team`）决定的，**不是**
  `pages` 数组第一项——分享链接写死了 `pages/index/index?staffId=`，把首页改成名片墙会
  让所有历史分享链接失效。
- 名片墙的数据来自 `GET /api/team`，**只列启用员工**，只回姓名/职位/头像/编号
  （手机号不在其中，公开接口不能给）。
- 企业信息还没填时名片墙标题回落「微传名片」；企业被停用则显示「该企业暂不可用」。
  三种状态（加载失败 / 企业不可用 / 公司还没人）文案是分开的，看到哪一种就查哪一类问题。

### 3.2 日常发版：前端 dist 怎么传（用脚本，别手拖）

手拖 dist 有个隐蔽的坑：**顺序**。Vite 产物是 `index.html` + 一堆带 hash 的 `assets/`。
如果先把 `index.html` 拖上去，用户会在那几秒里拿到新壳、却找不到还没传完的新资源，
浏览器直接 404 → **白屏**。反过来做（先 assets 后 index.html）任何时刻都是可用组合。

这个顺序靠人记不住，用脚本：

```bash
# 先看要做什么（不动服务器）
./scripts/deploy_frontend.sh -n

# 真发（默认会先校验产物自洽性 → 传 assets → 换壳 → 自检）
# 默认目标已固化在脚本里（DEFAULT_DEPLOY_HOST=root@123.56.154.49），直接跑即可
./scripts/deploy_frontend.sh

# 连构建一起（等价于 npm run build && 上面那条）
./scripts/deploy_frontend.sh --build

# 无人值守：把 ssh 口令交给脚本，全程不再提示输入密码
# ① 推荐：环境变量，口令不进 shell history / ps
DEPLOY_PASSWORD='服务器 root 口令' ./scripts/deploy_frontend.sh --build
# ② 也能写成参数（会留在 shell history / ps，临时用可以，别写进脚本/CI 日志）
./scripts/deploy_frontend.sh --build --password '服务器 root 口令'
# ③ 最稳妥的长期方案仍是免密，之后连口令都不用带
ssh-copy-id root@123.56.154.49

# 升级发版（默认）：远端 migrations/ 清单不完整就在上传前拒绝发版
DEPLOY_PASSWORD='…' ./scripts/deploy_frontend.sh --build

# 全新安装（空库首次部署）：只要求顶层基线，缺 history/ 告警放行
DEPLOY_PASSWORD='…' ./scripts/deploy_frontend.sh --build --fresh-install
```

脚本做了六件手拖做不到的事：

1. **产物自洽性校验**：`index.html` 引用的每个 `/assets/...` 在本地必须存在。
   抓的是「改了代码忘了重新 build 就发版」——壳引用了已被删掉的旧 hash，发上去就是白屏。
   不通过直接退出码 1，一个字节都不传。
2. **目标目录自检**：先看远端 `DEPLOY_PATH` 在不在、里面有没有 `index.html`，
   并把「线上当前壳」和「本地待发壳」两个 hash 并排打出来。路径写错时脚本会在别处
   悄悄建一棵新树、传满 2.6MB，而 nginx 永远不会读它——**这个事故 dry-run 看不出来**
   （dry-run 不碰服务器），只能靠这一步提前拦。目录不存在时会要求输入 `yes` 确认。
3. **迁移清单完整性**（见 §4「二进制部署升级」）：把本版本 `backend/migrations/`
   的**两份文件名清单**——顶层基线 `*.sql` 与 `history/*.sql` 增量——分别与远端
   `migrations/` 的对应目录比一次，缺哪个就把名字列出来，并附上 `rsync` 与
   `./server migrate` 的修复命令。只比顶层会漏掉 0066 这类增量：日志看着
   「清单一致（1 个 .sql）」，远端 `history/` 却整目录没传，旧库启动时找不到新列。
   这是 0035 / 0038 两次线上事故的自动化防线：
   只换产物、漏同步迁移目录时，后端启动会打 `[MIGRATE][FATAL] 部署包不完整`，
   但**迁移失败刻意不终止启动**，故障藏到运行期变成一句「保存失败」。
   - 默认从 `DEPLOY_PATH` 的父目录推导远端 `migrations/`（二进制与迁移目录同级）。
     布局不同就设 `DEPLOY_MIGRATIONS_DIR=/实际/路径/migrations`；
     `DEPLOY_MIGRATIONS_DIR=` 显式置空 = 跳过。
   - **默认按升级发版处理**：「缺文件」「整目录缺失」「远端读不到」三种情况都在上传前
     退出，顶层基线与 `history/` 增量缺任一份都不发。
   - 只有**空库首次部署**（全新安装）才用 `--fresh-install`，等价环境变量
     `DEPLOY_FRESH_INSTALL=1`：只要求顶层 `0001_init.sql`，缺 `history/` 告警放行。
     顶层基线在任何模式下都是硬要求。远端已有数据 / 已有历史壳时**绝不要**用这个开关——
     2026-11-27 那次 `0067_home_config_version.sql` 漏传正是升级按全新安装放过的形态。
   - 「发前端的机器上没有后端源码」「迁移由另一条流水线部署」用 `DEPLOY_MIGRATIONS_DIR=`
     显式跳过，不要用 `--fresh-install` 冒充。
   - 修复命令一律给「整目录同步」，不再用会漏传增量的 `--exclude=history/`。
   - 远端命令失败时**不会**把整批文件全报成缺失（那是假警报），而是单独告警「无法校验」。
   - 只比文件名，不查 `schema_migrations`、也不代替 `./server migrate`：清单齐了但列没加上，
     仍要看启动日志 / 手工跑迁移子命令。
4. **先 assets 后 index.html**（见上）。
5. **不带 `--delete`**：旧 assets 故意留着。除了保证切换窗口安全，也是启用
   §5.3「HTML 边缘缓存」的前提——边缘可能还在发几十秒前的旧壳，旧壳引用的旧 hash
   必须还在。要清理用 `--prune=7`（默认只列出、要输入 `yes` 才删）。
6. **发完自检**：带随机串拉一次线上首页，比对 hash 是否换过来了；再把首页引用的每个
   资源 HEAD 一遍，任何一个不是 200 就报错退出。这两步覆盖了「传错目录」和「白屏」。

> **增量上传**：rsync 用 `-rltz`，未改动的文件按「大小 + mtime」跳过。
> 实测同一个产物第二次发版传输 0 个文件，只有真正变化的 chunk 才上传。
> 注意别把 `-t` 去掉——不带它目标端 mtime 每次都是新的，2.6MB 会全量重传。

> **远端没装 rsync 会自动降级 tar**：宝塔用的 CentOS 最小镜像常常不带 rsync，
> 手跑 rsync 会得到 `bash: rsync: command not found` 或 `rsync error: unexpected end of file`。
> 脚本会先探测，没有就改用 `tar | ssh` 流式传输（全量约 2.6MB，两三秒的事），
> 不需要你先上服务器装任何东西。想恢复增量：`yum install -y rsync`（Debian/Ubuntu 用
> `apt install -y rsync`），装一次就够。也可以 `DEPLOY_TRANSFER=tar|rsync` 强制指定。
> 注意 tar 分支解包时带了 `--no-same-owner`：以 root 解包时 GNU tar 默认会照搬包里的
> uid（macOS 是 501），在服务器上会变成一个不存在的属主。

> **别被 tar 的 xattr 警告吓到**：macOS 的 bsdtar 会把文件扩展属性写进 pax 头，
> 远端 GNU tar 解包时每个文件打一行
> `tar: Ignoring unknown extended header keyword 'LIBARCHIVE.xattr.com.apple.provenance'`
> ——70 个文件就是 70 行，把真正的错误淹掉。脚本会自动加 `--no-xattrs`（先探测，
> GNU tar 没这个选项就不加），打包体积也小 3.7KB。**看到这个警告说明脚本版本旧了。**

> **macOS 的 rsync 是 openrsync**（macOS 15+），不支持 `--chmod` / `--chown`。
> 脚本只用两边都支持的最小参数集，权限靠 `umask 022` 保证（目录 755 / 文件 644，nginx 能读）。
> 需要指定属主就 `brew install rsync` 后用 `DEPLOY_CHOWN=www:www`。

> **密码只输一次 / 或者一次都不输**：脚本用 ssh 连接复用（`ControlMaster` +
> `ControlPersist`），探测 / 上传 / 清理 / 自检共用一条连接，手工发版只会问一次密码。
> 设了 `DEPLOY_PASSWORD` 或 `--password` 就**一次都不问**：OpenSSH >= 8.4 走自带的
> `SSH_ASKPASS_REQUIRE=force`（零额外依赖，口令只经环境变量交给 ssh，不写文件、不进
> 命令行参数、不进日志）；老版本 OpenSSH 且装了 `sshpass` 时自动改用 `sshpass -e`；
> 两者都没有会**直接报错退出**，不会静默退化成交互提示把无人值守卡死。
> 口令不对时 `ssh` 只试一次就报「多半是口令不对」，不会连问三遍。
>
> 安全上请注意：`--password 'xxx'` 的口令会留在 shell history 和 `ps` 里，**优先用
> `DEPLOY_PASSWORD` 环境变量**（例如从密码管理器取，或 `read -rs DEPLOY_PASSWORD` 交互读入），
> 更彻底的是 `ssh-copy-id root@<服务器IP>` 配免密。口令不会被脚本打印、不会写进
> 临时文件；临时生成的 askpass/wrapper 只含「读环境变量」一行且退出即删除。
> 这条链路有 `scripts/selftest_deploy_frontend.sh` 守门（CI 的「发版脚本自检」job）。

其它可用环境变量见 `./scripts/deploy_frontend.sh -h`（`DEPLOY_PORT` / `DEPLOY_PATH` /
`DEPLOY_URL` / `DEPLOY_PASSWORD` / `DIST_DIR` / `DEPLOY_MIGRATIONS_DIR` /
`DEPLOY_FRESH_INSTALL`）；`--password` 会覆盖 `DEPLOY_PASSWORD`。
这条脚本链路（口令注入 + 迁移清单）有 `scripts/selftest_deploy_frontend.sh` 守门，
CI 的「发版脚本自检」job 每次都跑；目前 61 条断言，含缺顶层 / history 缺 0066 /
history 整目录缺失 / 本地清单残缺 / 严格模式 / 远端读不到等分支。
没有 SSH 直连的机器可以不用脚本，但**手动传时务必遵守「先 assets 后 index.html」**，
并且自己按 §4 核对一次远端迁移目录。


### 3.3 小程序体验版上传（脚本化，含静默超时重试）

小程序代码同步到服务器后，用脚本经后台接口上传体验版，不要再手敲 ssh / 临时令牌脚本：

```bash
# 前置：功能提交后盖章 → 重建三套包 → 同步到正式站
bash scripts/stamp_mp_version.sh
rm -rf outputs/mp-*
python3 scripts/build_mp_package.py --check && python3 scripts/build_mp_package.py --all
PROFILES=platform,langhui ./scripts/sync_mp_packages.sh

# 上传体验版（默认朗汇 101 + 平台 0；静默超时自动重签令牌重试，最多 3 次）
./scripts/upload_mp_release.sh --version 1.0.126 --desc "本轮改动摘要"
./scripts/upload_mp_release.sh --version 1.0.126 --dry-run   # 只看计划不连服务器
```

- 脚本经 ssh 在远端内存里读取 `runtime.env` 的 `JWT_KEY` 与 `DB_DSN`，查 `admins.id=1`
  签一张 15 分钟有效的管理员 access 令牌再调 `POST /api/admin/companies/<cid>/releases/upload`；
  **令牌不落盘**，不用事后清理 `/tmp`（旧手敲脚本曾因通配删除把令牌文件一起删掉导致 401）。
- 上传前先 `GET .../releases/upload-readiness` 探活，`ready!=true` 直接失败；
  上传超时（`miniprogram-ci` 4 分钟静默未返回）自动重试，未登录 / 无权限 / 版本号非法立即停止。
- 成功行输出 `version / id / status / source / appId`，体验版应为 `draft/待提审`、`source=backend`。
- 版本描述自动补 `BUILD_HASH=<当前 HEAD 短 hash>`（已含则不重复）；可用环境变量
  `DEPLOY_HOST` / `SSH_OPTS` / `WECARD_SITE` 覆盖主机与远端站点根。

## 4. 数据库迁移（升级时）

### 默认路径：启动时自动补齐（不用手工跑）

从本版起，**MySQL 部署在启动时自动应用「尚未应用」的迁移**，无需人工干预：

- 已应用过的迁移记在 `schema_migrations` 表（version + applied_at），重复启动不会重放；
- 只做增量，且每条语句幂等（已存在的列/表报 `1060 / 1050 / 1062`、删一个已不存在的列报
  `1091 Can't DROP` 一律忽略），存量库首次被接管时重放全部迁移也安全（随后补记版本）；
- 多副本同时启动用 MySQL `GET_LOCK` 串行化，抢不到锁的副本跳过（另一个正在做）；
- SQLite 部署不适用本节：表由服务启动时按模型 `AutoMigrate` 维护。

多副本上线前还需确认一件事：**登录限流的计数是共享的**（`rate_limit_hits` 表，
`middleware.WithCounter`），否则每个副本各算一份、实际阈值翻倍——这条已经处理好，
不需要额外配置。仍未共享的是小程序码缓存与 access_token：多副本下会各打各的
微信接口，配额消耗按副本数放大（不突破安全边界，但会多花钱），量大会前先考虑收敛。

启动日志三种形态：

```text
[MIGRATE] 数据库已是最新（无待应用迁移）          ← 常态
[MIGRATE] 已应用 2 个迁移：0018_phone2.sql, …      ← 升级生效了
[MIGRATE][FATAL] 应用数据库迁移失败：…             ← 必须处理（服务仍会起来，但表结构可能落后）
```

> 迁移失败**不终止启动**是刻意的：管理员还能进后台查日志、也保留了修完重启自愈的入口。
> 代价是必须靠日志暴露——请把 `[MIGRATE][FATAL]` 加进日志告警的匹配词。

#### ⚠️ 二进制部署升级：`migrations/` 目录必须跟着换

> **当前口径（2026-11-25）**：当前版本固化为产品初始版，安装分两条路径——
> **全新安装**只发顶层 1 个 `0001_init.sql`（纯净终态 schema，28 张表 DDL，无历史 ALTER /
> 数据 UPDATE），只建表；数据由安装向导交互写入（超管口令 bcrypt、JWT/PII 密钥签发、
> sys_setting 缺省、内置档案 ensure），**不提供静态数据初始化 SQL**。
> **升级安装**用 `migrations/history/` 的 66 个增量按 `schema_migrations` 记账应用；
> 归档不进**全新**部署包，全新安装才可用 `--exclude=history/`；**升级发版必须连
> `history/` 一起同步**，发版脚本已把两份清单都纳入比对。两条路径的结构等价由 CI 真实 MySQL 对账。
> 本节 `0035` / `35 个` 是当时事故的留档示例，保留可追溯，不再参与当前口径。
> 遇已按 0001..0062 记过账的旧库，启动时**自动识别并切换到 `migrations/history/`** 走原 62 步
> （只要记账里的老版本在 history/ 里齐备就切；**顶层残留旧增量文件也照切**——2026-11-25
> 线上事故正是把旧增量一起传上去后没切 history，导致 0054 的 `storage_profiles` 没建、
> 启动即 `Table 'weichuan.storage_profiles' doesn't exist`；日志打
> `[MIGRATE] … 自动切换到历史增量目录`）；显式设 `WEICHUAN_MIGRATIONS_DIR`
> 仍最高优先，按运维指定的目录原样执行。

非 Docker（宝塔 / systemd 直接跑二进制）的升级，**替换二进制时必须把本版本的
`migrations/` 目录一起同步到二进制同级**。只换二进制、留着旧目录，是 2026-11-03
线上事故的成因：

- 程序按「可执行文件同级 migrations/」找目录，看到的是旧目录，里面全是已记账的文件
  → 启动日志打「数据库已是最新」，一切正常；
- 本版本新增的迁移（当时是 `0035_company_wx_app_subscribe.sql`）根本没被发现，
  运行期写库才报 `Unknown column 'subscribe_tmpl_id'`，用户侧只看到「保存失败」。

自 `manifest_gen.go`（2026-11-04）起，这种情况会被守门拦住：

```text
[MIGRATE][FATAL] 应用数据库迁移失败：部署包不完整：本版本应带 35 个迁移文件，
migrations 目录（/www/wwwroot/xxx/migrations）缺 1 个：0035_company_wx_app_subscribe.sql。
极可能升级时只替换了二进制、没同步 migrations/ 目录——把本版本的 migrations/ 与二进制
一起部署后重启即可（已应用的不重放）
```

看到它就是把目录补齐再跑一次迁移，不需要手工执行 SQL（也**不必重启服务**）。
**升级检查清单加两条**：`ls <部署目录>/migrations/*.sql | wc -l` 当前应为 **1**
（文件名 `0001_init.sql`，与本地顶层一致）；升级发版还要
`ls <部署目录>/migrations/history/*.sql | wc -l` 与本地
`backend/migrations/history/` 的文件数一致（务必含 `0066_home_featured_ratio.sql`）。
只查顶层正是 2026-11-25 那次假绿的成因。这两条现在都由 `scripts/deploy_frontend.sh`
在每次发版前自动比对（见 §3.2 第 3 项），默认即硬门禁、缺文件会在上传前拒绝；
`docs/deploy-runbook.md` 的这一节仍然是排查手册。

> **已经漏了怎么认出来**：运行期表现是后台某个保存接口只弹一句「保存失败」，
> 实际是 MySQL `Unknown column`，而 `[MIGRATE][FATAL]` 早在启动日志里。
> 2026-11-05 的 `0038_company_profile_video_backup_url.sql`（公司简介备用视频地址）
> 又踩了一次：写库错误从该版起会打 `[CONTENT][ERROR] 保存公司简介失败…err=…`，
> 不再只留一句无信息的红条。补齐目录后**不必重启服务**，`./server migrate`
> 手工跑一次即可让列立即生效；完整自查与修复命令见 `backend/README.md`
> 「自托管 MP4 的兜底地址 → 升级必做」。

#### ⚠️ 迁移 SQL 本身写错：`[MIGRATE][FATAL]` 报 1064 的现场应急

2026-11-13 线上事故：`0043_drop_template_id.sql` 写成了 MariaDB 方言：

```sql
ALTER TABLE home_layouts DROP COLUMN IF EXISTS template_id;   -- 错：MySQL 8.0 不认
```

**MySQL 8.0 不支持 `DROP COLUMN IF EXISTS`**（`ADD COLUMN IF NOT EXISTS` /
`DROP INDEX IF EXISTS` / `CREATE INDEX IF NOT EXISTS` 同样不支持；但 `DROP TABLE IF EXISTS`
与 `CREATE TABLE IF NOT EXISTS` 是支持的，别一刀切）。它在**解析阶段**就报：

```text
Error 1064 (42000): ... near 'IF EXISTS template_id' at line 19
[MIGRATE][FATAL] 应用数据库迁移失败：应用 0043_drop_template_id.sql 失败
[MIGRATE][FATAL] 服务继续启动，但表结构可能与本版本不一致
listen :8080 (storage driver=s3)
```

服务照常 listen、页面照常打开，只有日志里一条 FATAL —— 这正是最贵的静默失败形态，
**不能因为页面能打开就当没事**。`applyFile` 是成功后才记账，所以 0043 没进
`schema_migrations`，修好会重放；它又是当时最后一个迁移，没有后续迁移被连带跳过。
日志里若出现 `/Users/xxx/...` 之类的编译期源码路径，那是交叉编译进二进制的信息，
不代表服务器上真有这个目录。

**修法**：迁移一律写裸 DDL，幂等靠「版本记账 + 忽略幂等错误」，不靠 `IF EXISTS`：

```sql
ALTER TABLE home_layouts DROP COLUMN template_id;
```

`internal/migrate/apply.go` 的 `ignoredErrs` 已包含 `1091 Can't DROP`（列已不存在）。
三层守门：`TestMigrationsUseMySQL8DDL` 禁止迁移目录再出现 MariaDB 专属写法、
`TestIsIgnoredToleratesMySQLMissingDropTarget` 钉住忽略规则且不让 1064/1054/1553/1142
被误吞、`TestMySQLApplyFileDropMissingColumnIsIdempotent` 在真实 MySQL 8.0 上连跑两次裸 DROP。

> **别用 `information_schema` + `PREPARE` 动态 SQL 绕**：`applyFile` 逐句 `db.Exec`，
> 而 `PREPARE` 是会话级的，连接池换一条连接后 `EXECUTE` 就找不到句柄。

**现场应急（通常不用重新编译、也不用重启服务）**：迁移 SQL 是**运行期从磁盘
`migrations/` 读的**，二进制里只有文件名清单。文件名没变，所以只替换那一个 `.sql` 即可：

```bash
cd /www/wwwroot/weichuan.ziyuanxingqiu.cn/backend     # 换成你的部署目录

# 1) 只读判状态（-p 会提示输入口令；把 <库名> 换成实际库名）
mysql -u<用户> -p <库名> -e "
  SELECT COUNT(*) AS col_exists FROM information_schema.columns
   WHERE table_schema='<库名>' AND table_name='home_layouts' AND column_name='template_id';
  SELECT COUNT(*) AS recorded FROM schema_migrations
   WHERE version='0043_drop_template_id.sql';"

# 2) 把 migrations/0043_drop_template_id.sql 换成修复版（裸 DROP）
# 3) 立即应用，不用停服务
./server-linux-amd64 migrate
```

按第 1 步的两个数分支：

| `col_exists` | `recorded` | 处置 |
| --- | --- | --- |
| 1 | 0 | **本次线上就是这一格**：列还在、0043 没记账。只换 `.sql` + 跑 `migrate` 即可，旧二进制也够（用不到 1091 忽略）。 |
| 0 | 0 | 列已被手工删、但没记账：新 SQL 会报 1091，**必须同时升级含 `Can't DROP` 忽略的新二进制**；或在确认列确已删除后手工补记账（见下）。只换 `.sql` 不够。 |
| 0 | 1 | 已修复，无需操作。 |
| 1 | 1 | 记账与表结构不一致，先查是不是有人手工把列加回来了，别直接重放。 |

第 2 种情形若暂时不想换二进制，且**已用 `SHOW COLUMNS` 确认列确实不存在**：

```sql
INSERT INTO schema_migrations (version, applied_at)
VALUES ('0043_drop_template_id.sql', NOW());
```

> 这条只在「列确实已删」时才正确；列还在却补记账，等于把删列这事永久跳过去。
> 另外 GORM 的默认 logger 会把被忽略的 `Error 1091 ... Can't DROP` 打到日志里，
> **看到这行不等于迁移失败**——判据是 `[MIGRATE]` 那几行有没有 `FATAL`、
> 以及 `schema_migrations` 有没有补上版本。

**验收**：

```bash
./server-linux-amd64 migrate
# 期望：[MIGRATE] 已应用 1 个迁移：0043_drop_template_id.sql
#   或：[MIGRATE] 数据库已是最新（无待应用迁移），且全程无 FATAL

mysql -u<用户> -p <库名> -e "
  SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema='<库名>' AND table_name='home_layouts' AND column_name='template_id';
  SELECT version FROM schema_migrations WHERE version='0043_drop_template_id.sql';"
# 第一个查询应为 0，第二个应返回 1 行
```

> **不必手工加 `migrate` 参数**：不带参数启动服务时，只要 `driver=mysql` 且
> `AUTO_MIGRATE` 没设成 0，启动流程自己就会调 `migrate.ApplyWithReport`
> （`cmd/server/main.go`），与 `server migrate` 是**同一条代码路径**。区别只有两点：
> 子命令跑完就退出、不监听端口；子命令失败 `os.Exit(1)` 可进流水线，而启动自动
> 迁移失败是 fail-open（打 `[MIGRATE][FATAL]` 但服务继续起）。所以「替换 `.sql`
> 后直接重启」与「替换 `.sql` 后跑一次 `migrate`」对数据库的效果完全一样。
>
> 2026-11-13 10:40 线上实测：替换 0043 后**不带参数重启**，启动日志
> `[MIGRATE] 已应用 1 个迁移：0043_drop_template_id.sql` 紧跟 `listen :8080`，
> 无 FATAL，事故闭环。`ApplyWithReport` 只有 `applyFile` 与 `recordVersion`
> **都成功**才会把文件名放进 `applied`，因此这一行日志同时证明了「裸 DROP
> 执行成功」与「0043 已记账」；下次启动应打「数据库已是最新（无待应用迁移）」。

### 想自己掌控：拆成流水线里的一步

```bash
# 关闭启动自动迁移（环境变量 / .env）
AUTO_MIGRATE=0

# 单独跑一步（不启服务、不监听端口，退出码可直接进流水线判断）
docker exec weichuan-backend /app/server migrate
# → [MIGRATE] 已应用 N 个迁移：…
# → [MIGRATE] 数据库已是最新（无待应用迁移）
```

迁移状态随时可查：

```bash
docker exec -i weichuan-mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" weichuan \
  -e "SELECT version, applied_at FROM schema_migrations ORDER BY version;"
```

### 仍要手工执行的场景（回滚 / 排障）

compose 的 `initdb.d` 自动建表只在 `mysql_data` 卷**为空**（首启）时执行。对已存在的数据库：

```bash
for f in backend/migrations/000*.sql; do
  docker exec -i weichuan-mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" weichuan < "$f"
done
```

迁移向后兼容、只增不改；若报 `1060 Duplicate column` / `1050 table already exists` /
`1091 Can't DROP`（删一个已不存在的列），说明该变更已应用过，可忽略。**执行前先 `mysqldump` 备份**。
手工执行后记得把对应版本写进 `schema_migrations`，否则启动时还会再跑一遍（幂等，但会重复产生可忽略的报错）。

## 4.5 升级后必做：存量图片缩略图回填（只限本地磁盘存储）

缩略图（`<hash>_thumb.<ext>`）**只在新上传时生成**。升级到带 E4 的版本后，存量图
（早期上传的、导入的、`SaveBytes` 写出的小程序码/素材）都没有缩略图，但各端列表页
照常会去请求 `_thumb` → **404 → 回退原图**：不但没省流量，还多打一次失败请求
（实测每个 0.3–0.5s）。所以升级后必须跑一次回填：

> **2026-11-18 起，新上传的图不需要再回填。** 此前只有 multipart 上传会自动写
> `_thumb`，走**预签名直传**（后台默认优先）的图没有——直传的字节不经过服务端。
> 现在前端在直传成功后调 `POST /api/admin/upload/thumb` 补一次，服务端读回原图
> 重算后写回同目录。本节的回填只服务**这次改动之前**产生的存量图。
> 验证办法：随便传一张新图，`curl -o /dev/null -w "%{http_code}" <url 换成 _thumb>` 应为 200。

```bash
cd backend
go run ./cmd/thumbbackfill -dry-run     # 先只统计，看量（不写盘）
go run ./cmd/thumbbackfill              # 确认后正式回填
```

输出形态：

```text
[DRY-RUN] 只统计，不写盘
回填完成 dir=./uploads 扫描 137 张，生成 121 张，原样存 9 张(原图已够小)，跳过(已有) 0 张，失败 7 张，预计省传输 124.9 KB
```

- `生成`：缩略图比原图小，正常写入；
- `原样存`：原图压缩率已到顶（如只有 1~2 种颜色），连调色板量化都反而更大 →
  直接存原图字节。体积没省，但 `_thumb` **存在**，端上就不会再 404 回退一次；
  注意 **≤480px 的小图不再自动落进这一支**（2026-11-13 起 PNG 走调色板量化，
  见 §4.5.1）；
- `失败`（同时打 `[WARN] 跳过 <path>`）：解码失败/读不了，跳过不中断整轮，需要人工看一眼。

常用开关：

```bash
go run ./cmd/thumbbackfill -dir /www/wwwroot/weichuan/uploads   # 显式指定目录
go run ./cmd/thumbbackfill -dry-run -force                      # 换规格前先看量
go run ./cmd/thumbbackfill -force                               # 全部重生成（缩略图规格变更后必跑）
```

**可以随时多次执行**：已存在且 mtime 不早于原图的缩略图会被跳过（幂等），原图只读、
绝不改写或删除。新上传的图自带缩略图，所以日常无需常驻，只在「升级后 / 换规格后」
手动跑一次即可。对象存储（MinIO/OSS/S3）的对象不在本地目录，本工具会直接拒绝
（除非显式 `-dir` 指定某个本地目录）。

### 4.5.1 缩略图规格变更（2026-11-13）：PNG 改调色板量化，**必须 -force + Purge**

老生成器的 PNG 分支是「等比缩到长边 ≤480 → `png.Encode` 无损重编码」。问题在
`resizeContain` 对**本来就 ≤480px 的图原样返回**，于是 256×256 的分类图标被
原封不动再存一份，`_thumb` 和原图体积一字不差——白占一份存储、零收益。
JPEG 分支一直是正常的（缩 + q80，实测省约 50%），不用动。

现在 PNG 缩略图改成 **≤256 色调色板量化**（`storage/png8.go` 的中位切分 + 保留
alpha + `BestCompression`）：每像素从 3~4 字节变成 1 字节索引，尺寸**一点不缩**。
演示素材 16 张 PNG 实测 **951.2 KB → 199.9 KB（21%）**；内置素材库 748 张图标
**6986 KB → 2793 KB（40%）**，全量生成约 10 秒。三张代表性图（分类图标 / 服务竖卡 /
LOGO）与原件目视对比无可见差异。

> **为什么没有把图标缩到 128px**：分类图标在 warm 风格下显示宽约 347rpx，
> 3x 屏换算约 **545 物理像素**，比 256px 的原图还大。缩到 128 只会糊，而收益本来就
> 几乎全在编码侧（不缩尺寸的量化已经省了 79%）。`ThumbMaxEdge=480` 保持不动。

**升级到这一版后必须做两件事，缺一件就是静默失败**：

```bash
# 1) 用新规格重生成全部存量缩略图（-force 不可省：已有的 _thumb mtime 更新，
#    不加 -force 会被当成「已是最新」整批跳过）
cd backend
go run ./cmd/thumbbackfill -dry-run -force
go run ./cmd/thumbbackfill -force
```

**2) Cloudflare → 缓存(Caching) → 配置(Configuration) → 清除缓存 → 自定义清除**：

1. 「清除方式」选 **前缀**（对话框里第四项「目录中的任何资源都将从缓存中清除」）。
2. 输入框只填**一行**，把 `<你的域名>` 换成实际域名：

   ```
   <你的域名>/uploads/
   ```

3. 点「清除」。Free / Pro / Business / Enterprise 计划均支持前缀清除。

> ⚠️ **别照抄本文档里 `/uploads/*` 这个简写**：前缀清除是**字面字符串前缀匹配**，
> 值里**不含 `https://`、不含 `*` 通配符、不含查询串或片段**。官方有效值形如
> `www.example.com/foo/bar`。填 `https://<域名>/uploads/*` 或 `/uploads/*` 会被当作
> 一条根本不存在的路径，Cloudflare 照样返回成功、UI 也提示完成，实际一个缓存都没清
> —— 这是叠在 immutable 之上的**第二层静默失败**。带尾斜杠的 `<域名>/uploads/` 能
> 精确框住该目录（含 `uploads/library/` 子目录与带查询串的变体），不误伤 `/assets/`
> 与 `/theme-previews/`。若配过改写 URL 路径的 Transform Rule，要填**改写后**的源站路径。
>
> 备选：担心填错就用同一页的「清除所有缓存」(Purge Everything)。会顺带清掉
> `/assets/`（hash 名）、`/theme-previews/`（URL 带构建戳）和公开接口缓存（仅显式开启时），
> 都能自动重建；代价只是回源短暂上升，对小站点完全可接受。

第 2 步不能省：`/uploads/` 的 200 响应是 `public, max-age=31536000, immutable`
（见 §5.2.5），而 `-force` 是**原地覆盖同名文件**、URL 一个字都不变。不清 CDN 的话
边缘节点会继续喂一年前的旧 `_thumb`，页面全 200、控制台零报错，只是流量一点没省
——和 §5.2.6 那次预览图事故是同一类静默失败。浏览器 Ctrl+F5 只清本地，不算验收。

**验证**（Purge 之后，两件事要分开验）：

> 清除请求成功**只代表 Cloudflare 收到了请求**，不确认真的清掉了缓存（官方明确说明）。
> 另外 **Standard 缓存级别下 `?cb=<随机值>` 是另一个 cache key**：打一个带随机串的
> 新 URL 必然 `MISS`，这只能证明「CDN 在正常缓存」，**证明不了旧缓存被清掉了**。
> 要验 Purge 是否生效，必须打**不带查询串的原始 URL**。

```bash
# A) 验「旧缓存确实被清掉」：同一个不带查询串的 URL 连打两次（用 GET，别用 HEAD）
URL="https://<域名>/uploads/<某个真实缩略图名>_thumb.png"
curl -s -o /dev/null -D - "$URL" | grep -iE 'cf-cache-status|cache-control'
# 首次期望 MISS / EXPIRED（开了 Tiered Cache）；首次就 HIT 说明前缀没匹配上
curl -s -o /dev/null -D - "$URL" | grep -iE 'cf-cache-status|cache-control'
# 第二次期望 HIT，且 cache-control: public, max-age=31536000, immutable

# B) 验「源站产物确实是 PNG8」：直接在服务器本地读，最不受 CDN 干扰
python3 -c "
import glob
f = glob.glob('./uploads/**/*_thumb.png', recursive=True)[0]
b = open(f,'rb').read(26)
print(f, 'PNG color type =', b[25], '(3 = 调色板)')
"

# 想从公网也取一份新副本的话（注意：带 ?cb= 的 MISS 是必然的，别拿来判断 Purge）
curl -s "$URL?cb=$RANDOM" -o /tmp/t.png
python3 -c "b=open('/tmp/t.png','rb').read(26); print('PNG color type =', b[25], '(3 = 调色板)')"
# 期望 3；2/6（真彩）说明拿到的还是旧副本
```

#### 线上实测结论（2026-11-13 11:08，已生效）

Purge 后从公网打**不带查询串**的原始 URL，5 张 `_thumb.png` 首次全部 `MISS`
（不是 `HIT`，说明旧副本确实被清掉了），响应体 PNG 头齐刷刷是
`color_type=3 / bit_depth=8`，`cache-control: public, max-age=31536000, immutable`。
原图仍是 `color_type=6`（RGBA），证明量化只发生在 `_thumb` 链路、原图没被动过：

| 对象 | 原图 | 缩略图 | 降幅 |
| --- | --- | --- | --- |
| `cat-1` | 42,686 B（type 6） | 12,917 B（type 3） | −69.7% |
| `svc-1` | 140,441 B（type 6） | 26,923 B（type 3） | −80.8% |
| `logo` | 76,966 B（type 6） | 12,426 B（type 3） | −83.9% |

> ⚠️ **「第二次必须 HIT」不是绝对判据**：CF 是任播网络，同一 URL 的连续请求可能落到
> 不同 PoP。实测 `cf-ray` 尾部在 `PDX` / `HKG` / `SEA` 之间跳，于是
> `cat-2_thumb.png` 第 2 次仍是 `MISS`、`avatar-gaolixin_thumb.png` 第 3 次又 `MISS`
> —— 那是**另一个边缘节点第一次见这个对象**，不是 Purge 失败。正确做法：连打 3~5 次，
> 看是否陆续变成 `HIT` 且 `age` 递增，并用 `cf-ray` 尾部确认是不是换了节点；
> **别因为一次 MISS 就把正确的配置改掉**。
>
> 最硬的双证据是：`cf-cache-status` 首次为 `MISS`（旧缓存已清）**且**该响应的 PNG 头
> `color_type=3`（边缘发的是新副本）。反过来「首次就 `HIT` + `color_type=6`」才是
> Purge 没匹配上、旧无损副本还在。单看 `?cb=` 的新 URL 拿到 type 3 不能算数——
> 那条 URL 必然 MISS，用户实际访问的原始 URL 可能还锁着旧图。

服务器装了 ImageMagick 的话也可以 `magick identify -format '%[channels] %[colors] colors\n'
/tmp/t.png`，期望 ≤256 colors；上面的 Python 只依赖标准库，任何机器都能跑。

> **内置素材库采用后仍要回填**：素材采用走 `SaveBytes("library/<id>.<ext>")`，
> 这条路径只写原图、不生成 `_thumb`（端上派生会先 404 再回退）。所以每次采用一批
> 新素材后，跑一次不带 `-force` 的回填即可把缺的补齐；只有换了生成规格才需要 `-force`。
> 回填会连 `uploads/library/` 子目录一起扫到。

## 5. HTTPS（生产必须，小程序合法域名的前提）

compose 自身对外是 http。仓库已内置 Caddy 服务（`profile=https`），自动申请并续期
Let's Encrypt 证书，无需手动操作：

```bash
# 生产形态：在默认 backend+frontend 之外，额外起 Caddy 终结 TLS（80/443 对外）
docker compose --profile https up -d --build
```

Caddyfile 已放在 `deploy/caddy/Caddyfile`，域名写死为 `weichuan.ziyuanxingqiu.cn`（换域名只改这一处；
双站部署时每站各用一份 Caddyfile / 独立 Caddy 实例，别把 `wecard` 当同一个 block 的第二个 domain 复用配置）：

```
weichuan.ziyuanxingqiu.cn {
    reverse_proxy frontend:80
}
```

> 首次申请证书需要 80 端口对外可达（ACME http-01 挑战），请确保服务器防火墙放行 80/443。
> 证书与账户数据落在 `caddy_data` 卷，删掉会重新申请（Let's Encrypt 有频率限制，别频繁删）。

同时确认 `.env` 里 `COOKIE_SECURE=true`——否则 httpOnly Cookie 不带 `Secure` 标志，HTTPS 下浏览器虽仍会发送，但丧失了「永不走明文」的保证（A2 加固在生产打折）。本仓库 `.env.example` 已默认 `true`。

> 也可用云厂商 SLB/ALB 或自建 nginx 终结 TLS，效果等价；`COOKIE_SECURE=true` 同样必须。

### 5.0 当前网络基线：DNSPod + EdgeOne（2026-12-12 起，**先读这一节**）

> 本节是现行判据。下面 §5.1～§5.6 中所有 `Cloudflare` / `cf-cache-status` / CF 网段 / CF SSL 模式
> 的内容**都是历史档案与回滚参考**，不要再照着操作线上；迁移全过程与取证见
> `docs/dns-migration-edgeone.md`。双站（`weichuan` 测试 / `wecard` 正式）另见
> `docs/deploy-two-sites.md`。

| 项 | 当前做法 | 不这么做的后果 |
|---|---|---|
| DNS | 根域 NS 在 DNSPod；加速域名用 DNSPod 托管接入生成 `*.eo.dnse2.com` CNAME | — |
| 边缘 | EdgeOne 免费版站点 `ziyuanxingqiu.cn`（`zone-3y1hwxfcvo5`），`weichuan` 已接入，其他子域暂直连 | — |
| 源站证书 | **公网 CA（Let's Encrypt ECC）**，acme.sh + DNSPod DNS-01（`dns_dp`），部署到宝塔 cert 目录 | 直连/未接加速的子域会报证书不受信任；CF Origin CA 已全部替换 |
| 回源协议 | EdgeOne 回源 HTTPS + 回源 HOST = 加速域名；源站 443 必须可用 | — |
| 真实 IP | nginx `set_real_ip_from 0.0.0.0/0; set_real_ip_from ::/0; real_ip_header EO-Connecting-IP; real_ip_recursive on;` | 日志与限流按 EdgeOne 节点 IP 分桶（实测已纠正） |
| 防直连 | `if ($http_eo_connecting_ip = "") { return 403; }`，放在 80→443 跳转之前 | 绕过边缘直连源站；**免费版拿不到官方回源 IP 段，这是缓解不是绝对安全**（头可伪造） |
| 缓存 | EdgeOne 遵循源站 `Cache-Control`（不像 CF 那样覆盖成 `max-age=14400`）：`/assets/` 与 `/uploads/` 为 immutable 1 年，HTML / wxacode 为 `no-cache` | — |
| 清缓存 | 换缩略图规格或改缓存策略时，用 EdgeOne 控制台清除**对应路径**，验证「首次 MISS」 | 全 200 零报错但内容不更新 |

**EdgeOne 上必须重新取证的三个点**（CF 时代的结论不能直接搬）：

1. 同一张预览图换两个 `?v=` 打两次，应各自 MISS——证明查询串进缓存键，否则 `?v=` 构建戳失效、旧图回来；
2. §5.2.7 六条公开接口**默认**应发 `no-store`、不被边缘缓存；若显式开启 TTL，才按该节验证 `public, max-age=<TTL>, s-maxage=<TTL>` 与命中；
   **EdgeOne 没有 `cf-cache-status` 头**，不要拿「看不到 CF 头」当「没生效」，判据是
   `Cache-Control` 原样透传 + 重复请求命中（响应头顺序变化 / 零回源 / age 递增）；
3. 管理端接口与错误分支不得被缓存（无 `Cache-Control`、每次都回源）。

> ⚠️ **HSTS 目前无人下发**：CF 时代的 HSTS 头由 CF 面板加，NS 迁走后已消失；仓库 nginx 里
> 刻意没写（见 `deploy/baota/security-headers.snippet.conf` 第 118 行）。要恢复须在 nginx
> 显式加 `Strict-Transport-Security`，且**不要**开 `includeSubDomains`（`ziyuanxingqiu.cn`
> 下还有直连的测试机 / 面板子域）。这是待决策项，不是「已经生效」。

### 5.1 前面挂了 Cloudflare / CDN：SSL 模式必须选 Full (strict)（**历史参考 · CF 时代**）

> **当前基线见 §5.0**：EdgeOne 回源 HTTPS 不校验源站证书（免费版），源站一律用公共 CA
> 的 Let's Encrypt 证书；本节的 CF SSL 模式 / Origin CA / 526 / CF HSTS 面板开关
> **只对回滚到 Cloudflare 时有用**，新部署不要照做。

浏览器地址栏是 `https://` **不代表**回源那一段也是加密的——那由 CDN 的「SSL/TLS 加密模式」决定，
和源站有没有证书是两件事：

| 模式 | CDN → 源站 | 结论 |
|---|---|---|
| Off | 明文 HTTP | 不可用 |
| **Flexible** | **明文 HTTP** | **最危险**：用户到 CF 是 HTTPS，CF 到源站却是明文，登录口令、Cookie、令牌全在公网裸奔。而且源站若强制跳 HTTPS，会与 CF 形成 301 死循环 |
| Full | HTTPS，但不校验证书 | 加密有了，挡不住中间人（自签证书也放行） |
| **Full (strict)** | **HTTPS + 校验证书** | **生产唯一正确选择** |

**切 Full (strict) 的前提是源站有 HTTPS，且证书是 Cloudflare 认的**——不需要公网 CA，但必须二选一：

1. **Let's Encrypt**（宝塔面板一键申请，默认就是）——CF 信任，但 90 天要续期。
   注意：域名走 CF 代理时，HTTP-01 挑战要经过 CF 回源，若开了「Always Use HTTPS」把 80 强制跳转，
   续期可能失败 → 证书过期 → CF 报 **526**。
2. **Cloudflare Origin CA**（推荐）——CF 面板 → **SSL/TLS → Origin Server → Origin Certificates → Create Certificate**
   （直达：`https://dash.cloudflare.com/?to=/:account/:zone/ssl-tls/origin`）。
   有效期在创建时选，**最长 15 年**；**Free 计划即可用、不额外收费**；只被 Cloudflare 信任。
   宝塔安装：网站 → 设置 → SSL →「其他证书」→ 分别粘贴 PEM 证书与私钥（不要用 Let's Encrypt 那个标签页）。
   不存在续期问题。代价是这份证书不能拿给浏览器直连用（也不需要，用户永远走 CF）。

   > **两个已知限制**（官方文档明说）：
   > - 账号成员**没有 API Access 权限时创建会报错**（`This zone is either not part of your account…`），
   >   要用主账号或有 API Access 权限的成员操作；
   > - Cloudflare **不会**为 Origin CA 证书发送到期提醒，再长的有效期也要自己记一笔。
   >
   > 另外：一旦**暂停 Cloudflare** 或在子域上**关掉代理**，浏览器直连源站会报证书不受信任
   > ——它只加密 CF → 源站这一段。

切换前在服务器上先自检源站 HTTPS 是否真的可用：

```bash
curl -sSI -k https://127.0.0.1/ -H 'Host: <域名>' | head -1
echo | openssl s_client -connect 127.0.0.1:443 -servername <域名> 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

- `issuer` 是 Let's Encrypt / DigiCert 等公网 CA，或 Cloudflare Origin SSL → 可以切 strict；
- `issuer` 是自签（`subject` 与 `issuer` 相同）→ 只能选 **Full**，否则必报 526；
- `notAfter` 已过期 → 先续期再切。

切换后确认回源确实走了 443（CF 默认就是，改过非标端口的要核对），并且 **CF 到源站这段已经加密**：
此前 Flexible 下源站返回的 301 `Location` 是 `http://...`，切成 Full (strict) 后应变成 `https://...`——
这是判断「回源是否真的上了 TLS」最快的一个观测点。

> 源站防火墙只需放行 Cloudflare 网段访问 443；不要为了省事对全网开放 8080（后端端口），
> 见 `deploy/baota/nginx-site.conf` 顶部的防火墙说明。
>
> **宝塔这条路径的实际配置在 `deploy/baota/nginx-site.live.conf`**——那是 2026-10-29 从
> 服务器取回、逐行核对后的最终版（含 SSL 段、PHP include、伪静态 include 这些宝塔生成的部分），
> 可以直接整体替换。`nginx-site.conf` 是带长注释的通用参考版，别拿它整段覆盖实际配置。

**顺带把 HSTS 打开**：CF 面板 → **SSL/TLS → Edge Certificates → HTTP Strict Transport Security**。
开了之后 CF 会给**所有**响应补 `strict-transport-security`，浏览器在有效期内不会再用
`http://` 访问这个域名（连第一次的明文请求都省了，也就没有降级攻击的窗口）。
前提是「Always Use HTTPS」已经是开的——两者在同一个页面，顺手一起开。

四个开关怎么设（**照抄这一列，别照抄网上的「一键最强」**）：

| 项 | 设成 | 理由 |
|---|---|---|
| 启用 HSTS | **开** | 证书是 CF Universal SSL（`CN=ziyuanxingqiu.cn`，自动续期），Always Use HTTPS 已开 |
| 最长期限 `max-age` | **6 个月**，观察一周无异常再升 **1 年** | 见下方「为什么不一上来就 1 年」 |
| 应用于子域 `includeSubDomains` | **关** | 见下方「zone 级的坑」 |
| 预加载 `preload` | **关** | 单向门：提交后要撤销得等浏览器版本更新（几个月到几年），且要求 `includeSubDomains` 常开 |
| 无嗅探标头 `nosniff` | **关** | nginx 里已经加了（见 `deploy/baota/nginx-site.conf`），CF 再加一遍会出现两个同值头，无害但脏。二选一，保留 nginx 那份 |

> **zone 级的坑**：CF 的 HSTS 是按 **zone** 配的，不是按 hostname。本项目
> `weichuan.ziyuanxingqiu.cn` **不是独立 zone**（`dig NS weichuan.ziyuanxingqiu.cn` 为空，
> 与父域共用一套 Cloudflare NS），所以这个开关作用于 `ziyuanxingqiu.cn` 整个 zone。
> 一旦勾上 `includeSubDomains`，**所有** `*.ziyuanxingqiu.cn` 都会被钉死在 https——
> 任何灰云（DNS only）记录，比如只跑 http 的测试机、面板、邮件服务，会立刻不可访问，
> 而且浏览器不会给"继续访问"的按钮。用不到就别开，要开先把这个 zone 的 DNS 记录全查一遍。

> **为什么不一上来就 1 年**：`max-age` 是浏览器单方面执行的，**服务端没有任何办法提前撤销**——
> 只能改小，且只对**新访问**生效，已经记住旧值的客户端仍按旧值走。所以配错一次，
> 用户可能被锁住整个有效期。先 6 个月跑一周，确认微信内置浏览器、小程序 webview、
> 后台上传取图、`/healthz` 探活都正常，再升到 1 年。

> **真实踩过的坑（2026-10-29）**：开启 HSTS 时，这个 zone 的 apex `ziyuanxingqiu.cn`
> 还是 **526**（CF 不信任该 hostname 的回源证书），而 zone 里另外两个子域
> `ylb` / `km` 也各有自己的站点。**HSTS 是按 zone 生效的，zone 里任何一个对外 hostname
> 没理顺，都会在开了之后被一起钉死。** 所以开之前先把整个 zone 过一遍：
>
> ```bash
> # 把 zone 里所有对外 hostname 都打一遍，任何一个不是 2xx/3xx 就先修
> for h in ziyuanxingqiu.cn weichuan.ziyuanxingqiu.cn ylb.ziyuanxingqiu.cn km.ziyuanxingqiu.cn; do
>   printf '%-32s ' "$h"; curl -s --noproxy '*' -o /dev/null -m 10 -w '%{http_code}\n' "https://$h/"
> done
> ```
>
> 另一个更隐蔽的点：老站点常用**协议相对地址**（`//cdn.xxx.com/x.css`）。页面从 http
> 变成 https 之后，这些 `//` 全部改走 https——第三方 CDN 若不支持 https，整页样式和脚本
> 直接消失，而**错误只在浏览器控制台可见，curl 查不出来**。切 https 前要把页面里所有
> `//` 开头的外部引用逐个试一遍。

```bash
curl -sI https://<域名>/ | grep -i strict-transport-security   # 期望 max-age=15552000 或 31536000
```

> 注意：这个头是 **CF 加的**，不是 nginx 加的，所以查源站配置永远查不到它；
> 反过来，如果 CF 上没开、nginx 也没写，线上就一个都没有——别靠"印象里配过"判断。
> 另外它**只对走 CF 代理（橙云）的流量下发**，但浏览器一旦记住，**以后就算把 CF 关掉
> 改成灰云，仍然会强制 https**——所以源站必须长期保有公网可信证书。

### 5.2 静态资源长缓存：Cloudflare Cache Rule（**历史参考 · CF 时代**）

> **当前基线见 §5.0**：EdgeOne 默认遵循源站 `Cache-Control`，**不需要也不存在 CF Cache Rule**。
> `/assets/` 的 immutable 1 年由 nginx 发头、边缘原样透传；验证只看响应头与重复请求是否命中，
> 不要找 `cf-cache-status`。本节保留是为了回滚 CF 时还能复现当时的配置。

CF 对 `.js/.css` 这类扩展名会**自动**缓存，但默认 TTL 只有 **4 小时**；源站没发
`Cache-Control` 时它还会自己补一个 `max-age=14400`。后果是每 4 小时，第一个访客
要为每个资源付一次跨境回源。而构建产物文件名带内容 hash，本来可以永久缓存。

**Cloudflare → Caching → Cache Rules → Create rule**（也可用模板「自定义缓存」）：

| 项 | 值 |
|---|---|
| 规则名称 | `静态资源长缓存`（别留模板默认名，排查时要靠它认） |
| 匹配 | 字段 **URI 路径** + 通配符 + `/assets/*` |
| 缓存资格 | 符合缓存条件 |
| 边缘 TTL | **忽略缓存控制标头，使用此 TTL** → 1 年 |
| 浏览器 TTL | **替代源服务器，使用此 TTL** → 1 年 |
| 其余可选设置 | **全部留空**（缓存密钥 / Vary / Origin 范围请求 / 过期内容 / ETag / 错误页） |

表达式预览应为：

```
(http.request.uri.path wildcard r"/assets/*")
```

> ⚠️ **别用「URI 完整」（`http.request.full_uri`）**。该字段含 scheme + 主机名 + 查询串，
> 而 `wildcard` 运算符要求**整个字段值全值匹配**（不是子串匹配），写 `r"/assets/*"`
> 会一条都匹配不到。面板输入框下的示例 `https://*.example.com/files/*` 就是在提示这一点。
> 若确实要用完整 URI，须写成 `*://<域名>/assets/*`——但换域名就得改规则，不如用 URI 路径。

**边缘 TTL 与浏览器 TTL 都要设**，只设一个效果打对折：前者管 CF 节点多久回源一次，
后者管用户浏览器多久来问一次。

**生效验证**（创建后先清一次 `/assets/*` 缓存，否则已缓存的副本仍按旧 TTL 走）：

```bash
curl -sI https://<域名>/assets/<任一hash文件>.js | grep -iE 'cache-control|age|cf-cache-status'
# 期望 cache-control: max-age=31536000；隔几分钟再打，age 应从 0 递增
```

> 发版后文件名全变，即新 URL，**不需要清缓存**。`index.html` 不在规则范围内——
> 但正因如此，**它必须靠 nginx 的 `Cache-Control: no-cache` 兜住**：CF 不缓存 HTML，
> 浏览器却可能按 `Last-Modified` 做启发式缓存（典型为文件年龄的 10%），
> 发版后部分用户会拿到旧壳去加载已被删除的旧资源。

> ⚠️ **验证时要分清 MISS 与 HIT**：设了「边缘/浏览器 TTL = 1 年」之后，CF 有时会**重写**
> 缓存命中响应的 `Cache-Control`——只留下 `max-age=31536000`，`public` 和 `immutable`
> 都被去掉。所以看到 HIT 上少了 `immutable` 不必立刻怀疑 nginx，
> 判断 nginx 是否生效要看**回源那一次**：`curl -sI "...js?cb=$RANDOM"`
> 强制 MISS，期望完整的 `public, max-age=31536000, immutable`。
>
> **2026-11-12 实测修正**：Cache Rule 里的浏览器 TTL 选「接受源服务器 TTL」时，
> HIT 响应**会完整保留** `public, max-age=31536000, immutable`（不再被改写）。
> 所以上面那条「一定被改写」只适用于把 TTL 写死的情况，别当成通例——
> 判据仍是「MISS 那次对不对」。

### 5.2.5 uploads 长缓存：让源站的 immutable 真的透传到浏览器

> **当前基线见 §5.0**：EdgeOne 不像 CF 那样把浏览器 TTL 覆盖成 4 小时，所以本节的
> CF「Respect Existing Headers」两种方案**在新部署里不用做**；源站按状态码分流发头即可。
> 唯一仍需人工做的是：改缓存策略 / 换缩略图规格后在 EdgeOne 清对应路径并验首次 MISS。

源站 nginx（见 `deploy/baota/nginx-site.live.conf` 的 `/uploads/` 段）已经给「非 wxacode 的上传」发了
`Cache-Control: public, max-age=31536000, immutable`，给 `^~ /uploads/p/wxacode/` 发了 `no-cache`（小程序码是原地覆盖重写，不能缓存；返回 URL 另带 `?env=release|trial` 作环境切换的缓存键隔离）
（小程序码是**原地覆盖**重写，不能缓存）。

**但 Cloudflare 的 Browser Cache TTL 默认 4 小时（`max-age=14400`）会覆盖源站的 Cache-Control**——
浏览器实际只缓存 4 小时，4 小时后每个资源的第一个访客都要跨境回源一次。
要让 1 年 + immutable 真的落到浏览器，二选一：

| 方案 | 操作 | 适用 |
|---|---|---|
| **A. 全局 Respect Existing（推荐）** | CF → **Caching → Configuration → Browser Cache TTL** 改成 **Respect Existing Headers** | 想一次解决 `/assets/`、`/uploads/`、HTML 全部尊重源站头 |
| **B. 按路径 Cache Rule** | 新建 Cache Rule 匹配 `/uploads/*`，Edge TTL = Ignore + 1 年、Browser TTL = Respect Existing（或 1 年） | 只想动 uploads，不动全局 TTL |

#### A 推荐：全局 Respect Existing Headers

CF → Caching → Configuration → **Browser Cache TTL** → 选 **Respect Existing Headers**。

为什么安全：本站点所有来源的 `Cache-Control` 都是**显式**的——`/assets/` 是 immutable 1 年、
`/index.html` 是 no-cache、`/uploads/p/wxacode/` 是 no-cache、`/uploads/` 其余是 immutable 1 年、
`/theme-previews/` 是 immutable 1 年（靠 URL 上的 `?v=` 构建戳破缓存，见 §5.2.6）。
改成 Respect Existing 之后 CF 一律原样透传：HTML 仍 no-cache（不发版不缓存）、
wxacode 仍 no-cache（重生成即生效）、其余按 1 年 + immutable 缓存。
**连 §5.2 的 `/assets/` 也一并受益**，不用再单独建 Cache Rule。

> 注意：改成 Respect Existing 之前，CF 会给**没发 Cache-Control 的响应**补默认
> `max-age=14400`。§5.2.6 那场「切风格预览图不变」事故正是这么来的——
> 所以「源站每一个静态目录都显式发头」本身就是这条方案的前提。

> 副作用：之前 §5.2 那条 `/assets/*` 的 Cache Rule 可以保留也可以删——两种 TTL 现在都设成 1 年，
> 结果一致；保留无害，删掉少一处维护点。

#### B 替代：只给 `/uploads/*` 建 Cache Rule（注意 wxacode 例外）

若不想动全局 Browser Cache TTL，可只给 uploads 建 Cache Rule：

| 项 | 值 |
|---|---|
| 规则名称 | `uploads 长缓存` |
| 匹配 | URI 路径 通配符 `/uploads/*`（**不要**写成 `http.request.full_uri` 的 `https://.../uploads/*`，否则换域名要改） |
| 边缘 TTL | 忽略缓存控制标头，使用此 TTL → 1 年 |
| 浏览器 TTL | **Respect Existing Headers**（让源站的 immutable / no-cache 各自生效） |
| 其余 | 留空 |

⚠️ **wxacode 例外**：上面的通配 `/uploads/*` 同时命中 `/uploads/p/wxacode/<staffID>.jpg`，
而 wxacode 在源站是 `no-cache`（小程序码原地覆盖，必须每次回源）。如果这里把 Browser TTL 设成
「1 年」而非「Respect Existing」，wxacode 会被强行缓存一年——重生成小程序码后用户拿到旧码。两种规避：

- **浏览器 TTL 选「Respect Existing Headers」**（推荐）：源站 no-cache 透传，wxacode 不缓存，其余 immutable 1 年；
- 或再加一条**更高优先级**的 Cache Rule：`/uploads/p/wxacode/*` → Browser TTL = Respect Existing / no-cache，排在 uploads 那条之前。

表达式预览：
```
(http.request.uri.path wildcard r"/uploads/*")
```

#### 验证

改完后先清一次 `/uploads/*` 缓存（已缓存副本仍按旧 TTL 走）。然后强制 MISS 看源站头：

```bash
# 强制回源（?cb 让 CF 不命中），期望完整 immutable
curl -sI "https://<域名>/uploads/<任一随机名文件>?cb=$RANDOM" \
  | grep -iE 'cache-control|cf-cache-status'
# 期望：cache-control: public, max-age=31536000, immutable；cf-cache-status: MISS

# wxacode 必须 no-cache（重生成即生效）
curl -sI "https://<域名>/uploads/p/wxacode/<staffID>.jpg?cb=$RANDOM" \
  | grep -i cache-control
# 期望：cache-control: no-cache
```

> 与 §5.2 同理：设了长 TTL 之后，CF 命中（HIT）响应会把 `Cache-Control` 重写为只剩
> `max-age=31536000`，`public` 和 `immutable` 被去掉——这是 CF 行为，**不代表 nginx 配错**；
> 判断 nginx 是否生效要看上面那个**强制 MISS** 的回源响应。

#### ✅ 已修复：404 也曾被缓存一年（2026-11-03 实测发现并当日修复）

> 仓库内最终配置见 `deploy/baota/nginx-site.live.conf`（文件头改动清单第 12 条）。
> 行为验证：`tools/nginx-check`（§3.6 专门钉住本修复，含反向验证）。

**问题**：`/uploads/` 的 `immutable` 头是 `add_header ... always` 发的，**它无法区分状态码**——
「文件不存在」这个 404 响应也带着 `max-age=31536000, immutable`，并被 CF 收进边缘缓存。

实测（同一个不存在的 URL 连打三次）：

```bash
curl -sSI "https://<域名>/uploads/zz-not-exist-$(date +%s).png" \
  | grep -iE '^HTTP/|cf-cache-status|cache-control'
# 第1次: HTTP/2 404 | cache-control: public, max-age=31536000, immutable | cf-cache-status: MISS
# 第2次: HTTP/2 404 | cache-control: public, max-age=31536000, immutable | cf-cache-status: HIT
```

**为什么这是个雷**：某个 `_thumb` 缩略图在**回填之前**被访问过一次（端上先打缩略图、
失败再回退原图，这是一次真实的 404），它的 404 就被 CF 锁死一年。
之后再执行 `cmd/thumbbackfill` 回填，**文件已经存在了但客户端永远拿不到**——
回填工具变得无效，而且没有任何报错。

**修复（2026-11-03，`nginx-site.live.conf`）**：`add_header` 做不到按状态码区分，
用 `map $status $uploads_cache` 分流——`map` 放在 http 级（宝塔 include 进 http{}，
写在 server 块外即可）：

```nginx
map $status $uploads_cache {
    200      "public, max-age=31536000, immutable";
    206      "public, max-age=31536000, immutable";   # 视频拖动的 Range 分片
    304      "public, max-age=31536000, immutable";   # 协商缓存校验
    404      "no-store";
    410      "no-store";
    500      "no-store";
    502      "no-store";
    503      "no-store";
    504      "no-store";
    default  "no-cache";   # 403 等兜底：可存但必须回源校验，绝不进长缓存
}
# location /uploads/ 里：
add_header Cache-Control $uploads_cache always;
```

比最初设想的「404 降级、default 保持 immutable」更进一步：**5xx 也降为 no-store**
（后端故障期间不缓存任何东西），**default 兜底 no-cache**（没列到的状态码绝不进长缓存——
宁可少缓存，不可错缓存）。

验证（`tools/nginx-check`，83 项断言全绿）：

```
✓ /uploads/ 404 是 no-store      ✗（反向验证：摘掉 map 改回写死 → 恰好这两条红）
✓ /uploads/ 404 不带 immutable
✓ /uploads/ 200 仍是 immutable 长缓存（改动不伤正常路径）
✓ wxacode 404 仍是 no-cache
```

**上线步骤与残余事项**：

1. 把 `nginx-site.live.conf` 整体替换进宝塔（保存时宝塔自动 `nginx -t` + reload）。
2. **已被边缘缓存的旧 404 副本仍按旧 TTL 走**——修复只影响今后的回源。
   本项目当前无实际伤害（回填已完成、无已知被锁死的 URL），无需全量 Purge；
   若未来发现某个 URL「文件在但永远 404」，到 EdgeOne 控制台按路径清缓存即可
   （CF 时代是去 CF 面板 Purge）。
3. `deploy/baota/nginx-site.conf`（参考版）的 `/uploads/` 本来就没写缓存头
   （新部署默认不缓存，天然没有本雷）——参考版与线上版在这块是**有意不同**，
   若要给参考版也补长缓存，须连 `map` 与四个安全头重声明一起搬。

### 5.2.6 主题预览图：靠 URL 上的构建戳破缓存，因此可以长缓存

> 这一节是 2026-11-12 线上事故的直接产物。结论先写：**不是发版文件不全，是缓存**。
> 事故现象、误判过程与两处修复见 `docs/commercial-readiness.md` 第四十四轮；
> 「no-cache 方案把 CDN 废掉、改成 URL 带戳 + immutable」见第四十七轮。

`/theme-previews/` 下 36 组后台「整体风格 × 品牌配色」预览图，是唯一一类
**文件名不含内容 hash** 的构建产物：名字就是组合键
`<风格>--<色系>.png`（如 `ink--brand-crimson.png`）。改完版式重新出图后，
文件名一个字都不变，URL 完全一样。

所以「防旧图」这件事**不能靠缓存时长来做**，只能靠 **URL 变**。现行做法是：
前端给每张图拼 `?v=<构建戳>`，于是「同一张图的不同版本」在缓存眼里是两个不同
的 URL —— 这时才可以放心给 `immutable` 一年。

> ⚠️ 第一版修法是源站发 `no-cache`（每次回源校验）。它确实能防旧图，但代价是
> **CDN 形同虚设**：36 组原图约 40MB、缩略图约 5MB，每次切风格都要跨境回源校验，
> 用户明确反馈「消耗带宽太大」。把「防旧图」和「省带宽」对立起来是不必要的，
> 现行方案让两件事同时成立。

**四层防护，缺一层就会重现事故**：

| 层 | 做什么 | 在哪 |
|---|---|---|
| 1. 前端 URL 带构建戳 | `previewAssetUrl()` 拼 `?v=__APP_BUILD__`（vite `define` 注入发版时间戳），每次发版 URL 都变 | `frontend/src/views/content/MpTheme.vue`、`frontend/vite.config.ts` |
| 2. 源站按状态码分流 | `add_header Cache-Control $preview_cache`：200/206/304 → `public, max-age=31536000, immutable`；404/410/5xx → `no-store`；其余 → `no-cache` | `deploy/baota/nginx-site.live.conf`（线上）、`nginx-site.conf`、`frontend/nginx.conf`（各带一份 `map`） |
| 3. 缺图必须真 404 | `try_files $uri =404` 钉死；写成 `@spa` 会让缺图返回 `index.html` + 200 | 同上 |
| 4. CDN 侧不折叠查询串 | EdgeOne 需确认 `?v=` 参与缓存键：同一图换两个 `v` 各打一次，应各自 MISS | EdgeOne 缓存配置 / 控制台实测 |

**为什么必须用 `map` 而不是写死 immutable**：`add_header` 区分不了状态码。
写死的话 404 也带 `immutable`，CF 会把「这张图不存在」缓存一年，之后补上文件
客户端也永远拿不到——`/uploads/` 在 2026-11-03 就是这么踩的（见 §5.2.4）。
事故排查时实测线上缺图返回 `404` + `max-age=14400`，「404 被 CDN 缓存」不是假想风险。

**验证（EdgeOne 口径；务必确认回源那一次，否则看到的是缓存里的旧副本）**：

```bash
BASE="https://<域名>"
# 1) 源站头：查询串变化必须产生不同的缓存对象（各打一次，均应回源）
for v in aaabbb cccddd; do
  curl -s -o /dev/null -D- "$BASE/theme-previews/default--default.png?v=$v" \
    | grep -iE '^HTTP/|cache-control|content-type'
done
# 期望：200 + image/png + public, max-age=31536000, immutable，两次都是回源
#       若第二次直接命中第一次的副本 → 查询串被折叠，?v= 失效，旧图会回来且零报错
# 2) 同一 URL 连打 3 次，应陆续命中（响应头顺序变化 / 零回源）
# 3) 缺图必须真 404 + no-store
curl -sI "$BASE/theme-previews/nope-$RANDOM.png" | grep -iE '^HTTP/|cache-control'
# 期望：404 + cache-control: no-store
```

**线上实测记录（2026-11-12 18:50，CF 时代；下表 `cf-cache-status` 仅为历史取证）**：

```
200  default--default.png?probe=…        cache-control: public, max-age=31536000, immutable   cf-cache-status: MISS
200  default--default.thumb.png?probe=…  cache-control: public, max-age=31536000, immutable   cf-cache-status: MISS   content-length: 131041
404  nope-…png                           cache-control: no-store                              cf-cache-status: BYPASS
200  同 URL 第 2/3 次                     cf-cache-status: HIT，age: 3 → 10（immutable 仍在）
200  ink--brand-crimson.png?v=aaabbb / ?v=cccddd   各自 MISS → 查询串确实参与缓存键
```

最后一条是这个方案能否成立的**前提**：若 CDN 的缓存键忽略查询串，所有 `?v=` 变体会被
折叠成同一个缓存对象，旧图立刻回来且不报错。CF 时代的故障条件是「Cache Level = Ignore query
string」；**EdgeOne 上必须按上面的方法重新验**，别把当年的结论直接搬过来。
判断方法就是拿同一张图随便换两个 `v` 打两次，各自回源才说明查询串进了键。

线上图字节数与仓库一致（原图 `1109522`、缩略图 `131041`），可确认跑的是当前版本两档图。

**改完 nginx 后必须清一次 CDN**（旧副本不会自己变短）：

- **当前（EdgeOne）**：控制台 → 缓存管理 → 清除缓存，按路径清除
  `<域名>/theme-previews/`（字面前缀，别带 `https://`、别加 `*`）；清完打不带查询串的原始 URL，
  首次应为回源/MISS，再连打几次看命中。
- **历史（CF 回滚时）**：Cloudflare → Caching → Configuration → Purge Cache → Custom Purge →
  `https://<域名>/theme-previews/*`；或全量 Purge Everything。

> ⚠️ **别只在浏览器里按 Ctrl+F5 验收**。强刷只清本地，清不掉边缘节点——
> 你会以为修好了，换台设备/换个网络一看还是旧图。判断依据是边缘首次 MISS + 内容正确。

**为什么长缓存也不会让用户看到旧版式**：图变了必然伴随发版，发版就会换
`__APP_BUILD__`，于是新版式的 URL 与旧版式的 URL 是两个地址。缓存里留着旧
URL 的旧图完全无害——**已经没有任何页面引用它了**。这与 `/assets/` 那套
「文件名带 hash → immutable 一年」是同一条思路，只是这里的 hash 放在查询串上
（文件名要保持稳定，部署脚本与 `manifest.json` 都按组合键对账）。

**缺图为什么必须真 404**：若这个 location 被改成 `try_files $uri @spa`，
缺图会返回 `index.html` + 200——前端 `<img>` 拿到 HTML 解码失败，静默降级成
CSS 示意图，Network 面板全 200、零红字。这类失败没人会报警，只能靠断言钉住：

```bash
bash tools/nginx-check/run.sh   # §6.6 专测本节，15 条断言
```

> `try_files $uri =404` 有个容易理解反的地方：本 location **不写**它其实也是 404
> （nginx 直接去 root 找文件，找不到就 404），并不会隐式落到 `location /` 的 @spa。
> 写死 `=404` 是为了防「以后有人顺手改成 @spa」这个可预见的坏改动——
> 实测改过去之后，缺图立刻变成 `200` + SPA 壳，§6.6 两条断言同时变红。

**每个组合是两档文件，别只传一档**（2026-11-12 同日加）：

| 文件 | 尺寸 | 体积 | 谁在取 |
| --- | --- | --- | --- |
| `<id>.thumb.png` | 460 × 等比 | 100～212 KB | 后台预览窗口（230px 宽，2x 屏需要 460） |
| `<id>.png` | 750 ×（最高 5144） | 0.78～1.86 MB | 只有点「查看大图」才请求 |

两档共用一个 location，所以 `$preview_cache` 分流、`=404`、安全头对两者同样生效，
**不需要**为缩略图另写规则。但发版时必须两档一起传：只传原图不会报任何错，
页面照样能开，只是列表窗口退回拉整张 1～2 MB 图，切一次风格卡一下。
`deploy_frontend.sh` 已逐组合核对两个文件都存在，线上自检也两档都探：

```bash
curl -sI "https://<域名>/theme-previews/default--default.thumb.png?cb=$RANDOM" \
  | grep -iE 'content-type|cache-control'
# 期望 image/png + public, max-age=31536000, immutable
```

> 缩略图**不是**原图的裁剪或低清版，而是整张按 460 宽等比缩 + 128 色量化的成品；
> 规格由 `scripts/gen_theme_previews.py` 的 `THUMB_WIDTH` / `THUMB_COLORS` 单点控制，
> 并写进 `manifest.json` 的 `thumbWidth` / `thumbColors` 做快照对账。
> 重出图：`python3 scripts/gen_theme_previews.py`（需要 ImageMagick，缺了会直接报错不静默跳过）。

**发版后的额外一步**：`scripts/deploy_frontend.sh` 现在会逐张核对
`dist/theme-previews/` 与 `manifest.json` 的组合键是否齐全（缺一张直接 `die`），
并在自检段探测线上 `default--default.png` 必须是 `200 image/png`——
拿到 `text/html` 就说明图没传上去、或者被缓存成了 SPA 壳。

### 5.2.7 公开只读接口：默认关闭的可选短缓存

> **当前基线（2026-12-13 起）**：`public_cache_ttl_seconds` 默认 `0`，公开 GET
> 一律发 `no-store`，新装**不需要**在 EdgeOne 建任何公开接口缓存规则。下面 60 秒是
> **显式开启后**的行为，保留为可选能力的配置与验收说明。
>
> **线上运行值（2026-12-23 起）**：两站均已在后台「系统设置 → 小程序 → 公开接口缓存时长」
> 显式设为 `60` 秒（含 `/api/public/portal-companies` 在内的 6 条公开 GET 发
> `Cache-Control: public, max-age=60, s-maxage=60`；错误响应仍不发缓存头）。新装默认值
> 仍为 0；后台改内容后不想等 TTL 过期，点「立即刷新缓存」递增 `?cv=N` 即可绕过旧副本。

名片页首屏是**4 个接口并发**：`/api/card`、`/api/home-layout`、`/api/achievements`、
`/api/services`。它们全是公开只读，内容**只由 URL 参数决定**（`staffId` / `companyId`），
没有登录态、没有任何访客相关字段——所以可以交给边缘缓存。

显式开启后，后端给 6 条公开只读接口发头（`handler/pagination.go` 的 `cdnCache`）：

```
Cache-Control: public, max-age=60, s-maxage=60
```

| 接口 | 内容由什么决定 | 挂在 handler 的哪一支 |
| --- | --- | --- |
| `/api/card` | `staffId` | `code==0`（停用/不存在两支不设头） |
| `/api/home-layout` | `companyId`（`styleId` 的授权回落已在服务端算完） | 成功分支 |
| `/api/projects` | `companyId` + `categoryId` + `limit` | 成功分支 |
| `/api/services` | `companyId` + `limit` | 成功分支 |
| `/api/achievements` | `companyId` | 成功分支 |
| `/api/public/portal-companies` | `portal_company_scope` + `q` + `page` + `size` + `cv` | 成功分支 |

**nginx 反代缓存（2026-12-23 起）**：`deploy/baota/apply_public_api_cache.py` 在两站
`extension/<域名>/*.conf` 落 `public-api-cache.conf`，用 6 条精确 `location =`
指定独立 `api_cache` 区（`proxy_cache_path` 在 `/www/server/nginx/conf/proxy.conf`）；
缓存键 `$scheme$host$request_uri`，按域名与完整查询串隔离；`proxy_cache_lock on`
防击穿；带 `Authorization` 的请求 `proxy_cache_bypass`；**不设 `proxy_cache_valid`、
不 ignore `Cache-Control`**，TTL 完全听源站——后台设 0 时发 `no-store` → nginx 与
EdgeOne 都不缓存；设正数时只缓存成功响应。响应头 `X-Cache-Status` 可直连源站核对
`MISS/HIT/BYPASS`；本机另有 `/purge-api/<路径>?<参数>` 单条清理入口，日常失效仍优先
用后台「立即刷新缓存」递增 `?cv=N`。

**为什么两个 TTL 都发**：`s-maxage` 才是共享缓存（CDN / 反代）读的那个字段，但各家
实现取哪个并不统一——只发 `s-maxage`，遇到只读 `max-age` 的地方就等于没配，表现为
「头看着对、边缘一直不命中」这种**零报错**的静默失效（CF 时代的表现是 `cf-cache-status: DYNAMIC`）。两个都发
同样的值，谁读都对。反过来只发 `max-age` 也不行：拿不到「只给共享缓存、不给端上」
的语义（虽然小程序 `wx.request` 本来就不利用 HTTP 缓存，等于白搭）。

**为什么只在成功分支发**：`code != 0` 的几支（员工不存在 / 名片已停用 / 企业停用 /
查询失败）**一个缓存头都不能带**。错误响应一旦带上 `Cache-Control`，边缘会把故障
一起缓存 60 秒——「员工不存在」被缓存一分钟事小，接口抖动期间把 500 缓存住才是灾难。

守门：`backend/internal/handler/public_list_test.go` 的 `TestPublicListCacheHeader`
逐条断言「成功分支两个 TTL 都在」+「错误分支一个头都没有」，并且每条都先确认
`code` 真的是期望的那个值（否则会验到另一条路径上去）。
`tools/nginx-check` §3.7 则让桩后端在 `/api/card` 自己发 `Cache-Control`，断言 nginx
**原样透传**且**只有一个**该头。

> ⚠️ **不要为了「保险」在 nginx 的 `/api/` 段里补 `add_header Cache-Control`**。
> 三份配置的 `/api/` 段和 server 级都没写过这个指令，后端头是**原样透传**的。
> 一旦补上，实测后果是双份：① 响应里出现两个 `Cache-Control`（CDN 取哪个不确定）；
> ② 触发 `add_header` 继承陷阱——该 location 里没有重声明安全头，**server 级那 5 个
> 头整组失效**（反向验证时 §3.3 的 4 条安全头断言一起变红）。
> 要改 TTL 就改后端 `cdnCache` 的秒数，别在 nginx 侧叠。

#### 当前（EdgeOne）：逐条白名单，绝不 `/api/*`

默认关闭时无需建规则；显式开启 TTL 后，EdgeOne 虽遵循源站 `Cache-Control`，但公开接口能否入缓存仍由边缘缓存规则决定。
配置原则与 CF 时代一致，且**没有 `cf-cache-status` 可看**，必须靠行为验收：

| 约束 | 当前做法 | 破了的后果 |
|---|---|---|
| 只缓存六条公开 GET | 在 EdgeOne 缓存规则里按**精确路径**加 `/api/card`、`/api/home-layout`、`/api/projects`、`/api/services`、`/api/achievements`、`/api/public/portal-companies` | 用 `/api/*` 兜底会把管理端接口圈进来；一旦有人给管理端 GET 加缓存头就是跨租户串号 |
| 用「等于」不用「通配符」 | `/api/projects*` 会连带覆盖 `/api/projects/:id` | 详情接口刻意不缓存，改完要立刻验 |
| 查询串参与缓存键 | 确认 EdgeOne 缓存键包含 query string | `?staffId=1/2` 折叠成同一对象，甲的名片发给乙的访客 |
| 只缓存成功响应 | 后端只在 `code==0` 发头；错误分支无 `Cache-Control` | 故障被缓存 60 秒 |

**EdgeOne 生效验证**（没有 `cf-cache-status`，看头的行为）：

```bash
BASE="https://<域名>"
for p in "/api/card?staffId=1" "/api/home-layout?companyId=1" \
         "/api/projects?companyId=1" "/api/services?companyId=1" \
         "/api/achievements?companyId=1"; do
  curl -s -o /dev/null -D- "$BASE$p" | grep -iE '^HTTP/|cache-control|^age:'
done
# 前置：已显式开启 TTL（例如下面用 60）；期望五条 200 + max-age/s-maxage=60，重复请求命中且 age 递增
# 若只有头、重复请求每次都回源 → 边缘规则没配上（不是 CF 的 DYNAMIC，但同样等于没生效）

# 错误分支 & 管理端必须每次回源、无 cache-control
curl -s -o /dev/null -D- "$BASE/api/card?staffId=999999" | grep -iE '^HTTP/|cache-control'
curl -s -o /dev/null -D- "$BASE/api/admin/login"          | grep -iE '^HTTP/|cache-control'
```

#### 历史：CF 时代的 Cache Rule（回滚参考，当前部署不要照做）

CF **默认不缓存 JSON**，`/api/*` 一律 `DYNAMIC`；后端发的头只是「允许缓存」，
还得有一条规则把它变成「要缓存」。

| 项 | 值 |
|---|---|
| 规则名称 | `公开接口短缓存`（别留模板默认名，排查时要靠它认） |
| 匹配 | 字段 **URI 路径** + **等于**，五条用「或」并列：`/api/card`、`/api/home-layout`、`/api/projects`、`/api/services`、`/api/achievements` |
| 缓存资格 | 符合缓存条件 |
| 边缘 TTL | **使用缓存控制标头（如果存在），否则绕过缓存** |
| 浏览器 TTL | **接受源服务器 TTL** |
| 状态代码 TTL | 留空（默认只缓存 200/206/301/302/404 里的成功项；404 无头会落在 BYPASS） |

表达式预览：

```
(http.request.uri.path eq "/api/card") or
(http.request.uri.path eq "/api/home-layout") or
(http.request.uri.path eq "/api/projects") or
(http.request.uri.path eq "/api/services") or
(http.request.uri.path eq "/api/achievements")
```

> ⚠️ **三条硬约束，破一条就是事故**：
>
> 1. **绝不写成 `/api/*`**。管理端接口全在 `/api/` 下，它们带 `Authorization` 但
>    **不带** `Cache-Control`。今天的语义是「没头 → 绕过缓存」所以看着安全，但这等于
>    把「管理端响应能不能被缓存」交给了一条路径通配符——将来任何人给某个管理端 GET
>    顺手加上 `cdnCache`，就是**跨租户数据串号**（CF 的缓存键不含 Authorization）。
>    缓存资格必须逐条白名单，不能用通配符兜。
> 2. **用「等于」而不是「通配符」**。`/api/projects*` 会连带覆盖
>    `/api/projects/:id`（详情接口刻意没挂缓存头：后台改完详情要立刻能验）。
>    虽然它没头会落到 bypass，但把不该有资格的路由圈进规则，就是给自己埋雷。
> 3. **Cache Level 必须是 Standard**。默认就是；但若为了省命中率改成
>    「Ignore query string」，`?staffId=1` 和 `?staffId=2` 会折叠成同一个缓存对象——
>    **甲员工的名片会被发给找乙员工的访客**，而且零报错。同 §5.2.6。

#### 生效验证（CF 历史，仅回滚参考；当前用上面的 EdgeOne 验证块）

```bash
# 1) 后端确实在发头（命中/未命中都要看，别只看 HIT）
curl -sI "https://<域名>/api/home-layout?cb=$RANDOM" | grep -iE 'cache-control|cf-cache-status'
# 期望 cache-control: public, max-age=60, s-maxage=60

# 2) 同一 URL 连打三次：第 1 次 MISS，之后 HIT，age 递增
for i in 1 2 3; do
  curl -s -o /dev/null -D- "https://<域名>/api/card?staffId=1" | grep -iE 'cf-cache-status|^age:';
  sleep 2;
done

# 3) 错误分支绝不能被缓存：没有 cache-control，且不是 HIT
curl -s -o /dev/null -D- "https://<域名>/api/card?staffId=999999" \
  | grep -iE 'cache-control|cf-cache-status'
# 期望：没有 cache-control 那一行，cf-cache-status: DYNAMIC 或 BYPASS
```

#### 线上实测结论（2026-11-13 10:41，CF 时代已生效；当前仅作历史对照）

CF 规则列表现有 5 条生效规则，第 5 条 `公开接口短缓存` 状态「活动」。列表页**看不到**
TTL 具体值、也看不到条件之间是「或」还是「与」，因此用行为验收代替目测——下面这组
结果同时把三条硬约束都证了一遍：

```bash
BASE="https://<域名>"
for p in "/api/card?staffId=1" "/api/home-layout?companyId=1" \
         "/api/projects?companyId=1" "/api/services?companyId=1" \
         "/api/achievements?companyId=1"; do
  curl -s -o /dev/null -D - "$BASE$p" | grep -iE '^HTTP/|cache-control|cf-cache-status'
done
```

| 检查 | 实测 | 说明 |
| --- | --- | --- |
| 五条成功响应 | 全部 `200` + `cache-control: public, max-age=60, s-maxage=60` + `cf-cache-status: MISS` | `MISS`（不是 `DYNAMIC`）说明五条路径**都已获得缓存资格**，也反证表达式里五条路径齐全、用「或」并列 |
| 同一 URL 连打 3 次 | `MISS → HIT(age:1) → HIT(age:3)` | 边缘缓存真的在命中，TTL 跟着源站走 |
| `?staffId=999999` 错误分支 | `cf-cache-status: BYPASS`，**无** `cache-control` | 边缘 TTL 确实是「使用缓存控制标头，否则绕过缓存」，故障没被缓存 |
| `/api/admin/login` | `cf-cache-status: DYNAMIC` | 没有用 `/api/*` 兜底，管理端没获得缓存资格 |
| `?staffId=1&v=a` 与 `&v=b` | 两次都 `MISS` | Cache Level = Standard，查询串进缓存键，`staffId` 不会串号 |

> **判据提醒**：`MISS` 与 `DYNAMIC` 是两回事——`MISS` = 有缓存资格、这次没命中；
> `DYNAMIC` = 根本没资格、永远不会命中。规则没配上时五条接口会是 `DYNAMIC`，
> 只盯着 `cache-control` 头是对的，会误判成「已经生效」。

#### 代价与例外

- **可见代价（仅显式开启后）**：后台改了职务 / 业务服务后，访客最长要等所设 TTL
  才看到；管理员改完立刻扫码验证最容易误判成「没生效」。默认 0 = 不缓存、不存在这个等待；
  TTL 可在「系统设置 → 小程序 → 公开接口缓存时长」调整（0~3600 秒）；
  想立即看到新内容，点该页顶部「立即刷新缓存」——后端递增缓存版本号，小程序换
  `?cv=N` 缓存键绕过 CDN 旧副本，不必等过期也不用清设备缓存。
- **`/api/team` 刻意不缓存**（不在上面 5 条里）：它是路由决策（裸启动落名片墙还是
  某个员工的名片），管理员改完设置立刻扫码验证，缓存 60 秒会让他反复改、反复验，
  越查越乱。看到「为什么别人都缓存了它没有」时，别当成漏配。
- **收益集中在「重复打开同一张名片」**：小程序 `wx.request` 不利用 HTTP 缓存，所以
  端上一点便宜都占不到；省下的是 CF 节点那一次跨境回源（实测一次往返约 300～400ms）。

### 5.3 首屏 TTFB：HTML 不缓存 = 每次全页加载都回源（**历史结论 · CF 时代**）

> **当前基线见 §5.0**：EdgeOne 国内节点回国内源站，实测首页 TTFB 0.24～0.77s
> （`docs/dns-migration-edgeone.md` §八），不再有跨境往返；源站 HTML 仍是 `no-cache`，
> 不建议为了省这几百毫秒去缓存 HTML（发版旧壳风险大于收益）。本节的 CF 规则仅回滚时参考。

实测（Cloudflare 境外节点 → 国内源站，5 次）：

```
/          TTFB 0.96s / 1.05s / 1.15s / 1.19s / 1.63s   ← 中位约 1.1s
index.html 717 字节
```

717 字节要 1.1 秒，说明时间全花在**跨境回源**上，跟体积无关。`cf-cache-status: DYNAMIC`
每次都出现——CF 默认不缓存 HTML，所以每一次「首次进入 / F5 / 从微信深链打开」都要
等一个完整的中国—海外往返。

**影响面要说清**：SPA 内部跳转不重新加载 HTML，所以这只影响首屏那一次。登录后
在后台点来点去不会重复付这个成本。真正被拖慢的是「点开链接的第一下」。

想压下去只有一条路——让 CF 也缓存 HTML：

| 项 | 值 |
|---|---|
| 规则名称 | `HTML 边缘短缓存` |
| 匹配 | 字段 **URI 路径** + 等于 + `/` ；再加一条 **或** 等于 `/index.html` |
| 缓存资格 | 符合缓存条件 |
| 边缘 TTL | 忽略缓存控制标头，使用此 TTL → **60 秒**（不要设长） |
| 浏览器 TTL | **留空**（源站已发 `no-cache`，浏览器侧必须保持每次校验） |

> ⚠️ **前置条件：发版上传 `dist` 时不要清空 `assets/` 目录。** 边缘可能还在发
> 60 秒内的旧壳，旧壳引用的是旧 hash 文件名——文件被删掉，用户看到的就是白屏。
> Vite 产物文件名带内容 hash，新旧共存不会冲突，占几百 KB 而已。
> 做不到这点就别开这条规则：宁可每次多等 1 秒，也不要白屏。

**代价**：发版后最长 60 秒内，新访客可能拿到旧壳。因为旧资源还在，旧壳能正常工作，
只是看到的不是最新版——对 SPA 来说这是常规取舍。要「发版即时生效」，就保持现状。

验证：`curl -sI https://<域名>/ | grep -iE 'cf-cache-status|age'`，第二次起应为
`HIT` 且 `age` 递增；TTFB 应从 ~1.1s 降到 0.2–0.3s。

> ✅ **已上线并验证（2026-11-03）**：`/` 与 `/index.html` 两分支均 HIT、
> `age` 连续递增、热 HIT TTFB 0.26–0.33s（此前 ~1.1s）。
> 排障笔记（这次踩的）：① 用 **GET** 验证而非 `-I`（HEAD 会被 CF BYPASS，
> 看不出缓存行为）；② 本站双栈，curl 在 IPv4/IPv6 边缘间轮换——**每个边缘
> 独立缓存**，刚配置完时某一边缘 MISS 是冷启动不是规则失效，用
> `-w '%{remote_ip}'` 看边缘 IP 再下结论。

### 5.4 真实客户端 IP：`real_ip` + `TrustedProxies` 是一条链，缺一环就整条断

访客 IP 要传到业务代码，中间有四跳，**任何一跳断掉，`c.ClientIP()` 拿到的是边缘节点 IP**：

```
浏览器 → EdgeOne → nginx（源站） → Go 后端
         EO-Connecting-IP   real_ip 改写     TrustedProxies 采信
```

| 跳 | 配置位置 | 不配的后果 |
|---|---|---|
| ① EdgeOne 注入 `EO-Connecting-IP` | EdgeOne 回源默认行为，无需配置 | — |
| ② nginx 采信它 | `set_real_ip_from 0.0.0.0/0; set_real_ip_from ::/0; real_ip_header EO-Connecting-IP; real_ip_recursive on;` | `$remote_addr` 是 EdgeOne 节点 IP（只有几个地址） |
| ③ nginx 覆盖着传给后端 | `proxy_set_header X-Forwarded-For $remote_addr;` | **追加**（`$proxy_add_x_forwarded_for`）会让客户端自带的伪造 XFF 留在左侧 |
| ④ 后端只信 ③ 的来源 | `TRUSTED_PROXIES`（缺省回环 + RFC1918） | gin 缺省信任一切，直接取 XFF **最左**一项 = 完全由客户端决定 |

**免费版拿不到官方回源 IP 段**，所以 ② 只能信任所有来源（配合 §5.6 的头存在性校验）。
代价是伪造 `EO-Connecting-IP` 可以影响 real_ip 结果；要真正锁死需升级到支持「源站防护」的
套餐或做回源双向认证。这是**已知取舍**，不是配置疏漏（见 `docs/dns-migration-edgeone.md` §六）。

**为什么 ③ 必须是「覆盖」而不是「追加」**：`$proxy_add_x_forwarded_for` 的语义是
`$http_x_forwarded_for + ", " + $remote_addr`。客户端随手带一个
`X-Forwarded-For: 1.2.3.4`，后端按「从右往左跳过可信代理、取第一个不可信」的规则算出来
的仍然是 1.2.3.4——伪造成功，**登录限流按伪造 IP 分桶，等于可以无限爆破**。

#### 怎么验证 ②③④ 都生效

```bash
# ②：确认 nginx 编译进了 realip 模块（宝塔默认有）
nginx -V 2>&1 | tr ' ' '\n' | grep realip

# ②：确认实际生效的配置（nginx -T 打印 include 展开后的完整配置）
nginx -T 2>/dev/null | grep -E 'set_real_ip_from|real_ip_header'
# 期望：0.0.0.0/0、::/0 两条 + real_ip_header EO-Connecting-IP

# ③：从本机经 EdgeOne 访问一次，再看访问日志第一列
tail -f /www/wwwlogs/weichuan.ziyuanxingqiu.cn.log
# 期望：第一列是真实访客 IP（如 183.199.48.220），不是 EdgeOne 节点 IP
```

> ⚠️ **CF 的旧判据不要再用**：「伪造 `CF-Connecting-IP` 无效」只说明旧 real_ip 采信网段生效，
> 与 EdgeOne 无关。EdgeOne 下伪造头确实可能被采信（免费版取舍），**不要用这条去证明安全性**；
> 防直连靠 §5.6 的 `EO-Connecting-IP` 存在性 403。
>
> 判别 ② 是否配置，最可靠的是**读配置**（上面的 `nginx -T`），其次是看访问日志第一列
> 是否出现真实访客 IP（而不是 `112.28.x.x` / `117.163.x.x` / `111.42.x.x` 这类 EdgeOne 节点段）。

#### 后端侧：不需要改代码，但要知道缺省值

`backend/internal/config/config.go` 的 `DefaultTrustedProxies` 是「回环 + 三类私有网段」，
同机 nginx（`127.0.0.1`）落在里面，所以**默认就能正确工作**。三种情形要显式覆盖：

| 场景 | `TRUSTED_PROXIES` |
|---|---|
| nginx 与后端同机（本仓库默认） | 不设，用缺省值 |
| 后端在另一台内网机器 / 云 LB 后面 | 加上那台的 IP 或 CIDR，如 `10.0.0.5/32` |
| 后端直接对公网（前面没有反代） | `none` —— 完全不读转发头 |

设错的两种表现都要能认出来：

- **收得比实际松**（含 `0.0.0.0/0`）：启动日志出现 `You trusted all proxies, this is NOT safe`，
  限流可被伪造头绕过；
- **收得比实际紧**（例如 `none` 但前面确有 nginx）：全站访客被算成同一个 IP、共用一个桶，
  **一个人就能把整站登录限流打满**。表现是「我没试几次就提示登录过于频繁」。

## 5.5 全站不可索引：后台不能被搜索引擎收录

管理后台（`/login`、`/employees`、`/apply/*`、平台管理…）**没有一个页面应该进索引**：
它们全部需要登录，被收录了就是死链；更糟的是搜索结果里会暴露后台的路径结构
（`/api/admin/companies` 这类名字直接告诉别人哪里有接口）。

三道防线，**三道都要**，因为各自的失效场景不同：

| 防线 | 位置 | 挡住什么 | 失效场景 |
|---|---|---|---|
| ① `robots.txt` | `frontend/public/robots.txt` → 构建进 `dist/robots.txt` | 守规矩的爬虫根本不进来 | 外链、聊天软件预览、恶意爬虫**不看** robots.txt |
| ② `X-Robots-Tag` 响应头 | `nginx-site.live.conf`（server 级 + 每个带 `add_header` 的 location） | 已经抓到页面的爬虫不索引 | 某个 location 有 `add_header` 却漏了这一行 → 该路径整组失效 |
| ③ `<meta name="robots">` | `frontend/index.html` | 上面两层都失效时的兜底 | 只对 HTML 生效，且需要爬虫执行到 `<head>` |

### 为什么 robots.txt 不能只写在 nginx 里

写成 `location = /robots.txt { return 200 "Disallow: /"; }` 也能用，但**内容就脱离了版本控制**，
下次换服务器/换人接手就丢了。放在 `frontend/public/` 里跟着构建产物走，发版即生效，无需碰服务器。

要注意的坑：**`robots.txt` 不存在时不会 404，而是被 SPA 兜底成 `index.html`**（`200 text/html`）。
所以「访问 robots.txt 有内容」不代表它是对的，必须看 `content_type`：

```bash
curl -s https://<域名>/robots.txt -o /dev/null -w '%{content_type}\n'   # 必须 text/plain
curl -s https://<域名>/robots.txt | grep -c 'Disallow: /'                # 必须 ≥ 1
```

### `X-Robots-Tag` 为什么要在 5 个地方写

又是 `add_header` 的整组继承：`/assets/`、`/index.html`、`/uploads/`、`/uploads/p/wxacode/`
这四个 location 各自有 `add_header`（缓存头），server 级那组对它们**完全失效**。
漏一个的表现很隐蔽 —— 页面照样打不开索引？不，只有那一条路径能被索引，而它恰好是
`/index.html`，也就是**所有 SPA 深链**（`/console/companies` 等）的响应。

不变量是「任何响应都带这 4 个头」，`~/nginx-check/verify.sh` 的第 10 节逐路径断言它。
反向验证做过：删掉 `location = /index.html` 里的那一行，`/`、`/index.html`、
`/console/companies` **三条同时变红** —— 这也顺带证明了 `try_files ... /index.html`
是内部重定向，会重新走 location 匹配、继承 `= /index.html` 那组的头。

### 已经被收录了怎么办

`Disallow: /` 只能阻止**再次抓取**，不会把已有条目从索引里删掉（Google 拿不到页面内容，
会保留一条「无摘要」的旧记录）。真发生了要走 Google Search Console 的
「移除网址」工具，或用 `410` 响应明确告知已删除。上线前就配好这三道防线，就不用处理这些。

### 以后要开官网 / 公开名片页时

必须**同时**做三件事，少一件新站就永远进不了搜索：

1. `frontend/public/robots.txt` 里把那个路径从 `Disallow: /` 放出来（改成只 disallow 后台路径）；
2. 给公开页单独一个 server 块或 location，**不要**继承 `X-Robots-Tag`（或在那个 location 里
   显式 `add_header X-Robots-Tag "all"`）；
3. `index.html` 的 `<meta name="robots">` 必须去掉 —— 现在它是全站写死的 `noindex`，
   **同一个壳服务两个用途时这条最先出问题**。公开页建议独立入口（独立 `index.html`）。

## 5.6 源站仅允许 EdgeOne 回源（堵住「直连源站绕过 CDN」）

**痛点**：源站 443 对全网开放，任何人 `curl -k https://<源站IP>/ -H 'Host: <域名>'` 都能拿 200，
EdgeOne 的缓存 / 防护全部被绕过，等于没上 CDN。

### 当前做法：检查 EdgeOne 回源头，不用 `allow/deny`

EdgeOne 回源默认携带 `EO-Connecting-IP`；免费版**没有官方回源 IP 段**可用
（「源站防护」是付费功能），所以用头存在性做**缓解**：

```nginx
# 放在 80→443 跳转之前（server 级），只改目标站点的 vhost
if ($http_eo_connecting_ip = "") { return 403; }
```

- 经 EdgeOne → 有头 → 放行；直连源站 IP → 无头 → 403；
- **这是缓解不是绝对安全**：头可伪造（实测直连加假头仍 200），挡的是无脑直连，不是有备而来的攻击者；
- 同机的其他域名（app / faka / km / m / ylb）不要一起加，否则直连全断；
- 回滚：删这 4 行 + `nginx -t && /etc/init.d/nginx reload`（这台机 `systemctl` 管不了 nginx）。

### 历史做法：`geo` + `$is_cf`（已删除，仅回滚 CF 时参考）

CF 时代用 `geo $realip_remote_addr $is_cf` 匹配官方 CF 网段 + `if ($is_cf = 0) { return 403; }`。
NS 迁到 DNSPod 后这些网段不再有意义，`dns-migration-edgeone.md` §七已从 weichuan 的 vhost
删除整套 geo / set_real_ip_from / `CF-Connecting-IP`。**不要照着旧模板再粘回来**。

### 验证

```bash
# ① 经 EdgeOne：期望 200
curl -s -o /dev/null -w '%{http_code}\n' https://<域名>/
# ② 直连源站 + 伪造 Host：期望 403
curl -sk --resolve <域名>:443:<源站IP> https://<域名>/ -o /dev/null -w '%{http_code}\n'
# ③ 直连 + 假 EO 头：会 200 —— 这是已知取舍，不是配置失效
curl -sk -H 'EO-Connecting-IP: 1.2.3.4' --resolve <域名>:443:<源站IP> \
  https://<域名>/ -o /dev/null -w '%{http_code}\n'
```

### 防火墙层（可选）

nginx 层拦截时端口仍「开着」（TLS 握手能完成，只是被 403）。要连握手都不给，可在防火墙限制
443 来源；但免费版拿不到官方回源 IP 段，**填猜测网段会把 CDN 回源一起挡掉**——宁可保持开放
并接受上面的缓解。回滚：`firewall-cmd --permanent --add-port=443/tcp && firewall-cmd --reload`。

## 5.7 SPA 兜底 404（未匹配路径不再误返 200）

**问题**：原来 `location / { try_files $uri $uri/ /index.html; }` 把所有未匹配路径都兜底成 `index.html` + 200，
导致 ① 扫描器扫 `/auth.json`、`.credentials`、`backup.env` 等敏感路径时看到 200（误报「找到文件」）
② 缺失的 `/assets/*.js` 返回 HTML 触发 MIME 错 ③ 日志被污染。

**修复**（`deploy/baota/nginx-site.live.conf` 的 SPA 段，已脱离宝塔「伪静态」面板 include）：
```nginx
location / {
    try_files $uri $uri/ @spa;
}
location @spa {
    if ($http_accept ~* "text/html") { rewrite ^ /index.html last; }  # 浏览器导航 → 回落壳
    return 404;                                                        # 其余 → 真 404
}
```
效果：浏览器导航深链（`/login`、`/console/companies`，`Accept: text/html`）仍是 200 + SPA 壳；
非 HTML 请求（`/auth.json`、`.env`、扫描器、缺失静态资源）一律 404。深链刷新不受影响。

### 验证（必须用服务器 localhost，别从本机直连公网 IP）

⚠️ **不能在你的笔记本上 `curl 公网IP/路径` 验证**：本站开了 EdgeOne 防直连
（`if ($http_eo_connecting_ip = "") { return 403; }`），裸直连会被挡在 HTTP 最前面，
**根本走不到 SPA 逻辑**。正确做法：SSH 进服务器，用 `127.0.0.1` 并手动补上 EO 头：

```bash
# 非 HTML 请求 → 期望 404（旧版会返 200 壳子，这是修复的标志）
curl -sk https://127.0.0.1/auth.json -H 'Host: weichuan.ziyuanxingqiu.cn' \
  -H 'EO-Connecting-IP: 127.0.0.1' -o /dev/null -w '%{http_code}'   # 期望 404

# 浏览器导航深链（Accept: text/html）→ 期望 200 + SPA 壳
curl -sk -H 'Accept: text/html' https://127.0.0.1/console/companies \
  -H 'Host: weichuan.ziyuanxingqiu.cn' -H 'EO-Connecting-IP: 127.0.0.1' \
  -o /dev/null -w '%{http_code}'   # 期望 200
```
两个结果符合预期即修复生效。本地桩装置（`tools/nginx-check/` 的 `gen_site.py`+`verify.sh`）另有行为断言覆盖此修复。

⚠️ 部署时顺手把宝塔「伪静态」设为「无」：本配置已删掉面板伪静态的 `include`，若面板伪静态仍是
Vue/React 模板，日后在面板改其它设置（如 SSL）时可能自动重新插入 `location /` → 与 `@spa` 段冲突 →
nginx 启动失败。设为「无」即可永久避免。

## 6. MySQL / PostgreSQL parity 验证（上线前必做，约 10 分钟）

项目测试默认跑 SQLite，而生产可能是 MySQL 或 PostgreSQL——**本仓库有真实前科**：`ON CONFLICT DO NOTHING` 在 SQLite 测试全绿，但 MySQL 不支持该语法（生产登出会 500）；PG 侧也踩过 `CAST(x AS CHAR)` 静默截断成首字符、`sys_setting.value` 是 TEXT 不能 `+ 1` 这类「不报错但结果错」的坑。上线前必须用真实目标库把 parity 跑绿：

```bash
# 起一个一次性 MySQL 8.0（跑完即可删；也可指向测试库）
docker run -d --name parity-mysql -p 13306:3306 \
  -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=weichuan_test mysql:8.0

cd backend
TEST_MYSQL_DSN='root:root@tcp(127.0.0.1:13306)/weichuan_test?charset=utf8mb4&parseTime=true' \
  go test ./... -v
```

预期：`TestAPIFlowMySQL` / `TestMySQLMigrations` 由 SKIP 转为 **PASS**，其余用例不变
（设了 DSN 后 `internal/setup` 的 `TestInstallMySQLEndToEnd` 也会真跑，它自建并删除
`weichuan_test_inst` 库，不会污染上面的测试库）。全绿再上线。

生产走 PostgreSQL 时同样跑一次（一次性 PG 容器，跑完即可删）：

```bash
docker run -d --name parity-postgres -p 15432:5432 \
  -e POSTGRES_PASSWORD=root -e POSTGRES_DB=weichuan_test postgres:16-alpine

cd backend
TEST_POSTGRES_DSN='host=127.0.0.1 port=15432 user=postgres password=root dbname=weichuan_test sslmode=disable' \
  go test ./... -v
```

预期：`TestAPIFlowPostgres` / `TestOpenPostgres` / `TestBumpPostgres` /
`TestInstallPostgresEndToEnd` 由 SKIP 转为 **PASS**
（四者分别钉住「同一套 API 断言」「DSN 形态判定」「TEXT 列版本号原子递增」「安装向导 PG 全流程」）。

> 本机需 Go ≥ 1.26（见 `backend/go.mod`）。**CI 已常驻两道门禁**：
> `backend-mysql` job（2026-11-09 起）用 `mysql:8.0` service 容器，
> `backend-postgres` job（2026-11-28 起）用 `postgres:16-alpine` service 容器，
> DSN 都写在 job 的 `env` 里，**不再需要**在仓库 Settings → Variables 配
> `TEST_MYSQL_DSN` / `TEST_POSTGRES_DSN` 或准备 runner 公网可达的数据库。
> 每一步还额外断言用例确实 `--- PASS`，防止「绿着 Skip」。
> 本节命令保留给本地/客户现场复现用。

## 7. 挂上运维任务

```cron
# 每天凌晨 3 点全量备份（按 DB_DRIVER 选 mysqldump / server backup / pg_dump -Fc → gzip → 保留 7 天）
0 3 * * * cd /path/to/repo && DB_DRIVER=postgres scripts/backup.sh >> /var/log/weichuan-backup.log 2>&1

# 每分钟告警检查（healthz 本地探活 / 5xx / 备份新鲜度 / 外部拨测 / 授权到期 / 迁移失败，
# webhook 换成实际机器人地址）
* * * * * cd /path/to/repo && ALERT_WEBHOOK="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxx" \
  HEALTH_URL=http://127.0.0.1:8080/healthz/ready \
  EXTERNAL_URL=https://你的域名/healthz/ready \
  LOG_FILE="$(docker inspect -f '{{.LogPath}}' weichuan-backend)" \
  BACKUP_DIR=/path/to/repo/backups \
  scripts/alert_check.sh >> /var/log/weichuan-alert.log 2>&1
```

R3 的备份新鲜度按后缀扫 `*.sql.gz` / `*.db.gz` / `*.dump.gz`（对应三种形态），
且不钉 `weichuan-` 前缀——文件名前缀是 `DB_NAME`，自定义库名也照样能报警。

`EXTERNAL_URL` 是**外部拨测**（R4）：从对外域名访问 `/healthz/ready`，覆盖本地探活看不到的
那一半故障——域名没解析、443 没放行、证书过期、反代 upstream 挂了。同时校验响应耗时
（`EXTERNAL_MAX_MS`，默认 3000ms）与证书剩余有效期（`CERT_MIN_DAYS`，默认 14 天），
且须连续 `EXTERNAL_SLOW_STREAK`（默认 2）次超阈值才告警——2026-12-24 实测 EdgeOne 免费版回源
偶发单次 2.3s 尖峰、随后 120 次全在 606ms 内，单次告警纯属误报，故抬高阈值并加连续判定。
不填该项则 R4 跳过（已用 UptimeRobot 之类外部拨测服务的部署可以不填，避免重复）。

慢告警（`external_slow`）会附五段耗时分解：`DNS / TCP / TLS / 回源+后端 / 传输`，并同时探一次
同机 `HEALTH_URL` 做对照，按主导阶段给出归因——本机快、公网慢就报「瓶颈在 CDN 回源/反代，
别查后端」；本机也慢才报「先查后端自身」。五段取**同一次 curl** 的累计计时相减，
不是分五次测（分次测会把链路抖动算成某一段慢）。2026-11-30 一次 3081ms 告警的实测分解：
DNS 3ms / TCP 190ms / TLS 250ms / 回源+后端 2640ms / 传输 0ms，本机回环 1ms。

**所有归因分支都带「本机后端 Xms 正常/也慢」**：2026-11-30 一次 8169ms 告警的 TCP 主导分支
漏了这句（DNS 0ms / TCP 4204ms / TLS 561ms / 回源+后端 3402ms），收到的人仍会去查后端；
事后 15 次采样 TCP 全在 182–257ms、ping 边缘 IP 零丢包，是瞬时链路抖动而非防火墙持续拦截。
因此 TCP 主导时归因指向服务器→CDN 边缘链路的丢包重传 / 任播路由抖动，提示先 ping 边缘 IP
看丢包与 RTT，而不是笼统的「先查防火墙与链路」——后者若持续存在，后续采样会一直失败。

> 外部拨测只从「本机之外」发起，仍可能漏掉「机房出口正常、某运营商不通」这类区域性故障。
> 真要盯全国可用性，还是需要多地拨测服务；本脚本的定位是「没有监控基建也能跑起来的最小闭环」。

`LOG_FILE` 这一项还兼着 R5 授权到期（见 §8.6）与 R6 迁移失败：它扫的是日志增量，
所以必须指向**真的能读到后端 stdout/stderr** 的文件
（Docker 用 `docker inspect -f '{{.LogPath}}'`，systemd 用 `journalctl` 落盘后的文件，
SQLite 单机形态就是 `nohup` 重定向的那个文件）。指错了不会报错，只会**永远不告警**——
部署完请手动验一次：`grep -E '\[LICENSE\]\[EXPIRING\]|\[MIGRATE\]\[FATAL\]' "$LOG_FILE"` 有输出才算接上了。

**R6 为什么必须有**（2026-11-30 事故）：迁移按文件名顺序执行，失败即停且不记账，
但后端**不终止启动**——`listen :8080` 并不代表版本完整。当天 0068 前置检查失败后，
0069–0071 全部没跑，`leads` 表不存在，运行期报 `Error 1146`，而发版门禁只比文件名，
文件齐就放行，完全拦不住。R6 扫启动日志里的 `[MIGRATE][FATAL]` 并推送，
用独立的偏移量与冷却键，不会和 R2 / R5 互相吞告警。
发版后请确认日志流接上：`grep '\[MIGRATE\]' "$LOG_FILE" | tail -3` 应能看到版本已最新的记录；
告警规则本身的接线由 `scripts/selftest_alert_check.sh` 在 CI 里自检（26 例，含 R4 慢告警五段分解、本机对照与 TCP 瞬时链路归因）。

## 8. 小程序侧切换（提审前）

1. 接口基址：本仓库 `miniprogram/utils/config.ts` 已预填生产种子 `https://weichuan.ziyuanxingqiu.cn`（首次冷启动即可连后端）；正式基址仍由后台「系统设置 → 小程序 → 小程序接口地址」（`miniprogram_base_url`）下发覆盖，二者一致即可。若换域名，改这一处（或后台下发）并重新打包小程序；改完清一次小程序缓存再验证。
2. 微信公众平台 → 开发管理 → 开发设置 → 服务器域名：
   - `request` 合法域名：`https://weichuan.ziyuanxingqiu.cn`
   - `uploadFile` 合法域名：`https://weichuan.ziyuanxingqiu.cn`（头像上传）
   - `downloadFile` 合法域名：同上（如用到）
   - **域名必须已备案；每月修改次数有限，一次填对。**
4. 业务域名（同页「业务域名」）与 CDN 媒体域名分开看，别混成一件事：
   - 硬规定只管**服务器域名**（上面四项）：必须备案 + `https` + 不能带端口或 IP。
   - 媒体资源（`<image>` / `<video>` 的 `src`）历史上**不校验业务域名**，填了 CDN 域名即可加载；换成 `http://` 也能加载，但微信在收紧（基础库 3.8.7 起 `image` 在开发版 / 体验版已不支持 http 图片，**开发者工具实测 3.17.4 直接报 `图片链接 <URL> 不再支持 HTTP 协议，请升级到 HTTPS` 并裂图**，见 `miniprogram/README.md` §develop 走 HTTP 那一节），**生产环境一律用 https**。
   - 有一处官方运营答复与上面不同口径：视频地址要求**业务域名 + 服务器域名（`downloadFile`）同时配置**。这条不是组件文档里的硬规定，但**配了两处不会有副作用**，遇到「后台正常、真机黑屏」又查不出别的原因时，照这条补齐再试。
   - 视频号档（`channel-video`）**不需要**把 `channels.weixin.qq.com` 之类加进任何白名单——它是原生组件，不走网络请求。
3. **开发管理 → 用户隐私保护指引**（微信审核必查项，漏了会被打回）：代码侧调用的隐私接口必须逐个声明对应类型——

   | 代码里的调用 | 需声明的隐私类型 |
   |---|---|
   | `wx.chooseMedia`（头像 / 海报背景选图） | 收集你选中的照片或视频信息 |
   | `<input type="nickname">`（微信昵称，2026-10-27 起取代 `wx.getUserProfile`） | 收集你的昵称、头像 |
   | `<button open-type="chooseAvatar">`（微信头像） | 收集你的昵称、头像 |
   | `wx.saveImageToPhotosAlbum`（海报存相册） | 使用你的相册（仅写入）权限 |
   | `wx.setClipboardData`（复制手机号 / 邮箱） | 读取你的剪切板 |
   | `wx.addPhoneContact`（存名片到通讯录） | 使用你的通讯录（仅写入）权限 |
   | `wx.login` 换 openid | 用户标识信息（openid） |

   声明项须与代码实际调用**一致**：多声明无碍，少声明则对应接口被平台直接禁用（`errno: 112`），真机表现为「选图没反应 / 报错」。

   > **排查：小程序里点「存入通讯录」提示「功能暂不可用」**
   > 这条提示是代码专门给 `errno: 112` 准备的，说明上面表格里「使用你的通讯录（仅写入）权限」没勾，
   > 或勾了但指引未审核通过/未生效。此时**让用户点多少次「同意」都没用**——授权是用户侧的动作，
   > 声明是开发者侧的动作。控制台同时会打 `[contact] addPhoneContact 被平台禁用（隐私类型未声明）`。
   > 补声明后重新编译小程序即可，不需要改代码、不需要重新提审（声明本身要审核）。
5. 视频号渲染（`<channel-video>`）需真机 + 小程序绑定视频号；测试号下该块留空属预期内。

## 8.5 运营：试用授权与存储配额（平台 / SaaS 模式）

两件事都在「企业管理 → 授权与配额」一个弹窗里，但它们的**默认值都是"不限制"**，
这是刻意的：升级不该让存量客户突然被停服。要开始按席位/容量售卖，得显式打开。

| 想做的事 | 在哪里 | 注意 |
|---|---|---|
| 改试用口径（新开通企业自动拿到的席位与天数） | 系统设置 → 授权：`license_trial_enabled` / `license_trial_days` / `license_trial_seats`（缺省 开启 / 14 天 / 5 席） | 只影响**以后新开的**企业。已落行的授权是快照，不会跟着漂 |
| 客户续费 / 转正 / 加席位 | 企业管理 → 「授权」→ 改席位与到期日 | 到期日按 `YYYY-MM-DD` 保存，落库为**当天 23:59:59**；填过去的日期会二次确认（保存即降级只读） |
| 到期后发生了什么 | 后端 `EnforceLicense` 自动降级只读（写操作返回 `{code:2}`） | **降权是自动的，恢复不是**——必须有人来改到期日。三层提醒见 §8.6 |
| 给某个客户单独放大存储 | 企业管理 → 「授权与配额」→ 存储上限（MB，0 = 跟随全局） | 全局默认 `storage_quota_mb = 0`（不限）；单租户覆盖优先于全局 |
| 看谁占了多少 | 企业管理列表「存储」列 / 弹窗内「本企业已用」 | 口径是**自本功能启用起累计的上传量**，不含历史文件、不含覆盖写——不是磁盘真实占用 |
| 客户报"空间已用尽" | 先看该企业已用/上限；再看日志有无 `[STORAGE][WARN]` | `[STORAGE][WARN]` 表示累加失败（配额会低估），不是超额原因 |

> 存量企业的授权状态是「未配置 = 不限制」。这是合法状态，不是数据缺失——不要为了"整齐"批量补行，
> 那等于一次性把所有老客户套上席位与到期限制。

## 8.6 授权到期提醒（三层，缺一层就有人被蒙在鼓里）

授权到期是这套系统里**唯一会静默发生的降级**：`EnforceLicense` 到点自动把写操作拦成 `{code:2}`，
私有部署更是 `license.Verify` 失败、**直接拒绝启动**。两件事都发生在「没有任何报错」的前提下——
客户是某天上午突然改不了内容才知道，运营是客户打电话来问才知道。所以提醒必须自己长出来，
而且要在**三个不同的人**面前各出现一次。

| 层 | 谁看到 | 从哪来 | 前提 |
|---|---|---|---|
| 客户（企业管理员） | 后台顶部横幅：`授权 2026-11-09 到期，仅剩 7 天` + 后果 + 续费方式 | 登录后前端拉 `GET /api/admin/license` | 需要有人登录。30 天内可关（仅本次会话），7 天内 / 已过期**不可关** |
| 运营（平台超管） | 同一接口的汇总：`已过期 1 家、7 天内 2 家、30 天内 3 家` + 最多 10 家清单（过期优先，其后按剩余天数升序） | 同上，平台超管登录即见 | 同上 |
| 运维 | `[LICENSE][EXPIRING] scope=tenant company=3 name="朗汇机电" edition=trial expiresAt=2026-11-09 daysLeft=7 level=urgent` → `alert_check.sh` 的 R5 → 企业微信 / 钉钉 | 后端每天扫一次（`LICENSE_REMIND_MINUTES`，默认 1440） | **不需要任何人登录**，也是私有部署唯一的指望 |

阈值为什么是 30 / 7 天：30 天是「联系客户 → 客户走付款流程 → 钱到账」的现实耗时，再短就来不及；
7 天是「提醒还起作用」的最后窗口——客户还没被停服，还有动力续。档位：
`none`（未配置 = 不限制）/ `ok`（> 30 天）/ `warn`（≤ 30 天）/ `urgent`（≤ 7 天）/ `expired`。

「还剩几天」按**日历天**算，不按小时：到期时间落库是当天 23:59:59，若用 `Hours()/24`，
早上 9 点看「明天到期」会算出 0.6 → 显示 1 天，而客户心里的答案是「明天」，对不上就得有人来解释。

### 到期之后会怎样（两种形态差别很大）

| 形态 | 到期后 | 续费怎么生效 |
|---|---|---|
| 平台 / SaaS（多租户，`tenant_license` 表） | 后台自动降级只读（`{code:2}`）：能登录查看、**导出带走数据**（员工/统计 CSV、备份包、素材图等 GET 放行），不能改内容 / 加员工 / 发布小程序 / 上传新文件（含 GET 预签名直传） | 后台改到期日，**下一次请求就恢复，无需重启** |
| 私有 / 独立部署（只有一份 `data/license.key`） | 启动时 `license.Verify` 失败 → **服务起不来**，网站与小程序同时不可用 | 必须拿到新的 `data/license.key` 并**重启**；到期当天才动手就是一次停机事故 |

横幅文案与续费提示按形态区分（`license.RenewHint`），别给私有部署客户看「无需重启」——
那句在 SaaS 里对，在私有部署里会让他们一直等到过期才动。

### 运维动作

- **每天扫一次，只记档位变化**：审计动作 `license.expiring`（操作日志里可见）只在
  `warn → urgent → expired` 跳档时写一条。同一档位连续 20 天不会写 20 条——审计是证据链，不是闹钟。
- **续费后自动忘记**：授权不再属于「临期集合」时，内存里的档位记录会被删掉，
  下次再临近到期会重新提醒（否则续过一次之后，这个客户就永远收不到提醒了）。
- **停用企业不提醒**：`company.status` 停用的企业不服务流量，把它们算进来只会让名单越来越长，直到没人看。
- **私有部署必须提前演练续期**：在到期日之前拿到一次新 key 并重启验证过，别把「第一次换 key」留到到期当天。

> 排查「客户说我没收到任何提醒」：先 `grep '\[LICENSE\]\[EXPIRING\]' "$LOG_FILE"` 看有没有该企业的行。
> 有行但没推送 = `LOG_FILE` 指错了或 R5 没跑（见 §7）；没有行 = 该授权已不在临期集合
> （可能刚续费，或本身就是「未配置 = 不限制」）。

## 8.7 图片内容安全：平台配一次，企业各填一次

`media_check_async` 是异步接口：送检只拿到 `trace_id`，结论靠微信「消息推送」推回
`POST /api/wechat/msgpush`（同址 GET 用于微信的 URL 验证）。**多租户共用这一个端点**：
验签用平台全局 `wx_msg_token`（安全模式再加 `wx_msg_aeskey`），**不按 appid 区分**；
回调只按微信返回的 `trace_id` 全局唯一认领记录，因此两家企业的结论不会串到对方列表里。
代价是配置责任必须明确，否则某家企业的图会永远停在「待结论」，而平台侧毫无报错。

| 谁 | 配什么 | 在哪配 |
|---|---|---|
| 平台超管 | 全局 `wx_msg_token` / `wx_msg_aeskey`；从「审核管理 → 内容安全」复制由上传基址推导的推送地址，发给每家企业 | 系统设置 → 微信；内容安全页只对超管显示推送地址与复制按钮 |
| 各企业的小程序管理员 | 把**同一个推送地址**填进自家小程序的消息推送；Token 必须与平台那把一致；安全模式还要填同一个 EncodingAESKey | mp.weixin.qq.com → 开发管理 → 开发设置 → 消息推送 |
| 平台超管（代填） | 送检用的 AppID / AppSecret 是**按企业**的，没配的企业根本不送检（`no_credential`） | 企业管理 → 该企业 → 凭据 |
| 企业管理员 | 只看本企业「待结论 / 违规未处置」数量并下架；页面不再摆他改不了的 Token 与推送地址 | 审核管理 → 内容安全 |

上线时**逐家过一遍**：少一家，那家的新图片就不会有检测结论，而页面上只表现为「待结论」堆积。
没配 Token 时后端 `mediachk.Plan` 主动不送检（避免造出永久 pending 的假记录），
后台配置状态会直说「不会送检」——不要把这句话当成「正在检测」。

排障顺序：

- 只有一家企业的图一直「待结论」，其他家正常 → 那家小程序后台的地址 / Token 填错或没填，
  **不是平台故障**；在微信后台重新提交 URL 验证，后端会按全局 Token 验签并返回 `echostr`。
- 所有企业都一直「待结论」 → 先看后台「推送 Token 未配」（此时根本没有送检），
  再确认公网 `GET https://<域名>/api/wechat/msgpush` 的验证请求是否返回 `403 invalid signature`
  （返回 503 说明平台 Token 也没配）。
- 显示「违规未处置」但没有自动处理是**设计行为**：微信误判不可逆，覆盖成占位图必须人工确认。

## 9. 回滚、备份与恢复

### 9.1 代码回滚

- `git checkout <上一个提交> && docker compose up -d --build`。数据库不动——迁移只增不删、向后兼容，旧版本代码能读新表结构跑。
- **切勿对生产执行 `docker compose down -v`**——这会清空 `data_data` / `mysql_data` / `uploads_data` 卷。

### 9.2 备份（每天跑，进 crontab）

```bash
# 生产标准用法：口令由环境变量注入（见下「密钥包」）
BACKUP_ENC_KEY='<口令>' DB_DRIVER=sqlite   scripts/backup.sh
BACKUP_ENC_KEY='<口令>' DB_DRIVER=mysql    scripts/backup.sh
BACKUP_ENC_KEY='<口令>' DB_DRIVER=postgres scripts/backup.sh   # 容器内 pg_dump -Fc
```

一次运行产出**三件套**，缺一件都不算备份完整：

| 产物 | 内容 | 缺了会怎样 |
|---|---|---|
| `backups/weichuan-<时间戳>.db.gz` / `.sql.gz` / `.dump.gz` | 数据库（SQLite / MySQL / PostgreSQL） | —— |
| `backups/uploads-<时间戳>.tar.gz` | `uploads/` 里的图片（头像、案例图、海报素材） | 库恢复了，名片页满屏裂图 |
| `backups/secrets-<时间戳>.tar.gz.enc` | `runtime.env`（含 `PII_ENC_KEY`）+ `license.key`，**加密** | 库里的姓名/手机是密文，**没有钥匙解不开**；业务 PII 无 re-key，丢钥=永久失读 |
| `backups/mirror-<时间戳>.tar.gz`（可选） | 云桶对象的本地镜像副本（`MIRROR_DIR`） | 未开启本地镜像时本就没有这一件；一旦开启过，缺它就等于「以为有备份，其实只在云厂商那里有一份」，桶被误删没有回头路 |

| 形态 | 数据库做法 |
|---|---|
| SQLite | 容器内 `server backup`（`VACUUM INTO` 在线快照）→ 就地 `integrity_check` → 拷出 → gzip |
| MySQL | 容器内 `mysqldump --single-transaction` → gzip |
| PostgreSQL | 容器内 `pg_dump -Fc`（自定义格式归档）→ gzip；用 `pg_restore` 恢复，不能 `psql < 文件` |

**SQLite 为什么不能直接 `cp` 库文件**：库开着 WAL，主文件里可能只有一部分页，剩下的还在
`-wal` 里。`cp` 出来的是一份撕裂快照，恢复回来 `integrity_check` 直接不通过。
实测：一个刚启动的库主文件只有 4 KB，WAL 有 1.2 MB——`cp` 得到的几乎是个空库。

#### 密钥包：加密 + 口令单独保管

`runtime.env` 里除了 `PII_ENC_KEY`，还有 `JWT_KEY` / `ADMIN_PASS` / 数据库口令。
所以它**不能明文躺在备份盘上**——那等于把「库 + 钥匙」放在一起，备份盘泄露就是
大规模个人信息泄露。做法：

1. 生成口令（**只做一次**）：`openssl rand -base64 24`
2. 口令写进 crontab 的环境或 root 的受保护文件，例如 `/etc/weichuan/backup.env`（0600）：
   ```cron
   0 3 * * * set -a; . /etc/weichuan/backup.env; set +a; cd /path/to/repo && scripts/backup.sh >> /var/log/weichuan-backup.log 2>&1
   ```
3. 口令本身**另行保管**：密码管理器 / 纸质封存。不要和备份放同一台机器、同一个对象存储桶。

`backup.sh` 每次都会用同一口令把刚生成的包解开一遍做自检；口令打错或 openssl 参数不兼容
会在**备份时**就报错，而不是等到恢复那天。

> **口令换了怎么办**：旧包只能用旧口令解。换口令前请确认手里还留着旧口令，
> 或者先解出旧的 `secrets-*.enc` 再用新口令重新加密一份。

#### 失败即失败

任何一件失败（包括「有密钥文件但没给 `BACKUP_ENC_KEY`」），脚本会删掉**本次已产出的全部产物**
并以非零退出。这是刻意的：一份「看起来新鲜、其实缺图/缺钥」的备份会喂饱
`alert_check.sh` 的 R3（备份新鲜度），让告警闭嘴——比没有备份更危险。

确需只备库（排查用）：`BACKUP_SKIP_FILES=1`；确需跳过密钥（明确接受 PII 永久失读）：
`BACKUP_ALLOW_NO_KEY=1`。两者都会打 WARN。

轮转按 `KEEP_DAYS`（默认 7 天），各产物分别轮转。

#### 后台面板：看状态 / 临时补一份 / 下载

入口在后台「平台管理 → 备份与恢复」（仅平台超管可见）。它读的是同一个 `BACKUP_DIR`
（默认 `./backups`，compose 里绑定挂载到 `/app/backups`），因此显示的就是 cron 的产物。

| 能做 | 不能做（刻意的） |
|---|---|
| 看三件套各自最新一份的文件名、大小、时间、新鲜度；缺哪件直接写明 | 上传备份包一键恢复——恢复是破坏性操作，必须走 `scripts/restore.sh`（有确认、有恢复前安全网） |
| 「立即备份」补一份（仅 SQLite 形态；MySQL / PG 分别要 `mysqldump` / `pg_dump`，走 §9.2 的脚本） | 下载 `secrets-*.tar.gz.enc`——后端直接拒绝。密钥包请用 `scp`/`rsync` 从服务器取，与 `BACKUP_ENC_KEY` 分开保管 |
| 下载数据库与图片包（流式，不占内存） | 替代 crontab。按钮不会自己按：没人点的那天就没有备份，而且失败时没有告警 |

所以标准做法仍然是 §9.2 的 crontab 每日跑，面板只是「补一份 + 当场确认到底有没有」。
面板上的「立即备份」与审计日志联动（`backup.run` / `backup.download` 都记一条）：
下载备份等于把数据带出系统边界，与导出员工信息同级敏感。

### 9.3 恢复

```bash
scripts/restore.sh backups/weichuan-20261025-030000.db.gz          # SQLite，交互确认
scripts/restore.sh backups/weichuan-20261025-030000.sql.gz --yes   # MySQL，脚本化
PG_CONTAINER=<pg容器名> DB_USER=postgres DB_PASSWORD='<口令>' DB_NAME=weichuan \
  scripts/restore.sh backups/weichuan-20261025-030000.dump.gz      # PostgreSQL

# 再恢复图片与密钥（灾难恢复 / 换了主机时必须做）
scripts/restore_files.sh --all --yes
```

`restore.sh` 会做四件事，顺序不能变：

1. **先备份当前库**到 `backups/pre-restore-<时间戳>/`——恢复是破坏性操作，
   拿两周前的备份盖上去等于丢掉这两周的数据，没有退路不能动手。
   这一步失败会直接中止（确需跳过用 `--no-safety`）。
2. 解压到临时文件（管道中断会留下半个库，所以不直接流式导入）。
3. 覆盖：SQLite 走一次性容器挂载 `/app/data` 卷完成「删旧 WAL → 写库 → 停/起容器」；
   MySQL 走 `mysql < dump`（`mysqldump` 自带 `DROP TABLE IF EXISTS`，导入即替换）；
   PG 把归档拷进容器走 `pg_restore --clean --if-exists --no-owner`（`--no-owner` 是
   换环境恢复时归档里的旧角色名可能不存在）。
4. 校验：SQLite 用 `server dbcheck` 验 `integrity_check` 与表数，并等 `/healthz/ready` 回 2xx；
   MySQL 验表数与 `schema_migrations` 版本；PG 验 `information_schema.tables` 表数 > 0。
   PG 自定义格式归档不能用 `psql < 文件` 导入。

**SQLite 必须删 `-wal` / `-shm`**：库文件被替换后，旧 WAL 里还是上一个库的页，
SQLite 打开时会尝试回放它——结果是把旧数据「恢复」进新库，比不恢复更糟。
`--target <路径>` 只支持 SQLite（还原成单文件）；MySQL / PG 的隔离演练走 §9.4。

`restore_files.sh` 负责另外两件：

- `--uploads <文件>` / `--all`：把图片解回 `uploads/`（容器部署写进 `uploads_data` 卷）。
- `--secrets <文件>` / `--all`：用 `BACKUP_ENC_KEY` 解密，写回 `runtime.env` / `license.key`；
  覆盖前会把当前密钥另存到 `backups/pre-restore-secrets-<时间戳>/`。
- `--target <目录>`：只解到指定目录，不碰容器与生产（演练 / 异地检查）。
- **`runtime.env` 是启动时读取的**：恢复后必须 `docker compose restart backend` 才生效。

**顺序不能反**：库里的 PII 密文必须与 `runtime.env` 里的 `PII_ENC_KEY` 配对。
两者来自不同时期的备份会解不开——业务 PII **没有 re-key 通道**，换钥即不可逆。

> **新主机灾难恢复顺序**：① `docker compose up -d` 先让卷建出来 →
> ② `restore.sh` 恢复库 → ③ `restore_files.sh --all --yes` → ④ 重启 backend。
> 直接 `docker cp` 到一个还没建卷的容器会失败（`restore_files.sh` 会给出提示）。

### 9.4 恢复演练（每季度至少一次）

```bash
BACKUP_ENC_KEY='<口令>' scripts/restore_drill.sh     # 演练最新一份备份（含文件与密钥）
scripts/restore_drill.sh backups/xxx.db.gz
PG_CONTAINER=<pg容器名> DB_USER=postgres DB_PASSWORD='<口令>' DB_NAME=weichuan \
  scripts/restore_drill.sh backups/xxx.dump.gz
```

演练**不碰生产**：SQLite 全程在临时目录里做，MySQL / PG 恢复到临时库
`weichuan_drill_<时间戳>` 并在结束时删掉。它验证五件事（不同形态的第 2/3 项判据不同）：

| 步骤 | 判据 | 失败含义 |
|---|---|---|
| 1. 归档完整性 | `gzip -t` | 备份包已损坏 |
| 2. 恢复到临时目录 / 临时库 | SQLite 文件头是 `SQLite format 3`；MySQL / PG 以导入成功为准 | 备份内容与预期不符 |
| 3. 库完整性 | SQLite `integrity_check = ok` 且表数 > 0；PG 以 `pg_restore` 成功 + 表数 > 0（**没有 integrity_check**）；MySQL 以导入后表数 > 0 | 备份是坏库 / 空库 |
| 4. 与生产对比 | 生产有的表备份里都有 | **备份不完整**，恢复回去会缺功能 |
| 5. 文件与密钥 | `uploads-*.tar.gz` 可解开；`secrets-*.enc` 能用 `BACKUP_ENC_KEY` 解开 | 图片恢复不了 / **PII 解不开** |

第 5 项里「有密钥包却没设 `BACKUP_ENC_KEY`」判 **FAIL**，不是跳过——
证明不了能解开，就等于救不回 PII。用对象存储、密钥由环境变量注入的部署
没有这两类产物时，会打 WARN 并跳过。

行数差异只报告不判失败——日备本来就落后于生产，判失败会让演练永远红着，
最后没人看。

退出码：`0` 通过 / `1` 有 FAIL / `2` 环境不完整（没有可用的 `dbcheck` 或数据库容器）。
**`2` 不等于通过**：它只说明「归档没坏、文件头像 SQLite」，没真正打开过库。
请在部署机上重跑，或设 `SERVER_BIN=/path/to/server`（原生部署）/
`APP_CONTAINER`、`DB_CONTAINER`（容器部署）指向实际环境。

> 演练记录建议贴进运维日志：日期 + 备份文件名 + 结论 + 行数差异。
> 没演练过的备份不算备份——它只是「一堆文件里看起来最新的那个」。
>
> **留档**：演练输出请存到 `docs/drill-records/YYYY-MM-DD-<形态>.md`（`restore_drill.sh`
> 会打印可直接粘贴的记录正文），日期 + 备份文件名 + 结论 + 行数差异四项齐全。
> 客户/审计问「你们怎么证明备份能用」时，这份记录是唯一拿得出手的东西。

### 9.5 时间点恢复（PITR）：全量备份 + binlog

全量备份的恢复点是「备份那一刻」。凌晨 3 点备份、下午 4 点误删一张表，
只用全量备份就得退回凌晨 3 点——中间 13 小时的数据没了。binlog 记的是这 13 小时
里每一次写，**「全量备份 + binlog 回放」才能把数据恢复到误操作前一秒**。

前置条件：数据库必须开了 binlog。本项目 compose 的 mysql 服务默认已带
`--log-bin --server-id=1 --binlog-format=ROW`，自建 MySQL 需自行确认：

```sql
SHOW VARIABLES LIKE 'log_bin';   -- 必须是 ON
```

归档（建议每小时一次，比全量备份密得多）：

```cron
0 * * * * cd /path/to/repo && scripts/backup_binlog.sh >> /var/log/weichuan-binlog.log 2>&1
```

它按「先 FLUSH 滚动 → 逐个复制并 `gzip -t` 校验 → 校验全过才 `PURGE BINARY LOGS`」
的顺序做，顺序不能换：先 PURGE 再校验的话，一旦归档坏了，源和副本就一起没了。
`log_bin=OFF` 时脚本**报错退出**（不是空跑成功）——「以为有 PITR 其实没有」比
「知道没有」危险得多。

恢复到某个时间点：

```bash
# 1) 找一份早于目标时刻的全量备份，恢复到临时实例（不要直接盖生产）
scripts/restore.sh backups/weichuan-20261025-030000.sql.gz

# 2) 回放从备份时刻到误操作前一刻的 binlog
gunzip -c backups/binlog/<时间戳>/mysql-bin.000123.gz > /tmp/mysql-bin.000123
mysqlbinlog --start-datetime="2026-10-25 03:00:00" \
            --stop-datetime="2026-10-25 15:59:59" \
            /tmp/mysql-bin.000123 | mysql -uroot -p weichuan

# 3) 核对数据后再切流
```

`--stop-datetime` 取「误操作前一秒」而不是「误操作那一刻」：binlog 里的事件是
按事务边界组织的，取到等于误操作的时刻很容易把那条 `DELETE` 也一起放进去，
回放完等于没恢复。

> SQLite 形态没有 PITR：它没有 binlog 这种增量日志，恢复点只能是备份时刻。
> PostgreSQL 本身有 WAL 归档 PITR（基备 + `restore_command` + `recovery_target_time`），
> 但**本仓库只提供全量 `pg_dump -Fc` 备份与恢复**，没有内置 WAL 归档脚本；要用 PG 的
> PITR 需由 DBA 按实例自行配置归档。对数据丢失零容忍且希望脚本开箱即用，请走 MySQL 形态。

## 9.6 集中日志

服务日志默认是人读文本（保留 `[WARN]` / `[ACCESS-5XX]` 这类前缀，grep 好用）。
要做集中采集就把形态切成 JSON：

```bash
LOG_FORMAT=json          # .env 里设置；容器形态 compose 已留好变量
```

切完之后**每一行都是一个 JSON 对象**，既有代码一行都不用改（实现见
`backend/internal/logx`——它包装的是标准 log 的输出目标，级别从既有的方括号标签
推断，认不出的按 info，绝不丢行）：

```json
{"level":"warn","msg":"磁盘剩余空间不足","tag":"WARN","ts":"2026-10-27T01:20:04.123+08:00"}
{"level":"info","msg":"http_access","method":"GET","path":"/api/employees","status":200,"latency_ms":3,"request_id":"a1b2","ip":"1.2.3.4"}
```

| 项 | 说明 |
|---|---|
| 采集 | `deploy/promtail/config.yml`（送 Grafana Loki），或任意支持读容器 stdout 的采集器 |
| 轮转 | 容器已在 compose 里配 `json-file` + `max-size=10m` / `max-file=7`；**改完要 `--force-recreate`**（docker 只在容器创建时读日志配置） |
| 非容器部署 | 用 `deploy/logrotate/weichuan.conf`（注意 `copytruncate`：服务是追加写同一句柄，默认的 create 会让它继续写已被改名的旧文件，磁盘不会释放） |
| 指标 | `METRICS_ENABLED=1` 开 `/metrics`；建议同时设 `METRICS_ALLOW_CIDR=127.0.0.1/32,10.0.0.0/8`——白名单是第二道门，即便开关被人在界面上打开，公网访问 `/metrics` 仍一律 404 |
| 建议告警 | `level="fatal"` 立即告警；`level="error"` 5 分钟内 ≥3 次告警；`status>=500` 比例突增告警 |

> 白名单写错（CIDR 非法）时 `/metrics` 会**全部拒绝**而不是放行——配了白名单却没生效
> 是最难发现的一类暴露。启动日志会点名哪一条解析失败。

## 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 安装向导「测试连接」报 403（界面只显示 `Request failed with status code 403`） | **反代没透传 Host**，与数据库账号密码无关。nginx 的 `proxy_set_header` 默认值是 `$proxy_host`，后端收到的 Host 变成 `127.0.0.1:8080`，跟浏览器 Origin 里的域名对不上，被安装接口的同源检查（挡 CSRF）拒掉。修法：反代 `/api` 的 location 加 `proxy_set_header Host $host;`，然后 `nginx -s reload`；前面还有 CDN / 负载均衡时再加 `proxy_set_header X-Forwarded-Host $host;`。新后端的 403 响应体会直接写明「浏览器来源 X / 后端收到的 Host Y」和这句改法，照着改就行 |
| 发版脚本又要输密码 / 无人值守发版卡住不动 | 没带口令时本来就会问一次（`ControlMaster` 复用后整程只问这一次）；要完全非交互用 `DEPLOY_PASSWORD='...' ./scripts/deploy_frontend.sh --build`，别把口令写成 `--password '...'` 塞进脚本或 CI 日志（会留进 history / ps）。带了口令仍弹，看输出里的「== 非交互口令 ==」：写 `SSH_ASKPASS` 是走 OpenSSH >= 8.4 通道，写 `sshpass` 是老版本回退；两条通道都不具备时脚本会**直接报错**并给出升级 / 装 sshpass / `ssh-copy-id` 三条出路，不会静默卡住。口令不对时只试一次就报「多半是口令不对」。链路可用 `bash scripts/selftest_deploy_frontend.sh` 离线自检（不连服务器） |
| backend 反复重启 | 已配置模式下多是数据库连不上：`docker compose logs backend` 看 DB_DSN 与实际库状态（SQLite 形态确认 `data_data` 卷还在；MySQL 形态确认启动时带了 `--profile mysql`）。安装模式（未配置）下 backend 健康判据已放宽为「进程活着」，不属于此项 |
| 登录后立刻 401 循环 | `COOKIE_SECURE` 与协议不匹配——http 访问却设了 `true`（或反之） |
| 上传报 413 | 请求体超限：`frontend/nginx.conf` 已设 50m；前置 Caddy 默认不限 |
| 小程序码接口 code=1 | 未配 `WX_APPID/WX_APPSECRET`，联调期属预期；配了仍失败多为凭据不配对或调用 IP 不在白名单（`PREFLIGHT_WX_LIVE=1 scripts/preflight.sh` 可直接问微信接口） |
| 启动日志出现 `[MIGRATE][FATAL]` | 迁移没应用完（表结构落后于代码版本）。看上面的报错处理，或 `AUTO_MIGRATE=0` + `docker exec weichuan-backend /app/server migrate` 单独跑（详见 §4）。服务不会因此终止，但功能可能报错 |
| 发版时提示「远端 migrations 缺 N 个文件」 | 升级只换了产物、没同步迁移目录。按脚本打印的 `rsync -av backend/migrations/ …` 与 `./server migrate` 补齐即可，**不必重启服务**；默认即在上传前直接失败；确属空库首次部署才用 `--fresh-install` 放行 history/。远端目录布局不是 `DEPLOY_PATH` 父目录下的 `migrations/` 时设 `DEPLOY_MIGRATIONS_DIR=...`，纯前端流水线（后端单独发）用 `DEPLOY_MIGRATIONS_DIR=` 显式跳过。注意脚本只比文件名，清单齐了但列仍没加上要看启动日志 |
| 后台「测试地址」报 403 / 404 / 返回网页 | 这不是后端故障，是 CDN 地址本身取不到。**403 按响应头分三种，别一律往「没启用 HTTPS」上想**：① 带 `X-Error-Info: httpsDisabled` → 该域名确实没开 HTTPS，改用 `http://` 地址或去 CDN 控制台开；② 带 `cf-ray` / `server: cloudflare` → 403 是 Cloudflare 边缘返回的，**请求根本没到源站**，查 CF 的代理开关、回源设置与防火墙规则（已验证的真实组合：**七牛域名只开了 http，而 CF 回源走代理 → 400/403**，在 CF 后台把该记录的「代理」关掉即恢复）；③ 两样都没有 → 按防盗链 Referer、签名有效期、存储桶读权限查。**探测的是 http 地址时界面不会再提「是否启用 HTTPS」**——那是 https 探测才成立的成因，早期版本混成一句会把排查方向整个带反。404 多为「文件访问基址」漏了对象存储的目录前缀（如 `aitel/`）；200 但 `Content-Type: text/html` 是 CDN 的错误页。302 不跟随（防 SSRF），若 Location 是同域名的 https 会直接提示「改成 https:// 开头」。按钮的结论是从应用服务器发一次 HEAD 得来的，能取到也不代表手机一定能播，最终仍要小程序真机确认；站内相对路径不测（防 SSRF），请点开链接在浏览器确认 |
| 视频地址是 `http://`，能不能存 / 能不能播 | **能存、多数情况能播，但不可靠**。① 写入侧：同 host 只差协议的地址一律放行（第五十九轮上线首日曾因按字符串前缀剥基址把存量 http 七牛地址判成「不合法」，已修）；② 硬规定只管**服务器域名**（`request` / `uploadFile` / `downloadFile` / `connectSocket`：必须已备案 + https + 无端口/IP），**媒体资源的 `src` 不校验业务域名**，http 在真机上能加载；③ 但微信在收紧：**基础库 3.8.7 起 `image` 在开发版 / 体验版已不支持 http 图片**，`<video>` 的 http 失败（`Failed to load media` / 安卓黑屏）是社区高频问题。所以后台只在地址是 http 时给橙色提示、**不拦保存**（拦会把「存量地址 + 什么都没改」的客户卡死在保存按钮上）。生产环境一律换 https |
| 版本升级后功能报错、表缺列 | 同上一行：确认 `schema_migrations` 里有没有最新那个迁移文件（§4 有查询 SQL） |
| 视频号块空白 | 测试号 / 未绑视频号 / 模拟器——需真机 + 绑定视频号的正式 AppID。真机上仍空白按顺序排除：① **内容本身是纯图片视频号**（官方 Bug & Tip 明确「暂不支持纯图片视频号内容」，内嵌档一定空白，只能改用「跳转打开」）；② 跨主体却用了 `feed-id`（官方仅同主体生效，必须换 `feed-token`）；③ 同主体 `feedId` 填错/视频已删（控制台有 `channel-video` 的 `bind:error` 输出，富文本块也已补上该事件）；④ 视频号 ID（`finder-user-name`）与 feedId 不属于同一个视频号 |
| 视频号内嵌档，访客一点就跳到视频号去了 | 先分清是哪种「一点」：① 点了**播放器上的视频号入口/头像**（官方对 channel-video 的描述是「支持在小程序中播放视频号视频，**并无弹窗跳转至视频号**」，这个入口是组件自带的，跳走属设计如此，不是配置错，想完全不离开只能用 MP4/腾讯视频档）；② 点了**播放键本身就跳走**——官方文档没这么说，属待验证行为（真机验收 T31），遇到就记下基础库版本与是否跨主体（feed-token），别直接改配置猜 |
| 视频号「跳转播放」点了没反应 | 这一档走 `wx.openChannelsActivity`（基础库 2.19.2+，**无主体限制**），三种原因可分辨：① 提示「微信版本过低」= 客户端基础库太老；② 提示「视频号配置不完整」= 库里 `channel_id` / `feed_id` 缺一个（后台保存时会拦，多为手工改库）；③ 提示「暂时无法打开」= 视频被删 / 设为私密 / feedId 不属于该视频号。注意它**没有** `video_play` 埋点：播放发生在视频号里，统计里看不到是口径边界，不是漏记。**纯图片视频号内容用这一档反而能看**（内嵌档不支持） |
| 日志变成一行行 JSON 看不懂 | 部署环境里设了 `LOG_FORMAT=json`（集中日志用）。本地排查改回 `LOG_FORMAT=text` |
| `/metrics` 一直 404 | 三道门任一未过：`metrics_enabled` 开关没开（后台「系统设置 → 功能」）、`METRICS_ALLOW_CIDR` 配了但来源 IP 不在其中、CIDR 写错（启动日志有 `[WARN]` 点名） |
| 审计日志表越来越大 | 后台「系统设置 → 安全 → 审计日志保留天数」填 180/365；默认 0 = 永不自动清理（删了不可逆，所以不做默认删除）。清理动作本身会记一条 `audit.purge` 审计 |
