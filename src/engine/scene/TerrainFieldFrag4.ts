/** FIELD_FRAG 조각 4/4 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
export const FIELD_FRAG_4 = /* glsl */ `
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
  // ── 공기원근 ─────────────────────────────────────────────────────────────
  //
  // ⚠ 연무의 끝색은 **그 방향의 하늘**이어야 합니다. 예전에는 방위 여섯 곳의
  // 평균 한 값(uHazeRadiance)을 하늘 전체에 썼습니다. 그러면 새벽에 해 쪽
  // 산이 **반대쪽 하늘색**을 뒤집어씁니다 — 뒤의 하늘은 주황인데 산만
  // 푸르스름해지는 것이고, 실기에서 "앞산이 원인불명으로 파랗다"고 한
  // 자리가 그쪽이었습니다. 옛 능선 띠는 이미 방향별 하늘색(hazeAt)을
  // 쓰고 있었으니, 새 지형만 뒤처져 있었던 셈입니다.
  if (uAerial > 0.5) {
    vec3 T = atm_aerialTransmittance(vDistM / 1000.0, 0.0,
                                     uBeta, uAngstrom, uElevScale);
    vec3 haze = uHazeRadiance;
    if (uHazeDirectional > 0.5) {
      vec3 dir = normalize(vViewDir);
      vec3 L = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad),
                   -cos(uSunAltRad) * cos(uSunAzRad));
      float elevDeg = degrees(asin(clamp(dir.y, -1.0, 1.0)));
      float cosG = clamp(dot(dir, L), -1.0, 1.0);
      // 지평선 아래를 보는 화소도 있으므로 하늘 모형에는 0.5° 를 하한으로
      // 넣습니다 — 그 아래로는 하늘이 정의되지 않습니다.
      // 산 그림자 속 공기는 해에서 곧장 오는 단일산란을 못 받습니다(hazeLitWeight).
      haze = atm_skyRadianceLit(max(0.5, elevDeg), cosG, uSunAltDeg,
        max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU),
        hazeLitWeight(dir, vDistM, hazeTgt));
      haze = max(haze, vec3(0.0));
    }
    // ⚠ (2026-10-02) 연무는 **하늘빛**이라 하늘과 같은 노출로 보여야 합니다. 예전에는 섞은 뒤 통째로
    //   지면 노출(uExposure)과 땅용 눈 순응(atm_groundEyeAdapt, 해 1° 에서 ×2.8)을 먹어, 해 쪽 먼 산이
    //   **제 뒤 하늘보다 밝게** 빛났습니다 — 후쿠이 2026-10-02 17:31, 능선 아래/위 밝기 비 1.0 대 사진 0.52~0.56.
    //   멀리 있는 산은 하늘에 잦아들 뿐 하늘보다 밝아질 수 없습니다. 물의 되비침(SeaPlane)이 같은 까닭으로
    //   이 배수를 미리 나누고 있습니다. 표면 몫(조도 × 알베도)은 예전 그대로 노출·순응을 받습니다.
    float hazeScale = uHazeSkyScale > 0.5 ? 1.0 / max(1e-4, uExposure * atm_groundEyeAdaptEff(uSunAltDeg)) : 1.0;
    if (uUseLutAerial > 0.5) {
      // LUT: 투과율·산란 비율(채널별)은 Bruneton, 끝색·노출은 위의 지면 하늘(haze). 날씨 연무 초과분은 옛 식 비율로 얹음.
      vec3 tL, fracL;
      vec3 dirL = normalize(vViewDir);
      vec3 sunL = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
      terrainAerialFetchW(dirL, vDistM * 0.001, sunL, max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), tL, fracL);
      // A안: 끝색도 같은 LUT 하늘(해 고도별 환산 배율 곱). 0 이면 위의 지면 하늘(atm) 그대로.
      if (uLutSkyGain > 0.0) haze = max(terrainAerialSkyEnd(dirL, sunL) * uLutSkyGain, vec3(0.0));
      col = col * tL + haze * fracL * hazeScale;
    } else {
      col = col * T + haze * (1.0 - T) * hazeScale;
    }
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
  if (uDiagRaw > 0.5) gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
#endif
}
`;
