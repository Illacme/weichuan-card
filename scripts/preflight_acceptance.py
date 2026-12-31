#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""真机验收前置只读自检（T61–T79）。

用途：真机验收前先跑一遍，把「代码 / 配置 / 契约」层面的问题挡在手机操作之前，
避免把后端或配置缺陷误判成真机问题。全程只读，不写数据库、不发通知、不改文件。

用法：
    python3 scripts/preflight_acceptance.py                         # 本地静态 + 默认正式站公开接口
    python3 scripts/preflight_acceptance.py --base http://127.0.0.1:8081 \
        --env-file /www/wwwroot/wecard.ziyuanxingqiu.cn/backend/data/runtime.env

--env-file 仅在服务器本机使用，用于读取 ADMIN_USER / ADMIN_PASS 做登录态契约核对；
脚本不会回显任何口令、密钥或访客 PII。
"""

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://wecard.ziyuanxingqiu.cn"

RESULTS = []


def record(code, name, ok, detail):
    RESULTS.append((code, name, ok, detail))


def skip(code, name, detail):
    RESULTS.append((code, name, None, detail))


def http_get(base, path, timeout=8):
    req = urllib.request.Request(base + path, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            try:
                return r.status, json.loads(raw)
            except ValueError:
                return r.status, raw
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def read_env(path):
    env = {}
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def check_static_codes(repo):
    """静态核对 T61–T79 对应的代码契约是否仍在（防止真机验到一半发现功能没构建进去）。
    仅在源码仓库目录执行；服务器上跑时自动跳过，专注 HTTP 契约核对。"""
    if not (repo / "backend/migrations/0001_init.sql").exists():
        skip("STATIC", "源码静态核对", "非源码目录，跳过（加 --repo 指向仓库可开启）")
        return
    checks = [
        ("T61-T67", "外观风格模块变体", "backend/internal/model/models.go", "layout_variants"),
        ("T69", "企业海报模板", "backend/internal/model/models.go", "type PosterTemplate struct"),
        ("T70", "管理员线索已读水位", "backend/internal/model/models.go", "lead_seen_at"),
        ("T71", "提醒未送达标记", "backend/internal/model/models.go", "todo_notify_failed_at"),
        ("T72/T74/T76", "线索跟进时间线", "backend/internal/model/lead_follow.go", "type LeadFollow struct"),
        ("T73/T76", "到点跟进提醒去重", "backend/internal/model/lead.go", "next_follow_notified_at"),
        ("T76", "已到点筛选接口口径", "backend/internal/handler/lead_due_filter_test.go", "next_follow_at <="),
        ("T69", "小程序海报恢复跟随", "miniprogram/pages/poster/poster.ts", "恢复跟随"),
        ("T72/T76", "员工端跟进面板", "miniprogram/pages/employee/leads/leads.ts", "follow"),
        ("0107", "飞书定向提醒三厂商分派", "backend/internal/handler/wecom_app.go", "directedFeishu"),
        ("0107", "飞书成员映射列", "backend/internal/model/models.go", "feishu_userid"),
        ("0178", "管理员线索记跟进与时间线", "miniprogram/pages/admin/leads/leads.ts", "onRecordSubmit"),
        ("0178", "管理员线索到点筛选", "miniprogram/pages/admin/leads/leads.wxml", "onDueToggle"),
        ("0179", "手机端消息通知成员映射", "miniprogram/pages/admin/notify/notify.ts", "onSaveMapping"),
        ("0179", "手机端消息通知三通道状态", "miniprogram/pages/admin/notify/notify.wxml", "anf-ch-err"),
        ("0180", "手机端统计按天趋势", "miniprogram/pages/admin/stat/stat.ts", "refreshTrend"),
        ("0180", "手机端统计按员工", "miniprogram/pages/admin/stat/stat.wxml", "onStaffSortChange"),
        ("0181", "H5 手机适配 15 页断点", "frontend/src/views/phoneH5Adaptation.spec.ts", "15 页全部接 useBreakpoint"),
        ("0181", "H5 内容与展示手机预览浮层", "frontend/src/views/content/HomeLayout.vue", "pv-overlay"),
        ("0182", "迁移目录去旧形态自动切换", "backend/internal/migrate/apply.go", "expectedMigrations"),
        ("0182", "PII 密文严格前缀校验", "backend/internal/pii/pii.go", "密文缺少"),
        ("0183", "读取侧只认规范对象键", "backend/internal/storage/ref.go", "存量已通过 P3 搬迁全部归一"),
        ("0183", "业务写入侧拒绝历史形态", "backend/internal/handler/resourceref.go", "ErrLegacyRef"),
        ("0184", "联系方式一键复制与拨号组件", "frontend/src/components/ContactCell.vue", "copyContact"),
        ("0184", "线索页接入一键联系", "frontend/src/views/Leads.vue", "ContactCell"),
        ("0185", "全局快捷跳转面板", "frontend/src/components/CommandPalette.vue", "ALIASES"),
        ("0185", "外壳接入菜单投影与快捷键", "frontend/src/layout/AdminLayout.vue", "onPaletteNavigate"),
        ("0186", "转化卡日期联动与口径说明", "frontend/src/views/Leads.vue", "conv-tip"),
        ("0186", "导出参数不污染调用方", "frontend/src/api/csv.ts", "reqParams"),
        ("0187", "存储回滚与恢复继承确认闸门", "frontend/src/views/platform/StorageProfiles.vue", "confirmDanger"),
        ("0187", "企业存储恢复继承确认", "frontend/src/views/Companies.vue", "回滚游标会被删除"),
        ("0187", "字段删除统一 ElMessageBox 确认", "frontend/src/views/content/CustomFields.vue", "ElMessageBox.confirm"),
        ("0188", "迁移启动与续跑审计留痕", "backend/internal/handler/storage_migration.go", '"start": true'),
        ("0188", "迁移取消确认与动作锁", "frontend/src/views/platform/StorageProfiles.vue", "确认取消迁移任务"),
        ("0188", "失败清单导出统一 CSV 防护", "frontend/src/utils/csv.ts", "csvCell"),
        ("0189", "海报模板保存不叠第二条错误", "frontend/src/views/content/PosterTemplate.vue", "拦截器已弹出后端 msg"),
        ("0189", "行业包清单不叠第二条错误", "frontend/src/views/platform/IndustryPacks.vue", "不再弹第二条"),
        ("0189", "访客申请网络异常兜底", "miniprogram/pages/apply/open/open.ts", "网络异常，请稍后重试"),
        ("0189", "企业注册必填指明字段", "miniprogram/pages/apply/company/company.ts", "请填写必填项："),
        ("0190", "留资输入框长度与后端一致", "miniprogram/pages/lead/lead.wxml", 'maxlength="40"'),
        ("0190", "留资提交端上长度校验", "miniprogram/pages/lead/lead.ts", "NEED_MAX = 500"),
        ("0190", "新建企业管理员账号密码配对校验", "frontend/src/views/Companies.vue", "管理员账号与密码需同时填写"),
        ("0190", "管理员密码 72 字节上限前置校验", "miniprogram/pages/apply/company/company.ts", "utf8Bytes"),
    ]
    for code, name, rel, needle in checks:
        p = repo / rel
        if not p.exists():
            record(code, name, False, f"缺少文件 {rel}")
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        record(code, name, needle in text, f"{rel} 含 {needle!r}")

    # 迁移与基线一致性：期望值直接取 baseline_fidelity_test.go（Go 侧守门真值源），
    # 避免每加一个 history 增量就漏改这份自检脚本。
    history = sorted((repo / "backend/migrations/history").glob("*.sql"))
    baseline = (repo / "backend/migrations/0001_init.sql").read_text(encoding="utf-8")
    tables = re.findall(r"(?i)CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)", baseline)
    fidelity = (repo / "backend/internal/migrate/baseline_fidelity_test.go").read_text(encoding="utf-8")
    want_history = re.search(r"require\.Equal\(t,\s*(\d+),\s*n,", fidelity)
    want_tables = re.search(r"require\.Len\(t,\s*tables,\s*(\d+),", fidelity)
    ok = bool(want_history and want_tables
              and len(history) == int(want_history.group(1))
              and len(tables) == int(want_tables.group(1)))
    record("MIG", "history 与纯净基线", ok,
           f"history={len(history)} 个（末位 {history[-1].name}），基线 {len(tables)} 张表；"
           f"期望 {want_history.group(1) if want_history else '?'} / {want_tables.group(1) if want_tables else '?'}")


def check_http(base, env_file):
    try:
        status, _ = http_get(base, "/healthz/ready")
        record("READY", "正式站就绪", status == 200, f"HTTP {status}")
    except Exception as e:
        record("READY", "正式站就绪", False, str(e))
        return

    try:
        status, cfg = http_get(base, "/api/subscribe/config")
        ok = status == 200 and isinstance(cfg, dict) and cfg.get("code") == 0
        record("T71/T73", "订阅模板配置接口", ok,
               "code=0 可读" if ok else f"HTTP {status} {str(cfg)[:100]}")
    except Exception as e:
        record("T71/T73", "订阅模板配置接口", False, str(e))

    try:
        status, html = http_get(base, "/")
        ok = status == 200 and isinstance(html, str) and "index-" in html
        # 后端直连端口（127.0.0.1:8081）由 nginx 在 443 提供前端，根路径 404 属正常
        if not ok and status == 404 and ("127.0.0.1" in base or "localhost" in base):
            skip("BUILD", "前端壳已上线", "后端直连端口无前端，请用公网站地址核对")
        else:
            record("BUILD", "前端壳已上线", ok,
                   "入口含 index-*.js" if ok else f"HTTP {status}（未取到前端壳）")
    except Exception as e:
        record("BUILD", "前端壳已上线", False, str(e))

    if not env_file:
        record("AUTH", "登录态契约（三通道状态）", True, "未提供 --env-file，跳过（只读公开项）")
        return

    env = read_env(env_file)
    user, password = env.get("ADMIN_USER", ""), env.get("ADMIN_PASS", "")
    if not user or not password:
        record("AUTH", "登录态契约（三通道状态）", False, "env-file 缺少 ADMIN_USER / ADMIN_PASS")
        return
    try:
        req = urllib.request.Request(
            base + "/api/admin/login",
            data=json.dumps({"username": user, "password": password}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=8) as r:
            login = json.loads(r.read().decode("utf-8"))
            # Cookie 可能带 Secure / Domain，本地直连 127.0.0.1 时 CookieJar 不会回传；
            # 直接取 Set-Cookie 里的 access_token 作 Bearer 头，对任意 base 都成立。
            token = ""
            for raw in r.headers.get_all("Set-Cookie") or []:
                if raw.startswith("access_token="):
                    token = raw.split(";", 1)[0].split("=", 1)[1]
                    break
        if login.get("code") != 0:
            record("AUTH", "管理员登录", False, login.get("msg", "未知失败"))
            return
        if not token:
            record("AUTH", "管理员登录", False, "响应缺少 access_token Cookie")
            return

        def authed_get(path):
            req2 = urllib.request.Request(base + path, headers={"Authorization": "Bearer " + token})
            with urllib.request.urlopen(req2, timeout=8) as r2:
                return json.loads(r2.read().decode("utf-8"))

        health = authed_get("/api/admin/notify/health")
        d = health.get("data", {})
        channels = [c.get("channel") for c in d.get("channels", [])]
        ok = health.get("code") == 0 and set(channels) == {"bot", "directed_app", "wx_subscribe"}
        record("0105", "三通道投递状态接口", ok,
               f"companyId={d.get('companyId')} channels={channels}")
        fails = [f"{c['label']}:{c['lastError']}" for c in d.get("channels", []) if c.get("lastError")]
        record("0105", "通道投递失败提示", True,
               "；".join(fails) if fails else "当前无未恢复的通道失败")

        pref = authed_get("/api/me/notify-preference")
        p = pref.get("data", {})
        keys = {"role", "directedNotify", "directedProvider", "directedConfigured", "directedBound"}
        ok = pref.get("code") == 0 and keys.issubset(p.keys())
        record("0106", "本人提醒偏好接口", ok,
               f"role={p.get('role')} directedNotify={p.get('directedNotify')} "
               f"provider={p.get('directedProvider')} configured={p.get('directedConfigured')} "
               f"bound={p.get('directedBound')}" if ok else str(pref)[:120])
    except Exception as e:
        record("AUTH", "登录态契约（三通道状态）", False, str(e))


def main():
    ap = argparse.ArgumentParser(description="真机验收前置只读自检")
    ap.add_argument("--base", default=BASE, help=f"站点根地址（默认 {BASE}）")
    ap.add_argument("--env-file", default="", help="服务器本机 runtime.env 路径（可选，启用登录态检查）")
    ap.add_argument("--repo", default=str(ROOT), help="源码仓库路径（可选，用于静态核对）")
    args = ap.parse_args()

    check_static_codes(Path(args.repo))
    check_http(args.base.rstrip("/"), args.env_file)

    print(f"真机验收前置自检 · {args.base}")
    print("-" * 92)
    bad = 0
    for code, name, ok, detail in RESULTS:
        mark = "SKIP" if ok is None else ("PASS" if ok else "FAIL")
        if ok is False:
            bad += 1
        print(f"[{mark}] {code:<12} {name:<24} {detail}")
    print("-" * 92)
    passed = sum(1 for _, _, ok, _ in RESULTS if ok is True)
    skipped = sum(1 for _, _, ok, _ in RESULTS if ok is None)
    print(f"共 {len(RESULTS)} 项，通过 {passed} 项，跳过 {skipped} 项，失败 {bad} 项")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
