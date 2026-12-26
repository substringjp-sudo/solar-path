/** seasonalSnow.ts — 날짜 · 위치 · 고도 · 관측으로 땅에 쌓인 눈(덮인 비율 · 설선)을 정하는 식. 지형 · 건물 · 구름 아래 땅 반사가 같이 씀. */
export function dayOfYearOf(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / 86400000);
}

export interface SeasonalSnowState {
  /** 0(여름·무설) ~ 1(한겨울·적설) 전체 적설 강도 */
  snowCover: number;
  /** 설선 해발 고도(m) — 이 고도 위쪽부터 눈이 쌓이며, 음수면 해수면 평지까지 눈이 덮입니다. */
  snowLineM: number;
  /** 설선 전이 폭 반경(m) */
  snowBeltM: number;
  /** 북반구 +1, 남반구 -1 (응달 북사면/남사면 적설 고도 보정용) */
  latSign: number;
}

/** 지면과 건물에 눈이 실제로 쌓이기 시작하는 최소 적설량 문턱(cm)과 완전히 덮이는 적설량(cm). */
export const MIN_SNOW_ACCUM_CM = 1.0;
export const FULL_SNOW_ACCUM_CM = 4.5;

export const smoothStep = (v: number, e0: number, e1: number): number => {
  const t = Math.max(0, Math.min(1, (v - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * 한 번 눈이 쌓이면 겨우내 녹지 않고 유지되는 다설 지역·상시 설원 지대의 기후학적 잔설 깊이(cm)를 추정합니다.
 * - 서울·도쿄 등 일반 중위도 저지대는 겨울에도 0 cm 를 반환해 실제 눈이 1.0 cm 이상 쌓인 날에만 눈이 보입니다.
 * - 반면 (1) 고위도·한대 영구/계절 설원(|lat| >= 42.5° 또는 한겨울 해수면 평균 기온 영하권: 홋카이도, 시베리아, 캐나다, 북유럽 등),
 *   (2) 해양성·지형성 대표 다설 벨트(일본 호쿠리쿠·니가타·도호쿠 동해안, 한국 태백산맥·대관령·영동 고지대·울릉도),
 *   (3) 겨울철 영하 고산 지대는 눈이 오지 않는 맑은 날에도 쌓인 눈이 사라지지 않고 유지됩니다.
 */
function estimatePersistentRegionSnowCm(args: {
  lat: number;
  lon?: number;
  elevM: number;
  winterSeason: number;
  tClimSea: number;
  localTempC: number;
}): number {
  const { lat, lon, elevM, winterSeason, tClimSea, localTempC } = args;
  if (winterSeason <= 0.05 || localTempC > 6.5) return 0;

  const absLat = Math.abs(lat);
  const deepWinter = smoothStep(winterSeason, 0.35, 0.90);

  // 1) 고위도·한대 계절 설원 (삿포로·하코다테 등 |lat| >= 41.5° 및 한겨울 기후 기온 <= -1.8°C)
  // 서울(37.5°N, 한겨울 tClimSea ≈ -0.6°C)은 0 이며, 홋카이도(43°N, tClimSea ≈ -4.5°C)나 북유럽·캐나다는 5~25 cm 잔설 유지
  const subarcticColdW = smoothStep(-1.8 - tClimSea, 0, 5.5) * smoothStep(absLat, 40.5, 44.0);
  const subarcticSnowCm = subarcticColdW * deepWinter * 18.0;

  // 2) 해양성·지형성 다설 벨트 (Sea-effect / Orographic Heavy-Snow Belts)
  let heavySnowBeltCm = 0;
  if (typeof lon === 'number' && Number.isFinite(lon) && lat > 0) {
    // (a) 일본 동해안 다설 지대: 호쿠리쿠(가나자와·도야마·후쿠이 북부) ~ 니가타 ~ 도호쿠 ~ 홋카이도 서안
    const inJapanSnowCountry =
      smoothStep(lat, 35.6, 36.6) * (1 - smoothStep(lat, 45.5, 46.5)) *
      smoothStep(lon, 135.8, 136.5) * (1 - smoothStep(lon, 141.8, 143.2));
    // 호쿠리쿠 평지는 한겨울(deepWinter > 0.5, 기온 <= 4°C)에 잔설이 남고, 니가타·아오모리·산간은 겨우내 두꺼운 설원 유지
    const jpLatBoost = 0.45 + 0.55 * smoothStep(lat, 36.8, 40.5);
    const jpElevBoost = 1.0 + smoothStep(elevM, 120, 700) * 1.4;
    const jpColdGate = smoothStep(4.5 - localTempC, 0, 3.5);
    heavySnowBeltCm = Math.max(
      heavySnowBeltCm,
      inJapanSnowCountry * deepWinter * jpLatBoost * jpElevBoost * jpColdGate * 8.5,
    );

    // (b) 한국 태백산맥·대관령·영동 산간(해발 450m 이상) 및 울릉도 다설 지대
    const inTaebaekMtn =
      smoothStep(lat, 36.8, 37.4) * (1 - smoothStep(lat, 38.8, 39.5)) *
      smoothStep(lon, 128.3, 128.6) * (1 - smoothStep(lon, 129.4, 129.8)) *
      smoothStep(elevM, 420, 750);
    const inUlleungdo =
      smoothStep(lat, 37.40, 37.46) * (1 - smoothStep(lat, 37.56, 37.62)) *
      smoothStep(lon, 130.78, 130.84) * (1 - smoothStep(lon, 130.96, 131.02));
    const krColdGate = smoothStep(3.8 - localTempC, 0, 3.0);
    heavySnowBeltCm = Math.max(
      heavySnowBeltCm,
      Math.max(inTaebaekMtn * 12.0, inUlleungdo * 7.5) * deepWinter * krColdGate,
    );
  }

  // 3) 겨울철 고산·산악 상시 잔설 (관측점 자체가 영하 산악 고도에 위치할 때)
  const localClimTempC = tClimSea - 0.0065 * elevM;
  const mountainSnowW = smoothStep(elevM, 550, 1150) * smoothStep(-0.8 - localClimTempC, 0, 3.5);
  const mountainSnowCm = mountainSnowW * deepWinter * 10.0;

  return Math.max(subarcticSnowCm, heavySnowBeltCm, mountainSnowCm);
}

/**
 * 계절(날짜·위도·경도)과 기상(실제 지면 잔설 `snowDepthCm`·기온·강수)을 결합해 적설 상태와 산악 설선 고도를 계산합니다.
 * - 눈이 그친 뒤 맑은 날에도 지면에 이미 쌓여 있는 잔설(`obs.snowDepthCm`, Open-Meteo `snow_depth` 및 적분 수지)이 `1.0 cm` 이상이면 녹기 전까지 그대로 눈이 유지됩니다.
 * - 눈이 쌓이면 겨우내 사라지지 않는 다설 지역(홋카이도·호쿠리쿠·니가타·대관령/태백산맥·울릉도·고위도 설원·고산 지대)은 기후학적 잔설층이 반영되어 한겨울 내내 설원이 유지됩니다.
 * - 반면 일반 저지대·도심에서 누적 적설량이 `MIN_SNOW_ACCUM_CM (1.0 cm)` 미만일 때는 눈이 조금 날려도 바닥에 쌓이지 않고(`snowCover = 0`) 원래 지형·건물 색을 유지합니다.
 */
export function computeSeasonalSnowState(args: {
  date: Date;
  latitude: number;
  longitude?: number;
  obsElevM?: number;
  obs?: { t2mC?: number; precipitation?: number; snowDepthCm?: number } | null;
  metar?: { snowing?: boolean; wx?: string | null } | null;
}): SeasonalSnowState {
  const { date, latitude, longitude, obsElevM = 0, obs, metar } = args;
  const metarHeavySnow =
    typeof metar?.wx === 'string' && /(?:^|\s)\+(?:SH|BL|DR|FZ)?(?:SN|SG|GS|PL)(?:\s|$)/.test(metar.wx);
  const lat = Number.isFinite(latitude) ? latitude : 37.5;
  const latSign = lat >= 0 ? 1 : -1;
  const absLat = Math.min(85, Math.abs(lat));
  const doy = dayOfYearOf(date);
  // 북반구 한겨울 중심 1월 22일(DOY 22), 남반구 한겨울 중심 7월 23일(DOY 204)
  const peakWinterDoy = lat >= 0 ? 22 : 204;
  const seasonCos = Math.cos(((doy - peakWinterDoy) / 365.25) * Math.PI * 2);

  // 계절 적설 계수: 여름~초가을(seasonCos <= -0.05)에는 0, 늦가을~겨울~초봄에 0→1 부드럽게 상승
  const sRaw = Math.max(0, Math.min(1, (seasonCos + 0.05) / 0.80));
  const winterSeason = sRaw * sRaw * (3 - 2 * sRaw);

  // 위도·계절 기반 해수면 기후 평균 기온(°C)
  const tMeanSea = 26.8 - 0.24 * absLat - 0.0045 * absLat * absLat;
  const tAmpSea = 1.5 + 17.5 * Math.min(1, Math.pow(absLat / 46, 1.15));
  const tClimSea = tMeanSea - tAmpSea * seasonCos;

  const elevM = Math.max(0, Number.isFinite(obsElevM) ? obsElevM : 0);
  const obsT2m = obs?.t2mC;
  const hasMatchingObsT =
    typeof obsT2m === 'number' &&
    Number.isFinite(obsT2m) &&
    Math.abs(tClimSea - (obsT2m + 0.0065 * elevM)) < 13;
  const tSeaC = hasMatchingObsT
    ? 0.55 * tClimSea + 0.45 * (obsT2m + 0.0065 * elevM)
    : tClimSea;

  const precip = typeof obs?.precipitation === 'number' && Number.isFinite(obs.precipitation) ? obs.precipitation : 0;
  const localTempC = hasMatchingObsT ? obsT2m! : (tClimSea - 0.0065 * elevM);

  // 1) 기상 모델 지면 잔설(`obs.snowDepthCm`: 눈이 그친 뒤에도 남아 있는 적설 깊이) + 강한 강설 추정
  const weatherSnowDepthCm =
    typeof obs?.snowDepthCm === 'number' && Number.isFinite(obs.snowDepthCm)
      ? obs.snowDepthCm
      : (localTempC <= 0.8 && precip >= 1.2 ? precip * 0.95 : 0);
  // 2) 다설 지역·고위도·산악 상시 잔설 깊이
  const regionSnowDepthCm = estimatePersistentRegionSnowCm({
    lat,
    lon: longitude,
    elevM,
    winterSeason,
    tClimSea,
    localTempC,
  });
  const effectiveSnowDepthCm = Math.max(weatherSnowDepthCm, regionSnowDepthCm, metarHeavySnow ? 2.5 : 0);

  if (winterSeason <= 0.001 && effectiveSnowDepthCm < MIN_SNOW_ACCUM_CM) {
    return { snowCover: 0, snowLineM: 6000, snowBeltM: 180, latSign };
  }

  // 특정 적설량(MIN_SNOW_ACCUM_CM = 1.0 cm) 이상일 때만 평지·건물 적설(snowCover)이 켜집니다.
  // 이미 두껍게 쌓인 눈(>= 5 cm)은 낮 기온이 영상(3~7°C)으로 올라가도 갑자기 사라지지 않도록 적설 두께에 비례해 융설 감쇠 한계를 높입니다.
  let snowCover = 0;
  if (effectiveSnowDepthCm >= MIN_SNOW_ACCUM_CM) {
    const tAccum = Math.max(0, Math.min(1, (effectiveSnowDepthCm - MIN_SNOW_ACCUM_CM) / (FULL_SNOW_ACCUM_CM - MIN_SNOW_ACCUM_CM)));
    const accumCurve = tAccum * tAccum * (3 - 2 * tAccum);
    const meltLimitC = 2.8 + Math.min(6.5, effectiveSnowDepthCm * 0.65);
    const meltDamp = localTempC <= 1.0 ? 1 : Math.max(0, 1 - (localTempC - 1.0) / Math.max(1.5, meltLimitC - 1.0));
    snowCover = Math.min(0.94, (0.24 + 0.70 * accumCurve) * meltDamp);
  }

  // 산악 설선(snowLineM): 평지 적설이 없는 날에도 겨울철 높은 산봉우리(중위도 약 1,100~1,450m 이상, 다설 지대는 더 낮음)에는 잔설이 남아 있게 합니다.
  const freezeElevM = Math.max(0, tSeaC / 0.0065);
  const alpineFloorM = Math.max(650, 2650 - absLat * 36 - (regionSnowDepthCm > 0.5 ? 350 : 0));
  const baseAlpineLineM = Math.max(alpineFloorM, freezeElevM + 520 - winterSeason * 280);
  const accumPullM = snowCover > 0 ? Math.min(1, snowCover / 0.45) * (baseAlpineLineM - (elevM - 200)) : 0;
  const snowLineM = Math.max(-450, Math.min(5500, baseAlpineLineM - accumPullM));
  const snowBeltM = Math.max(260, Math.min(460, 420 - snowCover * 140));

  return { snowCover, snowLineM, snowBeltM, latSign };
}
