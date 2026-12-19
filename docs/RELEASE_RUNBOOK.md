# ForeScape 출시 전 자동 검증 & 배포 런북 (Release Runbook)

혼자 앱의 모든 화면과 엣지케이스를 손으로 점검하지 않고, **규격화된 자동 게이트 → 실기기 QA → 클라우드 기기 팜(Firebase Test Lab) → 스토어 배포** 순서로 출시 품질을 보증하는 표준 절차입니다.

---

## 1단계. 정적·다국어·번들 출시 게이트 (약 40초)

```bash
# 빠른 정적 게이트 (10초 이내, 커밋/수정 후 수시 실행)
npm run verify:release

# 전체 출시 게이트 (Android 릴리즈 JS 번들 + 내장 에셋 생성까지 검증)
npm run verify:release:full

# 한/영/일 전체 문구(~2,000개) 퇴고 리포트 재생성
npm run audit:copy
```

자동 검증 항목:
1. `tsc --noEmit` — TypeScript 타입 오류 0건
2. `npx expo-doctor` — Expo SDK 호환성·중복 네이티브 의존성·필수 peer dependency 18/18 통과
3. 다국어 문구 무결성 — `i18n.ts` 키 균형, `L3()` 인자/한글 누출/구 브랜드명(`Beforeglow`)/개발자 용어(`굽기/bake`) 차단
4. UI `.tsx` 내 하드코딩 한국어 JSX / `Alert` 0건
5. Android 권한 정책 — `SYSTEM_ALERT_WINDOW`, `RECORD_AUDIO`, `READ_MEDIA_*`, `ACTIVITY_RECOGNITION`, `ACCESS_BACKGROUND_LOCATION` 미포함 검증
6. 릴리즈 위생·보안 — `DEV_PANEL_ENABLED` 릴리즈 비활성, `__DEV__` 가드 없는 `console.log`, 하드코딩 시크릿 스캔
7. 정적 `require()` 에셋 존재 여부 및 `assets/` 총 크기 상한
8. 웹 정책 문서(`public/privacy.html` ↔ `public/delete-account.html`) 정합성
9. Gradle 릴리즈 최적화(`R8 minify`, `shrinkResources`, `arm64-v8a`) 확인
10. Android 릴리즈 번들(`expo export:embed --dev false`) 실제 생성 및 크기 측정

> 엔진/셰이더/C++↔JS 회귀 검증은 기존 `npm run verify` 로 별도 실행합니다.

---

## 2단계. 실기기 엣지케이스·성능 자동 QA (약 1분)

USB로 Android 기기를 연결한 뒤 실행합니다(종료 시 비행기 모드와 권한을 자동으로 원복합니다).

```bash
npm run qa:device
# 비행기 모드 전환을 건너뛰려면:
bash tools/release/qa-device.sh --skip-offline
```

자동 검증 항목:
- **Suite A (권한 전부 거부 콜드 스타트)**: 위치·카메라·알림 권한 revoke 후 기동 → 크래시/ANR/JS 런타임 에러 0건
- **Suite B (오프라인 콜드 스타트)**: 비행기 모드 상태에서 기동 → 폴백 정상 동작 & 에러 0건
- **Suite C (정상 기동 · 조작 · 백그라운드 복귀 · 성능)**: 하늘 드래그·다이얼 스크럽 후 홈 이동 → 복귀(WebGL 컨텍스트 복구 확인), `dumpsys meminfo` PSS 변화량 및 `dumpsys gfxinfo` Janky 프레임 비율 자동 기록
- 결과 리포트: `docs/release/qa-device-report.md` (스크린샷/로그는 `/tmp/forescape-qa-<timestamp>/` 저장)

### 선택: Maestro 시나리오 E2E (버튼/화면 전수 자동화)
```bash
curl -Ls "https://get.maestro.mobile.dev" | bash
maestro test tools/release/maestro/smoke.yaml
```
`tools/release/maestro/smoke.yaml` 은 로컬 실기기뿐 아니라 **Firebase Test Lab**에서도 그대로 실행할 수 있습니다.

---

## 3단계. 클라우드 다기종 자동 검증 — Firebase Test Lab / Play Console Pre-launch Report

1. 프로덕션 AAB 빌드:
   ```bash
   eas build -p android --profile production
   ```
   *(로컬 빌드 테스트용 APK는 `bash tools/android/make-release.sh` 사용 — `createReleaseUpdatesResources` 캐시를 자동 초기화해 `app.manifest` 누락 방지)*
2. **Google Play Console → 테스트 → 내부 테스트(Internal Testing)** 에 AAB 업로드
   - 업로드만 해도 **사전 출시 보고서(Pre-launch Report)** 가 **Firebase Test Lab Robo 크롤러**를 **무료로 자동 실행**하여 약 10여 종의 실제 안드로이드 기기(저사양·대화면·OS 버전별)에서 크래시, ANR, 메모리, 레이아웃, 보안 경고를 리포트해 줍니다.
3. 보고서에서 **치명적 문제(크래시/보안) 0건** 확인 후 다음 단계 진행

---

## 4단계. 출시 직전 사람이 최종 확인할 5가지 (1회 체크)

| # | 항목 | 확인 방법 |
|---|---|---|
| 1 | **Google Maps API 키 제한** | GCP 콘솔 → API 및 서비스 → 사용자 인증 정보에서 `eas.json` 의 Maps 키에 **Android 패키지명(`com.pplaner.forescape`) + Play 앱 서명 SHA-1** 제한이 걸려 있는지 확인 |
| 2 | **Sentry 크래시 수집 연결** | Sentry 프로젝트 DSN 발급 후 `eas secret:create --scope project --name EXPO_PUBLIC_SENTRY_DSN --value <DSN>` 등록 (미등록 시 프로덕션 크래시 미수집) |
| 3 | **정책 웹페이지 재배포** | 갱신된 `public/privacy.html`, `public/delete-account.html` 검토 후 `firebase deploy --only hosting` 실행 및 `https://bglow.pplaner.com/privacy.html` 접속 확인 |
| 4 | **Play Console 데이터 보안(Data safety) & 스토어 등록정보** | "회원가입 없음 · 기기 내 저장 · 위치는 앱 사용 중 일시 처리" 기준으로 `privacy.html` 과 일치하게 입력, 한/영/일(`ko-KR`, `en-US`, `ja-JP`) 스크린샷·설명 등록 |
| 5 | **실기기 수동 2분 최종 확인** | ① Android 13+ 카메라/시뮬레이션 사진 갤러리 저장 ② 홈 화면 위젯(1×1 / 2×2 / 직사각형) 추가·갱신 ③ 노을 알림 실제 수신 ④ `runtimeVersion` 정책 검토(네이티브 모듈 변경 시 `"1.0.0"` 상향 또는 `{ policy: "appVersion" }`) |

---

## 5단계. 배포 트랙 순서

1. **내부 테스트(Internal Testing)** → Pre-launch Report(Firebase Test Lab) 통과 확인
2. **비공개 테스트(Closed Testing)** → 개인 개발자 계정 요건(테스터 12명 · 14일) 충족하며 Sentry 크래시 모니터링
3. **프로덕션(Production) 단계적 출시** → 10% → 50% → 100% 롤아웃
