# 上线前核对清单

> 生产部署前逐项过一遍；另有零依赖静态自检：`scripts/preflight.sh`
> （接 CI / 发布流水线加 `PREFLIGHT_STRICT=1`，使 WARN 也算失败）。
>
> **网络基线（2026-12-12 起）**：DNSPod + EdgeOne，Cloudflare 已退役。本文原「CF 面板」项
> 已改为 EdgeOne 判据；`cf-cache-status` 不再是验收信号。一台机上的两站
> （`weichuan` 测试 / `wecard` 正式 + RDS）按 [双站部署矩阵](deploy-two-sites.md) **各跑一遍**本清单。
>
> **启动门槛与本清单不是同一套判据**：`InsecureGates` 只拦「默认凭据」两项
> （`JWT_KEY`、`ADMIN_PASS`）——它们改一个环境变量就能自愈，拦启动是安全且不危险的。
> 其余各项（HTTPS/反代、种子基址、`COOKIE_SECURE`、存储凭据、探针透传）门槛一概不管：
> 它们的故障形态是「服务起来了但用户用不了」，只能靠本清单 + `preflight.sh` +
> 一位真的走了一遍流程的人。**别把「进程没退出」当成上线通过。**

## 一、阻断级（不改 = 起不来 / 任何人可登录 / 功能全挂）

| 项 | 改哪里 | 验证已生效 | preflight 覆盖 |
|---|---|---|---|
| 初始超管口令 `ADMIN_PASS` | 环境变量 / `data/runtime.env`（留空走安装向导现场生成） | 不再是内置缺省值 `admin123456`（该值已随演示账号写进公开文档）；建议 `openssl rand -base64 12` | ✅ 查缺省值 / 长度；后端 `InsecureGates` 也会拒绝启动 |
| 签名密钥 `JWT_KEY` | 同上 | 不再是内置缺省值；长度 ≥ 32（`openssl rand -base64 32`） | ✅ 查缺省值 / 长度；`InsecureGates` 同样拒绝启动 |
| 部署形态 | 用 `cmd/server`（MySQL / PostgreSQL / SQLite）或 `docker-compose`；**不要**用 `cmd/devserver` | devserver 每次建临时 SQLite，重启即丢 | ⚠️ 需人工确认启动方式 |
| HTTPS + 反向代理前置 | 网关 / 反代配置 | 对外只暴露 https，后台 `COOKIE_SECURE=true` | ✅ 查 `COOKIE_SECURE`；设 `PUBLIC_BASE_URL` 后还查外部可达性与证书有效期 |
| 小程序种子基址 `DEFAULT_BASE_URL` | 小程序源码常量（`miniprogram/utils/config.ts`，**默认为空**） | 是线上 https 域名；**不能**留空，也**不能**是 `127.0.0.1` / `localhost` / **私有网段**（192.168./10./172.16-31.） | ✅ 上述四类（空值 / 回环 / 私有网段 / 明文 http）都判 FAIL（本机联调可 `PREFLIGHT_ALLOW_PRIVATE=1` 放行） |
| 小程序品牌名 | `app.json` 全局标题 = 产品名；企业名运行时按租户设置 | 不得出现任何**具体客户名**（一套代码多租户，写死客户名等于给别人看别家公司名） | ✅ `miniprogram/tests/brand.spec.ts` 扫全目录守门 |
| `COOKIE_SECURE` | 环境变量 / `runtime.env`（只读项，只能改环境） | 生产 HTTPS 下为 `true` | ✅ |
| **探针地址必须直通后端**（`/healthz`） | 反代配置：给 `/healthz` 单独一条透传规则（`location ^~ /healthz`，**结尾不带斜杠**） | `curl 域名/healthz/ready` 返回 **JSON**（不是 HTML）。返回 HTML 说明被单页应用的兜底规则接走了，此时后端已死也照样 200 | ✅ 第 8 / 10 节都验 `Content-Type`，返回 HTML 判 FAIL |
| **可信反代** `TRUSTED_PROXIES` | 环境变量（默认已是「回环 + 三类私有网段」） | 登录 / refresh / 小程序码的限流是按 `ClientIP()` 分桶的；若它取到了客户端自带的 `X-Forwarded-For`，**换个伪造头就换一个桶，限流等于不存在**（已实测可绕过）。反代不在私有网段（如公网 LB）时必须显式配 | ❌ 需人工确认；启动日志出现 `You trusted all proxies` 即配置有误 |
| **小程序备案（工信部，2024 起强制）** | 微信公众平台 → 小程序管理 → 备案（与域名 ICP 备案相互独立） | 备案状态「已通过」且备案号已公示在小程序关于页；**只备域名、未备小程序时提审最后一步直接驳回、无法上线** | ✅ **已通过（用户 2026-11-10 确认）**；preflight 不覆盖，换主体 / 新小程序须重新办（见 runbook §0） |

> 上表最后两项是「服务起得来、但安全与监控静默失效」的典型：没有任何报错，
> 只有出事那天才会发现。它们比「起不来」更难查，所以放在阻断级。

## 二、功能级（不改 = 线上功能残缺，但服务能起）

| 项 | 改哪里 | 验证已生效 | preflight 覆盖 |
|---|---|---|---|
| 主存储连接信息（迁移 0059） | 后台「存储与分发 → 文件存储 → 主存储」；环境变量 `STORAGE_*` 只在那条配置首次生成时播种 | 配置存在且已自检通过；改过驱动 / 桶 / 凭据 / 访问基址后**保存即生效、无需重启**（只有 `upload_dir` / `mirror_dir` 仍要重启）。系统设置里只留目录、配额与指针，不再填连接信息 | ✅ 查 env 播种值合法；⬜ 需平台超管在后台核对配置已自检 |
| 本地目录 `UPLOAD_DIR` / 镜像目录 `MIRROR_DIR` | 后台「存储与分发 → 服务器与上传」，也可部署环境变量 | 改后已重启；镜像目录不在 `uploads/` 下，且与主目录互不包含 | ✅ 查目录关系 |
| 上传基址（平台配置里的 `baseUrl`） | 文件存储「主存储」行，或首次播种用 `UPLOAD_BASE_URL` | 是真实可访问的 https 基址；保存后立即生效（无需重启），验一张新上传的图 | ✅ 查播种值 / http。**注意**：preflight 读不到库里配置的值，必须后台人工复核 |
| 微信 `wx_appid` / `wx_appsecret` | 后台「系统设置」覆盖（留空回退 `WX_*` 环境变量） | 真机扫码能拉起、小程序码能生成 | ✅ 查是否配置与格式；`PREFLIGHT_WX_LIVE=1` 时真调微信接口验证是否配对 |
| 数据库迁移已应用到最新（MySQL 升级） | 启动时自动补齐（`AUTO_MIGRATE=0` 关闭，改跑 `server migrate`） | **MySQL**：启动日志是「已应用 N 个迁移」或「数据库已是最新」，**无** `[MIGRATE][FATAL]`。**SQLite / PostgreSQL**：表由启动时 `AutoMigrate` 维护，上面两行**根本不会出现**——别照着找（`server migrate` 在这两种形态下会直接提示无需迁移） | ❌ 需看启动日志（详见 runbook §4） |
| gin 运行模式 `GIN_MODE` | `docker-compose.yml`（默认 `release`） | 不是 `debug`：debug 下每次启动把全部路由表打进日志，把真正要看的 `[SECURITY]` / `[MIGRATE]` 挤走 | ❌ 需看启动日志有无 `[GIN-debug]` 行 |
| 服务端时区 `TZ` | `docker-compose.yml` 默认 `Asia/Shanghai`；原生部署设 systemd `Environment=TZ=Asia/Shanghai` | 统计「今日」口径正确：`docker exec weichuan-backend date` 与北京时间一致。不设时 Go 读不到时区库会**静默按 UTC**——每天 00:00–08:00 的访问落到前一天，不报错、只是数字悄悄错位 | ❌ 需人工看一眼容器时间 |
| 存储 / CDN 多套配置（迁移 0054；平台配置 0059） | 后台「存储与分发」 | 三套系统自带配置都在（主存储 / 租户退路 / 备份存储）且不可删；租户配置已自检通过、全局默认已选、需要搬迁的企业已跑过迁移任务并核对失败清单为空 | ⬜ 需平台超管确认 |
| 私有桶租户（第八十七轮） | 文件存储的「公开读桶」开关 + 云控制台桶权限 | 开关与桶权限一致；切换后已重新 `render` + `reload` nginx snippet（`check` 不再报「未重新生成」）；小程序已把桶域名加入 `downloadFile` 合法域名；该企业对象不走客户 CDN，未开本地镜像时另有桶级备份 | ⬜ 需平台超管与运维确认 |
| CDN 刷新凭据（迁移 0060） | 后台「存储与分发 → CDN 分发 → 平台自身 CDN」（首次部署也可用 `CDN_*` 环境变量播种） | 需刷新时那一行的厂商是五家之一（不是「不刷新」）、该厂商要求的凭据已填全；点「自检」通过后**保存即生效、无需重启**（平台刷新器按档案 version 现建）。改的是 CDN 分发配置，不是系统设置 | ❌ 需人工确认 |
| CDN 缓存刷新入口（第八十四轮） | 后台「存储与分发 → CDN 缓存刷新」；旧链接 `/platform/cdn-refresh` 会重定向到这里 | 页签能打开、当前厂商与凭据缺口提示正确；点「去设置」直接切到「CDN 分发」页签；侧栏不再有独立「CDN 刷新」菜单 | ⬜ 需平台超管核对 |
| 存储模块用户引导（第八十二 / 八十三 / 八十四轮） | 后台「存储与分发 → 总览」（默认页签）；管理员手册 `docs/storage-user-guide.md` | 总览默认只有一句结论、三层小图和一个动作，与当前实际配置一致；点「展开帮助」后五步流程可一键跳转、七家对象存储与五家 CDN 的官方入口可见且新窗口打开；文件存储 / CDN 分发弹窗里的厂商小抄默认收起、点开才显示；每个配置项旁的「?」能展开说明。管理员照手册可独立完成接云与搬迁 | ⬜ 需平台超管核对 |
| `MYSQL_ROOT_PASSWORD` | `docker-compose.yml` / 环境 | 仅 `--profile mysql` 形态必填；改强随机值（默认 SQLite 形态无所谓） | ✅ 查示例值 / 必填 |
| **微信小程序服务器域名** | mp.weixin.qq.com → 开发管理 → 开发设置 → 服务器域名 | `request` / `uploadFile` / `downloadFile` **三类**都含 `https://<种子基址域名>`。少一类对应功能在真机上静默失败：上传头像走 `wx.uploadFile`，海报背景与小程序码走 `canvas.createImage()`；开发者工具勾「不校验合法域名」时**复现不出来**，只有真机会中招 | ❌ 需人工确认（逐项判据见 `docs/real-device-acceptance.md` §0.5） |
| 图片内容安全推送（第一百零二轮） | 平台超管：系统设置 → 微信 `wx_msg_token`（安全模式另配 `wx_msg_aeskey`）；各企业小程序管理员：mp.weixin.qq.com → 开发管理 → 开发设置 → 消息推送 | 各家企业都填了**同一个推送地址**，且 Token 必须与平台那把一致；回调靠 `trace_id` 全局唯一认领记录，不串租户。少一家那家的图只会堆积「待结论」，平台侧无报错；企业管理员只看到本企业状态与下架按钮，推送地址 / Token 只对平台超管显示 | ❌ 需逐家企业人工确认（见 runbook §8.7） |
| 订阅消息模板（第一百二十三轮） | 平台超管：系统设置 → 微信，配 `wx_tmpl_audit`（发给员工的审核结果）与 `wx_tmpl_admin_todo`（发给管理员的待办）；企业独立版在「企业管理 → 凭据」里填**自己 AppID 下**的两套模板与字段名 | 两套模板分开；字段名按公众平台模板详情照抄，顺序分别为「事项/结果/备注」「事项/摘要/备注」。留空 = 不发送，业务照常；企业独立版配了凭据却没配模板视为该企业不发，不回落平台模板。管理员还需在小程序工作台点「开启待办提醒」才会收到推送 | ⬜ 需平台超管与独立版企业逐家核对 |
| 访客线索闭环（第一百二十四轮） | 后台「数据统计 → 访客线索」能看到本企业线索并跟进；小程序名片页滚到底有「留下联系方式」区块（底栏仍是「一键拨号 / 存入通讯录」两键），隐私政策已披露留资用途与撤回 | 数据库已应用到 `0070_leads`（MySQL 看启动迁移日志，SQLite/PG 看 `leads` 表已建）；`PII_ENC_KEY` 已定死并备份——**换钥会让全部线索姓名/手机号再也解不开，且没有 re-key 通道**；线索的撤回是物理删除，备份里仍可能留有旧副本，需按备份保留期策略处理 | ⬜ 需平台超管核对迁移与密钥备份 |

## 三、运行级（上线后看护）

- **部署前跑一遍** `bash scripts/preflight.sh`：期望全 `PASS`；`PREFLIGHT_STRICT=1` 时 `WARN` 也返回退出码 1。
  - **在哪跑很重要**：脚本只读「仓库根 `.env`（若存在）+ 当前进程环境变量」，**看不到**
    后台「系统设置」里覆盖的值，也读不到服务器上的部署形态。在开发机裸跑，
    `JWT_KEY` / `ADMIN_PASS` 两条 FAIL 往往只是「本机没有 `.env`」的假警报——
    线上服务能正常返回 `/healthz/ready` 的 JSON，而 `InsecureGates` 会以默认凭据
    **拒绝启动**，这本身就证明服务器已配好。**判据以在服务器上跑（或注入该部署的
    环境变量后跑）的结果为准**，别拿本机输出去改服务器。
  - 同理，`UPLOAD_BASE_URL` / `COOKIE_SECURE` / `WX_APPID`+`WX_APPSECRET` 三项 WARN
    常是「已在后台系统设置里覆盖」而脚本读不到，需到后台人工核对，别照 WARN 重复改环境变量。
- **上线后只读复核（无需登录，三条 curl 就能挡住「静默失效」）**：
  `curl -sSI <域名>/healthz/ready` 必须是 **JSON** 而非 HTML（返回 HTML = 被 SPA 兜底接走，
  后端已死也照样 200）；`curl -sSI <域名>/uploads/<不存在的名字>.png` 必须是
  `404` + `cache-control: no-store`（若带 `immutable` 说明源站配置没更新，
  缩略图回填会静默失效，见 `deploy-runbook.md` §5.2.5）；
  `curl -sS <域名>/api/public/settings` 看 `miniprogram_base_url` 是否已按本部署填写
  （留空时端上回落 `utils/config.ts` 的内置种子域名，换域名时两端都要改）。
- **接最小告警** `scripts/alert_check.sh`（crontab 每分钟，六条规则）：healthz 本地探活 / 5xx / 备份新鲜度 /
  **外部拨测**（配 `EXTERNAL_URL`，覆盖反代 / 证书 / 防火墙这类本机探活看不见的故障）/ **授权到期**（R5，见下方授权条目）/
  **迁移失败**（R6：日志新增 `[MIGRATE][FATAL]` 即报；迁移失败不终止启动，`listen :8080` 不等于版本完整）。
- **备份任务进 crontab**：`BACKUP_ENC_KEY='<口令>' DB_DRIVER=sqlite scripts/backup.sh`（或 `DB_DRIVER=mysql` / `DB_DRIVER=postgres`），每天一次。
  一次产出**三件套**：库（`.db.gz` / `.sql.gz` / `.dump.gz`）、图片（`uploads-*.tar.gz`）、
  密钥包（`secrets-*.tar.gz.enc`）。开启本地镜像（`MIRROR_DIR`）的部署会多一件
  `mirror-*.tar.gz`，它是云桶对象的本地副本，同样要确认新鲜度。SQLite 形态**不能直接 `cp` 库文件**
  （WAL 里还有未合并的页，cp 出来是坏库），必须走这个脚本。
- **`BACKUP_ENC_KEY` 必须设，且口令与备份分开保管**：`runtime.env` 里有 `PII_ENC_KEY`，
  没有它库里的姓名/手机就是解不开的密文（业务 PII 无 re-key，见下方 PII 条目）。密钥包用该口令加密后落盘，
  口令请放密码管理器 / 纸质封存，**不要**和备份放同一台机器。
  未设时脚本会**直接失败并删掉本次产物**（确需跳过用 `BACKUP_ALLOW_NO_KEY=1`，会打 WARN）。
  验证：`ls backups/` 应同时看到 `weichuan-*`、`uploads-*`、`secrets-*` 三类文件（开启镜像时再加 `mirror-*`），且时间戳一致。
- **上线后在后台确认三件套**：「平台管理 → 备份与恢复」应看到三行都是绿色（新鲜度 < 26h）、无黄色缺件提示。
  这一页能看到 cron 的产物、也能「立即备份」补一份、并下载库与图片；
  **但密钥包不提供下载**（后端直接拒）——请用 `scp`/`rsync` 从服务器取走，
  与 `BACKUP_ENC_KEY` 分开保管。**面板不能替代 crontab**：按钮不会自己按，失败也不告警。
- **上线前跑一次恢复演练** `BACKUP_ENC_KEY='<口令>' scripts/restore_drill.sh`：期望退出码 `0`。
  `2` 是「环境不完整、没真正校验」，不算通过。演练覆盖库、图片、密钥包三项；
  「有密钥包却没给口令」判 FAIL。把输出贴进运维记录——没演练过的备份不算备份。
- 数据库：MySQL / PostgreSQL 形态请确认 `DB_DSN` 指向的实例可达、已建库、迁移已应用到最新、备份策略就位
  （PG 库需预建，向导不代劳；表由 AutoMigrate 建；备份用 `DB_DRIVER=postgres scripts/backup.sh`，
  恢复用 `scripts/restore.sh` 的 `pg_restore` 分支）。SQLite 形态库文件勿放 NFS，单机单进程；
  备份用 `server backup` 的 `VACUUM INTO`。三形态恢复与演练见 `docs/deploy-runbook.md` §9。
- 代码层兜底已就位：内置缺省密钥 / 口令会被 `InsecureGates` 拒绝启动，不会带着默认凭据悄悄上线。
- **前端报错已接入服务端日志**：浏览器侧异常（Vue 运行时、`window.onerror`、未捕获 Promise 拒绝）现上报到无鉴权端点 `POST /api/client-error`，服务端以 `[CLIENT-ERROR]` 前缀写日志并带 `X-Request-Id`，可与后端同次请求日志串起来排查。运维侧只需按 `[CLIENT-ERROR]` 关键字在日志 / 归集系统里建视图或告警；DEV 下前端只本地 `console.warn` 不上报，不必担心本地噪音污染。
- **私有 / 独立部署需有效许可证**：私有化交付时设置 `DEPLOY_MODE=private` 并在 `data/license.key` 放入由签发私钥签名的许可证文件（Ed25519，公钥验签）；验签失败或过期时 `cmd/server` 会**拒绝启动**（与 `InsecureGates` 同一类硬门槛）。集中 / 平台模式无需许可证，走系统设置读取。
- **私有 / 独立部署必须注入发行方自己的验签公钥**：环境变量 `LICENSE_PUB`（base64 的 Ed25519 公钥，优先于二进制内嵌值）。**一键做法**（推荐）：在**签发环境**跑 `scripts/license_setup.sh`——生成 Ed25519 密钥对、把公钥写进 `data/runtime.env` 的 `LICENSE_PUB`、私钥落盘到 `license-private.key`（0600，已被 .gitignore 排除），并打印下一步的签发命令。手工做法是 `license keygen` 后自行填 `LICENSE_PUB`；两条路都要求**私钥只留在签发环境、绝不进仓库或二进制**。仓库里内嵌的那把是占位演示密钥（配对私钥是公开的）——私有部署若仍用它，`cmd/server` 会**拒绝启动**并打印换钥指引（自检排在验签之前，避免只看到"授权校验失败"而误判方向）。集中 / 平台模式不验本地许可证文件，不受此限制（保证开源仓库「clone 就能跑」）。
- **生产必须设置 `PII_ENC_KEY`（已升级为启动硬门槛）**：员工 / 申请人 PII 落库用 AES-256-GCM 加密 + 盲索引，密钥来自该环境变量（base64 32 字节，`openssl rand -base64 32` 生成）。未设置时 `cmd/server` **拒绝启动**并打印生成命令（此前只打一条 WARN，生产漏设无人察觉）；本地联调可加 `ALLOW_INSECURE=1` 放行，放行时日志打 `[SECURITY][ALLOW_INSECURE]` 留痕。走**安装向导**的部署会**自动签发**并写入 `data/runtime.env`——该文件由 `scripts/backup.sh` 自动**加密**纳入备份（`secrets-*.tar.gz.enc`，见上方备份条目），不必手工处理；但**业务 PII 换钥后仍无法解密**：`employees` / `open_applies` / `card_modify_applies.snapshot` **没有任何 re-key 通道**；统计链路解密失败现在会打 `[PII][WARN]`，但不会自愈。**0068 访客洞察的 `visitor_bid` 也由同一把密钥派生**：换钥后旧盲索引全部失效，独立访客虚增、回访归零，等同一次性重置人数口径；没有 key_id 或重算通道。环境变量或配置文件两种写法都支持。**时间约束：必须在首次写入业务数据之前设定**，否则已用内置 dev 密钥写入的 PII 换钥后再也解不回来。
- **微信隐私保护指引（✅ 2026-11-07 已在 MP 后台审核通过）**：小程序代码已开启 `__usePrivacyCheck__` 并接入自绘授权弹窗（`components/privacy-consent`）；平台侧声明的 5 类权限 + openid 所属「用户标识信息」已于 2026-11-07 审核通过，真机复核不再出现 `errno: 112` 死循环。**新部署仍必须重做这一步**——声明是跟着小程序账号走的，换账号/换主体就要重新提交，且审核 1~2 个工作日是串行阻塞，务必最先提交（逐项步骤与权限对照表见 `docs/real-device-acceptance.md` §0.1）。**0068 访客洞察**新增本机随机匿名标识，`pages/privacy/privacy.wxml` 已披露「本地生成 / 不关联账号 / 服务端只存摘要 / 清缓存即删除」；随版本同步更新对外指引文案并复核审核口径（不新增微信隐私接口，不改变平台侧 5 类声明）。
- **运行时强制层已生效（取代原 `independent_lock` 只读开关）**：`EnforceLicense` 中间件按 `Entitlement` 落地三类拦截（响应均为 HTTP 200 + JSON `code` 字段）——① 许可证**过期**自动降级只读：拦截写操作（POST/PUT/PATCH/DELETE，外加 GET 预签名直传——它返回上传 URL、名读实写；白名单登录/刷新/安装/探针/指标/前端报错除外），返回 `{code:2,"授权已过期…只读模式"}`；**导出 / 下载类 GET（员工与统计 CSV、备份包、素材图）故意放行**——只读是「不能改」而非「不能拿走」，这是数据可携带权的产品决策，别当漏拦修掉；② **席位上限**：`POST /api/admin/employees` 创建员工时按当前租户（企业）隔离统计的员工数 `>= Seats` 拒绝（`{code:403}`），`Seats<=0` 不限（Phase 3 已落地：集中模式按请求解析的企业隔离；私有 / 独立部署固定为许可证声明的租户，单租户形态下即整个部署）；③ **功能开关**：`RequireFeature` 拦代发等高级功能，未开通返回 `{code:403,"当前授权未开通该功能：name"}`，代发路由已接 `RequireFeature("mp_release")`。运维侧：私有部署「进程先起、授权后过期」时服务还在跑但所有写操作被拦（重启即彻底起不来），集中模式靠系统设置里的 `license_*` 字段（未配置时宽松不强制）。三种提醒通道见下一条。
- **授权到期有三层提醒，别只留一层**：① 客户登录后台即见顶部横幅（`GET /api/admin/license`，`warn` 可关、`urgent`/`expired` 不可关）；② 平台超管在同一接口拿到「已过期 / 7 天内 / 30 天内」汇总与清单；③ 后端每天扫一次写 `[LICENSE][EXPIRING]`，由 `scripts/alert_check.sh` 的 R5 推送 webhook。**第 ③ 层是唯一不需要有人登录的通道**，也是私有部署唯一的指望——只做 ①② 的部署，等于把「发现」寄托在客户先发现。上线后请手动验一次 `grep '\[LICENSE\]\[EXPIRING\]' "$LOG_FILE"` 有输出，否则 `LOG_FILE` 指错了、R5 永远不响。详见 `docs/deploy-runbook.md` §8.6。
- **私有部署必须在到期日之前演练过一次续期**：换 `data/license.key` + 重启才算生效，把「第一次换 key」留到到期当天，就是一次确定会发生的停机。平台 / SaaS 形态相反——改到期日下一请求即恢复，不需要重启，所以两种形态的续费提示文案不同。
- **多租户授权按企业配置（Phase 4 + B4 试用授权）**：`tenant_license` 表（迁移 `0029`）可按企业单独配席位 / 到期时间 / 功能开关；解析链为「该租户的行 → 全局 `license_*` 设置 → 无（不过期 / 不限席位）」。**平台模式下开通企业会自动落一条试用授权行**（口径取「系统设置 → 授权」的 `license_trial_enabled/days/seats`，缺省 14 天 / 5 席），到期自动降级只读——**降权是自动的，恢复不是**：客户续费请到「企业管理 → 授权」把到期日改到未来（或转正/改席位），不然后台一直是只读。存量企业**不会**被补行（无行 = 不限制），所以升级后不会有人突然被停服。私有 / 独立部署不走本表（单租户走 `data/license.key`）。运维可用 `cmd/license show --file data/license.key` 核对一份许可证的到期时间与席位数。
- **存储配额（B3）默认不限制**：`storage_usage` 表（迁移 `0032`）按租户累计上传量，取值链「租户覆盖（`storage_usage.quota_mb`）→ 全局 `storage_quota_mb` → 0 = 不限」。默认 0 是刻意的：升级后突然开始拒绝上传会让人猝不及防。要给 SaaS 报价时在「企业管理 → 授权与配额」里设上限即可（可单租户单独放大，不必为一个大客户放松所有人）。**注意口径**：用量统计自本功能启用起累计、**不含历史文件**，也不含覆盖写（`SaveBytes` 的三个固定名对象）——它回答的是"谁还在往里塞东西"，不是"磁盘上谁占了多少"。上传报「存储空间已用尽」时先看这个页面的已用/上限，再看日志有无 `[STORAGE][WARN]`（那表示累加失败、数字偏低）。

- **审计日志保留期（C3）默认不清理**：后台「系统设置 → 安全 → 审计日志保留天数」缺省 `0`=永不自动删除（删了不可逆，所以不做默认删除）。要合规留存策略就填 180/365；清理动作本身会记一条 `audit.purge` 审计（操作人显示「系统」）。启动清一次 + 每 12 小时一次（`AUDIT_PURGE_MINUTES`）。
- **集中日志（C8）：`LOG_FORMAT=json`**：切完每行一个 JSON 对象（`ts/level/msg/tag`，访问日志还有 `method/path/status/latency_ms/request_id`），配合 `deploy/promtail/config.yml` 进 Loki。不切也能跑，但出事时只能靠 grep 正则捞——「把 5xx 按路径聚合」这类问题答不上来。容器日志轮转已在 compose 里配 `max-size=10m / max-file=7`（**改完要 `--force-recreate`**）。
- **`/metrics` 加第二道门 `METRICS_ALLOW_CIDR`**：即使有人在界面上把 `metrics_enabled` 打开，白名单外的来源访问 `/metrics` 仍一律 404。CIDR 写错时**整体拒绝**（fail-closed），启动日志会点名哪条解析失败。
- **PITR（时间点恢复）要单独开启**：全量备份的恢复点是备份时刻，想回到「误操作前一秒」必须开 binlog（compose 的 mysqld 已带 `--log-bin`）并按小时跑 `scripts/backup_binlog.sh` 归档。阿里云 RDS 形态在控制台开启自动备份 + binlog 即可（正式站已确认无问题，见 §四第 9 项）；SQLite 形态没有 PITR；PG 本身支持 WAL 归档 PITR，但本仓库未内置该脚本，需 DBA 自行配置。
- **恢复演练要留档**：`scripts/restore_drill.sh` 结尾会直接打印可粘贴的记录正文，存进 `docs/drill-records/YYYY-MM-DD-<形态>.md`，每季度至少一次。「我们演练过」这句话在没记录时无法向客户/审计证明。
- **CI 门禁**：`.github/workflows/ci.yml` 共 **17 个 job，全部阻塞合并**。后端 `golangci-lint`（`backend/.golangci.yml`，只留 errcheck/govet/ineffassign/staticcheck/unused 五条「静默失败」类规则）、前端类型检查 `vue-tsc`、镜像构建、密钥扫描、许可清单过期检查、**备份链自检**（`scripts/selftest_backup.sh`，验「备份→恢复→逐字节一致」与失败路径）、**发版脚本自检**、依赖漏洞扫描（govulncheck + npm audit，2026-11-03 起）、端到端冒烟（`scripts/e2e_smoke.sh`，2026-11-09 起）、以及 **MySQL / PostgreSQL 双库 parity**（service 容器自供给，PG 为 2026-11-28 起）均为正式门禁。本地复跑两种 parity 见 `docs/deploy-runbook.md` §6。

## 四、必须由本人在外部系统完成（仓库代码无法代劳，2026-11-09 汇总）

> 这一节是「剩下的事」的边界：仓库内能自动化的都已收进 CI / 脚本 / 文档，
> 下面这些**没有一条能靠改代码完成**。已完成的打 ✅ 留痕，未完成的按状态逐项推进；
> 每项都写清「在哪做」和「怎么算做完」，避免把「我以为是做完了」当完成。

| # | 事项 | 在哪做 | 完成判据 | 当前状态 |
|---|---|---|---|---|
| 1 | 《用户隐私保护指引》审核 | mp.weixin.qq.com → 设置 → 服务内容声明 | 审核通过 + 真机点「存入通讯录」不再 `errno 112` | ✅ 2026-11-07 通过 |
| 2 | 真机验收（#163） | 真机 + 体验版小程序 | §0 / §1–§4 / §5 / R1–R4 全部通过并留档 | ✅ 2026-11-08 用户口述确认通过（**无逐项截图**，需对外举证时补一轮） |
| 3 | 小程序工信部备案 | 微信公众平台 → 小程序备案 | 备案号已下发并公示在关于页；只备域名不备小程序会在提审最后一步驳回 | ✅ 用户 2026-11-10 确认早已通过（换主体 / 新小程序须重新办） |
| 4 | 三类服务器合法域名 | mp.weixin.qq.com → 开发管理 → 开发设置 | `request` / `uploadFile` / `downloadFile` 都含生产域名（见 §0.5） | ✅ 2026-12-27 用户确认：朗汇正式站已正式上线，三类合法域名均早已配好且无问题（换主体 / 新小程序须重新办） |
| 5 | 私有部署换真 `LICENSE_PUB` | 构建期注入公钥，重签授权 | 旧占位公钥签发的证全部失效；与客户约好切换窗口再换 | ⬜ 需在私有交付时办理 |
| 6 | 手工部署设 `PII_ENC_KEY` | 部署机环境变量 / `runtime.env` | **在写任何 PII 之前**设定并备份；业务 PII 无 re-key，换钥＝存量密文不可解 | ⬜ 需在每台手工部署机核对 |
| 7 | 三把强随机密钥与后台凭据 | 部署环境 / 后台「系统设置」 | `JWT_KEY` / `ADMIN_PASS` 非缺省值；`WX_*`、对象存储、CDN 凭据配齐且真机能用 | ⬜ 需在服务器上核对（`preflight.sh` 的开发机 WARN/FAIL 多为假警报，判据见其注释） |
| 8 | EdgeOne 缓存与回源配置（原 CF 面板项 E3） | EdgeOne 控制台 + 源站 nginx | 源站按状态码分流发头（`/uploads/` 404 = `no-store`）；EdgeOne 遵循源站 `Cache-Control`；改缓存策略后按路径清缓存并验首次回源；`EO-Connecting-IP` 防直连生效 | ✅ CF 时代的 404 缓存雷 2026-11-07 已闭环；DNSPod+EdgeOne 迁移后按 `dns-migration-edgeone.md` §八复验通过；**wecard 阶段 A 直连：没有 EO 缓存/防直连可验，只验源站 `Cache-Control`；阶段 B 接入 EO 后必须另验一遍（含 `EO-Connecting-IP` 403）** |
| 9 | binlog 回放 / PITR 演练 | 服务器 + `docs/drill-records/` | 真跑一次时间点恢复并把记录正文存档 | ✅ 2026-12-27 用户确认：正式站用阿里云 RDS，PITR（时间点恢复）由 RDS 自动备份 + binlog 保障，无问题；代码侧回放链路已由 `scripts/restore_pitr_drill.sh` 在隔离容器验证（[记录](./drill-records/2026-11-23-pitr.md)）。换非 RDS 部署形态时按本项判据重验；季度恢复演练节奏见第 10 项 |
| 10 | 恢复演练季度节奏 | 服务器 + `scripts/restore_drill.sh` | 每季度至少一次，记录存进 `docs/drill-records/YYYY-MM-DD-<形态>.md` | ⬜ 周期性运维，非一次性可关 |
| 11 | 私有部署续期演练 | 客户现场 `data/license.key` + 重启 | 到期前换过一次 key 并确认写操作恢复，别把首次换证留到到期当天 | ⬜ 需约客户时间 |
| 12 | C4 水平扩展（Redis） | 架构演进 | 多副本共享限流/会话 | ⏸ **明确暂缓**：当前单实例部署不需要，不是缺陷 |
| 13 | 风格模板真机视觉验收 | 真机 + 体验版小程序 + 管理后台浏览器 | `docs/real-device-acceptance.md` §7 的 `T1–T17` 全部勾选，并按 T 编号记入验收记录；整体风格 4 款（P5 起按布局特色命名）看「配色+版式」，品牌配色 10 款看「只换主色」，**P5 起任意风格 × 任意色系 = 44 组合**由 `T17` 专验跨风格叠加；后台 44 张**按组合出图、按真机首页复刻版式、已做通用平台脱敏的完整首页长图示意（非真机截图）**只作四项 token 观感比对 + `T15` 版式对照 + `T16` 脱敏 / 底部收口核对，不能当验收结论 | ⬜ 2026-11-11 新增，2026-11-12 P5 扩到 36 组合，2026-11-16 品牌色扩到 10 款（宝蓝/正红）共 44 组合，待本人真机执行（代码侧守门 / token 与素材快照对账已闭环） |
| 14 | 首页展示数量 / 精选案例循环效果真机验收 | 真机 + 体验版小程序 + 管理后台 | `docs/real-device-acceptance.md` §D 的 `T18–T21` 全部勾选：业绩分类 0/2/20 截断（0 时精选与「更多案例」仍在）、精选 0/1/2/3（0 不显示、N 张均分整行、不足按实际）、多页才按效果轮播、`static/fade/scroll/flip` 四档多图轮播与单图退化静态、三页签互不冲掉且按租户隔离 | ⬜ 2026-11-17 新增（0049），代码侧守门与跨端对账已闭环，真机效果须本人过一轮 |

> 状态口径：✅ 已完成 / ⬜ 必须人工完成 / ⏸ 主动暂缓。
> 第 13 项是第二十三 / 二十四轮新功能带来的**追加验收面**，不属于第 2 项
> `#163` 的 28 项，不改写其「已通过」结论；44 个组合在真机上的观感、
> 冷启动一致性、后台首页风格示意对照必须本人过一轮。
> 后台示意图是「按真机首页复刻版式 + 按组合 token 上色 + 通用平台中性占位信息的
> 按风格实测收口长图（375×1297 / 1192 / 2406 / 1874，2x 出图）」，**不是真机截图**，画得再像也只用来比对主色 / 圆角 / 按钮 /
> 投影四项与 `T15` 的版式 / 素材对照、`T16` 的脱敏与底部收口核对，不能替代真机验收。
> 通用平台产品的示意图不得出现真实 / 演示企业名称、LOGO、人名与联系方式
> （第二十八轮已脱敏，由 `--check` 与 `theme.spec.ts` 双重拦住回退）。
> 仓库侧已闭环的证据分别在 `docs/real-device-acceptance.md`、
> `docs/commercial-readiness.md` 第十四轮订正块、第十八轮实施记录，
> 以及 `tools/nginx-check/verify.sh` 的行为守门。

## 五、一次上线窗口执行表（按依赖排序，2026-11-09）

> §四回答「还剩哪些事」，本节回答「**按什么顺序做完**」。分阶段不是好看，是被两条硬约束逼出来的：
> ① `PII_ENC_KEY` 必须在**写入任何 PII 之前**定下且备份，业务 PII 事后无法补（没有任何 re-key 通道）；
> ② 换 `LICENSE_PUB` 会让旧证全失效，必须与客户约好切换窗口，不能夹在上线当天做。
>
> ✅ **2026-11-10 订正**：小程序备案用户确认**早已通过**，原为唯一以「工作日」计的
> 最长串行项，现已从关键路径移除；阶段 0 只剩上面两条前置。换主体 / 新开小程序时
> 仍须重新备案，那时它又变回串行阻塞。
>
> 编号沿用 §四。标「🤖」的项有只读探测可替你判「生效没」，标「👤」的只能本人看。

| 阶段 | 时点 | 编号 · 事项 | 在哪做 | 完成判据 | 依赖 / 备注 |
|---|---|---|---|---|---|
| 0 | ~~T−5 工作日起~~ | #3 小程序工信部备案 ✅ | 微信公众平台 → 小程序备案 | 备案状态「已通过」，备案号已公示在小程序关于页 | **已完成（用户 2026-11-10 确认）**，不再是关键路径；换主体 / 新小程序须重新办 |
| 0 | T−1 可并行 | #6 `PII_ENC_KEY` 👤 | 部署机环境变量 / `data/runtime.env` | 首次写 PII **之前**设定；装完立即随配置文件备份，确认备份可还原 | 业务 PII 无 re-key，换钥＝存量密文不可解；统计链路解密失败现会打 `[PII][WARN]` 留痕，但不自愈。每台手工部署机各核一次 |
| 0 | T−1 可并行 | #5 私有部署换真 `LICENSE_PUB` 👤 | 构建期注入公钥 + 重签授权 | 旧占位公钥签发的证全部失效；切换窗口已与客户约定 | 仅私有交付形态；平台 / SaaS 形态跳过 |
| 1 | T−2 ~ T−1 | #4 三类服务器合法域名 ✅ | mp.weixin.qq.com → 开发管理 → 开发设置 | `request` / `uploadFile` / `downloadFile` **三类**都含该部署的域名；双站时两个域名都要登记 | ✅ 2026-12-27 用户确认朗汇正式站已无问题；换主体 / 新小程序须重新办。域名改动有次数限制与生效延迟，必须早于阶段 2 的真机复核；双站策略见 `docs/deploy-two-sites.md` §五，逐项判据见 `docs/real-device-acceptance.md` §0.5 |
| 1 | T−1 | #7 强随机密钥与后台凭据 🤖 | 部署环境 / 后台「系统设置」 | `JWT_KEY` / `ADMIN_PASS` 非内置缺省值；`WX_*`、对象存储、CDN 凭据配齐；`[SECURITY]` 告警清零 | **必须在该部署的服务器上**跑 `preflight.sh`，开发机裸跑的 FAIL 多是「本机无 .env」假警报；见 §三与脚本注释 |
| 1 | T−1 | #8 EdgeOne 缓存与回源 👤 | EdgeOne 控制台 + 源站 nginx | ① 源站 `Cache-Control` 原样透传（EdgeOne 默认遵循，CF 式 Browser TTL 覆盖问题不存在）；② 改策略后按路径清缓存，验首次回源；③ `EO-Connecting-IP` 防直连 403 | 五条公开接口与 `?v=` 查询串必须实测，EdgeOne **没有 `cf-cache-status`**；判据见 `docs/deploy-runbook.md` §5.0 |
| 1 | T−1 | 迁移目录同步 🤖 | 发版脚本 / 服务器 | 上线同步顶层 `backend/migrations/*.sql` 与 `history/`（全新部署用 `--exclude=history/`，升级才带归档）；`deploy_frontend.sh` 默认即硬门禁、不报缺文件（空库首次部署才用 `--fresh-install`）；启动日志**无** `[MIGRATE][FATAL]` | 只换二进制不换迁移 → 运行期才 `Unknown column`；已按 0001..0062 记账的旧库启动时自动切 `history/`，无需手设环境变量；补齐后 `./server migrate`，**不必重启** |
| 2 | **T 日** | 一键只读探测 🤖 | 服务器 | 下方探测块 8 条全部符合预期 | 全程 GET/HEAD，不写库、不重启、不清缓存 |
| 2 | T 日 | 三类域名真机生效 👤 | 真机 + 体验版小程序 | 上传头像（uploadFile）、海报换背景 / 小程序码（downloadFile）、普通接口（request）都通 | **开发者工具勾了「不校验合法域名」时完全复现不出来**，必须真机 |
| 2 | T 日 | #1 隐私指引复核 👤 | 真机 | 点「存入通讯录」不再 `errno 112` 死循环 | 2026-11-07 已审核通过；**换账号 / 换主体须重新提交**，审核 1~2 工作日又是串行阻塞 |
| 2 | T 日 | WX 凭据可用 🤖 | 后台「生成小程序码」 | 能出图，海报二维码与微信登录不卡 | `PREFLIGHT_WX_LIVE=1 scripts/preflight.sh` 可真调微信接口校验配对（只读校验） |
| 3 | T+1 ~ T+7 | #10 恢复演练 👤 | 服务器 + `scripts/restore_drill.sh` | 退出码 0；把脚本结尾打印的「留档正文」粘进 `docs/drill-records/YYYY-MM-DD-<形态>.md` | 每季度至少一次；升级迁移 / 改备份脚本 / 换部署形态后补跑 |
| 3 | T+1 ~ T+7 | #9 binlog 回放 / PITR 演练 ✅ | 服务器 + 留档 | 真跑一次时间点恢复并写进 `docs/drill-records/` | ✅ 2026-12-27 用户确认正式站阿里云 RDS 的 PITR 无问题；其他形态：SQLite 没有 PITR，自建 MySQL 需开 binlog 与 `scripts/backup_binlog.sh` 归档，PG 的 WAL PITR 需 DBA 自行配置（本仓库未提供脚本） |
| 3 | 到期前 | #11 私有部署续期演练 👤 | 客户现场 `data/license.key` + 重启 | 换 key 后写操作恢复；首次换证不留在到期当天 | 需约客户时间；平台形态改到期日下一请求即恢复，不用重启 |

**放弃上线的硬条件**（任一命中就别发版）：备案号未在关于页公示 / 换主体却未重新备案 / 三类域名缺任一 / 服务器上 `preflight.sh` 有 FAIL / `/healthz/ready` 返回 HTML / `/uploads/` 404 带 `immutable` / 启动日志有 `[MIGRATE][FATAL]` / `PII_ENC_KEY` 未备份。

### 一键只读探测（在服务器上整段粘贴）

```bash
# 在**仓库根目录**、该部署的服务器上整段粘贴；只读：只发 GET/HEAD，不写库、不重启服务、不清缓存。
# 双站时把两个 BASE 都跑一遍；每站先设好该站的 LOG_FILE 与 OBJ（真实对象名）。
LOG_FILE="/path/to/backend.log"   # weichuan: /www/wwwlogs/go/weichuan.log；wecard: .../wecard.log
for BASE in https://weichuan.ziyuanxingqiu.cn https://wecard.ziyuanxingqiu.cn; do
  HOST="${BASE#https://}"
  echo "===== $BASE ====="

  # 1) 就绪探针必须回 JSON；返回 HTML 说明被 SPA 兜底接走了（后端已死也照样 200）
  curl -sS --noproxy '*' -o /tmp/wc-healthz.out -w 'healthz HTTP %{http_code}\n' "$BASE/healthz/ready"
  head -c 200 /tmp/wc-healthz.out; echo

  # 2) SPA 兜底：必须带 Accept: text/html，否则命中 404 分支是预期行为
  curl -sSI --noproxy '*' -H 'Accept: text/html' "$BASE/login" | head -5

  # 3) /uploads/ 404 绝不能被长缓存（404 被锁一年的老事故）
  #    EdgeOne 没有 cf-cache-status，判据只有 cache-control: no-store
  curl -sSI --noproxy '*' "$BASE/uploads/__launch_probe_missing__.png" \
    | grep -iE '^(HTTP/|cache-control:)'
  #    期望：HTTP/2 404 + cache-control: no-store

  # 4) 对照：一个真实存在对象仍应是 immutable 长缓存（改 404 不能伤到 200）
  #    先把 OBJ 换成真实对象名；别把占位符直接留在 URL 里（`<` 会被 shell 当成重定向）
  OBJ="换成真实对象名"
  curl -sSI --noproxy '*' "$BASE/uploads/$OBJ" | grep -iE '^(HTTP/|cache-control:)'

  # 5) 公开接口：默认 no-store，无需在 EdgeOne 建公开接口缓存规则；显式开启 TTL 后重复请求应命中。错误分支与管理端始终无 cache-control
  curl -s -o /dev/null -D- "$BASE/api/home-layout?companyId=1" | grep -iE '^HTTP/|cache-control|^age:'
  curl -s -o /dev/null -D- "$BASE/api/card?staffId=999999"      | grep -iE '^HTTP/|cache-control'
  curl -s -o /dev/null -D- "$BASE/api/admin/login"              | grep -iE '^HTTP/|cache-control'

  # 6) 三个安全头 + 证书有效期
  curl -sSI --noproxy '*' "$BASE/api/admin/login" \
    | grep -iE '^(HTTP/|x-content-type-options:|x-frame-options:|referrer-policy:)'
  echo | openssl s_client -servername "$HOST" -connect "$HOST:443" 2>/dev/null \
    | openssl x509 -noout -dates

  # 7) 零依赖静态自检（必须在该部署的服务器上跑，且注入该部署的环境变量）
  PREFLIGHT_STRICT=1 PUBLIC_BASE_URL="$BASE" scripts/preflight.sh

  # 8) 启动日志里不该出现的三件事；有输出就要查，不能当噪音
  #    两站 LOG_FILE 不同（weichuan.log / wecard.log），别用同一个
  grep -E '\[SECURITY\]|\[MIGRATE\]\[FATAL\]|You trusted all proxies' "$LOG_FILE" | head -20 \
    || echo '无命中（符合预期）'

  # 9) 服务端时区：TZ 不设会静默按 UTC，统计每天 00:00–08:00 悄悄错位
  date
done
```

> 第 4 步的「真实对象名」和第 8 步的日志路径按现场替换；第 7 步 `PREFLIGHT_STRICT=1` 会把 WARN 也算失败，
> 但 `UPLOAD_BASE_URL` / `COOKIE_SECURE` / `WX_*` 这类 WARN 若值在后台「系统设置」里配过，是脚本读不到覆盖值的假警报，
> 到界面人工核对即可，**别照 WARN 回头重复改环境变量**。
> 这套 Nginx 行为另有桩版守门：`tools/nginx-check/run.sh`（115 条断言，会自动起 / 关 nginx 容器）；
> 直接裸跑 `verify.sh` 会因为没起服务而报一整片假失败。

### 仍然无法自动核验、必须本人看一眼的

换主体时是否需重新备案（MP 后台）、三类合法域名是否逐条登记（MP 后台）、EdgeOne 清缓存/回源配置（EdgeOne 控制台）、
`PII_ENC_KEY` 备份是否真的可还原、`LICENSE_PUB` 切换窗口是否与客户约好、真机上三类域名相关功能是否真通。
这些没有任何脚本能替你确认——**「界面上勾了」不等于「生效了」**，判据一律以上表为准。

另外两条属于**运营决策而非脚本可判**（2026-11-18 复核，仍成立）：

| 决策 | 为什么不能自动放行 | 判据 |
|---|---|---|
| 是否给某企业绑定云文件存储 | 绑定**即时生效**（无开关可退）：绑错的那一刻起新上传就进客户桶，而历史对象不会自动搬回，回滚只能改绑 | 先按 `docs/tenant-storage-r1-golive.md` 生成并 `check` snippet、确认至少一条 `location`，再在「文件存储」里绑定 |
| 是否启用客户自有域名 / 自有 CDN（R1-b） | 缺客户 CDN 刷新接口/凭据与「谁 Purge 客户边缘」的责任归属；未回答前翻用会让下架违规图在客户边缘留一年 | 由客户与运营评审 `docs/tenant-storage-r1-feasibility.md` §4，未评审前保持 R1（平台域名托管） |

业务 PII（员工/申请人姓名手机、修改快照）换 `PII_ENC_KEY` **没有 re-key**，密钥备份可还原性仍是人工必检项。
文件存储的凭据是**明文入库**（按产品决策，见 `docs/tenant-storage-design.md` §0.1），
既不依赖 `PII_ENC_KEY`，也没有换钥通道——它跟库本身同一权限等级，因此库的访问控制与备份加密是唯一防线。

## 关联文档
- 生产上线 Runbook：`docs/deploy-runbook.md`
- 部署与联调：`部署与联调.md`
- 安全边界：`SECURITY.md`
