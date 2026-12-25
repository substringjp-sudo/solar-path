/** customCloudPass 레이마치 GLSL 조각 4/4 — 이어 붙이면 원래 CLOUD_RAYMARCH_FRAG(customCloudPassGlsl.ts 가 조립). 조각 경계는 줄 단위라 문자열은 그대로. */
export const RAYMARCH_PART_4 = /* glsl */ `
        // 지표면 반사 상향광 (구름 밑면은 지표에서 직접 조사되므로 위쪽 tauAbove가 아닌 아래쪽 gTbS로만 감쇠, 파동 덱에도 반영)
        mediump float gTbS = tauAbove * (hClamped / max(1.0 - hClamped, 0.12));
        mediump float gGndTrans = (genusDiffuseField(gTbS, max(gTbS, tauTotal), 2.0) + exp(-0.35 * gTbS)) * 0.5;
        mediump vec3 gGndIrr = 0.14 * (sunIrr * max(0.0, muLocal) * (0.25 + 0.55 * cBeamT) + skyIrr * 0.22) * 0.159155;
        mediump vec3 groundBounce = gGndIrr * (gGndTrans * mix(1.0, 0.65, isWaveDeck) * uSkyLightScale * uGroundBounceScale);
        mediump vec3 cityTerm = vec3(0.0);
        if (dot(uCityUp, vec3(1.0)) > 1e-6) {
          vec3 cRel = pos - uOriginM;
          mediump float cMap = sampleCityLight(vec2(dot(cRel, uEast), dot(cRel, uNorth)));
          mediump float cAltFade = exp(-max(h - 1000.0, 0.0) / 4500.0);
          mediump float cBaseFade = exp(-min(0.12 * gTbS, 3.5)) * (1.0 - 0.55 * hClamped);
          cityTerm = uCityUp * (cMap * cAltFade * cBaseFade);
        }
        mediump vec3 nightAmbTerm = uNightCloudAmb * (0.65 + 0.35 * hClamped);
        // 동시 달빛 복사 항 (박명·야간 연속 전이; 낮에는 uMoonIrrRatio <= 2.5e-6 으로 자연 묻힘)
        mediump vec3 moonTerm = vec3(0.0);
        if (uMoonIrrRatio > 1e-9 && muMoon > -0.08) {
          mediump float mTau = tauAbove / max(muMoon, 0.14);
          mediump float mAtten = exp(-min(mTau * 0.45, 6.0));
          moonTerm = moonIrrBase * (moonPhaseW * mAtten * powder * effBeamT) + moonSkyIrr * (0.025330 * gVertAmb * uSkyLightScale);
        }
        mediump vec3 sampleLit = sunIrrDirect * (ms * powder * farT * effBeamT * sunSelfAtten) + diff3DTerm + deckDiffTerm + skyTerm + groundBounce + cityTerm + nightAmbTerm + moonTerm;

        // 구름 내부 번개 3D 볼륨 점광원 산란 (In-Cloud Lightning)
        if (uLightningColor.w > 0.001) {
          vec3 toBolt = uLightningPos.xyz - pos;
          float dBolt = length(toBolt);
          float rBolt = max(uLightningPos.w, 600.0);
          float nD = dBolt / rBolt;
          mediump float boltAtten = exp(-nD * 1.15) / (1.0 + nD * nD * 2.5);
          mediump float boltPhase = mix(RECIPROCAL_PI4, hgPhase(dot(rayDir, toBolt / max(dBolt, 1.0)), 0.45), 0.45);
          sampleLit += uLightningColor.rgb * (uLightningColor.w * boltAtten * (0.65 + 3.2 * boltPhase) * (0.45 + 0.55 * clamp(density * 140.0, 0.0, 1.0)));
        }

        // 에너지 보존형 Beer-Lambert 적분
        if (volBadV3(sampleLit)) sampleLit = vec3(0.0);
        mediump float stepTrans = exp(-density * curStep);
        accumLight += transmittance * sampleLit * (1.0 - stepTrans);
        transmittance *= stepTrans;
      } else if (inCloud) {
        emptyStreak++;
        if (emptyStreak >= 3) {
          inCloud = false;
          didRewind = false;
        }
      }

      t += curStep;
    }
  }
#endif

  // 3D 구름 대기 원근(Aerial Perspective) — 하늘/지형과 동일한 Bruneton 4D 산란 LUT 통합 적용
  mediump float alpha = clamp(1.0 - transmittance, 0.0, 1.0);
  if (alpha > 0.002 && firstHitDist > 0.0) {
    mediump vec3 atmTrans, atmInscatter;
    computeBrunetonAerial(uCamPosEcef, camH, rayDir, firstHitDist, firstHitH, uSunDir, muSun, sunIrrBase, skyIrr, cosTheta, alpha, 120.0, atmTrans, atmInscatter);
    accumLight = accumLight * atmTrans + atmInscatter * alpha;
  }

  // 구름 하부 볼륨 빛내림(Crepuscular Rays: 8스텝, 활성 구름층+매크로 LUT 틈새 정렬) + 비기둥/미류운(Rain Shafts/Virga) (추가 샘플러 0개)
#if !defined(CLOUD_STAGE_FAR) && !defined(CLOUD_STAGE_MARCH)
  if (wantSubCloud) {
    bool doGodRay = uGodRayIntensity > 0.001 && muSun > 0.02 && cosTheta > 0.15;
    bool doRain = uRainShaftIntensity > 0.001;
    float tSubCap = min(terM, 26000.0);
    float tSubEnd = tStart > 120.0 ? min(tStart, tSubCap) : tSubCap;
    if ((doGodRay || doRain) && tSubEnd > 120.0) {
      mediump vec3 subLight = vec3(0.0);
      mediump float subTrans = 1.0;
      int subN = doGodRay ? 8 : 6;
      float dsSub = tSubEnd / float(subN);
      float invTileSub = 1.0 / max(uTileM, 500.0);
      float invExtKmSub = 1.0 / max(uMacroExtentM * 0.001, 1.0);
      mediump float shaftPhase = (min(hgPhase(cosTheta, 0.76), 1.65) * 0.86 + RECIPROCAL_PI4 * 0.14) * smoothstep(0.15, 0.72, cosTheta);
      mediump float rainPhase = hgPhase(cosTheta, 0.55) * 0.18 + 0.06;
      for (int s = 0; s < 8; s++) {
        if (s >= subN) break;
        float tS = dsSub * (float(s) + 0.25 + 0.50 * jit);
        vec3 pS = uCamPosEcef + rayDir * tS;
        float hS = length(pS) - uEarthRadiusM;
        if (hS < -50.0) break;
        if (doGodRay) {
          mediump float sunBeamT = 1.0;
          for (int k = 0; k < 4; k++) {
            float dsK = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
            if (dsK <= 1e-6) continue;
            float loK = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
            float hiK = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
            if (hiK <= loK) continue;
            float hCloudK = loK + 0.22 * (hiK - loK);
            if (hCloudK <= hS + 20.0) continue;
            float dToK = clamp((hCloudK - hS) / max(muSun, 0.07), 0.0, 48000.0);
            vec3 pC = pS + uSunDir * dToK;
            vec3 dRelC = pC - uOriginM;
            vec2 planeC = vec2(dot(dRelC, uEast), dot(dRelC, uNorth));
            vec2 wDrK = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
            mediump vec4 wMaskK = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
            mediump float covK = dot(textureLod(tWeather, planeC * invTileSub + wDrK + uLife.xy, 1.5), wMaskK);
            float mBandK = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
            if (uMacroOn > 0.5 && mBandK >= -0.5) {
              vec2 mDrK = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
              mediump vec4 msK = sampleMacroPair(clamp((planeC * 0.001 + mDrK) * invExtKmSub + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
              mediump float mCovK = mBandK < 0.5 ? msK.r : mBandK < 1.5 ? msK.g : msK.b;
              mediump float gMSK = dot(textureLod(tMacroLut, vec2(clamp(mCovK, 0.0, 1.0), 0.5), 0.0), wMaskK);
              covK = clamp((covK - gMSK) / max(1.0 - gMSK, 1e-3), 0.0, 1.0);
            }
            if (covK > 0.02) {
              mediump float iceK = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
              mediump float tauK = covK * covK * mix(3.4, 0.85, iceK) * min(2.2, (hiK - loK) / 1400.0 + 0.55);
              sunBeamT *= exp(-tauK);
              if (sunBeamT < 0.02) break;
            }
          }
          if (uFarSunOn > 0.5 && uFarSunWeight > 0.01 && sunBeamT > 0.02) {
            float dToBase = clamp((max(cloudBaseAlt, 600.0) - hS) / max(muSun, 0.08), 0.0, 45000.0);
            vec3 dRelBase = (pS + uSunDir * dToBase) - uOriginM;
            vec2 fUvS = clamp(vec2(dot(dRelBase, uEast), dot(dRelBase, uNorth)) / max(2.0 * uFarSunHalfM, 1000.0) + 0.5, vec2(0.0), vec2(1.0));
            sunBeamT *= mix(1.0, textureLod(tFarSun, fUvS, 0.0).r, uFarSunWeight * 0.55);
          }
          mediump float rayHaze = exp(-max(hS, 0.0) / 2600.0) * exp(-tS / 22000.0);
          subLight += subTrans * sunIrrBase * (uGodRayIntensity * 0.000018 * sunBeamT * rayHaze * shaftPhase * dsSub);
        }
        if (doRain && hS < uRainBaseM) {
          vec3 dRelR = pS - uOriginM;
          vec2 pMR = vec2(dot(dRelR, uEast), dot(dRelR, uNorth));
          mediump vec4 wR = textureLod(tWeather, pMR * invTileSub + vec2(uDriftU.x, uDriftV.x) + uLife.xy, 1.5);
          mediump float rainMask = uWaveOn > 0.5 ? 0.85 : smoothstep(0.42, 0.82, max(wR.r, wR.g));
          // 성숙한 응결 구름(tGrowth: qc * m) 아래에 국지적 강수 기둥/비꼬리(virga) 집중
          if (uGrowthOn > 0.5) {
            mediump vec4 gr0 = sampleGrowthLane(pMR, 0);
            mediump vec4 gr1 = sampleGrowthLane(pMR, 1);
            mediump float growthRain = max(gr0.g * (0.35 + 0.65 * gr0.a), gr1.g * (0.35 + 0.65 * gr1.a));
            rainMask = mix(rainMask, clamp(growthRain * 1.35, 0.0, 1.0), 0.65);
          }
          if (rainMask > 0.01) {
            mediump float streak = 0.62 + 0.38 * textureLod(tNoiseTile, vec2((pMR.x + pMR.y) * 0.00055, hS * 0.00012), 0.0).r;
            mediump float baseFade = smoothstep(uRainBaseM, uRainBaseM * 0.76, hS) * smoothstep(0.0, max(uRainBaseM * 0.12, 80.0), hS);
            mediump float rExt = uRainShaftIntensity * rainMask * streak * baseFade * 0.00013;
            mediump float rTrans = exp(-rExt * dsSub);
            mediump vec3 rLit = (sunIrrBase * rainPhase * 0.45 + skyIrr * RECIPROCAL_PI4 * 0.42) * 0.55;
            subLight += subTrans * rLit * (1.0 - rTrans);
            subTrans *= rTrans;
          }
        }
      }
      accumLight = subLight + subTrans * accumLight;
      transmittance *= subTrans;
      alpha = clamp(1.0 - transmittance, 0.0, 1.0);
    }
  }
#endif

  // 원거리 지평선 2D 구름 연속 연장(uMaxRayM ~ 385km): 3D 레이마칭과 동일한 운량·광학두께·원거리 일사(tFarSun)·대기원근으로 경계 단절 해소
  float farFirstHitOut = -1.0;
#if !defined(CLOUD_STAGE_SUB) && !defined(CLOUD_STAGE_MARCH)
  if (uFarHorizonOn > 0.5 && transmittance > 0.02 && terM > 1e11) {
    mediump vec3 farRgb = vec3(0.0);
    mediump float farAccA = 0.0;
    float farFirstHit = 0.0;
    float farFirstH = minAlt;
    float invTileM = 1.0 / max(uTileM, 500.0);
    float invTileKm = 1000.0 * invTileM;
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    for (int s = 0; s < 4; s++) {
      int k = int(s == 0 ? uFarOrder.x : s == 1 ? uFarOrder.y : s == 2 ? uFarOrder.z : uFarOrder.w);
      float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
      if (ds <= 1e-6) continue;
      float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      if (hi <= lo) continue;
      float hMidM = 0.5 * (lo + hi);
      vec2 fHit = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + hMidM);
      float d = camH < hMidM ? fHit.y : (fHit.x > 0.0 ? fHit.x : fHit.y);
      if (d <= 0.0) continue;
      // 3D 행진이 광학두께에 곱하는 1 − smoothstep(0.84, 1.0) 과 짝(두 몫의 합 = 1) — 넘겨받는 구간에서 구름이 두 번 그려지거나 비지 않음.
      float cutFade = smoothstep(uMaxRayM * 0.84, uMaxRayM, d) * (1.0 - smoothstep(345000.0, 420000.0, d));
      if (cutFade <= 0.005) continue;

      vec3 hitPos = uCamPosEcef + rayDir * d;
      vec3 hitUp = normalize(hitPos);
      vec3 dRel = hitPos - uOriginM;
      vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
      vec2 pKm = planeM * 0.001;
      bool isFarWave = uWaveOn > 0.5 && k == 0;
      mediump float fWisp = k == 0 ? uWisp.x : k == 1 ? uWisp.y : k == 2 ? uWisp.z : uWisp.w;
      mediump float fFloor = k == 0 ? uGenusFloor.x : k == 1 ? uGenusFloor.y : k == 2 ? uGenusFloor.z : uGenusFloor.w;
      mediump float dens = 0.0;
      if (isFarWave) {
        vec2 wxy = planeM + uWaveDriftM;
        vec3 wuv = vec3(wxy / max(2.0 * uWaveBox.x, 1000.0) + 0.5, 0.5);
        mediump float wv = textureLod(tWave, wuv, 0.0).r;
        mediump float ws = wv - uWaveP.x;
        mediump float wc = clamp(uWaveP.z * ws, 0.0, 1.0);
        mediump float wFine = textureLod(tNoiseTile, wxy * 0.00032, 0.0).a;
        mediump float wCarveFloor = clamp(uWaveP.z * 0.26, 0.24, 0.56);
        mediump float carve = (1.0 - wFine) * mix(wCarveFloor, 1.0, uWaveP.y) * 0.65;
        wc = clamp((wc - carve) / max(1.0 - carve, 0.15), 0.0, 1.0);
        dens = wc * (0.65 + 0.20 * (1.0 - uWaveP.y) * tanh(clamp(wv, -4.0, 4.0)));
        if (dens <= 0.005) continue;
      } else {
        vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
        vec2 kDr = k == 0 ? vec2(uDriftKmU.x, uDriftKmV.x) : k == 1 ? vec2(uDriftKmU.y, uDriftKmV.y) : k == 2 ? vec2(uDriftKmU.z, uDriftKmV.z) : vec2(uDriftKmU.w, uDriftKmV.w);
        float fMip = mix(0.8, 2.2, smoothstep(uMaxRayM * 0.85, 260000.0, d));
        mediump vec4 wMask = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
        // 낮은 시선은 층을 수 ~ 수십 km 비스듬히 지나므로 통과 구간의 세 자리 평균을 씀(한 점만 보면 덮인 층에도 가로 틈이 비쳤음).
        float fHalf = min(0.5 * (hi - lo) / max(abs(dot(rayDir, hitUp)), 0.02), 30000.0);
        vec3 fDirT = rayDir - hitUp * dot(rayDir, hitUp);
        vec2 fDirM = vec2(dot(fDirT, uEast), dot(fDirT, uNorth)) * fHalf;
        float fDensSum = 0.0;
        for (int c = 0; c < 3; c++) {
          vec2 fPm = planeM + fDirM * ((float(c) - 1.0) * 0.6667);
          vec2 fPk = fPm * 0.001;
          vec2 baseUv = fPm * invTileM;
          vec2 wUv = baseUv + wDr;
          mediump float fA = dot(textureLod(tWeather, wUv + uLife.xy, fMip), wMask);
          mediump float fB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUv + uLife.zw, fMip), wMask) : fA;
          dens = uLifeW > 0.002 ? mix(fA, fB, uLifeW) : fA;
          if (uSheetOn > 0.5) {
            vec2 wUvB = genusSheetB(baseUv + kDr * invTileKm);
            mediump float fBA = dot(textureLod(tWeather, wUvB + uLife.xy, fMip), wMask);
            mediump float fBB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUvB + uLife.zw, fMip), wMask) : fBA;
            mediump float densB = uLifeW > 0.002 ? mix(fBA, fBB, uLifeW) : fBA;
            dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(fPk + kDr))).x;
          }
          if (uLsAmt > 0.001) {
            mediump float densC = clamp(dens, 0.0, 1.0);
            dens = pow(max(densC, 1e-4), exp(-uLsAmt * (1.0 - 0.65 * fFloor) * 0.75 * (2.0 * genusLsField(fPk + kDr) - 1.0))) * step(1e-4, densC);
          }
          float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
          if (uMacroOn > 0.5 && mBand >= -0.5) {
            vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
            vec2 mUv = clamp((fPk + mDr) * invExtKm + 0.5, vec2(0.0), vec2(1.0));
            mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
            mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
            mediump float gMSRaw = dot(textureLod(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5), 0.0), wMask);
            mediump float gMS = breakCloudHole(fPk, kDr, length(kDr), gMSRaw, fWisp);
            dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
            mediump float fEdgePow = mix(1.35, 1.05, clamp(fWisp, 0.0, 1.0));
            dens = pow(max(dens, 1e-4), mix(1.0, fEdgePow, clamp(gMS * 1.25, 0.0, 1.0) * (1.0 - smoothstep(0.72, 0.96, mCov)))) * step(1e-4, dens);
          }
          if (dens <= 0.003) continue;
          fDensSum += float(farColumnDens(dens, wMask, ds));
        }
        dens = fDensSum / 3.0;
        if (dens <= 1e-6) continue;
      }

      // 연직 광학두께: 보통 층은 3D 밀도식의 연직 평균(farColumnDens), 파동 덱은 단면 적분 계수 0.38. 경사 경로는 구면(1/sinEl).
      mediump float fTauCol = float(isFarWave ? min(10.0, uExtUnit * ds * (hi - lo) * 0.38) * dens : min(10.0, uExtUnit * (hi - lo) * dens));
      mediump float sinEl = max(abs(dot(rayDir, hitUp)), 0.075);
      mediump float tauRay = fTauCol / sinEl;
      mediump float farA = 1.0 - exp(-tauRay * cutFade);
      if (farA <= 0.005) continue;

      // 3D 레이마칭과 동일한 다중산란(approxMS)·원거리 일사 차폐(tFarSun)·두-흐름 확산광·지표 반사광으로 경계 밝기/색온도 일치
      float muHit = dot(hitUp, uSunDir);
      float hHitKm = max(0.0, hMidM * 0.001);
      mediump vec3 fSunTrans = sampleTransmittanceLut(uEarthRadiusM * 0.001 + hHitKm, muHit) * cloudSunHazeT(hHitKm, muHit, uHazeP);
      mediump vec3 fSunE = uSolarIrradiance * fSunTrans * uSunRadToLum;
      mediump vec3 fSkyE = sampleIrradianceLut(uEarthRadiusM * 0.001 + hHitKm, muHit) * (2.0 * PI) * uSkyRadToLum;
      float fHorMu = -sqrt(max(0.0, 2.0 * hHitKm / (uEarthRadiusM * 0.001)));
      mediump float sunLit = smoothstep(fHorMu - 0.009, fHorMu + 0.009, muHit);
      mediump vec3 fSunIrr = fSunE * sunLit;
      mediump float isIce = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
      mediump float fBeamT = max(k == 0 ? uBeamTrans.x : k == 1 ? uBeamTrans.y : k == 2 ? uBeamTrans.z : uBeamTrans.w, 0.0);
      mediump float fFarT = 1.0;
      if (uFarSunOn > 0.5 && uFarSunWeight > 0.001) {
        vec2 fSunUv = clamp(planeM / max(2.0 * uFarSunHalfM, 1000.0) + 0.5, vec2(0.0), vec2(1.0));
        mediump vec4 fSunSamp = textureLod(tFarSun, fSunUv, 0.0);
        mediump float fMidW = smoothstep(2200.0, 3800.0, hMidM);
        mediump float fHiW = max(isIce, smoothstep(6000.0, 7800.0, hMidM));
        mediump float fChan = mix(mix(fSunSamp.r, fSunSamp.g, fMidW), fSunSamp.b, fHiW);
        fFarT = mix(1.0, clamp(fChan, 0.04, 1.0), uFarSunWeight);
      }
      mediump float fSunTau = clamp(fTauCol * 0.55 / max(muHit, 0.16), 0.0, 32.0);
      mediump float fDirFrac = exp(-mix(0.18, 0.34, fwdW) * (fSunTau + 0.45 * tauRay));
      mediump vec4 fPh0 = mix(vec4(RECIPROCAL_PI4), mix(phW0, phI0, isIce), fDirFrac);
      mediump vec4 fPh1 = mix(vec4(RECIPROCAL_PI4), mix(phW1, phI1, isIce), fDirFrac);
      mediump float fMs = approxMS(fSunTau, cosTheta, fPh0, fPh1);
      mediump float fFrontS = 1.0 / (1.0 + 0.14 * fSunTau + 0.010 * fSunTau * fSunTau);
      mediump float fBackS = max(0.28, 1.0 / (1.0 + 0.24 * fSunTau + 0.12 * tauRay));
      mediump float fPowderMask = 1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * fSunTau) * exp(-0.8 * tauRay);
      mediump float fPowder = mix(1.0, 1.0 - 0.65 * fPowderMask * exp(-fTauCol * 0.8), 1.0 - isIce);
      mediump vec3 fSunTerm = fSunIrr * (fMs * fPowder * fFarT * fBeamT * mix(fFrontS, fBackS, fwdW));

      mediump vec3 fDiffTerm = vec3(0.0);
      if (isFarWave) {
        mediump float fMuPos = max(0.0, muHit);
        mediump float fMu0 = sqrt(fMuPos * fMuPos + 0.0625 * smoothstep(-0.015, 0.14, muHit)) * smoothstep(-0.018, 0.035, muHit);
        mediump float fDsun = genusDiffuseField(fTauCol * 0.5, fTauCol, 1.0 / max(fMu0, 0.03));
        mediump float fDsky = genusDiffuseField(fTauCol * 0.5, fTauCol, 2.0);
        mediump float fSunW = 0.428571 * (1.0 + 2.0 * max(0.05, fMu0));
        mediump float fDiffBack = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, fTauCol - 1.5)), smoothstep(0.15, 0.88, cosTheta));
        fDiffTerm = (fSunIrr * (fFarT * fBeamT * fDiffBack * fMu0 * fSunW * fDsun) + fSkyE * (0.159155 * fDsky)) * 0.159155;
      } else if (uDiff3D > 0.0) {
        mediump float fT3 = 1.0 / (1.0 + 0.1125 * fSunTau);
        mediump float fMu3D = smoothstep(-0.015, 0.20, muHit);
        mediump float fDiff3DBack = mix(1.0, 0.52 + 0.48 * exp(-0.28 * fSunTau), smoothstep(0.10, 0.85, cosTheta));
        fDiffTerm = fSunIrr * (uDiff3D * 0.159155 * fFarT * fBeamT * fMu3D * fDiff3DBack * fT3 * (1.0 - exp(-fSunTau)));
      }

      mediump float fAntiSolar = mix(0.62, 1.0, exp(-0.18 * fSunTau));
      mediump float fSkyW = mix(0.025330 * mix(0.65, 1.0, fBeamT), 0.025330 * exp(-0.24 * fTauCol * 0.5), isFarWave ? 1.0 : 0.0) * fAntiSolar;
      mediump vec3 fSkyTerm = fSkyE * (fSkyW * uSkyLightScale);
      mediump float fGndTrans = (genusDiffuseField(fTauCol * 0.45, max(fTauCol, 0.01), 2.0) + exp(-0.35 * fTauCol * 0.45)) * 0.5;
      mediump vec3 fGroundBounce = 0.14 * (fSunIrr * max(0.0, muHit) * (0.25 + 0.55 * fBeamT) + fSkyE * 0.22) * (0.159155 * fGndTrans * mix(1.0, 0.65, isFarWave ? 1.0 : 0.0) * uSkyLightScale * uGroundBounceScale);
      mediump vec3 fMoonTerm = uMoonIrrRatio > 1e-9 && muMoon > -0.08
        ? (moonIrrBase * (moonPhaseW * exp(-min(fTauCol * 0.5 / max(muMoon, 0.14) * 0.45, 6.0)) * fBeamT) + moonSkyIrr * (0.025330 * 0.82 * uSkyLightScale))
        : vec3(0.0);
      mediump float fCityW = dot(uCityUp, vec3(1.0)) > 1e-6 ? sampleCityLight(planeM) : 0.0;
      mediump float fCityFade = exp(-max(hHitKm - 1.0, 0.0) / 4.5);
      mediump vec3 cloudLit = fSunTerm + fDiffTerm + fSkyTerm + fGroundBounce + fMoonTerm + uCityUp * (fCityW * 0.45 * fCityFade) + uNightCloudAmb * 0.80;
      farRgb = mix(farRgb, cloudLit, farA);
      farAccA = 1.0 - (1.0 - farAccA) * (1.0 - farA);
      if (farFirstHit <= 0.0 || d < farFirstHit) {
        farFirstHit = d;
        farFirstH = hMidM;
      }
    }
    if (farAccA > 0.004 && farFirstHit > 0.0) {
      mediump vec3 fAtmT, fAtmInscatter;
      computeBrunetonAerial(uCamPosEcef, camH, rayDir, farFirstHit, farFirstH, uSunDir, muSun, sunIrrBase, skyIrr, cosTheta, farAccA, 120.0, fAtmT, fAtmInscatter);
      farRgb = farRgb * fAtmT + fAtmInscatter * farAccA;
      if (volBadV3(farRgb)) farRgb = vec3(0.0);
      accumLight += transmittance * farRgb;
      transmittance *= (1.0 - farAccA);
      alpha = clamp(1.0 - transmittance, 0.0, 1.0);
      farFirstHitOut = farFirstHit;
    }
  }
#endif

  vec4 outCol = vec4(max(accumLight, vec3(0.0)), alpha);
  if (volBadV4(outCol)) outCol = vec4(0.0);
  fragColor = outCol;
  float outDistKm = firstHitDist > 0.0 ? min(firstHitDist * 0.001, 250.0) : (farFirstHitOut > 0.0 ? min(farFirstHitOut * 0.001, 250.0) : 250.0);
  float outHit = (firstHitDist > 0.0 || farFirstHitOut > 0.0) ? 1.0 : 0.0;
  float outTauProxy = clamp(-log(max(transmittance, 1e-4)) * 0.125, 0.0, 1.0);
  fragDepth = vec4(outDistKm, transmittance, outTauProxy, outHit);
#if defined(CLOUD_STAGE_MARCH) || defined(CLOUD_STAGE_SUB)
  if (outHit < 0.5) fragDepth = CLOUD_NO_DEPTH;
#endif
}
`;
