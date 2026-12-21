#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# 正式站 wecard 备份：直连阿里云 RDS 的 MySQL 8.0（本机无 wecard 库，
# 宝塔内置「备份数据库」任务只能备本机 MySQL，覆盖不到本库，故此脚本独立承担）。
#
# 产物（落在 BACKUP_DIR，命名遵循 scripts/alert_check.sh 的 R3 识别规则）：
#   wecard-<STAMP>.sql.gz         数据库逻辑备份（mysqldump，单事务快照）
#   uploads-<STAMP>.tar.gz        上传文件（头图/案例图/海报素材）
#   secrets-<STAMP>.tar.gz.enc    运行时密钥（AES-256 加密，口令来自 BACKUP_ENC_KEY）
#
# 为什么三件套都要：只备库，恢复后图片全 404、PII 密文解不开。
# 密钥包口令由运维另行保管（见下方 KEY_FILE），不落库、不进版本库。
#
# 用法（一般由宝塔「计划任务 → shell 脚本」每天定时调用）：
#   /bin/bash scripts/backup_wecard.sh
#
# 环境变量（均有默认值，可在宝塔任务 sBody 里 export 覆盖）：
#   BACKUP_DIR      备份目录，默认 /www/backup/wecard
#   KEEP_DAYS       保留天数，默认 7
#   RUNTIME_ENV     运行配置文件，默认 <站点>/backend/data/runtime.env（含 DB_DSN 与密钥）
#   UPLOAD_DIR      上传目录，默认 <站点>/backend/uploads
#   KEY_FILE        密钥包口令文件，默认 /root/.wecard_backup_key（权限 600）
#   BACKUP_ENC_KEY  直接给定口令（优先于 KEY_FILE）；两者皆空则跳过密钥包并告警
#
# 依赖：mysql / mysqldump / gzip / tar / openssl（服务器上均已安装）。
# 恢复：数据库用 mysql 导入 .sql.gz；密钥包用 openssl enc -d 解密后覆盖 runtime.env。
# ─────────────────────────────────────────────────────────────
set -euo pipefail

SITE_DIR="${SITE_DIR:-/www/wwwroot/wecard.ziyuanxingqiu.cn}"
RUNTIME_ENV="${RUNTIME_ENV:-$SITE_DIR/backend/data/runtime.env}"
UPLOAD_DIR="${UPLOAD_DIR:-$SITE_DIR/backend/uploads}"
BACKUP_DIR="${BACKUP_DIR:-/www/backup/wecard}"
KEEP_DAYS="${KEEP_DAYS:-7}"
KEY_FILE="${KEY_FILE:-/root/.wecard_backup_key}"
BACKUP_ENC_KEY="${BACKUP_ENC_KEY:-}"

log() { echo "[backup-wecard] $(date '+%F %T') $*"; }
die() { echo "[backup-wecard] $(date '+%F %T') ERROR: $*" >&2; exit 1; }

for c in mysql mysqldump gzip tar openssl; do
  command -v "$c" >/dev/null 2>&1 || die "缺少命令 $c"
done
[ -r "$RUNTIME_ENV" ] || die "读不到 $RUNTIME_ENV"

# ── 解析 DB_DSN（Go DSN 形态：user:pass@tcp(host:port)/dbname?params）──
DSN_LINE="$(grep -E '^DB_DSN=' "$RUNTIME_ENV" | head -1 || true)"
DSN="${DSN_LINE#DB_DSN=}"
[ -n "$DSN" ] || die "$RUNTIME_ENV 中没有 DB_DSN"

DB_USER="${DSN%%:*}"
REST="${DSN#*:}"
DB_PASS="${REST%%@*}"
HOSTPORT="$(printf '%s' "$REST" | sed -n 's/.*@tcp(\([^)]*\)).*/\1/p')"
DB_HOST="${HOSTPORT%:*}"
DB_PORT="${HOSTPORT##*:}"
DB_NAME="$(printf '%s' "$DSN" | sed -n 's#.*)/\([^?]*\).*#\1#p')"
[ -n "$DB_USER" ] && [ -n "$DB_PASS" ] && [ -n "$DB_HOST" ] && [ -n "$DB_NAME" ] \
  || die "DB_DSN 解析不完整（user/pass/host/db 有空）"
[ -n "$DB_PORT" ] || DB_PORT=3306

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
DB_OUT="$BACKUP_DIR/wecard-${STAMP}.sql.gz"
UP_OUT="$BACKUP_DIR/uploads-${STAMP}.tar.gz"
SEC_OUT="$BACKUP_DIR/secrets-${STAMP}.tar.gz.enc"
PRODUCED=()

cleanup() {
  # 任一步失败，删掉本次已产出的全部产物，避免留下「新鲜但缺件」的备份骗过告警
  for f in "${PRODUCED[@]:-}"; do
    [ -n "$f" ] && rm -f "$f"
  done
}
trap 'cleanup' ERR

# ── 1. 数据库：直连 RDS 逻辑备份 ──
# --no-tablespaces：RDS 用户无 PROCESS 权限时必需
# --single-transaction --quick：InnoDB 一致性快照，不锁表、不撑爆内存
log "dumping ${DB_NAME}@${DB_HOST}:${DB_PORT} -> ${DB_OUT}"
MYSQL_PWD="$DB_PASS" mysqldump -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" \
  --single-transaction --quick --no-tablespaces --routines --events \
  --default-character-set=utf8mb4 "$DB_NAME" 2>/dev/null | gzip > "$DB_OUT"
[ -s "$DB_OUT" ] || die "数据库备份为空"
PRODUCED+=("$DB_OUT")
log "OK -> $DB_OUT ($(du -h "$DB_OUT" | cut -f1))"

# ── 2. 上传文件 ──
if [ -d "$UPLOAD_DIR" ]; then
  log "packing $UPLOAD_DIR -> $UP_OUT"
  tar -czf "$UP_OUT" -C "$UPLOAD_DIR" . 2>/dev/null
  [ -s "$UP_OUT" ] || die "上传文件备份为空"
  PRODUCED+=("$UP_OUT")
  log "OK -> $UP_OUT ($(du -h "$UP_OUT" | cut -f1))"
else
  echo "[backup-wecard] 上传目录不存在，跳过：$UPLOAD_DIR" >&2
fi

# ── 3. 运行时密钥（PII_ENC_KEY / JWT_KEY）加密打包 ──
# 口令优先取环境变量，其次读口令文件；两者皆空则显式跳过（告警侧 secrets 规则会兜底提醒）
if [ -z "$BACKUP_ENC_KEY" ] && [ -r "$KEY_FILE" ]; then
  BACKUP_ENC_KEY="$(head -1 "$KEY_FILE")"
fi
if [ -n "$BACKUP_ENC_KEY" ]; then
  log "packing runtime secrets -> $SEC_OUT"
  export BACKUP_ENC_KEY
  tar -czO -C "$(dirname "$RUNTIME_ENV")" "$(basename "$RUNTIME_ENV")" \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
        -pass env:BACKUP_ENC_KEY -out "$SEC_OUT" 2>/dev/null
  [ -s "$SEC_OUT" ] || die "密钥包为空"
  PRODUCED+=("$SEC_OUT")
  # 自检：用同一口令能解开并列出成员
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENC_KEY \
    -in "$SEC_OUT" 2>/dev/null | tar -tz >/dev/null 2>&1 \
    || die "密钥包自检失败（口令或参数有误）"
  log "OK -> $SEC_OUT ($(du -h "$SEC_OUT" | cut -f1))"
else
  echo "[backup-wecard] 未配置 BACKUP_ENC_KEY / $KEY_FILE，跳过密钥包（PII 密文将无法恢复！请尽快配置）" >&2
fi

# ── 4. 轮转：只删本脚本产物的三种命名，不碰宝塔内置备份 ──
find "$BACKUP_DIR" -maxdepth 1 -name 'wecard-*.sql.gz'   -type f -mtime +"$KEEP_DAYS" -print -delete 2>/dev/null || true
find "$BACKUP_DIR" -maxdepth 1 -name 'uploads-*.tar.gz'  -type f -mtime +"$KEEP_DAYS" -print -delete 2>/dev/null || true
find "$BACKUP_DIR" -maxdepth 1 -name 'secrets-*.tar.gz.enc' -type f -mtime +"$KEEP_DAYS" -print -delete 2>/dev/null || true

trap - ERR
log "done（keep ${KEEP_DAYS} 天）"
