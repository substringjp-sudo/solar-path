# 땅 반사율 지도 (`assets/ground/albedo_v1.bin`)

구름 밑면을 비추는 땅빛에 씁니다. 읽는 곳: `src/utils/terrain/groundAlbedo.ts`(값) · `src/engine/volumetric/groundBounce.ts`(적설 · 물을 더해 두 엔진에 넘김).

- 원본: WRF 전처리용 고정 자료(NCAR 공개, MODIS 위성에서 만든 것). 로그인 없이 받습니다.
  `https://www2.mmm.ucar.edu/wrf/src/wps_files/` 의 `albedo_modis` · `maxsnowalb_modis` · `greenfrac_fpar_modis_5m` · `modis_landuse_20class_5m_with_lakes` (`.tar.bz2`, 합 약 105 MB). 한 폴더에 풉니다.
- 만들기: `uv run --no-project --with numpy python tools/ground/make.py <폴더> assets/ground/albedo_v1.bin` → sha256 `b96fe5c7…`
- 눈에 보이는 빛으로 바꾸기: 원본은 적외선까지 합친 값이라 풀밭이 실제 보임보다 밝습니다. 녹지 비율 f 로 나눠 `f × 0.045 + (1−f) × 0.72 × 흙`(흙 = (원본 − 0.17f)/(1−f)). 눈 덮인 땅은 원본 최대 적설 반사율 × 1.1(상한 0.95), 빙하는 늘 이 값.
- 형식 `GAL1`: 글자 4 + 조각 자리 163개(u32, 리틀) + 20° 조각 162개(북 → 남 9줄 × 18칸, zlib). 길이 0 = 온통 바다. 조각 = 물 비율 200×200(0~15) + 1월 · 7월 · 눈 덮임 각 100×100(값/100, 0 = 땅 없음), 줄마다 왼쪽 칸과의 차로 적음.
- 한계: 1월 · 7월 두 장을 계절로 섞고, 0.2° 칸이라 동네 단위 차이는 없습니다. 바다 얼음은 없습니다.
