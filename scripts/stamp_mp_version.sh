#!/usr/bin/env bash
# 上传小程序体验版 / 正式版前盖章：把当前 git 短 hash 与日期写入
# miniprogram/utils/buildInfo.ts，供「我的」页长按诊断弹窗显示前端包版本。
#
# 为什么需要手动盖章：本项目小程序是原生 TS 源码直传、没有编译注入步骤，
# 运行时拿不到 git hash（wx.getAccountInfoSync 只给 envVersion / appId）。
# 所以上传前跑一次本脚本，把版本烙进源码，上传后就能一眼判断真机跑的是不是最新包。
#
# 用法：bash scripts/stamp_mp_version.sh
# 幂等：重复执行同一 commit 结果一致；工作区有未提交改动时会警告（盖章的是 HEAD）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FILE="$ROOT/miniprogram/utils/buildInfo.ts"

HASH="$(git -C "$ROOT" rev-parse --short HEAD)"
DATE="$(date '+%Y-%m-%d')"

if [ -n "$(git -C "$ROOT" status --porcelain)" ]; then
  echo "[ stamp ] 警告：工作区有未提交改动，盖章的是 HEAD=${HASH}，不含这些改动。" >&2
fi

python3 - "$FILE" "$HASH" "$DATE" <<'PY'
import re, sys
from pathlib import Path
path, hash_, date_ = sys.argv[1], sys.argv[2], sys.argv[3]
p = Path(path)
s = p.read_text()
s, n1 = re.subn(r"(export const BUILD_HASH = ')[^']*(')", rf"\g<1>{hash_}\g<2>", s)
s, n2 = re.subn(r"(export const BUILD_TIME = ')[^']*(')", rf"\g<1>{date_}\g<2>", s)
assert n1 == 1 and n2 == 1, f'buildInfo.ts 锚点异常：hash={n1} time={n2}'
p.write_text(s)
PY

echo "[ stamp ] 已盖章：BUILD_HASH=$HASH BUILD_TIME=$DATE"
echo "[ stamp ] 现在可在微信开发者工具上传，上传后到「我的」页长按底部版本号核对。"
