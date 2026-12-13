#!/usr/bin/env python3
"""render-icons.py — assets/brand/*.svg(ForeScape 아이콘 원본)을 앱이 쓰는 PNG 로 굽습니다.

    python3 tools/brand/render-icons.py

헤드리스 Google Chrome 으로 SVG 를 그립니다(투명 배경 유지). 만드는 것:
  - assets/icon.png(1024, iOS · Expo 기본) · assets/favicon.png(196)
  - assets/adaptive-icon.png · adaptive-icon-background.png · adaptive-icon-monochrome.png(1024, 안드로이드 적응형 3겹)
  - assets/notification_icon.png(96, 흰색 실루엣)
  - android/app/src/main/res: mipmap-*/ic_launcher(_round|_foreground|_background|_monochrome).png, drawable-*/notification_icon.png
"""
import os, subprocess, tempfile, shutil

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
BRAND = os.path.join(REPO, 'assets', 'brand')
RES = os.path.join(REPO, 'android', 'app', 'src', 'main', 'res')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
DENS = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def svg(name):
    with open(os.path.join(BRAND, name + '.svg')) as f:
        return f.read()


def render(svg_text, size, out, round_mask=False):
    """SVG 를 size×size PNG 로. round_mask 면 원형으로 잘라 냅니다(ic_launcher_round)."""
    tmp = tempfile.mkdtemp()
    try:
        html = os.path.join(tmp, 'i.html')
        clip = 'border-radius:50%;overflow:hidden;' if round_mask else ''
        with open(html, 'w') as f:
            f.write('<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}'
                    f'div{{width:{size}px;height:{size}px;{clip}}}svg{{width:{size}px;height:{size}px;display:block}}</style></head>'
                    f'<body><div>{svg_text}</div></body></html>')
        png = os.path.join(tmp, 'o.png')
        subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
                        '--default-background-color=00000000', f'--window-size={size},{size}', f'--screenshot={png}',
                        'file://' + html], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        shutil.move(png, out)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print('  ', os.path.relpath(out, REPO), f'{size}px')


def main():
    app = svg('app_icon_1024')
    fg, bg, mono, stat = svg('android_adaptive_foreground'), svg('android_adaptive_background'), svg('android_monochrome'), svg('ic_stat_app')
    a = os.path.join(REPO, 'assets')
    render(app, 1024, os.path.join(a, 'icon.png'))
    render(app, 196, os.path.join(a, 'favicon.png'))
    render(fg, 1024, os.path.join(a, 'adaptive-icon.png'))
    render(bg, 1024, os.path.join(a, 'adaptive-icon-background.png'))
    render(mono, 1024, os.path.join(a, 'adaptive-icon-monochrome.png'))
    render(stat, 96, os.path.join(a, 'notification_icon.png'))
    for d, k in DENS.items():
        m = os.path.join(RES, 'mipmap-' + d)
        for old in ('ic_launcher.webp', 'ic_launcher_round.webp', 'ic_launcher_foreground.webp'):
            p = os.path.join(m, old)
            if os.path.exists(p):
                os.remove(p)
        render(app, round(48 * k), os.path.join(m, 'ic_launcher.png'))
        render(app, round(48 * k), os.path.join(m, 'ic_launcher_round.png'), round_mask=True)
        render(fg, round(108 * k), os.path.join(m, 'ic_launcher_foreground.png'))
        render(bg, round(108 * k), os.path.join(m, 'ic_launcher_background.png'))
        render(mono, round(108 * k), os.path.join(m, 'ic_launcher_monochrome.png'))
        render(stat, round(24 * k), os.path.join(RES, 'drawable-' + d, 'notification_icon.png'))


if __name__ == '__main__':
    main()
