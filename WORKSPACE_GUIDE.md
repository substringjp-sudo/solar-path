# SolarPath 워크스페이스 가이드 (WORKSPACE_GUIDE.md)

이 문서는 폴더 구조와 각 폴더의 책임을 요약합니다. 세부(지금 무엇이 참인지 · 코드 위치 · 남은 일)는 `docs/wiki/index.md` 가 정본이고,
파일 단위 수치는 `docs/wiki/structure-audit.md` 가 가집니다. **새 기능이나 리팩터를 시작하기 전에 관련 폴더의 책임을 여기서 확인하세요.**

---

## 1. 폴더 구조

```text
solar-path/
├── App.tsx · index.js         # 루트 진입점(src/App.tsx 를 감쌈)
├── src/
│   ├── App.tsx                # 앱 껍데기: 탭 · 스플래시 · 딥링크
│   ├── components/            # React UI (화면 · 패널 · 모달)
│   │   ├── SkyScreen/         # 하늘 화면(상태 훅 + 뷰 조각 + 샌드박스 패널)
│   │   ├── SkyScene3D/        # 하늘 3D 컴포넌트(React 쪽: GL 단계 훅 · 제스처 · 오버레이)
│   │   ├── AstroCamera/       # 태양/별 카메라(SunCamera 단계 훅 + 뷰 조각)
│   │   ├── IsolineMap/        # 지구본 · 지도 캔버스
│   │   ├── LearnScreen/ · CalcSteps/ · SunsetSimulation/ · MapPicker/ · Onboarding/ · SettingsModal/ · AdaptiveDatePicker/
│   │   ├── glass/ · ui/       # 공용 UI 부품(유리 질감 · 설정 키트)
│   │   └── AppHeader · TabNavigator · InfoCard · GenericSlider · ResultCompare · SunPathOverlay · PermissionRequestView
│   ├── engine/                # React 를 모르는 순수 three.js · GLSL · 계산
│   │   ├── scene/             # 합성기 · 구름판 · 지형 · 별 · 달 · 건물 …
│   │   └── volumetric/        # 볼륨 구름(장면 · 셰이더 · 굽기 · 날씨 입력 · C++/JS 쌍)
│   ├── hooks/                 # 앱 수준 훅(useCelestialApp · 센서 · 타임랩스 · 로딩 진행률 …)
│   ├── store/                 # Zustand 단일 스토어(useCelestialStore)
│   ├── utils/                 # 순수 계산 · 데이터 (store 를 가져오지 않음)
│   │   ├── astronomy/ · weather/ · terrain/ · buildings/ · time/ · scene/ · photo/ · learn/
│   │   ├── navigation/ · notify/ · perf/ · cache/ · ui/
│   │   └── math.ts 등 공용 헬퍼
│   ├── widgets/               # 안드로이드 홈 위젯
│   ├── theme/ · config/       # 디자인 토큰 · 링크
│   └── assets/
├── modules/ · android/        # 네이티브(C++ 커널 · Kotlin · JNI)
├── tools/                     # 하네스 · 검증 · 감사(앱 번들 밖). `verify-all.js` 가 한 번에 돌림
├── docs/                      # 위키(docs/wiki) + 계획 원본(docs/*.md)
└── patches/ · scratch/        # pnpm 패치 · 임시 스크립트
```

---

## 2. 레이어 규칙 (어긋나면 `node tools/audit/graph.js` 가 잡음)

| 방향 | 허용 |
|---|---|
| `components` → `engine` · `hooks` · `store` · `utils` | ✅ |
| `hooks` → `store` · `utils` · `engine` | ✅ |
| `store` → `utils` (타입 포함) | ✅ |
| `engine` → `utils` | ✅ (engine → components 는 없음) |
| `utils` → `store` · `components` | ❌ 0건 유지 (2026-12-09 정리). 스토어 값이 필요하면 `hooks/` 에 얇은 껍데기를 둠 |
| 순환 import | ❌ 0그룹 유지 |

## 3. 핵심 위치

- 천체 계산: `utils/astronomy/celestial.ts` (NOAA 알고리즘 · 일출/일몰 · 고도/방위각)
- 대기 · 노을 물리: `utils/weather/sunsetPhysics.ts`, 기상 가공 `utils/weather/weather.ts`
- AR 카메라 투영 · 센서: `utils/photo/sunCamera.ts` 외 `utils/photo/*`
- 볼륨 구름: `engine/volumetric/` (장면 `volumetricScene*.ts`, 셰이더 `cloudGenusShaders.ts`)
- 하늘 3D 컴포넌트: `components/SkyScene3D/` (단계 훅 `skyScene3D*.tsx`)

## 4. 개발 규칙

1. **작업 전**: `CLAUDE.md` → `docs/wiki/handoff.md` → `docs/wiki/index.md` 순으로 읽고, 관련 폴더 책임을 이 문서에서 확인.
2. **물리의 순수성**: `utils/` · `engine/` 의 계산은 UI 상태와 분리된 순수 함수로. 하드코딩보다 물리.
3. **쪼갤 때**: 상태가 몰린 큰 함수는 단계 함수/훅(`c0…cn` 컨텍스트 체인)으로 *문장을 그대로 옮겨* 가르고, 옛 경로 호환은 재수출로. 바꾼 뒤 `npm run verify`(19단계) 통과 확인.
4. **성능**: 센서 · 지도 · 볼륨 구름은 메인 스레드/GPU 에 민감 — 프레임 · 로딩 계측(`docs/wiki/performance.md`)으로 확인.
