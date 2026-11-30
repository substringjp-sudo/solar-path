# tools/metrics — 이미지 지표

하네스 PNG · 폰 스크린샷 · 사진에 **같은 코드**로 지표를 냅니다(로드맵 §4-1). 측정 정의만 있고 합격 문턱은 없음 — 문턱은 기준 사진(`tools/photo-ref/`)에서 재서 동결.

```
cd tools/qr-report && npm install   # pngjs · jpeg-js
node tools/metrics/selftest.js      # 합성 이미지로 정의 점검
node tools/metrics/measure.js out/*.png --job jobs.json [--json]
node tools/metrics/measure.js photo.jpg --sun 120,80 --sky-frac 0.7
```

| 지표 | 정의 | 낮/높음 |
|---|---|---|
| `cloudFrac` | 구름 화소 비율. 하네스는 `.alpha.png`>0.5, 사진은 "파란 하늘 아님" | |
| `shade.ratio` | 구름 휘도 p10 / p95 | 낮을수록 음영 큼 |
| `shade.antiOverSun` | 해에서 먼 1/3 구름 p25 ÷ 가까운 1/3 구름 p90 (`--job` 이면 잡의 시선 · 날짜로 해 위치 계산, `--sun` 으로 직접) | 낮을수록 해 반대편이 어두움 |
| `speckle.dark/brightPer1k` | 상자축소 ×1~4 중 최다 축척에서 고립 극값 화소(이웃 중앙값 ±0.08 · 사분위폭 3배 이상) 1000 화소당 | 높을수록 점 격자 |
| `fourier.peakRatio` | 위쪽 가운데 정사각 휘도 스펙트럼에서 log10(봉우리 / 같은 반지름 중앙값), `periodPx` · `angleDeg` | 높을수록 규칙 무늬 |
| `mean.lum/rgb` | sRGB 표시값 평균 | |

첫 측정(2026-11-30, 맥북 M4, `jobs-device-1130/exact-antisolar-1144` 390×844): ×0.25·1프레임 → 점 3.37/1k · 규칙 3.10, ×0.5·16프레임 → 점 1.12/1k · 규칙 1.60. 음영 `antiOverSun` 0.54 → 0.50.
