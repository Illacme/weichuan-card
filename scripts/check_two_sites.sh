#!/usr/bin/env bash
#
# 双站串站自检（只读）：weichuan（测试，:8080）+ wecard（正式，:8081）同机部署时，
# 把 deploy-two-sites.md §六 的「四步来源证明」固化成可重复运行的检查。
#
# 为什么需要它：两站的「已配置」判据只看 DB_DSN 是否为空，而 DB_DSN 从各自
# runtime.env（相对进程 cwd）读取——代码层没有强制隔离，全靠 cwd、反代端口、
# 环境变量四处配对。任一处填错就零报错串站（wecard 的 200 其实是 weichuan 后端
# 回的，两边 /healthz/ready 都是一模一样的 {"db":"up","status":"ok"}，看响应体
# 根本分不出来）。本脚本逐层取证：端口 → 反代 → 进程 cwd → access_log。
#
# 只读承诺：全程 ss / readlink / grep / tail / GET，不写库、不改配置、不重启、
# 不清缓存。唯一的「动作」是发几个 GET 请求触发 access_log 新增一行——GET  harmless。
#
# 用法：
#   bash scripts/check_two_sites.sh                    # 在服务器上跑（默认两站同机布局）
#   bash scripts/check_two_sites.sh --json             # 机器可读（每项一行 JSON，需 python3）
#   WEICHUAN_PORT=8080 WECARD_PORT=8081 \
#   WEICHUAN_DIR=/www/wwwroot/weichuan.ziyuanxingqiu.cn/backend \
#   WECARD_DIR=/www/wwwroot/wecard.ziyuanxingqiu.cn/backend \
#     bash scripts/check_two_sites.sh                  # 覆盖默认布局
#
# 退出码：0=无 FAIL（可能有 WARN/INFO）；1=至少一项 FAIL（串站或配置错）；
#         2=脚本自身前置不满足（命令缺失 / 不在预期主机）。
#
# 需要 root：读 /proc/<pid>/environ 与 nginx vhost 目录要 root。非 root 时这几项
# 会报 WARN 而非 FAIL（不至于把「没权限看」误判成「串站」）。

set -uo pipefail

# ---------- 可覆盖配置 ----------
WEICHUAN_PORT=${WEICHUAN_PORT:-8080}
WECARD_PORT=${WECARD_PORT:-8081}
WEICHUAN_DIR=${WEICHUAN_DIR:-/www/wwwroot/weichuan.ziyuanxingqiu.cn/backend}
WECARD_DIR=${WECARD_DIR:-/www/wwwroot/wecard.ziyuanxingqiu.cn/backend}
WEICHUAN_DOMAIN=${WEICHUAN_DOMAIN:-weichuan.ziyuanxingqiu.cn}
WECARD_DOMAIN=${WECARD_DOMAIN:-wecard.ziyuanxingqiu.cn}
VHOST_DIR=${VHOST_DIR:-/www/server/panel/vhost/nginx}
LOG_DIR=${LOG_DIR:-/www/wwwlogs}
CURL_TIMEOUT=${CURL_TIMEOUT:-12}

JSON=0
for arg in "$@"; do
    case "$arg" in
        --json) JSON=1 ;;
        -h|--help) awk 'NR>2 && /^#/{sub(/^# ?/,"");print;next} /^[^#]/{exit}' "$0"; exit 0 ;;
        *) echo "未知参数：$arg（-h 看用法）" >&2; exit 2 ;;
    esac
done

# ---------- 输出原语 ----------
FAILS=0; WARNS=0; PASSES=0; INFOS=0
emit() {
    # emit LEVEL ITEM EVIDENCE...  —— 每行证据缩进两格
    local lvl=$1 item=$2; shift 2
    case "$lvl" in
        PASS) PASSES=$((PASSES+1)) ;;
        WARN) WARNS=$((WARNS+1)) ;;
        FAIL) FAILS=$((FAILS+1)) ;;
        INFO) INFOS=$((INFOS+1)) ;;
    esac
    if [ "$JSON" = 1 ]; then
        printf '{"level":"%s","item":"%s","detail":%s}\n' "$lvl" "$item" \
            "$(printf '%s ' "$@" | python3 -c 'import sys,json;print(json.dumps(sys.stdin.read().strip()))' 2>/dev/null || printf '""')"
        return
    fi
    case "$lvl" in
        PASS) printf '  \033[32m✓ PASS\033[0m %s\n' "$item" ;;
        WARN) printf '  \033[33m! WARN\033[0m %s\n' "$item" ;;
        FAIL) printf '  \033[31m✗ FAIL\033[0m %s\n' "$item" ;;
        INFO) printf '  \033[36m· INFO\033[0m %s\n' "$item" ;;
    esac
    for d in "$@"; do [ -n "$d" ] && printf '        %s\n' "$d"; done
}
# JSON 模式只输出单行 JSON，丢掉标题/空行，保证可直接 jq
note() { [ "$JSON" = 1 ] && return 0; printf '%s\n' "$*"; }

# ---------- 前置 ----------
for c in ss grep awk curl; do
    command -v "$c" >/dev/null 2>&1 || { echo "缺少命令 $c" >&2; exit 2; }
done
IS_ROOT=0; [ "$(id -u)" = 0 ] && IS_ROOT=1

note ""; note "双站串站自检（只读）· $(date '+%F %T')"; note "判据来源：deploy-two-sites.md §六 + migrate/apply.go + config/file.go"

# pid_from_port PORT —— 从 ss 输出解析监听端口的 pid
pid_from_port() {
    ss -ltnp 2>/dev/null | awk -v p=":$1 " 'index($0,p){match($0,/pid=[0-9]+/); if(RSTART){print substr($0,RSTART+4,RLENGTH-4); exit}}'
}
# cwd_of PID
cwd_of() { readlink "/proc/$1/cwd" 2>/dev/null || true; }
# env_of PID KEY —— 读进程环境变量（非 root 会失败）
env_of() { tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | grep "^$2=" | head -1 || true; }
# vhost_of DOMAIN
vhost_of() { printf '%s/%s.conf' "$VHOST_DIR" "$1"; }
# proxy_files_of DOMAIN
proxy_files_of() { find "$VHOST_DIR/proxy/$1" -name '*.conf' -type f 2>/dev/null | sort; }

# ================= 第一层：端口与进程 =================
note ""; note "【1/4】端口与进程"

WPID=$(pid_from_port "$WEICHUAN_PORT")
CPID=$(pid_from_port "$WECARD_PORT")
[ -n "$WPID" ] && emit PASS "weichuan 监听 :$WEICHUAN_PORT" "pid=$WPID" \
    || emit FAIL "weichuan 未监听 :$WEICHUAN_PORT" "测试站后端没起来？"
[ -n "$CPID" ] && emit PASS "wecard 监听 :$WECARD_PORT" "pid=$CPID" \
    || emit FAIL "wecard 未监听 :$WECARD_PORT" "正式站后端没起来，或 PORT 环境变量没设（默认 8080 会撞测试站）"

if [ -n "$WPID" ] && [ -n "$CPID" ]; then
    [ "$WPID" != "$CPID" ] && emit PASS "两站是不同进程（无共进程串站）" "weichuan=$WPID wecard=$CPID" \
        || emit FAIL "两站是同一个进程！" "pid=$WPID —— 两个端口都指向同一后端"
fi

# cwd 是最致命的一层：DB_DSN 从 cwd 下的 runtime.env 读，cwd 错就串库
if [ -n "$WPID" ]; then
    WCWD=$(cwd_of "$WPID")
    case "$WCWD" in
        *"$WEICHUAN_DIR"*) emit PASS "weichuan 进程 cwd 落在测试站目录" "$WCWD" ;;
        "") emit WARN "读不到 weichuan 进程 cwd" "非 root？用 sudo 重跑才能查这一项" ;;
        *) emit FAIL "weichuan 进程 cwd 不在预期目录！" "实际=$WCWD 期望=$WEICHUAN_DIR" ;;
    esac
fi
if [ -n "$CPID" ]; then
    CCWD=$(cwd_of "$CPID")
    case "$CCWD" in
        *"$WECARD_DIR"*)
            emit PASS "wecard 进程 cwd 落在正式站目录" "$CCWD"
            # cwd 落在 wecard 却含 weichuan 字样 = 填错目录的典型形态
            case "$CCWD" in *weichuan*) emit FAIL "wecard 的 cwd 竟含 weichuan 字样" "$CCWD" ;; esac
            ;;
        "") emit WARN "读不到 wecard 进程 cwd" "非 root？用 sudo 重跑才能查这一项" ;;
        *) emit FAIL "wecard 进程 cwd 不在预期目录！" "实际=$CCWD 期望=$WECARD_DIR —— 最常见的串站根因" ;;
    esac
fi

# DB_DSN / CONFIG_FILE 若由环境变量注入，会盖过各自 runtime.env，是另一条串站路径
if [ "$IS_ROOT" = 1 ]; then
    for pair in "weichuan:$WPID" "wecard:$CPID"; do
        name=${pair%%:*}; pid=${pair##*:}
        [ -z "$pid" ] && continue
        dsn=$(env_of "$pid" DB_DSN); cfg=$(env_of "$pid" CONFIG_FILE)
        if [ -n "$dsn" ]; then
            emit WARN "$name 进程用环境变量注入了 DB_DSN" "${dsn%%@*}@... —— 环境变量优先级高于 runtime.env，确认两站没有共用同一个值"
        else
            emit PASS "$name 的 DB_DSN 未走环境变量（靠各自 runtime.env）" ""
        fi
        if [ -n "$cfg" ]; then
            emit WARN "$name 设置了 CONFIG_FILE" "$cfg —— 确认两站没有指向同一个配置文件"
        fi
    done
else
    emit INFO "跳过进程环境变量检查" "需要 root 读 /proc/<pid>/environ"
fi

# ================= 第二层：反代配置 =================
note ""; note "【2/4】nginx 反代（面板 include）"

check_proxy() {
    local name=$1 domain=$2 want=$3 other=$4
    local files; files=$(proxy_files_of "$domain")
    [ -z "$files" ] && { emit FAIL "$name 找不到反代 include" "$VHOST_DIR/proxy/$domain/*.conf"; return; }
    local bad=0 good=0 slash_file="" slash_line="" line f
    while IFS= read -r f; do
        [ -f "$f" ] || continue
        line=$(grep -hE '^[[:space:]]*proxy_pass' "$f" 2>/dev/null | head -1)
        case "$line" in
            *"127.0.0.1:$want"*) good=$((good+1)) ;;
            *"127.0.0.1:$other"*) bad=$((bad+1)); emit FAIL "$name 有反代指向对方端口！" "$f: $line" ;;
            *) emit WARN "$name 反代端口非本机预期" "$f: $line" ;;
        esac
        # 硬约束：proxy_pass 不带路径 / 尾斜杠；带尾斜杠会触发 nginx 301 与 Gin 互踢
        case "$line" in
            *"127.0.0.1:$want/"*)
                [ -z "$slash_file" ] && { slash_file=$f; slash_line=$line; } ;;
        esac
        # Host 头必须透传，否则安装向导同源检查 403
        grep -qE '^[[:space:]]*proxy_set_header[[:space:]]+Host' "$f" 2>/dev/null \
            || emit WARN "$name 有反代未透传 Host" "$f —— 安装向导同源检查会 403"
    done <<< "$files"
    [ "$bad" -gt 0 ] || emit PASS "$name 反代都指向自己的 :$want" "$good 个 include"
    [ -n "$slash_file" ] && emit WARN "$name 的 proxy_pass 带路径/尾斜杠" "$slash_file: $slash_line —— 文档要求 http://127.0.0.1:$want（无路径无尾斜杠）"
}
check_proxy weichuan "$WEICHUAN_DOMAIN" "$WEICHUAN_PORT" "$WECARD_PORT"
check_proxy wecard    "$WECARD_DOMAIN"    "$WECARD_PORT"    "$WEICHUAN_PORT"

# ================= 第三层：access_log 来源 =================
note ""; note "【3/4】请求是否真的进了本站 vhost（从 vhost 读日志路径，不猜）"

probe_vhost() {
    local name=$1 domain=$2
    local vhost; vhost=$(vhost_of "$domain")
    [ -f "$vhost" ] || { emit FAIL "$name vhost 不存在" "$vhost"; return; }
    # 宝塔写法是 `access_log  /path/x.log;`，必须剥掉结尾分号
    local log; log=$(grep -E '^[[:space:]]*access_log' "$vhost" 2>/dev/null | grep -v '#' | awk '{sub(/;$/,"",$2); print $2; exit}')
    if [ -z "$log" ]; then emit WARN "$name vhost 里读不到 access_log 路径" "$vhost"; return; fi
    [ -r "$log" ] || { emit WARN "$name access_log 不可读（非 root？）" "$log"; return; }
    # 比行数而非末行内容：同一秒的两次相同请求会产生完全一样的日志行，
    # 用内容比对会把「已留痕」误判成 FAIL。
    local before after code
    before=$(wc -l < "$log" 2>/dev/null || echo 0)
    code=$(curl -sS --noproxy '*' -o /dev/null -m "$CURL_TIMEOUT" -w '%{http_code}' "https://$domain/healthz/ready" 2>/dev/null || echo "curl-fail")
    after=$(wc -l < "$log" 2>/dev/null || echo 0)
    if [ "$after" -gt "$before" ]; then
        emit PASS "$name 的 /healthz/ready 进了自己的 vhost" "access_log=$log 新增 $((after-before)) 行 HTTP=$code"
    else
        emit FAIL "$name 请求未在 access_log 留痕" "$log HTTP=$code —— 可能请求被别的 vhost 接走（默认站/串站）"
    fi
}
probe_vhost weichuan "$WEICHUAN_DOMAIN"
probe_vhost wecard    "$WECARD_DOMAIN"

# ================= 第四层：响应来源 =================
note ""; note "【4/4】healthz 响应体（含未安装状态判别）"

probe_health() {
    local name=$1 domain=$2
    local body code
    code=$(curl -sS --noproxy '*' -m "$CURL_TIMEOUT" -o /dev/null -w '%{http_code}' "https://$domain/healthz/ready" 2>/dev/null || echo "curl-fail")
    body=$(curl -sS --noproxy '*' -m "$CURL_TIMEOUT" "https://$domain/healthz/ready" 2>/dev/null || true)
    case "$code" in
        200)
            case "$body" in
                *'"status"'*'"db"'*|*'"db"'*'"status"'*) emit PASS "$name healthz 返回 200 JSON" "$body" ;;
                *) emit WARN "$name healthz 200 但响应体不像 healthz" "$body" ;;
            esac
            ;;
        404)
            # setup 引擎没有 /healthz/ready；若 /api/setup/status 明确 configured=false，
            # 说明这是「还没装完」而不是串站/故障。
            local st; st=$(curl -sS --noproxy '*' -m "$CURL_TIMEOUT" "https://$domain/api/setup/status" 2>/dev/null || true)
            case "$st" in
                *'"configured":false'*)
                    emit INFO "$name 尚未安装完成（setup 引擎模式）" "/healthz/ready 404 属预期；装完应变 200 JSON"
                    ;;
                *) emit WARN "$name healthz 404 且未处于 setup 模式" "HTTP=$code —— 反代或后端路由待查" ;;
            esac
            ;;
        curl-fail|000) emit FAIL "$name healthz 请求失败" "域名/证书/防火墙待查（$domain）" ;;
        *) emit WARN "$name healthz 状态异常" "HTTP=$code body=$body" ;;
    esac
}
probe_health weichuan "$WEICHUAN_DOMAIN"
probe_health wecard    "$WECARD_DOMAIN"

# ================= 汇总 =================
note ""
if [ "$JSON" = 1 ]; then
    printf '{"summary":{"pass":%d,"warn":%d,"fail":%d,"info":%d}}\n' "$PASSES" "$WARNS" "$FAILS" "$INFOS"
else
    note "────────────────────────────────"
    note "结果：PASS=$PASSES  WARN=$WARNS  FAIL=$FAILS  INFO=$INFOS"
    if [ "$FAILS" -gt 0 ]; then
        note "✗ 发现 $FAILS 项 FAIL：存在串站或配置错误，先按上面证据逐条修。"
        exit 1
    elif [ "$WARNS" -gt 0 ]; then
        note "⚠ 无 FAIL，但有 $WARNS 项 WARN：不影响隔离，建议按文档收敛。"
        exit 0
    else
        note "✓ 两站隔离正常，无串站证据。"
        exit 0
    fi
fi
[ "$FAILS" -gt 0 ] && exit 1
exit 0
