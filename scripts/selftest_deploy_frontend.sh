#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 发版脚本「非交互口令」自检（不连任何服务器、不需要真口令）。
#
# deploy_frontend.sh 是「只在发版那天跑一次」的脚本，口令注入坏了平时不会叫：
# 最坏的失败形态不是报错，而是**又退回去问密码**，CI/无人值守就永远卡住。
# 这里用假 ssh / 假 sshpass 顶替 PATH，把下面几条钉死：
#   1. --password / --password= / DEPLOY_PASSWORD 三条入口都能走通，CLI 优先于 env；
#   2. 口令不进脚本输出、不进 askpass 文件正文、不进 argv；
#   3. askpass 文件 700、执行时能吐出正确口令、脚本退出后一定被清掉；
#   4. OpenSSH >= 8.4 走 SSH_ASKPASS_REQUIRE=force；老版本自动回退 sshpass；
#      两者都没有时**明确报错**，不静默退化成交互提示；
#   5. 不带口令时完全不碰 askpass（配了免密的用户不能被影响）；
#   6. --password 缺值 / 把下一个选项吃成口令时能立刻拦下；
#   7. 发版前比对远端 migrations/ 文件名清单：顶层基线 + history/ 增量两份都要比；
#      默认按升级发版硬门禁（缺任一即拒发），--fresh-install 只放宽 history/：
#      一致 / 缺顶层（任何模式都拒）/ 缺 0066（默认拒、fresh 放）/ history 整目录缺失 /
#      整目录缺失 / 远端读不到（不许假报全缺）/ 显式跳过 / 本地模式。
#
# 用法：bash scripts/selftest_deploy_frontend.sh   （CI 里跑这个，退出码非 0 即失败）
# ─────────────────────────────────────────────────────────────
set -uo pipefail

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
DEPLOY="$SCRIPTS/deploy_frontend.sh"
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/weichuan-deploy-selftest-XXXXXX")
cleanup() { rm -rf "$ROOT"; }
trap cleanup EXIT

PASS=0
FAIL=0
ok()  { echo "  [PASS] $*"; PASS=$((PASS + 1)); }
bad() { echo "  [FAIL] $*"; FAIL=$((FAIL + 1)); }
head_() { echo; echo "── $* ──"; }
# 断言文件里含/不含某个字面串（-F 固定串，避免口令里的符号被当正则）
has() { grep -qF -- "$2" "$1" 2>/dev/null; }

# 低熵假口令：只为验证数据流，不是任何真实凭据
FAKE_PW='selftest-plain-pw'
FAKE_PW2='another-plain-pw'

mkdir -p "$ROOT/bin" "$ROOT/bin-pass" "$ROOT/tmp" "$ROOT/dist/assets" \
    "$ROOT/migrations/history" "$ROOT/partial-migrations/history" \
    "$ROOT/partial-history-only/history" "$ROOT/no-history-migrations" \
    "$ROOT/local-no-history" "$ROOT/target"
printf '<script src="/assets/index-abc.js"></script>\n' > "$ROOT/dist/index.html"
printf 'JS' > "$ROOT/dist/assets/index-abc.js"

# 迁移清单：用仓库里真实的 backend/migrations 当「远端应有的清单」，
# 顶层是纯净基线，history/ 是增量归档。两个版本故意各少一份：
#   partial-migrations        → 顶层少一个 + history 少 0066
#   partial-history-only      → 顶层齐、只缺 history 里的 0066（本次发版事故形态）
#   no-history-migrations     → history 整目录没有（老脚本会误报「清单一致」的形态）
#   local-no-history          → 本地清单残缺，用来证明守门不会空集比空集假绿
MIG_SRC=$(cd "$SCRIPTS/../backend/migrations" && pwd)
HIST_SRC="$MIG_SRC/history"
MIG_COUNT=$(ls -1 "$MIG_SRC"/*.sql | wc -l | tr -d ' ')
HIST_COUNT=$(ls -1 "$HIST_SRC"/*.sql | wc -l | tr -d ' ')
HIDE_MIG=$(cd "$MIG_SRC" && ls -1 *.sql | tail -1)
# 钉死本次事故的具体文件：精选案例封面裁切比例依赖它加 home_layouts.featured_ratio。
HIDE_HIST_MIG='0066_home_featured_ratio.sql'

# 量尺自检：源清单空了 / 0066 不在了，后面所有断言都可能变成假绿，必须先证非空。
if [ "$MIG_COUNT" -lt 1 ] || [ "$HIST_COUNT" -lt 1 ]; then
    echo "FATAL: 迁移源清单为空（顶层 ${MIG_COUNT} / history ${HIST_COUNT}），自检无效"; exit 1
fi
if [ ! -f "$HIST_SRC/$HIDE_HIST_MIG" ]; then
    echo "FATAL: 找不到 ${HIST_SRC}/${HIDE_HIST_MIG}，0066 缺文件用例无效"; exit 1
fi

cp "$MIG_SRC"/*.sql "$ROOT/migrations/"
cp "$HIST_SRC"/*.sql "$ROOT/migrations/history/"
cp "$MIG_SRC"/*.sql "$ROOT/partial-migrations/"
cp "$HIST_SRC"/*.sql "$ROOT/partial-migrations/history/"
cp "$MIG_SRC"/*.sql "$ROOT/partial-history-only/"
cp "$HIST_SRC"/*.sql "$ROOT/partial-history-only/history/"
cp "$MIG_SRC"/*.sql "$ROOT/no-history-migrations/"
cp "$MIG_SRC"/*.sql "$ROOT/local-no-history/"
rm -f "$ROOT/partial-migrations/$HIDE_MIG"
rm -f "$ROOT/partial-migrations/history/$HIDE_HIST_MIG"
rm -f "$ROOT/partial-history-only/history/$HIDE_HIST_MIG"

# 反向确认装置真的按设想搭好了，否则下面的 CASE 测的是空气。
if [ "$(ls -1 "$ROOT/migrations/history"/*.sql | wc -l | tr -d ' ')" != "$HIST_COUNT" ] \
   || [ -f "$ROOT/partial-migrations/history/$HIDE_HIST_MIG" ] \
   || [ -f "$ROOT/partial-history-only/history/$HIDE_HIST_MIG" ] \
   || [ ! -f "$ROOT/partial-history-only/$HIDE_MIG" ] \
   || [ -d "$ROOT/no-history-migrations/history" ] \
   || [ -d "$ROOT/local-no-history/history" ]; then
    echo "FATAL: fake 远端装置没搭对，缺文件用例无效"; exit 1
fi

FAKE_SSH_LOG="$ROOT/ssh.log"
FAKE_PASS_LOG="$ROOT/sshpass.log"
ASKPASS_COPY="$ROOT/askpass.copy"
ASKPASS_MODE="$ROOT/askpass.mode"
ASKPASS_OUTPUT="$ROOT/askpass.out"
OUT="$ROOT/deploy.out"

# ── 假 ssh：记录现场、模拟远端命令、造出 ControlMaster socket ──
cat > "$ROOT/bin/ssh" <<'FAKE_SSH'
#!/bin/sh
{
    printf 'CALL args=%s\n' "$*"
    printf 'ASKPASS=%s\n' "${SSH_ASKPASS-}"
    printf 'REQUIRE=%s\n' "${SSH_ASKPASS_REQUIRE-}"
    printf 'PWVAR=%s\n' "${WEICHUAN_DEPLOY_PASSWORD-}"
    printf 'SSHPASS=%s\n' "${SSHPASS-}"
} >> "$FAKE_SSH_LOG"

# 版本探测（脚本据此选通道）。必须精确匹配首参 -V：用 `*-V*` 匹配整条
# 参数串会在 CI 上误命中正常调用（参数里任意位置出现 -V 就吐版本号并
# exit 0），探针输出被版本行顶掉，20 个用例会集体假红。
if [ "${1-}" = "-V" ]; then
    echo "OpenSSH_${FAKE_SSH_VERSION:-10.3p1}, LibreSSL 3.3.6" >&2
    exit 0
fi

# askpass 文件在脚本退出时会被删，只能当场把现场复制出来
if [ -n "${SSH_ASKPASS-}" ] && [ -f "$SSH_ASKPASS" ]; then
    cp "$SSH_ASKPASS" "$ASKPASS_COPY"
    (stat -c '%a' "$SSH_ASKPASS" 2>/dev/null || stat -f '%Lp' "$SSH_ASKPASS") > "$ASKPASS_MODE"
    "$SSH_ASKPASS" > "$ASKPASS_OUTPUT" 2>/dev/null || true
fi

# 造一个会被清理的 ControlPath 占位文件，让「退出后无 socket 残留」有读数。
# 不真 bind UNIX socket：macOS 的 sun_path 上限 104 字节，CI 那种长 TMPDIR 下
# bind 会静默失败，残留检查就恒绿——正是项目反复踩的「量尺自己没读数」。
for a in "$@"; do
    case "$a" in
        ControlPath=*)
            : > "${a#ControlPath=}" 2>/dev/null || true
            ;;
    esac
done

case "$*" in
    *'command -v rsync'*) exit 0 ;;
    # 迁移清单探针：必须排在下面的 `if [ -d` 之前（探针命令里也有这串）。
    *__WC_MIG_PROBE__*)
        if [ "${FAKE_MIGRATIONS_UNKNOWN-0}" = 1 ]; then
            echo 'SSH_WENT_WRONG'; exit 1
        fi
        if [ "${FAKE_MIGRATIONS_DIR_MISSING-0}" = 1 ]; then
            echo MIG_DIR_MISSING; exit 0
        fi
        echo MIG_DIR_OK
        # 探针回传契约是「状态行 + 命中的真实目录 + 顶层段 + history 段」。
        # 目录行不能省：deploy 会把第一个 .sql 文件名当成 MIG_DIR，修复命令就指错地方。
        # 两段 BEGIN/END 标记也不能省：省了就分不清缺的是基线还是增量。
        echo "${FAKE_MIGRATIONS_DIR:-/site/backend/migrations}"
        echo __WC_MIG_TOP_BEGIN__
        if [ -n "${FAKE_MIGRATIONS_DIR-}" ] && [ -d "$FAKE_MIGRATIONS_DIR" ]; then
            (cd "$FAKE_MIGRATIONS_DIR" && ls -1 *.sql 2>/dev/null) | while IFS= read -r f; do
                [ -n "$f" ] || continue
                case " ${FAKE_MIGRATIONS_HIDE-} " in
                    *" $f "*) ;;
                    *) printf '%s\n' "$f" ;;
                esac
            done
        fi
        echo __WC_MIG_TOP_END__
        echo __WC_MIG_HISTORY_BEGIN__
        if [ -n "${FAKE_MIGRATIONS_DIR-}" ] && [ -d "$FAKE_MIGRATIONS_DIR/history" ]; then
            (cd "$FAKE_MIGRATIONS_DIR/history" && ls -1 *.sql 2>/dev/null) | while IFS= read -r f; do
                [ -n "$f" ] || continue
                case " ${FAKE_MIGRATIONS_HIDE-} " in
                    *" $f "*) ;;
                    *) printf '%s\n' "$f" ;;
                esac
            done
        fi
        echo __WC_MIG_HISTORY_END__
        exit 0 ;;
    *'if [ -d'*) printf 'DIR_OK\n3\nindex-old.js\n'; exit 0 ;;
esac
cat >/dev/null 2>&1 || true
exit 0
FAKE_SSH

# ── 假 sshpass：只验「wrapper 会调它、口令经 SSHPASS 到达」，再转交假 ssh ──
cat > "$ROOT/bin-pass/sshpass" <<'FAKE_SSHPASS'
#!/bin/sh
printf 'SSHPASS_SEEN=%s args=%s\n' "${SSHPASS-}" "$*" >> "$FAKE_PASS_LOG"
# 真 sshpass 的用法是 `sshpass -e ssh <ssh 参数...>`，这里丢掉前两个再转交假 ssh
shift 2
exec ssh "$@"
FAKE_SSHPASS

chmod 700 "$ROOT/bin/ssh" "$ROOT/bin-pass/sshpass"

# 第 6 组要造「两条通道都没有」的环境，而 CI 的 ubuntu runner 自带 /usr/bin/sshpass。
# 光把 PATH 写窄仍会搜到它，所以另建一个完全受控的 minbin：把被测脚本需要的外部命令
# 逐个软链进来，唯独不放 sshpass。假 ssh 放最前面，挡住系统真 ssh。
# bash / env 也要链：脚本 shebang 是 `#!/usr/bin/env bash`，env 会按这个 PATH 找 bash。
mkdir -p "$ROOT/minbin"
for c in bash env dirname sed awk grep tar cat cp rm ls tr sort head wc find du cut date chmod mkdir python3 stat mktemp uniq sleep; do
    p=$(command -v "$c" 2>/dev/null || true)
    case "$p" in /*) ln -s "$p" "$ROOT/minbin/$c" 2>/dev/null || true ;; esac
done
cp "$ROOT/bin/ssh" "$ROOT/minbin/ssh"
chmod 700 "$ROOT/minbin/ssh"

# 公共环境：DEPLOY_HOST 非空才走 ssh 通道；tar 模式免掉 rsync 依赖；
# DEPLOY_URL 空 + --no-verify 跳过联网自检；TMPDIR 收进 ROOT 便于统一清理。
COMMON=(env
    "PATH=$ROOT/bin:$PATH"
    DEPLOY_HOST=fake@127.0.0.1
    DEPLOY_TRANSFER=tar
    DEPLOY_URL=
    "DIST_DIR=$ROOT/dist"
    "TMPDIR=$ROOT/tmp"
    "FAKE_SSH_LOG=$FAKE_SSH_LOG"
    "FAKE_PASS_LOG=$FAKE_PASS_LOG"
    "ASKPASS_COPY=$ASKPASS_COPY"
    "ASKPASS_MODE=$ASKPASS_MODE"
    "ASKPASS_OUTPUT=$ASKPASS_OUTPUT"
    "FAKE_MIGRATIONS_DIR=$MIG_SRC"
    "OUT=$OUT")

reset_probe() {
    : > "$FAKE_SSH_LOG"
    : > "$FAKE_PASS_LOG"
    rm -f "$ASKPASS_COPY" "$ASKPASS_MODE" "$ASKPASS_OUTPUT" "$OUT"
    rm -f "$ROOT"/tmp/weichuan-askpass-* "$ROOT"/tmp/weichuan-sshwrap-* "$ROOT"/tmp/weichuan-deploy-*
}

no_stale_tmp() {
    # 脚本退出后不能留下 askpass / ssh wrapper / ControlMaster socket（口令虽不在里面，
    # 但 _tmp_ 不该堆垃圾；旧 socket 还会挡下次发布的复用连接）
    local left
    left=$(ls "$ROOT"/tmp/weichuan-askpass-* "$ROOT"/tmp/weichuan-sshwrap-* "$ROOT"/tmp/weichuan-deploy-* 2>/dev/null)
    [ -z "$left" ]
}

# ─────────────────────────────────────────────────────────────
head_ "0. 语法与帮助"
if bash -n "$DEPLOY"; then ok "bash -n 通过"; else bad "bash -n 失败"; fi
"$DEPLOY" -h > "$ROOT/help.txt" 2>&1
if has "$ROOT/help.txt" '--password' && has "$ROOT/help.txt" 'DEPLOY_PASSWORD'; then
    ok "-h 里同时有 --password 与 DEPLOY_PASSWORD 说明"
else
    bad "-h 缺少口令相关说明"
fi

# ─────────────────────────────────────────────────────────────
head_ "1. --password 命令行入口（OpenSSH 10.3 → SSH_ASKPASS）"
reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify --password "$FAKE_PW" > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ]; then ok "退出码 0（全程没卡交互）"; else bad "退出码 ${RC}：$(tail -3 "$OUT" | tr '\n' ' ')"; fi
if has "$OUT" '非交互口令' && has "$OUT" 'SSH_ASKPASS'; then
    ok "输出说明走的是 SSH_ASKPASS 通道"
else
    bad "输出里没有通道说明"
fi
if has "$OUT" "$FAKE_PW"; then bad "口令泄漏到了脚本输出"; else ok "脚本输出不含口令"; fi
if has "$OUT" 'shell history / ps'; then ok "命令行入口给出了 history/ps 安全警告"; else bad "缺少安全警告"; fi

if has "$FAKE_SSH_LOG" 'REQUIRE=force'; then ok "ssh 子进程拿到 SSH_ASKPASS_REQUIRE=force"; else bad "没设置 force"; fi
if has "$FAKE_SSH_LOG" "PWVAR=$FAKE_PW"; then ok "口令经环境变量送达 ssh"; else bad "口令没到 ssh"; fi
if has "$FAKE_SSH_LOG" "ASKPASS=$ROOT/tmp/weichuan-askpass-"; then
    ok "SSH_ASKPASS 指向临时 askpass 文件"
else
    bad "SSH_ASKPASS 未设置或路径不对"
fi

if [ -f "$ASKPASS_COPY" ]; then
    if has "$ASKPASS_COPY" "$FAKE_PW"; then
        bad "askpass 文件正文里写了口令（应只读环境变量）"
    else
        ok "askpass 文件正文不含口令"
    fi
    if has "$ASKPASS_COPY" 'WEICHUAN_DEPLOY_PASSWORD'; then
        ok "askpass 文件只引用环境变量"
    else
        bad "askpass 文件内容不是环境变量打印器"
    fi
else
    bad "没抓到 askpass 文件现场"
fi
if [ -f "$ASKPASS_MODE" ] && [ "$(cat "$ASKPASS_MODE")" = "700" ]; then
    ok "askpass 文件权限 700"
else
    bad "askpass 权限不是 700（实际 $(cat "$ASKPASS_MODE" 2>/dev/null)）"
fi
if [ -f "$ASKPASS_OUTPUT" ] && [ "$(cat "$ASKPASS_OUTPUT")" = "$FAKE_PW" ]; then
    ok "执行 askpass 能吐出正确口令"
else
    bad "askpass 执行结果不对（实际 $(cat "$ASKPASS_OUTPUT" 2>/dev/null)）"
fi
if no_stale_tmp; then ok "脚本退出后 askpass 与 ControlMaster socket 均已清理"; else bad "临时 askpass 或 ssh socket 没清掉"; fi

# ─────────────────────────────────────────────────────────────
head_ "2. --password= 与 DEPLOY_PASSWORD 入口"
reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify "--password=$FAKE_PW" > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$FAKE_SSH_LOG" "PWVAR=$FAKE_PW"; then
    ok "--password= 等号形式生效"
else
    bad "--password= 等号形式没生效（rc=${RC}）"
fi

reset_probe
"${COMMON[@]}" "DEPLOY_PASSWORD=$FAKE_PW" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$FAKE_SSH_LOG" "PWVAR=$FAKE_PW"; then
    ok "DEPLOY_PASSWORD 环境变量生效"
else
    bad "DEPLOY_PASSWORD 没生效（rc=${RC}）"
fi
if has "$OUT" 'shell history / ps'; then
    bad "环境变量入口不该报命令行安全警告"
else
    ok "环境变量入口没有多余的命令行警告"
fi
if has "$OUT" "$FAKE_PW"; then bad "环境变量入口把口令打进了输出"; else ok "环境变量入口输出不含口令"; fi

reset_probe
"${COMMON[@]}" "DEPLOY_PASSWORD=$FAKE_PW2" "$DEPLOY" -n --no-verify --password "$FAKE_PW" > "$OUT" 2>&1
if has "$FAKE_SSH_LOG" "PWVAR=$FAKE_PW" && ! has "$FAKE_SSH_LOG" "PWVAR=$FAKE_PW2"; then
    ok "--password 优先级高于 DEPLOY_PASSWORD"
else
    bad "CLI / env 优先级不对"
fi

# ─────────────────────────────────────────────────────────────
head_ "3. 参数防呆"
reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify --password > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '后面要跟口令'; then ok "--password 缺值立即报错"; else bad "--password 缺值没拦住（rc=${RC}）"; fi

reset_probe
"${COMMON[@]}" "$DEPLOY" --password --build > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '漏了口令'; then ok "--password 误吃下一个选项被拦住"; else bad "误吃选项没拦住（rc=${RC}）"; fi

reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify --password= > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '不能为空'; then ok "--password= 空值被拦住"; else bad "空值没拦住（rc=${RC}）"; fi

reset_probe
"${COMMON[@]}" "$DEPLOY" --password --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '漏了口令'; then
    ok "--password 不会把新选项 --fresh-install 吃成口令"
else
    bad "新选项被误吃成口令（rc=${RC}）"
fi

# ─────────────────────────────────────────────────────────────
head_ "4. 不带口令时不干扰免密用户（回归）"
reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ]; then ok "免密路径仍退出 0"; else bad "免密路径挂了（rc=${RC}）"; fi
if has "$FAKE_SSH_LOG" 'REQUIRE=force' || has "$FAKE_SSH_LOG" "ASKPASS=$ROOT/tmp/"; then
    bad "没给口令却设置了 askpass"
else
    ok "没给口令时完全不碰 askpass"
fi
if has "$OUT" '非交互口令'; then bad "没给口令却打印了口令段"; else ok "没给口令时无多余输出"; fi

# 本地模式（DEPLOY_HOST= 显式置空）压根不连 ssh，带口令应明确忽略而不是白建 askpass
reset_probe
"${COMMON[@]}" "DEPLOY_HOST=" "DEPLOY_PATH=$ROOT/target" \
    "$DEPLOY" -n --no-verify --password "$FAKE_PW" > "$OUT" 2>&1
RC=$?
if [ "${RC}" -eq 0 ] && has "$OUT" '用不到 ssh 口令'; then
    ok "本地模式明确忽略口令"
else
    bad "本地模式没正确忽略口令（rc=${RC}）"
fi
if has "$FAKE_SSH_LOG" 'REQUIRE=force'; then bad "本地模式不该设置 askpass"; else ok "本地模式不碰 askpass"; fi
if no_stale_tmp; then ok "本地模式不残留临时文件"; else bad "本地模式残留临时文件"; fi

# ─────────────────────────────────────────────────────────────
head_ "5. 老 OpenSSH 回退 sshpass"
reset_probe
"${COMMON[@]}" "PATH=$ROOT/bin-pass:$ROOT/bin:$PATH" "FAKE_SSH_VERSION=7.9p1" \
    "$DEPLOY" -n --no-verify --password "$FAKE_PW" > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '方式：sshpass'; then
    ok "OpenSSH 7.9 自动回退 sshpass"
else
    bad "sshpass 回退没生效（rc=${RC}）：$(tail -3 "$OUT" | tr '\n' ' ')"
fi
if has "$FAKE_PASS_LOG" "SSHPASS_SEEN=$FAKE_PW"; then
    ok "口令经 SSHPASS 到达 sshpass wrapper"
else
    bad "sshpass wrapper 没拿到口令"
fi
if has "$FAKE_SSH_LOG" 'REQUIRE=force'; then bad "sshpass 通道不该再设 force"; else ok "sshpass 通道不设 force"; fi
if no_stale_tmp; then ok "sshpass wrapper 退出后已清理"; else bad "sshpass wrapper 没清掉"; fi

# ─────────────────────────────────────────────────────────────
head_ "6. 两条通道都不可用：明确报错，不静默卡交互"
reset_probe
# 用完全受控的 minbin 把系统里可能装过的 sshpass 也排除掉，确保真的「两条通道都没有」。
# 注意 `command -v` 是 shell 内建，不能写成 `env PATH=... command -v ...`（env 会去找
# 一个叫 command 的外部程序，永远返回失败，检测就成了假通过）。
if PATH="$ROOT/minbin" command -v sshpass >/dev/null 2>&1; then
    bad "minbin 里意外出现了可执行的 sshpass，本用例无效"
fi
"${COMMON[@]}" "PATH=$ROOT/minbin" "FAKE_SSH_VERSION=7.9p1" \
    "$DEPLOY" -n --no-verify --password "$FAKE_PW" > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" 'sshpass' && has "$OUT" 'ssh-copy-id'; then
    ok "缺能力时直接报错并给出三条出路"
else
    bad "缺能力时没有明确报错（rc=${RC}）"
fi
if has "$OUT" "$FAKE_PW"; then bad "报错信息里泄漏了口令"; else ok "报错信息不含口令"; fi

# ─────────────────────────────────────────────────────────────
head_ "7. 发版前迁移清单完整性自检（默认=升级硬门禁，fresh 才放宽）"
if has "$ROOT/help.txt" '--fresh-install' && has "$ROOT/help.txt" 'DEPLOY_FRESH_INSTALL' \
   && has "$ROOT/help.txt" 'DEPLOY_MIGRATIONS_DIR' \
   && has "$ROOT/help.txt" 'DEPLOY_LOCAL_MIGRATIONS_DIR'; then
    ok "-h 里有全新安装开关与两份迁移目录说明"
else
    bad "-h 缺少迁移清单相关说明"
fi
if has "$ROOT/help.txt" '--require-migrations'; then
    bad "-h 仍留着已移除的 --require-migrations"
else
    ok "旧 --require-migrations 已从帮助移除"
fi

# 7.1 默认路径：两份清单都一致，别误报事故
reset_probe
"${COMMON[@]}" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" "migrations 清单一致（顶层 ${MIG_COUNT} 个 + history ${HIST_COUNT} 个 .sql）"; then
    ok "两份清单一致：退出 0 且打印真实文件数 顶层 ${MIG_COUNT} + history ${HIST_COUNT}"
else
    bad "清单一致路径不对（rc=${RC}）：$(tail -5 "$OUT" | tr '\n' ' ')"
fi
if has "$OUT" '部署包不完整' || has "$OUT" '全新安装模式'; then
    bad "清单一致却误报事故或声明全新安装"
else
    ok "清单一致不误报事故、不声明全新安装"
fi

# 7.2 顶层基线缺失：任何模式都硬拦（全新安装也要 0001_init.sql）
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_HIDE=$HIDE_MIG" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" "      - $HIDE_MIG" && has "$OUT" '顶层基线缺失'; then
    ok "默认模式缺顶层文件：列出名字、拒绝发版"
else
    bad "默认缺顶层文件没拦住（rc=${RC}）：$(tail -5 "$OUT" | tr '\n' ' ')"
fi
if has "$OUT" '上传 assets'; then bad "默认缺顶层仍进了上传步骤"; else ok "默认缺顶层在上传前退出"; fi
if has "$OUT" 'rsync -av backend/migrations/' && has "$OUT" './server migrate'; then
    ok "给出 rsync（含 history）+ 迁移修复命令"
else
    bad "修复命令不全"
fi
if has "$OUT" '--exclude=history/'; then bad "修复命令仍排除 history/"; else ok "修复命令不再排除 history/"; fi
# 盯住探针真实目录行：被 .sql 文件名污染会让修复命令指错地方。
if has "$OUT" "rsync -av backend/migrations/ fake@127.0.0.1:${MIG_SRC}/"; then
    ok "修复命令用探针回传的真实目录（没被 .sql 文件名污染）"
else
    bad "迁移目录回传契约漂移：修复命令里的路径不对"
fi
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_HIDE=$HIDE_MIG" "$DEPLOY" -n --no-verify --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" "      - $HIDE_MIG"; then
    ok "--fresh-install 也不放过顶层基线缺失"
else
    bad "--fresh-install 放过了顶层缺失（rc=${RC}）"
fi

# 7.2b 真事故形态：顶层齐、history 缺 0066。默认必须拒发。
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_DIR=$ROOT/partial-history-only" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" "      - $HIDE_HIST_MIG" && has "$OUT" 'history 缺 1'; then
    ok "默认模式 history 缺 ${HIDE_HIST_MIG}：报出文件名并拒绝发版"
else
    bad "默认缺 0066 没拦住（rc=${RC}）：$(tail -6 "$OUT" | tr '\n' ' ')"
fi
if has "$OUT" 'migrations 清单一致'; then
    bad "缺 0066 却仍打印「清单一致」——正是发版日志里的假绿"
else
    ok "缺 0066 时不再打印「清单一致」"
fi
if has "$OUT" '升级发版绝不缺 history/' && has "$OUT" '上传 assets'; then
    bad "缺 0066 仍进了上传步骤"
else
    ok "缺 0066 在上传前拒绝，且提示升级发版不得缺 history/"
fi

# 7.2c 全新安装才放行 history/：同一份残缺目录，加 --fresh-install 后应通过
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_DIR=$ROOT/partial-history-only" "$DEPLOY" -n --no-verify --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" "      - $HIDE_HIST_MIG" && has "$OUT" '全新安装模式放行，继续发版'; then
    ok "--fresh-install 下 history 缺 0066 只告警放行"
else
    bad "--fresh-install 没放行 history 缺文件（rc=${RC}）：$(tail -6 "$OUT" | tr '\n' ' ')"
fi
reset_probe
"${COMMON[@]}" "DEPLOY_FRESH_INSTALL=1" "FAKE_MIGRATIONS_DIR=$ROOT/partial-history-only" \
    "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '全新安装模式'; then
    ok "DEPLOY_FRESH_INSTALL=1 等同 --fresh-install（CI / 无人值守用）"
else
    bad "环境变量形式的全新安装开关没生效（rc=${RC}）"
fi

# 7.2d history 整目录缺失：默认拒发，fresh 放行
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_DIR=$ROOT/no-history-migrations" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" "      - $HIDE_HIST_MIG" && has "$OUT" "history 缺 ${HIST_COUNT}"; then
    ok "默认模式 history 整目录缺失：报出 ${HIST_COUNT} 个缺文件并拒绝"
else
    bad "history 整目录缺失没拦住（rc=${RC}）：$(tail -6 "$OUT" | tr '\n' ' ')"
fi
if has "$OUT" 'migrations 清单一致'; then bad "history 整目录缺失仍报「清单一致」"; else ok "history 整目录缺失不再假绿"; fi
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_DIR=$ROOT/no-history-migrations" "$DEPLOY" -n --no-verify --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '全新安装模式放行，继续发版'; then
    ok "--fresh-install 下 history 整目录缺失放行"
else
    bad "--fresh-install 未放行 history 整目录缺失（rc=${RC}）"
fi

# 7.2e 本地量尺残缺：空集比空集不能假绿；fresh 下本地无 history 是合法的
reset_probe
"${COMMON[@]}" "DEPLOY_LOCAL_MIGRATIONS_DIR=$ROOT/local-no-history" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '清单不完整' && has "$OUT" '迁移清单无法校验，拒绝发版'; then
    ok "默认模式本地 history 残缺：拒绝，不拿空清单假比对"
else
    bad "本地量尺残缺被放过（rc=${RC}）"
fi
reset_probe
"${COMMON[@]}" "DEPLOY_LOCAL_MIGRATIONS_DIR=$ROOT/local-no-history" "$DEPLOY" -n --no-verify --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '本地无 history/ 清单，只校验顶层基线'; then
    ok "--fresh-install 下本地无 history 合法，只校验顶层"
else
    bad "--fresh-install 下本地无 history 被误拦（rc=${RC}）"
fi

# 7.3 整目录缺失：既报清单，也在上传前死
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_DIR_MISSING=1" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '目录不存在' && has "$OUT" "      - $HIDE_MIG" && ! has "$OUT" '上传 assets'; then
    ok "整目录缺失：列出应补齐文件且在上传前拒绝"
else
    bad "整目录缺失处理不对（rc=${RC}）"
fi

# 7.4 远端命令失败：单独告警「无法校验」，不假报整批缺失，且默认拒发
reset_probe
"${COMMON[@]}" "FAKE_MIGRATIONS_UNKNOWN=1" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" '读不到远端迁移目录' && ! has "$OUT" '部署包不完整' \
   && has "$OUT" '迁移清单无法校验，拒绝发版'; then
    ok "远端读不到时单独告警、拒绝发版，不假报整批文件缺失"
else
    bad "远端读不到处理不对（rc=${RC}）"
fi

# 7.5 显式跳过：任何模式都不该拦
reset_probe
"${COMMON[@]}" "DEPLOY_MIGRATIONS_DIR=" "FAKE_MIGRATIONS_HIDE=$HIDE_MIG" \
    "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '已显式跳过'; then
    ok "DEPLOY_MIGRATIONS_DIR= 显式跳过，默认模式也不拦"
else
    bad "显式跳过没生效（rc=${RC}）"
fi
reset_probe
"${COMMON[@]}" "DEPLOY_MIGRATIONS_DIR=" "FAKE_MIGRATIONS_HIDE=$HIDE_MIG" \
    "$DEPLOY" -n --no-verify --fresh-install > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" '已显式跳过'; then
    ok "显式跳过在 --fresh-install 下同样生效"
else
    bad "显式跳过在 fresh 下失效（rc=${RC}）"
fi

# 7.6 本地模式：默认从 DEPLOY_PATH 父目录推导，修复命令也换成 cp 而非 rsync
reset_probe
"${COMMON[@]}" "DEPLOY_HOST=" "DEPLOY_PATH=$ROOT/target" "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && has "$OUT" 'migrations 清单一致'; then
    ok "本地模式按父目录推导 migrations/ 并比对一致"
else
    bad "本地模式默认推导不对（rc=${RC}）：$(tail -5 "$OUT" | tr '\n' ' ')"
fi
reset_probe
"${COMMON[@]}" "DEPLOY_HOST=" "DEPLOY_PATH=$ROOT/target" "DEPLOY_MIGRATIONS_DIR=$ROOT/partial-migrations" \
    "$DEPLOY" -n --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -ne 0 ] && has "$OUT" "      - $HIDE_MIG" && has "$OUT" 'mkdir -p ' \
   && has "$OUT" 'cp -a backend/migrations/.' && ! has "$OUT" '--exclude=history/'; then
    ok "本地模式缺文件给出本地修复命令（先建目录，cp -a 整目录含 history）"
else
    bad "本地模式缺文件提示不对（rc=${RC}）：$(tail -6 "$OUT" | tr '\n' ' ')"
fi

# 8. tar 分支换壳必须保留 theme-previews/assets/ 子目录
#    2026-12-27 正式站实时变体预览裂图根因：--exclude='./assets' 把深层同名目录也排掉了。
mkdir -p "$ROOT/dist/theme-previews/assets" "$ROOT/local-tar-target"
# 按 manifest 造 44×2 个 0 字节占位，过「预览图齐全」前置检查（本用例只验打包范围）
for cid in $(grep -oE '"[a-z0-9-]+--[a-z0-9-]+"' \
    "$SCRIPTS/../frontend/src/assets/theme-previews/manifest.json" | tr -d '"' | sort -u); do
    : > "$ROOT/dist/theme-previews/$cid.png"
    : > "$ROOT/dist/theme-previews/$cid.thumb.png"
done
printf 'PREVIEW' > "$ROOT/dist/theme-previews/assets/cover.jpg"
printf '<script src="/assets/index-abc.js"></script>\n' > "$ROOT/dist/index.html"
"${COMMON[@]}" DEPLOY_HOST= DEPLOY_PATH="$ROOT/local-tar-target" \
    DEPLOY_URL= DEPLOY_MIGRATIONS_DIR= "$DEPLOY" --no-verify > "$OUT" 2>&1
RC=$?
if [ "$RC" -eq 0 ] && [ -f "$ROOT/local-tar-target/theme-previews/assets/cover.jpg" ] \
   && [ -f "$ROOT/local-tar-target/assets/index-abc.js" ] \
   && cmp -s "$ROOT/dist/index.html" "$ROOT/local-tar-target/index.html"; then
    ok "tar 分支换壳保留 theme-previews/assets 子目录，顶层 assets 也齐全"
else
    bad "tar 分支漏传 theme-previews/assets（rc=${RC}）：$(tail -6 "$OUT" | tr '\n' ' ')"
fi

# ─────────────────────────────────────────────────────────────
echo
echo "结果：PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
    echo "── 最后一次假 ssh 调用现场（诊断用）──"
    sed -n '1,8p' "$FAKE_SSH_LOG" 2>/dev/null || true
    exit 1
fi
