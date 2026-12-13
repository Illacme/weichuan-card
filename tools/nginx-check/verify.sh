#!/bin/bash
# 对桩版 nginx 做行为验证：只看线上配置实际会产生什么响应
# 前置：先起容器（见 run.sh，它会把本目录挂到容器 /cfg，并发布 8443/8081）
set -o pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
R="--resolve weichuan.ziyuanxingqiu.cn:8443:127.0.0.1"
B="https://weichuan.ziyuanxingqiu.cn:8443"
# 统一模拟 EdgeOne 回源：线上模板要求 EO-Connecting-IP 存在，缺头直接 403。
# 需要测「无头直连」时用 `curl ... --noproxy '*'`（不要展开 NOPROXY），见 §11。
NOPROXY=(--noproxy "*" -H 'EO-Connecting-IP: 203.0.113.9')
ACCESS_LOG="$HERE/logs/access.log"
pass=0; fail=0
ok(){ printf '  \033[32m✓\033[0m %s\n' "$1"; pass=$((pass+1)); }
no(){ printf '  \033[31m✗\033[0m %s\n     → %s\n' "$1" "$2"; fail=$((fail+1)); }
# HTTP/2 的响应头一律小写，断言必须大小写不敏感
low(){ printf '%s' "$1" | tr 'A-Z' 'a-z'; }
chk(){ if [[ "$(low "$2")" == *"$(low "$3")"* ]]; then ok "$1"; else no "$1" "$2"; fi; }
bad(){ if [[ "$(low "$2")" != *"$(low "$3")"* ]]; then ok "$1"; else no "$1" "$2"; fi; }

echo "== 1. 80 → 443 强制跳转 =="
r=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "${NOPROXY[@]}" -H 'Host: weichuan.ziyuanxingqiu.cn' http://127.0.0.1:8081/api/foo)
chk "http 请求被 301 到 https" "$r" "301 https://weichuan.ziyuanxingqiu.cn/api/foo"

echo "== 2. healthz 三端点必须打到后端（P0-1）=="
for p in /healthz /healthz/live /healthz/ready /healthz/; do
  body=$(curl -sk "${NOPROXY[@]}" $R "$B$p")
  chk "$p → 后端 JSON" "$body" '"stub":"backend"'
done
chk "/healthz/live 的 uri 未被改写" "$(curl -sk "${NOPROXY[@]}" $R "$B/healthz/live")" '"uri":"/healthz/live"'
bad "/healthz 不返回 SPA 壳" "$(curl -sk "${NOPROXY[@]}" $R "$B/healthz")" 'SHELL'
# 关键：^~ /healthz 不能触发 nginx 内建 301（会与 Gin 互踢成死循环）
code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/healthz/")
chk "/healthz/ 不产生 301 死循环" "$code" "200"

echo "== 3. /api/ 与 /uploads/ 必须带上三个安全头（P1-5）=="
for p in /api/admin/login /uploads/a.png; do
  h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B$p")
  chk "$p 有 X-Content-Type-Options" "$h" "X-Content-Type-Options: nosniff"
  chk "$p 有 X-Frame-Options"        "$h" "X-Frame-Options: SAMEORIGIN"
  chk "$p 有 Referrer-Policy"        "$h" "Referrer-Policy: strict-origin-when-cross-origin"
  chk "$p 打到后端" "$(curl -sk "${NOPROXY[@]}" $R "$B$p")" '"stub":"backend"'
done

echo "== 3.5 /uploads/ 缓存策略必须按「文件名会不会变」拆开 =="
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/uploads/wxacode/12.jpg")
chk "小程序码 no-cache（会原地覆盖）" "$h" "cache-control: no-cache"
chk "小程序码 有 nosniff" "$h" "x-content-type-options: nosniff"
chk "小程序码 打到后端" "$(curl -sk "${NOPROXY[@]}" $R "$B/uploads/wxacode/12.jpg")" '"stub":"backend"'
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/uploads/deadbeef.png")
chk "随机名上传 immutable 长缓存" "$h" "cache-control: public, max-age=31536000, immutable"
chk "随机名上传 有 nosniff" "$h" "x-content-type-options: nosniff"
chk "随机名上传 有 X-Frame-Options" "$h" "x-frame-options: SAMEORIGIN"
# ^~（2026-11-03 起改）：/uploads/ 前缀命中后跳过全部正则 location——
# 2026-11-03 线上事故（/api/.../license 被「敏感文件 404」正则抢走 404）的根治之一。
# 原「让正则拦 /uploads/.env、/uploads/dump.sql」的保守设计随之撤销：
# 这类 URI 现在照常反代到后端（真正的访问控制在后端私有读鉴权），到达后端即正确。
for p in /uploads/.env /uploads/dump.sql; do
  body=$(curl -sk "${NOPROXY[@]}" $R "$B$p")
  chk "$p 反代到后端（不再被敏感文件正则管辖）" "$body" '"stub":"backend"'
done

echo "== 3.6 /uploads/ 404 绝不能带长缓存头（否则 CF 把「文件不存在」锁死一年）=="
# 对应线上事故：404 带 immutable → CF MISS→HIT 缓存一年 → thumbbackfill 补上文件也永远拿不到。
# 修复：map $status $uploads_cache 把非 200/206/304 全部降级。
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/uploads/missing$$.png")
chk "桩后端确实回了 404" "$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/uploads/missing$$.png")" "404"
chk "/uploads/ 404 是 no-store"        "$h" "cache-control: no-store"
bad "/uploads/ 404 不带 immutable"     "$h" "immutable"
chk "/uploads/ 404 仍带 nosniff"       "$h" "x-content-type-options: nosniff"
chk "/uploads/ 404 仍带 X-Frame-Options" "$h" "x-frame-options: SAMEORIGIN"
chk "/uploads/ 404 仍带 X-Robots-Tag"  "$h" "x-robots-tag: noindex"
# 200 路径不受影响（对照：改动不能伤到正常缓存）
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/uploads/deadbeef.png")
chk "/uploads/ 200 仍是 immutable 长缓存" "$h" "cache-control: public, max-age=31536000, immutable"
# wxacode 本来就 no-cache（含 404），后端故障期间也不会被长缓存
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/uploads/wxacode/missing$$.jpg")
chk "wxacode 404 仍是 no-cache" "$h" "cache-control: no-cache"

echo "== 3.7 /api/ 必须原样透传后端自己发的 Cache-Control =="
# 公开只读接口（/api/card、/api/home-layout、/api/projects、/api/services、
# /api/achievements）的短缓存**完全靠后端发的这个头**驱动：nginx 不信这个头、
# CF 也就拿不到 TTL。而 nginx 一旦在 /api/ 里写了自己的 add_header Cache-Control，
# 就会跟后端那个并存成两个值——CDN 取哪个不确定，且「到底生效了没」从响应上
# 根本看不出来。所以这里两条都要断：值在、且只有一个。
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/api/card")
chk "/api/card 的 Cache-Control 原样透传（含 s-maxage）" "$h" "cache-control: public, max-age=60, s-maxage=60"
n=$(low "$h" | grep -c '^cache-control:')
if [[ "$n" == "1" ]]; then
  ok "/api/card 只有一个 Cache-Control（nginx 没有叠加自己的）"
else
  no "/api/card 只有一个 Cache-Control（nginx 没有叠加自己的）" "实际出现 ${n} 个"
fi
bad "/api/ 不把公开接口降级成 no-cache" "$h" "cache-control: no-cache"

echo "== 4. /api/ 反代头是否正确 =="
j=$(curl -sk "${NOPROXY[@]}" $R "$B/api/x")
chk "Host 保持原始域名" "$j" '"host":"weichuan.ziyuanxingqiu.cn"'
chk "X-Forwarded-Host 已设置" "$j" '"xfh":"weichuan.ziyuanxingqiu.cn"'
chk "X-Forwarded-Proto=https" "$j" '"proto":"https"'

echo "== 5. real_ip 生效 + 不可伪造 =="
# 5a 正常 EdgeOne 回源：EO-Connecting-IP（NOPROXY 统一注入）被采信，$remote_addr 变成访客 IP
u="/api/probe-realip-$$"
j=$(curl -sk "${NOPROXY[@]}" $R "$B$u")
# $remote_addr 只能从 access_log 第一列看到 —— 桩后端回显的是它自己的 $remote_addr
lip=$(grep -a "GET $u " "$ACCESS_LOG" | awk '{print $1}' | tail -1)
chk "access_log 里 remote_addr = 访客真实 IP" "$lip" "203.0.113.9"
chk "X-Real-IP = 访客真实 IP"   "$j" '"xri":"203.0.113.9"'
chk "XFF 被覆盖为访客 IP"       "$j" '"xff":"203.0.113.9"'
# 5b 伪造：客户端自带 XFF 必须被丢弃（否则限流可绕过）
j=$(curl -sk "${NOPROXY[@]}" $R -H 'X-Forwarded-For: 9.9.9.9, 8.8.8.8' "$B/api/x")
bad "伪造的 XFF 未透传到后端" "$j" '9.9.9.9'
bad "伪造的 XFF 未透传到后端" "$j" '8.8.8.8'
# 5c 带 EO 头但不能凭客户端自带 XFF 冒充另一个 IP
j=$(curl -sk "${NOPROXY[@]}" $R -H 'X-Forwarded-For: 6.6.6.6' "$B/api/x")
bad "XFF 不被采信" "$j" '6.6.6.6'

echo "== 6. 静态资源缓存头 =="
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/assets/app-abc123.js")
chk "/assets/ 有 immutable" "$h" "Cache-Control: public, max-age=31536000, immutable"
chk "/assets/ 有 nosniff"   "$h" "X-Content-Type-Options: nosniff"
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/index.html")
chk "/index.html no-cache"  "$h" "Cache-Control: no-cache"
# 浏览器导航（Accept: text/html）才回落 SPA 壳；裸 curl 默认 Accept:*/* 现在会 404（预期）
h=$(curl -sk -D- -o /dev/null -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/")
chk "/ 落到 index.html 且 no-cache" "$h" "Cache-Control: no-cache"
chk "/ 返回 SPA 壳" "$(curl -sk -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/")" "SHELL"

echo "== 6.5 gzip 站点级兜底 =="
# 线上压缩目前靠宝塔面板全局开关，站点配置里这份是兜底——它失效没人会察觉，
# 所以必须在行为断言里钉住：Accept-Encoding: gzip 的 >1024B 文本资产必须压缩。
h=$(curl -sk -D- -o /dev/null -H 'Accept-Encoding: gzip' "${NOPROXY[@]}" $R "$B/assets/big-abc123.css")
chk ">1024B 文本资产被 gzip 压缩"  "$h" "content-encoding: gzip"
chk "gzip_vary 带上 Vary"          "$h" "vary: accept-encoding"
# 小响应（<gzip_min_length）不压缩，反证 min_length 真的在生效（而不是无脑全压）
h=$(curl -sk -D- -o /dev/null -H 'Accept-Encoding: gzip' "${NOPROXY[@]}" $R "$B/api/x")
bad "小响应不被压缩（min_length 生效）" "$h" "content-encoding: gzip"
# 已压缩格式（png）即使 >1024B 也不进 gzip_types——不烧无谓 CPU
h=$(curl -sk -D- -o /dev/null -H 'Accept-Encoding: gzip' "${NOPROXY[@]}" $R "$B/uploads/deadbeef.png")
bad "png 不被 gzip（不在 gzip_types）" "$h" "content-encoding: gzip"

echo "== 6.6 主题预览图：URL 带构建戳 → 可长缓存；但 404 绝不能 =="
# 事故复盘（2026-11-12）：这 36 组图的名字是「风格--色系」组合键（ink--brand-crimson.png），
# **不含内容 hash**，重出图后 URL 一个字都不变。原先这里没有 location 段，
# 源站不发 Cache-Control，Cloudflare 就按静态图片默认补 max-age=14400（4 小时）。
# 表现：发版成功、Network 全 200、无任何报错，但后台切风格预览图死活不变——
# 典型的「没人报错、用户却无从察觉」型静默失败。
#
# 第一版修法是 no-cache（每次回源校验）：能防旧图，但**把 CDN 废掉了**——
# 40MB 图集每次切风格都要跨境回源校验，用户明确反馈「消耗带宽太大」。
# 现行方案是把「防旧图」交给 **URL 上的 ?v=<构建戳>**（前端 previewAssetUrl 拼）：
#   · 没发版 → URL 与内容都不变 → 边缘/浏览器直接命中，零回源；
#   · 发版 → v 变了 → 全新 URL → 必回源取新图 → 客户端永远拿不到「新 URL + 旧图」。
# 所以这里断言 **immutable 一年**，而不是 no-cache；同时断言「不能是 no-cache」，
# 防止有人出于好心把 CDN 又关掉。404 的下限不变（见下）。
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/theme-previews/default--default.png")
code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/theme-previews/default--default.png")
chk "预览图返回 200"                  "$code" "200"
chk "预览图是 image/png"              "$h" "content-type: image/png"
chk "预览图可长缓存（一年 + immutable）" "$h" "cache-control: public, max-age=31536000, immutable"
bad "预览图不能退回 no-cache（CDN 会每次回源）" "$h" "cache-control: no-cache"
chk "预览图仍带 nosniff"              "$h" "x-content-type-options: nosniff"
chk "预览图仍带 X-Frame-Options"      "$h" "x-frame-options: SAMEORIGIN"
chk "预览图仍带 Referrer-Policy"      "$h" "referrer-policy: strict-origin-when-cross-origin"
chk "预览图仍带 X-Robots-Tag"         "$h" "x-robots-tag: noindex"
# 缺图必须真 404。若掉进 SPA 兜底会返回 index.html + 200：
# 前端 <img> 拿到 HTML 只显示破图，且这个 200 还会被 CDN 缓存住，越拖越死。
# 判据用 body 里有没有 SPA 壳标记（index.html 内容含 SHELL），
# 不能断言「非 text/html」——nginx 内置 404 页本身就是 146 字节的 text/html。
_body=$(curl -sk "${NOPROXY[@]}" $R "$B/theme-previews/missing$$.png")
code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/theme-previews/missing$$.png")
chk "缺图是 404（没落进 SPA 兜底）"    "$code" "404"
bad "缺图不能是 SPA 壳"               "$_body" 'SHELL'
# 这是 $preview_cache 存在的全部理由：add_header 区分不了状态码，
# 若把 immutable 写死，404 也会被 CF 锁一年（/uploads/ §3.6 同款老坑）。
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/theme-previews/missing$$.png")
chk "缺图 no-store（不会被锁一年）"    "$h" "cache-control: no-store"
bad "缺图不带 max-age"                "$h" "max-age"
# 缩略图与原图同属一个 location，缓存策略必须一致：后台列表窗口每次切风格取的都是
# `.thumb.png`，它若被长缓存而无构建戳，管理员看到的还是上一版版式（与事故同因）。
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/theme-previews/default--default.thumb.png")
chk "缩略图是 image/png"              "$h" "content-type: image/png"
chk "缩略图同样可长缓存（一年 + immutable）" "$h" "cache-control: public, max-age=31536000, immutable"
bad "缩略图不带 max-age=14400（CF 默认值）" "$h" "max-age=14400"

echo "== 7. 404 与 SPA 兜底不互相污染 =="
code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/assets/nope.js")
chk "缺失的 assets 返回 404（非 HTML）" "$code" "404"
code=$(curl -sk -o /dev/null -w '%{http_code}' -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/console/companies")
chk "SPA 深链(浏览器导航)返回 200" "$code" "200"
chk "SPA 深链返回壳" "$(curl -sk -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/console/companies")" "SHELL"

echo "== 7.5 SPA 兜底修复：仅 HTML 导航回落壳，其余 404（修老问题）=="
# 修复前：/auth.json、/.env、缺失 js 全返回 index.html + 200 → 扫描器误判找到文件、缺失资源报 MIME 错。
# 修复后：只有 Accept 含 text/html 的浏览器导航才回落壳；API/fetch/扫描器/缺失资源一律 404。
# 7.5a 非 HTML 请求（扫描器 / fetch / 缺失文件）→ 404，不再兜成 index.html
for p in /auth.json /firebase-config.json /google-services.json /config/secrets.yml /sdk.js; do
  code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B$p")
  chk "$p（非 HTML 请求） → 404" "$code" "404"
done
# 7.5b 裸 curl（默认 Accept:*/*）深链也 404（健康检查请打 /healthz）
code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B/some/deep/route")
chk "裸 curl 深链 → 404" "$code" "404"
# 7.5c 浏览器导航（Accept: text/html）仍正常回落壳，保证前端路由深链可用
code=$(curl -sk -o /dev/null -w '%{http_code}' -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/login")
chk "/login(浏览器导航) → 200" "$code" "200"
chk "/login 返回 SPA 壳" "$(curl -sk -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B/login")" "SHELL"

echo "== 8. 敏感文件拦截 =="
for p in /.env /go.mod /.git/config /backup.sql /LICENSE /readme.md /CHANGELOG /Dockerfile; do
  code=$(curl -sk -o /dev/null -w '%{http_code}' "${NOPROXY[@]}" $R "$B$p")
  chk "$p → 404" "$code" "404"
done
# 8a（2026-11-03 线上事故回归断言）：正则已段尾锚定 (^|/)(...)$，
# 业务 URI 里的 license 不再被敏感文件规则抢走。
# 修复前：正则 location 优先于普通前缀 location，/api/.../license 命中裸词 LICENSE
# （~* 不区分大小写）被 return 404（nginx HTML 页），后端零日志——
# 线上「授权与配额保存 = 网络异常」的根因。修复后应命中桩后端（200 + stub JSON）。
for p in /api/admin/companies/1/license /api/admin/companies/1/License /api/admin/companies/1/licenses; do
  body=$(curl -sk "${NOPROXY[@]}" $R "$B$p")
  chk "$p 到达后端（不被敏感文件正则误拦）" "$body" '"stub":"backend"'
done
# 8b /api/ 改 ^~ 后，600s 发布上传超时改为 ^~ 内的嵌套正则 location——路径不能丢
body=$(curl -sk "${NOPROXY[@]}" $R "$B/api/admin/companies/7/releases/upload")
chk "/api/admin/companies/7/releases/upload 仍反代到后端（嵌套 location 生效）" "$body" '"stub":"backend"'

echo "== 9. TLS 与头 =="
h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B/")
bad "nginx 不下发 HSTS（交给 CF）" "$h" "Strict-Transport-Security"
chk "Server 头隐藏版本号" "$h" "Server: nginx"
bad "Server 头无版本号" "$h" "Server: nginx/"
if curl -sk --tlsv1.1 --tls-max 1.1 "${NOPROXY[@]}" $R "$B/" >/dev/null 2>&1; then
  no "TLSv1.1 应被拒绝" "仍然握手成功"
else
  ok "TLSv1.1 已被拒绝"
fi
if curl -sk --tlsv1.2 "${NOPROXY[@]}" $R "$B/" >/dev/null 2>&1; then ok "TLSv1.2 可用"; else no "TLSv1.2 应可用" "握手失败"; fi
if echo | openssl s_client -connect 127.0.0.1:8443 -servername weichuan.ziyuanxingqiu.cn -tls1_3 2>/dev/null | grep -q 'Protocol *: *TLSv1.3'; then ok "TLSv1.3 可用"; else no "TLSv1.3 应可用" "握手失败"; fi

echo "== 10. 全站不可索引（robots.txt + X-Robots-Tag）=="
# 10a robots.txt 必须是真文件，不能掉进 SPA 兜底变成 index.html
h=$(curl -sk -D- "${NOPROXY[@]}" $R "$B/robots.txt")
chk "/robots.txt 是 text/plain" "$h" "content-type: text/plain"
bad "/robots.txt 不是 SPA 壳" "$h" "SHELL"
body=$(curl -sk "${NOPROXY[@]}" $R "$B/robots.txt")
chk "/robots.txt 全站禁抓" "$body" "Disallow: /"
chk "/robots.txt 有 User-agent" "$body" "User-agent: *"
# 10b X-Robots-Tag 必须覆盖每一条「自己有 add_header」的路径
#     （add_header 整组继承陷阱：漏一处就等于那条路径可被索引）
for p in / /index.html /console/companies /assets/app-abc123.js \
         /uploads/deadbeef.png /uploads/wxacode/12.jpg /api/admin/login; do
  h=$(curl -sk -D- -o /dev/null -H 'Accept: text/html' "${NOPROXY[@]}" $R "$B$p")
  chk "$p 带 X-Robots-Tag noindex" "$h" "X-Robots-Tag: noindex, nofollow, noarchive"
done
# 10c 反过来确认没有把「安全头」漏在某个 location 里（同一个继承陷阱的另一面）
for p in /assets/app-abc123.js /uploads/deadbeef.png /uploads/wxacode/12.jpg /index.html; do
  h=$(curl -sk -D- -o /dev/null "${NOPROXY[@]}" $R "$B$p")
  chk "$p 仍带 nosniff" "$h" "X-Content-Type-Options: nosniff"
done

echo "== 11. 仅允许 EdgeOne 回源（EO-Connecting-IP 存在性）=="
# NOPROXY 统一带 EO 头 → 模拟 EdgeOne 回源；这里用裸 curl 不带头 → 模拟直连源站。
# 注意：不能展开 NOPROXY，否则头会被自动带上，假失败会变假通过。
code=$(curl -sk --noproxy '*' $R -o /dev/null -w '%{http_code}' "$B/healthz/ready")
chk "无 EO 头（直连源站）被 403" "$code" "403"
code=$(curl -sk "${NOPROXY[@]}" $R -o /dev/null -w '%{http_code}' "$B/healthz/ready")
chk "带 EO 头（EdgeOne 回源）放行" "$code" "200"
# 已知取舍：头可伪造，免费版拿不到官方回源 IP 段做白名单；这条只证明存在性校验在工作。
code=$(curl -sk --noproxy '*' $R -H 'EO-Connecting-IP: 203.0.113.9' \
  -o /dev/null -w '%{http_code}' "$B/healthz/ready")
chk "伪造 EO 头仍放行（已知缓解非绝对安全）" "$code" "200"

echo
printf '通过 %d 项，失败 %d 项\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
