/** SLAB_FRAG 조각 2/3 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
export const SLAB_FRAG_2 = /* glsl */ `
    vec3  beam   = L == 0 ? uBeamHigh : (L == 1 ? uBeamMid : uBeamLow);
    float expoL  = 1.0;   // §104 — 아래에서 자리가 정해진 뒤 셉니다
    float cellKm = L == 0 ? CELL_HIGH : (L == 1 ? CELL_MID : CELL_LOW);
    float tauK   = L == 0 ? TAUK_HIGH * uTauScale.x : (L == 1 ? TAUK_MID * uTauScale.y : TAUK_LOW * uTauScale.z);
    float seed   = float(L) * 31.7;
    vec2  wind   = L == 0 ? uWindHigh : (L == 1 ? uWindMid : uWindLow);
    vec2  windNorm = length(wind) > 1e-3 ? normalize(wind) : vec2(1.0, 0.0);

    // ── 지상 위치는 층 밑면에서 **한 번만** 풉니다 ─────────────────────
    //
    // 예전에는 스텝마다 h 를 바꿔 다시 투영했습니다. 시선이 누울수록
    // 지상거리는 h 에 거의 비례하므로, 밑면 1.4km / 꼭대기 3.0km 면
    // **지상 위치가 두 배 벌어집니다.** 그러면 세 스텝이 같은 구름의
    // 위아래가 아니라 서로 무관한 세 겹이 되고, 틈이 겹칠 확률이 p^3 으로
    // 줄어 대비가 통째로 사라집니다.
    //
    // 측정(태양 0°, build-sunset-gap): 명암폭 28.1 → 65.2, 세로기울기
    // 0.954 → 0.857. 체적 스텝은 이제 **음영만** 나눕니다.
    // 관측자보다 **위** 층은 예전처럼 지평선 위만. **아래** 층(운해)은
    // 시선이 껍질에 닿는 동안 — 곧 먼 가장자리 아래 전부.
    //
    // §82 — 저층은 **윗면**(단면의 반값 폭)을 넘어서야 "위" 입니다. 예전에는
    // hBase(덱 한가운데)를 넘는 순간 판을 아래로 뒤집어, 관측자 바로 밑에
    // 1.6km 짜리 판이 생겼습니다.
    float deckTop = L == 2 ? slab_lowSurfKm() : hBase;
    float thickBelow = (L == 2 && uLowDeckKm.y > 0.0)
      ? max(uLowDeckKm.y - uLowDeckKm.x, 0.15) : hThick;
    bool layerBelow = uObserverAltKm > deckTop;
    if (uPassMode > 0.5 && uPassMode < 1.5 && layerBelow) continue;
    // §116 — 두 번째 판은 아래 층에 더해, 산에 막힌 시선의 **산 앞 구름**도 그립니다(아래에서 거리로 가름).
    bool ridgeRay = uRidgeClouds > 0.5 && tHitData < 1e8;
    if (uPassMode > 1.5 && !layerBelow && !ridgeRay) continue;
    // 덱 **속**(밑면 < 관측자 ≤ 윗면)이면 올려다본 구름이 관측자 바로 위에서
    // 시작합니다. 아래를 보면 안 그립니다(안개 상태는 그리지 않음 — §82.5).
    float hSurf = layerBelow ? deckTop : max(hBase, uObserverAltKm + 0.01);
    SlabGeom geom = slab_sphereIntersect(sinE, cosE, hSurf);
    if (!layerBelow && sinE <= uHorizonSinE) continue;
    if (!geom.hit) continue;
    // §83 — 운해(아래 층)만 땅과 견줍니다. 올려다보는 하늘은 예전 그대로.
    if (layerBelow && (distOn ? geom.sDistKm > tTerr : slab_terrainBlocks(dir, sinE, cosE, geom.sDistKm))) continue;
    if (!layerBelow && geom.sDistKm > tBlockSky) continue;
    // 시선이 산에 막히고 이 층 구름이 산보다 **가까우면**, 나눠 그릴 때 그 구름은 첫 판(산 전)이 아니라
    // 두 번째 판(산 다음)의 몫입니다 — 첫 판에 그리면 산이 그 위를 덮어 산이 구름 앞으로 나옵니다.
    bool frontOfRidge = !layerBelow && ridgeRay && geom.sDistKm <= tHitData;
    if (uPassMode > 0.5 && uPassMode < 1.5 && frontOfRidge) continue;
    if (uPassMode > 1.5 && !layerBelow && !frontOfRidge) continue;
    vec2 km = dir.xz * geom.distRatio;
    // §105 — 이 구름 자리에서 본 해: 해쪽으로 떨어진 만큼(d/R) 높습니다. 방향·직달·노출 맞춤이
    // 모두 이 값을 씁니다. 관측자 둘레(d≈0)에서는 예전 층 값과 같습니다.
    float dSunDeg = degrees(dot(km, sunXZ) / SLAB_R_EARTH);
    // §106 — 빛이 **들어오는 방향**은 그 자리의 국소 수평 기준 겉보기 고도입니다: 진짜 해 고도
    // (관측자 해 + d/R) + 굴절. dip 은 "해가 보이느냐"(직달 표가 셈)이지 방향이 아닙니다 — 예전에는
    // dip 을 방향에도 더해, 해 0° 에 머리 위 1.5km 구름이 빛을 1.25° 위에서 받았습니다. 실제로는
    // 거의 수평(굴절 0.43°)이고, 해가 지면 **아래에서** 올라옵니다(밑면이 붉게 타는 까닭).
    if (uBeamLUTGain > 0.0) {
      vec4 bt = slab_beamLUT(L, dSunDeg);
      beam = slab_beamDecode(bt);
      sunElevC = radians(uSunAltDeg + dSunDeg + slab_refrDecode(bt));
    } else {
      sunElevC = radians(uSunAltDeg + dipDeg + dSunDeg);
    }
    sinSunC = sin(sunElevC); cosSunC = cos(sunElevC);
    sunDirLocal = normalize(vec3(sunXZ * cosSunC, sinSunC));
    expoL = slab_expoNorm(beam, sinSunC, uCloudModel > 0.5 ? ambHemi : ambBase);
    vec4 cv = texture2D(uCoverTex, slab_coverUv(km, uRangeKm));
    float cover = L == 0 ? cv.b : (L == 1 ? cv.g : cv.r);
    float conf  = cv.a;
    vec2 kmN = km + wind * uDriftHours;

    // ── 층 사이의 빛 (§88) ────────────────────────────────────────────────
    //
    // 예전에는 층마다 **위는 텅 빈 하늘, 아래는 맨땅(알베도 0.15)** 이었습니다.
    // 중층이 100% 덮여 있어도 저층은 해와 열린 하늘을 온전히 받았고(중층 0%·100%
    // 에서 저층 밝기가 소수점까지 같음), 운해 위의 구름 밑면은 발밑의 하얀 바다를
    // 모른 채 땅빛만 받았습니다. 사진(두 층 사이, 해질녘)과 렌더의 비가 0.96 대
    // 1.52 로 갈렸습니다(§86).
    //
    // 1) **아래**: 이 층 밑이 구름이면 그 반사율이 땅 대신 바닥이 됩니다.
    //    ag = mix(땅, R아래, 아래층 운량) — 아래에서부터 쌓습니다.
    // 2) **위**: 윗층마다 — 직달은 태양 쪽으로 그 높이까지 올라간 자리의 운량만큼
    //    가려지고(투과 exp(−τ/sin h)), 하늘은 머리 위 운량만큼 **윗층을 투과한
    //    확산광**으로 바뀝니다. 두 층 사이에서 빛이 오가므로 1/(1 − R위·ag) 를
    //    곱합니다(되튐).
    // R·τ 는 층의 명목값입니다(slab_nomTau). 새 조정 상수는 없습니다.
    float agBelow = uCloudGroundAlb;
    for (int K = 2; K >= 0; K--){
      if (K <= L || uInterLayer < 0.5) break;
      agBelow = mix(agBelow, slab_nomR(K, uCloudAsym), slab_covOf(cv, K));
    }
    float upDir = 1.0;
    vec3 upHemi = ambHemi, upSide0 = ambVertAnti, upSide1 = ambVertSun;
    // ── 해가 낮을 때, 해쪽 먼 구름이 노을빛(해쪽 지평선 띠)을 가림 (§103) ──
    //
    // 이 셰이더에서 노을 구름을 분홍으로 칠하는 것은 직달이 아니라 **해쪽 수직면이
    // 받는 하늘빛** — 해쪽 지평선 위의 밝은 띠입니다(위 수직면 적분 주석). 직달은
    // 해쪽 저층에서 해 +5° 에도 밝기의 1~2% 뿐이었습니다(verify-twilight-glow 의 자료 2).
    // 그 띠를 이 층 고도에서 보면 8~90km 앞의 같은 층·윗층을 지나므로, 그 자리
    // 운량만큼 띠가 가려지고 옆면은 해 반대쪽 하늘만큼만 밝습니다. 가린 몫만큼
    // 해쪽 수직면 빛을 반대쪽 수직면 빛으로 바꿉니다 — 둘 다 이미 있는 하늘
    // 적분이라 새 밝기 상수는 없습니다. 해가 이 층에서 3° 넘게 떠 있으면 하늘빛이
    // 해 둘레 광환이 지배해 지평선 띠 이야기가 아니므로 건드리지 않습니다.
    // 사용자 제안: "태양이 있는 방향에서 낮은 구름에 해당하는 먼 거리에 구름이
    // 있으면 어둡게, 없으면 밝게."
    if (uCloudModel > 0.5) {
      float glowW = smoothstep(3.0, 0.0, degrees(sunElevC));
      if (glowW > 0.0) {
        float blk = 0.0;
        for (int s = 0; s < 4; s++){
          float dK = s == 0 ? 8.0 : (s == 1 ? 20.0 : (s == 2 ? 45.0 : 90.0));
          vec4 cvF = texture2D(uCoverTex, slab_coverUv(km + sunXZ * dK, uRangeKm));
          float open = 1.0;
          for (int K = 0; K < 3; K++){
            if (K > L) break;          // 이 층과 윗층만 — 아래층은 시선 아래입니다
            open *= 1.0 - slab_covOf(cvF, K);
          }
          blk += 1.0 - open;
        }
        upSide1 = mix(upSide1, upSide0, blk * 0.25 * glowW);
      }
    }
    // 윗층이 앞으로 흩은 햇빛 — 방향을 대부분 간직합니다(아래 릴리프에서 씀).
    vec3 upFwd = vec3(0.0);
    for (int U = 0; U < 2; U++){
      if (U >= L || uInterLayer < 0.5) break;
      float hU = U == 0 ? uLayerAltKm.z : uLayerAltKm.y;
      if (hU - hBase < 0.1) continue;
      float tanS = max(tan(max(sunElevC, 0.0)), 0.02);
      vec2 offKm = sunXZ * min((hU - hBase) / tanS, uRangeKm);
      vec4 cvS = texture2D(uCoverTex, slab_coverUv(km + offKm, uRangeKm));
      float covS = slab_covOf(cvS, U);
      float covA = slab_covOf(cv, U);
      float tauU = slab_nomTau(U);
      // 직달은 **윗층의 실제 두께장**을 태양 쪽 교점에서 읽습니다. 운량(고른 값)으로
      // 가리면 흐린 날 저층이 고르게 칠해져 무늬가 사라집니다 — 국소대비가 사진의
      // 0.52배 → 0.06배로 떨어졌습니다. 윗층의 틈과 얇은 곳으로 햇빛이 새야 아래가
      // 얼룩집니다. 잔무늬는 끕니다(det 0) — 굵은 모양만으로 충분하고 값이 쌉니다.
      vec2 windU = U == 0 ? uWindHigh : uWindMid;
      vec2 windNormU = length(windU) > 1e-3 ? normalize(windU) : vec2(1.0, 0.0);
      float thU = slab_layer_thickness(U, km + offKm + windU * uDriftHours, covS,
        U == 0 ? CELL_HIGH : CELL_MID, cvS.a, float(U) * 31.7, windNormU, 0.0, 1.0, 0.0, 1.0);
      float tauK_U = U == 0 ? TAUK_HIGH * uTauScale.x : TAUK_MID * uTauScale.y;
      // ⚠ **유사변환한 τ** 로 가립니다 — (1−g)τ. 물방울·얼음은 거의 앞으로만
      //   흩어서(g 0.85), 몇 도 꺾인 빛은 여전히 해 쪽에서 오고 릴리프를 해처럼
      //   비춥니다. 이 셰이더의 2-stream 이 이미 같은 변환을 씁니다. 처음에 맨 τ 를
      //   썼더니 권운(τ 1.7) 밑이 직달의 7% 만 받아 온 하늘이 회색으로 가라앉았습니다.
      float trDir = exp(-(1.0 - uCloudAsym) * thU * tauK_U / max(sinSunC, 0.05));
      float tpU = (1.0 - uCloudAsym) * tauU;
      float trDif = 2.0 / (tpU + 2.0);
      // 윗층 U 바로 밑의 바닥 — U 보다 아래 층들(이 층 포함)과 땅.
      float agU = uCloudGroundAlb;
      for (int K = 2; K >= 0; K--){
        if (K <= U) break;
        agU = mix(agU, slab_nomR(K, uCloudAsym), slab_covOf(cv, K));
      }
      float bounce = 1.0 / max(1.0 - slab_nomR(U, uCloudAsym) * agU, 0.2);
      // 에너지를 나눕니다: 윗층을 지난 빛 중 **직달로 계속 가는 몫(trDir)** 은
      // 아래에서 Edir 이 따로 세므로, 확산으로는 나머지만 보탭니다.
      vec3 dirTop = beam * upDir * max(sinSunC, 0.0);
      // ⚠ 윗층을 지나며 흩어진 햇빛(trDif − trDir)은 **등방이 아닙니다.** g 0.85 라
      //   해 쪽이 훨씬 밝고(구름 너머 해가 있는 자리가 환한 것), 아래 구름의 릴리프를
      //   여전히 해 쪽에서 비춥니다. 이걸 고르게 펴면 흐린 날 저층의 무늬가 통째로
      //   사라졌습니다(국소대비 사진의 0.52배 → 0.06배). 따로 들고 가서 릴리프에만
      //   방향을 씌웁니다 — 평평한 면에서는 고르게 편 것과 **같은 값**입니다.
      vec3 fwd = max(trDif - trDir, 0.0) * dirTop * bounce;
      vec3 under = trDif * upHemi * bounce;
      upHemi  = mix(upHemi,  under, covA);
      upSide0 = mix(upSide0, under, covA);
      upSide1 = mix(upSide1, under, covA);
      upFwd   = mix(upFwd, fwd + upFwd * trDif * bounce, covA);
      upDir  *= trDir;   // 틈(두께 0)이면 1 — 운량을 따로 곱하지 않습니다
    }

    // ── 구름 군집 — 셀보다 **큰** 규모 (계획 37절) ────────────────────
    //
    // slab_fbm 은 셀 크기에서 시작해 옥타브마다 **더 잘게만** 갑니다.
    // 그래서 이 필드의 최대 특징이 셀의 1.7배 — 저층 3.3km 뿐입니다.
    // 실제 적운 벌판은 수십 km 짜리 군집과 구름거리로 조직됩니다.
    //
    // 그게 없으면 먼 하늘이 무너집니다. 고도 5°에서 3.3km 구름은 가로
    // 11° · 세로 0.95° 짜리 얇은 조각이라, 여러 개가 겹쳐 균일한 띠로
    // 뭉갭니다. 같은 고도에서 20km 군집이면 가로 60° 로 남습니다.
    // ("먼거리 구름이 갈수록 작게 보이고 뭉쳐 있다" 는 지적의 정체)
    //
    // 원근으로 작아지는 것 자체는 옳으므로 건드리지 않습니다. 모자란
    // 것은 **큰 규모**이지 원근이 아닙니다.
    //
    // 평균이 1 이라 예보 운량을 밀지 않습니다 (fbm 평균 0.5 → 0.55+0.45).
    float cluster = mix(1.0,
      0.55 + 0.9 * slab_fbm(kmN / max(1e-3, cellKm * uClusterMul) + 71.3, 3),
      uClusterAmt);

    // ── 근거리 볼륨 (계획 27·33절) ──────────────────────────────────────
    //
    // 저층에서만, 관측자 기준 수평 uNfCapKm 안에서만 씁니다. 그 밖은 아래
    // 껍질 근사가 그대로 맡습니다. 평판 근사입니다(구면 보정 없음) — 22km
    // 안에서 곡률 오차는 지구 반지름 대비 38m로 층 두께의 몇 % 뿐이고,
    // 근거리 볼륨 하네스가 그 근사로 이미 검증됐습니다(계획 27·33절).
    //
    // ⚠ **이음매가 없습니다.** 이 볼륨의 구름 밑면(genus에 따라
    // 0.7~1.1km)이 아래 껍질의 밑면(hBase=1.5km)과 다른 높이라, uNfCapKm
    // 경계에서 밑면이 뚝 바뀝니다. 다음에 볼 자리로 33.6절에 적어 뒀습니다.
    float genus = (L == 2) ? texture2D(uGenusTex, slab_coverUv(km, uRangeKm)).r : 0.0;
    bool nfUsed = false;
    // ⚠ 근거리 볼륨은 **올려다보는** 모형입니다(밑면부터 적분). 관측자가
    //   층 위에 있으면 쓰지 않고, 밑면 높이도 관측자 기준으로 잽니다.
    if (L == 2 && uNfEnable > 0.5 && cover > 0.02 && !layerBelow) {
      float nfB = nf_baseKm(genus) - uObserverAltKm, nfT = nf_thickKm(genus);
      float nfT0 = nfB / sinE;
      float nfT1 = min((nfB + nfT) / sinE, uNfCapKm / cosE);
      if (nfT1 > nfT0) {
        int nfN  = int(min(uNfViewSteps, 48.0));
        int nfSN = int(min(uNfShadowSteps, 8.0));
        float nfDt = (nfT1 - nfT0) / float(nfN);
        // 화소마다 시작점을 흔들어 스텝 밴딩을 잡음으로 바꿉니다 — 슬랩의
        // 잔무늬 발자국 LOD 와 같은 이유(계획 8절), 스텝이 성글어 안
        // 흔들면 가로줄이 보입니다.
        // slab_hash21 을 씁니다 — sin·dot 해시(예전 여기 값)는 낮은 정밀도에서
        // 방향성 얼룩을 남깁니다. 그 결과가 verify-device-repro 의
        // 격자성(축 정렬 무늬) 판정에 그대로 잡혔습니다.
        float nfJit = slab_hash21(gl_FragCoord.xy);
        float nfTrans = 1.0;
        vec3 nfAcc = vec3(0.0);
        for (int i = 0; i < 48; i++){
          if (i >= nfN) break;
          float nfS = nfT0 + (float(i) + nfJit) * nfDt;
          vec3 p = dir * nfS;
          p.xz += kmN - km;   // 슬랩과 같은 이류 — 같은 바람에 같이 흐릅니다.
          float d = nf_density(p, genus, cover);
          if (d <= 0.001) continue;

          // 자기그림자 / 연직 투과 — 운형에 따라 빛이 오는 방향이 다릅니다.
          // 적운은 직달광이 지배해 태양 쪽으로 걷고, 먹구름은 직달광이
          // 밑면까지 못 와 그 기둥을 연직으로 뚫고 내려온 확산광이 정합니다
          // (계획 33.3절 — 고정 걸음이 아니라 **남은 두께를 등분**해야
          // sunT 가 기둥의 연직 광학두께 그 자체가 됩니다).
          //
          // ⚠ 태양이 지평선 아래(uSunDir.y < 0)면 적운 쪽 행진이 판 밑으로
          // 빠져나갑니다 — 이 층은 1.6~2.6km 두께뿐이라, 아래로 꺾인 방향은
          // 한두 걸음 만에 구름을 벗어나 빈 공기만 잽니다. 그러면
          // nfShadow≈0, nfSunT≈1(안 가려짐)이 **밤에도** 나와, 그 값을 쓰는
          // 달빛 항이 감쇠 없이 구름 전체를 밝힙니다(실기기 재현 하네스에서
          // 잡힘 — 한밤중 화면 평균 휘도가 대낮과 맞먹었습니다). y 성분에
          // 바닥을 둬 행진이 항상 위쪽으로 기울게 합니다.
          vec3 nfSunDirUp = vec3(uSunDir.x, max(uSunDir.y, 0.15), uSunDir.z);
          vec3 nfLightDir = normalize(mix(nfSunDirUp, vec3(0.0, 1.0, 0.0), genus));
          float nfRemain = max(0.05, nfB + nfT - p.y);
          float nfDs = mix(1.8, nfRemain, genus) / float(nfSN);
          // 화소 하나로는 모자랍니다 — 그림자 스텝이 몇 개뿐이라(기본 5개)
          // 시선을 따라 흔들지 않으면 표본 높이(p.y)에 걸린 계단이 그대로
          // 가로줄로 남습니다. 표본 순번 i도 황금각으로 섞어 줄을 깹니다.
          float nfSj = fract(nfJit + float(i) * 0.6180339887);
          float nfShadow = 0.0;
          for (int j = 0; j < 8; j++){
            if (j >= nfSN) break;
            nfShadow += nf_density(p + nfLightDir * ((float(j) + nfSj) * nfDs), genus, cover);
          }
          float nfSunT = exp(-nfShadow * nfDs * mix(7.0, 5.0, genus));

          float nfTau = d * nfDt * mix(9.0, 14.0, genus);
          float nfA = 1.0 - exp(-nfTau);
          float nfT_ = 1.0 - nfA;

          // 아래부터는 위 껍질 경로와 같은 조명 재료(beam·ambBase·
          // horizonHaze·채도부스트)를 씁니다 — 색이 갈라지면 22km 경계가
          // 눈에 띕니다. reach 자리에 nfSunT, thick 자리에 d 를 씁니다.
          float nfPh = 0.45 + 0.55 * pow(max(cosG, 0.0), 5.0);
          vec3 cc = beam * nfSunT * nfPh * (0.20 + 1.15 * nfT_)
                  + ambBase * (0.26 + 0.30 * nfT_);

          if (nightFactor > 0.01 && uCityLight > 0.01) {
            float nfHFrac = clamp((p.y - nfB) / nfT, 0.0, 1.0);
            float nfUpwell = (1.0 - exp(-nfTau * 0.80)) * (0.85 - 0.40 * nfHFrac);
            cc += cityGlowColor * nfUpwell * nightFactor * 0.6;
          }

          cc = max(cc, ambBase * 0.18 * nfA);
          cc *= vec3(0.97, 0.99, 1.00);   // 저층 틴트 — 껍질 경로와 같은 값.

          cc *= expoL;   // §104 — 껍질 경로와 같은 노출 맞춤(같은 저층)
          float nfHaze = 1.0 - exp(-nfS * 0.0030);
          cc = mix(cc, horizonHaze, clamp(nfHaze, 0.0, 0.85) * uAerialScale);

          cc = max(cc, vec3(0.0));   // §108 — 껍질 경로와 같이 채도 외삽을 뺐습니다

          nfAcc += nfTrans * nfA * cc;
          nfTrans *= nfT_;
          if (nfTrans < 0.01) break;
        }
        float nfAlpha = 1.0 - nfTrans;
        if (nfAlpha > 0.0015) {
          lin = nfAcc + lin * nfTrans;
          acc = nfAlpha + acc * nfTrans;
          nfUsed = true;
        }
      }
    }

    // ── 비스듬히 뚫고 지나가는 거리 ────────────────────────────────────
    //
    // 구름 층은 두께가 있는 판입니다. 천정을 보면 시선이 그 두께를 수직으로
    // 지나지만, 지평선 쪽을 보면 **거의 나란히** 지나므로 훨씬 긴 거리를
    // 통과합니다. 그게 먼 하늘의 구름이 층층이 쌓여 벽처럼 보이는 이유입니다.
    //
    // 예전에는 이 항이 통째로 없어서, 고도 2°에서 본 구름과 천정의 구름이
    // **같은 광학두께**였습니다. 그래서 지평선이 물리와 반대로 옅어졌고,
    // 그걸 가리려고 아래 horizonFade 가 4.6°까지 넓게 걸려 있었습니다.
    //
    // 껍질 교점을 밑면·윗면 두 번 풀어 그 차이를 씁니다. 평면 근사 1/sin 은
    // 0.2°에서 286배로 발산하지만, 구면에서는 시선이 층을 빠져나가므로
    // 곡률이 상한을 정합니다 — 저층 38배, 중층 25배, 상층 17배.
    float slant = 1.0;
    {
      // 위에서 볼 때는 시선이 들어간 면(윗면)의 **반대편이 아래**입니다.
      float hOpp = layerBelow ? hSurf - thickBelow : hSurf + hThick;
      float tRef = layerBelow ? thickBelow : hThick;
      SlabGeom gTop = slab_sphereIntersect(sinE, cosE, hOpp);
      slant = gTop.hit
        ? clamp(abs(gTop.sDistKm - geom.sDistKm) / tRef, 1.0, 40.0)
        : 40.0;   // 반대편 면을 못 만나면 층을 끝까지 스치는 것
    }

    // 이 화소가 담당하는 지상 거리(반경 방향). 지평선으로 갈수록 시선이
    // 층을 스치듯 지나 급격히 늘어납니다.
    float footKm = uPixelAngleRad * geom.sDistKm / max(abs(sinE), 0.02);
    // 발자국이 셀 반쯤을 넘어서면 잔무늬를 믿을 수 없습니다.
    float det = 1.0 - smoothstep(0.45, 2.0, footKm / cellKm);
    // 잔 옥타브가 죽은 뒤에도 굵은 장은 한동안 더 해상됩니다. 셀의 3배에서
    // 놓기 시작해 9배(고도 0.4° 부근)에서 상수가 됩니다.
    float detCoarse = 1.0 - smoothstep(3.0, 9.0, footKm / cellKm);

    // 반대쪽 극단 — **천정** 입니다. 위를 보면 지상거리가 0 으로 수렴하므로
    // 노이즈 좌표도 한 점에 모입니다. 저층 기준 고도 75~90°가 통틀어
    // 0.19셀이라, 셀 규모 무늬로는 **아무 구조도 안 생깁니다**.
    //
    // ⚠ 옥타브를 더 켜는 것으로는 안 됩니다. fbm 은 옥타브마다 진폭이
    // 절반이라 8옥타브째 기여가 전체의 0.4% 입니다 — 실제로 +4 까지
    // 올려 봤지만 그림이 거의 그대로였습니다. 필요한 것은 스펙트럼 꼬리가
    // 아니라 **셀보다 훨씬 잔 규모의 독립 항**, 곧 구름 자체의 빌로우입니다.
    //
    // 그래서 세부 계수를 두 개로 나눕니다: det 는 지평선 쪽에서 잔무늬를
    // 끄고, billowAmt 는 천정 쪽에서 빌로우를 켭니다.
    //
    // ⚠ 빌로우를 하늘 전체에 켜면 노을이 망가집니다 — 셀 규모의 큰 덩어리를
    // 잔결로 잘게 부수기 때문입니다 (측정: 태양 0° 명암폭 95.5 → 67.7).
    // 그래서 **지상 좌표가 셀 하나도 못 채우는 곳**에서만 켭니다. 저층
    // 기준으로 천정이 0.125, 고도 50°가 0.59, 고도 14°(노을 시선)가 2.8
    // 입니다. 문턱을 넓게 잡으면 노을 시선까지 켜져 대비를 먹으므로
    // 0.4~2.0 으로 잡습니다 — 대체로 위를 올려다볼 때 켜집니다.
    float billowAmt = det * (1.0 - smoothstep(0.4, 2.0, length(km) / cellKm));

    // ── 수직 체적 스텝 (같은 구름의 위아래) ────────────────────────────
    //
    // 근거리 볼륨이 이 층·이 화소를 이미 그렸으면 건너뜁니다 — 같은 구름을
    // 두 방식으로 겹쳐 그리지 않습니다.
    if (!nfUsed)
    for (int S = 0; S < 3; S++){
      if (S >= nSteps) break;
      float sFrac = nSteps > 1 ? float(S) / float(nSteps - 1) : 0.0;


      // 윗면으로 갈수록 돔 형태로 둥글게 모이는 체적 프로파일
      float shape = 1.0 - sFrac * sFrac * 0.45;
      // 스텝이 달라도 씨앗은 **같습니다.**
      //
      // 예전에는 seed + S*0.15 였습니다. 0.15셀만큼 어긋난 노이즈를 세 겹
      // 겹치는 셈이라, 한 겹의 틈을 다른 겹이 메웁니다. 수직 체적이란
      // 같은 구름의 위아래이지 서로 다른 세 구름이 아닙니다. 두께장을
      // 공유하고 **음영만** 스텝별로 나눠야 틈이 틈으로 남습니다.
      //
      // 릴리프·자기그림자도 반드시 이 값을 씁니다 — 다르면 서로 무관한 두
      // 노이즈를 빼는 셈이라 기울기가 난수가 되고, 그걸 6배 키운 노멀이
      // 입체감을 만들기는커녕 지웁니다.
      float sSeed = seed;
      float thick = slab_layer_thickness(L, kmN, cover * shape, cellKm, conf, sSeed, windNorm, det, detCoarse, billowAmt, cluster);
      if (thick <= 0.0) continue;

      // ── 3D 입체 릴리프 음영 ──
      float eps = cellKm * SLAB_RELIEF_EPS;
      // ⚠ 릴리프도 **같은 cluster** 를 써야 합니다. 다르면 서로 무관한
      // 두 필드를 빼는 셈이라 기울기가 난수가 됩니다(실기기 결함 2번).
      float tX = slab_layer_thickness(L, kmN + vec2(eps, 0.0), cover * shape, cellKm, conf, sSeed, windNorm, det, detCoarse, billowAmt, cluster);
      float tY = slab_layer_thickness(L, kmN + vec2(0.0, eps), cover * shape, cellKm, conf, sSeed, windNorm, det, detCoarse, billowAmt, cluster);
      float dhdx = (tX - thick) / eps;
      float dhdy = (tY - thick) / eps;
      // 노멀 강도를 높여 구름 덩어리의 두께감(Bumpiness)을 강조합니다
      vec3 n = normalize(vec3(-dhdx * 6.0, -dhdy * 6.0, 1.0));

      // 태양광 릴리프 + 빗각 조명
      vec3 sunLightDir = normalize(vec3(sunXZ.x, sunXZ.y, max(sinE, 0.25)));
      float sunRelief = dot(n, sunLightDir);
      vec3 rake = normalize(vec3(-0.50, 0.60, 0.62));
      float ambRelief = dot(n, rake);
      float relief = mix(ambRelief, sunRelief, clamp(uSunAltDeg * 0.1 + 0.5, 0.0, 1.0));

      // 스텝별 분할 광학 두께
      float stepTau = (thick * tauK * slant) / float(nSteps);
      float T = exp(-stepTau);
      // 합성 알파는 **맨 τ** 입니다 — 뒤의 해 원반·별 같은 점광원은 앞으로 흩은 빛이 상을 못 지키므로
      // exp(−τ) 만 지나옵니다. 넓게 퍼진 뒤 하늘빛만 유사변환한 τ 로 비쳐 오는데, 그 몫은 아래 합성 직전에
      // 구름 자신의 빛에 더합니다(skyBehind). 2026-10-02 에 알파 자체를 exp(−(1−g)τ) 로 바꿨다가 흐린 하늘 뒤
      // 해 원반이 1% 새어 보였습니다(verify-sunrise-strip, 해가 밝힌 화소 27 — 해는 하늘의 수십만 배).
      float stepAlpha = 1.0 - T;
`;
