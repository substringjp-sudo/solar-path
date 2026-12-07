# 다음 작업 — Antigravity 인수인계 (2026-12-07 작성)

이 문서는 Claude 세션이 토큰 부족으로 넘기는 **로딩 속도 작업 목록**입니다. 작업은 `CLAUDE.md` 규칙대로 **main 에서 직접** 하고, 끝날 때마다 커밋하고 `log.md` 맨 위에 한 줄을 넣습니다. push 와 Firebase 배포는 **사용자가 말할 때만**.

## 0. 원칙 (어기면 안 되는 것)
- **기능을 끄거나 생략하지 않습니다.** 줄이는 것은 계산 위치(네이티브·스레드)와 순서, 캐시뿐입니다. 품질이 하한입니다.
- **네이티브 결과는 JS 와 바이트가 같아야 합니다.** 새 커널마다 `tools/precompute/verify-*.js` 비교 도구를 만들고 다른 칸 0 을 확인합니다(예: `verify-stratiform.js`).
- 시작 흐름은 `src/components/VolumetricProbe/volumetricScene.ts` 의 `ckpt(...)` · `perfMark(...)` 로 계측합니다. 로딩 로그는 개발 패널 **로딩 로그 복사**.
- 기준 점검: `npx tsc --noEmit -p .` 는 **17 오류가 기존 기준**(늘리지 말 것). `node tools/shader-preview/verify-cloud-light.js` 는 **25/26 통과**가 기준.
- 빌드: `cd android && ./gradlew :app:packageRelease --rerun-tasks -q` (맥북). APK: `android/app/build/outputs/apk/release/app-release.apk`.

## 1. 지금 상태 (코드)
- 노이즈 3D · 대기 LUT: 디스크 캐시 적중 시 복원(장면생성 노이즈 ~1.0s, LUT ~0.4s).
- 셰이더 프로그램 바이너리 캐시(expo-gl 패치): 적중 0.2~7ms.
- 세포·가장자리 잡음 타일: `cellTileData.ts` 에 맥북에서 미리 구운 값(폰 1.4s → 3ms). 생성기 바뀌면 `tools/precompute/gen-cell-tile.js` 재실행 + `verify-cell-tile.js`.
- 판구름 원시장(stratiform): C++ 멀티스레드 `modules/native-bake/android/src/main/cpp/stratiform.h`, JNI `bake_jni.cpp`, Expo 모듈 `NativeBakeModule.kt`, 날씨 굽기 연결 `cloudGenus.ts` `nativePrecomputeStratiform`. **맥북 검증 0 칸 차이. 폰 실측은 아직 없음**(로딩 로그의 `[네이티브 판구름 자가 점검]` 확인).
- 날씨 굽기 단계별 계측 `날씨굽기:단계별 계산ms`, GL 막힘 호출자 기록 `[GL막힘호출:50ms 넘게 막은 곳]`, 셰이더 패치별 ms `장면생성:셰이더 패치별 ms`.

## 2. 해야 할 일 (우선순위 순)
1. **폰 실측 확인 (먼저).** 사용자 두 번째 실행 로그에서 `[네이티브 굽기 핵]`(멀티스레드 배율), `[네이티브 판구름 자가 점검]`(다른 칸 수 — 0 이 아니면 폰 수학 함수 차이를 먼저 분석), `날씨굽기:단계별 계산ms` 를 본다.
2. **날씨 굽기 나머지를 C++ 로.** 흐름 핵 `flowCoreSteps`(cloudFlow.ts) · 흐름 무늬 템플릿 `flowDetailField`(cloudGenus.ts) · 흐름 합성 `flowComposeSteps`(cloudFlow.ts) · `rankNormalize`/`quantileHist` · `growBeyondCapacitySteps`. 커널마다 맥북 바이트 비교 후 연결. 흐름 핵은 시드·바람 연속값에 의존하므로 디스크 캐시와 함께 본다.
3. **파동장** `cloudWave.ts` 의 `computeRawWaveOnWorklet`(`skyWorklet.ts`) 을 같은 모듈로. 지금은 `prefetchWaveRaw` 로 날씨와 동시에 돈다. 네이티브가 되면 JS 워클릿 대신 네이티브 스레드.
4. **구름 셰이더 재컴파일 3회 줄이기.** 로그에서 시작 중 `셰이더 변형 바뀜(재컴파일)` 이 3번(확산 0→4, 얼음 on). 최종 설정으로 한 번에 만들 수 있는지 확인(`cloudGenus.ts` `refreshVariant`). 기능은 그대로, 횟수만.
5. **프리워밍 JS 정지 7.4s**(4차 로그, 원인 미확인). `하늘:프리워밍` 구간의 `JS정지` 기록을 따라가 원인을 찾는다.
6. **합성기 생성 1.1~1.7s**(GL 막힘 호출 ~880회). 호출 목록 확인 후 막히는 호출만 줄인다(기능 유지).
7. **노출 측광 readPixels 2.3s**(`exposureMeter.measure`, 시작 중 GPU 대기). 기능은 끄지 말고, 측정 시점·순서만 조정하는 방법을 제안(사용자 확인 후 적용).
8. 날씨·파동장 결과의 디스크 캐시를 `plan.key`/`waveKey` 기준으로(같은 장소·같은 날 재진입 시 즉시 복원).
9. 네이티브 굽기를 백그라운드 스레드 풀로 미리 돌려 장면 생성과 겹치기(3번과 함께).

## 3. 완료 확인 체크리스트 (각 항목마다)
- [ ] 맥북 바이트 비교 0 칸 차이 (`tools/precompute/verify-*.js`)
- [ ] `tsc` 17 오류 유지, `verify-cloud-light` 25/26 유지
- [ ] `./gradlew :app:packageRelease` 성공
- [ ] `log.md` 맨 위 한 줄, 관련 위키 쪽 갱신
- [ ] main 에 커밋 (push 는 사용자 요청 시)
- [ ] Firebase 배포는 **사용자가 "배포해줘"라고 할 때만** (`firebase appdistribution:distribute … --testers <사용자 이메일>`, 이메일은 외부 요청에 쓰는 것이 허용된 유일한 경우)

## 4. 알려진 함정
- Expo Kotlin 비동기 함수 인자는 8개까지. 더 필요하면 리스트로 묶는다.
- `modules/native-bake/android/.cxx/` 는 빌드 캐시라 추적하지 않는다(.gitignore 확인).
- 폰에서는 `release` 빌드로만 판단한다(개발 번들은 느리고 `Maximum update depth` 경고가 있음).
- 같은 장소·날짜의 첫 진입은 계산이 필요하다. 그래서 계산 자체를 빠르게 하는 것이 목표다.
