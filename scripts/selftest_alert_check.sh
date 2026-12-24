#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 告警脚本自检（不连服务器、不发真实 webhook、不碰真实日志）。
#
# alert_check.sh 是「出事那天才知道它坏没坏」的脚本：少一条规则、少一次调用、
# 偏移量写串、冷却键撞车，平时全绿，等真出事时静默。这里用临时日志 + 临时状态
# 目录跑真实脚本，把下面几条钉死：
#   1. 源码接线完整：R6 函数存在、底部被真实调用、头部注释口径一致；
#   2. [MIGRATE][FATAL] 首次出现即告警，消息带迁移文件名（能直接排障）；
#   3. 偏移只扫增量：无新增静默、再追加又报（用 ALERT_COOLDOWN=0 排除冷却假绿）；
#   4. 普通 [MIGRATE] 行不误报，日志缺失不崩；
#   5. R2/R5/R6 各自独立偏移：只追加 FATAL 时不会重报 5xx / 授权到期；
#   6. 独立冷却键：授权刚报过仍能在同一分钟报迁移失败；
#   7. R4 慢告警：五段计时来自同一次 curl、带同机回环对照与主导阶段归因，
#      本机慢时优先归因后端，消息真的把分解送出去（桩 curl 端到端）。
#
# 用法：bash scripts/selftest_alert_check.sh   （CI 里跑这个，退出码非 0 即失败）
# ─────────────────────────────────────────────────────────────
set -uo pipefail

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
ALERT="$SCRIPTS/alert_check.sh"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/weichuan-alert-selftest-XXXXXX")"
cleanup() { rm -rf "$ROOT"; }
trap cleanup EXIT

PASS=0
FAIL=0
ok()  { echo "  [PASS] $*"; PASS=$((PASS + 1)); }
bad() { echo "  [FAIL] $*"; FAIL=$((FAIL + 1)); }
head_() { echo; echo "── $* ──"; }
# 固定串匹配：正则元字符（方括号、星号）不能当模式用
has() { grep -qF -- "$2" "$1" 2>/dev/null; }

if [ ! -f "$ALERT" ]; then
  echo "FATAL: 找不到 $ALERT，自检无效"; exit 1
fi

mkdir -p "$ROOT/state" "$ROOT/backups"
printf 'fake backup payload\n' > "$ROOT/backups/selftest.sql.gz"
LOG="$ROOT/backend.log"
OUT="$ROOT/out"
: > "$LOG"

# 其余规则隔离掉，输出里只留我们要断言的告警：
#   R1 用 file:// 探活（不依赖端口）；R4 未配 EXTERNAL_URL 自动跳过；
#   R3 给一份新鲜备份；webhook 不配则告警落 stderr，方便直接断言。
COMMON=(
  HEALTH_URL="file:///etc/hosts"
  LOG_FILE="$LOG"
  BACKUP_DIR="$ROOT/backups"
  STATE_DIR="$ROOT/state"
  ALERT_WEBHOOK=
  EXTERNAL_URL=
)
run_alert() {
  local cooldown="$1"; shift
  env "${COMMON[@]}" ALERT_COOLDOWN="$cooldown" "$@" bash "$ALERT" > "$OUT" 2>&1
  RC=$?
}

fatal_line() {
  printf '2026/11/30 07:31:09 [MIGRATE][FATAL] %s\n' "$1" >> "$LOG"
}

# 量尺自检：夹具里得真能匹配到目标模式，否则后面的「不报」全是假绿。
if ! printf '%s\n' '[MIGRATE][FATAL] probe' | grep -q '\[MIGRATE\]\[FATAL\]'; then
  echo "FATAL: grep 模式本身失效，自检无效"; exit 1
fi

# ─────────────────────────────────────────────────────────────
head_ "1. 源码接线（防「函数写了但没人调用」的静默失效）"

if [ "$(head -30 "$ALERT" | grep -c '六条规则')" -eq 1 ] \
   && [ "$(head -30 "$ALERT" | grep -c 'R6 迁移失败')" -eq 1 ]; then
  ok "头部注释声明六条规则且写明 R6"
else
  bad "头部注释没同步到六条规则 / R6"
fi
if [ "$(grep -c '^check_migrate_fatal() {' "$ALERT")" -eq 1 ]; then
  ok "R6 函数定义存在且唯一"
else
  bad "R6 函数定义缺失或重复"
fi
if [ "$(grep -c '^check_migrate_fatal$' "$ALERT")" -eq 1 ]; then
  ok "R6 在脚本末尾被真实调用（不是只写在注释里）"
else
  bad "R6 没有被调用，或调用混在别的行里"
fi
CALL_TAIL="$(grep -nE '^check_[a-z0-9_]+$' "$ALERT" | tail -6 | sed 's/^[0-9]*://' | tr '\n' ' ')"
if [ "$CALL_TAIL" = 'check_healthz check_5xx check_backup check_external check_license check_migrate_fatal ' ]; then
  ok "六条规则按序调用，R6 未漏在五条之外"
else
  bad "底部调用序列不对：$CALL_TAIL"
fi
if has "$ALERT" "grep -c '\[MIGRATE\]\[FATAL\]'" \
   && has "$ALERT" "grep '\[MIGRATE\]\[FATAL\]'" \
   && [ "$(grep -c 'STATE_DIR/migrate_offset' "$ALERT")" -ge 1 ]; then
  ok "R6 匹配 [MIGRATE][FATAL] 且使用独立偏移量"
else
  bad "R6 匹配词或独立偏移量缺失"
fi

# ─────────────────────────────────────────────────────────────
head_ "2. 增量扫描行为（ALERT_COOLDOWN=0，静默只能来自偏移推进）"

run_alert 0
if [ "$RC" -eq 0 ] && ! has "$OUT" 'migrate_fatal'; then
  ok "空日志不告警（量尺有效）"
else
  bad "空日志竟报了迁移失败（rc=${RC}）"
fi

fatal_line '应用 0068_stat_visitor_session.sql 前置检查失败：stat_events 已有 351 行'
run_alert 0
if [ "$RC" -eq 0 ] && has "$OUT" '[weichuan-alert] migrate_fatal:' \
   && has "$OUT" '0068_stat_visitor_session.sql'; then
  ok "首次出现 FATAL 即告警，消息带迁移文件名"
else
  bad "首次 FATAL 没报出来（rc=${RC}）：$(tail -3 "$OUT" | tr '\n' ' ')"
fi

run_alert 0
if [ "$RC" -eq 0 ] && ! has "$OUT" 'migrate_fatal'; then
  ok "无新增时静默（偏移已推进，不是靠冷却吞掉）"
else
  bad "无新增仍重复告警（rc=${RC}）"
fi

fatal_line '部署包不完整：缺 0067_home_config_version.sql'
run_alert 0
if [ "$RC" -eq 0 ] && has "$OUT" 'migrate_fatal' \
   && has "$OUT" '0067_home_config_version.sql'; then
  ok "追加新 FATAL 再次告警，报的是新那一条"
else
  bad "增量 FATAL 没报（rc=${RC}）"
fi

# 日志轮转 + 负例：整文件换成普通 [MIGRATE] 行，只认标签前缀会误报
printf '2026/11/30 07:34:00 [MIGRATE] 数据库已是最新（无待应用迁移）\n' > "$LOG"
run_alert 0
if [ "$RC" -eq 0 ] && ! has "$OUT" 'migrate_fatal'; then
  ok "普通 [MIGRATE] 行不误报（轮转后偏移归零也不误报）"
else
  bad "普通 [MIGRATE] 行被误判为 FATAL（rc=${RC}）"
fi

run_alert 0 LOG_FILE="$ROOT/does-not-exist.log"
if [ "$RC" -eq 0 ] && ! has "$OUT" 'migrate_fatal'; then
  ok "日志文件缺失时跳过 R6，不崩也不误报"
else
  bad "日志缺失处理不对（rc=${RC}）"
fi

# ─────────────────────────────────────────────────────────────
head_ "3. 与 R2/R5 互不踩偏移量"

: > "$LOG"
rm -f "$ROOT/state"/*
printf '2026/11/30 07:35:00 [ACCESS-5XX] status=500 path=/api/x\n' >> "$LOG"
printf '2026/11/30 07:35:01 [LICENSE][EXPIRING] scope=tenant daysLeft=7 level=urgent\n' >> "$LOG"
fatal_line '应用 0068_stat_visitor_session.sql 前置检查失败'
run_alert 0
if has "$OUT" '[weichuan-alert] 5xx:' && has "$OUT" '[weichuan-alert] license_expiring:' \
   && has "$OUT" '[weichuan-alert] migrate_fatal:'; then
  ok "三条规则同轮各报各的，互不遮挡"
else
  bad "三条规则没各自触发：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

run_alert 0
if ! has "$OUT" 'weichuan-alert'; then
  ok "同轮再跑三条都静默（各自偏移均已推进）"
else
  bad "有规则重复告警：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

fatal_line '应用 0069_admin_todo_subscribe.sql 前置检查失败'
run_alert 0
if has "$OUT" '[weichuan-alert] migrate_fatal:' \
   && ! has "$OUT" '[weichuan-alert] 5xx:' && ! has "$OUT" '[weichuan-alert] license_expiring:'; then
  ok "只追加 FATAL 时仅 R6 报，R2/R5 没被带着重报"
else
  bad "R6 偏移与 R2/R5 串了：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

# ─────────────────────────────────────────────────────────────
head_ "4. 独立冷却键（ALERT_COOLDOWN=21600）"

: > "$LOG"
rm -f "$ROOT/state"/*
printf '2026/11/30 07:36:00 [LICENSE][EXPIRING] scope=tenant daysLeft=7 level=urgent\n' >> "$LOG"
run_alert 21600
if has "$OUT" '[weichuan-alert] license_expiring:'; then
  ok "授权到期先报一次，写下冷却时间戳"
else
  bad "授权到期没报出来，冷却用例无效"
fi

fatal_line '应用 0068_stat_visitor_session.sql 前置检查失败'
run_alert 21600
if has "$OUT" '[weichuan-alert] migrate_fatal:'; then
  ok "授权刚报过仍能报迁移失败（冷却键独立，未被吞）"
else
  bad "迁移失败被授权的冷却窗口吞掉了"
fi

# ─────────────────────────────────────────────────────────────
head_ "5. R4 慢告警的阶段分解与归因（别再让人猜是不是后端）"

LIB="$ROOT/alert_lib.sh"
# 截断底部调用后 source：测的是真实函数，不是自检里另抄一份的代理。
sed '/^check_healthz$/,$d' "$ALERT" > "$LIB"

if [ "$(grep -c '^external_timing_summary() {' "$ALERT")" -eq 1 ] \
   && has "$ALERT" 'summary="$(external_timing_summary'; then
  ok "R4 阶段解析函数定义唯一且被真实调用"
else
  bad "R4 阶段解析函数缺失或没被调用"
fi

if has "$ALERT" '%{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_pretransfer} %{time_starttransfer} %{time_total}' \
   && has "$ALERT" "-w '%{time_total}' \"\$HEALTH_URL\""; then
  ok "R4 一次采齐七字段（五段计时）并用同机回环做对照"
else
  bad "R4 阶段字段或回环对照缺失"
fi

if has "$ALERT" '${breakdown}' && has "$ALERT" '${cause}' \
   && ! has "$ALERT" '先查后端与带宽'; then
  ok "慢告警带阶段分解与归因，误导文案「先查后端与带宽」已移除"
else
  bad "慢告警没带分解/归因，或还留着旧文案"
fi

# 量尺自检：样本必须解析出非零分段，否则后面的归因断言在空串上空转
STATE_DIR="$ROOT/state" bash -c "source '$LIB'; external_timing_summary '200 0.003 0.190 0.440 0.441 1.130 1.131' 1" > "$ROOT/summary"
if has "$ROOT/summary" 'DNS 3ms/TCP 187ms/TLS 250ms/回源+后端 688ms/传输 1ms' \
   && has "$ROOT/summary" '|origin'; then
  ok "线上实测样本：五段增量算对，主导阶段=回源"
else
  bad "阶段增量或归因不对：$(cat "$ROOT/summary")"
fi

STATE_DIR="$ROOT/state" bash -c "source '$LIB'; external_timing_summary '200 0.003 0.190 0.440 0.441 3.080 3.081' 900" > "$ROOT/summary2"
if has "$ROOT/summary2" '|backend'; then
  ok "本机回环也慢时归因优先指向后端（不被公网慢带偏）"
else
  bad "本机慢却仍归因公网：$(cat "$ROOT/summary2")"
fi

STATE_DIR="$ROOT/state" bash -c "source '$LIB'; external_timing_summary '200 0.001 0.010 0.000 0.010 1.500 1.501' 1" > "$ROOT/summary3"
if has "$ROOT/summary3" 'TLS 0ms' && has "$ROOT/summary3" '|origin'; then
  ok "http 无 TLS 时该段归零而非负数"
else
  bad "http 样本的 TLS 段处理不对：$(cat "$ROOT/summary3")"
fi

# 桩 curl：按 -w 内容返回预设计时，全程不连服务器、不发 webhook
STUB="$ROOT/stub"; mkdir -p "$STUB"
printf '#!/usr/bin/env bash\nfor a in "$@"; do\n  case "$a" in\n    *time_namelookup*) printf "200 0.003 0.190 0.440 0.441 3.080 3.081"; exit 0 ;;\n    "%%{time_total}") printf "0.001"; exit 0 ;;\n  esac\ndone\nexec /usr/bin/curl "$@"\n' > "$STUB/curl"
chmod +x "$STUB/curl"
if [ "$("$STUB/curl" -sS -o /dev/null -w '%{http_code} %{time_namelookup}' https://x)" = '200 0.003 0.190 0.440 0.441 3.080 3.081' ]; then
  ok "桩 curl 按 -w 返回预设计时（端到端用例不是假绿）"
else
  bad "桩 curl 没接上，下面的断言会假绿"
fi

OLD_PATH="$PATH"
PATH="$STUB:$PATH"
# 阶段分解用例只跑一轮，显式设 EXTERNAL_SLOW_STREAK=1 让单次超阈值即报
run_alert 0 EXTERNAL_URL=https://example.com/healthz/ready EXTERNAL_MAX_MS=2000 EXTERNAL_SLOW_STREAK=1
PATH="$OLD_PATH"
if has "$OUT" '[weichuan-alert] external_slow:' \
   && has "$OUT" 'DNS 3ms/TCP 187ms/TLS 250ms/回源+后端 2639ms/传输 0ms' \
   && has "$OUT" '别查后端'; then
  ok "慢告警端到端：消息自带五段分解与「别查后端」归因"
else
  bad "慢告警消息没带分解/归因：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

# 2026-11-30 8169ms 告警：TCP 主导分支漏了本机对照，收到的人仍会去查后端。
# 七种归因必须全部带 local_state 前缀，并在 TCP 主导时给出可执行的排障方向。
if [ "$(grep -c 'cause="${local_state}' "$ALERT")" -ge 7 ]; then
  ok "七种归因分支全部带本机后端对照前缀"
else
  bad "有归因分支漏了本机后端对照（TCP 主导那次就漏了）"
fi

STUB_TCP="$ROOT/stub-tcp"; mkdir -p "$STUB_TCP"
printf '#!/usr/bin/env bash\nfor a in "$@"; do\n  case "$a" in\n    *time_namelookup*) printf "200 0.001 4.204 4.765 4.766 8.168 8.169"; exit 0 ;;\n    "%%{time_total}") printf "0.001"; exit 0 ;;\n  esac\ndone\nexec /usr/bin/curl "$@"\n' > "$STUB_TCP/curl"
chmod +x "$STUB_TCP/curl"
PATH="$STUB_TCP:$PATH"
run_alert 0 EXTERNAL_URL=https://example.com/healthz/ready EXTERNAL_MAX_MS=2000 EXTERNAL_SLOW_STREAK=1
PATH="$OLD_PATH"
if has "$OUT" '[weichuan-alert] external_slow:' \
   && has "$OUT" 'TCP 4202ms' \
   && has "$OUT" '本机后端 1ms 正常' \
   && has "$OUT" '瞬时丢包/任播抖动' \
   && has "$OUT" '别查后端'; then
  ok "TCP 主导告警：五段分解 + 本机对照 + 瞬时链路归因齐全"
else
  bad "TCP 主导告警缺关键提示：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

# ─────────────────────────────────────────────────────────────
head_ "6. R4 连续超阈值滤波（单次尖峰不报 / 连续两次报 / 正常清零）"

if has "$ALERT" 'EXTERNAL_SLOW_STREAK="${EXTERNAL_SLOW_STREAK:-2}"' \
   && has "$ALERT" 'external_slow_streak'; then
  ok "连续阈值默认 2 次，且用独立状态文件计数"
else
  bad "连续阈值默认值或计数器缺失"
fi

# 可控桩 curl：由 $ROOT/mode 决定慢/快，避免真实网络抖动影响三态断言
STUB_TOGGLE="$ROOT/stub-toggle"; mkdir -p "$STUB_TOGGLE"
cat > "$STUB_TOGGLE/curl" <<EOF
#!/usr/bin/env bash
for a in "\$@"; do
  case "\$a" in
    *time_namelookup*)
      if [ "\$(cat "$ROOT/mode" 2>/dev/null)" = "slow" ]; then
        printf "200 0.003 0.190 0.440 0.441 3.080 3.081"
      else
        printf "200 0.001 0.010 0.020 0.021 0.100 0.100"
      fi
      exit 0 ;;
    "%{time_total}") printf "0.001"; exit 0 ;;
  esac
done
exec /usr/bin/curl "\$@"
EOF
chmod +x "$STUB_TOGGLE/curl"
STREAK_STATE="$ROOT/streak_state"; mkdir -p "$STREAK_STATE"
RUN_STREAK() {
  PATH="$STUB_TOGGLE:$PATH" run_alert 0 STATE_DIR="$STREAK_STATE" \
    EXTERNAL_URL=https://example.com/healthz/ready EXTERNAL_MAX_MS=2000 "$@"
  PATH="$OLD_PATH"
}

printf 'slow' > "$ROOT/mode"
RUN_STREAK
if ! has "$OUT" 'external_slow:'; then
  ok "第 1 次超阈值：只累计不告警（滤掉单次尖峰）"
else
  bad "第 1 次超阈值就报了：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

RUN_STREAK
if has "$OUT" '[weichuan-alert] external_slow:' && has "$OUT" '连续 2 次超阈值'; then
  ok "第 2 次连续超阈值：告警且消息带连续次数"
else
  bad "第 2 次连续超阈值没报：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

printf 'fast' > "$ROOT/mode"
RUN_STREAK
if ! has "$OUT" 'external_slow:'; then
  ok "恢复正常：不告警且计数器清零"
else
  bad "恢复正常仍告警：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

printf 'slow' > "$ROOT/mode"
RUN_STREAK
if ! has "$OUT" 'external_slow:'; then
  ok "清零后再次单次超阈值：仍不告警（证明清零生效，非靠冷却吞掉）"
else
  bad "清零后单次超阈值就报（计数器没清）：$(grep 'weichuan-alert' "$OUT" | tr '\n' ' ')"
fi

# ─────────────────────────────────────────────────────────────
echo
echo "结果：PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
