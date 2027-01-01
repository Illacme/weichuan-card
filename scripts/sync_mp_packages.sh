#!/usr/bin/env bash
#
# 小程序产物同步：把本地 outputs/mp-<profile>/ 增量传到正式站服务器的 miniprogram/ 目录。
#
# 为什么单独做这个脚本（而不是复用 deploy_frontend.sh）：
#   前端发版关心「壳与 assets 的切换窗口」「迁移清单比对」；小程序产物没有这些，
#   它是「每 profile 一个独立目录、目录里要有 project.config.json」的纯文件树同步。
#   一套源码多套配置后，平台包与每个企业包都要分别同步到各自的目录，靠人 rsync
#   很容易传错目录（把平台包盖到企业包上 = 小程序码扫出来是另一个账号），交给脚本。
#
# 默认行为：
#   - 源：本地 outputs/mp-*（由 scripts/build_mp_package.py --all 生成）
#   - 目标：远端 $DEPLOY_PATH 下的 miniprogram/<profile>/（默认站点根 wecard）
#   - 每 profile 一个子目录，先建目录再传，保留时间戳（增量，只传变化文件）
#   - 不同步 manifest.json 之外的本地状态，不删除远端旧文件（避免误删正在用的包）
#
# 用法：
#   ./scripts/sync_mp_packages.sh                       # 同步全部 profile（platform + 企业）
#   ./scripts/sync_mp_packages.sh --profile langhui     # 只同步一个 profile
#   ./scripts/sync_mp_packages.sh --build               # 先跑 build_mp_package.py --all 再同步
#   ./scripts/sync_mp_packages.sh -n                    # dry-run：只列会传什么，不改服务器
#   DEPLOY_PASSWORD='口令' ./scripts/sync_mp_packages.sh  # 非交互口令（推荐用环境变量）
#   DEPLOY_HOST= DEPLOY_PATH=/tmp/mp-test ./scripts/sync_mp_packages.sh  # 本地自测模式
#
# 环境变量：
#   DEPLOY_HOST       ssh 目标，默认 root@123.56.154.49（与前端发版同一台）
#   DEPLOY_PORT       ssh 端口，默认 22
#   SITE_ROOT         站点根目录，默认 /www/wwwroot/wecard.ziyuanxingqiu.cn
#   MP_REMOTE_DIR     远端产物根目录，默认 $SITE_ROOT/miniprogram
#   MP_LOCAL_DIR      本地产物根目录，默认 ../outputs（其下 mp-<profile>/）
#   DEPLOY_CHOWN      可选，如 www:www。以 root 同步时建议设置，否则 www 进程读不到
#   DEPLOY_SSH_OPTS   可选，追加 ssh 参数（如 -o StrictHostKeyChecking=accept-new）
#   DEPLOY_PASSWORD   可选，ssh 口令；不写在命令行、不进 argv
#   DEPLOY_TRANSFER   可选，rsync（默认，需远端有）或 tar（不依赖远端 rsync）
#   PROFILES          可选，逗号分隔要同步的 profile；默认取本地 outputs/mp-* 全部
#
# 安全边界：
#   - 只同步 build_mp_package.py 的产物目录（必须有 manifest.json + project.config.json），
#     不碰 backend/ frontend/，不动 migrations，不改 nginx，不重启任何服务。
#   - profile 名只允许 [A-Za-z0-9_-]，防止拼进远端路径时跳出目标目录。
set -euo pipefail

DEFAULT_DEPLOY_HOST=root@123.56.154.49
DEPLOY_HOST=${DEPLOY_HOST-$DEFAULT_DEPLOY_HOST}
DEPLOY_PORT=${DEPLOY_PORT:-22}
SITE_ROOT=${SITE_ROOT:-/www/wwwroot/wecard.ziyuanxingqiu.cn}
MP_REMOTE_DIR=${MP_REMOTE_DIR:-$SITE_ROOT/miniprogram}
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
MP_LOCAL_DIR=${MP_LOCAL_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)/outputs}
DEPLOY_CHOWN=${DEPLOY_CHOWN:-}
DEPLOY_SSH_OPTS=${DEPLOY_SSH_OPTS:-}
DEPLOY_PASSWORD=${DEPLOY_PASSWORD:-}
PASSWORD_FROM_CLI=0
PROFILES_ENV=${PROFILES:-}

DRY_RUN=0
DO_BUILD=0

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

usage() {
    awk 'NR > 2 { if (/^#/) { sub(/^# ?/, ""); print; next } else { exit } }' "$0"
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case "$1" in
        -n|--dry-run) DRY_RUN=1 ;;
        --build)      DO_BUILD=1 ;;
        --profile)    shift
                      [ $# -gt 0 ] || { echo "✗ --profile 后面要跟名称（-h 看用法）" >&2; exit 2; }
                      PROFILES_ENV=$1 ;;
        --profile=*)  PROFILES_ENV=${1#*=} ;;
        --password)   shift
                      [ $# -gt 0 ] || { echo "✗ --password 后面要跟口令（-h 看用法）" >&2; exit 2; }
                      DEPLOY_PASSWORD=$1; PASSWORD_FROM_CLI=1 ;;
        --password=*) DEPLOY_PASSWORD=${1#*=}; PASSWORD_FROM_CLI=1 ;;
        -h|--help)    usage 0 ;;
        *) echo "未知参数：${1}（-h 看用法）" >&2; exit 2 ;;
    esac
    shift
done

if [ "$PASSWORD_FROM_CLI" = 1 ]; then
    [ -n "$DEPLOY_PASSWORD" ] || { echo "✗ --password 不能为空" >&2; exit 2; }
    case "$DEPLOY_PASSWORD" in
        --*|-n|--profile*|--build|--password*) echo "✗ --password 后面像是漏了口令" >&2; exit 2 ;;
    esac
    warn "⚠️  口令来自命令行参数，会留在 shell history / ps。下次改用 DEPLOY_PASSWORD=... 环境变量。"
fi

# ---------- 0. 生成产物（可选） ----------
if [ "$DO_BUILD" = 1 ]; then
    say "== 生成小程序产物 =="
    python3 "$SCRIPT_DIR/build_mp_package.py" --check
    python3 "$SCRIPT_DIR/build_mp_package.py" --all
fi

# ---------- 1. 选 profile 并校验产物 ----------
if [ -n "$PROFILES_ENV" ]; then
    PROFILES_LIST=$(printf '%s' "$PROFILES_ENV" | tr ',' ' ')
else
    PROFILES_LIST=$(cd "$MP_LOCAL_DIR" 2>/dev/null && ls -1d mp-* 2>/dev/null | sed 's/^mp-//' | tr '\n' ' ' || true)
fi
[ -n "$(printf '%s' "$PROFILES_LIST" | tr -d ' ')" ] || die "没有找到可同步的产物（$MP_LOCAL_DIR/mp-*）。先跑 python3 scripts/build_mp_package.py --all"

say "== 校验本地产物 =="
PROFILE_DIRS=()
for p in $PROFILES_LIST; do
    case "$p" in
        *[!A-Za-z0-9_-]*) die "profile 名非法（只允许字母/数字/下划线/连字符）：$p" ;;
    esac
    src="$MP_LOCAL_DIR/mp-$p"
    [ -d "$src" ] || die "产物目录不存在：$src"
    [ -f "$src/manifest.json" ] || die "$src 缺少 manifest.json，不是 build_mp_package.py 生成的产物"
    [ -f "$src/project.config.json" ] || die "$src 缺少 project.config.json，miniprogram-ci 无法识别为小程序工程"
    # buildInfo 一致性（第二百零七轮教训）：产物必须与源码同一版（盖章值）。
    # outputs 残留旧产物时（忘了重跑 build），sync 会忠实把旧包传上去——
    # 1.0.130 就是这么发出去的。在这里就拦住，不等远端自检。
    src_bi=$(grep "export const BUILD_HASH" "$src/utils/buildInfo.ts" 2>/dev/null | tail -1)
    repo_bi=$(grep "export const BUILD_HASH" "$SCRIPT_DIR/../miniprogram/utils/buildInfo.ts" 2>/dev/null | tail -1)
    [ -n "$src_bi" ] || die "$src 缺少 buildInfo.ts（旧产物？重跑 python3 scripts/build_mp_package.py --all）"
    [ -n "$repo_bi" ] || die "源码 miniprogram/utils/buildInfo.ts 缺少 BUILD_HASH（没盖章？跑 bash scripts/stamp_mp_version.sh）"
    [ "$src_bi" = "$repo_bi" ] || die "$src 的 buildInfo 与源码不一致（产物=${src_bi#export const } 源码=${repo_bi#export const }）——outputs 是旧包，先重跑 python3 scripts/build_mp_package.py --all"
    # 从 manifest 读回配置，核对 profile 与目录一致（防止把 A 的产物传进 B 目录）
    read -r mf_profile mf_cid mf_appid mf_baseurl < <(python3 -c "
import json,sys
d=json.load(open('$src/manifest.json'))
print(d.get('profile',''), d.get('companyId',''), d.get('appid',''), d.get('baseUrl',''))
")
    [ "$mf_profile" = "$p" ] || die "$src/manifest.json 的 profile=$mf_profile 与目录名 mp-$p 不一致"
    # 多站串号防线：manifest 里的接口基址必须含目标站域名，否则测试站包会连正式站、
    # 触发微信 url not in domain list。目标域名取 SITE_ROOT 末段；非域名目录（本地自测）跳过。
    TARGET_DOMAIN=$(basename "$SITE_ROOT")
    if [ -n "$mf_baseurl" ] && printf '%s' "$TARGET_DOMAIN" | grep -q '\.'; then
        printf '%s' "$mf_baseurl" | grep -Fq "$TARGET_DOMAIN" \
            || die "串站防护：$src 的接口基址=$mf_baseurl 与目标站 $TARGET_DOMAIN 不符（同步到 $SITE_ROOT 的包必须注入该站域名）"
    fi
    PROFILE_DIRS+=("$p|$src|$mf_cid|$mf_appid|$mf_baseurl")
    echo "  ✓ mp-${p}：companyId=$mf_cid appid=$mf_appid baseUrl=${mf_baseurl:-（无，旧产物）}"
done

# ---------- 2. 连接方式与传输方式 ----------
umask 022

SSH_CTL="${TMPDIR:-/tmp}/wecard-mp-sync-$$"
SSH_OPTS=(-o ConnectTimeout=10 -o ControlMaster=auto -o "ControlPath=$SSH_CTL" -o ControlPersist=180)
if [ -n "$DEPLOY_SSH_OPTS" ]; then
    # shellcheck disable=SC2206
    SSH_OPTS+=($DEPLOY_SSH_OPTS)
fi

SSH_BIN=ssh
ASKPASS_FILE=""
cleanup_ssh() {
    [ -n "$ASKPASS_FILE" ] && rm -f "$ASKPASS_FILE" || true
    if [ -n "${SSH_CTL:-}" ] && [ -n "${DEPLOY_HOST:-}" ]; then
        "$SSH_BIN" -O exit -o BatchMode=yes -o ConnectTimeout=3 \
            -o "ControlPath=$SSH_CTL" "$DEPLOY_HOST" </dev/null >/dev/null 2>&1 || true
    fi
    [ -n "${SSH_CTL:-}" ] && rm -f "$SSH_CTL" || true
    return 0
}
trap cleanup_ssh EXIT

if [ -n "$DEPLOY_PASSWORD" ] && [ -n "$DEPLOY_HOST" ]; then
    say "== 非交互口令 =="
    SSH_VER=$(ssh -V 2>&1 | sed -n 's/.*OpenSSH_\([0-9][0-9]*\)\.\([0-9][0-9]*\).*/\1 \2/p' || true)
    SSH_MAJOR=${SSH_VER%% *}; SSH_MINOR=${SSH_VER##* }
    case "$SSH_MAJOR" in ''|*[!0-9]*) SSH_MAJOR=0; SSH_MINOR=0 ;; esac
    case "$SSH_MINOR" in ''|*[!0-9]*) SSH_MINOR=0 ;; esac
    if [ "$SSH_MAJOR" -gt 8 ] || { [ "$SSH_MAJOR" -eq 8 ] && [ "$SSH_MINOR" -ge 4 ]; }; then
        ASKPASS_FILE="${TMPDIR:-/tmp}/wecard-mp-askpass-$$"
        printf '#!/bin/sh\nprintf "%%s\\n" "$WECARD_MP_DEPLOY_PASSWORD"\n' > "$ASKPASS_FILE"
        chmod 700 "$ASKPASS_FILE"
        export WECARD_MP_DEPLOY_PASSWORD="$DEPLOY_PASSWORD"
        export SSH_ASKPASS="$ASKPASS_FILE"
        export SSH_ASKPASS_REQUIRE=force
        echo "  方式：SSH_ASKPASS（OpenSSH ${SSH_MAJOR}.${SSH_MINOR}）"
    elif command -v sshpass >/dev/null 2>&1; then
        ASKPASS_FILE="${TMPDIR:-/tmp}/wecard-mp-sshwrap-$$"
        printf '#!/bin/sh\nexec sshpass -e ssh "$@"\n' > "$ASKPASS_FILE"
        chmod 700 "$ASKPASS_FILE"
        export SSHPASS="$DEPLOY_PASSWORD"
        SSH_BIN="$ASKPASS_FILE"
        echo "  方式：sshpass"
    else
        die "无法非交互输入口令（OpenSSH < 8.4 且无 sshpass）。请配 ssh-copy-id $DEPLOY_HOST 免密，或升级 OpenSSH。"
    fi
    SSH_OPTS+=(-o NumberOfPasswordPrompts=1)
fi

if [ -n "$DEPLOY_HOST" ]; then
    SSH_CMD=("$SSH_BIN" -p "$DEPLOY_PORT" "${SSH_OPTS[@]}")
    remote() { "${SSH_CMD[@]}" "$DEPLOY_HOST" "$@"; }
    SSH_STR="$SSH_BIN -p $DEPLOY_PORT"
    for _o in "${SSH_OPTS[@]}"; do SSH_STR="$SSH_STR $_o"; done
    RSYNC_E=(-e "$SSH_STR")
else
    warn "⚠️  DEPLOY_HOST 为空，进入本地模式：$MP_REMOTE_DIR 当本机目录（仅自测）"
    remote() { sh -c "$*"; }
    RSYNC_E=()
fi

TRANSFER=${DEPLOY_TRANSFER:-}
case "$TRANSFER" in
    ''|rsync|tar) ;;
    *) die "DEPLOY_TRANSFER 只能是 rsync 或 tar，收到：$TRANSFER" ;;
esac

if [ -n "$DEPLOY_HOST" ]; then
    say "== 检查连接与传输方式 =="
    rc=0
    remote 'command -v rsync >/dev/null 2>&1' || rc=$?
    [ "$rc" -ne 255 ] || die "ssh 连不上 $DEPLOY_HOST:$DEPLOY_PORT"
    for _i in 1 2 3 4 5 6 7 8 9 10; do
        [ -S "$SSH_CTL" ] && break
        sleep 0.1
    done
    if [ -z "$TRANSFER" ]; then
        if [ "$rc" -eq 0 ]; then TRANSFER=rsync; else TRANSFER=tar; fi
    fi
    echo "  传输方式：$TRANSFER"
fi
TRANSFER=${TRANSFER:-rsync}

# ---------- 3. 建远端根目录 ----------
if [ "$DRY_RUN" != 1 ]; then
    say "== 准备远端目录 $MP_REMOTE_DIR =="
    remote "mkdir -p '$MP_REMOTE_DIR'" || die "建远端目录失败：$MP_REMOTE_DIR"
else
    say "== dry-run：将建远端目录 $MP_REMOTE_DIR =="
fi

# ---------- 4. 逐 profile 同步 ----------
if [ "$TRANSFER" = rsync ]; then
    command -v rsync >/dev/null 2>&1 || die "本机没有 rsync（macOS 自带；Linux apt/yum install rsync）"
    RSYNC_ARGS=(-rltz)
    if [ -n "$DEPLOY_CHOWN" ]; then
        if ! rsync --chown=0:0 --version >/dev/null 2>&1; then
            die "本机 rsync 不支持 --chown（macOS 自带的是 openrsync）。可不设 DEPLOY_CHOWN，或装 GNU rsync。"
        fi
        RSYNC_ARGS+=(--chown="$DEPLOY_CHOWN")
    fi
    [ "$DRY_RUN" = 1 ] && RSYNC_ARGS+=(--dry-run --itemize-changes)
    EXCLUDES=(--exclude '.DS_Store' --exclude '._*')
fi

TAR_XOPT=""
if [ "$TRANSFER" = tar ] && tar --no-xattrs -cf /dev/null -C "$MP_LOCAL_DIR" . >/dev/null 2>&1; then
    TAR_XOPT="--no-xattrs"
fi

for entry in "${PROFILE_DIRS[@]}"; do
    IFS='|' read -r p src cid appid baseurl <<< "$entry"
    dst="$MP_REMOTE_DIR/$p"
    say "== 同步 $p → $dst =="
    if [ "$DRY_RUN" != 1 ] && [ -n "$DEPLOY_HOST" ]; then
        remote "mkdir -p '$dst'" || die "建 $dst 失败"
    elif [ "$DRY_RUN" != 1 ]; then
        mkdir -p "$dst"
    fi

    if [ "$TRANSFER" = rsync ]; then
        # $DEPLOY_HOST 为空时 TARGET 是本机路径
        if [ -n "$DEPLOY_HOST" ]; then target="$DEPLOY_HOST:$dst/"; else target="$dst/"; fi
        rsync "${RSYNC_ARGS[@]}" "${EXCLUDES[@]}" ${RSYNC_E[@]+"${RSYNC_E[@]}"} \
            "$src/" "$target" || die "同步 $p 失败"
    else
        if [ "$DRY_RUN" = 1 ]; then
            echo "  （dry-run：tar 上传 $(find "$src" -type f | wc -l | tr -d ' ') 个文件）"
        else
            COPYFILE_DISABLE=1 tar $TAR_XOPT -C "$src" -czf - . \
                | remote "tar -xzf - --no-same-owner -C '$dst'" || die "同步 $p 失败"
        fi
    fi
done

# ---------- 5. 远端自检：每个目录必须有 project.config.json 且 appid 对得上 ----------
if [ "$DRY_RUN" != 1 ]; then
    say "== 远端自检 =="
    for entry in "${PROFILE_DIRS[@]}"; do
        IFS='|' read -r p src cid appid baseurl <<< "$entry"
        info=$(remote "if [ -f '$MP_REMOTE_DIR/$p/project.config.json' ]; then
            grep -oE '\"appid\"[[:space:]]*:[[:space:]]*\"[^\"]+\"' '$MP_REMOTE_DIR/$p/project.config.json' | head -1
        else echo MISSING; fi" || true)
        if printf '%s' "$info" | grep -Fq -- "\"$appid\""; then
            echo "  ✓ ${p}：project.config.json 的 appid=$appid"
        else
            warn "  ✗ ${p}：远端 project.config.json 缺失或 appid 不符（读到：${info:-空}）"
            exit 1
        fi
        # 远端 config.ts 的注入基址也要核对，确保线上包连的是目标站而非串到别站。
        # 用 grep -F 直接找目标域名串：正则里的引号穿过 sh -c + ssh 两层会破坏配对，
        # 只判「期望的 baseUrl 出现在远端 config.ts」即可，不需要把整行解析出来。
        if [ -n "$baseurl" ]; then
            if remote "grep -Fq '$baseurl' '$MP_REMOTE_DIR/$p/utils/config.ts'" 2>/dev/null; then
                echo "  ✓ ${p}：config.ts 接口基址=$baseurl"
            else
                warn "  ✗ ${p}：远端 config.ts 未找到期望基址 $baseurl（可能串站或文件缺失）"
                exit 1
            fi
        fi
        # buildInfo 核对（第二百零七轮教训）：自检原先只查 appid/baseUrl，曾把上一轮
        # 的旧产物原样传上去（outputs 残留旧包 + 管道吞错），远端代码旧了却显示
        # 「✓ 完成」，要等真机长按版本号才发现。这里强制比对本地产物与远端
        # buildInfo.ts 的 BUILD_HASH 整行：不一致 = 传的是旧包，立刻失败。
        # 用裸词 grep（不引 pattern），避免引号穿过 ssh 两层破坏配对。
        local_bi=$(grep "export const BUILD_HASH" "$src/utils/buildInfo.ts" 2>/dev/null | tail -1)
        remote_bi=$(remote "grep 'export const BUILD_HASH' '$MP_REMOTE_DIR/$p/utils/buildInfo.ts' 2>/dev/null" | tail -1)
        if [ -n "$local_bi" ] && [ "$local_bi" = "$remote_bi" ]; then
            echo "  ✓ ${p}：buildInfo ${local_bi#export const }"
        else
            warn "  ✗ ${p}：远端 buildInfo 与本地产物不一致（本地=${local_bi:-缺失} 远端=${remote_bi:-缺失}）——同步到的是旧包？先重跑 build_mp_package.py --all"
            exit 1
        fi
    done
    if [ -n "$DEPLOY_CHOWN" ]; then
        echo "  属主已设为 ${DEPLOY_CHOWN}（上传时 chown）"
    fi
fi

say "完成。$( [ "$DRY_RUN" = 1 ] && echo '（dry-run，什么都没改）' )"
