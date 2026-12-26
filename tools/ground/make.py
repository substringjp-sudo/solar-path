"""땅 반사율 지도(assets/ground/albedo_v1.bin)를 만듭니다. 자료 · 식 · 형식은 README.md.
쓰기: uv run --no-project --with numpy python tools/ground/make.py <WPS 자료 폴더> assets/ground/albedo_v1.bin"""
import glob, os, sys, zlib
import numpy as np


def load(base, name, w, h, nz, ws):
    """WPS geogrid 이진 조각(테두리 3칸) → [월 · 종류][행][열]"""
    out = np.zeros((nz, h, w), 'i2' if ws == 2 else 'u1')
    for f in glob.glob(f'{base}/{name}/[0-9]*'):
        (x0, x1), (y0, y1) = (tuple(map(int, s.split('-'))) for s in os.path.basename(f).split('.'))
        a = np.fromfile(f, '>i2' if ws == 2 else 'u1').reshape(nz, y1 - y0 + 7, x1 - x0 + 7)[:, 3:-3, 3:-3]
        a = a[:, :h - y0 + 1, :w - x0 + 1]
        out[:, y0 - 1:y0 - 1 + a.shape[1], x0 - 1:x0 - 1 + a.shape[2]] = a
    return out


def main(base, dst):
    alb = load(base, 'albedo_modis', 7200, 3600, 12, 2)          # 0.05°, 북 → 남, 0.01 %
    snow = load(base, 'maxsnowalb_modis', 7200, 3600, 1, 2)[0]
    green = load(base, 'greenfrac_fpar_modis_5m', 4320, 2160, 12, 1)[:, ::-1]   # 5′, 남 → 북
    ice5 = load(base, 'modis_landuse_20class_5m_with_lakes', 4320, 2160, 21, 1)[14, ::-1]
    land = snow >= 0
    r = ((np.arange(3600) + .5) * .6).astype(int)
    c = ((np.arange(7200) + .5) * .6).astype(int)
    ice = (ice5[r][:, c] > 50) & land
    snow_vis = np.minimum(np.maximum(snow, 0) / 1e4 * 1.1, .95)

    def visible(m):
        f = green[m][r][:, c].astype('f4')
        f = np.where(f > 100, 0, f) / 100
        a = np.clip(alb[m] / 1e4, 0, 1)
        soil = np.clip((a - f * .17) / np.maximum(1 - f, .15), .05, .6)
        return np.where(ice, snow_vis, f * .045 + (1 - f) * .72 * soil)

    def coarse(v, k):
        s = lambda q: q.reshape(3600 // k, k, 7200 // k, k).mean((1, 3))
        n = s(land.astype('f4'))
        return s(np.where(land, v, 0)) / np.maximum(n, 1e-6) * (n > 0)

    q = lambda v: np.where(v > 0, np.maximum(1, np.round(v * 100)), 0).astype('u1')
    lands = [q(coarse(visible(m), 4)) for m in (0, 6)] + [q(np.round(coarse(snow_vis, 4) * 50) / 50)]
    water = np.round((1 - land.reshape(1800, 2, 3600, 2).mean((1, 3))) * 15).astype('u1')
    blobs = []
    for ty in range(9):
        for tx in range(18):
            w = water[ty * 200:ty * 200 + 200, tx * 200:tx * 200 + 200]
            if w.min() == 15:
                blobs.append(b'')
                continue
            parts = [w] + [a[ty * 100:ty * 100 + 100, tx * 100:tx * 100 + 100] for a in lands]
            raw = b''.join(np.diff(p, axis=1, prepend=np.zeros((p.shape[0], 1), 'u1')).astype('u1').tobytes() for p in parts)
            blobs.append(zlib.compress(raw, 9))
    off = np.cumsum([4 + 163 * 4] + [len(b) for b in blobs]).astype('<u4')
    os.makedirs(os.path.dirname(dst) or '.', exist_ok=True)
    open(dst, 'wb').write(b'GAL1' + off.tobytes() + b''.join(blobs))
    print(dst, os.path.getsize(dst) // 1024, 'KB, 빈 바다 조각', sum(not b for b in blobs))


main(sys.argv[1], sys.argv[2])
