/**
 * tallLandmarkIndex.ts — 전세계 주요 초고층 빌딩·타워·랜드마크 경량 좌표 인덱스 및 지평선 가시 타일 계획.
 *
 * - 반경 1~30 km 안의 z14 타일 수백 장을 전부 내려받지 않고, 실제 초고층 건물이 서 있는 z14 타일 몇 장(보통 1~8장)만
 *   지평선 프로필(`visibleAngleDeg`)로 먼저 걸러 초기 로딩 직후 0.5~1초 안에 원거리 스카이라인을 표시합니다.
 */
import type { HeightSampler } from '../terrain/demPick';
import { normAz, type HorizonProfile } from '../terrain/horizon';
import {
  FAR_INNER_M,
  FAR_MIN_VISIBLE_DEG,
  FAR_OUTER_M,
  lonLatToEastSouth,
  visibleAngleDeg,
} from './farBuildings';
import { fetchCustomLandmarksBytes } from '../geo/geoTileRouter';
import type { TileCoord } from './mvtTiles';

const RAD = Math.PI / 180;

/** [lat, lon, maxHeightM] — 전세계 주요 초고층 빌딩·타워·랜드마크 좌표와 높이(m). */
export const TALL_LANDMARKS: ReadonlyArray<readonly [number, number, number]> = [
  // 대한민국 — 서울·수도권
  [37.5125, 127.1025, 555], // 롯데월드타워 (잠실)
  [37.5262, 126.9284, 333], // 여의도 파크원 타워 1
  [37.5250, 126.9255, 285], // 여의도 Three IFC
  [37.5194, 126.9403, 250], // 여의도 63빌딩
  [37.5512, 126.9882, 237], // N서울타워 (남산)
  [37.5117, 127.0593, 228], // 트레이드타워 (삼성동)
  [37.5088, 127.0631, 200], // 아셈타워 / 파르나스 (삼성동)
  [37.4886, 127.0537, 264], // 타워팰리스 3차 (도곡동)
  [37.5444, 127.0439, 200], // 아크로서울포레스트 / 갤러리아포레 (성수)
  [37.5284, 126.8752, 256], // 목동 하이페리온
  [37.5276, 126.9685, 175], // 용산 아모레퍼시픽 / 래미안용산
  [37.5801, 127.0454, 200], // 청량리 롯데캐슬 SKY-L65
  [37.5656, 126.9769, 160], // 광화문 / 서울파이낸스센터
  [37.5006, 127.0364, 203], // 강남파이낸스센터 / 테헤란로
  [37.3894, 126.6442, 305], // 인천 송도 포스코타워-송도
  [37.3948, 126.6345, 235], // 인천 송도 더샵 퍼스트월드 / 아트센터
  [37.4020, 127.1086, 160], // 판교 알파돔 / 테크노밸리
  [37.2636, 127.0286, 160], // 수원 광교 / 도심 고층군
  // 대한민국 — 부산·지방 광역시·제주
  [35.1613, 129.1695, 412], // 부산 해운대 엘시티 랜드마크타워
  [35.1567, 129.1462, 301], // 부산 해운대 두산위브더제니스
  [35.1573, 129.1432, 292], // 부산 해운대 아이파크
  [35.1476, 129.0653, 289], // 부산국제금융센터 (BIFC)
  [35.1007, 129.0324, 180], // 부산타워 / 중구
  [35.1631, 129.1310, 220], // 부산 센텀시티
  [35.8582, 128.6305, 202], // 대구 수성구 두산위브더제니스 / 83타워
  [35.8533, 128.5666, 202], // 대구 83타워
  [36.3749, 127.3816, 193], // 대전 엑스포 사이언스콤플렉스
  [33.4856, 126.4813, 169], // 제주 드림타워
  // 일본
  [35.7101, 139.8107, 634], // 도쿄 스카이트리
  [35.6586, 139.7454, 333], // 도쿄타워
  [35.6604, 139.7405, 325], // 도쿄 아자부다이 힐즈 모리 JP 타워
  [35.6605, 139.7292, 248], // 도쿄 롯폰기 힐즈 / 미드타운
  [35.6896, 139.6917, 243], // 도쿄 도청 / 신주쿠 초고층군
  [35.6812, 139.7671, 240], // 도쿄 마루노우치 / 토치타워 구역
  [35.6580, 139.7016, 230], // 도쿄 시부야 스크램블 스퀘어
  [35.4549, 139.6314, 296], // 요코하마 랜드마크 타워
  [34.6463, 135.5133, 300], // 오사카 아베노 하루카스
  [34.7025, 135.4959, 200], // 오사카 우메다 스카이 / 그랜드프론트
  [35.1709, 136.8815, 247], // 나고야 미드랜드 스퀘어 / JR센트럴타워즈
  [33.5933, 130.3515, 234], // 후쿠오카 타워
  // 중국·홍콩·대만
  [31.2335, 121.5055, 632], // 상하이 타워
  [31.2347, 121.5077, 492], // 상하이 세계금융센터 (SWFC)
  [31.2353, 121.5057, 421], // 상하이 진마오 타워
  [31.2397, 121.4998, 468], // 상하이 동방명주
  [22.5333, 114.0558, 599], // 선전 핑안 파이낸스 센터
  [23.1065, 113.3245, 600], // 광저우 타워
  [23.1190, 113.3282, 530], // 광저우 CTF 파이낸스 센터
  [39.9125, 116.4608, 528], // 베이징 CITIC 타워 (중국존)
  [39.1173, 117.7176, 530], // 톈진 CTF 파이낸스 센터
  [22.3034, 114.1602, 484], // 홍콩 ICC
  [22.2855, 114.1588, 412], // 홍콩 Two IFC
  [22.2793, 114.1615, 367], // 홍콩 중국은행 타워 / 센트럴
  [25.0339, 121.5645, 508], // 타이베이 101
  [22.6116, 120.3002, 348], // 가오슝 85 스카이타워
  // 동남아시아
  [3.1417, 101.7007, 679], // 쿠알라룸푸르 메르데카 118
  [3.1579, 101.7116, 452], // 쿠알라룸푸르 페트로나스 트윈 타워
  [3.1528, 101.7038, 421], // 쿠알라룸푸르 KL 타워
  [1.2834, 103.8607, 290], // 싱가포르 마리나 베이 샌즈 / 래플스 플레이스
  [1.2770, 103.8458, 290], // 싱가포르 구오코 타워
  [13.7235, 100.5283, 314], // 방콕 킹파워 마하나콘
  [10.7949, 106.7218, 461], // 호치민 랜드마크 81
  [21.0168, 105.7839, 329], // 하노이 경남 랜드마크 72
  [-6.2241, 106.8226, 383], // 자카르타 오토그래프 타워
  // 중동
  [25.1972, 55.2744, 828], // 두바이 부르즈 할리파
  [25.1412, 55.1852, 321], // 두바이 부르즈 알 아랍
  [25.0880, 55.1460, 425], // 두바이 마리나 101 / 프린세스 타워
  [21.4187, 39.8256, 601], // 메카 아브라즈 알 바이트
  [24.7114, 46.6744, 385], // 리야드 PIF / 킹덤 센터
  // 유럽
  [48.8584, 2.2945, 330], // 파리 에펠탑
  [48.8421, 2.3219, 210], // 파리 몽파르나스 타워
  [48.8919, 2.2416, 231], // 파리 라데팡스 투어 퍼스트
  [51.5045, -0.0865, 310], // 런던 더 샤드
  [51.5145, -0.0830, 278], // 런던 22 비숍스게이트 / 시티
  [51.5050, -0.0196, 235], // 런던 카나리 워프
  [50.1110, 8.6744, 259], // 프랑크푸르트 코메르츠방크 / 마인타워
  [52.5208, 13.4094, 368], // 베를린 TV 타워
  [40.4775, -3.6883, 250], // 마드리드 콰트로 토레스
  [45.4839, 9.1904, 231], // 밀라노 유니크레딧 타워
  [55.7495, 37.5370, 374], // 모스크바 페더레이션 타워
  [59.9872, 30.1771, 462], // 상트페테르부르크 라흐타 센터
  [52.2286, 21.0003, 310], // 바르샤바 바르소 타워
  [41.0785, 29.0114, 284], // 이스탄불 스카이랜드 / 사파이어
  // 북미·남미
  [40.7127, -74.0134, 541], // 뉴욕 원 월드 트레이드 센터
  [40.7484, -73.9857, 443], // 뉴욕 엠파이어 스테이트 빌딩
  [40.7663, -73.9810, 472], // 뉴욕 센트럴 파크 타워 / 미드타운
  [40.7516, -73.9755, 427], // 뉴욕 원 밴더빌트 / 크라이슬러
  [41.8789, -87.6359, 442], // 시카고 윌리스 타워
  [41.8889, -87.6264, 423], // 시카고 트럼프 타워 / 존 핸콕
  [43.6426, -79.3871, 553], // 토론토 CN 타워
  [37.7897, -122.3969, 326], // 샌프란시스코 세일즈포스 타워
  [34.0500, -118.2594, 335], // 로스앤젤레스 윌셔 그랜드 / US뱅크
  [47.6205, -122.3493, 284], // 시애틀 스페이스 니들 / 컬럼비아 센터
  [25.7689, -80.1889, 265], // 마이애미 파노라마 타워
  [19.4239, -99.1755, 246], // 멕시코시티 토레 레포르마
  [-33.4170, -70.6067, 300], // 산티아고 그란 토레 코스타네라
  // 오세아니아
  [-33.8704, 151.2089, 309], // 시드니 타워 / 크라운 시드니
  [-37.8226, 144.9639, 317], // 멜버른 오스트레일리아 108
  [-36.8485, 174.7622, 328], // 오클랜드 스카이 타워
];

function latLonToTileCoord(lat: number, lon: number, z = 14): TileCoord {
  const n = 1 << z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = lat * RAD;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { z, x, y };
}

const LMI1_HEADER_SIZE = 16;
const LMI1_REC_SIZE = 12;

let regionalLandmarks: ReadonlyArray<readonly [number, number, number]> | null = null;
let regionalLandmarksPromise: Promise<boolean> | null = null;
let regionalLandmarksAttempted = false;

/**
 * LMI1 v1 바이너리(`landmarks_v1.bin`)를 `[lat, lon, maxHeightM][]` 배열로 디코드합니다.
 */
export function decodeLmi1Index(rawBytes: Uint8Array): Array<readonly [number, number, number]> | null {
  try {
    if (rawBytes.byteLength < LMI1_HEADER_SIZE) return null;
    if (
      rawBytes[0] !== 0x4c || // L
      rawBytes[1] !== 0x4d || // M
      rawBytes[2] !== 0x49 || // I
      rawBytes[3] !== 0x31    // 1
    ) {
      return null;
    }
    const dv = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const version = dv.getUint16(4, true);
    if (version !== 1) return null;
    const count = dv.getUint32(8, true);
    if (rawBytes.byteLength < LMI1_HEADER_SIZE + count * LMI1_REC_SIZE) return null;

    const out: Array<readonly [number, number, number]> = new Array(count);
    let off = LMI1_HEADER_SIZE;
    for (let i = 0; i < count; i++) {
      const lat = dv.getFloat32(off, true);
      const lon = dv.getFloat32(off + 4, true);
      const heightM = dv.getUint16(off + 8, true) * 0.1;
      out[i] = [lat, lon, heightM];
      off += LMI1_REC_SIZE;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * R2 `manifest.json`의 `landmarks`(LMI1) 인덱스를 한 번 비동기로 받아 메모리에 적재합니다.
 * 실패하거나 미설정이어도 하드코딩된 `TALL_LANDMARKS`가 그대로 동작합니다.
 * 돌려주는 값 false = 받다가 실패(다음에 다시 시도).
 */
export function loadRegionalLandmarks(): Promise<boolean> {
  if (regionalLandmarks || regionalLandmarksAttempted) return regionalLandmarksPromise ?? Promise.resolve(true);
  regionalLandmarksAttempted = true;
  regionalLandmarksPromise = (async () => {
    try {
      const bytes = await fetchCustomLandmarksBytes();
      if (!bytes) return true;
      const decoded = decodeLmi1Index(bytes);
      if (decoded && decoded.length > 0) {
        regionalLandmarks = decoded;
      }
      return true;
    } catch {
      regionalLandmarksAttempted = false;   // 하드코딩 TALL_LANDMARKS 로 폴백
      return false;
    }
  })();
  return regionalLandmarksPromise;
}

/**
 * 관측점 반경(innerM..outerM) 안에서 지평선 위로 실제로 솟아 보이는 초고층 랜드마크가 속한 z=14 타일만 골라냅니다.
 * 보통 도심 기준 1~8장만 반환하므로 초기 로딩 직후 0.5~1초 내에 원거리 초고층 스카이라인을 띄울 수 있습니다.
 */
export function planTallLandmarkTiles(
  profile: HorizonProfile,
  sample: HeightSampler,
  lat0: number,
  lon0: number,
  opts: { innerM?: number; outerM?: number; minVisibleDeg?: number; maxTiles?: number; z?: number } = {},
): TileCoord[] {
  // 아직 권역 LMI1 인덱스를 받지 않았으면 백그라운드로 1회 적재 시작 (이번 호출은 즉시 TALL_LANDMARKS 사용)
  if (!regionalLandmarks && !regionalLandmarksAttempted) {
    void loadRegionalLandmarks();
  }

  const innerM = opts.innerM ?? FAR_INNER_M;
  const outerM = opts.outerM ?? FAR_OUTER_M;
  const minVis = opts.minVisibleDeg ?? FAR_MIN_VISIBLE_DEG;
  const maxTiles = opts.maxTiles ?? 12;
  const z = opts.z ?? 14;

  // 빠른 위경도 바운딩 박스 사전 필터 (30km ≈ 0.3°)
  const dLat = outerM / 111320 + 0.05;
  const dLon = outerM / Math.max(10000, 111320 * Math.cos(lat0 * RAD)) + 0.05;

  const byTile = new Map<string, { tc: TileCoord; bestVis: number; distM: number }>();
  const scan = (list: ReadonlyArray<readonly [number, number, number]>) => {
    for (let i = 0; i < list.length; i++) {
      const [lat, lon, heightM] = list[i];
      if (Math.abs(lat - lat0) > dLat || Math.abs(lon - lon0) > dLon) continue;
      const [e, s] = lonLatToEastSouth(lat0, lon0, lat, lon);
      const d = Math.hypot(e, s);
      if (d < innerM || d > outerM) continue;
      const g = sample(e, s);
      if (g == null) continue;
      const az = normAz(Math.atan2(e, -s) / RAD);
      const vis = visibleAngleDeg(profile, az, d, g, heightM);
      if (vis < minVis) continue;
      const tc = latLonToTileCoord(lat, lon, z);
      const key = `${tc.z}/${tc.x}/${tc.y}`;
      const prev = byTile.get(key);
      if (!prev || vis > prev.bestVis) {
        byTile.set(key, { tc, bestVis: vis, distM: d });
      }
    }
  };
  scan(TALL_LANDMARKS);
  if (regionalLandmarks) scan(regionalLandmarks);

  return Array.from(byTile.values())
    .sort((a, b) => b.bestVis - a.bestVis || a.distM - b.distM)
    .slice(0, maxTiles)
    .map(v => v.tc);
}
