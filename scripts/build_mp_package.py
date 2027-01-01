#!/usr/bin/env python3
"""从唯一真源码生成小程序产物：代码共享，配置按 profile 注入。

为什么要它
----------
企业自有小程序与平台级小程序的**代码完全一样**，差异只有六个编译期配置点：
  - project.config.json 的 appid / projectname（微信强制，运行时改不了）
  - app.json 的 window.navigationBarTitleText（首帧品牌）
  - app.json 的 entryPagePath（首屏落点：平台包进门户 portal，企业包进企业门户页 company-card）
  - utils/sourceConfig.ts 的 SOURCE_COMPANY_ID（租户锁定值）
  - utils/brand.ts 的 CONFIGURED_APP_NAME（app.json 标题的运行时镜像）
  - utils/config.ts 的 DEFAULT_BASE_URL（接口基址：测试站包注入 weichuan、正式包注入 wecard）

为什么 entryPagePath 也要按包注入：平台包 companyId=0 裸启动不传租户，后端会落缺省
租户（正式站 101=朗汇），访客直接看到朗汇的内容——对「一个平台服务多家企业」是错的。
平台包首屏改落门户页，让访客自己选企业或扫码；企业包首屏是企业门户页
（pages/company-card，0114 语义收口：原先是名片墙 pages/team/team，现在名片墙已降级
为员工内部页，只从「我的 → 团队成员」进入）。
这里让 `miniprogram/` 成为唯一真源码（去客户化模板），客户差异只写在
`config/mp-profiles.json`，构建时注入到输出目录。生成器同时守门：
  - 真源码不得出现客户名 / 客户 AppID（防止有人直接改真源码）
    · 唯一例外：project.config.json 的 AppID 允许取 config/mp-devtools.json
      里的本地开发者工具预览 AppID——真源码直接在微信开发者工具里打开时，
      app.json 里的插件（provider=wxa75efa648b60994b）要求合法 AppID，
      用 touristappid 会报「AppID 不合法」。它只是本地预览值，产物注入时
      会被 profile 的 AppID 覆盖，不参与上传。
  - 平台 profile 必须 companyId=0，企业 profile 必须 >0 且配 AppID
  - 平台 profile 首屏必须进门户（entryPagePath=pages/portal/portal），企业 profile
    必须进企业门户页（pages/company-card/company-card）——反过来会让企业客户看到
    门户选企业页，或让平台访客直接落缺省租户（又是「怎么每次都是朗汇」）；
    企业包也不能落名片墙（pages/team/team 已降级为员工内部页，匿名进去会被送回门户）
  - 每个 profile 必须配 baseUrl（https 公网域名；禁止明文 http / 内网 / 回环），
    否则测试站包会连正式站、触发微信「url not in domain list」——多站串号
  - 所有产物的代码文件逐字节一致（只有六个配置点允许不同）

用法
----
    python3 scripts/build_mp_package.py --list
    python3 scripts/build_mp_package.py --profile langhui
    python3 scripts/build_mp_package.py --all
    python3 scripts/build_mp_package.py --check      # CI / preflight：不落盘，全套校验
    python3 scripts/build_mp_package.py --selftest   # 自检：坏 profile 必须判红
"""
import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SOURCE = ROOT / "miniprogram"
PROFILES_FILE = ROOT / "config" / "mp-profiles.json"
DEVTOOLS_FILE = ROOT / "config" / "mp-devtools.json"
OUTPUTS = ROOT / "outputs"

# 只有这五个文件允许因 profile 不同而不同；其余代码文件必须与真源码逐字节一致。
# entryPagePath 与标题同在 app.json 里，不额外增加文件数。
CONFIG_FILES = {
    "app.json",
    "project.config.json",
    "utils/sourceConfig.ts",
    "utils/brand.ts",
    "utils/config.ts",
}
# 首屏落点白名单：平台包进门户企业列表，企业包进企业门户页。写死两个值，不让它变成任意字符串。
PORTAL_ENTRY = "pages/portal/portal"
COMPANY_ENTRY = "pages/company-card/company-card"
ENTRY_PAGES = {PORTAL_ENTRY, COMPANY_ENTRY}
EXCLUDE_DIRS = {"tests", "node_modules", "__pycache__"}
# README.md 等说明文档不属于小程序运行包，也不该进产物（还会触发沙箱敏感读拦截）。
EXCLUDE_NAMES = {".DS_Store", "README.md"}
CODE_EXTS = {".ts", ".js", ".json", ".wxml", ".wxss"}

APPID_RE = re.compile(r"^wx[0-9a-f]{16}$")
SOURCE_CONST_RE = re.compile(r"(export const SOURCE_COMPANY_ID\s*=\s*)(\d+)")
BRAND_CONST_RE = re.compile(r"^(export const CONFIGURED_APP_NAME = )(['\"])(.*?)\2[ \t]*$", re.M)
BASE_URL_CONST_RE = re.compile(r"^(export const DEFAULT_BASE_URL = )(['\"])(.*?)\2[ \t]*$", re.M)
PLACEHOLDER_APPID = "touristappid"
# 公网 https 域名，允许带端口；禁止明文 http / 内网 / 回环（与 preflight 第 3 节、config.spec 守门口径一致）
BASE_URL_RE = re.compile(r"^https://[A-Za-z0-9][A-Za-z0-9.-]*(?::\d{2,5})?(?:/.*)?$")
PRIVATE_HOST_RE = re.compile(
    r"https://(?:127\.|localhost(?:[:0-9])?|192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)",
    re.IGNORECASE,
)


class BuildError(Exception):
    """配置非法 / 真源码被客户化 / 产物与真源码漂移，均视为失败。"""


def load_profiles(path: Path = PROFILES_FILE) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise BuildError(f"读 profile 失败：{exc}") from exc
    except ValueError as exc:
        raise BuildError(f"profile 不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict) or not data:
        raise BuildError("profile 必须是非空对象")
    return data


def validate_profile(key: str, raw: dict, profiles: dict) -> dict:
    if not isinstance(raw, dict):
        raise BuildError(f"profile {key} 必须是对象")
    name = str(raw.get("name", "")).strip()
    if not name or "\n" in name or "\r" in name:
        raise BuildError(f"profile {key} 的 name 不能为空或含换行")
    cid = raw.get("companyId")
    if isinstance(cid, bool) or not isinstance(cid, int) or cid < 0:
        raise BuildError(f"profile {key} 的 companyId 必须是非负整数")
    if key == "platform" and cid != 0:
        raise BuildError(f"平台 profile 的 companyId 必须是 0（当前 {cid}）：非 0 会锁死单企业")
    if key != "platform" and cid <= 0:
        raise BuildError(f"企业 profile {key} 的 companyId 必须 > 0（当前 {cid}）")
    appid = str(raw.get("appid", "")).strip()
    if key != "platform" and not appid:
        raise BuildError(f"企业 profile {key} 必须配 AppID，否则上传 / 小程序码都会打错账号")
    if appid and not APPID_RE.fullmatch(appid):
        raise BuildError(f"profile {key} 的 AppID 格式不对：{appid}（应为 wx + 16 位小写十六进制）")
    for other_key, other in profiles.items():
        if other_key != key and str(other.get("appid", "")).strip() == appid and appid:
            raise BuildError(f"AppID {appid} 在 {key} 与 {other_key} 重复")
    projectname = str(raw.get("projectname", "")).strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]+", projectname):
        raise BuildError(f"profile {key} 的 projectname 只能含字母 / 数字 / 下划线 / 连字符")
    base_url = str(raw.get("baseUrl", "")).strip().rstrip("/")
    if not base_url:
        raise BuildError(
            f"profile {key} 缺 baseUrl：多站部署必须按包钉死接口基址，"
            "否则测试站包连正式站、触发微信 url not in domain list"
        )
    if not BASE_URL_RE.fullmatch(base_url):
        raise BuildError(f"profile {key} 的 baseUrl 必须是 https 公网域名：{base_url}")
    if PRIVATE_HOST_RE.search(base_url):
        raise BuildError(f"profile {key} 的 baseUrl 不能是内网 / 回环地址：{base_url}")
    entry = str(raw.get("entryPagePath", "")).strip()
    if entry not in ENTRY_PAGES:
        raise BuildError(f"profile {key} 的 entryPagePath 必须是 {PORTAL_ENTRY} 或 {COMPANY_ENTRY} 之一，实际 {entry!r}")
    if key == "platform" and entry != PORTAL_ENTRY:
        raise BuildError(f"平台 profile 的 entryPagePath 必须是 {PORTAL_ENTRY}（进门户选企业），实际 {entry}")
    if key != "platform" and entry != COMPANY_ENTRY:
        raise BuildError(f"企业 profile {key} 的 entryPagePath 必须是 {COMPANY_ENTRY}（进企业门户页），实际 {entry}")
    return {
        "name": name,
        "appid": appid,
        "effectiveAppid": appid or PLACEHOLDER_APPID,
        "companyId": cid,
        "projectname": projectname,
        "baseUrl": base_url,
        "entryPagePath": entry,
    }


def validate_all(profiles: dict) -> dict:
    return {key: validate_profile(key, raw, profiles) for key, raw in profiles.items()}


def devtools_appid() -> str:
    """本地开发者工具直接打开真源码时用的预览 AppID（唯一允许的真源码客户值）。"""
    try:
        data = json.loads(DEVTOOLS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise BuildError(f"读开发者工具预览配置失败：{exc}") from exc
    appid = str(data.get("appid", "")).strip()
    if not APPID_RE.fullmatch(appid):
        raise BuildError(f"开发者工具预览 AppID 格式不对：{appid}")
    return appid


def iter_source_files(root: Path):
    # 只扫代码文件：README 等文档里出现客户名是说明文字，不是源码客户化。
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix not in CODE_EXTS:
            continue
        rel = path.relative_to(root)
        if any(part in EXCLUDE_DIRS or part.startswith(".") for part in rel.parts[:-1]):
            continue
        if path.name in EXCLUDE_NAMES or path.name.startswith("."):
            continue
        yield path, rel.as_posix()


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def code_hashes(root: Path) -> dict:
    return {
        rel: sha256(path)
        for path, rel in iter_source_files(root)
        if rel not in CONFIG_FILES and rel != "manifest.json"
    }


def check_source_baseline(cfg_map: dict) -> None:
    """真源码必须是去客户化模板：平台基线 + 预览 AppID + 无客户名。"""
    source_appid = json.loads((SOURCE / "project.config.json").read_text(encoding="utf-8")).get("appid", "")
    allowed_appids = {PLACEHOLDER_APPID, devtools_appid()}
    if source_appid not in allowed_appids:
        raise BuildError(
            f"真源码 AppID 只能是 {PLACEHOLDER_APPID} 或 config/mp-devtools.json 里的本地预览值，"
            f"实际 {source_appid}（客户 AppID 只能进产物）"
        )
    m = SOURCE_CONST_RE.search((SOURCE / "utils" / "sourceConfig.ts").read_text(encoding="utf-8"))
    if not m or int(m.group(2)) != 0:
        raise BuildError("真源码 SOURCE_COMPANY_ID 应为 0（平台基线，企业 id 由 profile 注入）")
    app_name = json.loads((SOURCE / "app.json").read_text(encoding="utf-8"))["window"]["navigationBarTitleText"]
    for key, cfg in cfg_map.items():
        if key == "platform":
            continue
        for path, _rel in iter_source_files(SOURCE):
            text = path.read_text(encoding="utf-8")
            if cfg["name"] in text:
                raise BuildError(f"真源码 {path.relative_to(SOURCE)} 出现客户名 {cfg['name']}：请只改 profile")
            # project.config.json 的 AppID 已在上面钉死为本地预览值（touristappid / devtools_appid），
            # 测试站 profile 的 AppID 与该预览值相同，扫描时跳过此文件避免误判为客户化；
            # 其余文件出现任何 profile 的客户 AppID 仍判红（与 brand.spec.ts 口径一致）。
            if cfg["appid"] and path.name != "project.config.json" and cfg["appid"] in text:
                raise BuildError(f"真源码 {path.relative_to(SOURCE)} 出现客户 AppID：请只改 profile")
    del app_name  # 平台基线名由 sync_mp_app_name.py 单独守门


def safe_out(out: Path) -> Path:
    out = out.resolve()
    base = OUTPUTS.resolve()
    if out == base or base not in out.parents:
        raise BuildError(f"产物目录必须放在 {base} 下，实际 {out}")
    if out == ROOT.resolve() or out == SOURCE.resolve():
        raise BuildError("产物目录不能是仓库根或真源码")
    return out


def prepare_out(out: Path) -> None:
    # 不做批量删除：产物已存在时报错让用户显式处理，避免误删整个目录。
    if out.exists():
        raise BuildError(f"产物目录已存在：{out.relative_to(ROOT)}；请先移走或换 --out")
    out.mkdir(parents=True)
    ignore = shutil.ignore_patterns(*EXCLUDE_NAMES, *EXCLUDE_DIRS)
    for item in SOURCE.iterdir():
        if item.name in EXCLUDE_DIRS or item.name in EXCLUDE_NAMES or item.name.startswith("."):
            continue
        if item.is_dir():
            shutil.copytree(item, out / item.name, ignore=ignore)
        else:
            shutil.copy2(item, out / item.name)


def write_json(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def inject(out: Path, cfg: dict) -> None:
    app_json = out / "app.json"
    data = json.loads(app_json.read_text(encoding="utf-8"))
    data.setdefault("window", {})["navigationBarTitleText"] = cfg["name"]
    data["entryPagePath"] = cfg["entryPagePath"]
    write_json(app_json, data)

    project = out / "project.config.json"
    data = json.loads(project.read_text(encoding="utf-8"))
    data["appid"] = cfg["effectiveAppid"]
    data["projectname"] = cfg["projectname"]
    write_json(project, data)

    source_ts = out / "utils" / "sourceConfig.ts"
    text = source_ts.read_text(encoding="utf-8")
    new, n = SOURCE_CONST_RE.subn(lambda m: m.group(1) + str(cfg["companyId"]), text)
    if n != 1:
        raise BuildError("sourceConfig.ts 的 SOURCE_COMPANY_ID 声明应恰好 1 处，注入失败")
    source_ts.write_text(new, encoding="utf-8")

    brand_ts = out / "utils" / "brand.ts"
    text = brand_ts.read_text(encoding="utf-8")
    quote = "'" if "'" not in cfg["name"] else '"'
    replacement = lambda _m: _m.group(1) + quote + cfg["name"] + quote
    new, n = BRAND_CONST_RE.subn(replacement, text)
    if n != 1:
        raise BuildError("brand.ts 的 CONFIGURED_APP_NAME 声明应恰好 1 处，注入失败")
    brand_ts.write_text(new, encoding="utf-8")

    config_ts = out / "utils" / "config.ts"
    text = config_ts.read_text(encoding="utf-8")
    new, n = BASE_URL_CONST_RE.subn(lambda m: m.group(1) + m.group(2) + cfg["baseUrl"] + m.group(2), text)
    if n != 1:
        raise BuildError("config.ts 的 DEFAULT_BASE_URL 声明应恰好 1 处，注入失败")
    config_ts.write_text(new, encoding="utf-8")


def verify(out: Path, cfg: dict, expected_hashes: dict | None = None) -> dict:
    app = json.loads((out / "app.json").read_text(encoding="utf-8"))
    if app["window"]["navigationBarTitleText"] != cfg["name"]:
        raise BuildError("产物 app.json 标题未注入")
    # entryPagePath 回读校验：注入了但写错值没人知道，平台包会直接落到缺省租户。
    if app.get("entryPagePath") != cfg["entryPagePath"]:
        raise BuildError("产物 app.json 的 entryPagePath 校验失败（首屏落点未注入或被改写）")
    project = json.loads((out / "project.config.json").read_text(encoding="utf-8"))
    if project["appid"] != cfg["effectiveAppid"] or project["projectname"] != cfg["projectname"]:
        raise BuildError("产物 project.config.json 的 appid / projectname 未注入")
    m = SOURCE_CONST_RE.search((out / "utils" / "sourceConfig.ts").read_text(encoding="utf-8"))
    if not m or int(m.group(2)) != cfg["companyId"]:
        raise BuildError("产物 SOURCE_COMPANY_ID 未注入")
    bm = BRAND_CONST_RE.search((out / "utils" / "brand.ts").read_text(encoding="utf-8"))
    if not bm or bm.group(3) != cfg["name"]:
        raise BuildError("产物 CONFIGURED_APP_NAME 未注入")
    um = BASE_URL_CONST_RE.search((out / "utils" / "config.ts").read_text(encoding="utf-8"))
    if not um or um.group(3) != cfg["baseUrl"]:
        raise BuildError("产物 DEFAULT_BASE_URL 未注入")
    hashes = code_hashes(out)
    if expected_hashes is not None and hashes != expected_hashes:
        diff = [k for k in hashes if hashes[k] != expected_hashes.get(k)]
        raise BuildError(f"产物代码与真源码漂移：{diff[:5]}")
    return hashes


def build_one(key: str, cfg: dict, out: Path) -> dict:
    out = safe_out(out)
    prepare_out(out)
    inject(out, cfg)
    hashes = verify(out, cfg, code_hashes(SOURCE))
    manifest = {
        "profile": key,
        "name": cfg["name"],
        "appid": cfg["effectiveAppid"],
        "companyId": cfg["companyId"],
        "baseUrl": cfg["baseUrl"],
        "projectname": cfg["projectname"],
        "entryPagePath": cfg["entryPagePath"],
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeFiles": hashes,
    }
    write_json(out / "manifest.json", manifest)
    print(f"✓ 生成 {key} → {out.relative_to(ROOT)}（companyId={cfg['companyId']}，AppID={cfg['effectiveAppid']}，baseUrl={cfg['baseUrl']}，代码文件 {len(hashes)} 个）")
    return manifest


def check_all(profiles: dict, cfg_map: dict) -> None:
    check_source_baseline(cfg_map)
    baseline = code_hashes(SOURCE)
    if not baseline:
        raise BuildError("真源码代码文件为空，守门失去意义")
    # --check 不复制整套代码：只在临时目录里复制五个配置点做注入验证，
    # 避免批量删除触发安全拦截；代码逐字节一致由 build_one() 落盘时校验。
    # outputs/ 是 gitignore 目录：本地开发时它一定存在，但 CI 全新 checkout 没有，
    # TemporaryDirectory(dir=OUTPUTS) 会直接 FileNotFoundError（2026-12-22 CI 实测）。
    # 自检不产出交付物，建一个空目录是安全的——不在这里 mkdir，守门在 CI 上恒红。
    # outputs/ 是 gitignore 目录：本地开发时它一定存在，但 CI 全新 checkout 没有，
    # TemporaryDirectory(dir=OUTPUTS) 会直接 FileNotFoundError（2026-12-22 CI 实测）。
    # 自检不产出交付物，建一个空目录是安全的——不在这里 mkdir，守门在 CI 上恒红。
    OUTPUTS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="mp-check-", dir=OUTPUTS) as tmp:
        for key, cfg in cfg_map.items():
            out = Path(tmp) / key
            (out / "utils").mkdir(parents=True)
            for rel in CONFIG_FILES:
                target = out / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(SOURCE / rel, target)
            inject(out, cfg)
            verify(out, cfg)
            print(f"✓ [{key}] 六个配置点注入正确")
    print(f"✓ 全部 {len(cfg_map)} 个 profile 校验通过；真源码代码文件 {len(baseline)} 个")


def selftest() -> None:
    good = {
        "platform": {"name": "微传名片", "appid": "", "companyId": 0, "projectname": "wecard-platform", "baseUrl": "https://wecard.example.com", "entryPagePath": PORTAL_ENTRY},
        "alpha": {"name": "甲公司", "appid": "wx" + "a" * 16, "companyId": 7, "projectname": "mp-alpha", "baseUrl": "https://alpha.example.com", "entryPagePath": COMPANY_ENTRY},
    }
    bad_cases = [
        ("平台 profile 锁定企业", {**good, "platform": {**good["platform"], "companyId": 9}}),
        ("平台 profile 首屏进企业门户页", {**good, "platform": {**good["platform"], "entryPagePath": COMPANY_ENTRY}}),
        ("企业 profile 首屏进门户", {**good, "alpha": {**good["alpha"], "entryPagePath": PORTAL_ENTRY}}),
        ("企业 profile 首屏落名片墙（已降级为员工内部页）", {**good, "alpha": {**good["alpha"], "entryPagePath": "pages/team/team"}}),
        ("entryPagePath 非法值", {**good, "platform": {**good["platform"], "entryPagePath": "pages/index/index"}}),
        ("entryPagePath 缺失", {**good, "platform": {k: v for k, v in good["platform"].items() if k != "entryPagePath"}}),
        ("企业 profile 未锁企业", {**good, "alpha": {**good["alpha"], "companyId": 0}}),
        ("企业 profile 缺 AppID", {**good, "alpha": {**good["alpha"], "appid": ""}}),
        ("AppID 格式非法", {**good, "alpha": {**good["alpha"], "appid": "not-an-appid"}}),
        ("两个企业 AppID 重复", {**good, "beta": {**good["alpha"], "name": "乙公司", "projectname": "mp-beta"}}),
        ("projectname 含空格", {**good, "alpha": {**good["alpha"], "projectname": "mp alpha"}}),
        ("缺 baseUrl", {**good, "alpha": {k: v for k, v in good["alpha"].items() if k != "baseUrl"}}),
        ("baseUrl 明文 http", {**good, "alpha": {**good["alpha"], "baseUrl": "http://alpha.example.com"}}),
        ("baseUrl 内网地址", {**good, "alpha": {**good["alpha"], "baseUrl": "https://10.0.0.5"}}),
        ("baseUrl 回环地址", {**good, "alpha": {**good["alpha"], "baseUrl": "https://127.0.0.1:8080"}}),
    ]
    failed = 0
    for label, case in bad_cases:
        try:
            validate_all(case)
            got_fail = False
        except BuildError:
            got_fail = True
        ok = got_fail
        print(f"  {'✓' if ok else '✗'} {label}：期望红，实际{'红' if got_fail else '绿'}")
        if not ok:
            failed += 1
    try:
        validate_all(good)
        print("  ✓ 正常样本判绿")
    except BuildError as exc:
        print(f"  ✗ 正常样本判红：{exc}", file=sys.stderr)
        failed += 1
    if failed:
        raise BuildError(f"自检失败 {failed} 项：守门已空转")
    print("✓ 自检通过：坏样本全部判红，正常样本判绿")


def main() -> int:
    parser = argparse.ArgumentParser(description="从唯一真源码生成小程序产物（配置按 profile 注入）")
    parser.add_argument("--profile", help="要生成的 profile 名（见 config/mp-profiles.json）")
    parser.add_argument("--out", help="输出目录（必须在 outputs/ 下，默认 outputs/mp-<profile>）")
    parser.add_argument("--all", action="store_true", help="生成全部 profile")
    parser.add_argument("--list", action="store_true", help="列出可用 profile")
    parser.add_argument("--check", action="store_true", help="全套校验（真源码无客户化 + 配置合法 + 产物代码一致）")
    parser.add_argument("--selftest", action="store_true", help="自检：喂坏 profile 证明守门会红")
    args = parser.parse_args()
    try:
        if args.selftest:
            selftest()
            return 0
        profiles = load_profiles()
        if args.list:
            for key, raw in profiles.items():
                print(f"{key}: companyId={raw.get('companyId')} name={raw.get('name')} appid={raw.get('appid') or PLACEHOLDER_APPID}")
            return 0
        cfg_map = validate_all(profiles)
        if args.check:
            check_all(profiles, cfg_map)
            return 0
        if not (args.profile or args.all):
            parser.error("请指定 --profile <名称> 或 --all（或用 --list / --check / --selftest）")
        keys = list(cfg_map) if args.all else [args.profile]
        for key in keys:
            if key not in cfg_map:
                raise BuildError(f"未知 profile：{key}（可用：{', '.join(cfg_map)}）")
            out = Path(args.out) if args.out else OUTPUTS / f"mp-{key}"
            if args.out and len(keys) > 1:
                raise BuildError("--out 只能与单个 --profile 同用")
            build_one(key, cfg_map[key], out)
        return 0
    except BuildError as exc:
        print(f"❌ {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
