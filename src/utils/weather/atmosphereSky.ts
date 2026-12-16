/** atmosphere.ts 분할 조각 — 같은 모양으로 atmosphere.ts 가 다시 내보냅니다. */
import { directBeamRGB, airMass, clamp01, getApparentAltitude, type RGB } from './sunsetPhysics';
import { EARTH_RADIUS_KM } from '../earth';
import { getTuning } from './skyTuning';
import { AtmosphereParams, EARTH_RADIUS_KM_ATM, SCALE_HEIGHT_KM, GROUND_DARKEN, GROUND_FADE_DEG, MIE_G, MIE_GAIN, NIGHT_SKY, OZONE_TAU, RAYLEIGH_GAIN, SCATTER_HEIGHT_HORIZON, TRANSMITTANCE_MIN_SUN_ALT, TWILIGHT_WARM_MIX, earthShadowHeightKm, earthShadowLit, earthShadowLitMS, hgPhase, ozoneAirMass, rayleighPhase, tauMieRGB, tauRayleighRGB } from './atmosphereParams';

/**
 * 두 (방위, 고도) 방향 사이의 각거리 — `skyRadiance`의 `gammaDeg` 인자를
 * 만드는 데 씁니다.
 *
 * 구면 코사인 법칙입니다. 빌보드 조명(`cloudPlacement.ts`)이 이미 인라인으로
 * 같은 식을 쓰고 있었는데, 덱 조명(3단계)에도 같은 식이 필요해져 여기로
 * 올렸습니다 — 두 곳이 따로 구현하면 하늘색이 갈라집니다.
 */
export function angularSeparationDeg(
  az1Deg: number,
  elev1Deg: number,
  az2Deg: number,
  elev2Deg: number
): number {
  const azDiffRad = ((az2Deg - az1Deg + 540) % 360 - 180) * (Math.PI / 180);
  const e1 = (elev1Deg * Math.PI) / 180;
  const e2 = (elev2Deg * Math.PI) / 180;
  const cosGamma = Math.sin(e1) * Math.sin(e2) + Math.cos(e1) * Math.cos(e2) * Math.cos(azDiffRad);
  return (Math.acos(Math.max(-1, Math.min(1, cosGamma))) * 180) / Math.PI;
}

/**
 * 임의의 시선 방향에 대한 하늘 복사휘도 (linear RGB).
 *
 * @param viewElevDeg 시선 고도각 (지평선 0, 천정 90)
 * @param gammaDeg    시선과 태양 사이 각거리
 * @param sunAltDeg   태양 고도
 */
export function skyRadiance(
  viewElevDeg: number,
  gammaDeg: number,
  sunAltDeg: number,
  p: AtmosphereParams,
  /**
   * 관측 지점의 고도 (km). 0이면 지상 — 스카이돔·지형이 쓰는 값입니다.
   *
   * **구름의 주변광에는 반드시 그 층의 고도를 넘겨야 합니다.** 10km 권운이
   * 보는 하늘은 지상에서 보는 하늘이 아닙니다. 두 가지가 다릅니다.
   *
   *  - **지평선이 내려앉습니다** (`acos(R/(R+h))`, 10km에서 3.2°). 그 구름에는
   *    해가 아직 떠 있는데 지상 하늘을 주면 이미 깊은 박명입니다.
   *  - **위쪽 공기가 얇습니다.** 산란할 질량이 줄어듭니다.
   *
   * 이걸 안 넘겨서 실제로 회귀가 났습니다: 박명 조명을 물리대로 파랗게
   * 고쳤더니, 상층 구름이 **지상의** 깊은 파란 하늘을 주변광으로 받아
   * "높은 층이 늦게까지 붉게 남는" 성질이 사라졌습니다 (붉은기 봉우리
   * 상층 -6° → -1°). 빔은 그대로 붉은데 주변광이 이긴 것입니다.
   */
  observerAltKm: number = 0
): RGB {
  const cosGamma = Math.cos((gammaDeg * Math.PI) / 180);

  // 고도가 있으면 그 지점에서 본 태양 고도로 바꿉니다 (지평선 내려앉음).
  const dipDeg = observerAltKm > 0
    ? (Math.acos(EARTH_RADIUS_KM_ATM / (EARTH_RADIUS_KM_ATM + observerAltKm)) * 180) / Math.PI
    : 0;
  const sunAltHere = sunAltDeg + dipDeg;
  // 그 고도 위에 남은 공기 기둥.
  const elevScaleHere = observerAltKm > 0
    ? p.elevScale * Math.exp(-observerAltKm / SCALE_HEIGHT_KM)
    : p.elevScale;

  // 시선 방향 대기 두께 — 지평선으로 갈수록 급증(공기가 두꺼워짐)
  const mView = airMass(Math.max(viewElevDeg, -0.8));
  // 태양광이 산란 지점까지 오는 경로의 두께.
  // 지평선 아래에서는 상층 대기가 조명되므로 색은 하한에서 고정합니다.
  const sunAltForT = Math.max(sunAltHere, TRANSMITTANCE_MIN_SUN_ALT);
  /**
   * 박명 조명이 지나는 **공기의 얇기**.
   *
   * 해가 지면 지구 그림자가 아래에서 위로 올라오고, 하늘을 밝히는 빛은
   * 그림자 위 — 즉 훨씬 **얇은 공기** — 를 지나 들어옵니다. 그런데 오존층은
   * 22km에 있어서 그 높이까지는 온전히 통과합니다.
   *
   * 이 비대칭이 **박명 하늘이 파란 이유**입니다. 공기(Rayleigh)는 청색을
   * 가장 많이 걷어내는데 그 공기가 얇아지고, 적색을 걷어내는 오존은 그대로
   * 남습니다. 그래서 조명 자체가 파래집니다.
   *
   * 예전에는 태양 경로 대기질량을 지평선 값에 얼려 두기만 했습니다
   * (`TRANSMITTANCE_MIN_SUN_ALT`). 그러면 조명이 언제까지나 지표를 스치는
   * 붉은 빛으로 남아, 박명 하늘이 파래지지 못하고 **올리브색**이 됩니다.
   *
   *   δ=2° → 0.63,  δ=4° → 0.16,  δ=6° → 0.016
   */
  const litAirFrac = sunAltHere >= 0
    ? 1
    : Math.exp(-earthShadowHeightKm(-sunAltHere) / SCALE_HEIGHT_KM);
  // 시선 고도가 높을수록 산란점이 높아 → 햇빛이 통과하는 대기가 얇아집니다.
  const t = clamp01(viewElevDeg / getTuning().scatterHeightKneeDeg);
  const smooth = t * t * (3 - 2 * t);
  const shZen = getTuning().scatterHeightZenith;
  const hFrac = SCATTER_HEIGHT_HORIZON + (shZen - SCATTER_HEIGHT_HORIZON) * smooth;
  const mSun = airMass(sunAltForT) * Math.exp(-hFrac);
  // 다중산란은 하늘 전역에서 오므로 훨씬 약하게 감쇠시킵니다.
  const mSunMS = Math.min(mSun, Math.max(getTuning().msAirmassCap, mSun * getTuning().msAirmassFrac));

  const tR = tauRayleighRGB(elevScaleHere);
  const tM = tauMieRGB(p.betaMie, p.angstrom, elevScaleHere);
  const ozAM = ozoneAirMass(Math.max(sunAltForT, 0.5), sunAltHere);
  const ozScale = p.ozoneDU / 300;
  /**
   * **시선 방향** 오존 경로.
   *
   * 오랫동안 오존은 태양 경로에만 걸려 있었습니다. 그런데 지평선을 볼 때
   * 내 눈까지 오는 빛도 오존층을 거의 접선으로 통과합니다 — 여기서 배수가
   * 10을 넘고, τ가 [0.48, 0.26, 0.02]입니다. 적색만 28% 깎이는 크기인데
   * 통째로 빠져 있었습니다.
   *
   * 그래서 박명 지평선이 **올리브색**이 됐습니다. 산란광은 원래 붉게
   * 물든 빛인데, 그 붉은 쪽을 걷어낼 항이 없으니 R과 G가 비슷해지고
   * B만 낮은 누런 초록이 남습니다 (2G/(R+B)가 천정 0.9 대 지평선 1.44).
   * 실제 박명 지평선이 파란 것은 이 흡수 때문입니다.
   *
   * 태양 경로 쪽의 `twilight` 배율은 여기 쓰지 않습니다. 그것은 해가
   * 지평선 아래로 내려가며 **햇빛이** 접선으로 길어지는 기하이고, 관측자의
   * 시선이 길어지는 것과는 다른 사정입니다.
   */
  const ozAMView = Math.max(0, ozoneAirMass(viewElevDeg, 0).single - ozoneAirMass(90, 0).single);

  const pR = rayleighPhase(cosGamma) * RAYLEIGH_GAIN;
  const pM = hgPhase(cosGamma, MIE_G) * MIE_GAIN;

  /**
   * 조명 투과율 — **색은 얇은 공기 경로에서, 밝기는 예전 경로에서** 가져옵니다.
   *
   * 두 항을 그냥 곱하면 고도를 두 번 셉니다. 그림자가 h까지 오르면 빛이
   * 지나는 공기도 `exp(-h/H)`로 얇아지고(소광 감소 → **밝아짐**), 산란할
   * 공기 질량도 같은 `exp(-h/H)`로 줄어듭니다(→ 어두워짐). 앞의 것만
   * 넣으면 청색 소광이 e^3.9 = 49배나 풀려서, 재 보니 해가 진 **뒤에**
   * 지평선이 더 밝아졌습니다 (0° 대비 -2°에서 1.2배).
   *
   * 그래서 역할을 나눕니다.
   *
   *  - **밝기**는 `earthShadowLit`/`earthShadowLitMS`가 전담합니다. 이 둘은
   *    실제 렌더 화면에 맞춰 척도고도를 고른 값이라(위 주석의 표) 건드리면
   *    이미 검증된 박명 밝기 곡선이 통째로 흔들립니다.
   *  - **색**만 얇은 공기 경로에서 가져옵니다. 휘도를 옛 경로에 맞춰
   *    정규화하므로 밝기는 그대로이고 색상만 바뀝니다.
   *
   * 이 분리가 박명 하늘을 파랗게 만듭니다. 얇아지는 것은 공기뿐이고
   * 오존층(22km)은 그림자 위에 남아 그대로 통과하므로, 적색을 걷어내는
   * 항만 살아남습니다.
   */
  const LUM_W = [0.2126, 0.7152, 0.0722];
  const tSunRGB: number[] = [];
  const tSunMsRGB: number[] = [];
  /** 두꺼운 경로(그림자 높이를 안 뺀) 투과율. 정규화용 휘도 말고 색 자체를
   *  아래 다중산란 물듦 항에 씁니다. */
  const tSunThickRGB: number[] = [];
  let lumThin = 0, lumThick = 0, lumThinMS = 0, lumThickMS = 0;
  for (let c = 0; c < 3; c++) {
    const tauZ = tR[c] + tM[c];
    const oz = OZONE_TAU[c] * ozScale * ozAM.single;
    const ozMS = OZONE_TAU[c] * ozScale * ozAM.multi;
    const thin = Math.exp(-tauZ * mSun * litAirFrac - oz);
    const thick = Math.exp(-tauZ * mSun - oz);
    const thinMS = Math.exp(-tauZ * mSunMS * litAirFrac - ozMS);
    const thickMS = Math.exp(-tauZ * mSunMS - ozMS);
    tSunRGB.push(thin);
    tSunMsRGB.push(thinMS);
    tSunThickRGB.push(thick);
    lumThin += LUM_W[c] * thin;
    lumThick += LUM_W[c] * thick;
    lumThinMS += LUM_W[c] * thinMS;
    lumThickMS += LUM_W[c] * thickMS;
  }
  const normS = lumThick / Math.max(1e-12, lumThin);
  const normMS = lumThickMS / Math.max(1e-12, lumThinMS);

  // 태양이 지평선 아래로 내려가면 하층 대기가 지구 그림자에 들어갑니다.
  // 지평선 아래의 어두워짐은 **전부** 이 항이 담당합니다 — 위의 mSun은
  // TRANSMITTANCE_MIN_SUN_ALT=0 에서 얼어 색만 유지합니다.
  const sunLit = earthShadowLit(sunAltHere);
  const sunLitMS = earthShadowLitMS(sunAltHere);

  /**
   * 박명 지평선의 "따뜻한 원천" 혼합 비율.
   *
   * 다중산란 항(`multi`)은 등방적이라 원래 천정 파랑을 지킵니다. 문제는
   * 그 색을 지평선 근처, 시민박명(-1°~-6°)에서도 그대로 쓰면 **하늘 자체가
   * 초록으로 뜬다는 것**입니다 (실측: 태양 -3°, 시선 1°에서 색상각 146°).
   *
   * 실제로는 해가 진 뒤에도 태양 쪽 지평선은 한동안 따뜻한 색으로 남습니다
   * — 서쪽 멀리서 대기를 접선으로 길게 통과해 온 빛(잔광, afterglow)이기
   * 때문입니다. 사진 3장(EXIF로 확인한 태양고도 -1.9°~+1.4°, 전부 태양
   * 방향)이 전부 따뜻한 색이고, `docs/TWILIGHT.md` 5-E절도 태양 -4°
   * 지평선의 목표를 `rgb(241,199,0)`(금색)로 적어 뒀습니다. 5-G절은
   * -8°에서도 목표가 "탁한 주황"이라고 남겨 뒀습니다 — 파란 것은 태양
   * **반대편**(지구 그림자대)이지 태양 쪽이 아닙니다.
   *
   * 시선이 지평선에 가까울수록, 해가 낮을수록 커집니다. `sunAltDeg`(지상
   * 기준)를 쓰는 이유는 `sunAltHere`(관측 고도에서 본 태양고도)를 쓰면
   * 고도가 높을수록 혼합비가 작아져 "높은 곳 공기가 더 오래 따뜻하다"는
   * 성질이 뒤집히기 때문입니다.
   *
   * ⚠ 시선 고도 문턱은 **12°**입니다. 30°로 뒀더니 "10km 위에서 내려다본
   * 공기가 지상보다 따뜻하다"는 별개의 성질(고도별 주변광 검사, elev=15°)
   * 과 충돌했습니다 — mSun 이 관측 고도에 따라 갈리는데(높은 관측자는
   * 태양이 덜 가라앉아 mSun 이 작음) 혼합비는 지상 기준으로 고정해 두니,
   * 지상 쪽만 크게 데워지고 10km 쪽은 거의 안 데워져 비율이 뒤집혔습니다.
   * 실제 사진·이 앱의 렌더가 이 항을 필요로 하는 곳은 시선이 지평선에
   * 바짝 붙은 곳(카메라 FOV 하단)이라, 문턱을 좁혀도 목표는 그대로
   * 맞습니다.
   */
  const twilightWarmMix =
    clamp01((-sunAltDeg - 1) / 5) * clamp01(1 - viewElevDeg / 12) * TWILIGHT_WARM_MIX;
  // multi 의 색을 이 쪽으로 기울일 때 쓸 원천. tSunThickRGB(그림자 높이를
  // 안 뺀 감쇠, 즉 단일산란과 같은 성격의 "길게 물든" 색)를 multi 와 같은
  // 휘도로 맞춥니다 — 섞어도 밝기(박명 밝기 곡선)는 그대로고 색만 바뀝니다.
  const warmScale = lumThickMS / Math.max(1e-12, lumThick);

  // ── 다중산란 색의 방위각 감쇠 ──────────────────────────────────────
  //
  // 세 채널을 먼저 구한 뒤 휘도 쪽으로 섞습니다 — 채널 하나만 보고는
  // 중성이 뭔지 알 수 없기 때문입니다. ATMOSPHERE_GLSL 의 같은 자리와
  // **같은 식이어야 합니다.**
  const msWashed = [0, 0, 0];
  {
    for (let c = 0; c < 3; c++) {
      const cold = tSunMsRGB[c] * normMS;
      const warm = tSunThickRGB[c] * warmScale;
      msWashed[c] = cold + (warm - cold) * twilightWarmMix;
    }
    const away = 0.5 * (1 - Math.cos(gammaDeg * Math.PI / 180));
    const wash = away * getTuning().msAzimWash;
    const luma = 0.2126 * msWashed[0] + 0.7152 * msWashed[1] + 0.0722 * msWashed[2];
    for (let c = 0; c < 3; c++) msWashed[c] += (luma - msWashed[c]) * wash;
  }

  const out: number[] = [];
  const tauViewTotal = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const tauZenith = tR[c] + tM[c];

    // 산란 지점에 도달하는 햇빛의 투과율 — 위에서 색만 바꿔 만든 값입니다.
    const tSun = tSunRGB[c] * normS;
    // 다중산란용 — 하늘 전역에서 오는 빛이라 훨씬 덜 감쇠. 위에서 세 채널을
    // 함께 구하고 방위각 감쇠까지 먹인 값입니다.
    const tSunMS = msWashed[c];

    // 시선 경로의 총 광학두께 — 산란(공기+에어로졸)과 흡수(오존)를 나눕니다.
    const tauViewScat = tauZenith * mView;
    const tauViewAbs = OZONE_TAU[c] * ozScale * ozAMView;
    const scatterFrac = 1 - Math.exp(-(tauViewScat + tauViewAbs)); // 포화형

    /**
     * 단일산란 알베도 ω₀ = 산란 / (산란 + 흡수).
     *
     * 두꺼운 대기에서 눈에 도달하는 airlight는 τ에 비례하지 않고 ω₀에
     * 수렴합니다. 흡수가 없으면 1이라 예전 식과 같고, 지평선 오존 경로에서는
     * [0.72, 0.89, 1.00]이 되어 적색을 골라 깎습니다.
     */
    const w0 = tauViewScat / Math.max(1e-6, tauViewScat + tauViewAbs);

    // Rayleigh / Mie 산란 기여 비율
    const rW = (tR[c] * mView) / Math.max(1e-6, tauViewScat);
    const mW = 1 - rW;

    // 단일산란 — 태양 방향의 붉은 노을을 만듭니다.
    const single = tSun * (pR * rW + pM * mW) * w0 * scatterFrac;
    // 다중산란 — 등방적. 천정의 파랑과 지평선 airlight를 유지시킵니다.
    const multi = tSunMS * w0 * scatterFrac * getTuning().msGain * (1 / (4 * Math.PI));

    // 지구 그림자를 두 성분에 **다르게** 겁니다.
    //
    // 단일산란은 시선 기둥이 직접 햇빛을 받아야 생기므로, 그림자가 그 기둥을
    // 덮으면 그대로 사라집니다. 반면 다중산란으로 들어오는 빛은 아직 햇빛을
    // 받고 있는 **먼 상층 대기**에서 여러 번 튕겨 옵니다 — 내 머리 위가
    // 그늘에 들어갔다고 사라지지 않습니다. 이게 박명의 긴 꼬리입니다.
    // (파일 위쪽에서 mSun/mSunMS를 나눈 것과 같은 이유입니다.)
    out.push((single * sunLit + multi * sunLitMS) * getTuning().skyExposure);
    tauViewTotal[c] = tauViewScat + tauViewAbs;
  }

  // 두꺼운 시선 경로에서 색이 씻깁니다 — ATMOSPHERE_GLSL 의 atm_pathWash 와
  // **같은 식이어야 합니다.** 여기가 갈라지면 하늘돔과 구름 조명색이 어긋납니다.
  {
    const LW = [0.2126, 0.7152, 0.0722];
    const tau = LW[0] * tauViewTotal[0] + LW[1] * tauViewTotal[1] + LW[2] * tauViewTotal[2];
    const wash = (1 - Math.exp(-tau * 0.35)) * getTuning().airWash;
    const luma = LW[0] * out[0] + LW[1] * out[1] + LW[2] * out[2];
    for (let c = 0; c < 3; c++) out[c] += (luma - out[c]) * wash;
  }

  // 지평선 아래로 갈수록 지면 쪽이므로 어둡게 깔아줍니다.
  const belowT = clamp01(-viewElevDeg / GROUND_FADE_DEG);
  const below = belowT * belowT * (3 - 2 * belowT);
  const gr = 1 + (GROUND_DARKEN.r - 1) * below;
  const gg = 1 + (GROUND_DARKEN.g - 1) * below;
  const gb = 1 + (GROUND_DARKEN.b - 1) * below;

  return {
    r: Math.max(NIGHT_SKY.r, out[0] * gr),
    g: Math.max(NIGHT_SKY.g, out[1] * gg),
    b: Math.max(NIGHT_SKY.b, out[2] * gb),
  };
}

// ── 3) 태양 ────────────────────────────────────────────────────────────────

/**
 * 현재 대기 상태에서 본 태양 원반의 색 (linear RGB).
 * 하늘과 완전히 같은 β·Ångström을 쓰므로 노을이 붉어질 때 하늘도 함께 변합니다.
 */
export function sunDiskColor(sunAltDeg: number, p: AtmosphereParams): RGB {
  return directBeamRGB(sunAltDeg, p.observerElevM, p.latitude, p.betaMie, p.dayOfYear);
}

/**
 * 구름 고도에서 본 직달광. 구름은 관측자보다 위에 있으므로 대기를 덜 통과합니다.
 * (그래서 해가 진 뒤에도 높은 구름만 붉게 타오릅니다.)
 */
export function beamAtAltitude(
  sunAltDeg: number,
  cloudAltKm: number,
  p: AtmosphereParams
): RGB {
  const dip =
    (Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(0, cloudAltKm))) * 180) /
    Math.PI;
  const hAlt = sunAltDeg + dip;
  const b = directBeamRGB(
    hAlt,
    p.observerElevM + cloudAltKm * 1000,
    p.latitude,
    p.betaMie,
    p.dayOfYear
  );
  // ── 해 원반이 이 높이의 지평선 위에 얼마나 남았나 (§104) ──────────────
  //
  // directBeamRGB 는 지평선 아래에서 직달을 exp(겉보기고도/2.5) 로 **천천히** 꺼 갑니다
  // ("산란은 남는다" 는 주석과 함께). 그런데 산란(하늘빛)은 skyRadiance 가 따로 맡고, 직달은
  // 원반이 지평선에 가리면 그걸로 끝입니다. 예전 눈금(직달이 26배 작음)에서는 그 꼬리가 안
  // 보였지만, 눈금을 맞추자 해 −3° 에 이미 지구 그림자에 든 저층이 샛노랗게 탔습니다.
  // 원반(반지름 0.267°) 중 겉보기 지평선 위에 남은 **넓이 비율**로 바꿉니다.
  const app = getApparentAltitude(hAlt);
  const R_SUN = 0.267;
  if (app >= R_SUN) return b;
  const x = Math.max(-1, Math.min(1, app / R_SUN));
  const vis = (Math.PI - Math.acos(x) + x * Math.sqrt(1 - x * x)) / Math.PI;
  const tail = app < 0 ? Math.exp(app / 2.5) : 1;   // directBeamRGB 가 곱한 꼬리를 되돌립니다
  const k = vis / tail;
  return { r: b.r * k, g: b.g * k, b: b.b * k };
}

// ── 3b) 달빛 (§92) ─────────────────────────────────────────────────────────
//
// 달빛은 햇빛을 되비춘 것이라 **색과 방향 분포가 햇빛과 같고 세기만 다릅니다.**
// 그래서 하늘도 구름도 "해를 달 자리에 둔 낮" 을 그대로 계산해 이득만 곱합니다.
//
// 예전에는 구름에만 상수 달빛 `(0.045, 0.068, 0.098) × 조도 × 2.5` 를 더했습니다.
// 보름에 대낮 하늘 복사휘도와 맞먹는 값이라, 밤 순응(16배)을 거치면 얇은 상층운이
// 대낮 하늘처럼 하늘색으로 빛났습니다. 하늘에는 달빛이 아예 없어 틈은 새까맸습니다
// (2026-09-25 21:37 요네자와, 달 98%). 달 아래 구름 ÷ 하늘 비가 낮의 28배였습니다.

/**
 * 이득의 닻 — **보름달 하늘은 해가 이만큼 내려간 박명 하늘과 밝기가 같습니다.**
 *
 * 보름달 밤 천정 하늘은 V 17.5~18 등급/초² 안팎이고, 박명 천정이 그 밝기가 되는 것은
 * 해가 −10~−11° 일 때입니다(대략값). 이 렌더의 밝기 단위는 박명을 눈 순응 쪽으로
 * 눌러 둔 것이라(낮 ÷ −10° 가 물리로는 수십만 배, 여기서는 160배) 물리 비
 * (보름달 ÷ 해 ≈ 2.5×10⁻⁶)를 그대로 쓰면 안 보입니다. 대신 **같은 물리 밝기는 같은
 * 화면 밝기**가 되도록 이 렌더의 박명 하늘에 붙입니다.
 */
export const MOON_SKY_ANCHOR_SUN_DEG = -10.5;
/** 닻을 잰 달의 고도. 달 고도가 바뀌면 낮 하늘이 해 고도로 바뀌는 만큼 바뀝니다. */
export const MOON_REF_ALT_DEG = 45;

/** 하늘 반구 조도의 6점 구적 — CloudSlab 셰이더의 `ambHemi` 와 같은 마디입니다. */
const HEMI_NODES: ReadonlyArray<readonly [number, number]> = [
  [22, 28], [22, 70], [22, 145], [56, 28], [56, 70], [56, 145],
];
const lumOf = (c: RGB) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** 해가 `sunAltDeg` 에 있을 때 하늘 반구 조도(휘도, 6점 평균). */
export function hemiSkyLuminance(sunAltDeg: number, p: AtmosphereParams): number {
  const D = Math.PI / 180;
  const sS = Math.sin(sunAltDeg * D), cS = Math.cos(sunAltDeg * D);
  let s = 0;
  for (const [e, az] of HEMI_NODES) {
    const cg = Math.sin(e * D) * sS + Math.cos(e * D) * cS * Math.cos(az * D);
    s += lumOf(skyRadiance(e, Math.acos(Math.max(-1, Math.min(1, cg))) / D, sunAltDeg, p, 0));
  }
  return s / HEMI_NODES.length;
}

/** `hemiSkyLuminance` 의 색 판 — 같은 6점 평균의 RGB(밤하늘 바닥 포함). 구름의 박명 환경광에 씁니다. */
export function hemiSkyRadiance(sunAltDeg: number, p: AtmosphereParams): RGB {
  const D = Math.PI / 180;
  const sS = Math.sin(sunAltDeg * D), cS = Math.cos(sunAltDeg * D);
  const o = { r: 0, g: 0, b: 0 };
  for (const [e, az] of HEMI_NODES) {
    const cg = Math.sin(e * D) * sS + Math.cos(e * D) * cS * Math.cos(az * D);
    const c = skyRadiance(e, Math.acos(Math.max(-1, Math.min(1, cg))) / D, sunAltDeg, p, 0);
    o.r += c.r; o.g += c.g; o.b += c.b;
  }
  const n = HEMI_NODES.length;
  return { r: o.r / n, g: o.g / n, b: o.b / n };
}

const moonGainCache = new WeakMap<AtmosphereParams, number>();
/** 보름달의 이득 K — 닻에서 한 번 구해 대기마다 기억합니다. */
export function moonSkyGain(p: AtmosphereParams): number {
  const hit = moonGainCache.get(p);
  if (hit !== undefined) return hit;
  const k = Math.max(0, hemiSkyLuminance(MOON_SKY_ANCHOR_SUN_DEG, p) - lumOf(NIGHT_SKY))
    / Math.max(1e-9, hemiSkyLuminance(MOON_REF_ALT_DEG, p));
  moonGainCache.set(p, k);
  return k;
}

/**
 * 위상에 따른 달 밝기(보름 = 1). Allen 의 등급식 Δm = 0.026|α| + 4×10⁻⁹α⁴,
 * α 는 위상각(°) — 조명 비율 f 에서 α = acos(2f − 1).
 */
export function moonPhaseFactor(fraction: number): number {
  const f = Math.max(0, Math.min(1, fraction));
  if (f <= 0) return 0;
  const a = (Math.acos(2 * f - 1) * 180) / Math.PI;
  return Math.pow(10, -0.4 * (0.026 * a + 4e-9 * a ** 4));
}

/** 밤이 깊은 정도 — CloudSlab 셰이더의 `nightFactor` 와 같은 식(−2° 에서 0, −12° 에서 1). */
export function nightFactorOf(sunAltDeg: number): number {
  return Math.max(0, Math.min(1, (-sunAltDeg - 2) / 10));
}

export interface MoonLight {
  /** 달 자리에 둔 해의 하늘·직달에 곱할 이득. 낮이면 0. */
  gain: number;
  /**
   * 구름을 달로 비출지. 구름 셰이더는 광원을 하나만 계산하므로, 박명과 달빛 중
   * 하늘을 더 밝히는 쪽을 고릅니다. 밤하늘 바닥의 2% 도 안 되는 달(초승·지고 난 뒤)은
   * 고르지 않습니다 — 그 밤은 예전과 바이트 단위로 같습니다.
   */
  useMoon: boolean;
}

export function moonLight(
  sunAltDeg: number,
  moonAltDeg: number,
  moonFraction: number,
  p: AtmosphereParams,
): MoonLight {
  const nf = nightFactorOf(sunAltDeg);
  const ph = moonPhaseFactor(moonFraction);
  if (nf <= 0 || ph <= 0) return { gain: 0, useMoon: false };
  const gain = moonSkyGain(p) * ph * nf;
  const moonPart = gain * hemiSkyLuminance(moonAltDeg, p);
  // 밤하늘 바닥의 2% 도 못 밝히는 달(진 달·초승)은 하늘에도 더하지 않습니다 — 예전에는
  // 하늘에만 더해 두었는데, 밤 암순응(§95)이 그 미세한 빛을 화면에 드러냈습니다.
  if (moonPart <= 0.02 * lumOf(NIGHT_SKY)) return { gain: 0, useMoon: false };
  const twiPart = Math.max(0, hemiSkyLuminance(sunAltDeg, p) - lumOf(NIGHT_SKY));
  return { gain, useMoon: moonPart > twiPart };
}

// ── 4) 구름 ────────────────────────────────────────────────────────────────

