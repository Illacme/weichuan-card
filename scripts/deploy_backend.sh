#!/usr/bin/env bash
#
# 后端一键部署：交叉编译 → 同步迁移 → 换二进制 → 重启 → 完整核对。
#
# 为什么有本脚本：0111（2027-01-01）部署时只换了二进制、没同步 migrations/，
# 启动日志「数据库已是最新」、列根本没建——没有报错没有告警，是靠人工核对
# 迁移日志才发现的。另外 ssh 里 `chain && nohup ... &` 会把链丢进后台子 shell、
# 结果核不全。本脚本把整套步骤与核对固化：
#   1. 本地交叉编译（GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath）
#   2. rsync migrations/history/（增量，缺哪些迁移文件一眼可见）
#   3. 备份当前二进制（保留最近 PRUNE_KEEP 个，默认 10）
#   4. 停旧进程（按 8081 监听 pid 定位，不误伤其它站点的 server 进程）
#   5. 换二进制 + setsid 重启（重启命令 20s 内不返回也继续，交给第 6 步核对）
#   6. 独立 ssh 核对：sha256 / 监听 pid / MIGRATE 日志 / healthz/ready
#
# 用法：
#   scripts/deploy_backend.sh                 # 编译 + 部署 + 核对
#   scripts/deploy_backend.sh --no-build      # 跳过编译（复用现有产物）
#   scripts/deploy_backend.sh -n              # dry-run：只编译并列计划，不改服务器
#   PRUNE_KEEP=20 scripts/deploy_backend.sh   # 备份保留 20 个
#
# 环境变量：
#   DEPLOY_HOST   ssh 目标，默认 root@123.56.154.49
#   SSH_OPTS      追加 ssh 参数
#   SITE_ROOT     远端站点根，默认 /www/wwwroot/wecard.ziyuanxingqiu.cn
#   PRUNE_KEEP    备份保留个数，默认 10（0 = 不清理）
#   RESTART_WAIT  重启后 ready 轮询秒数上限，默认 30
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT/backend"
DEPLOY_HOST=${DEPLOY_HOST:-root@123.56.154.49}
SSH_OPTS=${SSH_OPTS:-}
SITE_ROOT=${SITE_ROOT:-/www/wwwroot/wecard.ziyuanxingqiu.cn}
PRUNE_KEEP=${PRUNE_KEEP:-10}
RESTART_WAIT=${RESTART_WAIT:-30}
REMOTE_BACKEND="$SITE_ROOT/backend"
REMOTE_LOG="/www/wwwlogs/go/wecard-direct.log"
LOCAL_BIN="$BACKEND_DIR/server-linux-amd64.new"

NO_BUILD=0
DRY_RUN=0

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31m✗ [ deploy ] %s\033[0m\n' "$*" >&2; exit 1; }

usage() { awk 'NR > 2 { if (/^#/) { sub(/^# ?/, ""); print; next } else { exit } }' "$0"; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --no-build) NO_BUILD=1 ;;
        -n|--dry-run) DRY_RUN=1 ;;
        -h|--help) usage 0 ;;
        *) die "未知参数：${1}（--help 看用法）" ;;
    esac
    shift
done

HEAD_SHORT=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo "dev")
if git -C "$ROOT" diff --quiet 2>/dev/null && git -C "$ROOT" diff --cached --quiet 2>/dev/null; then
    say "[ deploy ] HEAD=${HEAD_SHORT}（工作区干净，vcs.revision 可对齐提交）"
else
    warn "⚠️  工作区有未提交改动：部署产物的 vcs.revision 仍是 ${HEAD_SHORT}，但内容可能与提交不一致"
fi

# ---------- 1. 编译 ----------
if [ "$NO_BUILD" != 1 ]; then
    say "== 1/6 交叉编译 =="
    (cd "$BACKEND_DIR" && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o server-linux-amd64.new ./cmd/server) \
        || die "交叉编译失败"
else
    say "== 1/6 跳过编译（--no-build）=="
    [ -f "$LOCAL_BIN" ] || die "--no-build 但找不到 $LOCAL_BIN"
fi
LOCAL_SHA=$(shasum -a 256 "$LOCAL_BIN" | awk '{print $1}')
REV=$(go version -m "$LOCAL_BIN" 2>/dev/null | sed -n 's/.*vcs.revision=\([0-9a-f]*\).*/\1/p' || true)
MOD=$(go version -m "$LOCAL_BIN" 2>/dev/null | sed -n 's/.*vcs.modified=\([a-z]*\).*/\1/p' || true)
echo "  sha256=${LOCAL_SHA:0:24}… vcs.revision=${REV:-?} modified=${MOD:-?}"

# ---------- 2. 同步迁移 ----------
say "== 2/6 同步 migrations/history/（增量）=="
if [ "$DRY_RUN" = 1 ]; then
    echo "  （dry-run）将 tar 传输到 $DEPLOY_HOST:$REMOTE_BACKEND/migrations/history/ 并清理多余文件"
else
    # 远端没有 rsync（2027-01-01 实测），用 tar 管道：SQL 都很小，全量覆盖成本可忽略。
    # --no-xattrs 消掉 macOS provenance 扩展头在 GNU tar 上的告警（不支持时忽略）。
    TAR_XOPT=""
    tar --no-xattrs -cf /dev/null -C "$BACKEND_DIR/migrations/history" . >/dev/null 2>&1 && TAR_XOPT="--no-xattrs"
    COPYFILE_DISABLE=1 tar $TAR_XOPT -czf - -C "$BACKEND_DIR/migrations/history" . \
        | ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "tar -xzf - -C $REMOTE_BACKEND/migrations/history/" \
        || die "迁移传输失败——迁移文件是独立交付物，不与二进制一起换（0111 教训）"
    # 清理远端多余文件（显式清单，不用通配符误删）：
    comm -13 \
        <(ls -1 "$BACKEND_DIR/migrations/history/" | sort) \
        <(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "ls -1 $REMOTE_BACKEND/migrations/history/" 2>/dev/null | sort) \
        > "${TMPDIR:-/tmp}/wecard-del-$$" || true
    if [ -s "${TMPDIR:-/tmp}/wecard-del-$$" ]; then
        ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "cd $REMOTE_BACKEND/migrations/history && rm -f -- $(tr '\n' ' ' < ${TMPDIR:-/tmp}/wecard-del-$$)" \
            || die "清理远端多余迁移文件失败"
    fi
    rm -f "${TMPDIR:-/tmp}/wecard-del-$$"
    LOCAL_N=$(ls -1 "$BACKEND_DIR/migrations/history/"*.sql | wc -l | tr -d ' ')
    REMOTE_N=$(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
        "ls -1 $REMOTE_BACKEND/migrations/history/*.sql | wc -l" 2>/dev/null | tr -d ' ')
    [ "$LOCAL_N" = "$REMOTE_N" ] || die "迁移数量不一致：本地 ${LOCAL_N} vs 远端 ${REMOTE_N}（核对清理逻辑）"
    echo "  ✓ 迁移 ${LOCAL_N} 个，本地与远端一致"
fi

# ---------- 3. 定位当前进程并备份 ----------
say "== 3/6 备份与停旧进程 =="
if [ "$DRY_RUN" = 1 ]; then
    echo "  （dry-run）将备份 $REMOTE_BACKEND/server-linux-amd64 → .bak-<时间戳>，保留最近 $PRUNE_KEEP 个"
else
    OLD_PID=$(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
        "ss -ltnp 2>/dev/null | grep ':8081 ' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2" || true)
    OLD_PID=${OLD_PID:-}
    if [ -n "$OLD_PID" ]; then
        CWD=$(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" "readlink /proc/$OLD_PID/cwd" 2>/dev/null || true)
        [ "$CWD" = "$REMOTE_BACKEND" ] || die "8081 被 pid=${OLD_PID}（cwd=${CWD}）占用，不是本站点后端——人工确认后再部署"
        echo "  旧进程 pid=${OLD_PID}（cwd 正确）"
        STAMP=$(date +%Y%m%d%H%M%S)
        ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "cp -p $REMOTE_BACKEND/server-linux-amd64 $REMOTE_BACKEND/server-linux-amd64.bak-$STAMP && kill $OLD_PID" \
            || die "备份或停进程失败"
        echo "  ✓ 已备份 server-linux-amd64.bak-$STAMP"
    else
        warn "8081 没有监听进程（服务本来就没起？）——直接换包启动"
        STAMP=$(date +%Y%m%d%H%M%S)
        ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "cp -p $REMOTE_BACKEND/server-linux-amd64 $REMOTE_BACKEND/server-linux-amd64.bak-$STAMP 2>/dev/null || true"
    fi
    # 备份保留策略（用户 2027-01-01 拍板：保留最近 10 个）
    if [ "$PRUNE_KEEP" -gt 0 ] 2>/dev/null; then
        ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
            "cd $REMOTE_BACKEND && ls -t server-linux-amd64.bak-* 2>/dev/null | tail -n +$((PRUNE_KEEP + 1)) | xargs -r rm -f -- && ls -t server-linux-amd64.bak-* 2>/dev/null | wc -l" \
            | { read -r n; echo "  ✓ 备份清理后剩 ${n:-0} 个（保留最近 ${PRUNE_KEEP}）"; } || true
    fi
fi

# ---------- 4. 换包启动 ----------
say "== 4/6 换二进制并重启 =="
if [ "$DRY_RUN" = 1 ]; then
    echo "  （dry-run）将 scp $LOCAL_BIN → $REMOTE_BACKEND/server-linux-amd64 并 setsid 重启"
else
    scp -o ConnectTimeout=15 $SSH_OPTS "$LOCAL_BIN" "$DEPLOY_HOST:$REMOTE_BACKEND/server-linux-amd64.new" \
        || die "上传二进制失败"
    # 已知坑：setsid 子进程可能让 ssh 挂住（管道被持）。这里 20s 超时兜底，
    # 超时不算失败——启动结果交给第 6 步独立核对（分号分隔，不用 && 链兜启动）。
    ssh -o ConnectTimeout=15 $SSH_OPTS "$DEPLOY_HOST" \
        "cd $REMOTE_BACKEND; mv server-linux-amd64.new server-linux-amd64; nohup setsid ./start-wecard.sh > /dev/null 2>&1 < /dev/null & exit 0" \
        </dev/null >/dev/null 2>&1 & 
    SSH_JOB=$!
    for _ in $(seq 1 20); do
        kill -0 "$SSH_JOB" 2>/dev/null || break
        sleep 1
    done
    kill "$SSH_JOB" 2>/dev/null || true
    wait "$SSH_JOB" 2>/dev/null || true
    echo "  已发出重启命令（结果见下方核对）"
fi

# ---------- 5/6. 核对 ----------
if [ "$DRY_RUN" = 1 ]; then
    say "== 5/6 核对（dry-run 跳过）=="
    say "完成（dry-run，服务器未动）。"
    exit 0
fi

say "== 5/6 等待就绪 =="
READY=""
for _ in $(seq 1 "$RESTART_WAIT"); do
    CODE=$(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" \
        "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8081/healthz/ready" 2>/dev/null || true)
    if [ "$CODE" = "200" ]; then READY=1; break; fi
    sleep 1
done
[ -n "$READY" ] || die "$RESTART_WAIT 秒内 /healthz/ready 未就绪——查 $REMOTE_LOG"

say "== 6/6 核对 =="
# 重启瞬间 ss / MIGRATE 日志可能还没落齐，任何一项取空都会让整条 ssh 返回非零；
# 给末尾补 true 并在本地逐项校验，最多重试 3 次，避免误报「核对信息读取失败」。
CHECK=""
for _ in 1 2 3; do
    CHECK=$(ssh -o ConnectTimeout=10 $SSH_OPTS "$DEPLOY_HOST" "
        sha256sum $REMOTE_BACKEND/server-linux-amd64 | awk '{print \$1}';
        ss -ltnp 2>/dev/null | grep ':8081 ' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2;
        grep MIGRATE $REMOTE_LOG | tail -1;
        readlink /proc/\$(ss -ltnp 2>/dev/null | grep ':8081 ' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)/cwd 2>/dev/null;
        true
    " 2>/dev/null) || true
    [ "$(printf '%s\n' "$CHECK" | sed -n '2p')" != "" ] && break
done
[ -n "$CHECK" ] || die "核对信息读取失败"
REMOTE_SHA=$(printf '%s\n' "$CHECK" | sed -n '1p')
NEW_PID=$(printf '%s\n' "$CHECK" | sed -n '2p')
MIGRATE_LINE=$(printf '%s\n' "$CHECK" | sed -n '3p')
NEW_CWD=$(printf '%s\n' "$CHECK" | sed -n '4p')

[ "$REMOTE_SHA" = "$LOCAL_SHA" ] || die "远端二进制 sha256 与本地不一致（远端=${REMOTE_SHA:0:24}…）"
echo "  ✓ sha256 一致（${LOCAL_SHA:0:24}…）"
[ "$NEW_CWD" = "$REMOTE_BACKEND" ] || die "8081 进程 cwd=$NEW_CWD 不在 $REMOTE_BACKEND"
echo "  ✓ 新进程 pid=${NEW_PID}，healthz/ready 200"
case "$MIGRATE_LINE" in
    *已应用*|*已是最新*) echo "  ✓ $MIGRATE_LINE" ;;
    *) die "迁移日志异常：$MIGRATE_LINE" ;;
esac

say "部署完成：HEAD=$HEAD_SHORT pid=$NEW_PID sha256=${LOCAL_SHA:0:16}…"
