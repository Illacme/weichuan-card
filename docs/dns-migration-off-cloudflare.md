# 域名迁出 Cloudflare · 国内直连方案（待执行 runbook）

> 背景：2026-11-30 起 `weichuan.ziyuanxingqiu.cn` 晚高峰反复出现外部拨测超时
> （`external_slow` 8.1s，TCP 4.2s / 回源 3.4s）。取证确认根因不是后端：
> 根 NS 在 Cloudflare、国内访问经联通国际出口 `219.158.97.x`，晚高峰该出口拥塞；
> `/healthz/ready` 是 `cf-cache-status: DYNAMIC`，每次都回源，缓存救不了。
> 域名已 ICP 备案，目标是把国内线路改为直连源站，保留 Cloudflare 配置可随时切回。
>
> **状态：方案定稿，尚未执行。** 证书、nginx、DNS 任一项都没动过生产。

## 一、必须先认清的事实（决定了方案的边界）

1. **NS 一旦迁出 CF，CF 对该域名的所有配置立即失效**：CDN 代理、WAF、Rate Limiting、
   Page Rules / Redirect Rules / Cache Rules、Workers、SSL 设置、CF 统计分析全部不再生效。
   不是「只关掉 CDN」，是整套清掉。
2. **CF 免费版做不到「NS 不在 CF 但继续用 CF 代理」**。Partial/CNAME setup 是 Business 版功能。
   单域名场景下「海外仍走 CF」暂时落不了地——本方案按「国内海外都直连源站」执行，
   保留 CF 账号与原配置作为回滚选项；将来若有第二域名挂在 CF，可只加一条海外 CNAME 恢复。
3. **源站 4 个子域的证书全是 CF Origin CA**（`issuer=CloudFlare Origin CA`），
   浏览器不信任。迁 NS 后必须同步换成公共 CA 证书，否则 4 个站全部报证书错误。
4. `www.ziyuanxingqiu.cn` 和主域 `ziyuanxingqiu.cn` 在 nginx 里**没有独立站点**，
   DNS 迁走后若仍指向 CF IP（`104.21.82.48` / `172.67.153.106`）会彻底打不开。
   本方案把它们一并指向源站，落到默认站点（需验证默认站点行为，见 §4 步骤 3）。

## 二、现状盘点（2026-12-01 取证）

| 项 | 现状 |
| --- | --- |
| 注册商 | 北京新网数码信息技术有限公司 |
| NS | `arushi.ns.cloudflare.com` / `miles.ns.cloudflare.com` |
| SOA TTL | 1800s（切 NS 前需先降 TTL） |
| DNS 记录 | `ziyuanxingqiu.cn`、`www`、`weichuan`、`app`、`faka`、`km` 六条 A 记录，全部指向 CF 两个 IP；无 MX / TXT / CAA / SRV |
| 源站 | 阿里云 `123.56.154.49`（北京），宝塔面板，nginx 443 |
| 站点 | `weichuan` / `app` / `faka` / `km` 各有独立 conf；`www` 与主域无独立 conf |
| 证书 | 4 个子域均为 CF Origin CA，有效期到 2041-10-25（但公共浏览器不信任） |
| nginx 防护 | `geo $realip_remote_addr $is_cf` 只放行 CF 网段，直连源站返回 403；开了 `real_ip` 采信 `CF-Connecting-IP` |
| 限流 | 站点级无 `limit_req` / `limit_conn`；迁走后源站暴露，需补一层 |
| 告警 | 宝塔面板任务 id=8，每分钟跑 `scripts/alert_check.sh`，R4 外部拨测指向 CF 域名 |

## 三、目标架构

```
国内用户 ──A 记录──> 123.56.154.49:443 ──> nginx（公共 CA 证书）──> 后端 127.0.0.1:8080
海外用户 ──A 记录──> 123.56.154.49:443 ──> 同上（将来可用第二域名恢复 CF 代理）
```

- NS：迁到国内 DNS（推荐腾讯云 DNSPod，免费版支持分线路，便于将来只改海外记录恢复 CF）
- 证书：4 个子域全部换 Let's Encrypt（DNS-01 验证，切 NS 后用新 DNS 服务商的 API 续期）
- nginx：放行直连，但保留 `real_ip` 对伪造 XFF 的防护，并补站点级限流
- 回滚：把 NS 改回 CF 两个 NS + 恢复 CF Origin 证书 + 恢复 `$is_cf` 403 规则

## 四、执行顺序（严格按此顺序，每步有验证）

### 步骤 0 · 切换前准备（无暴露窗口，可提前做）

1. 注册腾讯云 DNSPod 账号并完成实名（域名已备案，可直接接入）。
2. 在 CF 后台申请一个仅含 `Zone:DNS:Edit` 权限的 API Token（用于 DNS-01 申请证书）。
   - 若不想申请 Token：可用 HTTP-01 文件验证申请，但切 NS 后续期方式要另定。
3. 备份线上配置（全部落到 `/root/dns-migration-backup-<日期>/`）：
   ```bash
   mkdir -p /root/dns-migration-backup-$(date +%F)
   cp -a /www/server/panel/vhost/nginx/{weichuan,app,faka,km}.ziyuanxingqiu.cn.conf /root/dns-migration-backup-$(date +%F)/
   cp -a /www/server/panel/vhost/cert/{weichuan,app,faka,km}.ziyuanxingqiu.cn/ /root/dns-migration-backup-$(date +%F)/
   ```
4. **降低 TTL**：在 CF DNS 把 6 条 A 记录 TTL 从 1800s 改到 **60s**，等 30 分钟以上
   让旧 TTL 过期。否则切 NS 后部分递归 DNS 会缓存旧 CF IP 长达 30 分钟。

### 步骤 1 · 在 DNSPod 建好记录（此时 NS 仍在 CF，不影响线上）

在 DNSPod 添加域名 `ziyuanxingqiu.cn`，建以下记录（**全部先设 60s TTL**）：

| 主机记录 | 类型 | 值 | 备注 |
| --- | --- | --- | --- |
| `@` | A | `123.56.154.49` | 主域，落到默认站点 |
| `www` | A | `123.56.154.49` | 同上 |
| `weichuan` | A | `123.56.154.49` | 名片小程序/后台主站 |
| `app` | A | `123.56.154.49` | |
| `faka` | A | `123.56.154.49` | |
| `km` | A | `123.56.154.49` | |

验证：DNSPod 里记录齐全，但**先不要切 NS**。

### 步骤 2 · 申请并部署公共 CA 证书（NS 仍在 CF 时做，用 DNS-01）

NS 还在 CF 时，用 CF API Token 走 DNS-01，为 4 个子域各申请 Let's Encrypt 证书。
宝塔路径：`网站 → 对应站点 → SSL → Let's Encrypt → DNS 验证`，或调用 `acme_v2.py`。

验证：
```bash
for d in weichuan app faka km; do
  openssl x509 -in /www/server/panel/vhost/cert/$d.ziyuanxingqiu.cn/fullchain.pem \
    -noout -issuer -enddate
done
```
期望 issuer 为 Let's Encrypt，不再是 CloudFlare Origin CA。

> 注意：此时可以放心重载 nginx 使用新证书——公共 CA 证书对 CF 回源同样有效，
> CF 的 Full/Strict 模式都信任 Let's Encrypt。所以先切换证书是安全的，无暴露窗口。

### 步骤 3 · 验证直连路径（nginx 仍 403，用临时放行验证）

临时在 nginx 加一条本机放行（`127.0.0.1` 已在 geo 白名单里），从源站本机验证：
```bash
curl --noproxy '*' -k --resolve weichuan.ziyuanxingqiu.cn:443:123.56.154.49 \
  -sS -o /dev/null -w '%{http_code}\n' https://weichuan.ziyuanxingqiu.cn/healthz/ready
```
期望 200。同时用公共 CA 证书验证（去掉 `-k`）：
```bash
curl --noproxy '*' --resolve weichuan.ziyuanxingqiu.cn:443:123.56.154.49 \
  -sS -o /dev/null -w '%{http_code}\n' https://weichuan.ziyuanxingqiu.cn/healthz/ready
```
期望 200 且无证书错误。

验证 `www` 与主域落到默认站点的行为：
```bash
for h in www.ziyuanxingqiu.cn ziyuanxingqiu.cn; do
  curl --noproxy '*' -k --resolve $h:443:123.56.154.49 \
    -sS -o /dev/null -w "$h %{http_code}\n" https://$h/
done
```
若不是预期页面，需在 nginx 补 `www` / 主域的 server 块或重定向规则。

### 步骤 4 · 改造 nginx（在切换窗口做，压到最短）

改 `geo $realip_remote_addr $is_cf` 的语义：从「只放行 CF，其他 403」改成「CF 与直连都放行」。

具体做法（保留 `real_ip` 防伪）：
- 保留 `geo ... $is_cf` 块本身（供 `real_ip` 判断 CF-Connecting-IP 是否可信）
- 把第 319 行的 `if ($is_cf = 0) { return 403; }` 删除或改成只拦明显的异常来源
- 补站点级限流（原站点没有）：
  ```nginx
  limit_req_zone $binary_remote_addr zone=wc_site:10m rate=20r/s;
  # server 内
  limit_req zone=wc_site burst=40 nodelay;
  ```
- `nginx -t` 通过后 `nginx -s reload`

验证：直连源站从任意 IP 返回 200，且伪造 `CF-Connecting-IP` 不生效（审计日志记真实 IP）。

### 步骤 5 · 切 NS（在注册商操作，我无法代劳）

在**新网**控制台把 `ziyuanxingqiu.cn` 的 NS 从
`arushi.ns.cloudflare.com` / `miles.ns.cloudflare.com`
改为 DNSPod 提供的两个 NS（如 `f1g1ns1.dnspod.net` / `f1g1ns2.dnspod.net`，以控制台实际给出为准）。

改完后验证解析：
```bash
dig +short NS ziyuanxingqiu.cn      # 应显示 DNSPod NS
for h in ziyuanxingqiu.cn www.ziyuanxingqiu.cn weichuan.ziyuanxingqiu.cn app.ziyuanxingqiu.cn faka.ziyuanxingqiu.cn km.ziyuanxingqiu.cn; do
  printf "%-32s " "$h"; dig +short A "$h" | tr '\n' ' '; echo
done
```
6 条都应是 `123.56.154.49`。

### 步骤 6 · 切换后验证（30 分钟内）

1. 浏览器打开 `https://weichuan.ziyuanxingqiu.cn/healthz/ready`，应 200 无证书警告。
2. 从本机跑外部拨测（阈值 2000ms）：
   ```bash
   EXTERNAL_URL=https://weichuan.ziyuanxingqiu.cn/healthz/ready \
     STATE_DIR=$(mktemp -d) ALERT_WEBHOOK= scripts/alert_check.sh
   ```
   期望 `external_slow` 不再出现，总耗时降到 200ms 以内（国内直连）。
3. 小程序真机打开名片页、海报页，确认接口与图片加载正常。
4. 观察 24 小时的 `weichuan-alert` 日志与企业微信告警，确认无误报。
5. TTL 稳定后把 DNSPod 6 条记录的 TTL 从 60s 调回 600s 或 1800s。

## 五、回滚路径

任一步出问题，按以下顺序回滚：

1. **NS 回退**：新网控制台把 NS 改回 CF 两个 NS。
2. **证书回退**：从备份目录恢复 4 个子域的 CF Origin 证书（§4 步骤 0 的备份）。
3. **nginx 回退**：恢复 4 个 conf 备份，`nginx -t` 通过后 reload（恢复 `$is_cf=0 → 403`）。
4. CF 侧原本的 WAF / Page Rules / Cache Rules 等配置**没有删除**，NS 切回即自动恢复，无需重建。

> CF Origin CA 证书有效期到 2041 年，回滚后仍可用，不用担心过期。

## 六、被影响的告警

迁移完成后 `scripts/alert_check.sh` 的 R4 需要跟着调整：

- `EXTERNAL_URL` 保持不变（还是那个域名），但它现在测的是直连而不是 CF 链路，
  阈值 `EXTERNAL_MAX_MS=2000` 对直连来说很宽松，可考虑收紧到 500ms。
- R4 里的 `cert_probe` 检查 CF Origin 证书时会失败；换成公共 CA 后正常。
- nginx 放行直连后，`geo $is_cf` 的注释与 `$is_cf` 使用点要同步更新，否则下次维护会误解。

## 七、待办清单（按执行状态勾选）

- [ ] 步骤 0：注册 DNSPod + 实名；申请 CF API Token（或改用 HTTP-01）；备份配置；CF 降 TTL 到 60s
- [ ] 步骤 1：DNSPod 建 6 条 A 记录（先不切 NS）
- [ ] 步骤 2：4 个子域申请并部署 Let's Encrypt 证书
- [ ] 步骤 3：本机验证直连 + 公共 CA 证书 + www/主域默认站点行为
- [ ] 步骤 4：nginx 放行直连 + 补限流 + `nginx -t` + reload
- [ ] 步骤 5：**用户在新网切 NS**（我无法代劳）
- [ ] 步骤 6：浏览器 / 外部拨测 / 小程序真机 / 24h 告警观察；TTL 调回
- [ ] 迁移后：收紧 R4 阈值，更新 nginx 注释与文档
