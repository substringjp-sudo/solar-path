# ForeScape 다국어 문구 자동 퇴고 리포트

- 생성 시각: 2026-12-19T17:41:20.062Z
- `i18n.ts` 키: **373개** (ko / en / ja)
- 인라인 `L3()` 호출: **1620개**
- 치명 오류(출시 차단): **0건**
- 퇴고 검토 후보(경고): **4건**

## 1. 치명 오류 (0건이어야 통과)
- ✅ 없음

## 2. 퇴고 검토 후보 (잘림·빈 문자열·전문 용어)
- ⚠️ [일부 언어 빈 문자열(en)] src/components/AdaptiveDatePicker/CustomCalendarModal.tsx:291: ko="월" en="" ja="月"
- ⚠️ [일부 언어 빈 문자열(en)] src/components/AstroCamera/AstroResultView.tsx:107: ko="장" en="" ja="枚"
- ⚠️ [일부 언어 빈 문자열(ko)] src/utils/learn/timeBriefing.ts:269: ko="" en=null ja=null
- ⚠️ [EN 길이 과다(잘림 후보)] src/utils/learn/timeBriefing.ts:1048: "부분월식" → "Partial Lunar Eclipse"

## 3. 문구가 많은 주요 화면/모듈 Top 15
| 파일 | L3 문구 수 |
|---|---:|
| `src/utils/learn/calcSteps.ts` | 144 |
| `src/utils/learn/timeBriefing.ts` | 143 |
| `src/components/AstroCamera/VirtualCameraBagModal.tsx` | 72 |
| `src/components/SettingsModal/SettingsModal.tsx` | 63 |
| `src/components/LearnScreen/LearnConceptCards.tsx` | 53 |
| `src/components/AstroCamera/ArCalibrationOverlay.tsx` | 51 |
| `src/components/AstroCamera/TimelapsePanel.tsx` | 46 |
| `src/components/SkyScreen/SandboxShootPanel.tsx` | 41 |
| `src/components/Onboarding/Onboarding.tsx` | 39 |
| `src/components/SkyScreen/ObjectInfoPanel.tsx` | 37 |
| `src/utils/learn/learnNoteData.ts` | 35 |
| `src/components/SkyScreen/AlignFinder.tsx` | 33 |
| `src/components/SkyScreen/SceneSheet.tsx` | 32 |
| `src/components/LearnScreen/DataSection.tsx` | 30 |
| `src/utils/learn/scoreWaterfall.ts` | 28 |
