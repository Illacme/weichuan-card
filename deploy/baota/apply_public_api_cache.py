#!/usr/bin/env python3
"""为两站 nginx 接入公开只读接口的 proxy_cache 规则（2026-12-23）。

设计要点：
  * 只精确匹配后端挂 cdnCache(c) 的 7 条 GET 路径，管理接口、详情接口、
    /api/public/settings、错误响应都不进缓存；
  * 不设 proxy_cache_valid、不 ignore_headers：TTL 完全听源站 Cache-Control。
    后台 public_cache_ttl_seconds=0 时源站发 no-store → 不缓存；设为 60/120
    时发 max-age=N, s-maxage=N → 只缓存成功响应 N 秒；
  * 专用 api_cache 缓存区与 $scheme$host$request_uri 键：按域名与完整查询串
    （?cv=N / companyId / staffId / q / page / size）隔离，与 cache_one 互不干扰；
  * 精确 location = 优先级高于现有 ^~ /api/，无需改动宝塔生成的反代片段；
  * 两站都在 server{} 里 include 了 extension/<域名>/*.conf，落盘即生效；
  * location 内一旦出现 add_header，server 级安全头会整组失效，故逐条重声明。

用法：
  python3 deploy/baota/apply_public_api_cache.py --print        # 只打印将生成的配置
  DEPLOY_PASSWORD='...' python3 deploy/baota/apply_public_api_cache.py --apply
"""
import argparse
import os
import subprocess
import sys
import tempfile

HOST = 'root@123.56.154.49'
PROXY_CONF = '/www/server/nginx/conf/proxy.conf'
CACHE_PATH_LINE = (
    'proxy_cache_path /www/server/nginx/api_cache_dir levels=1:2 '
    'keys_zone=api_cache:10m inactive=10m max_size=1g use_temp_path=off;'
)

SITES = [
    {'domain': 'wecard.ziyuanxingqiu.cn', 'port': 8081, 'hsts': True},
    {'domain': 'weichuan.ziyuanxingqiu.cn', 'port': 8080, 'hsts': False},
]

PUBLIC_PATHS = [
    '/api/card',
    '/api/achievements',
    '/api/projects',
    '/api/services',
    '/api/home-layout',
    '/api/public/portal-companies',
    '/api/honors',
]

COMMON_TEMPLATE = """# 公开只读接口共享反代与缓存参数（由 public-api-cache.conf 内各 location include）
# 本文件由 deploy/baota/apply_public_api_cache.py 生成，勿手工改。
proxy_pass http://127.0.0.1:{port};
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_connect_timeout 30s;
proxy_send_timeout 60s;
proxy_read_timeout 60s;

proxy_cache api_cache;
proxy_cache_key "$scheme$host$request_uri";
proxy_cache_methods GET HEAD;
proxy_cache_lock on;
proxy_cache_lock_timeout 5s;
# 带 Authorization 的请求绕过缓存，也不写缓存（公开接口无需身份，纯粹避免串味）
proxy_cache_bypass $http_authorization;
proxy_no_cache $http_authorization;
# 刻意不设 proxy_cache_valid、不 ignore_headers：完全听源站 Cache-Control。
# 后台 public_cache_ttl_seconds=0 时源站发 no-store → 不缓存；
# 设 60 时发 max-age=60, s-maxage=60 → 只缓存成功响应 60 秒。

# add_header 会关闭 server 级继承，安全头逐条重声明（与站点主配置一致）
add_header X-Cache-Status $upstream_cache_status always;
{hsts}add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options SAMEORIGIN always;
add_header Referrer-Policy strict-origin-when-cross-origin always;
add_header X-Robots-Tag "noindex, nofollow, noarchive" always;
"""

SITE_TEMPLATE = """# === 公开只读接口 nginx 短缓存（2026-12-23）===
# 与后端 6 条 cdnCache(c) 路径一一对应；精确 location = 优先于 ^~ /api/，
# 管理接口、详情接口、错误响应与其它公开 GET 一律不进缓存。
# 由 deploy/baota/apply_public_api_cache.py 生成，勿手工改。
{locations}
# 手动清某一条缓存（仅本机可调用）：键与 api_cache 的 proxy_cache_key 完全一致。
# 日常失效优先走后台「立即刷新缓存」递增 ?cv=N，不必逐条 purge。
location ~ ^/purge-api(/.*)$ {{
    allow 127.0.0.1;
    deny all;
    proxy_cache_purge api_cache "$scheme$host$1$is_args$args";
}}
"""


def render(site):
    ext_dir = '/www/server/panel/vhost/nginx/extension/' + site['domain']
    # 公共片段必须用 .inc：extension 目录通配 *.conf 会把它直接 include 进 server 级，
    # 那样 proxy_pass 就落在 server{} 里导致 nginx -t 失败。
    common = ext_dir + '/public-api-cache-common.inc'
    hsts = 'add_header Strict-Transport-Security "max-age=31536000" always;\n' if site['hsts'] else ''
    common_body = COMMON_TEMPLATE.format(port=site['port'], hsts=hsts)
    locs = '\n'.join(
        'location = %s {\n    include %s;\n}' % (p, common) for p in PUBLIC_PATHS
    )
    site_body = SITE_TEMPLATE.format(locations=locs)
    return common, common_body, ext_dir + '/public-api-cache.conf', site_body


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--print', action='store_true', help='仅打印生成内容')
    ap.add_argument('--apply', action='store_true', help='生成并上传到服务器，nginx -t 后 reload')
    args = ap.parse_args()
    if not args.print and not args.apply:
        ap.error('请指定 --print 或 --apply')

    renders = [render(s) for s in SITES]
    if args.print:
        print('# http 级（/www/server/nginx/conf/proxy.conf）新增：')
        print(CACHE_PATH_LINE)
        for (common, common_body, site_path, site_body) in renders:
            print('\n# === %s ===\n# %s' % (common, common_body))
            print('# === %s ===\n%s' % (site_path, site_body))
        return

    password = os.environ.get('DEPLOY_PASSWORD', '')
    env = dict(os.environ)
    askpass = ''

    # 本地生成文件，scp 到服务器对应目录，避免多层 shell 引号
    tmp = tempfile.mkdtemp(prefix='wc-nginx-cache-')
    if password:
        askpass = os.path.join(tmp, 'wc_askpass.sh')
        with open(askpass, 'w') as f:
            f.write('#!/bin/sh\nprintf "%s\\n" "$WEICHUAN_DEPLOY_PASSWORD"\n')
        os.chmod(askpass, 0o700)
        env.update({
            'SSH_ASKPASS': askpass,
            'DISPLAY': ':0',
            'SSH_ASKPASS_REQUIRE': 'force',
            'WEICHUAN_DEPLOY_PASSWORD': password,
        })
    else:
        # 已配 SSH 免密时不必再强制问口令（与 deploy_backend.sh 一致）
        print('未设 DEPLOY_PASSWORD，走 SSH 密钥认证')
    try:
        ssh_common = ['-o', 'StrictHostKeyChecking=accept-new']
        if not password:
            ssh_common += ['-o', 'BatchMode=yes']
        for i, (common, common_body, site_path, site_body) in enumerate(renders):
            for name, body in ((common, common_body), (site_path, site_body)):
                local = os.path.join(tmp, '%d_%s' % (i, os.path.basename(name)))
                with open(local, 'w', encoding='utf-8') as f:
                    f.write(body)
                subprocess.check_call(
                    ['scp'] + ssh_common + [local, '%s:%s' % (HOST, name)],
                    env=env, stdout=subprocess.DEVNULL,
                )

        remote = r"""
set -euo pipefail
PROXY_CONF='%s'
LINE='%s'
if ! grep -Fq 'keys_zone=api_cache:' "$PROXY_CONF"; then
  cp "$PROXY_CONF" "$PROXY_CONF.bak-api-cache-$(date +%%Y%%m%%d%%H%%M%%S)"
  printf '\n# 公开只读接口专用缓存区（2026-12-23，与 cache_one 隔离）\n%%s\n' "$LINE" >> "$PROXY_CONF"
  echo "[proxy.conf] 已追加 api_cache 缓存区"
else
  echo "[proxy.conf] api_cache 已存在，跳过"
fi
mkdir -p /www/server/nginx/api_cache_dir
chown www:www /www/server/nginx/api_cache_dir 2>/dev/null || true
chmod 700 /www/server/nginx/api_cache_dir
nginx -t
nginx -s reload
echo "[nginx] reload 完成"
""" % (PROXY_CONF, CACHE_PATH_LINE)
        subprocess.run(
            ['ssh'] + ssh_common + [HOST, 'bash -s'],
            input=remote.encode('utf-8'), env=env, check=True,
        )
    finally:
        subprocess.call(['rm', '-rf', tmp])


if __name__ == '__main__':
    main()
