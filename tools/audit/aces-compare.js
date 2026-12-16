// 표시 경로 D2-b: 컴포저 톤맵(three ACESFilmic = Hill 근사 + 입출력 행렬 + 입력 ÷0.6)과
// 지면 atm_tonemapACES(Narkowicz 근사, 행렬 없음)를 같은 입력에서 비교. CPU 수식만(GPU 불필요).
//   node tools/audit/aces-compare.js
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const IN = [[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]];   // 열 우선 표기를 행으로 푼 것(three mat3 는 열 우선)
const OUT = [[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]];
const mul = (M, v) => M.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const fit = v => v.map(x => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081));
const composer = (c, E = 1) => mul(OUT, fit(mul(IN, c.map(x => x * E / 0.6)))).map(x => clamp(x));
const narkowicz = c => c.map(x => clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
const srgb = x => x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const sat = c => { const m = Math.max(...c), n = Math.min(...c); return m > 1e-6 ? (m - n) / m : 0; };
const f = (v, d = 3) => v.map(x => x.toFixed(d)).join(' ');

console.log('[회색 램프] 입력 x(노출 곱한 뒤) → 출력(선형) · sRGB 8비트. 컴포저(E=1) 대 지면(Narkowicz)');
console.log('x'.padEnd(8), '컴포저'.padEnd(8), '지면'.padEnd(8), '비(지면/컴포저)', ' sRGB컴포저 sRGB지면');
for (const x of [0.001, 0.003, 0.01, 0.03, 0.06, 0.1, 0.18, 0.3, 0.5, 1, 2, 4, 8, 16]) {
  const a = composer([x, x, x])[1], b = narkowicz([x, x, x])[1];
  console.log(String(x).padEnd(8), a.toFixed(4).padEnd(8), b.toFixed(4).padEnd(8), (b / Math.max(a, 1e-9)).toFixed(3).padEnd(14), String(Math.round(srgb(a) * 255)).padStart(5), String(Math.round(srgb(b) * 255)).padStart(8));
}
// 같은 중간 회색을 내려면 지면이 입력에 곱해야 하는 배율(= 노출 환산 상수): 출력이 같아지는 x_g/x_c
console.log('\n[회색 등가 배율] 컴포저 출력과 같은 출력을 내는 Narkowicz 입력 ÷ 컴포저 입력');
for (const x of [0.01, 0.05, 0.1, 0.18, 0.3, 0.6, 1, 2, 4]) {
  const t = composer([x, x, x])[1]; let lo = 1e-6, hi = 64;
  for (let i = 0; i < 60; i++) { const m = Math.sqrt(lo * hi); if (narkowicz([m, m, m])[1] < t) lo = m; else hi = m; }
  console.log(' x', String(x).padEnd(5), '→ 지면 입력', lo.toFixed(4), ' 배율', (lo / x).toFixed(3));
}
console.log('\n[색 입력] 같은 입력(선형)에서 두 곡선의 색 — 채도(max−min)/max · 휘도');
const cols = { '낮하늘(파랑)': [0.25, 0.4, 0.9], '노을(주황)': [1.2, 0.45, 0.12], '노을(진한 빨강)': [0.8, 0.12, 0.03], '구름(흰, 밝음)': [3, 3, 3.1], '숲(어두운 초록)': [0.03, 0.06, 0.02], '눈(밝은 회청)': [1.8, 1.9, 2.1] };
for (const [k, c] of Object.entries(cols)) for (const e of [0.5, 1, 3]) {
  const cc = c.map(x => x * e), a = composer(cc), b = narkowicz(cc);
  console.log(k.padEnd(14), 'x', String(e).padEnd(3), '컴포저', f(a), '채도', sat(a).toFixed(2), '휘도', lum(a).toFixed(3), '| 지면', f(b), '채도', sat(b).toFixed(2), '휘도', lum(b).toFixed(3));
}
