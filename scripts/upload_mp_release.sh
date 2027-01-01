#!/usr/bin/env bash
#
# 上传小程序体验版到微信（经后台 releases/upload 接口，静默超时自动重试）。
#
# 为什么有本脚本：之前每次发体验版都要临时 ssh 手敲「读 runtime.env / 查 admins 表
# 签一张短时管理员令牌 → 探活 → 调上传接口 → 盯着 miniprogram-ci 4 分钟静默超时重传
# → 清理 /tmp 令牌文件」，临时脚本每次重写一遍，还出过 `rm -f /tmp/wc-upload-*`
# 把令牌文件一起删掉导致 401 的坑。现在签发 / 探活 / 重试 / 输出全收进这里：
#   - 令牌只在本次 ssh 连接的内存里生成，不落服务器磁盘，没有清理负担；
#   - 上传超时（miniprogram-ci 未返回结果）自动重签令牌重试，最多 --tries 次；
#   - 非超时类失败（未登录 / 无权限 / 版本号不合法）立即停止，不白等。
#
# 前置（脚本只负责上传，不替你做这些）：
#   1. 功能提交后执行 bash scripts/stamp_mp_version.sh（BUILD_HASH 打好）；
#   2. python3 scripts/build_mp_package.py --all && PROFILES=platform,langhui ./scripts/sync_mp_packages.sh
#      已把新代码同步到服务器——否则上传上去的还是旧包。
#
# 用法：
#   scripts/upload_mp_release.sh --version 1.0.126
#   scripts/upload_mp_release.sh --version 1.0.126 --desc "第二百零二轮：看板下钻线索列表"
#   scripts/upload_mp_release.sh --version 1.0.126 --cid 101,0 --tries 3
#   scripts/upload_mp_release.sh --version 1.0.126 --dry-run
#
# 选项：
#   --version V   必填，体验版版本号（如 1.0.126）
#   --desc D      可选，版本描述；缺省「体验版 V」，并自动补 BUILD_HASH=<当前 HEAD 短 hash>
#   --cid LIST    可选，企业 companyId 逗号分隔，默认 101,0（朗汇独立版 + 平台版）
#   --tries N     可选，单企业最多尝试次数（仅静默超时重试），默认 3
#   --dry-run     只打印计划，不连服务器
#   -h, --help    显示本帮助
#
# 环境变量：
#   DEPLOY_HOST   默认 root@123.56.154.49
#   SSH_OPTS      追加 ssh 参数（如 -o BatchMode=yes）
#   WECARD_SITE   远端站点根，默认 /www/wwwroot/wecard.ziyuanxingqiu.cn
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_HOST=${DEPLOY_HOST:-root@123.56.154.49}
SSH_OPTS=${SSH_OPTS:-}
WECARD_SITE=${WECARD_SITE:-/www/wwwroot/wecard.ziyuanxingqiu.cn}

VERSION=""
DESC=""
CIDS="101,0"
TRIES="3"
DRY_RUN=0

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
die()  { printf '\033[31m[ upload ] %s\033[0m\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,38p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version 需要参数"; VERSION="$2"; shift 2 ;;
    --desc)    [ $# -ge 2 ] || die "--desc 需要参数";    DESC="$2";    shift 2 ;;
    --cid)     [ $# -ge 2 ] || die "--cid 需要参数";     CIDS="$2";    shift 2 ;;
    --tries)   [ $# -ge 2 ] || die "--tries 需要参数";   TRIES="$2";   shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：${1}（用 --help 看用法）" ;;
  esac
done

[ -n "$VERSION" ] || die "缺少 --version（例：--version 1.0.126）"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "版本号格式应形如 1.0.126，收到：${VERSION}"
[[ "$CIDS" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "--cid 应为逗号分隔的数字（如 101,0），收到：${CIDS}"
[[ "$TRIES" =~ ^[1-9][0-9]?$ ]] || die "--tries 应为 1-99 的整数，收到：${TRIES}"

HASH="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo dev)"
if [ -z "$DESC" ]; then
  DESC="体验版 ${VERSION}"
fi
case "$DESC" in
  *BUILD_HASH=*) : ;;
  *) DESC="${DESC} BUILD_HASH=${HASH}" ;;
esac

if [ "$DRY_RUN" = "1" ]; then
  say "[ dry-run ] 将上传体验版（不连服务器）"
  echo "  主机：$DEPLOY_HOST"
  echo "  远端站点：$WECARD_SITE"
  echo "  企业 companyId：$CIDS"
  echo "  版本号：$VERSION"
  echo "  版本描述：$DESC"
  echo "  单企业最多尝试：$TRIES 次（仅静默超时重试）"
  echo "  接口：POST http://127.0.0.1:8081/api/admin/companies/<cid>/releases/upload"
  exit 0
fi

say "[ upload ] 上传体验版 ${VERSION} → companyId=${CIDS}（描述：${DESC}）"

# 上传前核对（第二百零八轮补最后一道防线）：远端每个 profile 的代码包必须与
# 本地源码同一版（BUILD_HASH 整行一致）。sync 有两道核对，但人工绕过 sync 直接
# 上传、或 sync 之后本地又改了代码的场景抓不住——1.0.130 的教训是「上传的包
# 与描述不符」，这道核对保证上传那一刻包仍然是刚 build 的版本。
LOCAL_BI=$(grep "export const BUILD_HASH" "$ROOT/miniprogram/utils/buildInfo.ts" 2>/dev/null | tail -1)
[ -n "$LOCAL_BI" ] || die "源码 miniprogram/utils/buildInfo.ts 缺少 BUILD_HASH（没盖章？跑 bash scripts/stamp_mp_version.sh）"
REMOTE_BIS=$(ssh -o ConnectTimeout=15 $SSH_OPTS "$DEPLOY_HOST" \
  "grep -H 'export const BUILD_HASH' $WECARD_SITE/miniprogram/*/utils/buildInfo.ts 2>/dev/null" || true)
[ -n "$REMOTE_BIS" ] || die "远端 $WECARD_SITE/miniprogram/ 下没有任何 buildInfo.ts（还没 sync 过？先跑 build_mp_package.py --all + sync_mp_packages.sh）"
STALE=""
while IFS= read -r line; do
  p=$(printf '%s' "$line" | sed -E "s|$WECARD_SITE/miniprogram/([^/]+)/utils/buildInfo.ts:.*|\1|")
  case "$p" in
    *.bak-*|*.bak) echo "[ upload ] - ${p}：历史备份目录，跳过核对"; continue ;;
  esac
  bi=$(printf '%s' "$line" | cut -d: -f2-)
  if [ "$bi" = "$LOCAL_BI" ]; then
    echo "[ upload ] ✓ ${p}：buildInfo ${bi#export const }"
  else
    STALE="$STALE $p"
    echo "[ upload ] ✗ ${p}：远端 buildInfo 与源码不一致（远端=${bi#export const } 源码=${LOCAL_BI#export const }）"
  fi
done <<EOF
$REMOTE_BIS
EOF
[ -z "$STALE" ] || die "远端代码包是旧版（${STALE} ）——先 python3 scripts/build_mp_package.py --all && PROFILES=platform,langhui ./scripts/sync_mp_packages.sh 再上传"

DESC_B64="$(printf '%s' "$DESC" | base64 | tr -d '\n')"
REMOTE_ENV="${WECARD_SITE}/backend/data/runtime.env"

# 远端全部逻辑走 python3（标准库 urllib，不依赖 curl）并直接经 stdin 传入，
# 不在服务器落任何临时脚本 / 令牌文件；输出逐行 flush，ssh 端实时可见进度。
# ssh 保活：单次上传要等后台 4 分钟，期间连接上没有字节；没有保活时一旦中途断线，
# 本地 ssh 会挂在半开连接上白等（远端脚本已死也不会收到通知）。30s 探活 4 次即断开。
# shellcheck disable=SC2086
ssh -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=4 $SSH_OPTS "$DEPLOY_HOST" \
  "WECARD_ENV='$REMOTE_ENV' python3 - '$CIDS' '$VERSION' '$DESC_B64' '$TRIES'" <<'PY'
# -*- coding: utf-8 -*-
import base64, hashlib, hmac, json, os, re, subprocess, sys, time, uuid
import urllib.error
import urllib.request

CIDS = [int(x) for x in sys.argv[1].split(',') if x.strip() != '']
VERSION = sys.argv[2]
DESC = base64.b64decode(sys.argv[3]).decode('utf-8')
TRIES = int(sys.argv[4])
API = os.environ.get('WECARD_API', 'http://127.0.0.1:8081')
ENV_FILE = os.environ.get('WECARD_ENV', '/www/wwwroot/wecard.ziyuanxingqiu.cn/backend/data/runtime.env')

kv = {}
with open(ENV_FILE, 'r') as f:
    for line in f:
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        k, v = line.split('=', 1)
        kv[k.strip()] = v.strip().strip('"').strip("'")
jwt_key = kv['JWT_KEY'].encode('utf-8')
m = re.match(r'^([^:]+):([^@]+)@tcp\(([^)]+)\)/([^?]+)', kv['DB_DSN'])
if not m:
    raise SystemExit('[ upload ] DB_DSN 格式不符合预期，无法定位管理员表')
user, password, hostport, dbname = m.group(1), m.group(2), m.group(3), m.group(4)
host, port = hostport.split(':') if ':' in hostport else (hostport, '3306')
env = os.environ.copy()
env['MYSQL_PWD'] = password
out = subprocess.check_output(
    ['mysql', '-u', user, '-h', host, '-P', port, '-N', '-B', dbname,
     '-e', 'SELECT id, company_id, token_version FROM admins WHERE id=1'],
    universal_newlines=True, env=env).strip()
if not out:
    raise SystemExit('[ upload ] admins 表里找不到 id=1 的平台管理员，无法签发上传令牌')
admin_id, company_id, token_version = [int(x) for x in out.split('\t')[:3]]


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=')


def sign():
    """每次签发一张 15 分钟有效的短时管理员 access 令牌（内存里，不落盘）。"""
    now = int(time.time())
    header = b64(json.dumps({'alg': 'HS256', 'typ': 'JWT'}, separators=(',', ':')).encode('utf-8'))
    payload = b64(json.dumps({
        'staffId': admin_id, 'role': 'admin', 'companyId': company_id,
        'jti': uuid.uuid4().hex, 'sid': uuid.uuid4().hex, 'typ': 'access',
        'vid': token_version, 'iat': now, 'exp': now + 900,
    }, separators=(',', ':')).encode('utf-8'))
    signing_input = header + b'.' + payload
    sig = b64(hmac.new(jwt_key, signing_input, hashlib.sha256).digest())
    return (signing_input + b'.' + sig).decode('ascii')


def call(method, path, body=None, timeout=60):
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(
        API + path, data=data, method=method,
        headers={'Authorization': 'Bearer ' + sign(), 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try:
            return json.loads(raw)
        except Exception:
            return {'code': e.code, 'msg': raw[:200]}
    except Exception as e:  # 连接失败 / 读超时
        return {'code': -1, 'msg': '请求异常：%s' % e}


failed = []
for cid in CIDS:
    r = call('GET', '/api/admin/companies/%d/releases/upload-readiness' % cid, timeout=30)
    ready = isinstance(r, dict) and r.get('code') == 0 and (r.get('data') or {}).get('ready') is True
    if not ready:
        print('[%d] ✗ 上传通道未就绪：%s' % (cid, json.dumps(r, ensure_ascii=False)), flush=True)
        failed.append(cid)
        continue
    print('[%d] 上传通道就绪（ready=true）' % cid, flush=True)
    ok = False
    for attempt in range(1, TRIES + 1):
        print('[%d] 第 %d/%d 次上传 %s（后台最多等 4 分钟）…' % (cid, attempt, TRIES, VERSION), flush=True)
        t0 = time.time()
        r = call('POST', '/api/admin/companies/%d/releases/upload' % cid,
                 {'userVersion': VERSION, 'userDesc': DESC}, timeout=420)
        cost = int(time.time() - t0)
        if isinstance(r, dict) and r.get('code') == 0:
            d = r.get('data') or {}
            print('[%d] ✓ 成功（%ds）：version=%s id=%s status=%s/%s source=%s appId=%s' % (
                cid, cost, d.get('userVersion'), d.get('id'), d.get('status'),
                d.get('statusName'), d.get('source'), d.get('appId')), flush=True)
            ok = True
            break
        msg = r.get('msg') if isinstance(r, dict) else str(r)
        msg = msg or '未知错误'
        print('[%d] 第 %d 次失败（%ds）：%s' % (cid, attempt, cost, msg), flush=True)
        retryable = ('超时' in msg) or ('timeout' in msg.lower())
        if not retryable:
            break
        if attempt < TRIES:
            print('[%d] miniprogram-ci 静默超时，重新签发令牌后重试…' % cid, flush=True)
            time.sleep(2)
    if not ok:
        failed.append(cid)

if failed:
    print('上传失败的企业：%s' % ','.join(str(x) for x in failed), flush=True)
    sys.exit(1)
print('全部上传成功。', flush=True)
PY
