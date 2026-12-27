#!/usr/bin/env bash
#
# 前端发版：把 frontend/dist 传到宝塔站点目录，并保证「不会出现白屏窗口」。
#
# 为什么需要这个脚本：Vite 产物是 index.html + 一堆带 hash 的 assets。
# 手传时如果先覆盖 index.html，用户会在几秒内拿到新壳、却找不到还没传上去的新资源
# ——浏览器直接 404，页面白屏。反过来做（先 assets 后 index.html）任何时刻都是
# 可用组合：新资源先就位（旧壳用不到它们，无害），最后一步才换壳。
# 这个顺序靠人记不住，交给脚本。
#
# 用法：
#   ./scripts/deploy_frontend.sh                      # 发到默认服务器（root@123.56.154.49）
#   ./scripts/deploy_frontend.sh --build             # 先构建再发
#   DEPLOY_PASSWORD='服务器口令' ./scripts/deploy_frontend.sh --build   # 推荐：非交互，口令不进命令行
#   ./scripts/deploy_frontend.sh --password '服务器口令' --build        # 也能用，但口令会留在 shell history / ps
#   ./scripts/deploy_frontend.sh -n                  # 只看要做什么（dry-run）
#   ./scripts/deploy_frontend.sh --fresh-install     # 全新安装：只要求顶层基线，缺 history 放行
#   DEPLOY_HOST=root@其它服务器 ./scripts/deploy_frontend.sh   # 覆盖到别的服务器
#   DEPLOY_HOST= ./scripts/deploy_frontend.sh -n     # 显式置空 = 本地自测模式（不连服务器）
#
# 环境变量：
#   DEPLOY_HOST     ssh 目标，默认 root@123.56.154.49（见 DEFAULT_DEPLOY_HOST）。
#                   留空（DEPLOY_HOST=）= 本地模式（DEPLOY_PATH 当本地目录，仅用于自测）；
#                   设了就覆盖默认值，例如发到临时服务器。
#   DEPLOY_PORT     ssh 端口，默认 22
#   DEPLOY_PATH     远端站点目录，默认 /www/wwwroot/weichuan.ziyuanxingqiu.cn/frontend
#   DEPLOY_MIGRATIONS_DIR
#                   远端 migrations/ 目录，默认取 DEPLOY_PATH 父目录下的 migrations/
#                   （后端二进制与 migrations/ 同级）。路径不同就显式指定；
#                   **显式置空 = 跳过迁移清单比对**，只在你确定不需要这项检查时用。
#                   比对范围含顶层基线 *.sql 与 history/*.sql 两份清单。
#   DEPLOY_LOCAL_MIGRATIONS_DIR
#                   本地 backend/migrations/ 路径，默认 SCRIPT_DIR/../backend/migrations；
#                   仅供自检脚本构造「本地清单残缺」场景，日常不要设。
#   DEPLOY_FRESH_INSTALL
#                   设为 1 等同 --fresh-install；全新安装（空库首次部署）才该设。
#                   **默认按升级发版处理**：缺 history/ 会拒绝发版。
#   DEPLOY_URL      发版后自检用的地址，默认 https://weichuan.ziyuanxingqiu.cn；留空跳过自检
#   DEPLOY_CHOWN    可选，如 www:www。以 root 发版时建议设置，否则文件属主是 root
#   DEPLOY_SSH_OPTS 可选，追加 ssh 参数
#   DEPLOY_TRANSFER 可选，rsync（增量，默认）/ tar（全量）。远端没装 rsync 会自动用 tar
#   DIST_DIR        可选，默认 ../frontend/dist
#   DEPLOY_PASSWORD 可选，ssh 登录口令。设了就全程非交互，不再提示输密码；
#                   --password 优先于它。**优先用环境变量**：命令行参数会进 shell history / ps。
#
# 选项：
#   -n, --dry-run   只打印要做的事，不改任何文件
#   --build         先跑 npm run build 再发
#   --password PWD  ssh 登录口令，也可写 --password=PWD；用于无人值守发版
#   --no-verify     跳过发版后的自检
#   --fresh-install 声明本次是全新安装（空库首次部署）：只要求顶层 0001_init.sql 齐，
#                   缺 history/ 增量只告警放行。**默认按升级发版处理**，顶层与
#                   history/ 任一缺失、或远端读不到，都在上传前**拒绝发版**。
#                   远端已有数据 / 已有历史壳时不要用这个开关——那正是漏 0067 的事故形态。
#   --prune[=N]     清理 N 天前的旧 assets（默认 7）；只列出，需输入 yes 才真删
#   -y, --yes       跳过 --prune 的确认（CI 用）
#   -h, --help      显示本帮助
#
# 注意：**不带 --delete**。旧 assets 故意留着——除了保证上面的切换窗口安全，
# 也是后续启用「HTML 边缘缓存」的前提（边缘可能还在发几十秒前的旧壳，
# 旧壳引用的旧 hash 文件必须还在）。要清理用 --prune。
#
# 传输方式自动选：远端有 rsync 走增量（只传变化的文件）；没有就降级 tar（全量，
# 宝塔的 CentOS 最小镜像通常不带 rsync）。tar 分支用 ssh 连接复用，密码只输一次。
# 想彻底免密：ssh-copy-id root@<服务器IP>，之后不再提示。
#
# 给了 DEPLOY_PASSWORD / --password 时全程不提示：优先用 OpenSSH >= 8.4 自带的
# SSH_ASKPASS_REQUIRE=force（零依赖，口令只经环境变量交给 ssh，不写文件、不进 argv、
# 不进日志）；老版本 OpenSSH 且装了 sshpass 时自动改走 sshpass，两者都没有会直接报错，
# 绝不静默卡在交互提示上。ControlMaster 仍生效，探测/上传/自检共用一条连接。
# 注意：**命令行上的口令会留在 shell history 和 ps 里**，日常请用环境变量或免密。
#
set -euo pipefail

# 默认发版目标（你的宝塔服务器）。可用 DEPLOY_HOST 环境变量覆盖，
# 例如：DEPLOY_HOST=root@其它服务器 ./scripts/deploy_frontend.sh
DEFAULT_DEPLOY_HOST=root@123.56.154.49
# 用 ${VAR-default}（单横杠，不是 :-）：DEPLOY_HOST= 显式置空仍进入本地自测模式；
# 只有「完全不传」才回落到上面的默认值。这样日常发版不用打一长串。
DEPLOY_HOST=${DEPLOY_HOST-$DEFAULT_DEPLOY_HOST}
DEPLOY_PORT=${DEPLOY_PORT:-22}
DEPLOY_PATH=${DEPLOY_PATH:-/www/wwwroot/weichuan.ziyuanxingqiu.cn/frontend}
DEPLOY_URL=${DEPLOY_URL-https://weichuan.ziyuanxingqiu.cn}
DEPLOY_CHOWN=${DEPLOY_CHOWN:-}
DEPLOY_SSH_OPTS=${DEPLOY_SSH_OPTS:-}
DEPLOY_PASSWORD=${DEPLOY_PASSWORD:-}
PASSWORD_FROM_CLI=0

DRY_RUN=0
DO_BUILD=0
DO_VERIFY=1
PRUNE_DAYS=""
ASSUME_YES=0
# 迁移清单默认按**升级发版**处理：顶层基线与 history/ 增量缺任一、或远端读不到，
# 都在上传前拒绝发版。只有全新安装（空库首次部署）才用 --fresh-install 放宽 history/。
# 「发前端的机器上没有后端源码」「迁移由另一条流水线单独部署」用
# DEPLOY_MIGRATIONS_DIR= 显式跳过，不要用 --fresh-install 冒充。
FRESH_INSTALL=${DEPLOY_FRESH_INSTALL:-0}
[ "$FRESH_INSTALL" = 1 ] || FRESH_INSTALL=0

usage() {
    # 只打印文件顶部那段注释（到第一个非注释行为止），不把代码也打出来
    awk 'NR > 2 { if (/^#/) { sub(/^# ?/, ""); print; next } else { exit } }' "$0"
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case "$1" in
        -n|--dry-run) DRY_RUN=1 ;;
        --build)      DO_BUILD=1 ;;
        --no-verify)  DO_VERIFY=0 ;;
        --fresh-install)      FRESH_INSTALL=1 ;;
        --prune)      PRUNE_DAYS=7 ;;
        --prune=*)    PRUNE_DAYS=${1#*=} ;;
        --password)   shift
                      [ $# -gt 0 ] || { echo "✗ --password 后面要跟口令（-h 看用法）" >&2; exit 2; }
                      DEPLOY_PASSWORD=$1; PASSWORD_FROM_CLI=1 ;;
        --password=*) DEPLOY_PASSWORD=${1#*=}; PASSWORD_FROM_CLI=1 ;;
        -y|--yes)     ASSUME_YES=1 ;;
        -h|--help)    usage 0 ;;
        *) echo "未知参数：${1}（-h 看用法）" >&2; exit 2 ;;
    esac
    shift
done

# --password 的值若没写、或误把下一个选项吃成口令，都会变成「看似传了、其实卡在交互」，
# 所以在这里就拦掉，别等到连服务器时才发现。
if [ "$PASSWORD_FROM_CLI" = 1 ]; then
    [ -n "$DEPLOY_PASSWORD" ] || { echo "✗ --password 不能为空（-h 看用法）" >&2; exit 2; }
    case "$DEPLOY_PASSWORD" in
        --build|--no-verify|--dry-run|-n|--prune|--prune=*|-y|--yes|-h|--help|--password*|--fresh-install)
            echo "✗ --password 后面像是漏了口令，却把 $DEPLOY_PASSWORD 当成了口令" >&2; exit 2 ;;
    esac
fi

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
DIST_DIR=${DIST_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)/frontend/dist}

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- 0. 前置检查 ----------

[ -d "$DIST_DIR" ] || die "找不到构建产物：${DIST_DIR}（先跑 npm run build，或加 --build）"

if [ "$DO_BUILD" = 1 ]; then
    say "== 构建 =="
    ( cd "$DIST_DIR/.." && npm run build )
    [ -f "$DIST_DIR/index.html" ] || die "构建后仍没有 index.html，构建失败了"
fi

[ -f "$DIST_DIR/index.html" ] || die "$DIST_DIR 里没有 index.html，产物不完整"

if [ -z "$DEPLOY_HOST" ]; then
    warn "⚠️  DEPLOY_HOST 为空，进入本地模式：DEPLOY_PATH=$DEPLOY_PATH 被当作本机目录"
    warn "    这只用于自测脚本逻辑，不是真正的发版。"
fi

if [ -n "$DEPLOY_HOST" ] && ! command -v ssh >/dev/null 2>&1; then
    die "本机没有 ssh"
fi

# 产物自洽性：index.html 引用的每个本地资源都必须存在。
# 抓的是「忘了重新 build 就发版」——壳引用了已被删掉的旧 hash 资源，发上去就是白屏。
say "== 校验产物自洽性 =="
MISSING=0
while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    if [ ! -f "$DIST_DIR$ref" ]; then
        echo "  缺失：$ref"
        MISSING=$((MISSING + 1))
    fi
done <<EOF
$(grep -oE '/assets/[A-Za-z0-9._-]+\.(js|css)' "$DIST_DIR/index.html" | sort -u)
EOF
[ "$MISSING" -eq 0 ] || die "index.html 引用了 $MISSING 个不存在的本地文件，产物是坏的（重新 build）"
echo "  index.html 引用的资源全部存在"

# 主题预览图单独对账（2026-11-12 线上反馈「切风格预览图没变化，是不是发布文件不全」）：
# 这 36 张图**不被 index.html 引用**——后台是按「风格--色系」组合名现拼 URL 去取的，
# 所以上面那条自洽性校验永远发现不了缺图。漏传 / 漏生成时线上的表现是
# 「预览图一直停在降级示意图、切风格看不出变化」，而 Network 里一个 404 都没有
# （缺图会被 SPA 兜底成 index.html + 200，<img> 解码失败后静默降级）。
# 这里按 manifest 的 combos 键逐张对账，缺一张就不发版。
PREVIEW_DIR="$DIST_DIR/theme-previews"
# manifest 是构建期数据：Vite 从 src 直接 import 进 bundle（Vite 不允许 JS 导入 public
# 下的资源），不再随 PNG 发到 dist。对账清单因此读源码那份——它与本次 build 打进
# bundle 的内容天然同版；PNG / 遮罩仍按 URL 取，照旧在 dist 下逐张查。
PREVIEW_MANIFEST="$SCRIPT_DIR/../frontend/src/assets/theme-previews/manifest.json"
if [ ! -d "$PREVIEW_DIR" ]; then
    warn "  产物里没有 theme-previews/：后台「整体风格」页只会显示降级示意图"
elif [ ! -f "$PREVIEW_MANIFEST" ]; then
    die "缺 frontend/src/assets/theme-previews/manifest.json（manifest 已从 public 迁至 src；重跑 scripts/gen_theme_previews.py 再 build）"
else
    PREVIEW_BAD=0
    PREVIEW_TOTAL=0
    for cid in $(grep -oE '"[a-z0-9-]+--[a-z0-9-]+"' "$PREVIEW_MANIFEST" \
                 | tr -d '"' | sort -u); do
        PREVIEW_TOTAL=$((PREVIEW_TOTAL + 1))
        # 每个组合是两档文件：列表窗口用的 460px 缩略图 + 「查看大图」用的原图。
        # 只查原图会漏掉一种退化——缩略图没生成 / 没传上去，页面照样能开，
        # 但列表窗口会退回拉整张 1~2MB 原图，切一次风格卡一下，没有任何报错。
        if [ ! -f "$PREVIEW_DIR/$cid.png" ]; then
            echo "  缺预览大图：$cid.png"
            PREVIEW_BAD=$((PREVIEW_BAD + 1))
        fi
        if [ ! -f "$PREVIEW_DIR/$cid.thumb.png" ]; then
            echo "  缺预览缩略图：$cid.thumb.png（重跑 gen_theme_previews.py）"
            PREVIEW_BAD=$((PREVIEW_BAD + 1))
        fi
    done
    [ "$PREVIEW_TOTAL" -gt 0 ] || die "manifest.json 里没解析出任何组合键，产物格式不对"
    [ "$PREVIEW_BAD" -eq 0 ] || die "缺 $PREVIEW_BAD 个主题预览图文件（$PREVIEW_TOTAL 个组合 × 2 档；先跑 python3 scripts/gen_theme_previews.py 再 build）"
    echo "  主题预览图齐全（$PREVIEW_TOTAL 个组合 × 大图 + 缩略图，与源码 manifest 逐一对上）"
fi

# ---------- 1. 连接方式与传输方式 ----------

umask 022

# --- ssh：连接复用，密码只输一次 ---
# 不启用 ControlMaster 时，探测 / 上传 / 清理 / 自检会各开一条连接，
# 密码认证下要连输四五次（rsync 自己那条也会再问一次）。复用之后只有第一条要输。
SSH_CTL="${TMPDIR:-/tmp}/weichuan-deploy-$$"
SSH_OPTS=(-o ConnectTimeout=10
          -o ControlMaster=auto
          -o "ControlPath=$SSH_CTL"
          -o ControlPersist=180)
if [ -n "$DEPLOY_SSH_OPTS" ]; then
    # 故意不加引号：允许一次传多个参数，如 DEPLOY_SSH_OPTS="-o StrictHostKeyChecking=accept-new"
    # shellcheck disable=SC2206
    SSH_OPTS+=($DEPLOY_SSH_OPTS)
fi

# ---------- 非交互口令：把 ssh 的密码提示变成「不问人」 ----------
# ssh 的口令只从 tty / askpass 读，管道喂不进去。两条通道：
#   ① OpenSSH >= 8.4：SSH_ASKPASS_REQUIRE=force + 一个只打印环境变量的小程序。
#      口令全程只在环境变量里，不写文件、不进 argv、不进日志；所有 ssh / rsync
#      子进程都继承，配合 ControlMaster 一次认证、整程免输。
#   ② 老版本且装了 sshpass：生成一个 ssh wrapper，用 SSHPASS 环境变量喂口令。
# 两者都不具备时明确报错——绝不能静默退化成交互提示，让人以为脚本卡死了。
SSH_BIN=ssh
ASKPASS_FILE=""
cleanup_ssh() {
    if [ -n "$ASKPASS_FILE" ]; then rm -f "$ASKPASS_FILE" || true; fi
    # ControlMaster 的 socket 留在 /tmp 里，脚本退出后 OpenSSH 还会保活
    # ControlPersist=180 秒：既占一条连接，也让同名的旧 socket 挡住下次发布。
    # 先发 -O exit 优雅关掉主连接，再无条件删 socket 文件（连接已断/本机模式下 -O 会失败，
    # 但删文件仍要做）——清理失败绝不能改变发布结果，所以全程 || true。
    if [ -n "${SSH_CTL:-}" ] && [ -n "${DEPLOY_HOST:-}" ]; then
        "$SSH_BIN" -O exit -o BatchMode=yes -o ConnectTimeout=3 \
            -o "ControlPath=$SSH_CTL" "$DEPLOY_HOST" </dev/null >/dev/null 2>&1 || true
    fi
    if [ -n "${SSH_CTL:-}" ]; then rm -f "$SSH_CTL" || true; fi
    return 0
}
trap cleanup_ssh EXIT

if [ -n "$DEPLOY_PASSWORD" ]; then
    if [ -z "$DEPLOY_HOST" ]; then
        warn "⚠️  本地模式（DEPLOY_HOST 为空）用不到 ssh 口令，已忽略"
        DEPLOY_PASSWORD=""
    else
        say "== 非交互口令 =="
        SSH_VER=$(ssh -V 2>&1 | sed -n 's/.*OpenSSH_\([0-9][0-9]*\)\.\([0-9][0-9]*\).*/\1 \2/p' || true)
        SSH_MAJOR=${SSH_VER%% *}
        SSH_MINOR=${SSH_VER##* }
        case "$SSH_MAJOR" in ''|*[!0-9]*) SSH_MAJOR=0; SSH_MINOR=0 ;; esac
        case "$SSH_MINOR" in ''|*[!0-9]*) SSH_MINOR=0 ;; esac

        if [ "$SSH_MAJOR" -gt 8 ] || { [ "$SSH_MAJOR" -eq 8 ] && [ "$SSH_MINOR" -ge 4 ]; }; then
            ASKPASS_FILE="${TMPDIR:-/tmp}/weichuan-askpass-$$"
            # 文件里只有「读环境变量」这一行，没有口令本身；700 只让它可执行。
            printf '#!/bin/sh\nprintf "%%s\\n" "$WEICHUAN_DEPLOY_PASSWORD"\n' > "$ASKPASS_FILE"
            chmod 700 "$ASKPASS_FILE"
            export WEICHUAN_DEPLOY_PASSWORD="$DEPLOY_PASSWORD"
            export SSH_ASKPASS="$ASKPASS_FILE"
            export SSH_ASKPASS_REQUIRE=force
            echo "  方式：SSH_ASKPASS（OpenSSH ${SSH_MAJOR}.${SSH_MINOR}，零额外依赖）"
        elif command -v sshpass >/dev/null 2>&1; then
            ASKPASS_FILE="${TMPDIR:-/tmp}/weichuan-sshwrap-$$"
            printf '#!/bin/sh\nexec sshpass -e ssh "$@"\n' > "$ASKPASS_FILE"
            chmod 700 "$ASKPASS_FILE"
            export SSHPASS="$DEPLOY_PASSWORD"
            SSH_BIN="$ASKPASS_FILE"
            echo "  方式：sshpass（OpenSSH ${SSH_MAJOR}.${SSH_MINOR} < 8.4）"
        else
            die "本机 OpenSSH ${SSH_MAJOR}.${SSH_MINOR} 不支持 SSH_ASKPASS_REQUIRE（需 >= 8.4），也没装 sshpass，无法非交互输入口令。
    三选一：① 升级 OpenSSH；② 装 sshpass（macOS: brew install hudochenkov/sshpass/sshpass；Linux: apt/yum install sshpass）；
    ③ ssh-copy-id $DEPLOY_HOST 配免密，之后不带口令直接发版。"
        fi
        # 口令错时别让 ssh 连问三次（每次都要走一遍 askpass），一次就够。
        SSH_OPTS+=(-o NumberOfPasswordPrompts=1)
        if [ "$PASSWORD_FROM_CLI" = 1 ]; then
            warn "  ⚠️  口令来自命令行参数，会留在 shell history / ps。下次改用 DEPLOY_PASSWORD=... 环境变量。"
        fi
    fi
fi

if [ -n "$DEPLOY_HOST" ]; then
    SSH_CMD=("$SSH_BIN" -p "$DEPLOY_PORT" "${SSH_OPTS[@]}")
    remote() { "${SSH_CMD[@]}" "$DEPLOY_HOST" "$@"; }
    TARGET="$DEPLOY_HOST:$DEPLOY_PATH"
    # rsync 的 -e 只收一个字符串，这里把数组拼回去。
    # sshpass 通道里 $SSH_BIN 是临时 wrapper 的绝对路径（由本脚本生成，不含空格/口令）。
    SSH_STR="$SSH_BIN -p $DEPLOY_PORT"
    for _o in "${SSH_OPTS[@]}"; do SSH_STR="$SSH_STR $_o"; done
    RSYNC_E=(-e "$SSH_STR")
else
    remote() { sh -c "$*"; }
    TARGET="$DEPLOY_PATH"
    RSYNC_E=()
fi

# --- 传输方式：优先 rsync（增量），远端没有就降级 tar（系统必带） ---
# 宝塔用的 CentOS 最小镜像常常不带 rsync，直接跑 rsync 会得到
#   bash: rsync: command not found / rsync error: unexpected end of file
# 这不该逼用户先上服务器装包，所以自动降级。
# 想强制指定就设 DEPLOY_TRANSFER=rsync|tar（自测 tar 分支时也用这个）。
TRANSFER=${DEPLOY_TRANSFER:-}
case "$TRANSFER" in
    ''|rsync|tar) ;;
    *) die "DEPLOY_TRANSFER 只能是 rsync 或 tar，收到：$TRANSFER" ;;
esac

if [ -n "$DEPLOY_HOST" ]; then
    say "== 检查连接 =="
    # 一条连接同时完成「连通性 + rsync 探测」：ssh 自身失败返回 255，
    # 远端找不到 rsync 返回 1，正好区分得开。
    rc=0
    remote 'command -v rsync >/dev/null 2>&1' || rc=$?
    if [ "$rc" -eq 255 ]; then
        if [ -n "$DEPLOY_PASSWORD" ]; then
            die "ssh 连不上 ${DEPLOY_HOST}（端口 ${DEPLOY_PORT}）；网络正常的话多半是口令不对（口令不会被打印）"
        fi
        die "ssh 连不上 ${DEPLOY_HOST}（端口 ${DEPLOY_PORT}）"
    fi
    # 这条连接会建立 ControlMaster 的 socket。紧接着的下一条若抢在 socket
    # 就绪之前发起，会退化成直连、再问一次密码（实测确实多问了一次），
    # 所以这里等 socket 出现再往下走。
    for _i in 1 2 3 4 5 6 7 8 9 10; do
        [ -S "$SSH_CTL" ] && break
        sleep 0.1
    done

    if [ -z "$TRANSFER" ]; then
        if [ "$rc" -eq 0 ]; then
            TRANSFER=rsync
        else
            TRANSFER=tar
        fi
    fi
    if [ "$TRANSFER" = rsync ]; then
        echo "  传输方式：rsync（增量）"
    else
        echo "  远端没有 rsync，传输方式：tar（全量约 $(du -sh "$DIST_DIR" | cut -f1)）"
        echo "  想以后走增量：ssh 上去 yum install -y rsync（或 apt install -y rsync），只装一次"
    fi
fi
TRANSFER=${TRANSFER:-rsync}

# ---------- 目标目录自检 ----------
#
# 防的是「DEPLOY_PATH 写错」：上传前会 mkdir -p，路径错了就在别处悄悄建一棵新树、
# 传满 2.6MB，而 nginx 永远不会去读它。这种事故 dry-run 完全看不出来
# （dry-run 不碰服务器），只有发完自检报「壳没换」才会发现——那时已经白传一次。
say "== 目标目录 =="
LOCAL_SHELL=$(grep -oE 'index-[A-Za-z0-9_-]+[.]js' "$DIST_DIR/index.html" | head -1)
# 三个信息（在不在 / 几个条目 / 当前壳）用一条连接取回来：每条 ssh 都是
# 一次跨境往返，拆成三条既慢又可能多问密码。
# 正则里用 [.] 代替 \. ——这串命令要穿过 sh -c 和 ssh 两层，少一层转义少一个坑。
DIR_INFO=$(remote "if [ -d '$DEPLOY_PATH' ]; then
        echo DIR_OK
        ls -1 '$DEPLOY_PATH' | wc -l
        grep -ohE 'index-[A-Za-z0-9_-]+[.]js' '$DEPLOY_PATH/index.html' 2>/dev/null | head -1
    else
        echo DIR_MISSING
    fi" || true)
DIR_STATE=$(printf '%s\n' "$DIR_INFO" | sed -n 1p)
REMOTE_ENTRIES=$(printf '%s\n' "$DIR_INFO" | sed -n 2p | tr -d ' ')
REMOTE_SHELL=$(printf '%s\n' "$DIR_INFO" | sed -n 3p)

if [ "$DIR_STATE" = "DIR_OK" ]; then
    echo "  $DEPLOY_PATH 存在（$REMOTE_ENTRIES 个条目）"
    if [ -n "$REMOTE_SHELL" ]; then
        echo "  线上当前壳：$REMOTE_SHELL"
    else
        warn "  ⚠️  这个目录里没有 index.html —— 不像站点根目录，确认路径对吗"
    fi
else
    warn "  ⚠️  $DEPLOY_PATH 不存在，脚本会新建它"
    warn "      路径写错的话，2.6MB 会传到 nginx 永远不会读的地方。"
    if [ "$DRY_RUN" != 1 ] && [ "$ASSUME_YES" != 1 ]; then
        printf '确认就是 %s ？输入 yes 继续：' "$DEPLOY_PATH"
        read -r ANSWER
        [ "$ANSWER" = "yes" ] || die "已取消（用 DEPLOY_PATH=... 指定正确路径）"
    fi
fi
echo "  本地待发壳：${LOCAL_SHELL}"

# ---------- 1.5 迁移清单完整性（防「只换产物，漏同步 migrations/」） ----------
#
# 0035 / 0038 两次线上事故形态一样：升级只替换了产物，migrations/ 目录停在旧版本。
# 后端启动的清单守门会打 [MIGRATE][FATAL] 部署包不完整，但**迁移失败刻意不终止启动**，
# 故障于是藏到运行期：写库报 Unknown column，用户只看到一句「保存失败」。
#
# 2026-11-25 补：本版本把顶层做成纯净基线（只有 0001_init.sql），历史增量全在
# history/。旧脚本只比顶层，于是日志会打「清单一致（1 个 .sql）」，而远端 history/
# 哪怕整目录缺失也照样绿灯——0066_home_featured_ratio.sql 这类新列就是这么漏的。
# 现在比**两份**清单：顶层基线 + history/ 增量，缺哪份都报出具体文件名。
# 口径（2026-11-27 反转）：**默认按升级发版处理**，顶层与 history/ 任一缺失、
# 或远端读不到，都在上传前拒绝发版。全新安装（空库首次部署）才用 --fresh-install
# 放宽 history/；顶层基线在任何模式下都是硬要求。
# 注意：这是**文件名**比对，不查 schema_migrations、不代替 ./server migrate；
# 清单齐了但列没加上，还得看启动日志 / 手工跑迁移子命令。
say "== 迁移清单完整性 =="

MIGRATIONS_SKIP=0
# ${VAR-__AUTO__} 用单横杠：完全没设才推导；DEPLOY_MIGRATIONS_DIR= 显式置空 = 跳过。
case "${DEPLOY_MIGRATIONS_DIR-__AUTO__}" in
    __AUTO__)
        # 默认约定：后端在「站点目录（DEPLOY_PATH 的父目录）」下，但布局有变体——
        # 有的是 <site>/migrations，有的是 <site>/backend/migrations（后端二进制同级）。
        # 列成候选，远端探针选第一个存在的目录，避免「猜错路径 → 误报目录不存在」。
        _SITE_DIR=$(dirname "${DEPLOY_PATH%/}")
        MIG_CANDIDATES="${_SITE_DIR}/backend/migrations ${_SITE_DIR}/migrations"
        MIG_DIR="${_SITE_DIR}/backend/migrations"   # 默认首选（与线上实际布局一致）
        ;;
    '') MIGRATIONS_SKIP=1; MIG_DIR=''; MIG_CANDIDATES='' ;;
    *)  MIG_DIR=${DEPLOY_MIGRATIONS_DIR}; MIG_CANDIDATES="${MIG_DIR}" ;;
esac

LOCAL_MIGRATIONS_DIR="${DEPLOY_LOCAL_MIGRATIONS_DIR:-${SCRIPT_DIR}/../backend/migrations}"

migrations_fix_hint() {
    # 修复命令必须同时带上 history/：老写法 --exclude=history/ 正是漏传 0066 的原因。
    # 全新安装可以只发顶层，但那是 deploy-runbook 的场景说明，不是「补缺文件」的命令。
    if [ -n "${DEPLOY_HOST}" ]; then
        echo "    rsync -av backend/migrations/ ${DEPLOY_HOST}:${MIG_DIR}/"
        echo "    ssh ${DEPLOY_HOST} 'cd $(dirname "${MIG_DIR}") && ./server migrate'"
    else
        echo "    mkdir -p ${MIG_DIR}/"
        echo "    mkdir -p ${MIG_DIR}/ && cp -a backend/migrations/. ${MIG_DIR}/"
        echo "    (cd $(dirname "${MIG_DIR}") && ./server migrate)"
    fi
    echo "    升级发版必须连 history/ 一起补；全新安装才只发顶层 0001_init.sql。"
    echo "    不必重启服务；完整排查见 backend/README.md「升级必做」。"
}

# 输出「本地清单里有、远端清单里没有」的文件名，每行一个。
# 两份清单分别调用：history/ 的缺文件必须和顶层的一样能报出名字。
missing_from_remote() {
    local _local="$1" _remote="$2" _f
    while IFS= read -r _f; do
        [ -n "$_f" ] || continue
        if ! printf '%s\n' "$_remote" | grep -Fqx -- "$_f"; then
            printf '%s\n' "$_f"
        fi
    done <<EOF
$_local
EOF
}

if [ "${MIGRATIONS_SKIP}" = 1 ]; then
    warn "  ⚠️  已显式跳过（DEPLOY_MIGRATIONS_DIR= 为空）；任何模式都不拦"
elif [ ! -d "${LOCAL_MIGRATIONS_DIR}" ]; then
    warn "  ⚠️  本地找不到 ${LOCAL_MIGRATIONS_DIR}，无法校验顶层基线（发版包不含后端源码？）"
    warn "      迁移由别的流水线部署时，可用 DEPLOY_MIGRATIONS_DIR= 显式跳过。"
    die "迁移清单无法校验，拒绝发版"
else
    # 两份量尺都要非空：本地 history/ 被删空时，A==B 会变成「空集 == 空集」的假绿。
    LOCAL_MIG_TOP=$(cd "${LOCAL_MIGRATIONS_DIR}" && ls -1 *.sql 2>/dev/null | sort) || LOCAL_MIG_TOP=''
    LOCAL_MIG_HISTORY=$(cd "${LOCAL_MIGRATIONS_DIR}/history" 2>/dev/null && ls -1 *.sql 2>/dev/null | sort) || LOCAL_MIG_HISTORY=''
    LOCAL_MIG_TOP_COUNT=$(printf '%s\n' "${LOCAL_MIG_TOP}" | grep -c . || true)
    LOCAL_MIG_HISTORY_COUNT=$(printf '%s\n' "${LOCAL_MIG_HISTORY}" | grep -c . || true)
    LOCAL_MIG_COUNT=$((LOCAL_MIG_TOP_COUNT + LOCAL_MIG_HISTORY_COUNT))
    if [ "${LOCAL_MIG_TOP_COUNT}" -eq 0 ] || { [ "${FRESH_INSTALL}" != 1 ] && [ "${LOCAL_MIG_HISTORY_COUNT}" -eq 0 ]; }; then
        # 顶层是任何模式的硬要求；history 量尺只对升级发版强制非空。
        warn "  ⚠️  ${LOCAL_MIGRATIONS_DIR} 清单不完整（顶层 ${LOCAL_MIG_TOP_COUNT} 个 + history ${LOCAL_MIG_HISTORY_COUNT} 个 .sql），无法校验"
        die "迁移清单无法校验，拒绝发版"
    fi
    if [ "${FRESH_INSTALL}" = 1 ] && [ "${LOCAL_MIG_HISTORY_COUNT}" -eq 0 ]; then
        warn "  ⚠️  全新安装模式：本地无 history/ 清单，只校验顶层基线"
    fi
    if [ "${FRESH_INSTALL}" = 1 ]; then
        echo "  全新安装模式（--fresh-install）：只要求顶层基线，history/ 缺失只告警"
    fi
# 远端探针回两段清单，各自用成对的 BEGIN/END 标记圈起来。
# 不这么做的话，顶层基线与 history 增量混成一坨，无法判断缺的是哪一份。
# 首行注释是给离线自检用的探针标记，远端 sh 会当注释忽略。
MIG_RC=0
# 探针在远端依次试候选目录，选第一个存在的；命中后回传
# 「状态行 + 解析出的真实路径 + 顶层段 + history 段」。
# 这样不论后端在 <site>/migrations 还是 <site>/backend/migrations，都不会因默认路径猜错而误报。
MIG_INFO=$(remote "# __WC_MIG_PROBE__
_WC_MIG=''
for _d in ${MIG_CANDIDATES}; do
    [ -d \"\$_d\" ] && { _WC_MIG=\"\$_d\"; break; }
done
if [ -n \"\$_WC_MIG\" ]; then
    echo MIG_DIR_OK
    echo \"\$_WC_MIG\"
    echo __WC_MIG_TOP_BEGIN__
    (cd \"\$_WC_MIG\" && ls -1 *.sql 2>/dev/null) || true
    echo __WC_MIG_TOP_END__
    echo __WC_MIG_HISTORY_BEGIN__
    (cd \"\$_WC_MIG/history\" && ls -1 *.sql 2>/dev/null) || true
    echo __WC_MIG_HISTORY_END__
else
    echo MIG_DIR_MISSING
fi") || MIG_RC=$?
MIG_STATE=$(printf '%s\n' "${MIG_INFO}" | sed -n 1p)
case "${MIG_STATE}" in
    MIG_DIR_OK)
        MIG_DIR=$(printf '%s\n' "${MIG_INFO}" | sed -n 2p)
        REMOTE_MIG_TOP=$(printf '%s\n' "${MIG_INFO}" | awk '
            /^__WC_MIG_TOP_BEGIN__$/ { inside=1; next }
            /^__WC_MIG_TOP_END__$/   { inside=0; next }
            inside && /[.]sql$/ { print }
        ')
        REMOTE_MIG_HISTORY=$(printf '%s\n' "${MIG_INFO}" | awk '
            /^__WC_MIG_HISTORY_BEGIN__$/ { inside=1; next }
            /^__WC_MIG_HISTORY_END__$/   { inside=0; next }
            inside && /[.]sql$/ { print }
        ')
        MIG_DIR_EXISTS=1 ;;
    MIG_DIR_MISSING)
        REMOTE_MIG_TOP=''
        REMOTE_MIG_HISTORY=''
        MIG_DIR_EXISTS=0 ;;
    *)
        # ssh 断了、路径没权限、命令被截断都会走到这里。此时**不能**
        # 把整个清单全报成「缺失」——那是假警报，会逼人去修根本没坏的东西。
        REMOTE_MIG_TOP=''
        REMOTE_MIG_HISTORY=''
        MIG_DIR_EXISTS=-1 ;;
esac

MISSING_TOP=$(missing_from_remote "${LOCAL_MIG_TOP}" "${REMOTE_MIG_TOP}")
MISSING_HISTORY=$(missing_from_remote "${LOCAL_MIG_HISTORY}" "${REMOTE_MIG_HISTORY}")
MISSING_MIG=$(printf '%s\n%s\n' "${MISSING_TOP}" "${MISSING_HISTORY}" | grep . || true)
MISSING_TOP_COUNT=$(printf '%s\n' "${MISSING_TOP}" | grep -c . || true)
MISSING_HISTORY_COUNT=$(printf '%s\n' "${MISSING_HISTORY}" | grep -c . || true)
MISSING_MIG_COUNT=$(printf '%s\n' "${MISSING_MIG}" | grep -c . || true)

if [ "${MIG_DIR_EXISTS}" -lt 0 ]; then
    warn "  ⚠️  读不到远端迁移目录 ${MIG_DIR}（远端命令返回 ${MIG_RC}），无法校验"
    warn "      确认路径：DEPLOY_MIGRATIONS_DIR=<后端二进制同级>/migrations"
    die "迁移清单无法校验，拒绝发版"
elif [ "${MISSING_MIG_COUNT}" -eq 0 ]; then
    echo "  ✓ 远端 migrations 清单一致（顶层 ${LOCAL_MIG_TOP_COUNT} 个 + history ${LOCAL_MIG_HISTORY_COUNT} 个 .sql）"
else
    if [ "${MIG_DIR_EXISTS}" = 0 ]; then
        warn "  ✗ 远端 migrations 目录不存在（已探：${MIG_CANDIDATES}）"
    else
        warn "  ✗ 远端 migrations 缺 ${MISSING_MIG_COUNT} 个文件（顶层缺 ${MISSING_TOP_COUNT} + history 缺 ${MISSING_HISTORY_COUNT}；本地共 ${LOCAL_MIG_COUNT} 个）"
    fi
    printf '%s\n' "${MISSING_MIG}" | sed 's/^/      - /'
    if [ "${MISSING_TOP_COUNT}" -gt 0 ]; then
        warn "  顶层基线缺失：全新安装也不会跳过这一份，必须先补齐。"
    fi
    if [ "${MISSING_HISTORY_COUNT}" -gt 0 ]; then
        warn "  这是 0035 / 0038 两次线上事故的形态，也是本次 0067 漏传的形态："
        warn "  迁移失败不终止启动，运行期才报 Unknown column，用户只看到「保存失败」。"
        if [ "${FRESH_INSTALL}" = 1 ]; then
            warn "  全新安装模式（--fresh-install）：history/ 缺失已放行；仅适用于空库首次部署。"
        else
            warn "  升级发版绝不缺 history/；确认是空库首次部署才用 --fresh-install。"
        fi
    fi
    warn "  修复："
    migrations_fix_hint
    if [ "${FRESH_INSTALL}" = 1 ] && [ "${MISSING_TOP_COUNT}" -eq 0 ] && [ "${MISSING_HISTORY_COUNT}" -gt 0 ]; then
        warn "  ⚠️  全新安装模式放行，继续发版；升级发版会在上传前拒绝。"
    else
        die "迁移清单不完整，拒绝发版"
    fi
fi
fi

if [ "$TRANSFER" = rsync ]; then
    command -v rsync >/dev/null 2>&1 || die "本机没有 rsync（macOS 自带，Linux 用 apt/yum 装）"

    # 只用 openrsync（macOS 自带）和 GNU rsync 都支持的最小参数集。
    # --chmod / --chown 在 macOS 15+ 的 openrsync 上直接报 unrecognized option，
    # 所以默认不带；权限靠 umask 保证（022 → 目录 755、文件 644，nginx 能读）。
    #
    # -t（保留时间戳）不能省：rsync 的「快速判断」比较的是**大小 + mtime**。
    # 不带 -t 时目标端 mtime 每次都是新的，于是每次发版都会全量重传一遍；
    # 带上之后未改动的文件直接被跳过，只传真正变化的（跨地域上传时差别很明显）。
    RSYNC_ARGS=(-rltz)

    if [ -n "$DEPLOY_CHOWN" ]; then
        # GNU rsync 3.1+ 才有 --chown；先探测再决定，避免发版发到一半报错
        if ! rsync --chown=0:0 --version >/dev/null 2>&1; then
            die "本机 rsync 不支持 --chown（macOS 自带的是 openrsync）。
    要么别设 DEPLOY_CHOWN（文件属主会是 ssh 登录用户，644 权限下 nginx 照样能读），
    要么 brew install rsync 后确保 PATH 里是 GNU rsync。"
        fi
        RSYNC_ARGS+=(--chown="$DEPLOY_CHOWN")
    fi

    [ "$DRY_RUN" = 1 ] && RSYNC_ARGS+=(--dry-run --itemize-changes)

    # macOS 的 .DS_Store 会被 Vite 一起留在 dist 里；传上去只会让人以为「怎么多了个文件」。
    # ._* 是 AppleDouble（在部分移动硬盘/网络盘上生成），同样没意义。
    EXCLUDES=(--exclude '.DS_Store' --exclude '._*')
fi

# ---------- 2. 先传 assets（新文件先就位，旧壳用不到它们，无害） ----------

say "== 1/2 上传 assets（不删除旧文件）=="
[ -d "$DIST_DIR/assets" ] || die "产物里没有 assets/ 目录，不像 Vite 输出"

# macOS 的 bsdtar 会把文件扩展属性写进 pax 头（LIBARCHIVE.xattr.com.apple.provenance），
# 远端 GNU tar 解包时每条打一行 "Ignoring unknown extended header keyword"——
# 70 个文件就是 70 行噪音，真正的错误反而被淹掉。--no-xattrs 能关掉，
# 但 GNU tar 没有这个选项，所以先探测（纯本地操作，不碰远端）。
TAR_XOPT=""
if [ "$TRANSFER" = tar ] && tar --no-xattrs -cf /dev/null -C "$DIST_DIR" . >/dev/null 2>&1; then
    TAR_XOPT="--no-xattrs"
fi

if [ "$TRANSFER" = rsync ]; then
    rsync "${RSYNC_ARGS[@]}" "${EXCLUDES[@]}" ${RSYNC_E[@]+"${RSYNC_E[@]}"} \
        "$DIST_DIR/assets/" "$TARGET/assets/"
else
    if [ "$DRY_RUN" = 1 ]; then
        echo "  （dry-run：tar 上传 $(find "$DIST_DIR/assets" -type f | wc -l | tr -d ' ') 个文件）"
    else
        # COPYFILE_DISABLE=1：别让 macOS 的 bsdtar 额外塞 ._ AppleDouble 文件
        # --no-same-owner：以 root 解包时 GNU tar 默认会照搬包里的 uid（macOS 是 501），
        #   在服务器上变成一个不存在的属主。加上它之后文件归当前用户（root），
        #   644 权限下 nginx 照常能读。
        COPYFILE_DISABLE=1 tar $TAR_XOPT -C "$DIST_DIR/assets" -czf - . \
            | remote "mkdir -p '$DEPLOY_PATH/assets' && tar -xzf - --no-same-owner -C '$DEPLOY_PATH/assets'"
    fi
fi

# ---------- 3. 再换壳（这一步之后线上才切到新版本） ----------

say "== 2/2 上传其余文件（含 index.html，最后换壳）=="
if [ "$TRANSFER" = rsync ]; then
    rsync "${RSYNC_ARGS[@]}" "${EXCLUDES[@]}" ${RSYNC_E[@]+"${RSYNC_E[@]}"} \
        --exclude 'assets/' \
        "$DIST_DIR/" "$TARGET/"
else
    if [ "$DRY_RUN" = 1 ]; then
        echo "  （dry-run：tar 上传根文件）"
    else
        # 只打包顶层条目（除已单独上传的 assets/ 与 macOS 杂项）。
        # 不能用 --exclude='./assets'：GNU tar 会连带排除 ./theme-previews/assets，
        # 实时变体预览的占位图于是全部 404（2026-12-27 正式站裂图根因）。
        TOP_ITEMS=()
        for entry in "$DIST_DIR"/* "$DIST_DIR"/.[!.]*; do
            [ -e "$entry" ] || continue
            base=${entry##*/}
            [ "$base" = "assets" ] && continue
            case "$base" in .DS_Store|._*) continue ;; esac
            TOP_ITEMS+=("$base")
        done
        COPYFILE_DISABLE=1 tar $TAR_XOPT -C "$DIST_DIR" -czf - "${TOP_ITEMS[@]}" \
            | remote "tar -xzf - --no-same-owner -C '$DEPLOY_PATH'"
    fi
fi

# ---------- 4. 可选：清理旧 assets ----------
#
# 放在 dry-run 退出之前，这样 `--prune -n` 也能看到「会删哪些」，不必先真发一次。
if [ -n "$PRUNE_DAYS" ]; then
    say "== 清理 $PRUNE_DAYS 天前的旧 assets =="
    case "$PRUNE_DAYS" in
        ''|*[!0-9]*) die "--prune 的值必须是天数（整数），收到：$PRUNE_DAYS" ;;
    esac
    # 只列普通文件，不碰目录；路径限定在 $DEPLOY_PATH/assets 之内
    OLD_LIST=$(remote "find '$DEPLOY_PATH/assets' -maxdepth 1 -type f -mtime +$PRUNE_DAYS -print" || true)
    if [ -z "$OLD_LIST" ]; then
        echo "  没有需要清理的文件"
    else
        echo "$OLD_LIST" | sed 's/^/  /'
        COUNT=$(echo "$OLD_LIST" | wc -l | tr -d ' ')
        if [ "$DRY_RUN" = 1 ]; then
            echo "  （dry-run，未删除；共 $COUNT 个）"
        else
            printf '\033[1;31m⚠️  即将删除上面 %s 个文件，不可恢复（建议先在服务器上备份 assets/）\033[0m\n' "$COUNT"
            if [ "$ASSUME_YES" != 1 ]; then
                printf '确认删除请输入 yes：'
                read -r ANSWER
                [ "$ANSWER" = "yes" ] || { echo "已取消"; exit 1; }
            fi
            echo "$OLD_LIST" | while IFS= read -r f; do
                [ -n "$f" ] && remote "rm -f '$f'"
            done
            echo "  已删除 $COUNT 个"
        fi
    fi
fi

if [ "$DRY_RUN" = 1 ]; then
    say "（dry-run，什么都没改）"
    exit 0
fi

# ---------- 5. 自检 ----------

if [ "$DO_VERIFY" = 1 ] && [ -n "$DEPLOY_URL" ]; then
    say "== 自检 =="
    command -v curl >/dev/null 2>&1 || { warn "本机没有 curl，跳过自检"; exit 0; }

    LOCAL_HASH=$(grep -oE 'index-[A-Za-z0-9_-]+\.js' "$DIST_DIR/index.html" | head -1)
    # 带随机串，绕开 CDN 边缘缓存与浏览器缓存，确保看到的是源站当前内容
    REMOTE_HTML=$(curl -sS -m 20 "$DEPLOY_URL/?cb=$$$(date +%s)") || die "拉取 $DEPLOY_URL 失败"
    REMOTE_HASH=$(printf '%s' "$REMOTE_HTML" | grep -oE 'index-[A-Za-z0-9_-]+\.js' | head -1)

    if [ -z "$REMOTE_HASH" ]; then
        warn "✗ 线上首页里没找到 index-*.js，可能取到的是错误页"
        exit 1
    fi
    if [ "$LOCAL_HASH" = "$REMOTE_HASH" ]; then
        echo "  ✓ 壳已切换：$REMOTE_HASH"
    else
        warn "✗ 壳没换：本地 $LOCAL_HASH / 线上 $REMOTE_HASH"
        warn "  常见原因：① 传错目录 ② CDN 边缘还在发旧 HTML（等 60s 或清缓存）③ 本地是旧产物"
        exit 1
    fi

    # 逐个确认线上首页引用的资源都能取到（这是「白屏」的另一个成因）
    BAD=0
    for ref in $(printf '%s' "$REMOTE_HTML" | grep -oE '/assets/[A-Za-z0-9._-]+\.(js|css)' | sort -u); do
        CODE=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$DEPLOY_URL$ref")
        if [ "$CODE" != "200" ]; then
            echo "  ✗ $CODE  $ref"
            BAD=$((BAD + 1))
        fi
    done
    if [ "$BAD" -eq 0 ]; then
        echo "  ✓ 首页引用的资源全部可访问"
    else
        die "$BAD 个资源取不到，线上会白屏"
    fi

    # 主题预览图线上抽检：它们不在 index.html 里，上面那段查不到。
    # 缺图时 SPA 兜底会返回 index.html + 200（content-type: text/html），
    # <img> 解码失败后静默降级成示意图 —— 客户只会说「切风格看不到变化」。
    # 带随机串绕开 CDN，看到的是源站当前内容。
    # 两档都探：缩略图缺了页面照样能开（退回拉原图），只有「切风格有点慢」，
    # 这种退化必须在这里拦住，否则要等用户抱怨才被发现。
    for probe_name in default--default.png default--default.thumb.png; do
        # 超时 / 连接失败跟「图没传到」是两回事：前者是链路抖动（线上实测大图 5.5s、
        # 缩略图 4.2s，20s 余量偏紧），重试即可；后者会拿到 200 text/html（SPA 兜底）。
        # 旧版把两者混成一句「图没传 / 缓存旧」，运维会去查 CDN 而真因只是超时。
        PROBE=''
        CURL_RC=0
        for attempt in 1 2 3; do
            PROBE=$(curl -sS -o /dev/null -m 20 -w '%{http_code} %{content_type}' \
                "$DEPLOY_URL/theme-previews/$probe_name?cb=$$$(date +%s%N)" 2>/dev/null) \
                && CURL_RC=0 || CURL_RC=$?
            if [ "$CURL_RC" -eq 0 ]; then
                break
            fi
            if [ "$attempt" -lt 3 ]; then
                warn "  · $probe_name 第 $attempt 次探测失败（curl exit=${CURL_RC}），重试"
            fi
        done
        case "$PROBE" in
            200\ image/png*)
                echo "  ✓ 主题预览图可取 ($probe_name)"
                ;;
            *)
                if [ "$CURL_RC" -ne 0 ]; then
                    warn "✗ 主题预览图探测超时 ($probe_name)：连续 3 次 curl exit=$CURL_RC"
                    warn "  这是网络 / CDN 回源抖动，不代表图没传到——上传后的清单已逐张对账过。"
                    warn "  重试发版自检即可；若持续超时再查 $DEPLOY_URL 的连通性与 CDN 回源。"
                else
                    warn "✗ 主题预览图异常 ($probe_name)：$PROBE"
                    warn "  期望「200 image/png」。拿到 text/html 说明图没传到服务器（被 SPA 兜底成 200）；"
                    warn "  文件在但仍显示旧版式，说明缓存里还是旧副本：先确认 URL 带的是新构建戳"
                    warn "  （?v=__APP_BUILD__），再 Purge CDN 的 /theme-previews/*。"
                fi
                warn "  源站缓存策略见 deploy/baota/nginx-site.conf 的 /theme-previews/ 段与 \$preview_cache map。"
                exit 1
                ;;
        esac
    done
fi

say "发版完成"
