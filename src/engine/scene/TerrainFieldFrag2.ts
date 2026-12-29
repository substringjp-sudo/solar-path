/** FIELD_FRAG 조각 2/4 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
import { NATURE_CLASS_GLSL, NATURE_URBAN_GLSL } from './natureGlsl';

export const FIELD_FRAG_2 = /* glsl */ `
  // ── 법선 ────────────────────────────────────────────────────────────────
  //
  // ① 텍셀 규모의 법선을 **프래그먼트에서** 3차 B-스플라인으로 다시 냅니다.
  //    정점에서 낸 것을 보간하면 살 간격(2km 에서 49m, 3km 에서 74m)이
  //    자료(15.14m)보다 성겨 법선이 모자라고, 이중선형은 C0 라 텍셀마다
  //    꺾입니다. 자세한 것은 demTiles.ts 의 dem_gradientBicubic 주석.
  //
  // ⚠ 높이는 안 건드립니다 — 실루엣은 정점이 정한 그대로입니다.
  //
  // ⚠ 먼 지형(despike 켬)에는 안 겁니다. 튀는 화소를 걷어내는 일이 표본
  //   열여섯 개마다 붙으면 너무 비싸고, 3km 밖은 연무에 잠겨 면의 결이
  //   보이지도 않습니다.
  vec3 n = normalize(vNormal);
  vec2 texGrad = vec2(0.0);
  vec4 ambSample = vec4(0.93, 0.5, 0.5, 0.5);
  bool hasAmbSample = uAmbValid > 0.5;
  if (hasAmbSample) {
    ambSample = texture2D(uAmbTex, ambTileUv(dem_uv(vGround), 0.0));
  }
  // 세배 법선은 **촘촘한 패치가 맡는 자리**에만 겁니다. uAmbTex 가 유효하면 B, A 에 구운
  // 16-tap B-스플라인 기울기를 읽어 화소당 16회 DEM 텍셀 읽기를 생략합니다.
  float fineW = uDemValid > 0.5 ? 1.0 - smoothstep(dem_probeRadiusM() * uBlendInner,
                                                   dem_probeRadiusM() * 0.98,
                                                   length(vGround)) : 0.0;
  if (uBicubicNormal > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && fineW > 0.5) {
    if (hasAmbSample) {
      vec2 encG = ambSample.ba * 2.0 - 1.0;
      texGrad = sign(encG) * encG * encG * 4.0;
    } else {
      texGrad = dem_gradientBicubic(vGround);
    }
    n = normalize(vec3(-texGrad.x, 1.0, -texGrad.y));
  } else {
    // 정점 법선에서 기울기를 되찾습니다 (아래 ② 의 세기가 이것에 비례).
    float ny0 = max(n.y, 1e-3);
    texGrad = vec2(-n.x, -n.z) / ny0;
  }

  // ② **자료 아래 규모의 결** — 있는 것을 흉내내는 것이 아니라, 자료가
  //    말해 준 법칙을 이어 씁니다.
  //
  //    거리별 RMS 고도차를 재 보니 15m~485m 다섯 옥타브에서 거듭제곱
  //    법칙이 R² = 0.996 으로 깨끗합니다 — 허스트 지수 H = 0.84(마니산) ·
  //    0.80(도곡동). 그러면 파장 L 에서의 기울기는
  //
  //        slope(L) = slope(L0) · (L / L0)^(H − 1)
  //
  //    이고, L0 는 자료가 아는 가장 작은 규모(텍셀 두 칸)입니다. 진폭을
  //    취향으로 고르지 않고 **그 자리의 기울기에 비례**시키므로, 갯벌은
  //    거의 0 이고 산은 제 값을 받습니다.
  //
  // ⚠ 법선만 흔듭니다. 높이에 더하면 진짜 능선 자리에 허구가 섞이고
  //   실루엣이 바뀝니다.
  //
  // ⚠ 화면 화소보다 잔 옥타브는 결이 아니라 **에일리어싱**입니다. 거리에
  //   따라 잔 옥타브를 끕니다 — 밉맵과 같은 이치.
#ifndef TERRAIN_LIT_OUT
  if (uDetail > 0.0 && uDemValid > 0.5) {
    float texelM = max(1.0, uDemSpanM / 256.0);
    float L0 = 2.0 * texelM;                 // 자료가 아는 가장 짧은 파장
    float s0 = length(texGrad);              // 그 자리의 텍셀 규모 기울기
    float pixM = max(0.05, vDistM * 0.0015); // 화면 한 화소가 덮는 지상 거리
    vec2 g = wGround;
    vec2 add = vec2(0.0);
    float L = L0;
    for (int o = 0; o < 4; o++) {
      L *= 0.5;
      // 화소보다 잔 옥타브는 매끄럽게 꺼집니다 (딱 끊으면 띠가 집니다).
      float vis = smoothstep(1.0, 3.0, L / pixM);
      if (vis > 0.001) {
        float amp = s0 * pow(L / L0, uHurst - 1.0) * vis;
        float e = L * 0.25;
        float c = tn_noise(g / L);
        add += amp * vec2(tn_noise((g + vec2(e, 0.0)) / L) - c,
                          tn_noise((g + vec2(0.0, e)) / L) - c) * 2.0;
      }
    }
    vec2 gd = texGrad + add * uDetail;
    n = normalize(vec3(-gd.x, 1.0, -gd.y));
  }
#endif
  // 알베도·젖음을 가르는 경사는 **자료의 기울기**여야 합니다 — 아래 미세 기복이 섞인 법선으로 재면 평평한 벌판에
  // 암반 색이 얼룩지고 젖은 갯벌의 되비침이 꺼집니다. (미세 기복을 안 쓰는 경로에서는 n 과 같은 값입니다.)
  vec3 nMacro = n;
  float ny = max(nMacro.y, 1e-3);
  float slope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;   // = tanθ
  // 2026-11-18 포장된 곳(±1.6 km, 광폭 선형 SDF): 0.5 등고선이 정확한 도로·인도 경계입니다.
  // 쌍선형 보간된 선형 SDF 에 화면 미분(fwidth / pixG) 폭만큼만 안티에일리어싱을 걸어
  // 3.125 m 텍셀 격자의 물결(Scalloping) 없이 대각선 도로 경계를 칼날처럼 곧은 직선으로 복원합니다.
  vec2 pvN = paveRaw(vGround);
  if (pvN.g > 0.90) discard;
  // 강변·제방 경사면(물 인접 + 11~24% 이상 경사)과 일반 급경사(24~52%)에는 uPaveTex 아스팔트/인도 투영을 차단합니다.
  float bankWaterProx = smoothstep(0.02, 0.35, max(0.0, mvtWaterHere));
  float paveSlopeLo = mix(0.24, 0.11, bankWaterProx);
  float paveSlopeHi = mix(0.52, 0.24, bankWaterProx);
  float paveSlopeW = (1.0 - smoothstep(paveSlopeLo, paveSlopeHi, slope)) * (1.0 - ((uDemValid > 0.5 && isSeaZone) ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0));
  // SDF 1단위 = 2 * PAVE_SDF_HALF_PX(2.75) * 3.125m ≈ 17.19m. 고도 시점에서도 도로 경계가 뭉개지지 않게 AA 폭을 조임.
  float pvAa = clamp(pixG * 0.055, 0.008, 0.075);
  float paveC = smoothstep(0.5 - pvAa, 0.5 + pvAa, pvN.r) * paveSlopeW;
  float paveA = smoothstep(0.5 - pvAa, 0.5 + pvAa, pvN.g) * paveSlopeW;
  // 차도 경계(pvN.g = 0.5) 바깥쪽 양옆(~1.5m)에 밝은 회색 경계선(연석/갓길 한 줄)을 그립니다.
#ifdef NEAR_DETAIL
  float roadEdgeSpan = max(0.0145, pvAa * 1.1);   // 연석 25 cm
  vec2 ndGx = dFdx(vGround), ndGy = dFdy(vGround);
#else
  float roadEdgeSpan = max(0.085, pvAa * 2.2);
#endif
  float roadEdgeLine = paveSlopeW
    * (1.0 - paveA)
    * smoothstep(0.5 - roadEdgeSpan - pvAa, 0.5 - roadEdgeSpan + pvAa, pvN.g);
  // 입체 도로 리본(solidRoads.ts): 리본 자체 좌표(vRoadAttr)로 콘크리트 테두리(3.5m, 고속도로·자동차전용도로 제외) · 연석 · 아스팔트를 매끄럽게 그립니다.
  // 교차로에서 다른 차도가 가로지르는 곳은 uPaveTex 의 아스팔트(paveA)가 우선해 보도가 교차로를 막지 않습니다.
  // 입체 도로가 놓인 안쪽의 땅에는 아스팔트 · 연석 · 차선을 칠하지 않습니다(칠했던 자리는 시멘트 바닥).
  float solidCut = vIsRoad > 0.5 || uSolidRoadCutM < 1.0 ? 0.0 : 1.0 - smoothstep(uSolidRoadCutM - 60.0, uSolidRoadCutM, length(vGround + uUrbanEyeOffset));
  paveC = max(paveC, paveA * solidCut);
  paveA *= 1.0 - solidCut;
  roadEdgeLine *= 1.0 - solidCut;
  if (vIsRoad > 0.5) {
    float rFlags = floor(vRoadAttr.w + 0.5);
    bool rIsTop = mod(rFlags, 2.0) > 0.5;
    if (!rIsTop) {
      paveC = 1.0; paveA = 0.0; roadEdgeLine = 0.0;
    } else {
      bool rNoWalk = mod(floor(rFlags / 2.0), 2.0) > 0.5;
      float rHalf = vRoadAttr.z, rA = abs(vRoadAttr.x);
      float rAa = clamp(fwidth(vRoadAttr.x) * 0.6, 0.04, 0.35);
      float rAsph = 1.0 - smoothstep(rHalf - rAa, rHalf + rAa, rA);
      float rWalk = rNoWalk ? 0.0 : (1.0 - rAsph);
      float rEdge = rNoWalk ? 0.0 : rWalk * (1.0 - smoothstep(rHalf + 0.35 - rAa, rHalf + 0.35 + rAa, rA));
      float crossAsph = paveA;
      paveA = max(rAsph, crossAsph);
      paveC = rWalk * (1.0 - crossAsph);
      roadEdgeLine = rEdge * (1.0 - crossAsph);
    }
  }
  float paveAny = max(paveC, paveA);
  float paveN = paveAny;
  // 도심 고도 자료(SRTM 계열)에는 건물 높이가 섞여 평지가 기울어 나오지만 도로·인도 노면은 수평에 가깝습니다.
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.95 * paveAny));
#ifdef TERRAIN_LIT_OUT
  // §157 **미세 기복 + 초근접(cm~dm) 지표 디테일** — 자료(15m)가 모르는 요철과 발밑(0.6~95m)의 풀·자갈·암반 질감.
  //
  // 95m 밖 원거리 산에서는 nearW = 0 이 되어 기존과 동일한 법선·색감을 유지하고, 발밑 구간에서만 회전/워핑된
  // C2 Gradient Noise + 3x3 Cellular 자갈/풀 뭉치 노이즈를 pixG 발자국에 맞춰 안티에일리어싱 페이드 인 합니다.
  float nearW = (uLookMicro > 0.001 || uLookMottle > 0.001) ? (1.0 - smoothstep(25.0, 95.0, vDistM)) : 0.0;
  float wetM = (uDemValid > 0.5 && isSeaZone) ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0;
  float detailH = 0.5;
  float detailRockH = 0.5;
  float detailGrain = 0.5;
  float detailCellId = 0.5;
  float rockCrack = 0.0;
  vec2 nearWarp = vec2(0.0);
  if (uLookMicro > 0.001) {
    float pmm = max(0.05, vDistM * 0.0015);
    vec2 wp = wGround;
    if (nearW > 0.001) {
      nearWarp = vec2(tn_gnoise(wGround / 11.0 + 1.3), tn_gnoise(wGround / 11.0 + 7.9)) - 0.5;
      wp += nearWarp * (1.2 * nearW);
    }
    vec2 gm = vec2(0.0);
    float Lm = 4.0;
    mat2 rot = mat2(1.0, 0.0, 0.0, 1.0);
    for (int o = 0; o < 4; o++) {
      float vis = smoothstep(1.0, 3.0, Lm / pmm);
      if (vis > 0.001) {
        float A = uLookMicro * 0.12 * (1.0 - 0.7 * wetM) * vis;
        float e = Lm * 0.25;
        vec2 oOff = vec2(3.7 + float(o) * 5.3, 1.9 + float(o) * 2.7);
        vec2 baseP = (rot * wp) / Lm + oOff;
        float c = tn_gnoise(baseP);
        vec2 gradL = vec2(tn_gnoise(baseP + rot[0] * (e / Lm)) - c,
                          tn_gnoise(baseP + rot[1] * (e / Lm)) - c);
        gm += A * 4.0 * gradL;
      }
      Lm *= 0.5;
      rot = TN_ROT * rot;
    }
    if (nearW > 0.001) {
      vec2 nq = wGround + nearWarp * 0.55;
      vec2 nq1 = TN_ROT * nq;
      vec2 nq2 = TN_ROT * nq1;
      float vis30 = smoothstep(1.0, 3.0, 0.30 / pixG);
      float vis11 = smoothstep(1.0, 3.0, 0.11 / pixG);
      float vis04 = smoothstep(1.0, 3.0, 0.04 / pixG);
      float raw30 = vis30 > 0.001 ? tn_gnoise(nq / 0.30 + vec2(4.2, 8.7)) : 0.5;
      float raw11 = vis11 > 0.001 ? tn_gnoise(nq1 / 0.11 + vec2(12.1, 3.4)) : 0.5;
      float raw04 = vis04 > 0.001 ? tn_gnoise(nq2 / 0.04 + vec2(19.5, 6.2)) : 0.5;
      float n30 = mix(0.5, raw30, vis30);
      float n11 = mix(0.5, raw11, vis11);
      float n04 = mix(0.5, raw04, vis04);
      vec2 cvC = vec2(0.0);
      vec2 cvF = vec2(0.0);
      vec3 cC = vis30 > 0.001 ? tn_cell(nq / 0.38 + vec2(2.7, 5.1), cvC) : vec3(0.5, 0.25, 0.5);
      vec3 cF = vis11 > 0.001 ? tn_cell(nq1 / 0.11 + vec2(9.3, 1.8), cvF) : vec3(0.5, 0.25, 0.5);
      float clumpH = mix(0.5, smoothstep(0.0, 0.22, cC.y) * mix(0.68, 1.0, cC.z), vis30);
      float pebbleH = mix(0.5, smoothstep(0.0, 0.24, cF.y) * mix(0.62, 1.0, cF.z), vis11);
      float fbmFine = 0.5 + (n30 - 0.5) * 0.45 + (n11 - 0.5) * 0.35 + (n04 - 0.5) * 0.25;
      detailGrain = clamp(fbmFine, 0.0, 1.0);
      detailH = clamp(mix(fbmFine, 0.55 * fbmFine + 0.25 * clumpH + 0.20 * pebbleH - 0.05, 0.85), 0.0, 1.0);
      detailRockH = clamp(0.45 * fbmFine + 0.55 * mix(0.5, smoothstep(0.02, 0.26, cC.y) * mix(0.7, 1.0, cC.z), vis30) - 0.05, 0.0, 1.0);
      rockCrack = mix(0.0, 1.0 - smoothstep(0.0, 0.11, cC.y), vis30) + 0.45 * mix(0.0, 1.0 - smoothstep(0.0, 0.10, cF.y), vis11);
      detailCellId = mix(0.5, cF.z, vis11);
      float microWet = nearW * uLookMicro * (1.0 - 0.8 * wetM);
      if (microWet > 0.001) {
        gm += cvC * (0.42 * vis30 * microWet);
        vec2 cvFw = vec2(dot(TN_ROT[0], cvF), dot(TN_ROT[1], cvF));
        gm += cvFw * (0.55 * vis11 * microWet);
        if (vis11 > 0.001) {
          float e1 = 0.025;
          vec2 o1 = vec2(12.1, 3.4);
          vec2 g1 = vec2(
            tn_gnoise((nq1 + TN_ROT[0] * e1) / 0.11 + o1) - raw11,
            tn_gnoise((nq1 + TN_ROT[1] * e1) / 0.11 + o1) - raw11
          ) * (0.11 / e1);
          gm += g1 * (0.28 * vis11 * microWet);
        }
        if (vis04 > 0.001) {
          float e2 = 0.010;
          vec2 o2 = vec2(19.5, 6.2);
          vec2 rot20 = TN_ROT * TN_ROT[0];
          vec2 rot21 = TN_ROT * TN_ROT[1];
          vec2 g2 = vec2(
            tn_gnoise((nq2 + rot20 * e2) / 0.04 + o2) - raw04,
            tn_gnoise((nq2 + rot21 * e2) / 0.04 + o2) - raw04
          ) * (0.04 / e2);
          gm += g2 * (0.22 * vis04 * microWet);
        }
      }
    }
    // 포장 도로·인도 위는 38cm/11cm 풀·자갈 세포 법선 요철(gm)을 완전히 제거해 매끄러운 아스팔트 노면이 되게 합니다.
    vec2 g0 = vec2(-n.x, -n.z) / max(n.y, 1e-3) + gm * (1.0 - paveAny);
    n = normalize(vec3(-g0.x, 1.0, -g0.y));
  }
#endif

  // ── 급경사 절벽 Triplanar 노멀 & 지층 릴리프 (수직 UV 늘어짐 제거) ─────────
  float cliffStrataRelief = 0.5;
  { float wetTri = (uDemValid > 0.5 && isSeaZone) ? (1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF)) : 0.0;
    float cliffTriVis = smoothstep(1.0, 3.0, 26.0 / pixG) * (1.0 - smoothstep(1800.0, 6500.0, vDistM));
    float cliffTriW = smoothstep(0.58, 1.15, slope) * (1.0 - paveAny) * (1.0 - wetTri) * cliffTriVis;
    if (cliffTriW > 0.001) {
      vec2 wXZ = abs(nMacro.xz);
      wXZ /= max(wXZ.x + wXZ.y, 1e-4);
      // 수평 퇴적 지층(14m) + 수직 절리/균열(4.5m)을 XY(남북면) · ZY(동서면) 양 평면에서 투영
      vec2 pXY = vec2(wGround.x, elevF);
      vec2 pZY = vec2(wGround.y, elevF);
      vec2 sXY = pXY * vec2(0.055, 0.24);
      vec2 sZY = pZY * vec2(0.055, 0.24);
      float eH = 0.14;
      float stXY = tn_gnoise(sXY + vec2(3.1, 7.4));
      float stXY_x = tn_gnoise(sXY + vec2(eH, 0.0) + vec2(3.1, 7.4));
      float stXY_y = tn_gnoise(sXY + vec2(0.0, eH) + vec2(3.1, 7.4));
      float stZY = tn_gnoise(sZY + vec2(11.7, 2.9));
      float stZY_z = tn_gnoise(sZY + vec2(eH, 0.0) + vec2(11.7, 2.9));
      float stZY_y = tn_gnoise(sZY + vec2(0.0, eH) + vec2(11.7, 2.9));
      float fracVis = smoothstep(1.0, 3.0, 6.5 / pixG);
      float frXY = fracVis > 0.001 ? tn_gnoise(pXY * vec2(0.26, 0.09) + vec2(19.3, 5.2)) : 0.5;
      float frZY = fracVis > 0.001 ? tn_gnoise(pZY * vec2(0.26, 0.09) + vec2(8.6, 14.1)) : 0.5;
      float frXY_x = fracVis > 0.001 ? tn_gnoise(pXY * vec2(0.26, 0.09) + vec2(0.20, 0.0) + vec2(19.3, 5.2)) : 0.5;
      float frZY_z = fracVis > 0.001 ? tn_gnoise(pZY * vec2(0.26, 0.09) + vec2(0.20, 0.0) + vec2(8.6, 14.1)) : 0.5;
      cliffStrataRelief = mix(0.5, (stXY * wXZ.y + stZY * wXZ.x) * 0.68 + (frXY * wXZ.y + frZY * wXZ.x) * 0.32, cliffTriW);
      float dHx = ((stXY_x - stXY) / eH * 0.55 + (frXY_x - frXY) * 1.6 * fracVis) * wXZ.y;
      float dHz = ((stZY_z - stZY) / eH * 0.55 + (frZY_z - frZY) * 1.6 * fracVis) * wXZ.x;
      float dHy = ((stXY_y - stXY) * wXZ.y + (stZY_y - stZY) * wXZ.x) / eH * 0.72;
      vec3 triPerturb = vec3(dHx, dHy, dHz);
      triPerturb -= n * dot(triPerturb, n);
      n = normalize(n - triPerturb * (0.34 * cliffTriW));
    }
  }

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndlSunDot = dot(n, sun);
  float ndlSunRaw = max(0.0, ndlSunDot);
  float ndl = ndlSunRaw;

  // ── 산이 드리우는 그림자 ────────────────────────────────────────────────
  //
  // 태양 쪽 지평선각이 태양 고도보다 높으면 이 점은 그늘입니다. 경계는
  // **태양 원반**만큼 흐립니다 — 각반경 0.265° 라 그만큼이 반그림자입니다.
  //
  // ⚠ 깎는 것은 **직달 몫뿐**입니다. 그늘진 사면도 하늘은 그대로 봅니다.
  // 조도에서 통째로 빼면 그늘이 새까매지는데, 실제 그늘은 하늘빛을 받아
  // 푸르스름합니다.
  // 흐린 날 그림자가 옅어지는 것은 직달에 그 자리의 구름 투과를 곱하면 저절로 됨 — 여기서 관측자 운량으로 미리 옅게 하지 않음.
  float shade = 0.0;
  float moonShade = 0.0;
  bool useBakedShade = uBakedShadeValid > 0.5 && uShadow > 0.5 && uDemValid > 0.5 && dem_inside(vGround) > 0.5;
  vec4 bakedHzSample = vec4(0.0);
  vec4 hazeTgt = vec4(-1.0, 0.0, -1.0, 0.0);   // 연무 단일산란의 표적 쪽 그림자(hazeLitWeight): 지형 hz · 무게 · 건물 hz · 무게
  // 해 원반이 지평선 위에 남은 몫(각반경 0.265°). 옛 그림자 흐림(-1.1°→+0.9°)은 해가 아직 떠 있는 동안 그림자를 지워
  // 건물·산 그늘의 길·땅이 해질녘에 갑자기 "해 받음"(lit.a)이 되고 → 볼륨 합성의 앞 공기 전방 산란이 해 중심 번짐 막으로 덮었음(2026-12-18 강남 17:12).
  // 이제 그림자는 해가 떠 있는 내내 그대로, 원반이 지평선 아래로 가면 직달이 0(그늘 1)이 됩니다.
  float sunDiscUp = smoothstep(-0.00463, 0.00463, uSunAltRad);
  if (useBakedShade) {
    bakedHzSample = texture2D(uBakedShadeTex, dem_uv(vGround));
    if (sunDiscUp > 0.001) {
      float hzSun = -0.10 + (bakedHzSample.r + bakedHzSample.g) * 0.60;
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hzSun);
      hazeTgt.xy = vec2(hzSun, 1.0);
    }
  } else if (uShadow > 0.5 && uDemValid > 0.5 && sunDiscUp > 0.001) {
    vec2 sunHoriz = vec2(sun.x, sun.z);
    float sl = length(sunHoriz);
    if (sl > 1e-4) {
      float hz = terrainHorizonAngle(vGround, elevF, sunHoriz / sl);
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hz);
      hazeTgt.xy = vec2(hz, 1.0);
    }
  }
  // 도심 DEM의 미세 고도 둔덕이 평평한 도로 한가운데에 구불구불한 가짜 언덕 그림자를 드리우지 않도록 억제합니다.
  shade *= 1.0 - 0.85 * paveAny;
  hazeTgt.y *= 1.0 - 0.85 * paveAny;
  // 실제 3D 건물이 지면·도로·인도·광장에 드리우는 건물 그림자는 도로 위에서도 100% 선명하게 표현됩니다.
  vec2 bUv = (vGround + uBldEyeOffset + uBldHeightHalfM) / max(1.0, 2.0 * uBldHeightHalfM);
  bool hasBldShade = uBldShadeValid > 0.5 && uShadow > 0.5
    && bUv.x > 0.002 && bUv.x < 0.998 && bUv.y > 0.002 && bUv.y < 0.998;
  vec4 bldHzSample = vec4(0.0);
  float bldEdgeFade = 0.0;
  if (hasBldShade) {
    bldHzSample = texture2D(uBldShadeTex, bUv);
    bldEdgeFade = 1.0 - smoothstep(0.92, 0.998, max(abs(bUv.x * 2.0 - 1.0), abs(bUv.y * 2.0 - 1.0)));
  }
  if (hasBldShade && sunDiscUp > 0.001) {   // 건물 지평선각 판은 해 -5.5° 까지 구워짐(BuildingField) — 낮은 해에서도 그림자 유지
    float hzBldSun = -0.05 + (bldHzSample.r + bldHzSample.g) * 0.80;
    float bldShade = smoothstep(uSunAltRad - 0.008, uSunAltRad + 0.008, hzBldSun) * bldEdgeFade;
    shade = max(shade, bldShade);
    hazeTgt.zw = vec2(hzBldSun, bldEdgeFade);
  }
  shade = 1.0 - (1.0 - shade) * sunDiscUp;   // 원반이 지평선 아래면 직달 0
  // ── 구름이 드리우는 그림자 ──────────────────────────────────────────────
  // 지상 좌표별 직달 투과율을 구운 지도에서 읽습니다 (utils/cloudShadowMap).
  // 여기서도 깎는 것은 직달뿐입니다 — 구름 그늘도 하늘은 봅니다.
  float cloudT = cloudShadowAt(vGround);   // 직달 투과율 — 구름 그늘이면 0 쪽
  float sunVis = (1.0 - shade) * cloudT;
  ndl = ndlSunRaw * sunVis;

  // ── 달빛 입체 음영 및 산 그림자 ──────────────────────────────────────────
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  float ndlMoonDot = dot(n, moon);
  float ndlMoonRaw = max(0.0, ndlMoonDot);
  if (useBakedShade) {
    if (moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
      float hzMoon = -0.10 + (bakedHzSample.b + bakedHzSample.a) * 0.60;
      moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, hzMoon);
    }
  } else if (uShadow > 0.5 && uDemValid > 0.5 && moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    vec2 moonHoriz = vec2(moon.x, moon.z);
    float ml = length(moonHoriz);
    if (ml > 1e-4) {
      float hzMoon = terrainHorizonAngle(vGround, elevF, moonHoriz / ml);
      moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, hzMoon);
    }
  }
  moonShade *= 1.0 - 0.85 * paveAny;
  if (hasBldShade && moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    float hzBldMoon = -0.05 + (bldHzSample.b + bldHzSample.a) * 0.80;
    float bldMoonShade = smoothstep(uMoonAltRad - 0.008, uMoonAltRad + 0.008, hzBldMoon) * bldEdgeFade;
    moonShade = max(moonShade, bldMoonShade);
  }
  float moonVis = (1.0 - moonShade) * cloudT;
  float ndlMoon = ndlMoonRaw * moonVis;

  // 지형 하늘 보임(AO)·볼록도(능선>0.5, 골짜기<0.5): 암반·숲 분류 및 양 경로 조명에서 공유
  float convex = 0.5, aoV = 1.0;
  if (hasAmbSample) {
    float rp = dem_probeRadiusM();
    float fadeAmb = 1.0 - smoothstep(rp * 0.6, rp * 0.97, length(vGround));
    aoV = mix(0.93, ambSample.r, fadeAmb);
    convex = mix(0.5, ambSample.g, fadeAmb);
  }

  // ── 산 표면 분류: 숲(나무 산) · 돌산(급경사/능선/수목한계선 위 암반) · 저지대 흙/초지 ──
  //
  // 기존 rockMask = smoothstep(0.10, 0.50, slope) 은 6°~26° 일반 숲 사면까지 모두 밝은 암반으로
  // 처리해 나무로 덮인 산이 햇빛을 과도하게 반사했습니다. 실제 산림은 ~32°~38°(tanθ≈0.62~0.78)까지
  // 수관이 덮이며, 돌산/암벽은 급경사·볼록한 암릉·수목한계선(treelineM) 이상에서 드러납니다.
  float treelineM = min(1750.0, max(950.0, uSnowLineM - 350.0));
  float alpineRock = smoothstep(treelineM - 250.0, treelineM + 350.0, vElevM);
  float steepRock = smoothstep(0.68, 1.32, slope);
  float ridgeRock = smoothstep(0.60, 0.78, convex) * smoothstep(0.54, 0.95, slope) * 0.55;
  float outcropRock = smoothstep(0.64, 0.84, tn_noise(wGround / 280.0 + vec2(13.7, 29.1))) * smoothstep(0.56, 0.96, slope) * 0.35;
  float rockMask = clamp(max(max(steepRock, ridgeRock), max(outcropRock, alpineRock * 0.85)), 0.0, 1.0);
  vec3 albRock = uAlbedo * vec3(1.12, 1.18, 1.28);
  vec3 albSoil = uAlbedo * vec3(0.95, 0.90, 0.76);
  vec3 albForest = uAlbedo * vec3(0.42, 0.62, 0.40);
  vec3 alb = mix(albSoil, albRock, rockMask);

  // ── 조간대: 젖은 모래는 마른 것의 절반쯤 밝기 ────────────────────────────
  // 폭을 **고도**로 재므로 완만한 모래밭은 넓고 절벽은 좁습니다.
  float wet = (uDemValid > 0.5 && isSeaZone)
    ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0;
  alb = mix(alb, alb * 0.52, wet);

  // ── 정적 지형 속성맵(해안선 SDF·모래사장·절벽·계곡 습윤도) + MVT 4채널 토지피복 ──
  vec4 terrainAttr = vec4(0.0, 0.0, 0.0, 0.5);
  if (uTerrainAttrValid > 0.5 && fineW > 0.5 && dem_inside(vGround) > 0.5) {
    float rpAttr = dem_probeRadiusM();
    float fadeAttr = 1.0 - smoothstep(rpAttr * 0.6, rpAttr * 0.97, length(vGround));
    terrainAttr = mix(vec4(0.0, 0.0, 0.0, 0.5), texture2D(uTerrainAttrTex, dem_uv(vGround)), fadeAttr);
  }
  vec4 lcWeights = vec4(0.0); // R: 숲, G: 초원/공원, B: 논밭, A: 모래/해변

  // ── 도시·거주지 포장 지반(회색 콘크리트/아스팔트) ────────────────────────
  // MVT 토지이용 마스크(±3km)가 있으면 구역별로, 밖이나 로드 전엔 불빛 지도(uFarUrban)로 보조합니다.
  float urbanRaw = clamp(uFarUrban * 0.65, 0.0, 1.0);
  float urbanMapW = 0.0;   // 토지이용 지도가 이 자리를 덮는 정도
  float bldSurroundRaw = 0.0;
  if (uUrbanValid > 0.5) {
    vec2 uUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
    float inBox = step(0.0, uUv.x) * step(uUv.x, 1.0) * step(0.0, uUv.y) * step(uUv.y, 1.0);
    if (inBox > 0.5) {
      float edgeFade = 1.0 - smoothstep(0.82, 0.99, max(abs(uUv.x * 2.0 - 1.0), abs(uUv.y * 2.0 - 1.0)));
      vec4 uTex = texture2D(uUrbanTex, uUv);
      float mapUrban = uTex.r;
      urbanRaw = mix(urbanRaw, mapUrban, edgeFade);
      bldSurroundRaw = uTex.b * edgeFade;
      urbanMapW = edgeFade;
#ifndef NATURE
      if (uLandcoverValid > 0.5) {
        lcWeights = texture2D(uLandcoverTex, uUv) * edgeFade;
      }
#endif
    }
  }
${NATURE_CLASS_GLSL}  // 해안 급경사 절벽(terrainAttr.b)은 모래사장이 아닌 한 암반 노출을 보강합니다.
  rockMask = clamp(max(rockMask, terrainAttr.b * 0.85 * (1.0 - lcWeights.a)), 0.0, 1.0);
  // 경사·고도로 원거리 불빛 지도(uFarUrban)의 도시 지반을 제한합니다. MVT 토지이용 지도가 도시라고 하면
  // 도심 고도 자료의 건물 요철(tan 1~2)에 지지 않게 절벽 수준까지 두고, 3.2 km 밖 demFar 구간에서는
  // 완만하게 평활화된 산비탈(slope 0.08~0.20, 고도 45~135 m+)이 회색 도시 지반으로 칠해지지 않게 차단합니다.
  float urbanSlopeGuard = 1.0 - smoothstep(mix(0.075, 1.5, urbanMapW), mix(0.19, 3.0, urbanMapW), slope);
  float urbanElevGuard = mix(1.0 - smoothstep(45.0, 135.0, elevF), 1.0, urbanMapW);
  // 명시적 숲·공원(lcWeights.r/g) 영역은 건물 확장 콘크리트가 덮어쓰지 않도록 보호합니다.
  float parkForestKeep = clamp(lcWeights.r * 0.95 + lcWeights.g * 0.72, 0.0, 1.0);
  float bldSurroundMask = clamp(smoothstep(0.18, 0.55, bldSurroundRaw) * urbanSlopeGuard * (1.0 - wet) * (1.0 - parkForestKeep), 0.0, 1.0);
  float urbanMask = clamp(max(urbanRaw * urbanSlopeGuard * urbanElevGuard * (1.0 - wet) * (1.0 - lcWeights.r * 0.85 - lcWeights.g * 0.55), bldSurroundMask), 0.0, 1.0);
${NATURE_URBAN_GLSL}  vec3 albUrbanBase = vec3(dot(uAlbedo, vec3(0.30, 0.59, 0.11)));
  vec3 albUrban = mix(albUrbanBase, albUrbanBase * vec3(1.24, 1.22, 1.18), bldSurroundMask);
  alb = mix(alb, albUrban, urbanMask);
  // 건물 둘레·도로 인도는 시멘트, 차도 양옆 경계는 밝은 회색 한 줄, 차도는 차가운 암회색 아스팔트로 그립니다.
  vec3 albConcrete = albUrbanBase * vec3(1.75, 1.72, 1.66);
  vec3 albRoadEdge = albUrbanBase * vec3(2.85, 2.88, 2.95);
  vec3 albAsphalt = albUrbanBase * vec3(0.46, 0.48, 0.54);
  alb = mix(mix(mix(alb, albConcrete, paveC), albRoadEdge, roadEdgeLine), albAsphalt, paveA);
  vec2 wHi = waterHiSample(vGround);
  float waterRaw = mix(max(0.0, mvtWaterHere), wHi.x, wHi.y);
  // 해안 구역(isSeaZone)의 vElevM > 0 지형은 바다 폴리곤이 언덕·부두 위로 번지지 않도록 고도·고해상도 가드를 적용합니다.
  // 15 m DEM 텍셀이 항구 안벽·수문과 겹쳐 +0.5~+3.7 m 로 읽히는 내항 수면은 고해상도 MVT 물(wHi) + 평탄/비포장 가드로 보존합니다.
  float seaHillGuard = (uDemValid > 0.5 && isSeaZone)
    ? (1.0 - smoothstep(4.0, 7.0, elevF)) * smoothstep(0.25, 0.75, wHi.y)
    : 1.0;
  // 호수·강은 평탄한 수면(tanθ < 0.12, 오목/평지)에만 제한해 MVT 수면 폴리곤이 주변 산비탈 위로 기어오르는 현상을 차단합니다.
  float roadDryGuard = 1.0 - smoothstep(0.1, 0.5, vIsRoad);
  float flatWaterGuard = (1.0 - smoothstep(0.04, 0.12, slope)) * (1.0 - smoothstep(0.54, 0.68, convex));
  float waterRawFlat = waterRaw * seaHillGuard * (1.0 - smoothstep(0.45, 0.75, paveAny)) * flatWaterGuard * roadDryGuard;
  float waterAa = mix(0.18, clamp(pixG * 0.06, 0.015, 0.10), wHi.y);
  float waterMix = smoothstep(0.50 - waterAa, 0.50 + waterAa, waterRawFlat);
  float lakeShoreWet = smoothstep(0.08, 0.45, waterRaw * seaHillGuard * (1.0 - smoothstep(0.45, 0.75, paveAny)) * roadDryGuard) * (1.0 - waterMix) * (1.0 - smoothstep(0.14, 0.34, slope));

  // ── 구름 특유의 십자(+) 무늬가 겹쳐진 지면 스티플 직조 질감 (0.6 m ~ 4.5 km 전 구간) ──
  // 대각선 이웃은 배제하고 중심(0,0)과 상하좌우 팔(±1, ±2)만 합산하는 십자(+) 임펄스 컨볼루션을 2겹으로 중첩합니다.
  float lodCont = clamp(log2(max(0.20, pixG * 1.85)), -1.0, 5.0);
  float lodLo = floor(lodCont);
  float lodFrac = fract(lodCont);
  float dotCell0 = exp2(lodLo);
  float dotCell1 = dotCell0 * 2.0;
  vec2 gP0 = floor(wGround / dotCell0);
  vec2 gP1 = floor(wGround / dotCell1 + vec2(19.3, 41.7));
  float cImp0 = (smoothstep(0.66, 0.96, tn_hash(gP0)) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0))) * 0.95
    + ((smoothstep(0.66, 0.96, tn_hash(gP0 + vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 + vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 - vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 - vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 + vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 + vec2(0.0, 1.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 - vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 - vec2(0.0, 1.0))))) * 0.62;
  float cImp1 = (smoothstep(0.66, 0.96, tn_hash(gP1)) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1))) * 0.95
    + ((smoothstep(0.66, 0.96, tn_hash(gP1 + vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 + vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 - vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 - vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 + vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 + vec2(0.0, 1.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 - vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 - vec2(0.0, 1.0))))) * 0.62;
  float crossWeave = clamp(mix(cImp0, cImp1, lodFrac) * 0.65 + cImp1 * 0.35, -1.25, 1.25);
  // ⚠ 칸 크기는 0.5 m 밑으로 내려가지 않습니다(lodCont 하한). 눈높이가 낮고 땅이 가까우면(화소 ≈ 0.4 cm) 칸 하나가 화면 100 화소 넘게 커져
  //   밝고 어두운 네모 바둑판으로 보였습니다(2026-12-05 기기 확인, 눈높이 8.2 m 에서 아래를 볼 때). 칸이 화소의 8 배를 넘으면 사라지게 합니다.
  float grainNear = 1.0 - smoothstep(8.0, 24.0, dotCell0 / pixG);
  float dotDistFade = (1.0 - smoothstep(2200.0, 5500.0, vDistM)) * (1.0 - 0.85 * waterMix) * grainNear * (1.0 - uFlatGround);
  float voxelGrain = crossWeave * dotDistFade;
  float voxelPaveScale = mix(1.0, 0.25, paveAny);
  alb *= 1.0 + voxelGrain * 0.055 * voxelPaveScale;

  // ── 계절·고도별 설선(Snow line) 및 겨울철 적설 알베도 ─────────────────────────
  // 겨울철(또는 한파·강설 기상, 고산 설선 위)에는 산능선·평지·인도에 밝은 눈이 쌓이고,
  // 급경사 암벽이나 바닷물·제설된 간선 차도는 원래 색을 더 많이 유지합니다. 여름에는 snowMask = 0 으로 100% 원래 색입니다.
  float snowMask = 0.0;
  float snowDrift = 0.0;
  float rainWet = 0.0;
  if (uSurfaceWeatherValid > 0.5 && fineW > 0.5 && dem_inside(vGround) > 0.5) {
    vec4 sw = texture2D(uSurfaceWeatherTex, dem_uv(vGround));
    // 도로 제설(paveA/paveC)과 수면 제외는 고해상도 프래그먼트에서 선명하게 유지합니다.
    float roadClear = mix(1.0, 0.22, paveA) * mix(1.0, 0.78, paveC);
    snowMask = clamp(sw.r * roadClear * (1.0 - waterMix), 0.0, 0.96);
    snowDrift = clamp(0.72 + sw.b * 0.43 + 0.08 * voxelGrain, 0.72, 1.15);
    rainWet = sw.g * (1.0 - waterMix) * (1.0 - snowMask);
  } else {
    if (uSnowCover > 0.001 || vElevM > uSnowLineM - uSnowBeltM * 2.8) {
      // 지형 오목도(골짜기·계곡 > 0, 바람 맞는 볼록 능선 < 0): 골짜기를 따라 눈줄기(snow tongue)가 아래로 길게 뻗어 내려오고 능선 마루는 바람에 쓸려 암반이 드러남
      float localConcavity = hasAmbSample ? clamp((0.52 - ambSample.g) * 2.5, -0.75, 1.0) : 0.0;
      // 원경 산악에서도 골짜기·능선 굴곡이 살아나도록 법선 방향과 다중 스케일 공간 파동을 결합
      float aspectAngle = atan(n.x, n.z);
      float ridgeChuteWave = sin(aspectAngle * 3.0 + tn_noise(wGround / 320.0 + vec2(4.2, 7.8)) * 4.5);
      float gullyPull = (localConcavity * 0.65 + ridgeChuteWave * 0.35 * smoothstep(0.08, 0.45, slope)) * uSnowBeltM * 0.95;

      // 산맥·봉우리 단위의 거시적 설선 너울(1.85km / 420m)과 중·소규모 적설 굴곡(95m / 22m)을 중첩해 수평선처럼 칼같이 잘리는 현상을 제거
      float macroSnowWave = (tn_noise(wGround / 1850.0 + vec2(1.7, 4.3)) - 0.5) * uSnowBeltM * 1.45
                          + (tn_noise(wGround / 420.0 + vec2(8.1, 2.9)) - 0.5) * uSnowBeltM * 0.95;
      float mesoSnowNoise = (tn_noise(wGround / 95.0 + vec2(3.7, 9.2)) - 0.5) * uSnowBeltM * 0.58
                          + (tn_noise(wGround / 22.0 + vec2(19.1, 4.3)) - 0.5) * uSnowBeltM * 0.26;

      // 응달(북반구 북사면/남반구 남사면)과 지형 그림자(shade)가 진 곳은 설선이 훨씬 낮게 내려오고, 양지바른 남사면은 높게 후퇴
      float leeBias = -n.z * uSnowLatSign * (uSnowBeltM * 0.62) + shade * (uSnowBeltM * 0.38);

      float effectiveElevM = vElevM + leeBias + gullyPull + macroSnowWave + mesoSnowNoise;
      float elevSnow = smoothstep(
        uSnowLineM - uSnowBeltM * 1.25,
        uSnowLineM + uSnowBeltM * 1.15,
        effectiveElevM
      );
      float rawSnow = max(uSnowCover, elevSnow);

      // 설선 전이대(0 < rawSnow < 0.88)에서는 다중 스케일 패치(160m / 38m / 11m)와 오목지 가중치가 맞물려 계곡·응달부터 자연스러운 잔설 군락이 맺힘
      float patchN = 0.50 * tn_noise(wGround / 160.0 + vec2(12.3, 4.7))
                   + 0.32 * tn_noise(wGround / 38.0 + vec2(5.1, 13.7))
                   + 0.18 * tn_noise(wGround / 11.0 + vec2(21.4, 8.9))
                   + localConcavity * 0.14;
      float patchLow = 0.92 - rawSnow * 1.12;
      float patchHigh = patchLow + 0.24 + rawSnow * 0.18;
      float patchMask = smoothstep(patchLow, patchHigh, patchN);
      float baseSnow = rawSnow * mix(patchMask, 1.0, smoothstep(0.48, 0.90, rawSnow));
`;
