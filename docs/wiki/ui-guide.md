# 창 · 설정 · 데이터 화면 가이드

한 줄: 설정창·옵션 시트·정보창은 **창 세 종류 · 머리 하나 · 묶음 라벨 하나 · 켜고 끄기 하나 · 고르기 하나**만 쓴다. 데이터 화면은 **꼭 필요 → 알면 도움 → 원본 나열** 순으로 놓고 셋째는 접는다. 갱신: 2026-12-04

## 이미지 뽑기 (현황 점검)
`sh tools/web-repro/build.sh` 후 `node tools/web-repro/shoot-surfaces.js .harness/web-repro .harness/ui-audit [이름,…]` — 이름: settings · layers · devpanel · bag · scenesheet · shoot-photo · shoot-astro · shoot-timelapse · space-layers · learn. (코드: `tools/web-repro/SurfacesRepro.tsx`, 맥북 Playwright)

## 점검에서 나온 제각각 (2026-12-04)
| 항목 | 설정 | 레이어 | 가방 | 장면 시트 | 촬영 패널 | 우주 요소(전) |
|---|---|---|---|---|---|---|
| 모양 | 아래 시트 | 가운데 카드 | 아래 시트 | 아래 시트 | 인라인 유리 | 인라인 유리 |
| 제목 | 16 굵게 | 24 굵게 | 16 + 하늘색 부제 | 16 | 없음(탭) | 15 |
| 묶음 이름 | 11 회색 | 없음 | 번호 + 모노 | 11 회색 | 13 흰색 + 모노 단위 | 15 제목 하나 |
| 켜고 끄기 | ON/OFF 알약 | ON/OFF 알약 | 칩 선택 | — | 칩 | 시스템 스위치 |
| 줄 아이콘 | 없음 | 색칠 네모 | 그림 타일 | 없음 | 없음 | 맨 아이콘 |

## 규칙

### 1. 창은 세 종류만
- **시트**(아래에서 올라옴): 설정 · 저장 목록 · 가방 · 장면 · 개발 패널처럼 *머물며 만지는* 것. 핸들 + 머리 + 스크롤 본문. 설정창이 기준.
- **패널**(화면 안 도킹, 유리): 하늘·카메라 아래 막대에서 펼치는 *지금 장면을 바로 조절* 하는 것(촬영 · 우주 요소). 머리 없이 `SectionLabel` 부터.
- **대화**(가운데 작은 카드): 확인·경고 한두 줄 + 버튼 둘일 때만. 옵션 목록(지금의 3D 레이어)은 시트로 옮긴다.

### 2. 한 창의 뼈대
`머리(SheetHeader)` → `묶음(SectionLabel + 줄들)` 반복 → 맨 아래 위험·초기화. 묶음은 **자주 바꾸는 것 → 가끔 → 한 번**. 설명은 줄 안 힌트(11 흐림, 최대 두 줄), 묶음 설명은 묶음 끝에 한 번.

### 3. 부품 (`src/components/ui/SettingsKit.tsx`, 값은 `theme/tokens`)
- `SheetHeader` 제목 16/800 · 부제 13 흐림 · 닫기 40×40. 제목에 색을 입히지 않는다.
- `SectionLabel` 11 모노 흐림, 위 간격 lg · 아래 sm, 오른쪽 보조값 선택. 번호(1. 2.)는 쓰지 않는다(순서가 뜻일 때만 본문에).
- `ToggleRow` [아이콘 칸 32, 색은 데이터 색의 14% 바탕] 제목 13/700 + 힌트 → 오른쪽 `ToggleSwitch`(ON/OFF 글자 알약). 시스템 스위치 · 체크박스는 쓰지 않는다.
- `Segmented` 둘~넷 중 하나. 다섯 이상은 칩 줄(여러 개 선택) 또는 목록.
- 칩(`ui/Chip`)은 *여러 개 중 고르기 · 빠른 값* 전용. 켜고 끄는 단일 옵션을 칩으로 만들지 않는다(→ ToggleRow).
- 아이콘: lucide 18(줄) · 14(칩). 같은 개념은 같은 아이콘(예: 구름 = Cloud).

### 4. 말투 · 크기 · 간격
- 글자는 `type` 다섯 단계만(micro 9 · label 11 · body 13 · title 16 · display 22). 24 같은 임의 크기 금지.
- 간격은 `space`(4·8·12·16·24). 줄 최소 높이 48. 카드 안 여백 16, 창 가장자리 16.
- 켜짐 = accent. 상태색(성공·경고·위험)은 상태에만.

## 데이터 화면(학습 탭) 우선순위
기준: **지금 이 순간 찍으러 갈지 정하는 데 필요한가?**
1. **꼭 필요** — 바로 보인다: 한 줄 판정(구름·총운량), 노을 점수 · 별 한계등급 링, 촬영 조건 4종 띠(구름 · 시정 · 습도 · 이슬점 차), 앞으로 24시간 최고 순간과 점수, 16일 중 좋은 날.
2. **알면 도움** — 한 번 접어 둔다(누르면 펼침): 달 · 행성, 360° 구름 지도·해 방향 빛 통로, 지난 6시간 구름 추이, 24시간 이벤트 목록(뒤쪽).
3. **원본 나열** — 맨 아래 + 접힘: 값 자세히 · 천체 해설, 근거 데이터(원본 수치), 원리 학습, 낮·밤 경계선.
규칙: 한 구역에 *보이는 카드는 셋 이하*, 나머지는 `Fold`. 숫자만 나열한 표는 셋째 단계로.

## 이번에 옮긴 것 / 남은 것
- 옮김: 우주 모드 표시 요소(`ToggleRow`), 3D 레이어(가운데 카드 → 아래 시트 + `SheetHeader`), 상세 가방(번호 제목 제거), 촬영 패널·다이얼 라벨(`type.label` 로 통일), 데이터 "지금" 구역(점수·촬영 조건 먼저, 달·행성 다음, 360° 지도·추이 접기), 24시간 이벤트 목록(보이는 것 5 → 3).
- 다이얼(`ValueDialStrip`): 고른 값이 처음부터 가운데 오도록 스크롤(양끝 값은 끝까지만).
- 3차에 옮김: 장면 시트 머리(`SheetHeader`), 설정창 선택줄 4개(`Segmented`), 3D 레이어 줄(`ToggleRow` + `iconBg` · `labelExtra`), 데이터 "원리" 구역 접힘(주제를 짚어 들어오거나 원리 구역으로 오면 저절로 펼침).
- 예외: 개발 패널은 개발자용 한 줄 도구라 이 규칙 밖(조밀한 머리 유지).
- 4차: 설정 알림 줄의 ON/OFF 가 `ToggleSwitch` 로 통일. 데이터 "16일 · 24시간" 구역은 점검 결과 보이는 카드가 달력 · 그날 상세 · 신뢰도 한 묶음으로 규칙(3 이하) 안이라 더 줄이지 않음.
- 남음: 없음(새 창을 만들 때 이 가이드를 따른다 — 점검표는 `docs/DESIGN_SYSTEM.md` §11 과 함께).


## 매트 재질(하늘 위 조작부, 2026-12-04 — 적응형 유리를 대체)
- 사용자 결정: 낮에 인터페이스를 하얗게 하는 적응형은 별로 → 폐기. 유리 효과를 안 쓰므로 하늘 위 조작부(칩 · 단추 · 헤더 버튼 · 읽음 줄 · 아래 막대 · 가운데 패널)는 **불투명한 매트 면 + 굵은 테두리(`SHELL_BORDER` 1.5)** 이고 색은 **테마 팔레트(밝게/어둡게/시스템)** 를 따른다.
- 코드: `theme/glassTokens.ts` `shellInk`, 훅 `glass/useGlassTone.ts` `useGlassInk(forceDark?)`, `GlassSurface`(칩 `panelRaised`, 패널 `panel`), `DockSheet` 아래 `dockPlate`(매트 판, 위 둥근 모서리). 위쪽 어두운 막은 없앰(읽음 줄은 알약 안).
- 촬영 화면은 `ForceScheme dark`(App.tsx 에서 SunCamera 를 감쌈) · 헤더는 카메라 중이면 어둡게 — 노출 판단과 암순응 때문.
- 가운데 패널 내용(SandboxShootPanel · SandboxPanel · SceneBar · SpaceLayersPanel · 시뮬 시트)과 레이어 시트는 `makeStyles`/`useThemeColors` 로 테마를 따름. 남은 것: `TimeRuler`(카메라 전용), 다른 모듈 상수 `DARK` 를 쓰는 화면은 밝은 모드에서 어두운 채일 수 있음.
- 새 부품은 글자색에 `TEXT` 상수 대신 `useGlassInk().text` / `useThemeColors()` 를 쓴다.

## 고리 언어 + 주제 장식(2026-12-04)
- 촬영 버튼의 "꽉 찬 속 + 틈 + 굵은 고리"를 조작부 전체의 상태 규칙으로: **평소=고리만, 켜짐/선택=틈을 두고 속이 채워짐**. 굵기 `theme/glassTokens` `RING`(thin 2 · mid 3 · thick 4 · gap 2 · 눈금 3/2.4/1.8). 이중 고리는 40px 이상만, 칩은 한 겹.
- 주제 장식(촬영 천체 버튼의 별처럼 고리 밖으로 삐져나오는 요소): `ui/RingParts.tsx` `Ornament`(주제별 lucide 아이콘 배지, 모서리에 걸침) · `RingButton`(원형 버튼). 주제 목록 `OrnamentSubject`(date/time/ev/zoom/height/iso/shutter/duration/aim/scene/cloud/sun/moon/stars/wind/city/place/weather/sunrise). 새 조절부를 만들면 주제 하나를 고른다.
- 적용: 다이얼 탭(`SandboxMasterDial` `TAB_ORNAMENT`, 선택=채움 + 고리) · 눈금 굵게 · 핀(고리+틈+속) · 좌우 둥근 버튼(`RingButton`, 'aim' · 'scene') · `ToggleSwitch`(손잡이형, ON/OFF 글자 없음) · `Segmented`(선택=채움) · `GenericSlider`(속 빈 굵은 트랙 + 채움, 손잡이=속+틈+고리).
- 웹 하네스 주의: RN-web 에서 `flex: 0` 은 `flex-basis: 0%` 가 되어 `width` 를 덮는다 → 고정 폭은 `flexGrow:0, flexShrink:0, flexBasis:'auto'` + width.
