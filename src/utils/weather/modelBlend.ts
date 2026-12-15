/**
 * 여러 예보 모델의 시간별 값을 하나로 섞습니다.
 *
 * ## 왜 (§56 에서 잰 것)
 *
 * 앱은 `models=` 를 안 붙여 Open-Meteo 의 기본값 `best_match` 를 받고 있었습니다.
 * 위성 관측 일사를 기준으로 30일 · 10지역 · 2,959시각을 재 보니 **넷 중 가장
 * 나빴습니다**(투과율 τ 오차 23.4 대 ecmwf 18.4 · icon 19.3 · gfs 23.8).
 *
 * 특히 **짙게 흐린 하늘에서 `best_match` 는 τ 를 +34 만큼 맑은 쪽으로 틀립니다.**
 * 맑음(τ 1.0)에서 완전흐림(0.25)까지 전 구간이 0.75 이니 전 구간의 45% 입니다.
 * 같은 시각 ecmwf 는 +13, icon 은 +8 이었습니다. "흐린 날은 거의 못 맞춘다" 가
 * 이것이었습니다.
 *
 * | 조합 | τ 오차 | 짙은흐림 편향 |
 * |---|---|---|
 * | best_match (예전) | 23.4 | +33.7 |
 * | icon 단독 | 19.3 | +8.1 |
 * | **ecmwf+icon** | **16.8** | **+10.3** |
 * | ecmwf+icon+gfs | 17.3 | +9.5 |
 * | best_match+ecmwf+icon | 16.8 | +18.1 |
 *
 * ⚠ **`best_match` 를 섞으면 안 됩니다.** 블렌드에 넣는 순간 짙은 흐림 편향이
 * +10.3 에서 +18.1 로 되레 나빠집니다. 아래 `FILL_MODEL` 로 요청에 들어가긴
 * 하지만 **섞이지는 않습니다** — 다른 둘이 아예 안 주는 변수를 메우는 데만 씁니다.
 *
 * ## 왜 산술평균인가
 *
 * τ 공간에서 섞는 쪽이 아주 조금 낫습니다(τ오차 16.74 대 16.73 로 사실상 같고,
 * 짙은 흐림에서만 편향 +10.52 대 +11.83). 그런데 τ = 1 − 0.75·(N/100)^3.4 는
 * **기둥 전체**의 운량에 대해 세운 관계이고, 앱이 쓰는 것은 **층별**
 * (low/mid/high) 운량입니다. 층별로도 그 변환이 맞는지는 **재지 못했습니다**
 * (위성 일사는 기둥 합이라 층을 못 가립니다). 검증 안 된 비선형 변환을 층에
 * 갖다 쓰느니, 총운량에서 똑같이 좋았던 산술평균을 씁니다.
 *
 * ## 어떻게 쓰나
 *
 * 요청에 `BLEND_MODELS_PARAM` 을 붙이면 Open-Meteo 가 변수 이름에 모델 이름을
 * 접미사로 답니다(`cloud_cover_mid_ecmwf_ifs025`). `blendHourly()` 가 그것을
 * 다시 접미사 없는 이름으로 되돌려 주므로 **호출부는 안 바뀝니다.**
 */

/** 섞을 모델. 이 둘의 값만 평균에 들어갑니다. */
export const BLEND_MODELS = ['ecmwf_ifs025', 'icon_seamless'] as const;

/**
 * 위 둘이 **아예 안 주는** 변수를 메우는 모델. 평균에는 절대 안 들어갑니다.
 *
 * 지금 이것이 필요한 변수는 `visibility` 하나입니다 — ecmwf·icon 둘 다
 * 24시간 전부 null 을 돌려줍니다. 시정은 하늘의 뿌연 정도와 구름 배치에
 * 쓰이므로(SkyScene3D · cloudPlacement · Visualizer) 잃으면 맑은 날이
 * 실제보다 뿌옇게 그려집니다.
 *
 * ⚠ 다만 호출 수 때문에 **큰 요청에는 안 붙입니다**(`BLEND_MODELS_PARAM` 주석).
 * 시정은 관측점 1점 요청(`fetchLayerWinds`)에서 따로 받습니다. 이 상수와
 * 아래 대체 논리는 그 길이 막혔을 때를 위해 남겨 둡니다.
 */
export const FILL_MODEL = 'best_match';

/**
 * 요청 URL 에 그대로 이어 붙일 수 있는 `&models=...` 조각.
 *
 * ⚠ **`FILL_MODEL` 은 여기 안 들어갑니다.** Open-Meteo 는 변수 10개를 넘기면
 * 호출 수를 늘려 셉니다("more than 10 weather variables ... are considered
 * multiple API calls", 15변수 = 1.5회). 모델 하나가 늘 때마다 변수 수가
 * 그만큼 곱해지므로, 8변수 요청에 모델을 셋 붙이면 24변수 = **2.4회**가
 * 됩니다. 둘만 붙이면 16변수 = 1.6회입니다.
 *
 * 그래서 `best_match` 는 요청에서 뺐고, 그것만 주던 `visibility` 는
 * `fetchLayerWinds` 의 **관측점 1점 요청에 얹었습니다**(이미 늘 함께 날아가고
 * 변수가 6개뿐이라 10 미만 — 공짜입니다). 시정은 원래 관측점에서만 쓰입니다.
 *
 * `blendHourly` 의 `FILL_MODEL` 대체 논리는 그대로 둡니다 — 지금은 안 쓰이지만
 * 틀린 논리가 아니고, 나중에 다시 붙일 때를 위해 판정도 남겨 둡니다.
 */
export const BLEND_MODELS_PARAM = `&models=${BLEND_MODELS.join(',')}`;

/** 접미사를 떼어 낼 때 쓸 모델 이름들. 긴 것부터 봐야 안전합니다. */
const ALL_MODELS: string[] = [...BLEND_MODELS, FILL_MODEL]
  .slice()
  .sort((a, b) => b.length - a.length);

type HourlyRaw = Record<string, unknown> | null | undefined;

const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** 앙상블 모델 간 분산(1σ)을 보존할 변수 목록 — 자료동화의 동적 배경오차 공분산(B_ens)에 쓰입니다. */
const SPREAD_VARS = new Set([
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
]);

/**
 * 접미사 붙은 이름을 `{ base, model }` 로 가릅니다.
 * 아는 모델의 접미사가 없으면 `model` 이 null 입니다(그대로 통과시킬 이름).
 */
const splitKey = (key: string): { base: string; model: string | null } => {
  for (const m of ALL_MODELS) {
    const suffix = `_${m}`;
    if (key.length > suffix.length && key.endsWith(suffix)) {
      return { base: key.slice(0, -suffix.length), model: m };
    }
  }
  return { base: key, model: null };
};

/**
 * 여러 모델이 섞여 든 `hourly` 를 접미사 없는 하나로 되돌립니다.
 *
 * 변수마다 이 차례로 정합니다:
 *   1. 접미사 없는 값이 이미 있으면 그대로 씁니다(모델을 안 붙인 응답 ·
 *      아카이브 응답 · 모델 하나만 요청한 응답이 이 꼴입니다).
 *   2. `BLEND_MODELS` 중 **실제로 값이 있는** 것들을 시각별로 평균합니다.
 *      한 모델이 그 시각에 null 이면 나머지로만 냅니다. 전부 null 인 시각은
 *      null 로 둡니다 — 0 으로 메우면 "구름 없음" 이라고 거짓말하게 됩니다.
 *   3. 둘 다 그 변수를 아예 안 주면 `FILL_MODEL` 값을 씁니다.
 *
 * 숫자가 아닌 배열(문자열 `time` 등)은 1번에서 그대로 지나갑니다.
 */
export const blendHourly = (
  raw: HourlyRaw,
  includeSpread = true,
): Record<string, unknown> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;

  const rawObj = raw as Record<string, unknown>;
  const keys = Object.keys(rawObj);
  const out: Record<string, unknown> = {};
  let byModel: Map<string, Map<string, unknown>> | null = null;

  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    const { base, model } = splitKey(key);
    if (model === null) {
      out[base] = rawObj[key];
    } else {
      if (!byModel) byModel = new Map();
      let slot = byModel.get(base);
      if (!slot) { slot = new Map(); byModel.set(base, slot); }
      slot.set(model, rawObj[key]);
    }
  }

  // 아카이브·단일 모델 응답(접미사 없음)은 즉시 반환
  if (!byModel) return out;

  for (const [base, slot] of byModel) {
    if (base in out) continue;

    // 2. 섞을 모델 중 값이 있는 것들.
    const parts: number[][] = [];
    for (let mIdx = 0; mIdx < BLEND_MODELS.length; mIdx++) {
      const arr = slot.get(BLEND_MODELS[mIdx]);
      if (Array.isArray(arr)) {
        for (let i = 0; i < arr.length; i++) {
          if (isNum(arr[i])) {
            parts.push(arr as number[]);
            break;
          }
        }
      }
    }

    if (parts.length > 0) {
      let len = 0;
      for (let p = 0; p < parts.length; p++) if (parts[p].length > len) len = parts[p].length;
      const merged = new Array<number | null>(len);
      const wantSpread = includeSpread && parts.length >= 2 && SPREAD_VARS.has(base);
      const spread = wantSpread ? new Array<number | null>(len) : null;
      if (parts.length === 2) {
        const a0 = parts[0], a1 = parts[1];
        for (let i = 0; i < len; i++) {
          const v0 = a0[i], v1 = a1[i];
          const ok0 = isNum(v0), ok1 = isNum(v1);
          if (ok0 && ok1) {
            const mean = 0.5 * (v0 + v1);
            merged[i] = mean;
            if (spread) spread[i] = Math.round(Math.abs(v0 - v1) * 5) / 10; // 2개 표본 표준편차 = |v0 - v1| / 2
          } else if (ok0) {
            merged[i] = v0;
            if (spread) spread[i] = null;
          } else if (ok1) {
            merged[i] = v1;
            if (spread) spread[i] = null;
          } else {
            merged[i] = null;
            if (spread) spread[i] = null;
          }
        }
      } else {
        for (let i = 0; i < len; i++) {
          let sum = 0, n = 0;
          for (let p = 0; p < parts.length; p++) { const v = parts[p][i]; if (isNum(v)) { sum += v; n++; } }
          const mean = n > 0 ? sum / n : null;
          merged[i] = mean;
          if (spread) {
            if (mean != null && n >= 2) {
              let sq = 0;
              for (let p = 0; p < parts.length; p++) { const v = parts[p][i]; if (isNum(v)) sq += (v - mean) * (v - mean); }
              spread[i] = Math.round(Math.sqrt(sq / n) * 10) / 10;
            } else {
              spread[i] = null;
            }
          }
        }
      }
      out[base] = merged;
      if (spread) out[`${base}_spread`] = spread;
      continue;
    }

    // 3. 아무도 안 주면 메움 모델.
    const fill = slot.get(FILL_MODEL);
    if (Array.isArray(fill)) out[base] = fill;
  }

  return out;
};
