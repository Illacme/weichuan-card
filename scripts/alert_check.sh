#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 最小告警检查（零第三方依赖，六条规则，配 crontab 每分钟运行）：
#   R1 healthz    ：本地探活 GET /healthz/ready，非 2xx / 超时即告警。
#                   用 ready 而不是 live：R1 要抓的是「进程在但不可用」（DB 断开、
#                   实例宕机），live 只确认进程活着，查不出这类故障。
#                   也别用裸 /healthz：它只是索引页，恒 200 不判健康，DB 挂了照样
#                   绿，用它告警等于没告警；而且反代若把 location 写成带尾斜杠的
#                   形态，裸路径还会被 301 到 /healthz/，多一跳并可能在配置变化时
#                   踩进 301 循环。
#   R2 5xx        ：访问日志新增 [ACCESS-5XX] 行即告警（附请求 ID 便于排查）
#   R3 备份新鲜度 ：backups/ 最新备份文件年龄超阈值即告警
#                   （认 *.sql.gz / *.db.gz / *.dump.gz 三种产物，对应 MySQL /
#                    SQLite / PostgreSQL；backup.sh 失败时不落新文件，本规则可兜底
#                    捕获。漏认 PG 产物会让 PG 部署天天报「没有备份文件」，最后被
#                    静音。uploads-* / secrets-* 若存在也一并查——库备份新鲜但图片/
#                    密钥停跑，恢复时同样缺件）
#   R4 外部拨测   ：从本机之外访问对外地址（EXTERNAL_URL）：非 2xx / 耗时超阈值 /
#                   证书临近过期即告警。R1 是本机视角，看不出反代、证书、防火墙
#                   这类「本机全绿、用户全挂」的故障，R4 补的就是这一半。
#                   慢告警附 DNS/TCP/TLS/回源/传输五段耗时与主导阶段归因，并同时
#                   探一次本机 HEALTH_URL 作对照——否则「链路慢」只会让人误去查
#                   后端（2026-11-30 实测：本机 1ms、公网 1200ms，慢在 CDN 回源）。
#                   连续 EXTERNAL_SLOW_STREAK 次超阈值才告警，滤掉 CDN 回源单次尖峰。
#   R5 授权到期   ：日志新增 [LICENSE][EXPIRING] 行即告警。后端每天扫一次授权，
#                   把「还剩几天 / 已过期」写进日志；本规则是**唯一不需要有人登录
#                   后台**的通道，也是私有部署（没有平台后台，且到期即拒绝启动）
#                   唯一的指望。已过期与临期用不同的告警键，避免前者被后者的
#                   冷却窗口吞掉
#   R6 迁移失败   ：日志新增 [MIGRATE][FATAL] 行即告警。后端刻意「迁移失败也继续
#                   启动」（修完重启自愈），所以 listen :8080 不代表版本完整：
#                   2026-11-30 的 0068 事故里文件齐、记账没跟上、leads 表不存在，
#                   全靠人工翻启动日志才发现。发版门禁只比文件名，拦不住这一类。
#
# 定位：不替代 Prometheus/Alertmanager，而是「没有监控基建也能跑起来」
# 的最小闭环；规则是纯增量，随时可平滑迁到标准监控栈。
#
# 用法：
#   scripts/alert_check.sh
#   ALERT_WEBHOOK=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx \
#     HEALTH_URL=http://127.0.0.1:8080/healthz/ready \
#     EXTERNAL_URL=https://card.example.com/healthz/ready \
#     LOG_FILE=/var/log/weichuan/access.log \
#     BACKUP_DIR=./backups scripts/alert_check.sh
#
# 配置（环境变量，均有默认值）：
#   HEALTH_URL       默认 http://127.0.0.1:8080/healthz/ready（就绪探针，查 DB）
#   LOG_FILE         后端访问日志文件（AccessLog 的 stderr 收集处），
#                    默认 /var/log/weichuan/access.log
#   BACKUP_DIR       备份目录（与 backup.sh 的 BACKUP_DIR 一致），默认 ./backups
#   BACKUP_MAX_HOURS 最新备份允许的最大年龄（小时），默认 26（日备 + 2h 余量）
#   STATE_DIR        状态目录（日志偏移量 / 告警冷却时间戳），默认 /var/tmp/weichuan-alert
#   ALERT_TAG        告警消息来源标识，默认 weichuan-alert；多站点共用脚本时设为各自站名，
#                    例如正式站设 wecard-alert，避免两站告警在同一机器人群里混淆
#   ALERT_WEBHOOK    机器人 webhook（企业微信 / 钉钉，msgtype=text 同格式；
#                    飞书格式不同需自行调整 -d 负载）；未配置时告警打到 stderr
#   ALERT_COOLDOWN   同一规则两次告警的最小间隔（秒），默认 1800（防轰炸）
#   EXTERNAL_URL     外部拨测地址（对外 https 基址 + /healthz/ready），默认空=跳过 R4
#   EXTERNAL_MAX_MS      外部拨测耗时阈值（毫秒），默认 3000
#   EXTERNAL_SLOW_STREAK 连续超阈值多少次才告警，默认 2（滤掉单次瞬时尖峰）
#   CERT_MIN_DAYS        证书剩余有效期告警阈值（天），默认 14
#
# 平台：Linux（GNU coreutils）；BSD/macOS 的 stat/date 差异已在 file_mtime 内兼容。
# 依赖：bash、curl（探活 / 外部拨测 / webhook 推送）、grep/tail/wc、awk（耗时取整）、
# openssl（仅证书有效期，缺失则跳过该子项）。
# ─────────────────────────────────────────────────────────────
set -uo pipefail

HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8080/healthz/ready}"
LOG_FILE="${LOG_FILE:-/var/log/weichuan/access.log}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_MAX_HOURS="${BACKUP_MAX_HOURS:-26}"
STATE_DIR="${STATE_DIR:-/var/tmp/weichuan-alert}"
ALERT_TAG="${ALERT_TAG:-weichuan-alert}"
ALERT_WEBHOOK="${ALERT_WEBHOOK:-}"
ALERT_COOLDOWN="${ALERT_COOLDOWN:-1800}"
EXTERNAL_URL="${EXTERNAL_URL:-}"
EXTERNAL_MAX_MS="${EXTERNAL_MAX_MS:-3000}"
EXTERNAL_SLOW_STREAK="${EXTERNAL_SLOW_STREAK:-2}"
CERT_MIN_DAYS="${CERT_MIN_DAYS:-14}"

command -v curl >/dev/null 2>&1 || { echo "[alert_check] 需要 curl（探活与 webhook 推送）" >&2; exit 1; }
mkdir -p "$STATE_DIR"

# ── 通知：per-rule 冷却防轰炸；webhook 不可达时降级到 stderr ──
# 用法：send_alert <规则名> <消息> [冷却秒数]
send_alert() {
  local rule="$1" msg="$2" cooldown="${3:-$ALERT_COOLDOWN}"
  local now last stamp text safe
  now="$(date +%s)"
  stamp="$STATE_DIR/cooldown_$rule"
  last=0
  [ -f "$stamp" ] && last="$(cat "$stamp" 2>/dev/null || echo 0)"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  if [ $((now - last)) -lt "$cooldown" ]; then
    return 0
  fi
  echo "$now" > "$stamp"

  # 日志行可能含引号 / 反斜杠 / 换行，转义后截断再进 JSON
  safe="$(printf '%s' "$msg" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g' | cut -c1-300)"
  text="[$ALERT_TAG] $rule: $safe ($(date '+%F %T'))"
  if [ -n "$ALERT_WEBHOOK" ]; then
    if ! curl -fsS -m 10 -X POST "$ALERT_WEBHOOK" \
        -H 'Content-Type: application/json' \
        -d "{\"msgtype\":\"text\",\"text\":{\"content\":\"$text\"}}" >/dev/null 2>&1; then
      echo "${text}（webhook 发送失败，降级为本行输出）" >&2
    fi
  else
    echo "$text" >&2
  fi
}

# ── R1: healthz 就绪探活 ──
# 打的是 /healthz/ready（查 DB），不是 /healthz/live——后者在 DB 断开时仍返回 200，
# 用它做告警会漏掉「进程在但不可用」这一整类故障，而那正是 R1 存在的意义。
check_healthz() {
  if curl -fsS -m 10 -o /dev/null "$HEALTH_URL" 2>/dev/null; then
    return 0
  fi
  send_alert healthz "GET $HEALTH_URL 就绪探活失败（进程退出 / DB 不可达 / 端口不通 / 反代故障）"
}

# ── R2: 访问日志新增 [ACCESS-5XX] 行 ──
# 字节偏移量只扫增量，避免每次全量重扫造成重复告警；
# 日志轮转（文件变小）时偏移归零重扫，由冷却时间兜底防轰炸。
check_5xx() {
  if [ ! -f "$LOG_FILE" ]; then
    echo "[alert_check] 日志文件不存在，跳过 R2：$LOG_FILE" >&2
    return 0
  fi
  local size last new chunk sample
  size="$(wc -c < "$LOG_FILE" | tr -d ' ')"
  last=0
  [ -f "$STATE_DIR/log_offset" ] && last="$(cat "$STATE_DIR/log_offset" 2>/dev/null || echo 0)"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  if [ "$size" -lt "$last" ]; then
    last=0
  fi
  chunk="$(tail -c "+$((last + 1))" "$LOG_FILE" 2>/dev/null)"
  echo "$size" > "$STATE_DIR/log_offset"
  new="$(printf '%s\n' "$chunk" | grep -c '\[ACCESS-5XX\]')"
  if [ "${new:-0}" -gt 0 ]; then
    sample="$(printf '%s\n' "$chunk" | grep '\[ACCESS-5XX\]' | tail -1 | cut -c1-160)"
    send_alert 5xx "访问日志新增 $new 条 [ACCESS-5XX]；最新一条：$sample"
  fi
}

# ── R3: 备份新鲜度 ──
file_mtime() {
  stat -c %Y "$1" 2>/dev/null && return 0
  stat -f %m "$1" 2>/dev/null && return 0
  perl -e 'print((stat($ARGV[0]))[9])' "$1" 2>/dev/null
}

check_backup() {
  if [ ! -d "$BACKUP_DIR" ]; then
    echo "[alert_check] 备份目录不存在，跳过 R3：$BACKUP_DIR" >&2
    return 0
  fi
  local latest m age_h
  # 三种备份产物都要认：MySQL 是 .sql.gz，SQLite 是 .db.gz，PG 是 .dump.gz
  # （见 backup.sh 的 DB_DRIVER）。漏认任一种都会让该部署的 R3 永远
  # 「没有备份文件」——告警天天响，然后被静音。
  # 只按后缀匹配、不钉 weichuan- 前缀：文件名前缀是 DB_NAME（可配置），
  # 自定义库名下钉死前缀同样会误报「没有备份文件」。
  latest="$(ls -t "$BACKUP_DIR"/*.sql.gz "$BACKUP_DIR"/*.db.gz "$BACKUP_DIR"/*.dump.gz 2>/dev/null | head -1 || true)"
  if [ -z "$latest" ]; then
    # 从未备份，或备份停跑且旧文件已轮转——两种情况都意味着"当前没有可用备份"
    send_alert backup "备份目录 $BACKUP_DIR 中没有备份文件（从未备份，或备份停跑且旧文件已轮转）" 21600
    return 0
  fi
  m="$(file_mtime "$latest")"
  [ -n "$m" ] || return 0
  age_h=$(( ( $(date +%s) - m ) / 3600 ))
  if [ "$age_h" -ge "$BACKUP_MAX_HOURS" ]; then
    send_alert backup "最新备份 $(basename "$latest") 已 ${age_h}h 未更新（阈值 ${BACKUP_MAX_HOURS}h），备份任务可能未运行"
  fi

  # 文件资产与密钥包：只在「曾经产出过」时才查新鲜度。
  # 用对象存储的部署不会有 uploads-*，密钥由环境变量注入的也不会有 secrets-*，
  # 对它们天天告警只会把人训练成无视告警。
  local kind pat label latest_f m_f age_f key
  for kind in "uploads-*.tar.gz:上传文件:backup_uploads" "mirror-*.tar.gz:本地镜像:backup_mirror" "secrets-*.tar.gz.enc:运行时密钥:backup_secrets"; do
    pat="${kind%%:*}"; kind="${kind#*:}"
    label="${kind%%:*}"; key="${kind#*:}"
    latest_f="$(ls -t "$BACKUP_DIR"/$pat 2>/dev/null | head -1 || true)"
    [ -n "$latest_f" ] || continue
    m_f="$(file_mtime "$latest_f")"
    [ -n "$m_f" ] || continue
    age_f=$(( ( $(date +%s) - m_f ) / 3600 ))
    if [ "$age_f" -ge "$BACKUP_MAX_HOURS" ]; then
      # 每条用独立的告警键：共用同一个键会被冷却窗口吞掉，
      # 结果只看到「上传文件不新鲜」，密钥停跑反而没人知道。
      send_alert "$key" "最新${label}备份 $(basename "$latest_f") 已 ${age_f}h 未更新（阈值 ${BACKUP_MAX_HOURS}h）——恢复时会缺件"
    fi
  done
}

# ── R4: 外部拨测（R1 看不到的那一半：反代 / 证书 / 防火墙）──
# 从本机 curl 127.0.0.1 永远 200，而用户侧可能是「域名没解析 / 443 没放行 /
# 证书过期 / 反代 upstream 挂了」——这些只有从对外地址访问才暴露。
# 未配 EXTERNAL_URL 时跳过（很多部署用 UptimeRobot 之类的外部服务代劳，不重复造）。
#
# curl -w 原始计时 → 五段增量（毫秒）+ 主导阶段标识，输出格式："串|dominant"。
# 输入字段顺序必须与下面 -w 的 TIMING_FORMAT 一致：
#   http_code namelookup connect appconnect pretransfer starttransfer total
# curl 的 time_* 都是「从请求开始累计」的绝对秒数，必须相减才是本阶段耗时；
# 直接报 time_appconnect 会把 TCP 算进 TLS，报 time_starttransfer 会把
# DNS/TCP/TLS 全算进「后端」——那样分段等于没分。
# local_ms 是同机回环探活耗时：它若也慢，归因必须优先指向后端自身，
# 不能拿「公网慢」当结论（反之公网慢而本机快，就该查回源，别查后端）。
external_timing_summary() {
  awk -v local_ms="${2:-0}" '
    BEGIN { split("dns tcp tls origin body", names, " ") }
    {
      v[1] = $2 * 1000
      v[2] = ($3 - $2) * 1000
      v[3] = ($4 - $3) * 1000
      v[4] = ($6 - $5) * 1000
      v[5] = ($7 - $6) * 1000
      for (i = 1; i <= 5; i++) if (v[i] < 0) v[i] = 0
      printf "DNS %dms/TCP %dms/TLS %dms/回源+后端 %dms/传输 %dms", v[1], v[2], v[3], v[4], v[5]
      if (local_ms >= 200) { print "|backend"; next }
      max = 1
      for (i = 2; i <= 5; i++) if (v[i] > v[max]) max = i
      print "|" names[max]
    }
  ' <<< "$1"
}

check_external() {
  if [ -z "$EXTERNAL_URL" ]; then
    echo "[alert_check] 未设置 EXTERNAL_URL，跳过 R4（建议填对外 https 地址 + /healthz/ready）" >&2
    return 0
  fi
  local out code ms local_out local_ms summary breakdown dominant cause local_state
  # 五段计时必须来自同一次请求：分两次测会把链路抖动算成某一阶段慢，归因不可信。
  local TIMING_FORMAT='%{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_pretransfer} %{time_starttransfer} %{time_total}'
  out="$(curl -sS -o /dev/null -m 10 -w "$TIMING_FORMAT" "$EXTERNAL_URL" 2>/dev/null)" || out=""
  if [ -z "$out" ]; then
    # 无响应时直接返回：此时证书必然也取不到，再报一条 cert 只是重复噪音
    send_alert external "外部拨测 $EXTERNAL_URL 无响应（域名不可达 / 防火墙未放行 / 反代故障）"
    return 0
  fi
  code="${out%% *}"
  ms="$(printf '%s\n' "$out" | awk '{printf "%d", $7 * 1000}')"
  case "$code" in
    2??) ;;
    *) send_alert external "外部拨测 $EXTERNAL_URL 返回 HTTP ${code}（期望 2xx）：反代或后端异常" ;;
  esac
  # 连续超阈值滤波：CDN 回源偶发单次尖峰（EdgeOne 免费版 minutes 级抖动）不该
  # 每次都推企业微信。计数器放 STATE_DIR，每分钟跑一次天然构成「连续分钟」判定；
  # 未超阈值即清零，连续 EXTERNAL_SLOW_STREAK 次都超阈值才真正告警。
  local streak_file="$STATE_DIR/external_slow_streak" streak=0
  [ -f "$streak_file" ] && streak="$(cat "$streak_file" 2>/dev/null || echo 0)"
  case "$streak" in ''|*[!0-9]*) streak=0 ;; esac
  if [ -n "${ms:-}" ] && [ "$ms" -gt "$EXTERNAL_MAX_MS" ] 2>/dev/null; then
    streak=$((streak + 1))
    echo "$streak" > "$streak_file"
  else
    streak=0
    echo 0 > "$streak_file"
  fi
  if [ "$streak" -ge "$EXTERNAL_SLOW_STREAK" ]; then
    # 同机回环对照：本机也慢就优先归因后端，别把「公网慢」当结论。
    # 复用 HEALTH_URL（默认 127.0.0.1:8080），不另开配置项，免得两套探活地址漂移。
    local_ms=0
    local_out="$(curl -sS -m 3 -o /dev/null -w '%{time_total}' "$HEALTH_URL" 2>/dev/null)" || local_out=""
    if [ -n "$local_out" ]; then
      local_ms="$(printf '%s\n' "$local_out" | awk '{printf "%d", $1 * 1000}')"
    fi
    summary="$(external_timing_summary "$out" "$local_ms")"
    breakdown="${summary%%|*}"
    dominant="${summary##*|}"
    # 统一带本机后端对照：不管主导阶段是哪个，都要说明后端自身是否健康。
    # 2026-11-30 的 8169ms 告警里 TCP 主导分支没带这句，收到的人仍会去查后端。
    if [ "$local_ms" -ge 200 ]; then
      local_state="本机后端 ${local_ms}ms 也慢；"
    else
      local_state="本机后端 ${local_ms}ms 正常；"
    fi
    case "$dominant" in
      backend) cause="${local_state}瓶颈在后端自身（DB/慢查询）" ;;
      origin)  cause="${local_state}瓶颈在 CDN 回源/反代，先查回源配置与 nginx，别查后端" ;;
      tls)     cause="${local_state}瓶颈在 TLS 握手，先查证书与 CDN 边缘节点" ;;
      # TCP 慢几乎都是瞬时丢包重传或 CDN 任播路由抖动，不是防火墙持续拦截
      # （后者会一直失败，不会随后 15 次采样全正常）。给可执行的下一步。
      tcp)     cause="${local_state}瓶颈在服务器→CDN边缘链路，多为瞬时丢包/任播抖动；先 ping 边缘IP 看丢包，别查后端" ;;
      dns)     cause="${local_state}瓶颈在 DNS 解析，先查 DNS 服务" ;;
      body)    cause="${local_state}瓶颈在响应传输，先查带宽与响应体大小" ;;
      *)       cause="${local_state}阶段不明，按 DNS→TCP→TLS→回源→传输逐段排查" ;;
    esac
    # 变量名后紧跟全角标点时必须用花括号：zh_CN.UTF-8 下 bash 会把「；」当
    # 变量名的一部分，写成 $breakdown；会报 unbound variable（2026-11-30 踩到）。
    send_alert external_slow "外部拨测 $EXTERNAL_URL 连续 ${streak} 次超阈值（本次 ${ms}ms > ${EXTERNAL_MAX_MS}ms）；${breakdown}；${cause}"
  fi

  # 证书：只有 https 才查；openssl 缺失则跳过（不因缺工具让整条规则失效）
  case "$EXTERNAL_URL" in
    https://*) ;;
    *) return 0 ;;
  esac
  command -v openssl >/dev/null 2>&1 || return 0
  local hp host secs crc
  hp="$(printf '%s' "$EXTERNAL_URL" | sed -e 's#^https://##' -e 's#/.*$##')"
  host="${hp%%:*}"
  [ "$hp" = "$host" ] && hp="$host:443"
  secs=$((CERT_MIN_DAYS * 86400))
  crc=0
  cert_probe "$hp" "$host" "$secs" || crc=$?
  case "$crc" in
    0) ;;
    2) send_alert cert "取不到 ${host} 的证书（443 未开放 / 域名不可达 / SNI 不匹配）" 21600 ;;
    *)
      if cert_probe "$hp" "$host" 0; then
        send_alert cert "${host} 的证书将在 ${CERT_MIN_DAYS} 天内过期（已配自动续期可忽略）" 21600
      else
        send_alert cert "${host} 的证书已过期：所有 https 请求失败，小程序正式版不可用"
      fi
      ;;
  esac
}

# cert_probe <host:port> <servername> <checkend_seconds>
# 退出码：0=在 N 秒后仍未过期 / 1=已过期或即将过期 / 2=没拿到证书。
# 与 preflight.sh 的 cert_check 同源（两份脚本刻意不互相 source，避免依赖目录结构）。
cert_probe() {
  local hp="$1" sn="$2" end="$3" tmp pid i rc
  tmp="${STATE_DIR}/cert-${sn}-$$"
  ( printf '' | openssl s_client -servername "$sn" -connect "$hp" ) >"$tmp" 2>/dev/null &
  pid=$!
  i=0
  while [ "$i" -lt 100 ]; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
    i=$((i + 1))
  done
  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  # 与 preflight.sh 同理：拿不到证书要和「已过期」区分开
  grep -q "BEGIN CERTIFICATE" "$tmp" 2>/dev/null || { rm -f "$tmp"; return 2; }
  openssl x509 -noout -checkend "$end" <"$tmp" >/dev/null 2>&1
  rc=$?
  rm -f "$tmp"
  if [ "$rc" -ne 0 ] && [ "$end" != "0" ]; then rc=1; fi
  return $rc
}

# ── R5: 授权到期 ──
# 后端（internal/license/remind.go）每天扫一次授权，把临期 / 已过期的项写成：
#   [LICENSE][EXPIRING] scope=tenant company=3 name="朗汇机电" edition=trial \
#     expiresAt=2026-11-09 daysLeft=7 level=urgent
# 本规则把它变成一次推送。为什么这条通道不能省：授权到期会**自动**降级只读，
# 私有部署更是直接拒绝启动——这类事故的共同点是「发生前没有任何报错」，
# 只有翻日志或有人恰好打开后台才能发现。R5 是唯一不需要有人登录的通道。
check_license() {
  if [ ! -f "$LOG_FILE" ]; then
    return 0
  fi
  local size last chunk line key
  size="$(wc -c < "$LOG_FILE" | tr -d ' ')"
  last=0
  [ -f "$STATE_DIR/license_offset" ] && last="$(cat "$STATE_DIR/license_offset" 2>/dev/null || echo 0)"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  # 日志轮转（文件变小）时偏移归零重扫，由冷却时间兜底防轰炸
  if [ "$size" -lt "$last" ]; then
    last=0
  fi
  chunk="$(tail -c "+$((last + 1))" "$LOG_FILE" 2>/dev/null)"
  echo "$size" > "$STATE_DIR/license_offset"
  line="$(printf '%s\n' "$chunk" | grep '\[LICENSE\]\[EXPIRING\]' | tail -1 || true)"
  [ -n "$line" ] || return 0

  # 已过期与临期用**不同的告警键**：刚响过「还剩 7 天」又被「已过期」的冷却
  # 吞掉，正好漏掉最该看的那一条（与 R3 三件套各自独立键同一条教训）。
  case "$line" in
    *level=expired*) key=license_expired ;;
    *)               key=license_expiring ;;
  esac
  # 冷却 6 小时：授权是「天」级事件，一天响一次足够；但每次重启都会重打同一行，
  # 不设冷却会变成「重启几次就响几次」。
  send_alert "$key" "授权到期：$(printf '%s' "$line" | sed 's/.*\[LICENSE\]\[EXPIRING\][[:space:]]*//' | cut -c1-200)" 21600
}

# ── R6: 迁移失败（[MIGRATE][FATAL]）──
# 迁移按文件名顺序执行、失败即停且不记账，但后端不终止启动（backend/README.md
# 「失败不记账」一节），于是服务照常监听、接口却可能查不到新表新列。
# 发版门禁比的是 migrations 文件名清单，覆盖不到「文件齐、迁移没跑完」这一类，
# 因此这条日志必须有人看见——本规则就是那个「有人」。
check_migrate_fatal() {
  if [ ! -f "$LOG_FILE" ]; then
    return 0
  fi
  # 独立偏移文件：与 R2(log_offset) / R5(license_offset) 各扫各的增量。
  # 共用偏移量会互相吃掉对方的进度，谁先跑谁说了算，另一条规则从此沉默。
  local size last chunk count sample
  size="$(wc -c < "$LOG_FILE" | tr -d ' ')"
  last=0
  [ -f "$STATE_DIR/migrate_offset" ] && last="$(cat "$STATE_DIR/migrate_offset" 2>/dev/null || echo 0)"
  case "$last" in ''|*[!0-9]*) last=0 ;; esac
  # 日志轮转（文件变小）时偏移归零重扫，由冷却时间兜底防轰炸
  if [ "$size" -lt "$last" ]; then
    last=0
  fi
  chunk="$(tail -c "+$((last + 1))" "$LOG_FILE" 2>/dev/null)"
  echo "$size" > "$STATE_DIR/migrate_offset"
  count="$(printf '%s\n' "$chunk" | grep -c '\[MIGRATE\]\[FATAL\]')"
  if [ "${count:-0}" -gt 0 ]; then
    # 与 R2 同款：报条数 + 最新一条原文（保留迁移文件名，排障时直接知道卡在哪）。
    sample="$(printf '%s\n' "$chunk" | grep '\[MIGRATE\]\[FATAL\]' | tail -1 | cut -c1-240)"
    send_alert migrate_fatal "启动日志新增 $count 条 [MIGRATE][FATAL]（迁移未完成，服务可能版本不完整）；最新一条：$sample"
  fi
}

check_healthz
check_5xx
check_backup
check_external
check_license
check_migrate_fatal
exit 0
