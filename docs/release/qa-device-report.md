# ForeScape 실기기 자동 QA 리포트

- 실행 시각: 2026-12-20 02:34:45 KST
- 기기: `SM-S948N` (Android 16, 1080×2340, serial `R3CXA0ANDX`)
- 스크린샷/로그 디렉터리: `/tmp/forescape-qa-20261220_023349`

## 시나리오 결과
| 시나리오 | 결과 | 비고 |
|---|---|---|
| A. 권한 전부 거부 콜드 스타트 | ✅ PASS | 프로세스 정상(PID 2815) · FATAL/JS 에러 0건 |
| B. 오프라인(비행기 모드) 콜드 스타트 | ✅ PASS | 프로세스 정상(PID 3769) · FATAL/JS 에러 0건 |
| C. 정상 실행·조작·백그라운드 복귀(GL) | ✅ PASS | 프로세스 정상(PID 5951) · FATAL/JS 에러 0건 |

## 성능 지표 (Suite C)
- **메모리 (TOTAL PSS)**: 초기 `1175.6 MB` → 조작·백그라운드 복귀 후 `999.4 MB`
- **렌더 프레임 (gfxinfo)**: 총 `195` frames · Janky frames: 78 (40.00%) · 95th percentile: 1100ms
