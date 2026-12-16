/** cloudGenus.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import type { GenusKey } from './cloudGenusKey';
import type { Skeleton } from './cloudSkeleton';
import type { MorphParams } from './cloudMorph';
import { mulberry32 as rng, smoothstep } from '../../utils/math';
import { GENUS, GenusParams, fp, genusCoverIn, param } from './cloudGenusParams';
import { F2, Field, FieldPx, cells, fbm, fbm2, wrapD } from './cloudGenusNoise';

// ───── §139 뼈대 생성기(RULER-shape §1) ─────
/**
 * 적운·웅대적운: 켜진 열기둥마다 캡 (D_i/H)·(1 − ρ²/R²)^p (p = 0.5/r_i — 깊은 탑도 꼭대기가 둥글게) + 터렛 6(반지름 0.2~0.35 R, 캡 둘레 — 맥동 열기둥의 잔재,
 * 자유 매개변수 §1.4). 문턱 없는 절대 d. 열기둥이 전부 켜져도 운량이 모자라면(sk.skirt) 열기둥 둘레 0.3 λ 안에 얇은 스커트 d = 0.08·(1 − dist/0.3λ).
 */
function skeletonThermalField(S: number, tileKm: number, seed: number, sk: Skeleton): FieldPx {
  const H = Math.max(1, sk.heightM);
  const on = sk.cells.filter(c => c.on);
  const G = 16, bins: number[][] = Array.from({ length: G * G }, () => []);
  on.forEach((c, i) => bins[(((Math.floor(c.y * G) % G) + G) % G) * G + (((Math.floor(c.x * G) % G) + G) % G)].push(i));
  const skirtR = (0.3 * sk.lambdaKm) / tileKm;
  const maxR = on.reduce((m, c) => Math.max(m, c.wKm / 2 / tileKm), 0) + (sk.skirt ? skirtR : 0);
  const reach = Math.min(G >> 1, Math.ceil(maxR * G) + 1);
  const tur = on.map((c, i) => {
    const r = rng(seed ^ (i * 7919 + 13)), out: { a: number; off: number; rb: number; hb: number }[] = [];
    for (let t = 0; t < 6; t++) out.push({ a: r() * 6.2832, off: 0.3 + 0.3 * r(), rb: 0.2 + 0.15 * r(), hb: 0.75 + 0.25 * r() });
    return out;
  });
  return (x, y) => {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    const bi = Math.floor(u * G), bj = Math.floor(v * G);
    let best = 0, dmin = 9;
    for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
      for (const i of bins[(((bj + dj) % G) + G) % G * G + (((bi + di) % G) + G) % G]) {
        const c = on[i], R = c.wKm / 2 / tileKm, dx = wrapD(u, c.x), dy = wrapD(v, c.y), rho2 = dx * dx + dy * dy;
        const top = c.dM / H;
        // 캡(K3 면 비대칭: 중심을 바람 쪽으로 off·R 밀고 가로축 ax 로 눌린 타원; 지수 p·높이 몫 capW 는 생애 단계)
        let cx = dx, cy = dy;
        if (c.dir && (c.off || (c.ax && c.ax !== 1))) {
          const ex = c.dir[0], ey = c.dir[1], ox = (c.off ?? 0) * R;
          const along = (dx - ex * ox) * ex + (dy - ey * ox) * ey, across = -(dx - ex * ox) * ey + (dy - ey * ox) * ex;
          cx = along; cy = across / (c.ax ?? 1);
        }
        const capRho2 = cx * cx + cy * cy;
        if (capRho2 < R * R) {
          const ri = c.dM / Math.max(1, c.wKm * 1000);
          const p = c.p ?? 0.5 / Math.max(0.2, ri);
          if (c.rim) {
            // K4 원통 캡: 옆면 수직(테 폭 rim·R 안에서만 둥글게 떨어짐), 가운데 평평 — f = (1 − ρ/R)/rim 의 2 차 이즈
            const f = Math.min(1, (1 - Math.sqrt(capRho2) / R) / c.rim);
            best = Math.max(best, top * (c.capW ?? 1) * f * (2 - f));
          } else {
            best = Math.max(best, top * (c.capW ?? 1) * Math.pow(1 - capRho2 / (R * R), Math.max(0.1, p)));
          }
        }
        if (rho2 < R * R * 2.0) {
          for (const t of tur[i]) {
            const ex = dx - Math.cos(t.a) * t.off * R, ey = dy - Math.sin(t.a) * t.off * R, rb = t.rb * R;
            const q = 1 - (ex * ex + ey * ey) / (rb * rb);
            if (q > 0) best = Math.max(best, top * t.hb * Math.sqrt(q));
          }
        }
        dmin = Math.min(dmin, Math.sqrt(rho2) - R);
      }
    }
    if (best <= 0 && sk.skirt && dmin < skirtR) best = 0.08 * (1 - Math.max(0, dmin) / skirtR);
    return best;
  };
}
/**
 * 타일 주기 **스펙트럼 잡음** — 정수 파수 (kx, ky) 의 코사인 합(주기가 타일과 같아 어느 각도의 비등방도 경계가 맞음). 봉우리 |k| = kPeak(타일당 파수),
 * 비등방: dir(°, 북 0 동 90) 방향의 파수를 aniso 배 줄임(그 방향으로 길게 늘어선 무늬 = 롤). 값은 [0, 1] 로 정규화(평균 0.5, ±2σ).
 */
export function spectralNoise(kPeak: number, aniso: number, dirDeg: number | null, seed: number): F2 {
  const r = rng(seed), kmax = Math.max(2, Math.ceil(kPeak * 3));
  const ang = dirDeg == null ? 0 : (dirDeg * Math.PI) / 180, ex = Math.sin(ang), ey = Math.cos(ang);   // 늘어선 방향 (x 동, y 북)
  const modes: { kx: number; ky: number; a: number; ph: number }[] = [];
  let s2 = 0;
  for (let ky = -kmax; ky <= kmax; ky++) for (let kx = 0; kx <= kmax; kx++) {
    if (kx === 0 && ky <= 0) continue;
    let px = kx, py = ky;
    if (dirDeg != null) { const along = px * ex + py * ey; px -= along * ex * (1 - 1 / aniso); py -= along * ey * (1 - 1 / aniso); }
    const k = Math.hypot(px, py);
    const a = Math.exp(-0.5 * Math.pow(Math.log(Math.max(1e-6, k) / kPeak) / 0.5, 2));   // 로그 가우스 봉우리(폭 0.5 옥타브)
    if (a < 0.02) continue;
    modes.push({ kx, ky, a, ph: r() * 6.2832 }); s2 += 0.5 * a * a;
  }
  const norm = 0.25 / Math.sqrt(Math.max(1e-9, s2));
  const nModes = modes.length;
  const mKx = new Float64Array(nModes), mKy = new Float64Array(nModes);
  const mA = new Float64Array(nModes), mPh = new Float64Array(nModes);
  for (let i = 0; i < nModes; i++) {
    const m = modes[i];
    mKx[i] = 6.2831853 * m.kx;
    mKy[i] = 6.2831853 * m.ky;
    mA[i] = m.a * norm;
    mPh[i] = m.ph;
  }
  return (u, v) => {
    let s = 0;
    for (let i = 0; i < nModes; i++) s += mA[i] * Math.cos(mKx[i] * u + mKy[i] * v + mPh[i]);
    return Math.min(1, Math.max(0, 0.5 + s));
  };
}
/**
 * 층적운: 중규모 세포 덮개(봉우리 35 h — 열린 세포는 가운데 맑고 고리에 구름, 닫힌 세포는 가운데 두꺼움) × 혼합층 요소(간격 2.5 h, 롤이면 바람 −15° 방향 3:1)
 * × 작은 잡음. 그 뒤는 운량 분위수 문턱(기존 경로, domePow 0.5).
 */
function skeletonScField(S: number, tileKm: number, seed: number, sk: Skeleton): FieldPx {
  const meso = spectralNoise(Math.max(1, tileKm / Math.max(1e-3, sk.mesoKm)), 1, null, seed + 41);
  const el = spectralNoise(Math.max(1, tileKm / Math.max(1e-3, sk.elKm)), sk.rollDeg == null ? 1 : (sk.rollAniso ?? 3), sk.rollDeg, seed + 43);
  const fine = fbm(Math.max(8, Math.round(tileKm / 0.5)), 2, seed + 47);
  return (x, y) => {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    const m = meso(u, v);
    // 열린 세포: 가운데(m 높음)가 맑고 고리(m ≈ 0.5)에 구름 — 1 − |2m − 1| 꼴의 고리에 가장자리 쪽(m 낮음)을 더함. 닫힌: m 그대로.
    const cover = sk.open ? Math.max(1 - m, 1 - Math.abs(2 * m - 1)) * 0.5 + 0.5 * (1 - m) : m;
    return cover * (0.6 + 0.4 * el(u, v)) * (1 + 0.15 * (fine(u, v) - 0.5));
  };
}

export const FIELDS: Record<GenusKey, Field> = {
  // 적운: 솜사탕처럼 복합적인 거품 덩어리들이 뭉쳐진 꽃양배추형 대류 뭉게구름 (Multi-scale Cauliflower Billows)
  cu(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonThermalField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(2, Math.round(tileKm / (param(L, 'spacingKm') ?? 2.4)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 7), warp = fbm(Math.max(4, n), 3, seed + 13), warp2 = fbm(Math.max(4, n), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.35) / n, rmax = (param(L, 'radius') ?? 0.6) / n, T = param(L, 'turrets') ?? 8, skew = param(L, 'sizeSkew') ?? 1.5;
    const sCache = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const p = C.at(i, j); sCache[j * n + i] = Math.pow(p.s, skew) * (0.4 + 1.2 * env(p.x, p.y)); }
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = sCache[((((cj + dj) % n) + n) % n) * n + ((((ci + di) % n) + n) % n)];
        const R = rmax * (0.45 + 0.55 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        if (dx * dx + dy * dy > R * R * 2.2) continue;
        const r2 = rng(Math.floor(p.s * 1e9) ^ seed);

        // 1. 중심 코어 돔 (Core updraft dome: 크기를 0.55R로 알맞게 줄여 주변 터렛이 묻히지 않게 함)
        const ang0 = Math.atan2(dy, dx);
        const rH0 = 1 + 0.22 * Math.cos(3 * ang0 + seed) + 0.12 * Math.sin(5 * ang0);
        const q0 = 1 - (dx * dx + dy * dy) * (rH0 * rH0) / (R * R * 0.45);
        if (q0 > 0) best = Math.max(best, s * 0.9 * Math.sqrt(q0) * (1.2 - 0.2 * q0));

        // 2. 1차 주 터렛 (꽃양배추형 중형 돔들: 사방으로 뻗어 꽃봉오리 형성)
        for (let t = 1; t <= T; t++) {
          const a = r2() * 6.2832, off = (0.28 + 0.38 * r2()) * R, Rb = R * (0.35 + 0.28 * r2());
          const hb = s * (0.6 + 0.4 * r2());
          const ex = dx - Math.cos(a) * off, ey = dy - Math.sin(a) * off;
          const ang = Math.atan2(ey, ex);
          const rH = 1 + 0.3 * Math.cos(3 * ang + t * 2.1 + seed) + 0.18 * Math.sin(5 * ang + t * 1.7);
          const dSq = (ex * ex + ey * ey) * (rH * rH);
          const q = 1 - dSq / (Rb * Rb);
          if (q > 0) {
            const hProfile = Math.sqrt(q) * (1.25 - 0.25 * q);
            best = Math.max(best, hb * hProfile);
          }
        }

        // 3. 2차 미세 솜사탕 거품 퍼프 (Surface micro-billows: 몽실몽실한 표면 버블)
        for (let m = 0; m < 5; m++) {
          const aM = r2() * 6.2832, offM = (0.4 + 0.45 * r2()) * R, Rm = R * (0.18 + 0.15 * r2());
          const exM = dx - Math.cos(aM) * offM, eyM = dy - Math.sin(aM) * offM;
          const dSqM = exM * exM + eyM * eyM;
          const qM = 1 - dSqM / (Rm * Rm);
          if (qM > 0) {
            best = Math.max(best, s * (0.45 + 0.35 * r2()) * Math.pow(qM, 0.7));
          }
        }
      }
      return best;
    };
  },
  ac(S, tileKm, seed, L) {
    const n = Math.max(4, Math.round(tileKm / (param(L, 'spacingKm') ?? 0.35)));
    const C = cells(n, seed, 0.7), env = fbm(3, 4, seed + 5), rows = param(L, 'rows') ?? 0.35;
    const ang = ((param(L, 'windDeg') ?? 30) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    const R = (param(L, 'radius') ?? 0.62) / n, k = Math.round(n / 3);
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const p = C.at(ci + di, cj + dj), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        const ang = Math.atan2(dy, dx);
        const rH = 1 + 0.2 * Math.cos(4 * ang + seed);
        const dSq = (dx * dx + dy * dy) * (rH * rH);
        const q = 1 - dSq / (R * R * (0.6 + 0.4 * p.s));
        if (q > 0) best = Math.max(best, (0.6 + 0.4 * p.t) * q * (1.3 - 0.3 * q));
      }
      const wave = 1 - rows + rows * (0.5 + 0.5 * Math.cos(2 * Math.PI * k * (u * ca + v * sa)));
      return best * wave * Math.min(1, Math.max(0, (env(u, v) - 0.35) * 4));
    };
  },
  // 권운: 바람(텍스처 x = 동쪽) 방향으로 긴 띠 + 띠 속 가늘고 긴 평행 결 + 결을 휘는 저주파 휨.
  // (첫 판 — 덩어리 패치 속 짧은 결 — 은 판정기가 적운으로 봤습니다.)
  ci(S, tileKm, seed, L) {
    const bandL = Math.max(1, Math.round(tileKm / (param(L, 'bandLenKm') ?? 12))), bandW = Math.max(2, Math.round(tileKm / (param(L, 'bandWidKm') ?? 2.5)));
    const fibL = Math.max(2, Math.round(tileKm / (param(L, 'fibLenKm') ?? 4))), fibW = Math.max(8, Math.round(tileKm / (param(L, 'fibWidKm') ?? 0.15)));
    const band = fbm2(bandL, bandW, 3, seed), fib = fbm2(fibL, fibW, 2, seed + 7), bend = fbm(3, 3, seed + 11);
    const bendA = (param(L, 'bendKm') ?? 1.5) / tileKm, fp = param(L, 'fibPow') ?? 4;
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, vb = v + (bend(u, v) - 0.5) * 2 * bendA;
      const r = 1 - Math.abs(2 * fib(u, vb) - 1), bandMask = Math.min(1, Math.max(0, (band(u, vb) - 0.42) / 0.25));
      return bandMask * (0.25 + 0.75 * Math.pow(r, fp));
    };
  },
  sc(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonScField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(2, Math.round(tileKm / (param(L, 'spacingKm') ?? 1.8)));
    const C = cells(n, seed, 0.8), warp = fbm(Math.max(4, n * 2), 3, seed + 21), warp2 = fbm(Math.max(4, n * 2), 3, seed + 23);
    const wa = (param(L, 'warp') ?? 0.3) / n, lumps = param(L, 'lumps') ?? 0, gap = param(L, 'gap') ?? 0.5;
    const lumpN = fbm(Math.max(8, n * 4), 3, seed + 29);
    const cl = param(L, 'cluster') ?? 0;
    const clN = cl > 0 ? fbm(Math.max(2, Math.round(tileKm / (param(L, 'clusterKm') ?? 8))), 3, seed + 31) : null;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const env = clN ? Math.min(1, Math.max(0, (clN(u, v) - 0.3) / 0.4)) : 1;
      // 칸 안 잔 덩어리(칸 지름의 1/4 쯤) — 없으면 매끈한 다각형 타일이 됩니다(첫 판).
      const lump = lumps ? 1 - lumps + lumps * Math.min(1, Math.max(0, (lumpN(u, v) - 0.25) * 2)) : 1;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let d1 = 9, d2 = 9, s1 = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), dx = wrapD(u, p.x), dy = wrapD(v, p.y), d = Math.sqrt(dx * dx + dy * dy) * n;
        if (d < d1) { d2 = d1; d1 = d; s1 = p.s; } else if (d < d2) d2 = d;
      }
      const gapM = Math.min(1, (d2 - d1) / gap);
      // 부드러운 코사인 롤 곡선으로 다각형 타일감 제거하고 몽실몽실한 3D 롤/웨이브 형성
      const roll = Math.cos(Math.min(1, d1) * 3.141592 * 0.5);
      // 세포 내부 복합 거품 요철 (Sub-billows within cell: 밋밋한 빵 느낌 파괴)
      const subBillow = 0.8 + 0.2 * Math.cos(d1 * 6.283184);
      const cellF = (0.55 + 0.45 * s1) * gapM * roll * lump * subBillow;
      if (!clN) return cellF;
      // 덮개가 주도: 무리 안은 칸 경계의 얇은 틈만 남기고 칸을 채웁니다(세포별 크기·가운데 강조를 빼야 칸이 가운데만 남지 않음).
      return (1 - cl) * cellF + cl * gapM * (0.85 + 0.15 * lump * subBillow) * env;
    };
  },
  st(S, tileKm, seed) {
    const g = fbm(Math.max(4, Math.round(tileKm / 3)), 4, seed);
    return (x, y) => 0.7 + 0.3 * g((x + 0.5) / S, (y + 0.5) / S);
  },
  // 웅대적운: 수직으로 솟구치는 거대한 대류 탑 복합체 (Cumulus congestus stack)
  cg(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonThermalField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 4)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 11), warp = fbm(Math.max(4, n * 2), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.4) / n, rmax = (param(L, 'radius') ?? 0.6) / n, T = param(L, 'turrets') ?? 8;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const wVal = (warp(u, v) - 0.5) * wa;
      u += wVal; v += (warp(v, u) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = (0.5 + 1.2 * env(p.x, p.y)) * Math.pow(p.s, 0.9);
        const R = rmax * (0.6 + 0.4 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        if (dx * dx + dy * dy > R * R * 2.0) continue;
        const r2 = rng(Math.floor(p.s * 1e9) ^ (seed + 99));
        // 중심 기둥 (Central core updraft)
        const ang0 = Math.atan2(dy, dx);
        const rH0 = 1 + 0.25 * Math.cos(4 * ang0 + seed);
        const q0 = 1 - (dx * dx + dy * dy) * (rH0 * rH0) / (R * R * 0.7);
        if (q0 > 0) best = Math.max(best, s * Math.pow(q0, 0.75));
        // 둘레의 수직 분출 탑들 (Surrounding convective towers)
        for (let t = 1; t <= T; t++) {
          const a = r2() * 6.2832, dist = (0.2 + 0.4 * r2()) * R, Rb = R * (0.3 + 0.3 * r2());
          const ex = dx - Math.cos(a) * dist, ey = dy - Math.sin(a) * dist;
          const ang = Math.atan2(ey, ex);
          const rH = 1 + 0.3 * Math.cos(3 * ang + t * 2.1) + 0.15 * Math.sin(5 * ang);
          const q = 1 - (ex * ex + ey * ey) * (rH * rH) / (Rb * Rb);
          if (q > 0) {
            const h = s * (0.4 + 0.6 * r2()) * Math.pow(q, 0.8);
            best = Math.max(best, h);
          }
        }
      }
      return best;
    };
  },
  // 적란운 탑: 10km 이상 솟구치는 거대한 단열 대류 핵 (Thunderstorm convective chimney)
  cb(S, tileKm, seed, L) {
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 15)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 19), warp = fbm(Math.max(4, n * 2), 4, seed + 29), warp2 = fbm(Math.max(4, n * 2), 4, seed + 33);
    const wa = (param(L, 'warp') ?? 0.3) / n, rmax = (param(L, 'radius') ?? 0.4) / n, T = param(L, 'turrets') ?? 6;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = (0.7 + 0.8 * env(p.x, p.y)) * Math.pow(p.s, 0.7);
        const R = rmax * (0.8 + 0.4 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        const distSq = dx * dx + dy * dy;
        if (distSq > R * R * 2.5) continue;
        // 1. 넓은 빗구름 받침 (Convective shelf base)
        const qBase = 1 - distSq / (R * R * 2.2);
        if (qBase > 0) best = Math.max(best, s * 0.35 * Math.pow(qBase, 0.5));
        // 2. 중심 초거대 대류 기둥 (Central chimney updraft)
        const ang = Math.atan2(dy, dx);
        const rH = 1 + 0.2 * Math.cos(3 * ang + seed) + 0.15 * Math.sin(6 * ang);
        const qCore = 1 - distSq * (rH * rH) / (R * R);
        if (qCore > 0) best = Math.max(best, s * Math.pow(qCore, 0.85));
        // 3. 외곽 격렬한 난류 돔들
        const r2 = rng(Math.floor(p.s * 1e9) ^ (seed + 177));
        for (let t = 0; t < T; t++) {
          const a = r2() * 6.2832, off = (0.3 + 0.4 * r2()) * R, Rb = R * (0.35 + 0.3 * r2());
          const ex = dx - Math.cos(a) * off, ey = dy - Math.sin(a) * off;
          const aT = Math.atan2(ey, ex);
          const rHT = 1 + 0.25 * Math.cos(3 * aT + t * 1.8);
          const qT = 1 - (ex * ex + ey * ey) * (rHT * rHT) / (Rb * Rb);
          if (qT > 0) best = Math.max(best, s * (0.5 + 0.5 * r2()) * Math.pow(qT, 0.9));
        }
      }
      return best;
    };
  },
  // 적란운 모루: 탑과 같은 세포·휨 위에 큰 반지름의 둥근 판 — 바람 방향으로 늘이고 조금 밀어 둡니다.
  cbanvil(S, tileKm, seed, L) {
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 15)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 7), warp = fbm(Math.max(4, n), 3, seed + 13), warp2 = fbm(Math.max(4, n), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.35) / n, rmax = (param(L, 'radius') ?? 0.35) / n, skew = param(L, 'sizeSkew') ?? 1.5;
    const scale = param(L, 'anvilScale') ?? 3, stretch = param(L, 'stretch') ?? 1.2;
    const ang = ((param(L, 'windDeg') ?? 30) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = Math.pow(p.s, skew) * (0.4 + 1.2 * env(p.x, p.y));
        const R = rmax * (0.45 + 0.55 * Math.min(1, s)) * scale;
        // 바람 아래쪽으로 0.3R 밀고, 바람 방향으로 (1+stretch)배 늘입니다.
        const dx = wrapD(u, p.x) - ca * 0.3 * R, dy = wrapD(v, p.y) - sa * 0.3 * R;
        const along = (dx * ca + dy * sa) / (1 + stretch), across = -dx * sa + dy * ca;
        const q = 1 - Math.sqrt(along * along + across * across) / R;
        if (q > 0) best = Math.max(best, Math.min(1, s) * Math.pow(q, 0.5));
      }
      return best;
    };
  },
  // 난층운(비구름): 3중 복합 구조 (거시 먹구름 층 + 빗줄기 버가 샤프트 + 밑면에 찢겨 나부끼는 조각구름 Pannus)
  ns(S, tileKm, seed, L) {
    const baseScale = Math.max(2, Math.round(tileKm / 8));
    const baseOvercast = fbm(baseScale, 4, seed);
    const rainShaftL = Math.max(3, Math.round(tileKm / 3));
    const rainShaftW = Math.max(8, Math.round(tileKm / 0.8));
    const rainShafts = fbm2(rainShaftL, rainShaftW, 3, seed + 13);
    const scudScale = Math.max(6, Math.round(tileKm / 1.5));
    const scudClouds = fbm(scudScale, 4, seed + 37);
    const warp = fbm(Math.max(4, baseScale * 2), 3, seed + 19);
    const windDeg = param(L, 'windDeg') ?? 45;
    const ang = (windDeg * Math.PI) / 180;
    const ca = Math.cos(ang), sa = Math.sin(ang);

    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const wVal = (warp(u, v) - 0.5) * 0.08;
      u += wVal; v += wVal;
      const uRot = u * ca + v * sa, vRot = -u * sa + v * ca;

      // 1. 주 먹구름 기반 (0.6 ~ 1.0)
      const baseD = 0.65 + 0.35 * baseOvercast(u, v);
      // 2. 빗줄기 기둥/버가 샤프트 (강수 밴드)
      const shaft = Math.pow(Math.max(0, rainShafts(uRot, vRot) - 0.25) / 0.75, 1.2);
      // 3. 밑면 아래로 찢겨 나부끼는 하층 조각구름 (Pannus / Fractostratus)
      const scud = Math.pow(Math.max(0, scudClouds(u * 1.5, v * 1.5) - 0.35) / 0.65, 1.4);

      return Math.min(1.0, baseD * (0.8 + 0.35 * shaft) + 0.25 * scud);
    };
  },
  // 고층운·권층운: 큰 규모의 부드러운 판. 권층운은 약한 결(바람 방향)이 조금 섞입니다.
  as(S, tileKm, seed) {
    const g = fbm(Math.max(2, Math.round(tileKm / 6)), 4, seed);
    return (x, y) => 0.6 + 0.4 * g((x + 0.5) / S, (y + 0.5) / S);
  },
  cs(S, tileKm, seed, L) {
    const g = fbm(Math.max(2, Math.round(tileKm / 8)), 3, seed);
    const fibL = Math.max(2, Math.round(tileKm / 6)), fibW = Math.max(8, Math.round(tileKm / 0.4));
    const fib = fbm2(fibL, fibW, 2, seed + 7);
    const amt = param(L, 'rows') ?? 0.25;
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S;
      return (0.65 + 0.35 * g(u, v)) * (1 - amt + amt * fib(u, v));
    };
  },
};

/**
 * 층별 종류·운량 → 날씨 바이트(RGBA8, S×S, 채널 r,g,b,a = 층 0..3). 운량 = 위에서 본 d > 0 면적 비율 —
 * d > 0 인 면적이 운량이 되게 문턱을 잡습니다(아래에서 본 화면 면적과의 차이는 `coverRemap`, §127).
 *
 * 생성기입니다 — 몇 줄마다 yield 해서 `makeGenusWeatherAsync` 가 JS 스레드를 오래 막지 않게 잘라 돕니다(§127:
 * 적운 512² 은 크롬에서 1.3초, 폰 JS 는 그 몇 배 — 그동안 화면이 멈췄습니다). 동기판은 끝까지 한 번에 돕니다.
 * 두 판의 바이트는 같습니다(계산 순서가 같음).
 */
// ───── 연속 형태 생성기(morph) ─────
/** 방위(°, 북 0 동 90)에 가장 가까운 작은 정수 방향 (a, b) ∈ [−3, 3]² — 정수라야 회전한 좌표가 타일 주기를 지킵니다(10~20° 양자화). */
export function intDir(deg: number): [number, number] {
  const r = (deg * Math.PI) / 180, ex = Math.sin(r), ey = Math.cos(r);
  let best: [number, number] = [1, 0], bestCos = -2, bestLen = 9;
  for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
    if (!a && !b) continue;
    const L = Math.hypot(a, b), c = (a * ex + b * ey) / L;
    if (c > bestCos + 1e-6 || (Math.abs(c - bestCos) <= 1e-6 && L < bestLen)) { best = [a, b]; bestCos = c; bestLen = L; }
  }
  return best;
}
/** 방위 deg 로 늘인 주기 fbm — 결 길이 lenKm(바람 방향)·폭 widKm. */
export function alignedFbm(deg: number, lenKm: number, widKm: number, tileKm: number, oct: number, seed: number): F2 {
  const [a, b] = intDir(deg), L = Math.hypot(a, b);
  const f = fbm2(Math.max(1, Math.round(tileKm / (lenKm * L))), Math.max(1, Math.round(tileKm / (widKm * L))), oct, seed);
  return (u, v) => f(a * u + b * v, -b * u + a * v);
}

/**
 * 하나의 생성기: 사인파 판(spectralNoise) ⊕ 보로노이 거품(+ c 가 크면 터렛) ⊕ 얼음 결(alignedFbm), 좌표 비틀기와 전단파.
 *   f = lerp(판, 거품·덮개, smoothstep(0.15, 0.6, c)) → lerp(·, 결, 0.8·ice) → × (1 − w + w·물결)
 * 문턱(면적 = 운량)·d 바이트는 genusWeatherSteps 의 기존 단계가 맡습니다.
 */
export function morphField(S: number, tileKm: number, seed: number, m: MorphParams): FieldPx {
  const cellKm = Math.max(0.2, m.cellKm), c = m.c;
  const n = Math.max(2, Math.round(tileKm / cellKm));
  // 판·덮개는 큰 규모만(파수 상한 8·3) — 스펙트럼 잡음은 파수² 만큼 비싸 폰에서 막힘.
  const sheet = spectralNoise(Math.min(8, Math.max(1, tileKm / (3 * cellKm))), m.aniso, m.aniso > 1.01 ? m.windDeg : null, seed + 1);
  const env = spectralNoise(Math.min(3, Math.max(1, tileKm / (8 * cellKm))), 1, null, seed + 5);
  const wn = Math.min(32, Math.max(4, Math.round(tileKm / (2 * cellKm))));
  const warp = fbm(wn, 3, seed + 11), warp2 = fbm(wn, 3, seed + 13), wa = 0.35 / n;
  const bubbleW = smoothstep(0.15, 0.6, c), turretW = smoothstep(0.6, 1, c);
  const C = cells(n, seed + 3, 0.85);
  const st = Math.sqrt(Math.max(1, m.aniso));
  const wr = (m.windDeg * Math.PI) / 180, ex = Math.sin(wr), ey = Math.cos(wr);
  // 터렛(세포 둘레 부속 봉우리)은 세포마다 한 번만 뽑아 둡니다.
  const T = 6, tur = new Float32Array(n * n * T * 4);
  if (turretW > 0) for (let i = 0; i < n * n; i++) {
    const r = rng((seed ^ (i * 7919 + 17)) | 0);
    for (let t = 0; t < T; t++) { const o = (i * T + t) * 4; tur[o] = r() * 6.2832; tur[o + 1] = 0.3 + 0.35 * r(); tur[o + 2] = 0.35 + 0.25 * r(); tur[o + 3] = 0.6 + 0.4 * r(); }
  }
  const fiber = m.ice > 0.02 ? alignedFbm(m.windDeg, Math.max(2, 3 * cellKm), Math.max(0.12, cellKm / 8), tileKm, 2, seed + 21) : null;
  const band = m.ice > 0.02 ? alignedFbm(m.windDeg, 12, 2.5, tileKm, 3, seed + 23) : null;
  let wk: [number, number] = [0, 0];
  if (m.wave > 0) { const [a, b] = intDir(m.waveDeg), k = Math.max(1, Math.round(tileKm / (2.5 * cellKm) / Math.hypot(a, b))); wk = [a * k, b * k]; }
  const bubbleAt = (u: number, v: number) => {
    const ci = Math.floor(u * n), cj = Math.floor(v * n);
    let best = 0;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const I = ci + di, J = cj + dj, p = C.at(I, J), idx = (((J % n) + n) % n) * n + (((I % n) + n) % n);
      const dx = wrapD(u, p.x), dy = wrapD(v, p.y);
      const R = (0.62 / n) * (0.6 + 0.4 * p.s), h = 0.55 + 0.45 * p.t;
      const al = (dx * ex + dy * ey) / st, ac = (-dx * ey + dy * ex) * st;
      const q0 = 1 - (al * al + ac * ac) / (R * R);
      if (q0 > 0) best = Math.max(best, h * Math.sqrt(q0));
      if (turretW > 0 && q0 > -1) {
        for (let t = 0; t < T; t++) {
          const o = (idx * T + t) * 4, tx = al - Math.cos(tur[o]) * tur[o + 1] * R, ty = ac - Math.sin(tur[o]) * tur[o + 1] * R, rb = tur[o + 2] * R;
          const qt = 1 - (tx * tx + ty * ty) / (rb * rb);
          if (qt > 0) best = Math.max(best, turretW * h * tur[o + 3] * Math.sqrt(qt));
        }
      }
    }
    return best;
  };
  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + (warp(u0, v0) - 0.5) * wa, v = v0 + (warp2(u0, v0) - 0.5) * wa;
    const sh = sheet(u, v);
    let f = bubbleW > 0 ? sh + (bubbleAt(u, v) * (0.5 + env(u0, v0)) - sh) * bubbleW : sh;
    if (fiber && band) {
      const r = 1 - Math.abs(2 * fiber(u, v) - 1), bm = Math.min(1, Math.max(0, (band(u, v) - 0.42) / 0.25));
      f += (bm * (0.25 + 0.75 * r * r * r * r) * (0.5 + sh) - f) * 0.8 * m.ice;
    }
    if (m.wave > 0) f *= 1 - m.wave + m.wave * (0.5 + 0.5 * Math.cos(6.2831853 * (wk[0] * u + wk[1] * v)));
    return f;
  };
}

/** 연속 손잡이 → 층 손잡이(단면·소광·모양 잡음). c 0 판 · 0.5 층적운 · 1 적운 사이 선형 보간, 단면은 돔(mode 0) 하나(셰이더 그대로). */
const MORPH_SHEET: Partial<GenusParams> = { base: 0.05, top: 0.05, edge: 2, ao: 0.5, domePow: 1, densityScale: 0.2, shapeAmount: 0.15, shapeDetailAmount: 0.1, topQuantile: 0.6 };
const MORPH_KEYS = ['base', 'top', 'edge', 'ao', 'domePow', 'densityScale', 'shapeAmount', 'shapeDetailAmount', 'topQuantile'] as const;
export function morphShapeOpts(m: MorphParams): Partial<GenusParams> {
  const anchor = (g: 'sc' | 'cu') => ({ ...GENUS[g], topQuantile: GENUS[g].topQuantile ?? 0.997 });
  const [a, b, t] = m.c <= 0.5 ? [MORPH_SHEET, anchor('sc'), m.c / 0.5] : [anchor('sc'), anchor('cu'), (m.c - 0.5) / 0.5];
  const out: Partial<GenusParams> = { mode: 0 };
  for (const k of MORPH_KEYS) { const x = a[k] as number, y = b[k] as number; out[k] = Math.round((x + (y - x) * t) * 1e4) / 1e4; }
  return out;
}
/** 운량 역표도 같은 보간(판 = 항등, sc·cu 는 §127 표). 재측정 전까지 근사입니다. */
export function morphCoverIn(m: MorphParams, cover: number): number {
  const sc = genusCoverIn('sc', cover), cu = genusCoverIn('cu', cover);
  return m.c <= 0.5 ? cover + (sc - cover) * (m.c / 0.5) : sc + (cu - sc) * ((m.c - 0.5) / 0.5);
}

