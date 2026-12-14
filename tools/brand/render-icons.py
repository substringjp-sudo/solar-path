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


# ── 디더 하늘(2026-12-14): 노을 띠 대신 블루 노이즈 디더 그라데이션(앱 결과물의 하늘 지터와 같은 결) ──
DITHER_JS = """
const N=64;let seed=12345;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};
const pts=[],rank=new Float32Array(N*N).fill(-1);
for(let n=0;n<N*N;n++){let best=-1,bd=-1;const K=n<1?1:12;for(let k=0;k<K;k++){let c;do{c=Math.floor(rnd()*N*N)}while(rank[c]>=0);const cx=c%N,cy=(c/N)|0;let md=1e9;for(const q of pts){let dx=Math.abs(q[0]-cx),dy=Math.abs(q[1]-cy);dx=Math.min(dx,N-dx);dy=Math.min(dy,N-dy);const d=dx*dx+dy*dy;if(d<md)md=d}if(md>bd){bd=md;best=c}}rank[best]=n/(N*N);pts.push([best%N,(best/N)|0])}
const hex=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16));
const stops=[[0,'#2B2350'],[42,'#6B3A6E'],[56,'#C4566A'],[64,'#F08A4B'],[70,'#FFB86B']];
const sc=SIZE/SPAN,cs=Math.max(1,Math.round(SIZE/96*1.7)),L=12;
const g=document.getElementById('c').getContext('2d');const img=g.createImageData(SIZE,SIZE),p=img.data;
for(let y=0;y<SIZE;y++)for(let x=0;x<SIZE;x++){
  const sy=y/sc+Y0,th=rank[(Math.floor(y/cs)&63)*N+(Math.floor(x/cs)&63)];let col;
  if(sy>=70) col=hex('#1A1530');
  else{let a=stops[0],b=stops[1];for(let q=0;q<stops.length-1;q++)if(sy>=stops[q][0]){a=stops[q];b=stops[q+1]}
    const u=Math.min(1,Math.max(0,(sy-a[0])/(b[0]-a[0])));const ca=hex(a[1]),cb=hex(b[1]);
    col=[0,1,2].map(j=>{const v=(ca[j]+(cb[j]-ca[j])*u)/255*(L-1),f=Math.floor(v);return Math.min(L-1,f+((v-f)>th?1:0))*255/(L-1)})}
  const i=(y*SIZE+x)*4;p[i]=col[0];p[i+1]=col[1];p[i+2]=col[2];p[i+3]=255}
g.putImageData(img,0,0);
"""
SHADOW = 'filter:drop-shadow(0 0 3px rgba(20,12,40,.9)) drop-shadow(0 0 1.5px rgba(20,12,40,.9))'


def dither_page(size, y0, span, fg_svg=''):
    """디더 하늘 캔버스 위에 (선택) 전경 SVG 를 얹은 HTML 조각. y0·span 은 108 좌표계의 보이는 창."""
    js = DITHER_JS.replace('SIZE', str(size)).replace('SPAN', str(span)).replace('Y0', str(y0))
    return (f'<div style="position:relative;width:{size}px;height:{size}px"><canvas id="c" width="{size}" height="{size}" '
            f'style="position:absolute;left:0;top:0"></canvas>{fg_svg}</div><script>{js}</script>')


def render(svg_text, size, out, round_mask=False, dither=None):
    """SVG 를 size×size PNG 로. round_mask 면 원형으로 잘라 냅니다(ic_launcher_round)."""
    tmp = tempfile.mkdtemp()
    try:
        html = os.path.join(tmp, 'i.html')
        clip = 'border-radius:50%;overflow:hidden;' if round_mask else ''
        with open(html, 'w') as f:
            f.write('<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}'
                    f'body>div{{width:{size}px;height:{size}px;{clip}}}svg{{width:{size}px;height:{size}px;display:block}}</style></head>'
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


def app_dither(size):
    """전체 앱 아이콘(보이는 창 18..90): 디더 하늘 + 점선 궤적 · 해(어두운 테두리)."""
    fg = [l for l in svg('app_icon_1024').split('\n') if not l.startswith('<rect')]
    fg = '\n'.join(fg).replace('<svg ', f'<svg style="position:absolute;left:0;top:0;{SHADOW}" ', 1)
    return dither_page(size, 18, 72, fg)


def main():
    app = svg('app_icon_1024')
    fg, bg, mono, stat = svg('android_adaptive_foreground'), svg('android_adaptive_background'), svg('android_monochrome'), svg('ic_stat_app')
    a = os.path.join(REPO, 'assets')
    render(app_dither(1024), 1024, os.path.join(a, 'icon.png'), dither=True)
    render(app_dither(196), 196, os.path.join(a, 'favicon.png'), dither=True)
    render(app_dither(1024), 1024, os.path.join(REPO, 'public', 'icon.png'), dither=True)
    render(app_dither(512), 512, os.path.join(REPO, 'public', 'icon_512.png'), dither=True)
    render(fg, 1024, os.path.join(a, 'adaptive-icon.png'))
    render(dither_page(1024, 0, 108), 1024, os.path.join(a, 'adaptive-icon-background.png'), dither=True)
    render(mono, 1024, os.path.join(a, 'adaptive-icon-monochrome.png'))
    render(stat, 96, os.path.join(a, 'notification_icon.png'))
    for d, k in DENS.items():
        m = os.path.join(RES, 'mipmap-' + d)
        for old in ('ic_launcher.webp', 'ic_launcher_round.webp', 'ic_launcher_foreground.webp'):
            p = os.path.join(m, old)
            if os.path.exists(p):
                os.remove(p)
        render(app_dither(round(48 * k)), round(48 * k), os.path.join(m, 'ic_launcher.png'), dither=True)
        render(app_dither(round(48 * k)), round(48 * k), os.path.join(m, 'ic_launcher_round.png'), round_mask=True, dither=True)
        render(fg, round(108 * k), os.path.join(m, 'ic_launcher_foreground.png'))
        render(dither_page(round(108 * k), 0, 108), round(108 * k), os.path.join(m, 'ic_launcher_background.png'), dither=True)
        render(mono, round(108 * k), os.path.join(m, 'ic_launcher_monochrome.png'))
        render(stat, round(24 * k), os.path.join(RES, 'drawable-' + d, 'notification_icon.png'))


if __name__ == '__main__':
    main()
