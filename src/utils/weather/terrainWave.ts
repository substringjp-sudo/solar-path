/**
 * terrainWave.ts — 지형이 만드는 **연직속도 장**(산악파, Smith 1980 선형 이론)을 푸리에 변환으로 풉니다(2026-12-18, 실험).
 *
 * 왜: 기상 PDE · 근거리 성장 PDE 의 지형 항은 지면 값 w = v · ∇h 하나뿐이라 구름 높이에서도 산 사면 바로 위에서만 오르내렸습니다.
 * 실제로는 안정한 대기가 산을 넘으며 **파동**을 만들어 높이에 따라 위상이 기울고(풍상 쪽으로), 산 뒤로 물결이 이어집니다
 * (모자구름 · 렌즈구름 · 파상운, 좁은 언덕은 높이 올라가면 사라짐).
 *
 * 식(정역학 근사 없이, 균일한 바람 U · 부력 진동수 N, 부시네스크):
 *   ĥ(k,l) = FFT[h(x,y)],  σ = U·k + V·l (지형에 대해 본 진동수),  K² = k² + l²
 *   m² = K² (N²/σ² − 1)  →  N² > σ² 면 위로 나아가는 파 m = sign(σ) K √(N²/σ² − 1), 아니면 높이에 따라 줄어듦 e^{−K√(1−N²/σ²) z}
 *   ŵ(k,l,z) = i σ ĥ e^{i m z},  w(x,y,z) = IFFT[ŵ]
 * z = 0 에서 ŵ = i σ ĥ = FFT[U·∇h] — 지금의 지면 항과 정확히 같음(판정 [2]).
 * σ → 0 근처(바람과 나란한 능선)는 m 이 발산하므로 σ_reg² = σ² + (0.02 N)² 로 m 만 묶습니다(진폭은 σ 그대로라 그 성분은 어차피 작음).
 *
 * 계산은 지형 · 바람 · N 이 바뀔 때만(매 프레임 아님): 128² 정방향 1 번 + 높이마다 역방향 1 번.
 * 판정: `tools/shader-preview/verify-terrain-wave.js`.
 */

/** 제자리 복소 FFT(기수 2). inverse 면 1/n 을 곱합니다. */
export function fft1d(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** n×n 복소 배열(행 우선, 행 = y) 2차원 FFT. */
export function fft2d(re: Float64Array, im: Float64Array, n: number, inverse: boolean): void {
  const r = new Float64Array(n), c = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) { r[x] = re[y * n + x]; c[x] = im[y * n + x]; }
    fft1d(r, c, inverse);
    for (let x = 0; x < n; x++) { re[y * n + x] = r[x]; im[y * n + x] = c[x]; }
  }
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { r[y] = re[y * n + x]; c[y] = im[y * n + x]; }
    fft1d(r, c, inverse);
    for (let y = 0; y < n; y++) { re[y * n + x] = r[y]; im[y * n + x] = c[y]; }
  }
}

/** 지형 스펙트럼 — 지형이 바뀔 때만 한 번. 격자 (x 동, y 북), 칸 cellM 미터, n 은 2 의 거듭제곱. */
export interface TerrainSpectrum { n: number; cellM: number; re: Float64Array; im: Float64Array }

export function terrainSpectrum(hM: ArrayLike<number>, n: number, cellM: number): TerrainSpectrum {
  const re = new Float64Array(n * n), im = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) re[i] = Number.isFinite(hM[i]) ? hM[i] : 0;
  fft2d(re, im, n, false);
  return { n, cellM, re, im };
}

/**
 * 높이 zsM(지상 위 m)마다 연직속도 장 w(m/s) 또는 공기 덩이 연직 변위 η(m) (n×n, 행 = y 북쪽으로).
 * U, V 는 지형 위 바람(m/s, 동 · 북), N 은 부력 진동수(1/s).
 * 구름은 w 가 큰 곳이 아니라 **η 가 큰 곳**(파 마루, 가장 많이 들어 올려진 공기)에 생깁니다 — 정상 파에서 w = (U·∇)η 라
 * 둘은 4 분의 1 파장 어긋남(Agnesi 능선 λz/4: w 최대는 풍상 18 km, η 최대는 풍상 10 km). 렌즈구름이 제자리에 서 있는 까닭.
 */
export function waveWAtHeights(spec: TerrainSpectrum, U: number, V: number, N: number, zsM: readonly number[]): Float32Array[] {
  return waveFieldAtHeights(spec, U, V, N, zsM, 'w');
}
export function waveEtaAtHeights(spec: TerrainSpectrum, U: number, V: number, N: number, zsM: readonly number[]): Float32Array[] {
  return waveFieldAtHeights(spec, U, V, N, zsM, 'eta');
}

function waveFieldAtHeights(spec: TerrainSpectrum, U: number, V: number, N: number, zsM: readonly number[], kind: 'w' | 'eta'): Float32Array[] {
  const { n, cellM } = spec;
  const dk = (2 * Math.PI) / (n * cellM);
  const sig0 = 0.02 * Math.max(N, 1e-4);
  const out: Float32Array[] = [];
  const re = new Float64Array(n * n), im = new Float64Array(n * n);
  for (const z of zsM) {
    for (let j = 0; j < n; j++) {
      const l = (j <= n / 2 ? j : j - n) * dk;
      for (let i = 0; i < n; i++) {
        const k = (i <= n / 2 ? i : i - n) * dk, idx = j * n + i;
        const sigma = U * k + V * l, K = Math.hypot(k, l);
        if (K === 0 || sigma === 0) { re[idx] = 0; im[idx] = 0; continue; }
        const s2 = sigma * sigma + sig0 * sig0, ratio = (N * N) / s2;
        // e^{i m z}: 나아가는 파는 위상 회전, 줄어드는 파는 감쇠
        let er: number, ei: number;
        if (ratio > 1) { const m = Math.sign(sigma) * K * Math.sqrt(ratio - 1); er = Math.cos(m * z); ei = Math.sin(m * z); }
        else { er = Math.exp(-K * Math.sqrt(1 - ratio) * z); ei = 0; }
        // ŵ = i σ ĥ e^{imz},  η̂ = ĥ e^{imz}
        const hr = spec.re[idx], hi = spec.im[idx];
        const ar = kind === 'w' ? -sigma * hi : hr, ai = kind === 'w' ? sigma * hr : hi;
        re[idx] = ar * er - ai * ei; im[idx] = ar * ei + ai * er;
      }
    }
    fft2d(re, im, n, true);
    const w = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) w[i] = re[i];
    out.push(w);
  }
  return out;
}

/**
 * 부력 진동수 N(1/s) — 예보 기압면 기온 단면에서 지면 위 0~3 km 평균 감률로: N² = (g/T)(dT/dz + Γd).
 * 단면이 없거나 이상하면 표준 대기 값(감률 6.5 K/km → N ≈ 0.011). 0.004~0.025 로 묶음(포화 · 역전 극단 방지).
 */
export function buoyancyFrequency(heightsM: readonly number[] | undefined, tempsC: readonly number[] | undefined, groundM: number): number {
  const G = 9.81, GD = 0.0098;
  const pts: { z: number; t: number }[] = [];
  if (heightsM && tempsC) for (let i = 0; i < Math.min(heightsM.length, tempsC.length); i++) {
    const z = heightsM[i] - groundM;
    if (Number.isFinite(z) && Number.isFinite(tempsC[i]) && z >= -50 && z <= 3500) pts.push({ z, t: tempsC[i] });
  }
  let lapse = -0.0065, tMean = 280;
  if (pts.length >= 2) {
    let sz = 0, st = 0, szz = 0, szt = 0;
    for (const p of pts) { sz += p.z; st += p.t; szz += p.z * p.z; szt += p.z * p.t; }
    const nP = pts.length, den = nP * szz - sz * sz;
    if (den > 1e-6) { lapse = (nP * szt - sz * st) / den; tMean = st / nP + 273.15; }
  }
  const n2 = (G / tMean) * (lapse + GD);
  return Math.min(0.025, Math.max(0.004, Math.sqrt(Math.max(0, n2))));
}
