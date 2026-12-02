# 남은 일 — 열린 문제 한곳에

갱신: 2026-12-02. 끝내면 지우고 해당 쪽 · log 에 적을 것.

| 문제 | 상태 | 쪽 |
|---|---|---|
| (해결 2026-12-02) 폰에서 지구본 이미지 5종이 대체 화면 — 원인: 낡은 expo-updates 내장 자산 매니페스트. 릴리스 빌드는 `tools/android/make-release.sh` 로 | 폰 로그 · 화면 확인 완료 | [지구본](earth-globe.md) · [기기 디버깅](device-debugging.md) |
| Adreno GPU 과부하 크래시(`log_gpu_snapshot` → `signal 9`, 프레임 3.4~6.1초) 및 드래그·핀치 버벅임 | 1단계 `takramSunLite` Adreno 실측 **175.1→16.1ms/f**(10.9배, 4걸음 확정) · 2단계 GPU 안전장치 구현 완료, 앱 실기기 확인 대기 | [성능](performance.md) · [기기 디버깅](device-debugging.md) |
| 시간 변경 때 CPU 멈춤(`updateContinuousScene` 485~857ms, `volTexAlloc:2`) | 3단계 완료(`buildMacroCoverOnly` 82.7배 향상 + 텍스처 제자리 재사용 + 비동기 승격), 실기기 확인 대기 | [성능](performance.md) |
| 건물 그림자 GPU 비용(지면·건물 화소마다 14~16걸음 × 해+달) | 4단계 완료(지형 512² `bldShadeRT` 베이크 + 슬라이더 멈춤 수정 + 낮 달그림자 낭비 제거 + 건물 8걸음/atan 제거), 실기기 확인 대기 | [성능](performance.md) |
| 지구본 확대(경도 폭 ≲ 40°)에서 구름이 사라짐 — 지구본 겹이 타일 지도로 넘어가며 통째로 꺼짐. 지도 단계에서 구름 · 그림자를 얹으려면 구름만 그리는 겹이 필요 | 미착수(사용자 보고 2026-12-02) | [지구본](earth-globe.md) |
| 2026-12-02 수원 하늘: 실제는 옅은 권운 · 권층운 줄무늬, 시뮬레이션은 중층 구름 덩어리(불투명) — 투명도 다양화는 넣음, 종류 판정(예보 → genus)이 맞는지는 그 시각 장면 내보내기(층 · 운량 · τ 상태 줄)로 확인 필요 | 대기(사용자 자료) | [구름 배치](cloud-placement.md) |
| PR #167(가장자리 거칠기 · 해 쪽 면 · 미세물리 렌더 보정 · 상태 줄) 기기 확인 | 병합됨(2026-11-26), 기기 확인 대기 | [빛](cloud-lighting.md) · [모양](cloud-shape.md) · [미세물리](cloud-microphysics.md) |
| PR #169(끄는 중 미리 굽기) · PR #170(같은 값 최적화) 기기 확인 — 끄는 중 프레임 · 미리 안 구운 칸으로 끌 때 따라오는 속도 | 병합됨(2026-11-26), 기기 확인 대기 | [성능](performance.md) · [최적화 검토](optimization-review.md) |
| #171 뒤 구름이 계속 일렁임 · 프레임 떨어짐 — 다듬기 칩 켬/끔 fps 비교 | 완화 넣음, 기기 확인 대기 | [성능](performance.md) |
| METAR 고리 보정 기기 확인 — 사진과 앱 기록 비교(저층 운량 · 구름 면적) | 넣음, 기기 확인 대기 | [날씨 자료](weather-data.md) |
| 해빛 투과율(빔 %)이 구름 운량 변화에 너무 가파름(10 분에 39 → 100 %) · ~~빔 계산은 예보 고리를 씀(METAR 보정 안 됨)~~ → 2026-12-03 METAR 고리 보정 · DNI 하한 넣음(가파름은 남음) | 일부 | [빛](cloud-lighting.md) |
| 해 둘레 구름이 전부 하얗게 빛남 — 기기 τ 확인 | 보정을 가정해 적용, 상태 줄로 확인 | [미세물리](cloud-microphysics.md) |
| 해 뜰 무렵 고적운이 큰 덩어리로 붙음(사진은 작은 세포 · 틈) | 미착수 | [배치](cloud-placement.md) |
| 가장자리 거칠기 · 보정 뒤 운량-면적 다시 맞추기 | 미착수 | [모양](cloud-shape.md) |
| 해 쪽 하늘 비대칭을 그늘 하늘빛에 | 미착수 | [빛](cloud-lighting.md) |
| 노을색 곱하기를 노출 · 톤 단계로 | 미착수 | [빛](cloud-lighting.md) |
| 기기 프레임 시간(해 쪽 추적 · 가장자리 잡음 비용) | 기기 측정 필요 — 단계별 ms 계측 없음 | [성능](performance.md) |
| 회전 중 지형 빛 패스 원해상도 재그림 · 해 쪽 추적 비용 | 개선 후보 5개 정리 | [성능](performance.md) |
| 구름 종류 규칙이 자를 못 넘음 | §159 이후 보류 | [배치](cloud-placement.md) |
| T_sun · 아치 빛(해 진 뒤 분홍) | 하네스 도구만, 기본 끔 | [하늘](sky-atmosphere.md) |
| g1-baseline 재측정(G1 도구가 있는 커밋에서) | 보류 | [하네스](harness-verification.md) |
| 미리 실패하는 판정 verify-tsun-* · verify-cirrus-fast | main 에서도 실패 | [하네스](harness-verification.md) |
