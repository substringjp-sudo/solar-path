/** cloudGenus.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import { mulberry32 as rng, smoothstep } from '../../utils/math';
import { GenusLayer, fp, param } from './cloudGenusParams';
import { FieldPx, bilinearPow2, evalFbm2, fbm, makeFbm2Data } from './cloudGenusNoise';
import { alignedFbm, intDir, spectralNoise } from './cloudGenusFields';

/**
 * 안정층 판 구름의 무늬(2026-11-13) — 소용돌이 대신 상층 대기의 원리로:
 *  1) 습윤 패치: 수백 km 규모로 천천히 올라가는 공기(온난 전선 앞 등)가 만드는 넓은 덮개 — 30 km 규모의 부드러운 잡음.
 *  2) 줄무늬: 층 위아래 바람 차이(전단 ΔU)가 무늬를 그 방향으로 늘림. 늘임 A = 2 + ΔU/(3 m/s) (2~8), 폭 약 4 km, 약하게(판 구름은 거의 고른 회색).
 *  3) 물결(파상운): 안정층(부력 진동수 N)에 전단이 걸리면 중력파 — 파장 λ = 2π·ΔU/N (2~15 km), 마루는 전단에 수직.
 *     세기는 리처드슨 수 Ri = N²/(ΔU/Δz)² 가 작을수록 셈(Ri 3 이상 거의 없음, 0.5 에서 최대).
 * 모든 파수는 타일 정수 파수라 경계가 이어짐. 값이 클수록 구름 — 뒤의 운량 문턱이 그대로 씀.
 */
/**
 * 상층 권운·권층운 연속체 무늬 — 저층 소용돌이(flowCore) 없이 상층 유체역학 요소로 합성:
 *  1) 국지 생성핵(2D cellEnv·microMottle)과 대규모 곡선 사행 왜곡(macroWarp + swirl)으로 일직선 직조감 제거
 *  2) 강한 연직 전단·낮은 베일에서는 굽어진 빙정 붓터치(실털형, 비등방 2.5~3.5:1)가 살아남
 *  3) 높은 베일·약한 전단에서는 광역 습윤 패치(moist)와 부드러운 2D 확산 덩어리로 하늘에 퍼짐
 *  4) 성층 안정도(N)·리처드슨 수(Ri)에 따른 중력파 물결도 휘어진 좌표 위에서 약하게 적용
 */
function cirrusField(S: number, tileKm: number, seed: number, L: GenusLayer): FieldPx {
  const o = (L.opts ?? {}) as Record<string, number | undefined>;
  const su = o.shearU ?? 0, sv = o.shearV ?? 0, dzKm = Math.max(0.3, o.shearDzKm ?? 2);
  const dU = Math.hypot(su, sv) / 3.6;
  const wu = o.windU ?? 0, wv = o.windV ?? 0, wSpd = Math.hypot(wu, wv) / 3.6;
  const fbDeg = param(L, 'windDeg') ?? 30;
  const windDeg = wSpd > 0.5 ? ((Math.atan2(wu, wv) * 180) / Math.PI + 360) % 360 : fbDeg;
  const shearDeg = dU > 1 ? ((Math.atan2(su, sv) * 180) / Math.PI + 360) % 360 : windDeg;
  const N = Math.min(0.03, Math.max(0.003, o.flowN ?? 0.01));
  const sh = dU / (dzKm * 1000);
  const Ri = (N * N) / Math.max(sh * sh, 1e-10);
  const veil = Math.min(1, Math.max(0, fp(L, 'flowVeil') ?? 0.25));
  // 강한 연직 전단(jet/shear) 또는 상층 제트풍일수록 긴 실털·갈고리(Uncinus)·갈비뼈(Vertebratus) 꼬리 성분이 뚜렷해집니다.
  const jetDrive = Math.max(dU, wSpd * 0.45);
  const shearFib = Math.min(1, Math.max(0.35, (jetDrive - 1.5) / 9));

  const [sa, sb] = intDir(shearDeg), sL = Math.hypot(sa, sb);
  const [ta, tb] = intDir(windDeg), tL = Math.hypot(ta, tb);
  // intDir 벡터 길이(sL ≤ 4.24)가 커질수록 u,v 워프가 횡방향으로 증폭돼 띠가 매듭처럼 꼬이므로 길이로 정규화
  const dirNorm = 1 / Math.max(1, sL * 0.65);

  // 완만한 상층 기류 곡률(S자 굽힘)만 남기고 소용돌이 꼬임 최소화
  // 저주파 성분(wa* · moist)은 Nyquist 파수 <= 10 이므로 64×64 격자에 1회 계산 뒤 쌍선형 보간해 화소당 비용을 크게 낮춤
  const macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  const swirlU = makeFbm2Data(3, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(3, 2, 2, seed + 23, 101);
  const waMacro = (0.068 - 0.020 * veil) * dirNorm;
  const waSwirl = (0.014 - 0.005 * veil) * dirNorm;

  const moist = spectralNoise(Math.max(1, tileKm / 28), 1, null, seed + 1);
  const WG = 64, WM = 63;
  const warpDu = new Float32Array(WG * WG), warpDv = new Float32Array(WG * WG), moistG = new Float32Array(WG * WG);
  for (let gy = 0; gy < WG; gy++) {
    const v0 = gy / WG;
    for (let gx = 0; gx < WG; gx++) {
      const u0 = gx / WG, p = gy * WG + gx;
      warpDu[p] = (evalFbm2(macroWarpU, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlU, u0, v0) - 0.5) * waSwirl;
      warpDv[p] = (evalFbm2(macroWarpV, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlV, u0, v0) - 0.5) * waSwirl;
      moistG[p] = moist(u0, v0);
    }
  }

  // 2D 생성핵 덩어리 및 잔구름 얼룩
  const cellEnv = makeFbm2Data(2, 2, 3, seed + 29, 101);
  const microMottle = makeFbm2Data(4, 3, 2, seed + 31, 101);
  // 하늘을 길게 가로지르는 주 권운 띠(streakD · tuftD)와 갈고리·갈래 깃털(wispD · branchPosD · branchNegD)
  // 주의: 1 - |2f - 1| 등고선 추출은 봉우리(f > 0.5) 한가운데를 파내어 2줄 평행 레일/지문 무늬를 만들므로
  // 양(+)의 봉우리 추출(smoothstep peak)만 사용하여 속이 꽉 차고 끝이 붓터치처럼 풀리는 자연스러운 권운 다발을 만듭니다.
  const streakD = makeFbm2Data(Math.max(1, Math.round(tileKm / (22.0 * sL))), Math.max(2, Math.round(tileKm / (3.4 * sL))), 3, seed + 3, 131);
  const tuftD = makeFbm2Data(Math.max(1, Math.round(tileKm / (24.0 * tL))), Math.max(2, Math.round(tileKm / (3.8 * tL))), 3, seed + 7, 131);
  const wispD = makeFbm2Data(Math.max(1, Math.round(tileKm / (18.0 * sL))), Math.max(3, Math.round(tileKm / (2.0 * sL))), 2, seed + 17, 131);
  // 갈고리권운(Cirrus uncinus) & 갈비뼈권운(Vertebratus) 완만한 J-곡선 횡방향 변조 격자
  const ribD = makeFbm2Data(Math.max(2, Math.round(tileKm / (9.0 * sL))), Math.max(2, Math.round(tileKm / (9.0 * sL))), 2, seed + 27, 131);
  const [b1a, b1b] = intDir((shearDeg + 14) % 360), b1L = Math.hypot(b1a, b1b);
  const branchPosD = makeFbm2Data(Math.max(1, Math.round(tileKm / (16.0 * b1L))), Math.max(3, Math.round(tileKm / (2.3 * b1L))), 2, seed + 37, 131);
  const [b2a, b2b] = intDir((windDeg + 346) % 360), b2L = Math.hypot(b2a, b2b);
  const branchNegD = makeFbm2Data(Math.max(1, Math.round(tileKm / (16.0 * b2L))), Math.max(3, Math.round(tileKm / (2.3 * b2L))), 2, seed + 43, 131);

  // 등고선 구멍(hollow ring)이 없는 양(+)의 봉우리 붓터치 함수
  const peak = (val: number, lo: number, hi: number, p: number) => Math.pow(smoothstep(lo, hi, val), p);

  const lamKm = Math.min(16, Math.max(4.5, (2 * Math.PI * Math.max(dU, 3)) / N / 1000));
  const kk = Math.max(1, Math.round(tileKm / lamKm / sL));
  const wA = 0.04 * (1 - 0.5 * veil) * smoothstep(3, 0.5, Ri);
  const ph = rng(seed + 5)() * 6.2832;
  const needSheet = veil > 1e-4;
  const needFilament = veil < 0.9999 || shearFib > 0.15;

  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
    const v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);

    const m = bilinearPow2(moistG, WG, WM, u0, v0);
    const ce = evalFbm2(cellEnv, u, v);
    const cellMask = smoothstep(0.14, 0.72, ce);
    // 생성핵에서 뻗어나갈수록 횡방향으로 살짝 퍼지는 완만한 부채꼴 왜곡(splay)
    const splay = (ce - 0.5) * 0.045 + (m - 0.5) * 0.025;

    let mm = 0, brush = 0, streamer = 0;
    if (needSheet || (needFilament && cellMask > 0)) {
      const su = sa * u + sb * v, sv = -sb * u + sa * v + splay;
      const tu = ta * u + tb * v, tv = -tb * u + ta * v - splay * 0.85;
      mm = evalFbm2(microMottle, u, v);
      const stVal = evalFbm2(streakD, su, sv);
      const tfVal = evalFbm2(tuftD, tu, tv);
      brush = 0.52 * tfVal + 0.48 * stVal;
      const pStreak = peak(stVal, 0.22, 0.86, 1.18);
      const pTuft = peak(tfVal, 0.22, 0.86, 1.18);
      streamer = 0.56 * pStreak + 0.44 * pTuft;
    }

    let filament = 0;
    if (needFilament) {
      if (cellMask > 0) {
        const patchyMix = 0.26 * ce + 0.14 * mm + 0.60 * (0.50 * brush + 0.50 * streamer);
        let filCell = patchyMix;
        if (shearFib > 1e-4) {
          const suBase = sa * u + sb * v, svBase = -sb * u + sa * v + splay * 0.75;
          // Uncinus J-갈고리 궤적: 생성핵(ce 높음)에서 꼬리(ce 낮음)로 갈수록 전단 하류로 완만하게 휘어짐
          const tailFrac = Math.pow(Math.max(0, 1 - ce), 1.6);
          const ribMod = evalFbm2(ribD, suBase, svBase) - 0.5;
          const suHook = suBase - 0.045 * shearFib * tailFrac;
          const svHook = svBase + (0.055 * tailFrac + 0.024 * ribMod) * shearFib;
          const b1u = b1a * u + b1b * v, b1v = -b1b * u + b1a * v + splay * 0.65 + 0.040 * shearFib * tailFrac;
          const b2u = b2a * u + b2b * v, b2v = -b2b * u + b2a * v - splay * 0.65 - 0.036 * shearFib * tailFrac;
          const pMain = peak(evalFbm2(wispD, suHook, svHook), 0.22, 0.86, 1.22);
          const pPos = peak(evalFbm2(branchPosD, b1u, b1v), 0.24, 0.88, 1.25);
          const pNeg = peak(evalFbm2(branchNegD, b2u, b2v), 0.24, 0.88, 1.25);
          const ribEnv = 0.80 + 0.20 * smoothstep(0.25, 0.75, ribMod + 0.5);
          const branchPlume = Math.max(pMain, 0.86 * pPos * ribEnv, 0.84 * pNeg * ribEnv);
          const feathery = (0.28 + 0.72 * (0.54 * streamer + 0.46 * brush)) * (0.42 * pMain + 0.40 * branchPlume + 0.18 * (0.5 * pPos + 0.5 * pNeg));
          filCell += (feathery - patchyMix) * shearFib;
        }
        filament = cellMask * filCell + (1 - cellMask) * (0.18 * m + 0.10 * streamer);
      } else {
        filament = 0.18 * m + 0.08 * ce;
      }
    }

    // 퍼지는 베일 성분: 직선 줄무늬 거의 없이 넓은 습윤장 + 뭉근한 2D 얼룩 + 아주 희미한 곡선 결
    const sheet = needSheet ? (0.56 * m + 0.24 * ce + 0.12 * mm + 0.08 * brush) : 0;

    // 기저 베일(sheet)과 국지 깃털(filament) 공존: veil 이 커져도 깃털을 단순 평균으로 지우지 않고,
    // 패치 마스크가 높은 구역에는 전단(shearFib)에 비례하는 깃털 능선을 베일 위에 덧얹습니다.
    const baseMix = filament + (sheet - filament) * veil;
    const featherPatch = smoothstep(0.32, 0.78, ce) * smoothstep(0.28, 0.72, 0.55 * m + 0.45 * brush);
    const coexistBoost = veil * (1 - 0.35 * veil) * shearFib * featherPatch * Math.max(0, filament - sheet * 0.62) * 0.95;

    const w = wA > 0 ? wA * (0.5 + 0.5 * Math.cos(6.2831853 * kk * (sa * u + sb * v) + ph)) : 0;
    return baseMix + coexistBoost + w * (0.35 + 0.65 * m);
  };
}

export function stratiformField(S: number, tileKm: number, seed: number, L: GenusLayer): FieldPx {
  if (L.genus === 'ci') return cirrusField(S, tileKm, seed, L);
  const o = (L.opts ?? {}) as Record<string, number | undefined>;
  const su = o.shearU ?? 0, sv = o.shearV ?? 0, dzKm = Math.max(0.3, o.shearDzKm ?? 2);
  const dU = Math.hypot(su, sv) / 3.6;                       // m/s
  const N = Math.min(0.03, Math.max(0.003, o.flowN ?? 0.01));
  const sh = dU / (dzKm * 1000);
  const Ri = (N * N) / Math.max(sh * sh, 1e-10);
  const wu = o.windU ?? 0, wv = o.windV ?? 0, wSpd = Math.hypot(wu, wv) / 3.6;
  const dirDeg = dU > 1 ? ((Math.atan2(su, sv) * 180) / Math.PI + 360) % 360 : ((Math.atan2(wu, wv) * 180) / Math.PI + 360) % 360;
  const A = Math.min(8, Math.max(2, 2 + dU / 3));
  // 강풍·강전단 고층운(as)·권층운(cs): 밋밋한 안개판 대신 바람에 깎인 비대칭 날개/렌즈형 능선과 빗살 꼬리(virga wing)가 발현되도록 가중치 산출
  const jetW = Math.min(1, Math.max(0, (Math.max(dU, wSpd * 0.45) - 3.5) / 13));
  // 24 km 타일이 k=1 단일 사인파(한쪽은 맑음·반대쪽은 매끈한 거대 벽)로 갈라지지 않게 2~3파장 + 도메인 워프 + 중/소규모 패치를 섞습니다.
  const moist = spectralNoise(Math.max(2, tileKm / 12), 1, null, seed + 1);
  const macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  const swirlU = makeFbm2Data(4, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(4, 2, 2, seed + 23, 101);
  const WG = 64, WM = 63;
  const warpDu = new Float32Array(WG * WG), warpDv = new Float32Array(WG * WG);
  const waM = 0.14 + 0.05 * jetW, waS = 0.05 * jetW;
  for (let gy = 0; gy < WG; gy++) {
    const v0 = gy / WG;
    for (let gx = 0; gx < WG; gx++) {
      const u0 = gx / WG, idx = gy * WG + gx;
      warpDu[idx] = (evalFbm2(macroWarpU, u0, v0) - 0.5) * waM + (evalFbm2(swirlU, u0, v0) - 0.5) * waS;
      warpDv[idx] = (evalFbm2(macroWarpV, u0, v0) - 0.5) * waM + (evalFbm2(swirlV, u0, v0) - 0.5) * waS;
    }
  }
  const patch = makeFbm2Data(Math.max(3, Math.round(tileKm / 6)), Math.max(3, Math.round(tileKm / 6)), 3, seed + 17, 101);
  const fine = makeFbm2Data(Math.max(5, Math.round(tileKm / 3.0)), Math.max(5, Math.round(tileKm / 3.0)), 2, seed + 29, 101);
  // 주기 격자 기반 비등방 fbm 으로 수백 개 사인파 적분(spectralNoise)을 대체해 CPU 비용을 크게 줄임.
  const stria = alignedFbm(dirDeg, Math.min(24, 4.5 * A), 4.2, tileKm, 3, seed + 3);
  const wingFbm = alignedFbm((dirDeg + 18) % 360, Math.min(24, 3.8 * A), 2.6, tileKm, 2, seed + 37);
  const lamKm = Math.min(15, Math.max(3.5, (2 * Math.PI * Math.max(dU, 3)) / N / 1000));
  const [a, b] = intDir(dirDeg), kk = Math.max(1, Math.round(tileKm / lamKm / Math.hypot(a, b)));
  const wA = 0.12 * smoothstep(3, 0.5, Ri);
  const ph = rng(seed + 5)() * 6.2832;
  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
    const v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);
    const m = moist(u, v);
    const p = evalFbm2(patch, u, v);
    const fn = evalFbm2(fine, u, v);
    const st = stria(u, v);
    const baseSheet = 0.46 * m + 0.24 * p + 0.16 * fn + 0.14 * st;
    let out = baseSheet;
    if (jetW > 1e-3) {
      // 바람맞이 앞전은 예리하게 솟고 뒤쪽으로 갈퀴·날개처럼 뻗는 비대칭 전단 능선(등고선 구멍 없이 양의 봉우리만 추출)
      const tailShift = Math.pow(Math.max(0, 1 - p), 1.35) * 0.14 * jetW;
      const wg = wingFbm(u - tailShift * 0.6, v + tailShift);
      const wingPeak = Math.pow(smoothstep(0.26, 0.80, st), 1.30);
      const streakPeak = Math.pow(smoothstep(0.30, 0.82, wg), 1.40);
      const shearedWing = (0.32 + 0.68 * m) * (0.50 * wingPeak + 0.34 * streakPeak + 0.16 * fn);
      out += (shearedWing - baseSheet) * (0.60 * jetW);
    }
    const w = wA > 0 ? wA * (0.5 + 0.5 * Math.cos(6.2831853 * kk * (a * u + b * v) + ph)) : 0;
    return out + w * (0.35 + 0.65 * m);
  };
}

