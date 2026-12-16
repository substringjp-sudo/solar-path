/** 슬랩 구름 셰이더 · 지평선 굽기가 같이 쓰는 상수와 공유 GLSL(CloudSlabShaders 에서 분리). */
import { EARTH_RADIUS_KM_GLSL } from '../../utils/earth';
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';

export const BEAM_LUT_N = 64;
export const BEAM_LUT_SPAN = 4;
export const HORIZON_BINS = 512;
export const CIRRUS_FALL_DEPTH_KM = 1.5;
export const CIRRUS_FALL_SPEED_MPS = 0.7;
export const CLOUD_SLAB_GLSL = `
const float SLAB_R_EARTH = ${EARTH_RADIUS_KM_GLSL};

/**
 * 격자 주기. 이 값보다 큰 좌표는 여기로 접어 넣습니다.
 *
 * 왜 접는가: 이 해시는 fract(곱셈)으로 되어 있어 **입력이 커지면 무너집니다.**
 * FP32에서 좌표 5,918(저층이 이류 24시간을 먹었을 때 실제로 도달하는 값)이면
 * 인접 4,096칸이 고유값 58개로 주저앉습니다 — 노이즈가 아니라 큼직한
 * 다각형 얼룩이 됩니다. 접은 뒤에는 어느 좌표에서도 2,600~3,300개를
 * 유지합니다 (좌표 1에서의 건강한 기준이 3,150).
 *
 * 289는 webgl-noise의 mod289 관례를 따릅니다. 네 모서리가 같은 규칙으로
 * 접히므로 보간은 이음매 없이 이어집니다.
 *
 * ⚠ **실제 주기는 289 가 아닙니다(2026-10-02 확인).** 아래 해시는 정수 격자에서 fract(0.34·x)·fract(0.21·y)
 *   라 x 50칸 · y 100칸마다 같은 값을 냅니다(0.34 × 50 = 17). 저층(셀 2km)은 100km 마다 같은 무늬입니다.
 *   해시를 바꿔 봤지만(mod289 순열 → 줄무늬 결, Hoskins hash12 → 결은 없음) 무늬 하나하나가 통째로 바뀌어
 *   그 무늬에서 잰 판정 여럿(shear-grain · two-deck "예전 재현" · cloud-top-view 문턱 · zenith-columns 대조 ·
 *   layer-elev)이 한꺼번에 움직였습니다. 자를 한꺼번에 다시 새기면 진짜 퇴행을 가릴 수 있어 되돌렸습니다.
 *   하늘 평균 표본은 바람 한 줄이 아니라 서로 다른 자리에서 뜹니다(fit-cover-remap.js).
 */
const float SLAB_LATTICE = 289.0;

float slab_hash21(vec2 p){
  p = mod(p, SLAB_LATTICE);
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float slab_vnoise(vec2 p){
  // 접기가 값을 바꾸지 않습니다(해시가 이미 289주기). floor/fract 가
  // 큰 좌표에서 셀 안 해상도를 잃는 것을 막는 것이 목적입니다.
  p = mod(p, SLAB_LATTICE);
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  return mix(mix(slab_hash21(i), slab_hash21(i+vec2(1.0,0.0)), f.x),
             mix(slab_hash21(i+vec2(0.0,1.0)), slab_hash21(i+vec2(1.0,1.0)), f.x), f.y);
}
uniform float SLAB_FBM_GAIN;
uniform float SLAB_RELIEF_EPS;
uniform float uShapeMode, uShapeDepth, uShapeEdge, uShapeSigma;
/**
 * 층 높이(km). x=저 y=중 z=상.
 *
 * ⚠ 예전에는 ALT_LOW/MID/HIGH 를 **셰이더 소스에 박아** 컴파일했습니다. 그러면
 *   예보가 갱신될 때마다 셰이더를 다시 만들어야 해서, 높이를 예보에 맞추는
 *   길 자체가 막혀 있었습니다. uniform 으로 빼 두면 매 갱신에 그냥 넣습니다.
 */
uniform vec3 uLayerAltKm;
/** 층별 바람(km/h, 동·남). §109 권운 줄무늬가 시어(윗바람 − 아랫바람)를 쓰므로 여기서 선언합니다. */
uniform vec2  uWindLow, uWindMid, uWindHigh;
uniform float uFbmRot;
float slab_fbm(vec2 p, int oct){
  float s = 0.0, a = 0.5, n = 0.0;
  for (int i = 0; i < 6; i++){
    if (i >= oct) break;
    s += a * slab_vnoise(p); n += a;
    // 옥타브마다 접습니다. 안 접으면 5옥타브에서 좌표가 10만을 넘어
    // fract 해상도가 셀당 128단계까지 떨어집니다.
    p = p * 2.03 + 7.1;
    // ── 옥타브마다 **돌립니다** (계획 41절) ──────────────────────────
    //
    // slab_vnoise 는 정수 격자 위의 값잡음이라 등고선이 원래 마름모·사각
    // 으로 눕습니다. 그런데 옥타브 전이가 확대·평행이동뿐이라 다섯 겹이
    // 전부 **같은 축**을 씁니다 — 축 정렬이 상쇄되기는커녕 겹쳐 쌓입니다.
    // 두께장은 문턱으로 잘리므로 그 각진 등고선이 곧 구름 실루엣입니다.
    // (측정: 구름 경계 기울기 방향 축정렬도가 지평선 시선에서 6.1)
    //
    // 0.5 rad(28.6도)는 2파이의 무리수 배에 가까워 옥타브가 겹쳐도 주기가
    // 생기지 않습니다. 회전을 접기 **앞**에 두어야 이음매가 유지됩니다 —
    // 해시가 289 주기라 vnoise(mod(Rp)) == vnoise(Rp) 이기 때문입니다.
    if (uFbmRot > 0.5) p = vec2(p.x * 0.87758 - p.y * 0.47943,
                                p.x * 0.47943 + p.y * 0.87758);
    p = mod(p, SLAB_LATTICE); a *= SLAB_FBM_GAIN;
  }
  return s / max(1e-5, n);
}

/**
 * 구형 지구(Spherical Earth Shell) 기하학:
 * 관측자(0, RE, 0)에서 고도 h인 구형 대기 껍질(반지름 RE + h)까지의 3D 직선 교점 거리 s 및
 * 지상 호(Arc) 거리 비율 계산.
 *
 * 천정(sinE -> 1.0, cosE -> 0.0)에서는 s -> h, d / cosE -> h 로 완벽 수렴.
 * 지평선(sinE -> 0.0)에서는 s -> sqrt(2*RE*h + h^2) (지평선 한계 거리: 저층 138km, 고층 357km)로
 * 구름이 평면 소실점으로 발산하지 않고 둥근 지구 곡면을 따라 지평선 밑으로 휘어집니다.
 */
struct SlabGeom {
  float sDistKm;   // 3D 직선 교점 거리 (km)
  float distRatio; // 수평 정규화 거리 비율 (km / cosE)
  bool  hit;       // 시선이 껍질에 닿는가 — 관측자가 층 위면 못 닿는 각이 있음
};

/**
 * 관측자 해발 고도(km). ⚠ 예전 교차 식은 관측자를 **해발 0** 에 박아 두어
 * (chord = 2Rh + h²), 1,600m 에 서서 1,200m 구름 위에 있어도 그 구름을 머리
 * 위에 그렸습니다. src/utils/cloudDeck.ts 가 같은 식의 TS 판이고 판정이
 * 붙어 있습니다(verify-cloud-deck.js).
 */
uniform float uObserverAltKm;

/**
 * 저층 덱의 (밑면, 윗면) km, 해발 — 단면의 반값 폭(cloudProfile.lowDeck, §82).
 * 모르면 (-1, -1) 이고 그때는 §81 그대로입니다(위에서 볼 면 = hBase).
 *
 * ⚠ **위에서 볼 때만** 씁니다. 아래에서 보는 하늘(두께 1.6km 판)은 이 값과
 *   무관하게 예전 그대로입니다 — 온 하늘 대비 조정이 그 판에 맞춰져 있습니다.
 */
uniform vec2 uLowDeckKm;

/** 저층이 **위에서 보이는 면**. 덱을 모르면 hBase. 윗면이 hBase 아래로 나오면 hBase. */
float slab_lowSurfKm(){
  return uLowDeckKm.y > 0.0 ? max(uLowDeckKm.y, uLayerAltKm.x) : uLayerAltKm.x;
}

SlabGeom slab_sphereIntersect(float sinE, float cosE, float h){
  float A = SLAB_R_EARTH + h;
  float B = SLAB_R_EARTH + uObserverAltKm;
  // A² − B² 를 뺄셈 없이 — 관측자가 해발 0 이면 예전 2Rh + h² 와 **같은 값**
  float chord = (h - uObserverAltKm) * (A + B);
  float disc = B*B*sinE*sinE + chord;          // = A² − B²cos²E
  float root = sqrt(max(disc, 0.0));

  SlabGeom res;
  res.hit = true;
  float s;
  if (chord >= 0.0) {
    // 관측자가 층 아래 — 예전 식 그대로(양근 하나). 관측자 0 이면 같은 결과.
    s = chord / (B*sinE + root);
  } else {
    // 관측자가 층 위 — 두 근이 다 양수이고 **가까운 쪽**이 보이는 윗면.
    // 먼 근을 먼저 구하고 근과 곱으로 냅니다(단정밀도에서 더 견고합니다).
    float tFar = -B*sinE + root;
    res.hit = disc >= 0.0 && tFar > 0.0;       // 먼 가장자리 위로는 안 닿음
    s = -chord / max(tFar, 1e-6);
  }
  // distRatio = A·asin(x)/cosE, x = s·cosE/A. ⚠ **천정 꽃잎의 정체(§114).** 천정 둘레에서 x 는
  // 1e-5 안팎인데, 폰 GPU 의 asin 은 흔히 근사식(π/2 − √(1−x)·다항식, 절대 오차 ~5e-5)이라 이 크기
  // 에서 오차가 값보다 큽니다. 그 오차를 cosE(천정에서 → 0)로 나누니 지상 위치가 수 km 씩 틀어져,
  // 천정 둘레 화소가 모두 거의 같은 반지름의 원에서 무늬를 읽었습니다 — 무늬가 방위에만 따라 변하는
  // 꽃잎입니다. 데스크톱(SwiftShader)의 asin 은 정확해서 하네스가 못 그렸습니다. 작은 x 는 급수
  // asin(x)/x = 1 + x²/6 + 3x⁴/40 로 풉니다(x < 0.02 에서 오차 < 1e-11, 지상 127km 안 전부).
  float x = clamp(s * cosE / A, 0.0, 1.0);
  float safeRatio = x < 0.02
    ? (s / A) * (1.0 + x * x * (1.0 / 6.0 + x * x * (3.0 / 40.0)))
    : asin(x) / max(cosE, 1e-4);

  res.sDistKm = s;
  res.distRatio = A * safeRatio;
  return res;
}

/** 지상 km → 운량장 uv. 반지름을 제곱근으로 굽습니다. */
vec2 slab_coverUv(vec2 km, float rangeKm){
  float d = length(km);
  if (d < 1e-4) return vec2(0.5);
  float r = sqrt(min(d / rangeKm, 1.0));
  return 0.5 + 0.5 * (km / d) * r;
}

/**
 * 고도층별 고유 운형 물리 텍스처:
 * - 저층(L=2, 1.4km): 큼직하고 둥근 적운(Cumulus) 덩어리와 육중한 체적감
 * - 중층(L=1, 4.5km): 리듬감 있는 물결무늬 양떼구름(Altocumulus)
 * - 고층(L=0, 11km): 상층 바람 방향으로 빗겨진 섬세한 비단결 권운(Cirrus Fibers)
 */
/**
 * det 은 이 화소에서 **잔무늬를 얼마나 믿을 수 있는가** 입니다 (1 = 온전히,
 * 0 = 평균만).
 *
 * 지평선으로 갈수록 한 화소가 담당하는 지상 거리가 폭발합니다. 고도각 2°
 * 에서 저층은 화소당 2.2km — 셀(1.2km)의 1.9배이고, 0.5°에서는 7.8배입니다.
 * 거기서 4옥타브 fbm 을 그대로 평가하면 표본이 무늬보다 성글어 **앨리어싱이
 * 방사형 줄무늬**로 나옵니다. 실기기 화면의 "기괴함"의 정체가 이것입니다.
 *
 * 해상 못 하는 무늬는 평균으로 녹입니다. 안티에일리어싱이면서 동시에
 * 옳은 물리이기도 합니다 — 90km 밖 구름의 낱개 봉우리는 실제로도 안 보입니다
 * (계획 8절 - 선명도는 확신도에 비례합니다).
 *
 * ⚠ **그런데 상수로 녹이면 안 됩니다.** det 이 0 이 되는 곳은 고도 2° 아래고,
 * 거기서 모양장이 통째로 0.5 가 되면 백분위 문턱이 균일한 운량을 뱉어
 * **매끈한 띠 한 장**이 됩니다. 사용자가 "구름이 2.8° 위에서 끊기고 그
 * 아래는 밝고 매끈한 띠"라고 한 것이 이것입니다.
 *
 * 낱개 봉우리가 안 보이는 것이지 **구름이 균일해지는 것이 아닙니다.** 90km
 * 밖에도 구름 거리·큰 틈 같은 10~50km 규모 조직은 그대로 보입니다. 발자국이
 * 죽이는 것은 잔 옥타브뿐이므로, 상수가 아니라 **아직 해상되는 굵은 옥타브**로
 * 물러납니다. detCoarse 가 그 두 번째 단계입니다 — 발자국이 셀의 3배를 넘으면
 * 굵은 장도 놓기 시작해 9배에서 비로소 상수가 됩니다(고도 0.4° 아래).
 */
// 예보 운량 → 문턱에 넣는 운량 (위 COVER_REMAP 주석). 자리는 substituteSlabConstants 가 채웁니다.
SLAB_COVER_REMAP_FNS
float slab_layer_thickness(int layer, vec2 km, float cover, float cellKm, float conf, float seed, vec2 windNorm, float det, float detCoarse, float billowAmt, float cluster){
  vec2 p = km / cellKm + seed;
  float m = 0.0;
  // 모양장 f: 0~1, **운량과 무관한** 구름의 생김새 (41절의 문턱형에서 씀).
  float f = 0.5;
  // 느린 항(군집·물결)은 국소 **운량**을 밀지, 모양장을 밀지 않습니다.
  float cvSlow = 1.0;
  // 두께 배수 — 실루엣이 아니라 단면을 만드는 항이 여기로 옵니다.
  float depthMul = 1.0;
  
  if (layer == 0) {
    // 고층 권운: 바람 방향으로 늘어난 비등방성 섬유질 스트릭
    //
    // ⚠ **종횡비 4:1.** 예전에는 0.28 · 1.6, 곧 5.71:1 이었습니다. 그 값은
    //   한 번도 훑어본 적이 없었고(옛 CloudDeck 은 같은 성질을 훑어 4 를
    //   골랐습니다 — cloudPresets.ts 의 cellAspect), 실기에서 "낮은 층과
    //   높은 층 구름 방향 차가 현실보다 과하다"고 한 것의 대부분이 여기서
    //   왔습니다: 재 보면 층 사이 격차는 방향이 아니라 **결집도**이고
    //   (상층 0.745 대 저층 0.287, 2.60배), 상층만 뚜렷한 줄무늬라 두 층이
    //   서로 무관한 그림으로 읽힙니다.
    //
    //   두 배율을 아무렇게나 만지면 종횡비와 **특징 크기가 같이** 움직여
    //   무엇이 그림을 바꿨는지 못 가립니다. 기하평균 √(0.28·1.6) = 0.6693 을
    //   고정하고 비만 바꿨습니다 — 0.3347 · 1.3387 이 정확히 4:1 이고
    //   기하평균은 그대로입니다.
    //
    // ⚠ §109 — **늘어남은 바람이 아니라 바람 시어에서** 옵니다. 권운 줄무늬(떨어지는 줄, fall streak)는
    //   머리 부분에서 떨어진 얼음 결정이 아래로 내려가며 **고도에 따라 달라지는 바람**에 끌려 생깁니다.
    //   시어가 약하면 둥근 덩어리(권적운·송이), 세면 긴 줄입니다. 방향도 바람이 아니라 **시어 벡터**
    //   (윗바람 − 아랫바람)를 따릅니다. 예전 4:1 은 바람이 없어도 늘 4배였고, 층마다 자기 바람 방향으로
    //   누워 "층마다 다른 방향이 중구난방" 으로 보였습니다(사용자 보고).
    //
    //   줄의 길이: 떨어지는 깊이 z 에서 상대 바람이 s·z 이므로 L = ∫₀ᴰ s·z / v dz = s·D² / (2v).
    //   D = 1.5km(권운 아래 떨어지는 줄의 흔한 깊이 1~2km), v = 0.7m/s(권운 얼음 결정 낙하 속도
    //   0.3~1m/s 의 가운데). **폭**은 머리(결정이 생기는 덩어리)의 크기라 시어와 무관합니다 — 예전
    //   가로 배율 1.3387 그대로(셀 9km → 6.7km). **길이**만 줄만큼 늘어 종횡비 = 1 + L / 폭.
    //   대용 바람(시어 1.9m/s/km) 에서 1.45, 강한 제트(7m/s/km) 에서 2.7, 시어 0 이면 1(둥근 덩어리).
    //   ⚠ 처음엔 기하평균(0.6693)을 지키며 비만 줄였는데, 그러면 시어 0 에서 덩어리가 13km 로 커져
    //     천정(시야 11km)이 통째로 한 덩어리가 됐습니다(verify-shear-grain 에서 결집도 0).
    vec2 shr = uWindHigh - uWindMid;                                   // km/h
    float sMpsKm = length(shr) / 3.6 / max(uLayerAltKm.z - uLayerAltKm.y, 0.5);
    float streakKm = sMpsKm * ${CIRRUS_FALL_DEPTH_KM.toFixed(2)} * ${CIRRUS_FALL_DEPTH_KM.toFixed(2)} / (2.0 * ${CIRRUS_FALL_SPEED_MPS.toFixed(2)});
    float headKm = cellKm / 1.3387;
    float aspect = 1.0 + streakKm / headKm;
    vec2 ax = length(shr) > 0.5 ? normalize(shr) : windNorm;
    vec2 pWind = vec2(dot(p, ax) * (1.3387 / aspect), dot(p, vec2(-ax.y, ax.x)) * 1.3387);
    // 굵은 폴백: 잔 옥타브가 죽어도 상층 흐름 규모의 띠는 남습니다.
    float fibCoarse = mix(0.5, slab_fbm(pWind * 0.16, 2), detCoarse);
    float fibrous = mix(fibCoarse, slab_fbm(pWind, 5), det);
    m = cover * 1.55 * (0.35 + 0.65 * fibrous) + (fibrous - 0.5) * 0.28 * conf;
    f = fibrous;
  } else if (layer == 1) {
    // 중층 고적운: 부드러운 물결 파동과 중간 규모 셀
    //
    // ⚠ **물결은 바람 축에서 셉니다.** 예전에는 sin(p.x*1.8 + p.y*1.2) 로
    //   월드 XZ 에서 바로 셌습니다. 그러면 물결이 바람이 어디로 불든 **늘
    //   같은 나침반 방향**(약 33.7°)으로 눕습니다. 상층 권운은 바람 축으로
    //   회전하는데 중층만 고정이니, 바람이 돌 때마다 두 층이 어긋나는 각이
    //   제멋대로가 됩니다 — 실기에서 "저층과 상층 방향 차가 현실보다 과하다"
    //   고 한 것이 이것입니다.
    //
    //   측정(build-layer-grain, 바람 0/45/90°): 상층 주방향 48.7°→130.8°
    //   →172.5° 로 도는 동안 중층은 23.6° 에 붙박여 있었습니다.
    //
    //   파수 벡터가 바람 쪽으로 기울어 있으므로(1.8 대 1.2) 마루는 바람을
    //   가로지릅니다 — 고적운 두루마리가 실제로 그렇습니다. 파장과 생김새는
    //   그대로 두고 **기준 축만** 바람으로 옮깁니다.
    vec2 pw = vec2(dot(p, windNorm), dot(p, vec2(-windNorm.y, windNorm.x)));
    float wave = sin(pw.x * 1.8 + pw.y * 1.2) * 0.18 * det;
    float formCoarse = mix(0.5, slab_fbm(p * 0.13, 2), detCoarse);
    float form = mix(formCoarse, slab_fbm(p * 0.75, 4), det);
    m = cover * 1.65 * (0.45 + 0.55 * form + wave) + (form - 0.5) * 0.30 * conf;
    f = form;
    // 물결은 **느린** 항이라 백분위 입력에 넣으면 안 됩니다 — 한 화면 안에서
    // 거의 상수라 국소 평균을 통째로 밀어 버립니다. 양떼구름의 줄무늬는
    // 원래 "여기 더 많고 저기 덜 많다"는 이야기이므로 운량 쪽으로 보냅니다.
    cvSlow *= 1.0 + wave * 1.6;
  } else {
    // 저층 적운: 볼록하고 묵직한 솜사탕형 빌로우
    float billow = mix(0.5, 1.0 - abs(slab_fbm(p * 0.60, 4) * 2.0 - 1.0), det);
    // 굵은 폴백은 **실루엣을 정하는 detailN 에만** 겁니다. billow 는 두께
    // 단면(depthMul)으로 가는 항이라 멀리서 안 보여도 됩니다.
    float nCoarse = mix(0.5, slab_fbm(p * 0.15, 2), detCoarse);
    float detailN = mix(nCoarse, slab_fbm(p * 1.8, 4), det);
    m = cover * 1.85 * (0.55 * billow + 0.45 * detailN) + (detailN - 0.5) * 0.35 * conf;
    // billow 는 fbm 을 접은 것(1-|2f-1|)이라 **치우친** 분포입니다 —
    // 평균이 0.5 가 아니라 0.8 쯤입니다. 백분위 입력에 섞었더니 모양장
    // 평균이 0.39 로 내려가 저층이 통째로 사라졌습니다(운량 25% → 면적
    // 0.03). 실루엣은 대칭 잡음에 맡기고, 뭉게구름의 볼록한 덩어리감은
    // **두께 단면**으로 옮깁니다 — 원래 거기가 제자리입니다.
    f = detailN;
    depthMul = 0.70 + 0.60 * billow;
  }
  
  // 구름이 완전히 덮인 흐린 날(cover -> 1.0)일 경우 노이즈 틈새(구멍)가 뚫리지 않도록 덩어리로 만들어 줍니다.
  m = mix(m, cover * 1.5, smoothstep(0.9, 1.0, cover));

  // ── 군집 (계획 37절) ────────────────────────────────────────────────
  //
  // ⚠ **문턱(baseSub)을 넘기 전에** 곱해야 합니다. 두께에 곱했더니 아무
  // 일도 안 일어났습니다 — 이 광학두께에서는 알파가 이미 포화라 두께를
  // ±45% 흔들어도 불투명한 채 그대로입니다. 실루엣을 정하는 것은
  // m 이 baseSub 를 넘느냐이므로, 거기를 흔들어야 군집과 틈이 생깁니다.
  //
  // 흐린 날에는 끕니다 — 운량 90% 하늘은 군집이 아니라 한 장의 판이고,
  // 여기서 구멍을 뚫으면 위의 밀폐 처리를 되돌리는 셈입니다.
  m *= mix(1.0, cluster, 1.0 - smoothstep(0.75, 0.95, cover));
  
  // 구름 자체의 잔결(빌로우). 셀의 12분의 1 규모라, 천정처럼 지상 좌표가
  // 한 점으로 모이는 곳에서도 구조가 남습니다. 평균이 1인 곱셈이라
  // 예보 운량을 밀지 않습니다. 발자국이 감당 못 하면(지평선) 꺼집니다.
  float billowFine = mix(0.5, slab_fbm(p * 12.0 + 13.7, 3), billowAmt);
  m *= 0.82 + 0.36 * billowFine;

  float baseSub = layer == 0 ? 0.38 : (layer == 1 ? 0.40 : 0.42);
  if (uShapeMode <= 0.5) return max(0.0, m - baseSub);

  // ── 41절 · 백분위 문턱 — 면적은 운량이, 두께는 물리가 정한다 ────────
  //
  // 예전 식은 m 이 통째로 cover 에 비례합니다. 그래서 운량이 낮으면
  // **면적과 두께가 같이** 줄어듭니다. 측정하면 이렇게 나옵니다:
  //
  //   예보 10% → 화면 면적 0.00 · 25% → 0.06 · 50% → 0.83 · 75% → 0.99
  //
  // 계단입니다. 예보 25% 인 맑은 날이 화면에서 6% 로 사라지고, 50% 는
  // 83% 를 덮습니다. 게다가 넘어선 화소도 두께가 0.2 를 못 넘어(광학두께 3)
  // 구름 화소의 **1.6~8.4% 만 불투명**했습니다 — 온 하늘이 옅은 베일.
  //
  // 원인은 잡음의 폭이 좁다는 것입니다. 저층 모양장은 평균 0.72 · 표준편차
  // 0.10 근처에 몰려 있어, 문턱을 선형으로 움직이면 좁은 구간에서 화면이
  // 통째로 뒤집힙니다. 그래서 **백분위**로 바꿉니다 — 정규 CDF 를 로지스틱
  // 으로 근사하면 q 가 0~1 로 고르므로 P(q > 1-cover) = cover 가 항등식이
  // 됩니다. 문턱이 곧 면적입니다.
  //
  // 두께는 그 다음에 **따로** 정합니다. 구름의 깊이는 운량이 아니라 대류가
  // 정하니까요. 가장자리 0 에서 중심 1 로 가는 t 를 돔 단면으로 폅니다.
  // 모양장은 이제 **빠른 잡음만**이라 평균 0.5 근처에 대칭입니다.
  // 폭은 옥타브 수에 따라 층마다 조금 다릅니다 — 그 '조금' 이 실제로는 큽니다.
  // ⚠ 예전에는 fSig = uShapeSigma 하나에 중심 0.5 를 세 층에 똑같이
  //   썼습니다. 재 보면 층마다 다릅니다(위 SHAPE_MEAN 주석의 표) — 그래서
  //   예보 50% 가 저층에서는 화면 82%, 중층에서는 12.5% 가 됐습니다.
  //   측정한 층별 값을 넣어 "문턱이 곧 면적" 을 되돌립니다.
  float fMid = layer == 0 ? SHAPE_MEAN_HIGH : (layer == 1 ? SHAPE_MEAN_MID : SHAPE_MEAN_LOW);
  float fSig = uShapeSigma * (layer == 0 ? SHAPE_SIGR_HIGH
                            : (layer == 1 ? SHAPE_SIGR_MID : SHAPE_SIGR_LOW));
  // 잔결은 빠른 항이라 그대로 모양장에 섞습니다(평균 0 이 되게 뺍니다).
  float fm = f + (billowFine - 0.5) * 0.22 * billowAmt;
  float q = 1.0 / (1.0 + exp(-1.702 * (fm - fMid) / max(0.02, fSig)));
  // 군집은 **면적**을 흔듭니다 — 여기 더 많고 저기 덜 많다는 이야기이므로.
  // 예보를 그대로 넣지 않고 역표로 고친 값을 넣습니다(하늘 평균 면적 = 예보).
  float coverA = slab_coverRemap(layer, cover);
  float cvEff = clamp(coverA * cvSlow * cluster, 0.0, 1.0);
  float t = clamp((q - (1.0 - cvEff)) / max(0.05, cvEff), 0.0, 1.0);
  // 가장자리 단면.
  //
  // pow(t, 0.85) 만 쓰면 문턱 바로 위 얇은 띠까지 광학두께 2 를 넘어 통째로
  // 불투명해집니다 — 실루엣이 칼같이 서고, verify-photo-match 가 국소대비를
  // 사진의 **2.0~2.4배**로 잡았습니다. smoothstep 은 t=0 에서 기울기가 0 이라
  // 바깥쪽 몇 화소가 실제로 반투명하게 남습니다.
  float prof = smoothstep(0.0, 1.0, t);
  float d = uShapeDepth * depthMul * pow(prof, uShapeEdge);
  // 흐린 날은 한 장의 판입니다 — 빈틈이 남지 않게 밀폐합니다.
  d = mix(d, uShapeDepth * depthMul, smoothstep(0.90, 1.0, coverA));
  return clamp(d, 0.0, 1.8);
}

// ── 근거리 볼륨 (계획 27·33절) ────────────────────────────────────────────
//
// 저층만 담당합니다. 위 슬랩은 껍질 하나를 얇게 갈라 체적을 흉내 내는데,
// 저층 뭉게구름은 고도각 6°만 넘으면 깊이비가 1.2를 넘어 껍질로는 원근이
// 안 생깁니다(계획 27절). 그래서 근거리(수평 uNfCapKm 안)만은 3D 값잡음
// 밀도장을 시선따라 직접 적분하고, 표본마다 한 번 더 걸어 자기그림자를
// 만듭니다. 그 밖은 위 슬랩이 그대로 맡습니다 — 하나가 이깁니다, 섞지
// 않습니다 (33.6절: 이음매는 아직 없어 22km 경계에서 구름 밑면 높이가
// 뚝 바뀝니다).
//
// 노이즈를 따로 두는 이유: 위 slab_* 는 **2D**(지상 좌표 하나)이고 이건
// **3D**(높이까지)라 격자 접기 상수만 같고 나머지 수식이 다릅니다. 같은
// 이름을 쓰면 오버로드가 아니라 재정의라 GLSL이 컴파일을 거부합니다.
float nf_hash31(vec3 p){
  p = mod(p, SLAB_LATTICE);
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}
float nf_vnoise3(vec3 p){
  vec3 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  float n000=nf_hash31(i), n100=nf_hash31(i+vec3(1.0,0.0,0.0));
  float n010=nf_hash31(i+vec3(0.0,1.0,0.0)), n110=nf_hash31(i+vec3(1.0,1.0,0.0));
  float n001=nf_hash31(i+vec3(0.0,0.0,1.0)), n101=nf_hash31(i+vec3(1.0,0.0,1.0));
  float n011=nf_hash31(i+vec3(0.0,1.0,1.0)), n111=nf_hash31(i+vec3(1.0,1.0,1.0));
  float x00=mix(n000,n100,f.x), x10=mix(n010,n110,f.x);
  float x01=mix(n001,n101,f.x), x11=mix(n011,n111,f.x);
  return mix(mix(x00,x10,f.y), mix(x01,x11,f.y), f.z);
}
float nf_fbm3(vec3 p){
  float s=0.0, a=0.5, n=0.0;
  for (int i=0;i<5;i++){ s += a*nf_vnoise3(p); n += a; p = mod(p*2.03+7.1, SLAB_LATTICE); a *= 0.5; }
  return s/max(1e-5,n);
}

/**
 * genus 는 텍스처에서 이중선형으로 흘러나오는 **연속값**(0..1)입니다.
 * 그래서 아래 상수들도 하드 분기(genus<0.5?:) 대신 전부 mix로
 * 섞습니다 — 안 그러면 두 운형의 fbm 좌표(scale)가 경계에서 뚝 끊겨
 * 뭉게/먹구름 사이에 눈에 띄는 선이 생깁니다.
 *
 * 상수는 tools/shader-preview/build-nearfield-volume.js 에서 재서 고른
 * 값과 같습니다(계획 33절) — genus=0/1 양끝에서 거기서 잰 결과가
 * 그대로 나오게 하려는 것입니다.
 */
float nf_baseKm(float genus){ return uLayerAltKm.x - mix(0.4, 0.8, genus); }
float nf_thickKm(float genus){ return mix(2.6, 1.6, genus); }

float nf_density(vec3 p, float genus, float cover){
  float b = nf_baseKm(genus), t = nf_thickKm(genus);
  float h = (p.y - b) / t;
  if (h < 0.0 || h > 1.0) return 0.0;

  float prof = smoothstep(0.0, mix(0.08, 0.03, genus), h)
             * (1.0 - smoothstep(mix(0.40, 0.80, genus), 1.0, h));

  float scale = mix(0.55, 0.30, genus);
  float n = nf_fbm3(p * scale);

  float thrAuto = mix(0.574 - 0.281 * cover, 0.433 - 0.211 * cover, genus);
  float d = max(0.0, (n - thrAuto) / max(0.08, 1.0 - thrAuto));

  float fine = nf_fbm3(p * (scale * 5.0) + 31.7);
  d -= mix(0.55, 0.25, genus) * (1.0 - smoothstep(0.0, 0.45, d)) * (1.0 - fine);
  d = max(0.0, d);
  d = pow(d, mix(0.75, 1.0, genus));

  return d * prof;
}
`;

/**
 * 지형 높이 — 구름 셰이더와 **지평선 굽기**(§84)가 같이 씁니다. 둘이 다른
 * 높이를 보면 굽힌 지평선이 구름 셰이더의 걸음질보다 낮게 나와, 건너뛰면 안
 * 되는 화소를 건너뜁니다.
 */
export const SLAB_TERRAIN_GLSL = `
${DEM_GLSL}
${demGlsl('demFar')}
uniform float uEyeHeightM;       // 발밑에서 눈까지 (m) — TerrainField 와 같은 값

/** (동, 남) m 지점의 지형 고도 (m). 모르면 -1e4. */
float slab_terrainM(vec2 g){
  bool fine = uDemValid > 0.5 && dem_inside(g) > 0.5;
  bool far  = uDemFarValid > 0.5 && demFar_inside(g) > 0.5;
  if (fine) {
    // TerrainField.fieldElev 와 같은 넘기기(촘촘 → 성김). 반지름 비율 0.30 도 같습니다.
    if (!far) return dem_elevationAt(g);
    float rp = dem_probeRadiusM();
    float w = 1.0 - smoothstep(rp * 0.30, rp * 0.98, length(g));
    return mix(demFar_elevationDespiked(g), dem_elevationAt(g), w);
  }
  if (far) return demFar_elevationDespiked(g);
  return -1e4;
}

`;

// ⚠ GLSL 에 **문자열로** 넣습니다. 숫자로 넣으면 JS 가 -20.0 을 "-20" 으로 찍어
//   float − int 가 되고 셰이더가 통째로 컴파일되지 않습니다(한 번 그랬습니다).
export const HORIZON_LO_DEG = '-20.0';
export const HORIZON_SPAN_DEG = '90.0';
