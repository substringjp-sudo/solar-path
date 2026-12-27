# 하네스 · 판정 — 기기 없이 재고 확인하는 법

한 줄: 판정 스크립트(`verify-*.js`)로 식 · 셰이더 글자를 검사하고, volsky 하네스로 앱과 같은 볼륨 장면을 헤드리스 크롬에서 그린다. 갱신: 2026-12-09

## 도구
| 도구 | 하는 일 | 쓰는 법 |
|---|---|---|
| `tools/shader-preview/verify-*.js`(약 200개) | 순수 함수 수치 · 셰이더 패치 글자 · 장면 연결을 검사. 브라우저 불필요한 것이 많음 | `node tools/shader-preview/verify-cloud-light.js` |
| volsky 하네스 `tools/genus-ruler/volsky/` | 앱의 `volumetricScene` 을 SwiftShader 크롬으로 그림 | `bash build.sh` 후 `node run.js jobs.json outDir W H` |
| `tools/genus-ruler/*/RULER-*.md` | 동결한 자(지표 · 문턱). 렌더 보고 문턱 바꾸지 않음 | 회차별 문서 |
| `tools/web-repro/` | 앱 SkyScene3D 를 웹으로 띄워 QR 장면 재현(§112). 지형 빛판 · 공기원근처럼 volsky 가 못 그리는 경로는 이것으로: `dev/shot-views.js`(시선 여러 개), 셰이더 항은 묶은 번들의 GLSL 문자열을 잠깐 바꿔 가림(2026-12-17 지평선 띠) | 가까운 땅이 검게 나옴(폰과 다름) |
| `tools/web-repro/` 관측 전후 | 해시 `noobs:1` = 예보만. 공항 관측 고정 자료는 `METAR_FIXTURE`(`shot-views.js` 가 `/api/metar/` 도 가로챔). WebGPU 는 Chrome 인자 `--enable-unsafe-webgpu --enable-features=Vulkan,WebGPU` 가 필요하고, 셰이더 오류는 콘솔 경고로만 나오고 화면은 검게 남음 |
| `tools/metrics/` | 이미지 → 지표(구름 비율 · 음영대비 · 점 격자 · 푸리에 규칙성 · 휘도/색). 하네스 PNG(알파 마스크) · 폰 스크린샷 · 사진에 같은 코드. 문턱 없음 | `node tools/metrics/measure.js out/*.png --job jobs.json` |
| `tools/photo-ref/`, `tools/qr-report/`, `tools/weather-truth/` | 사진 대조 · QR 해독 · 예보 참값 | |

## volsky 잡(job) 필드
`input`(lat · lon · date · az · el · fov · layers[{genus, cover, baseKm, band, thicknessM, opts}]), `options`(volumetricScene 옵션 — physics · cloudLight · edgeRough · debugDensityMul …),
`material`(셰이더 균일변수 덮어쓰기, 예 genusSkyPhys · genusSunMaxM), `clouds`(CloudsEffect 속성 · `clouds.X` 재질 매개변수), `fill`(skyLightScale · groundBounceScale), `tone`(0 = LINEAR), `frames`, `res`, `quality`(앱 기본 low), `exposureScale`.
결과: `name.png`, `name.alpha.png`, `results.json`(physics: tauCore · tauRendered 등).
앱 기본에 맞추려면 options 를 SkyScene3D.tsx 의 `vol.setOptions({...})` 와 같게(accurateSunBelowDeg 91 · macro 1 · physics true …).

## 함정(실제로 밟은 것)
- **폰에서도 잼**(2026-12-26): `run-phone.js`(USB 연결 폰의 Chrome, 앱은 안 건드림). 맥은 mediump 를 32비트로 계산하고 드라이버도 달라 폰에서만 틀리는 그림을 못 잡음 — 구름 셰이더를 크게 바꾸면 폰 그림도 맥과 비교.
- **기본 환경은 맥북 실제 GPU**(2026-11-26 사용자 결정): `run-desktop.js`(Chrome, ANGLE Metal). 폰과 같은 `MAX_TEXTURE_IMAGE_UNITS`=16 이라 텍스처 초과가 그대로 재현되고, 장면당 약 2 초(컨테이너는 분 단위). 컨테이너 SwiftShader 는 한도가 커서 #174 문제를 가렸으니 보조로만. 필요: `npm install --no-save playwright`(맥북은 `NODE_PATH=/tmp/pwtool/node_modules`), 기기 장면 `jobs-device-1611.json`. 환경변수 `GPU=swiftshader` · `HEADFUL=1` · `BROWSER=chromium` · `NO_BUILD=1`.
- **SwiftShader 시간(ms)은 믿을 수 없음** — 그리기를 건너뜀. 성능은 정적 텍스처 읽기 수로 어림하고 기기에서 잴 것.
- **`load` 인자 = 3파장 대기 표** → 박명이 자주색. 앱은 15파장 — 쓰지 말 것.
- **알파는 takram 끝내기 문턱에서 잘림**(낮은 품질 투과율 ~1 %) → τ 를 재려면 `debugDensityMul` 로 밀도를 낮춰 선형 구간에서.
- **디버그 색 채널 포화**: 노출(해 고도 25°에서 ~7)을 곱하면 1 을 넘어 잘림 → tone 0 + 작은 배율.
- 프레임이 적으면 화소 알갱이가 많아 가장자리 판단이 어려움 → 확대 비교는 frames 64 · res 1.
- **takram 시간 업스케일은 표본을 평균하지 않음**(화소마다 마지막 표본 1 개) — PR #171 전에는 프레임을 늘려도 알갱이가 그대로(16 · 32 · 64 프레임 잡음 지표 13.1 같음). #171 부터 `cloudAccum`(기본 0.25)으로 누적.
- 기기와 하네스 차이: 기기는 예보 고리 · METAR · 두께로 층을 정함 — 하네스는 손으로 넣은 층. 같은 입력을 쓰려면 구름 모양 화면 값(종류 · 운량 · 높이)과 상태 줄 두께 · τ 를 옮길 것.
- **web-repro 하네스에는 디스크 캐시가 없음**(2026-12-17): `binaryCache` 어댑터가 비어 원거리 불빛 · 건물 메시 · MVT 가 늘 네트워크 경로. 폰에서 "다시 찾은 자리에서만" 나는 문제는 번들의 `let t=null},520,[]);`(setMvtDiskCacheAdapter 모듈)을 메모리 Map 어댑터로 바꾸고 `__set({lat,lon})` 로 갔다 돌아와 재현. 건물은 해시에 `bld:1` 을 줘야 켜짐(기본 꺼짐).
- 백그라운드 실행은 `( ... &)` 대신 도구의 백그라운드 실행을 쓸 것(조용히 죽은 적 있음).

- **잡 결과가 앞 잡에 따라 달라짐**(2026-12-09): 같은 장면이라도 잡 파일의 순서(앞 잡이 남긴 시간 누적 · 업스케일 이력 등)가 다르면 구름 휘도가 최대 10 % 다름. 판끼리 비교는 **같은 잡 파일 · 같은 순서**로만.
- **묶기 대체 모듈**(2026-12-09): `native-bake` 가 `require('expo')` · WASM(`node:fs`)을, `appPerf.ts` 가 `InteractionManager` 를 끌어와 묶기가 깨졌음 → `stubs/expo.js` · `--external:node:*` · react-native 대체 보강(`build.sh` · `run-desktop.js`). 옛 판은 `git archive <커밋> | tar -x -C 임시폴더` + `node_modules` 심링크로 풀고, 그 판에 없는 대체 모듈은 이 판의 것을 같은 인자로 넘겨 묶음.

- **하늘이 검게 · 구름도 검게 나옴**(2026-12-23, 해결): 하네스 탓이 아니라 웹 대기 산란 표의 첫 8장(고도 0~3 km)이 지워지던 엔진 버그(`atmosphereLutGenerator.ts` `render3D`). 고친 뒤에는 기본(스펙트럼) 경로로 하늘을 비교해도 됨. **2026-12-22 ~ 23 에 이 하네스로 뽑은 하늘 · 안개 색은 그 버그가 섞인 그림**(모양 · 분포 비교는 유효, 색 · 밝기 결론은 다시 볼 것). 구름 빛만 볼 때는 잡 `"out": "cloud"`, 해 쪽 굽기는 `sunBake=1`.
- **웹 앱 GPU 시간은 실행마다 2~3배 흔들림**(맥 클럭): 판 비교는 같은 페이지에서 균일변수를 강제로 바꿔 번갈아 재고, 끌기는 제자리로 돌아오게.

## 판정 묶음(구름 쪽)
`verify-cloud-light.js`(26: 빛 · 걸음 · 단위 · 보정), `verify-cloud-edge.js`(16), `verify-cloud-cells.js`(17). 미리 실패하던 것: `verify-tsun-*`(충돌), `verify-cirrus-fast`(2개) — main 에서도 같음.

## 출처
`docs/SKY_REBUILD_PLAN.md §2 · §9 · §10 · §15 · §17 · §28 · §112 · §124 · §137 · §138 · §169 · §180`, `tools/genus-ruler/README.md`, `docs/SANDBOX_MODE_PLAN.md §25`.

## Windows 셰이더 컴파일러(FXC) 확인
- 맥 · 폰에서 멀쩡한 셰이더도 Windows Chrome(ANGLE → D3D11 → `D3DCompiler_47.dll`)에서는 컴파일이 끝나지 않을 수 있음. 맥 화면만으로는 안 드러남.
- 확인법(리눅스 컨테이너): 앱이 넘기는 GLSL 을 Playwright 로 가로채 저장 → Wine 에서 Windows Chrome 의 `libGLESv2.dll` · `D3DCompiler_47.dll` 로 링크. `WINEDEBUG=+seh` 에 `stack overflow` 가 찍히면 FXC 무한 재귀(그냥 두면 멈춘 것처럼 보임).
- 2026-12-23 실례: 같은 유니폼을 바깥 `if (groundGrain > 0.5)` 와 안쪽 함수 `if (groundGrain < 0.5) return` 으로 겹쳐 검사 → 하늘 합성 셰이더 무한 재귀. **함수 안과 호출부에서 같은 유니폼을 반대 조건으로 겹쳐 검사하지 말 것.**
- **같은 실수 재발(2026-12-23)**: 근경 정밀 유리창의 `if (… && farWeatherOn > 0.5 …) … volEvalSurfaceCloudTrans(…)` 와 그 함수 안의 `if (farWeatherOn < 0.5) return 1.0;` → `vol:surfacePass` 링크 중 스택 초과. 실제 Windows 에서는 GPU 프로세스가 죽어 `CONTEXT_LOST_WEBGL`. 젖은 길 SSR 반복문은 원인이 아님(빼도 그대로 죽고, 이 호출만 고치면 24초에 통과). **`?near=1` · `?nature=1` 처럼 기본 꺼짐인 옵션도 켠 채로 FXC 를 돌려야 함.**
- 빨리 뜨는 법: `shaderSource` 에서 큰 조각 셰이더 원문은 기록만 하고 빈 `main` 을 넘기고 draw 를 비우면 소프트웨어 GPU 로도 10초 안에 86개가 모두 나옴.
- 그날 라이브 셰이더 85개 중 이 하나만 실패, 나머지 84개는 링크됨(가장 느린 것: 구름 행진 약 70초, 지형 12~13초).

## 기준 그림 다시 기록(2026-12-27)
- 같은 날 두 번째: 그늘 식을 해 높이로 맞춘 뒤 `live-scene` 360 · `volumetric` 96 · `sky-gl` 6 을 다시 기록. `npm run verify` 35 단계 중 실패는 `structure`(85건) · `shader-stagger`(3건)뿐, 둘 다 전부터 있던 것.
- 7종(live-scene · composer · sky-screen · sky-scene3d · sky-gl · sun-camera · volumetric)을 커밋 `f8520688` 의 깨끗한 사본에서 다시 기록. 커밋 안 된 `hazeLayer.ts`(다른 작업자)는 안 들어감 → 그 파일이 고쳐진 채로 돌리면 volumetric 18/96 · sky-gl `gl-dawn` 이 다르게 나옴(깨끗한 사본에서는 모두 통과). 그 변경을 커밋하면 이 둘을 다시 기록.
- 웹에서 카메라 모드를 뺀 것(12-21 `f51132ec`)에 맞춰 sky-screen 의 `expert-photo` 사례를 지움.
- 예전 sky-gl 기준은 거의 흰 화면(평균 250)이었음. 새 기준에는 실제 그림이 들어 있음.
- 12-20 뒤 여러 작업이 쌓인 차이를 한꺼번에 받아들인 것이라, 그 사이 변화를 하나씩 검사하지는 않음. 마무리 점검 수정이 volumetric 96장을 바꾸지 않은 것은 확인.
