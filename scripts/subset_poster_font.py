#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按海报 / 首页封面名称实际文字生成 WOFF 字体子集（Python 3.6 兼容，fontTools 4.27）。

用法：subset_poster_font.py <family:kai|fangsong|yahei|smiley|round|mashan|zhimang> <text> <out.woff>
字体原件放在 backend/data/fonts/，子集输出由后端指定路径，原子落盘。

字体授权（均允许免费商用 / 嵌入 / 修改及子集再分发）：
  kai      -> LXGWWenKai-Regular.ttf（霞鹜文楷，SIL OFL 1.1，Copyright 2021-2026 LXGW / Klee Project）
              https://github.com/lxgw/LxgwWenKai/blob/main/LICENSE
  fangsong -> ChillHuoFangSong_Regular.otf（寒蝉活仿宋，SIL OFL 1.1，Copyright 2024 ChillType）
              https://github.com/ChillType/ChillHuoFangSong/blob/main/OFL.txt
  yahei    -> DroidSansFallback.ttf（Google / Ascender，Apache License 2.0，
              承袭 DFHeiW5-A 屏幕黑体风格，与 Android 自带思源黑体不同字形；
              Copyright 2008 The Android Open Source Project）
              https://www.apache.org/licenses/LICENSE-2.0.txt
  smiley   -> SmileySans-Oblique.ttf（得意黑，SIL OFL 1.1，Copyright 2022-2024 atelierAnchor；
              保留字体名 Smiley / 得意黑；窄斜美术黑体，适合标题与标语，不宜排正文）
              https://github.com/atelier-anchor/smiley-sans/blob/main/LICENSE
  round    -> ChillRoundFRegular.ttf（寒蝉全圆体，SIL OFL 1.1，Copyright 2023 ChillType；
              保留字体名 ChillRoundF / ChillRoundM；圆润亲和，与系统字库区分明显）
              https://github.com/Warren2060/ChillRound/releases/tag/v3.200
  mashan   -> MaShanZheng-Regular.ttf（马善政毛笔楷书，SIL OFL 1.1，
              Copyright 2018 The Ma Shan Zheng Project Authors；无保留字体名；
              毛笔楷书，适合国风标题与标语，GB2312 常用字覆盖，不宜排正文）
              https://github.com/google/fonts/tree/main/ofl/mashanzheng
  zhimang  -> ZhiMangXing-Regular.ttf（钟齐志莽行书，SIL OFL 1.1，
              Copyright 2018 The Zhi Mang Xing Project Authors；无保留字体名；
              行书书法感，适合标语与节庆主题，不宜排联系方式）
              https://github.com/google/fonts/tree/main/ofl/zhimangxing
子集内字体族名一律改写为 WcPosterKai / WcPosterFangSong / WcPosterYaHei /
WcPosterSmiley / WcPosterRound / WcPosterMaShan / WcPosterZhiMang，
避开 OFL 保留字体名，也不单独出售字体文件；
各原件许可文本随原件存放于 data/fonts/LICENSE-*。
字体原件（约 63MB）部署在后端 data/fonts/，不入库；服务器重建时须按上述来源
重新下载并 pip install 'fonttools==4.27.1'（Python 3.6），否则子集接口回落失败。
"""
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONT_SOURCES = {
    'kai': ('LXGWWenKai-Regular.ttf', 'WcPosterKai'),
    'fangsong': ('ChillHuoFangSong_Regular.otf', 'WcPosterFangSong'),
    'yahei': ('DroidSansFallback.ttf', 'WcPosterYaHei'),
    'smiley': ('SmileySans-Oblique.ttf', 'WcPosterSmiley'),
    'round': ('ChillRoundFRegular.ttf', 'WcPosterRound'),
    'mashan': ('MaShanZheng-Regular.ttf', 'WcPosterMaShan'),
    'zhimang': ('ZhiMangXing-Regular.ttf', 'WcPosterZhiMang'),
}
# 海报上的固定文案 + 数字/标点基线：让不同员工共用同一批基线条目，
# 子集只额外携带姓名、公司、标语等动态字符，体积通常只有几十 KB。
BASELINE_CHARS = (
    '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
    ' .,:;!?()[]{}<>/\\-_@#&*+=\'"%$~^|`'
    '，。、；：！？（）【】《》“”‘’…—·～￥'
    '年月日星期一二三四五六日'
    '标语长按识别名片手机座机邮箱地址电话公司'
    '总经销售经理服务设计工程科技有限'
)
MAX_TEXT_LEN = 600


def main():
    if len(sys.argv) != 4:
        sys.stderr.write('usage: subset_poster_font.py <family> <text> <out.woff>\n')
        return 2
    family, text, out = sys.argv[1], sys.argv[2], sys.argv[3]
    if family not in FONT_SOURCES:
        sys.stderr.write('unknown family: %s\n' % family)
        return 2
    if len(text) > MAX_TEXT_LEN:
        sys.stderr.write('text too long: %d > %d\n' % (len(text), MAX_TEXT_LEN))
        return 2
    candidates = [
        os.path.join(BASE_DIR, 'fonts', FONT_SOURCES[family][0]),
        os.path.join(os.path.dirname(BASE_DIR), 'data', 'fonts', FONT_SOURCES[family][0]),
    ]
    src = next((p for p in candidates if os.path.isfile(p)), '')
    if not src:
        sys.stderr.write('font source missing: %s\n' % ', '.join(candidates))
        return 3

    chars = sorted(set(BASELINE_CHARS + text))
    font = TTFont(src)
    opts = subset.Options()
    opts.flavor = 'woff'
    opts.desubroutinize = True
    opts.layout_features = ['*']
    opts.name_IDs = [1, 2, 3, 4, 6]
    opts.notdef_outline = True
    opts.retain_gids = False
    sub = subset.Subsetter(options=opts)
    sub.populate(unicodes=[ord(c) for c in chars])
    sub.subset(font)

    # 改写 name 表与 CFF topDict，避开 OFL 保留字体名且保证 CFF 字符串全 ASCII
    # （OTF 的 CFF FullName/FamilyName 只接受 ASCII，中文会直接导致编译失败）
    family_name = FONT_SOURCES[family][1]
    for rec in font['name'].names:
        if rec.nameID in (1, 4):
            val = family_name
        elif rec.nameID in (2,):
            val = 'Regular'
        elif rec.nameID in (3, 6):
            val = family_name + '-Regular'
        else:
            try:
                val = ''.join(c for c in rec.toUnicode() if ord(c) < 128)
            except Exception:
                val = ''
        try:
            rec.string = val.encode('utf-16-be') if rec.isUnicode() else val.encode('ascii', 'replace')
        except Exception:
            pass
    if 'CFF ' in font:
        for td in font['CFF '].cff.topDictIndex:
            for attr in ('FamilyName', 'FullName'):
                if hasattr(td, attr):
                    setattr(td, attr, family_name)
            if hasattr(td, 'Weight'):
                setattr(td, 'Weight', 'Regular')

    tmp = out + '.tmp-%d' % os.getpid()
    try:
        font.flavor = 'woff'
        font.save(tmp)
        os.rename(tmp, out)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return 0


if __name__ == '__main__':
    sys.exit(main())
