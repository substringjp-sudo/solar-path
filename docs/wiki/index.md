# 위키 색인

BeforeGlow(solar-path) LLM 위키. 처음이면 [개요](overview.md) → [결정](decisions.md) → 할 일에 맞는 쪽. 규칙은 [README](README.md), 기록은 [log](log.md).

## 전체
- [인수인계](handoff.md) — **새 세션은 여기부터**: 현재 상태 · 기다리는 것 · 확정한 사실 · 명령 · 다음 순서
- [로드맵](roadmap.md) — **3대 목표(구름 · 빛 · 카메라) 현황 · 방향 · 검증 환경 계획**. 새 세션은 여기부터
- [엔진 통합 작업계획서](engine-integration-plan.md) — **된 것 · 안 된 것 체크리스트**(안정화 → 빛 통일 → 지형·기후 결합 → 고유 기능)
- [표시 경로 통일 설계](display-path-design.md) — 하늘(컴포저)·지면(`atm_display_ground`) 노출·톤 두 길 비교와 D0~D4 단계(설계만)
- [개요](overview.md) — 앱이 무엇이고 어떻게 짜였나, 원칙, 코드 지도
- [결정 · 사용자 선호](decisions.md) — 새 작업 전에 읽을 것
- [작업 히스토리](history.md) — PR #34~#168 을 단계별로(언제 무엇을)
- [남은 일](open-issues.md) — 열린 문제 한곳에
- [용어집](glossary.md) · [출처 지도](sources.md)

## 우주 · 지구본
- [지구본](earth-globe.md) — 위성 지표 색(Blue Marble) · 4096 해안 SDF · 원반 대기(기본 끔) · 미리보기 도구 · 남은 일

- [위성 브릿지](satellite-bridge.md) — 시뮬레이션↔우주 사이 항공 시점: 블록 · 기반 층 · 고해상 높이 · 대기 연무 · 미리보기 · 남은 일

## 하늘 · 구름
- [구름 빛](cloud-lighting.md) — 직사광 · 그늘 하늘빛(2π 단위) · 판 확산 · 해 쪽 추적 · farSun
- [구름 미세물리](cloud-microphysics.md) — LWC · β · τ 수치, 기본 켬, 렌더 보정
- [구름 배치](cloud-placement.md) — 종류 · 층 · 운량 면적 · 흐름 · 거시 격자 · 세포
- [구름 모양 · 질감](cloud-shape.md) — 밀도 식 · 깎기 · 가장자리 거칠기 · 알갱이
- [하늘 · 대기 · 박명](sky-atmosphere.md) — 15파장 대기 · 노을 색 · 톤 · T_sun
- [WebGPU 엔진](webgpu-engine.md) — Windows 웹 기본 렌더러: 옮긴 것 · 안 옮긴 것 · 속도
- [밤하늘](night-sky.md) — 달빛 · 별 · 암순응

## 땅 · 자료 · 화면
- [지형 · 바다 · 운해](terrain-ground.md)
- [기상 자료](weather-data.md) — 모델 · 고리 · 캐시 · 위성 · METAR · 과거
- [AR · 카메라 · QR](ar-camera.md)
- [화면 · 정보 구조 · 디자인 · 샌드박스](ui-ia.md)
- [창 · 설정 · 데이터 화면 가이드](ui-guide.md) — 창 세 종류 · 부품 넷 · 데이터 우선순위
- [UI 디자인 정책](ui-policy.md) — 겹침 층 · 불투명/유리 규칙 · 글 · 도트 언어 · 모션

## 작업 도구
- [하네스 · 판정](harness-verification.md) — volsky 잡 필드, 판정 스크립트, 함정
- [기기 디버깅](device-debugging.md) — 개발 패널 여는 법, 상태 줄 읽기, 칩
- [계산 지도](compute-triggers.md) — 날짜 · 장소 / 시간 / 카메라가 바뀔 때 무엇이 계산되나
- [최적화 검토](optimization-review.md) — 중복 · 재사용 · 근사 · 낮은 복잡도 · 미리 만든 표, 항목별
- [성능](performance.md) — 시간 스크롤 · 카메라 회전 때 도는 일과 비용, 개선 후보
- [캔버스 네이티브 분리 계획](canvas-native-plan.md) — 합성기 2D 후처리 · 하늘 합성 · 타임랩스 캔버스 C++(NEON) 분리 계획 · 입출력 계약 · 검증 · 롤백
- [앱 구조 점검](structure-audit.md) — 폴더 · 파일 · 함수 · import 순환 · 번들 구성 점검(2026-12-08), 우선순위별 권고, 다시 돌리는 법(`tools/audit/`)
