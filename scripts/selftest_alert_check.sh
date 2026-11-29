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
#   6. 独立冷却键：授权刚报过仍能在同一分钟报迁移失败。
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
echo
echo "结果：PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
