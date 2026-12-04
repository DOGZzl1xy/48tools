"""
macOS 的程序图标：把原画（statics/titleBarIcon512.png，正方形、铺满、没有透明）收进 macOS 的圆角方块里。
2026-11-23 定的方案 A。macOS 11 以后的图标是统一的形状：1024 的画布里放一个 824 的圆角方块（四周各留 100），
下面有一点阴影；原来的 icns 是整张方图铺满，在程序坞里比别的图标大一圈、没有圆角。

圆角用超椭圆（|x|^5 + |y|^5 = 1）近似 Apple 的「连续圆角」，比普通圆角过渡更顺。
原画只有 512，放大到 824 用 Lanczos。

运行（要 Pillow 和 numpy；只在 Mac 上用，iconutil 是 macOS 自带的）：
    python3 scripts/custom/macIcon.py
生成 statics/titleBarIconMac.png（1024）和 statics/titleBarIconMac.icns；打包脚本（scripts/custom/pack.mjs）的 Mac 那一支用这个 icns。
"""
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE = os.path.join(ROOT, 'statics', 'titleBarIcon512.png')
OUT_PNG = os.path.join(ROOT, 'statics', 'titleBarIconMac.png')
OUT_ICNS = os.path.join(ROOT, 'statics', 'titleBarIconMac.icns')

CANVAS = 1024
BODY = 824                     # 圆角方块的边长
OFFSET = (CANVAS - BODY) // 2  # 100
EXPONENT = 5                   # 超椭圆的指数
SUPERSAMPLE = 4                # 画形状时先放大 4 倍再缩小，边缘不起锯齿
SHADOW_BLUR = 14
SHADOW_Y = 10
SHADOW_ALPHA = 0.32


def squircle_mask(size: int) -> Image.Image:
    big = size * SUPERSAMPLE
    coords = (np.arange(big) + 0.5) / big * 2 - 1  # -1 ~ 1
    x, y = np.meshgrid(coords, coords)
    inside = (np.abs(x) ** EXPONENT + np.abs(y) ** EXPONENT) <= 1
    mask = Image.fromarray((inside * 255).astype(np.uint8), 'L')

    return mask.resize((size, size), Image.LANCZOS)


def build() -> Image.Image:
    art = Image.open(SOURCE).convert('RGB').resize((BODY, BODY), Image.LANCZOS)
    mask = squircle_mask(BODY)

    # 阴影：同样的形状，黑色、模糊、往下挪一点
    shadow_alpha = Image.new('L', (CANVAS, CANVAS), 0)
    shadow_alpha.paste(mask.point(lambda v: int(v * SHADOW_ALPHA)), (OFFSET, OFFSET + SHADOW_Y))
    shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(SHADOW_BLUR))
    icon = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
    icon.putalpha(shadow_alpha)

    body = art.convert('RGBA')
    body.putalpha(mask)
    icon.alpha_composite(body, (OFFSET, OFFSET))

    return icon


def write_icns(icon: Image.Image) -> None:
    work = tempfile.mkdtemp()
    iconset = os.path.join(work, 'icon.iconset')
    os.mkdir(iconset)

    try:
        for size in (16, 32, 128, 256, 512):
            icon.resize((size, size), Image.LANCZOS).save(os.path.join(iconset, f'icon_{size}x{size}.png'))
            icon.resize((size * 2, size * 2), Image.LANCZOS).save(os.path.join(iconset, f'icon_{size}x{size}@2x.png'))

        subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', OUT_ICNS], check=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main() -> None:
    icon = build()
    icon.save(OUT_PNG, optimize=True)

    if sys.platform == 'darwin':
        write_icns(icon)
    else:
        print('不是 macOS，没有 iconutil，只生成了 png')

    print('生成了', os.path.relpath(OUT_PNG, ROOT), os.path.relpath(OUT_ICNS, ROOT) if sys.platform == 'darwin' else '')


if __name__ == '__main__':
    main()
