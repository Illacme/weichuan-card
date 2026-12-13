# 域名迁移到 DNSPod + EdgeOne（执行 runbook）

> 目标：`ziyuanxingqiu.cn` 从 Cloudflare 迁到国内 DNS（DNSPod）+ EdgeOne CDN。
> 保留旧文档 `dns-migration-off-cloudflare.md` 作回滚参考。
>
> **状态（2026-12-12 20:00）：迁移主体完成。** 阶段 1 DNSPod 建记录 ✅、阶段 2 公共 CA 证书 ✅、
> 阶段 4 切 NS ✅、阶段 3 迁移期直连放行 ✅、**阶段 5 `weichuan` 接入 EdgeOne ✅（§六）**、
> 阶段 6 全身体检 ✅（§八）。当前基线是「DNSPod 托管 DNS + EdgeOne 加速 `weichuan`，其余子域
> 直连源站」；CF 时代结束，文中所有 `cf-cache-status` / CF 网段 / CF SSL 模式的内容都是历史成因记录，
> 只作回滚与排障档案，**不再是当前部署判据**。
>
> 仍未闭环的外部事项：其余子域是否接入 EdgeOne（可选）、24h 告警观察、CF 残留回源清理、凭据轮换（§五）。
> 双站（`weichuan` 测试 / `wecard` 正式）的部署口径见 [deploy-two-sites.md](deploy-two-sites.md)。

## 〇、对旧文档的事实纠正（2026-12-12 实测）

旧 runbook 写于 2026-12-01，以下三处与实测不符，以本节为准：

1. **EdgeOne 默认不校验源站证书**（官方 product/1552/125145）。回源 HTTPS 时只有基础版以上
   才能配置「源站证书校验」；免费/个人版就是"不校验"。所以 CF Origin CA 证书**能**用于
   EdgeOne 回源——换证书的真实理由是**没接 EdgeOne 的子域直连时浏览器不信任 Origin CA**，
   不是"EdgeOne 不认"。
2. **实际解析结构**：CF zone 里没有 weichuan/app/faka/km 四条具体 A 记录，它们靠
   `*.ziyuanxingqiu.cn` 通配 A 记录（→123.56.154.49）解析。另还有 in/m/n8n/ylb/qiniu/_dnsauth 等记录。
   TTL 都是 1（CF 的 automatic 模式），不是旧文档假设的 1800。迁 DNSPod 时通配记录必须重建。
3. **源站证书**：四站 issuer 均为 `CloudFlare Origin CA`，notAfter 2041-10-25（CA 有效但浏览器不信任）。

## 一、阶段 2 · 公共 CA 证书（✅ 2026-12-12 已完成）

在源站 `123.56.154.49`（宝塔 11.6 / nginx 1.26.3）执行：

- 用 **acme.sh 3.1.5** + **Cloudflare DNS-01** 申请 Let's Encrypt（ECC，ec-256）。
  - 服务器访问不了 raw.githubusercontent.com，acme.sh 主程序与 dnsapi hook 均从
    `https://gitee.com/neilpang/acme.sh/raw/master/...` 拉取。
- 四张证书部署到宝塔标准目录 `/www/server/panel/vhost/cert/<domain>/{fullchain.pem,privkey.pem}`，
  reload 命令用 **`/etc/init.d/nginx reload`**（`systemctl` 管不了这台机的 nginx，实测 reload 失败）。
- 申请前已备份证书与 nginx conf 到 `/root/dns-migration-backup-2026-12-12/`。
- 结果：四站 issuer 均变为 `Let's Encrypt`（YE1/YE2），有效期至 2027-03-12。
  从公网直连源站 IP（绕过 CF）验证四个 SNI 都返回公共 CA 证书 ✅。
- acme.sh cron：`39 3,9,15,21 * * *`，每天 4 次检查续期。已用 `--renew --force` 演练
  weichuan 的申请→部署→reload 全流程通过。CF 上 `_acme-challenge` TXT 记录零残留。

### 切 NS 后必须执行（否则续期会断）

CF DNS hook 在 NS 迁走后失效。服务器上已备好一键脚本：

```bash
bash /root/switch-dns-to-dnspod.sh
```

脚本内容：用 DNSPod DNS-01（`dns_dp`，凭据已内置）对四张证书 `--issue --force` 重签，
重新 `--install-cert` 部署到宝塔目录。**已于 2026-12-12 16:44 NS 生效后立即执行完成**：

- 四份域名配置的 `Le_Webroot` 均为 `dns_dp`，下次续期不再走 CF DNS-01。
- acme.sh 续期所需的 `DP_Id / DP_Key` 已持久化到 `/root/.acme.sh/account.conf`（权限 600）；
  脚本执行时部分域名复用了已有授权、跳过 DNS-01，-hook 没机会自动保存凭据，所以这一步是手工补齐的。
- 四份域名配置中残留的 `CF_Token / CF_Account_ID / CF_Zone_ID` 已删除。
- DNSPod 侧 `_acme-challenge` 临时 TXT 记录零残留。
- acme.sh 下次续期日期约在 2027-02-10（ARI 窗口内）。轮换 DNSPod Token 后必须同步改
  `/root/switch-dns-to-dnspod.sh` 和 `account.conf` 两处。
- 另需在 DNSPod 控制台确认 API Token 权限包含 `Domain.Dns` 写权限。

### 补办：主域 / www / m / ylb（2026-12-12 16:50–17:07）

切 NS 后复核发现**只换了四张不够**：`ziyuanxingqiu.cn.conf` 的 `server_name` 是
`www.ziyuanxingqiu.cn *.ziyuanxingqiu.cn ziyuanxingqiu.cn`，这一整组共用
`/www/server/panel/vhost/cert/ziyuanxingqiu.cn/` 一张旧 CF Origin CA 证书；`m`、`ylb`
两个独立站点也还是旧证书。浏览器会报不受信任。已补办三张公共 CA 证书：

| 证书 | 覆盖域名 | 部署目录 |
|---|---|---|
| `ziyuanxingqiu.cn_ecc` | `ziyuanxingqiu.cn` + `www.ziyuanxingqiu.cn` | `cert/ziyuanxingqiu.cn/` |
| `m.ziyuanxingqiu.cn_ecc` | `m.ziyuanxingqiu.cn` | `cert/m.ziyuanxingqiu.cn/` |
| `ylb.ziyuanxingqiu.cn_ecc` | `ylb.ziyuanxingqiu.cn` | `cert/ylb.ziyuanxingqiu.cn/` |

均为 DNSPod DNS-01 + Let's Encrypt ECC，`Le_Webroot='dns_dp'`，有效期到 2027-03-12。
至此这台源站上**所有对外域名**都是公共 CA 证书（in/n8n 在另一台机器，qiniu 走七牛 CDN）。

**本次踩坑（重要）**：

1. acme.sh 默认用 `https://dns.alidns.com/resolve` 做公共 DNS 预检。NS 刚切完，该 resolver
   仍缓存着旧的 Cloudflare NS（SOA 返回 `arushi.ns.cloudflare.com`），于是反复判定 TXT 未生效、
   一直等到超时。**新切 NS 后申请证书必须加 `--dnssleep 0`**，跳过本地预检，直接让 LE 查权威 DNS。
2. 上次中断/超时会在 DNSPod 留下同名 `_acme-challenge.*` TXT 记录，下次 `Record.Create` 会因
   重复而失败，acme.sh 报 `Error adding TXT record to domain`。重申请前先用 `Record.List`
   找出残留，逐个 `Record.Remove`；成功后 acme.sh 自己会清理，最终应为 0 条。
3. 不要把 `--dnssleep 0` 当成常态：它跳过的正是「DNS 真的生效了吗」这一层检查。
   只在 NS 切换后的缓存窗口用；日常续期仍应用默认检查。

### 自动续期加固（2026-12-12 18:35）

逐项核对并确认了自动续期闭环：

- **cron**：`39 3,9,15,21 * * * /root/.acme.sh/acme.sh --cron --home /root/.acme.sh`（每天 4 次）。
- **7 张证书**均在 `acme.sh --list`，续期日约 2027-02-10（ARI 窗口内）；`Le_Webroot` 全部 `dns_dp`。
- **凭据**：`account.conf` 中 `SAVED_DP_Id / SAVED_DP_Key`（acme.sh 对 mutable 变量用 `SAVED_` 前缀保存，
  直接 grep `^DP_Id` 会误判为缺失）。
- **DoH 自查隐患已修**：acme.sh 默认用阿里 DoH（`dns.alidns.com/resolve`）做 TXT 预检，切 NS 后
  部分节点仍缓存旧 CF NS，自查 20 分钟超时会 `_clearup` 并 `return 1` 直接终止续期——cron 不带
  `--dnssleep 0`，到续期窗口会重演。**已在 `account.conf` 持久设置 `DOH_USE='4'`**（腾讯 DoH
  `doh.pub`，与 DNSPod 同生态，正确看到 DNSPod 权威 NS）。这是 acme.sh 官方支持的环境变量，
  不改源码、不改 cron，保留每日自查价值。
- **端到端验证**：用临时子域 `acmetest` 完整走了一遍 DNS-01（TXT 写入 DNSPod → 腾讯 DoH 自查
  `All checks succeeded` → LE 签发），**未加 `--dnssleep 0`**，完全模拟 cron 路径，通过后已
  撤销证书、删目录、TXT 零残留。另对 `m` 做 `--renew --force`，签发+部署+reload 正常。

**关于宝塔面板「计划任务」看不到 acme.sh 续期**（用户实测截图提问）：这是正常的。
acme.sh 的续期写在系统 root crontab（`39 3,9,15,21 * * *`），宝塔面板只显示它自己管理的任务，
两者是独立机制。宝塔里那条「续签 Let's Encrypt 证书」（每天 02:26，跑
`acme_v2.py --renew_v2=1`）是**宝塔自带**的，只续签宝塔数据库里登记、且 `ps` 标记为待续签的证书
（按 `ssl_hash` 查记录、按 `save_path` 写回）；我们这 7 张是 acme.sh 外部签发、宝塔库里没登记，
所以既管不到也不会覆盖目录，两条任务互不干扰。8 个子域证书复核全部正常。

**宝塔续签任务的报错已修复（2026-12-12 18:50）**：

- 现象：宝塔那条每天报 `TypeError: argument of type 'NoneType' is not iterable`（acme_v2.py:2670），
  但日志末尾仍打 `Successful`（宝塔脚本不检查 python 退出码，是假象）。
- 根因：`ssl_info` 表里那张旧 CF Origin CA 证书（`*.ziyuanxingqiu.cn`，hash `972b207c...`）
  的 `info` JSON 里 `issuer` 是 `null`；宝塔续签代码先 `cert_info.get('issuer') in (...)` 能容忍 None，
  下一行 `"LiteSSl" in None` 就崩。
- 修法（**只改数据不改宝塔程序**，避免面板升级覆盖）：把该记录 `issuer: null` 改为 `issuer: ""`。
  这样宝塔会走「非 LE/TrustAsia，无法续签」分支跳过，不再崩溃。
  数据库已备份到 `/root/dns-migration-backup-2026-12-12/ssl_data.db.before-issuer-fix-*`。
- 验证：手动跑 `acme_v2.py --renew_v2=1` 退出码 0，8 张证书全部正常遍历、不再异常。
  顺带续签了宝塔库里登记的 `123.56.154.49` 面板证书（其自身正常行为）；我方 7 张证书复核全部未变。
- 那张旧 CF 证书未被任何 vhost 引用，留着无害，未删除。

> 若日后要停掉宝塔自带续签，可在宝塔面板停这条任务，但**不要停 root crontab 里的 acme.sh 那条**。

## 六、阶段 5 收尾：weichuan 接入 EdgeOne + 选 A 源站加固（2026-12-12 19:45）

### EdgeOne 接入（✅ 用户控制台操作完成）

- 免费版站点 `ziyuanxingqiu.cn`（站点 ID `zone-3y1hwxfcvo5`）已启用。
- `weichuan.ziyuanxingqiu.cn` 加速域名已接入：DNSPod 托管接入，CNAME 自动生效
  （`weichuan.ziyuanxingqiu.cn.eo.dnse2.com` → 国内节点）。源站 `123.56.154.49:443`，
  回源协议 HTTPS、回源 HOST = 加速域名。
- HTTPS：EdgeOne 边缘免费证书（TrustAsia DV，90 天自动续），和源站 LE 证书各司其职。
- 外部实测：DNS 已切 EdgeOne CNAME、公网 HTTPS 200、访客看到 TrustAsia 边缘证书、
  源站仍是 LE 证书。

### 源站防护的取舍：选 A（免费版不做 IP 白名单）

**关键事实**：EdgeOne「源站防护」（拿官方回源 IP 段做白名单）**仅支持付费套餐，免费版不支持**
（官方文档原文）。控制面板左侧「安全防护」下没有「源站防护」入口是正常的，不是操作问题。
也没有类似 Cloudflare 的公开回源 IP 列表。

给了用户两个选择：A 保持免费版 + nginx 层缓解；B 升级个人版（约 ¥30/月）拿官方回源 IP
做真正白名单。**用户选 A**。

**已实施的缓解（只改 weichuan 一个 server，不动其他域名）**：

- 在 `weichuan.ziyuanxingqiu.cn.conf` 加 `if ($http_eo_connecting_ip = "") { return 403; }`，
  放在 80→443 跳转之前。利用 EdgeOne 回源默认携带 `EO-Connecting-IP` 头的特性：
  经 EdgeOne 回源 → 有头放行；直连源站 IP → 无头 403。
- **这是缓解不是绝对安全**：该头可伪造（③ 直连时手动加假头仍 200 已验证），挡的是无脑直连，
  不是有prepared 的攻击者。真正锁死需付费版源站防护或回源双向认证。
- 备份：`weichuan.ziyuanxingqiu.cn.conf.before-eo-guard-*`。回滚：删 4 行 + reload。
- `geo $is_cf` 那段当时保留未动；**§七 已整块删除**，这里只记录操作顺序。

**三路验证**（全部符合预期）：① 走 EdgeOne → 200；② 直连源站+伪造 Host → 403；
③ 直连+假 EO 头 → 200（印证存在性校验）；④ 其他直连域名 app/faka/km/m/ylb → 全 200 未误伤。

### 遗留

- `app / faka / km / 主域 / m / ylb` 仍直连源站（未接 EdgeOne）。如需加速/防护，
  在 EdgeOne 同一站点「域名管理」加加速域名即可，源站配置同上。
- 防火墙：firewalld running 但 iptables INPUT policy ACCEPT（宝塔 IN_BT 链管理），
  源站 80/443 对外。选 A 下接受此风险。
- 迁移全部完成后轮换 root 密码 / CF Token / DNSPod Token。

**不在本次范围**：`in / n8n` 指向 `120.46.212.208`（另一台机器，无 SSH 凭据），
`qiniu` 是 CNAME 到七牛 CDN（证书由七牛侧管理）。这两个需要各自的负责人处理。

## 二、阶段 1 · DNSPod 建记录（✅ 2026-12-12 已完成）

域名原先被另一个 DNSPod 账号（昵称 c***dns）添加。已在控制台用 TXT 验证**取回到目标账号**
（验证 TXT 由 CF API 写入权威 DNS，验证通过后已生效）。取回账号的 DNSPod API：
ID `658989`。

取回后账号里残留旧账号的过期记录，已修正 + 补齐，最终 17 条（全部 TTL=600）：

| 主机 | 类型 | 值 | 来源 |
|---|---|---|---|
| `@` / `*` / `www` / `weichuan` / `app` / `faka` / `km` / `m` / `ylb` | A | `123.56.154.49` | 主服务 |
| `in` / `n8n` | A | `120.46.212.208` | 另一台机器，照搬 CF |
| `qiniu` | CNAME | `qiniu-ziyuanxingqiu-cn-idvs7a7.qiniudns.com` | 七牛 |
| `_dnsauth` | TXT | `2024031000...` | 域名验证，保留 |
| `@` | MX ×2 | `mxbiz1.qq.com` / `mxbiz2.qq.com` | **企业邮箱，CF 里没有，保留** |
| `@` | NS ×2 | `onion/parameter.dnspod.net` | DNSPod 取回后自动加，不动 |

> DNSPod 免费版 TTL 最小 600s（不能设 60）。CF 侧记录 TTL 是 1（auto），切 NS 后旧缓存很快过期。

## 三、阶段 3/4 · 切 NS 与直连验证（✅ 2026-12-12 16:45）

- NS 已在新网控制台切到 `onion.dnspod.net` / `parameter.dnspod.net`。
  本地向 `8.8.8.8`、`119.29.29.29`、`223.5.5.5` 查询均返回 DNSPod 两个 NS ✅。
- 切 NS 后 `weichuan / app / faka / km` 均直连 `123.56.154.49`，最初被 nginx 的
  `if ($is_cf = 0) { return 403; }` 拦截。已在
  `/www/server/panel/vhost/nginx/weichuan.ziyuanxingqiu.cn.conf` 中**注释掉这 3 行**
  （备份 `...conf.before-dnspod`），`nginx -t` + reload 通过。
- 公网绕代理实测：`https://<各子域>.ziyuanxingqiu.cn/` 均 HTTP 200、证书链校验通过、
  直连 IP `123.56.154.49` ✅。

> ⚠️ **迁移窗口风险**：CF 的 WAF / 限流 / Bot 管理此刻全部旁路，源站对全网直接开放。
> 这不是最终状态。EdgeOne 接入并验证回源正常后，必须重新启用「仅允许 CDN 回源」：
> 1. 先按 EdgeOne **官方回源 IP 段**更新 `geo` 与 `set_real_ip_from`（不要继续用 CF 网段）；
> 2. `real_ip_header` 改为 EdgeOne 传递真实客户端 IP 的头部；
> 3. 再取消注释上面那 3 行 403 规则，逐域验证后再保留。
> 在拿到 EdgeOne 官方回源段之前，宁可保持开放，也不要填 guesses —— 填错会把 CDN 回源也挡掉。

## 三·后续、阶段 5/6（执行结果）

- ~~阶段 5：EdgeOne 接入（DNSPod 托管接入，先只接 `weichuan`，稳定后扩展其余子域）~~
  ✅ **已完成**：`weichuan` 已接入 EdgeOne（§六）；其余子域暂直连，需要时在 EdgeOne 同站点追加加速域名。
- ~~阶段 6：验证收尾（外部拨测、小程序真机、24h 观察、清理旧 CF 配置）~~
  ✅ **外部拨测 + 全身体检已完成**（§八）；⏳ 小程序真机复核、24h 告警观察按
  `docs/launch-checklist.md` 执行；CF 残留回源被 403 挡住，清理属可选收尾。
- ~~切 NS 后立即执行 `bash /root/switch-dns-to-dnspod.sh`~~ ✅ 已于 2026-12-12 16:44 执行完成

## 五、迁移完成后的凭据轮换（待执行）

本次操作使用过的凭据应全部轮换：

- 服务器 root 密码
- Cloudflare Token
- DNSPod Token（轮换后同步修改 `/root/switch-dns-to-dnspod.sh` 与 `/root/.acme.sh/account.conf`）

## 四、回滚

证书回滚：从 `/root/dns-migration-backup-2026-12-12/` 恢复四套 CF Origin 证书 →
`/etc/init.d/nginx reload`。CF Origin CA 证书到 2041 年有效，回滚无损。
DNS/NS 回滚见旧 runbook §4。

## 七、清理 Cloudflare 遗留配置（2026-12-12 19:55）

用户要求清理 CF 专用配置。审计 + 清理结果：

**已删除**（仅 `weichuan.ziyuanxingqiu.cn.conf`，其他 vhost 无 CF 痕迹）：

- `geo $realip_remote_addr $is_cf { ... }` 整块（CF 15 个 IPv4 + 7 个 IPv6 网段）——
  `$is_cf` 变量已无任何生效规则引用（403 规则是注释的，防直连改用 EO 头）。
- `set_real_ip_from` 的 CF 网段 ×22 + `real_ip_header CF-Connecting-IP` + `real_ip_recursive on`
  → 换成 EdgeOne 版：`set_real_ip_from 0.0.0.0/0; set_real_ip_from ::/0;
  real_ip_header EO-Connecting-IP; real_ip_recursive on;`
  **这一步是必须的**：不换的话 EdgeOne 回源带的是 EO-Connecting-IP 而非 CF-Connecting-IP，
  real_ip 不生效，日志和后端 ClientIP() 拿到的全是 EdgeOne 节点 IP（限流按节点分桶形同虚设）。
  免费版拿不到官方回源 IP 段，只能信任所有来源；伪造头风险由 EO 头存在性 403 校验缓解。
- CF 403 规则的说明注释块。
- `/root/.acme.sh/dnsapi/dns_cf.sh` hook 文件（7 张证书均 dns_dp，不再需要）。
  acme.sh 主程序里的 `DOH_CLOUDFLARE` 等常量是程序自带代码、`DOH_USE='4'` 已锁定腾讯 DoH，**不动**。

**保留**：文件里 6 处带 "Cloudflare" 字样的**历史排障注释**（HSTS、Browser Cache TTL 等
2026-11 的成因记录）。这些是追溯"为什么这么配"的档案，逐条改写容易改错技术结论。
在文件顶部加了一段醒目的迁移状态说明：CF 时代已结束、下方 CF 字样仅为历史成因、当前以 EdgeOne 为准。

备份：`weichuan.ziyuanxingqiu.cn.conf.before-cf-cleanup-*`。

**验证**：① 走 EdgeOne 200；② 直连源站 403；③ 其他域名 app/faka/km/m/ylb 全 200；
CF 功能性配置 0 处、CF 凭据 0 处、`dns_cf.sh` 已删、7 张证书全 dns_dp、`nginx -t` 通过。

## 八、DNSPod + EdgeOne 全身体检（2026-12-12 19:55）

对外拨测 + 服务器内核对，结论：**整体正常，性能可接受，无阻断问题**。

### DNS 层（DNSPod）✅

- 权威 NS 在 `119.29.29.29 / 223.5.5.5 / 8.8.8.8` 交叉查询均返回
  `onion/parameter.dnspod.net`，切换彻底、无旧 NS 缓存。
- 全域名解析符合预期：`weichuan` → EdgeOne CNAME（`*.eo.dnse2.com` → 国内节点）；
  `www/app/faka/km/m/ylb/@` → `123.56.154.49`；`in/n8n` → `120.46.212.208`；
  `qiniu` → 七牛 CNAME。

### EdgeOne 层 ✅

- `weichuan` 连续 10 次访问全 200，CNAME 稳定解析到 3 个国内节点
  （`112.28.174.245 / 117.163.60.102 / 111.42.114.182`）。
- 边缘证书 TrustAsia DV (到 2027-03-11)，自动续期；访客 HTTPS 验证通过。
- **缓存行为正确**：首页源站发 `Cache-Control: no-cache`，EdgeOne 原样透传、不缓存；
  静态资源 `/assets/*.js` 发 `public, immutable, max-age=31536000`，EdgeOne 原样透传，
  二次请求头顺序变化（节点缓存直接返回）证明命中正常。EdgeOne 默认遵循源站 Cache-Control，
  不像 CF 那样覆盖 max-age——CF 时代的 Browser Cache TTL 坑自然消失。
- 一条 403 日志来源 `172.69.34.208`（AS13335 Cloudflare）是 **CF 侧残留回源**，
  被防直连规则正确挡掉；非 EdgeOne 节点，无业务影响。

### 源站层 ✅

- 真实 IP 还原生效：本机出口 `183.199.48.220` 经 EdgeOne 访问后，nginx 日志记录为
  `183.199.48.220`（真实访客 IP）而非 EdgeOne 节点 IP——`real_ip_header EO-Connecting-IP` 正确。
- 防直连：直连源站 IP 返回 403，经 EdgeOne 200，未误伤。
- nginx -t 通过；CPU 负载 0.00/0.08/0.10、内存 1140/1871MB、磁盘 40%，资源充裕。
- acme 续期闭环：cron 每天 4 次、7 张证书、`DOH_USE='4'` + `SAVED_DP_Id` 齐全。
- 宝塔续签任务当天 `Successful`（已修，不再报 TypeError）。
- 7 个对外域名全部 HTTP 200（weichuan 经 EO，其余直连），源站证书全到 2027-03-12。

### 性能

- 首页（no-cache，每次回源）稳定态 8 次：首字节 0.24~0.77s，多数 0.5~0.7s。
- 静态资源（EdgeOne 缓存命中）8 次：首字节 0.10~0.25s，**比回源快约 4~6 倍**。
- 波动来自跨地域到测试机的链路（测试端在境外经代理出口），国内真实用户走就近节点会更快。
- 结论：缓存配置正确、回源链路通畅，性能符合预期。

### 唯一观察项

- CF 侧仍有零星回源请求（来源 AS13335）被 403——说明 CF 配置未完全清理干净，
  但不影响业务（请求已被挡）。彻底清理需登录 CF 控制台删除旧 DNS 记录/页面规则，
  属可选收尾。

## 九、wecard 正式管理端证书（2026-12-13）

- 定位：`wecard.ziyuanxingqiu.cn` 作为正式产品管理端；`weichuan.ziyuanxingqiu.cn` 保留为客户线上测试环境。
- DNS：`wecard` A 记录指向源站 `123.56.154.49`，**直连源站，不接 EdgeOne**，因此不加 `EO-Connecting-IP` 防直连规则。
- 签发：沿用 acme.sh DNS-01（DNSPod），EC-256。acme.sh 当前默认 CA 为 **ZeroSSL**，
  有效期 `2026-12-13 ~ 2027-03-13`，下次续期约 `2027-02-27`。
- 部署：证书安装到 `/www/server/panel/vhost/cert/wecard.ziyuanxingqiu.cn/`，
  nginx 开启 443、HTTP 301 跳 HTTPS、TLS 1.2/1.3、HSTS 1 年；`nginx -t` 通过并 reload。
- 宝塔可见性：按既有格式登记到 `ssl_data.db`，并在 `ssl_saved/` 保存同套证书与 `info.json`。
- 验证：`https://wecard.ziyuanxingqiu.cn/healthz/ready` → `200 {"db":"up","status":"ok"}`，证书链验证通过。
  访问 `/` 返回 403 是因为 `frontend/` 目录尚未部署前端文件，不是证书问题。
- 续期：root crontab 的 acme.sh 每天 4 次巡检，覆盖 wecard。宝塔自带续签只识别
  Let's Encrypt / TrustAsia，会跳过 ZeroSSL 证书，因此这张证书以 acme.sh 为唯一续期来源。
- 备份：nginx 配置与 `ssl_data.db` 修改前快照在 `/root/dns-migration-backup-2026-12-12/`。
- 后续：**直连只是阶段性状态，不是终态**。wecard 部署并验收通过后，按
  [双站部署 §二阶段 B](deploy-two-sites.md) 接入同一个 EdgeOne 站点，届时再加
  `EO-Connecting-IP` 防直连与 `real_ip`；在那之前不能把 weichuan 的 EdgeOne 配置整份套过来。
