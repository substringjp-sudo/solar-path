# 표시 경로 통일 설계 (하늘 · 지면 · 바다)

> 2026-12-16 설계 문서. **코드 변경 없음.** 단계마다 기본 꺼짐 실험으로만 넣고, 판정(verify-*)은 마지막에 사용자가 돌린다.
> 상위 계획: [engine-integration-plan.md](engine-integration-plan.md) 2단계 '노출 · 톤 경로 단일화'.

## 1. 지금 두 길 (같은 빛이 다른 길로 화면에 간다)

| | 하늘 · 구름 (컴포저) | 지형 · 바다 · 먼 수평선 · 건물 (`atm_display_ground`) |
|---|---|---|
| 복사휘도 출처 | Bruneton LUT (`SKY_SPECTRAL_RADIANCE_TO_LUMINANCE` 로 휘도 단위) | 해석식 `atm_*` (+ 구운 지형 공기원근 표) |
| 노출 | `exposureFor` = `autoExposure(해고도)`(`NOON_SCENE_LUM`=0.0146 기준 조도 표) × `overcastGain` × 측광 보정(GPU `meterGain`) × `spotGain` | `DISP_EXPO` × `atm_adaptation(해고도)`(1~`ADAPT_MAX`=16, 간상체 배율) × `atm_groundEyeAdapt`(1~3, 해 18°→−3°) × `atm_whiteBalance`. 지면 `uExposure`(=`groundLighting().exposure`)는 **조도 보정**이라 표시 노출과 다른 것 |
| 톤맵 | ACES (한 EffectPass 에 합침) | AgX 또는 ACES(`TONEMAP`) |
| 뒤처리 | 컴포저 대비·채도·블룸 | `DISP_SAT` → 휘도 pow 0.92 대비 → `minGlow` 바닥 → `atm_rodVision` → sRGB |

핵심: **노출 스칼라가 두 곳에서 따로 정해진다.** 하늘은 측광(장면 휘도 되먹임), 지면은 해 고도만의 닫힌 식. 그래서
- 끝색을 이을 때 `skyGain`(해 고도 × 방위 24×20 GPU 보정)이라는 **경험 환산 배율**이 낀다 — 사실은 `exposureSky(alt)/exposureGround(alt)`와 휘도 단위 차이, 에어로졸 양 차이가 한 숫자에 섞여 있다.
- 코드 주석(`atmosphere.ts` ~1575)이 이미 적어 둔 대로, 하늘에만 해 각도별 채도 변화(`DISP_CHROMA_FLOOR`)를 켜면 verify-haze(0.27>0.05) · verify-glitter(1.12배) · verify-bloom · 산 어긋남 0.198 이 깨진다.

## 2. 목표 모양

1. **측광 단계 하나**: 한 프레임에 노출 `E_disp`(스칼라 1개, 순응 포함)를 한 번 정해 하늘 합성 · 지면 · 바다 · 건물이 같은 uniform(`uDisplayExposure`)을 읽는다. 지면의 `DISP_EXPO·adapt·eyeAdapt` 는 `E_disp` 의 해 고도 모델 부분으로 흡수.
2. **톤 곡선 하나**: ACES/AgX 선택과 `DISP_SAT`·대비·`minGlow`·간상체를 공유 GLSL 청크 하나(`DISPLAY_TONE_GLSL`)로 두고, 하늘 합성 셰이더와 `atm_display_ground` 가 같은 함수를 부른다.
3. **환산은 유도로**: `skyGain`(경험) → `E_sky/E_ground · radianceUnitRatio`(유도) + 에어로졸 양 차이(이미 `terrainLutHazeEngine`으로 별도 처리). 그러면 날씨가 바뀌어도 재보정이 필요 없다.

## 3. 단계 (각 단계 기본 꺼짐 · 되돌리기 쉬움)

- **D0 측정(코드 변경 없음, 하네스만)**: 해 −6°~60°에서 ① 하늘 `exposureFor`(측광 켠/끈 두 값) ② 지면 `DISP_EXPO·adapt·eyeAdapt` ③ 둘의 비 `R(alt)` 를 표로 덤프하고, 지금 `skyGain`(고도 행 평균)과 `R(alt)·단위비`를 겹쳐 본다. 맞으면 환산을 유도식으로 갈아낄 근거, 어긋나면 어긋나는 구간(해 0~6°, 눈 순응 켜지는 곳)이 곧 통일 위험 구간.
- **D1 공유 uniform**: `uDisplayExposure` 를 컴포저와 지면 핸들이 같이 읽게 하되, 지면은 `useSharedDisplayExposure`=false 면 옛 식. 측광이 하늘을 밝게/어둡게 하면 지면도 같이 움직이는지(밝은 구름 장면 · 해 가까이 확대) 확인.
- **D2 공유 톤 청크**: 하늘 합성과 지면이 같은 `DISPLAY_TONE_GLSL`. 먼저 지면 쪽만 청크로 옮기고 결과가 비트 단위 같은지(골든 해시) 확인 → 그다음 하늘 쪽.
- **D3 환산 유도**: `uLutSkyGain` 을 `E` 비 유도값으로 대체(플래그). `compare:terrain-aerial` 5모드 + 새 '유도' 모드로 해 −3°~45° 이음매 비(면/하늘)를 `skyGain` 과 비교. 기준: 먼 수평선 이음매 비가 지금 최선(연무 .07: 0.95~0.98)을 해치지 않을 것.
- **D4 해 각도별 채도 켜기**: D1~D3 이 통과한 뒤에만 `DISP_CHROMA_FLOOR` 해 각도 경로를 켠다(위 verify 4개가 다시 통과해야 함).

## 4. 위험 · 사용자가 마지막에 볼 것

- verify-haze · verify-glitter · verify-bloom · verify-sun-angle-sat · verify-photo-match 는 이 경로에 직접 걸려 있다. D1 이후 모두 재실행, 골든은 검토 뒤에만 갱신.
- 측광은 장면 되먹임이라 지면이 같이 움직이면 **지형 밝기가 구름 양에 따라 출렁**일 수 있다 — 지면에는 느린 순응(시정수 ≥ 하늘)을 줄지 D1에서 판단.
- 폰 확인 필요: 일몰 · 박명(눈 순응 ×16 구간), 밤 `minGlow` 바닥, 야간 달빛 경로(`moonExposureOf`).
- 하늘 색 · 밝기는 사진 보정된 값이라 **하늘 쪽을 기준으로 두고 지면을 맞춘다**(반대로 하지 않는다).

## 5. 상태

- [ ] D0 측정 · [ ] D1 · [ ] D2 · [ ] D3 · [ ] D4 — 전부 미착수(설계만).
