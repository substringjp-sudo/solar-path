#pragma once
// 경량 MVT(Mapbox Vector Tile, .pbf) Protobuf 디코더 (C++17, zero-copy string_view).
// mvtTiles.ts 의 decodeMvtTile + 도시 마스크 레이어 선별 파싱과 동일한 규칙을 구현합니다.

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

namespace bake {
namespace mvt {

struct Cursor {
  const uint8_t* data;
  size_t len;
  size_t pos;
};

static inline uint64_t readVarint(Cursor& c) {
  uint64_t val = 0;
  unsigned shift = 0;
  while (c.pos < c.len) {
    uint8_t byte = c.data[c.pos++];
    if (shift < 64) val |= (uint64_t)(byte & 0x7fu) << shift;
    if ((byte & 0x80u) == 0) return val;
    shift += 7;
  }
  return val;
}

static inline int64_t zigzagDecode(uint64_t n) {
  return (int64_t)((n >> 1) ^ (uint64_t)(-(int64_t)(n & 1u)));
}

static inline void skipField(Cursor& c, uint32_t wt) {
  if (wt == 0) {
    (void)readVarint(c);
  } else if (wt == 1) {
    c.pos = std::min(c.len, c.pos + 8);
  } else if (wt == 2) {
    uint64_t n = readVarint(c);
    c.pos = (n > c.len - c.pos) ? c.len : c.pos + (size_t)n;
  } else if (wt == 5) {
    c.pos = std::min(c.len, c.pos + 4);
  } else {
    c.pos = c.len;
  }
}

struct MvtValue {
  bool isString = false;
  std::string_view str{};
};

static inline MvtValue parseValue(const uint8_t* data, size_t start, size_t end) {
  Cursor c{ data, end, start };
  MvtValue out{};
  while (c.pos < c.len) {
    uint64_t tag = readVarint(c);
    uint32_t fn = (uint32_t)(tag >> 3);
    uint32_t wt = (uint32_t)(tag & 7u);
    if (fn == 1 && wt == 2) {
      uint64_t len = readVarint(c);
      size_t sLen = (len > c.len - c.pos) ? (c.len - c.pos) : (size_t)len;
      out.isString = true;
      out.str = std::string_view(reinterpret_cast<const char*>(c.data + c.pos), sLen);
      c.pos += sLen;
    } else {
      skipField(c, wt);
    }
  }
  return out;
}

struct RingPt {
  int32_t x;
  int32_t y;
};

static inline void decodeGeometryRings(
    const std::vector<uint32_t>& geomInts,
    std::vector<std::vector<RingPt>>& ringsOut) {
  ringsOut.clear();
  std::vector<RingPt> ring;
  bool hasRing = false;
  int32_t cx = 0;
  int32_t cy = 0;
  size_t i = 0;
  const size_t n = geomInts.size();
  while (i < n) {
    uint32_t cmdInt = geomInts[i++];
    uint32_t cmd = cmdInt & 7u;
    uint32_t count = cmdInt >> 3;
    if (cmd == 1 || cmd == 2) {
      for (uint32_t k = 0; k < count && i + 1 < n; k++) {
        cx += (int32_t)zigzagDecode(geomInts[i++]);
        cy += (int32_t)zigzagDecode(geomInts[i++]);
        if (cmd == 1) {
          if (hasRing && ring.size() >= 2) {
            ringsOut.push_back(std::move(ring));
          }
          ring.clear();
          ring.push_back({ cx, cy });
          hasRing = true;
        } else if (hasRing) {
          ring.push_back({ cx, cy });
        }
      }
    } else if (cmd == 7) {
      if (hasRing && ring.size() >= 3) {
        ringsOut.push_back(std::move(ring));
        ring.clear();
        hasRing = false;
      }
    }
  }
  if (hasRing && ring.size() >= 2) {
    ringsOut.push_back(std::move(ring));
  }
}

static inline double ringSignedArea(const std::vector<RingPt>& pts) {
  const size_t n = pts.size();
  double a = 0.0;
  for (size_t i = 0; i < n; i++) {
    const RingPt& p = pts[i];
    const RingPt& q = pts[(i + 1) % n];
    a += (double)p.x * (double)q.y - (double)q.x * (double)p.y;
  }
  return a * 0.5;
}

static inline bool iequalsAscii(std::string_view a, std::string_view b) {
  if (a.size() != b.size()) return false;
  for (size_t i = 0; i < a.size(); i++) {
    unsigned char ca = (unsigned char)a[i];
    unsigned char cb = (unsigned char)b[i];
    if (ca >= 'A' && ca <= 'Z') ca = (unsigned char)(ca - 'A' + 'a');
    if (cb >= 'A' && cb <= 'Z') cb = (unsigned char)(cb - 'A' + 'a');
    if (ca != cb) return false;
  }
  return true;
}

enum class UrbanLayerKind : int {
  None = 0,
  Landuse,
  Landcover,
  Park,
  Building,
  Transportation,
  Water,
  Waterway,
  Aeroway,
};

static inline UrbanLayerKind classifyUrbanLayer(std::string_view name) {
  if (name == "landuse") return UrbanLayerKind::Landuse;
  if (name == "landcover") return UrbanLayerKind::Landcover;
  if (name == "park") return UrbanLayerKind::Park;
  if (name == "building") return UrbanLayerKind::Building;
  if (name == "transportation") return UrbanLayerKind::Transportation;
  if (name == "water") return UrbanLayerKind::Water;
  if (name == "waterway") return UrbanLayerKind::Waterway;
  if (name == "aeroway") return UrbanLayerKind::Aeroway;
  return UrbanLayerKind::None;
}

// 도시·시설 세분 구역 코드 (uUrbanTex.a 에 code*20 으로 패킹, 1..12)
// 1=상업/소매, 2=주거, 3=공업/항만/군사, 4=교육/병원/캠퍼스, 5=공사/나대지/채석장,
// 6=철도부지, 7=공항, 8=비포장농로, 9=실개천/수로, 10=주차장, 11=운동장/구장, 12=비닐하우스
static inline int classifyUrbanZoneCode(std::string_view cls) {
  if (iequalsAscii(cls, "commercial") || iequalsAscii(cls, "retail")) return 1;
  if (iequalsAscii(cls, "residential")) return 2;
  if (iequalsAscii(cls, "industrial") || iequalsAscii(cls, "harbour") ||
      iequalsAscii(cls, "port") || iequalsAscii(cls, "garages") || iequalsAscii(cls, "military")) return 3;
  if (iequalsAscii(cls, "education") || iequalsAscii(cls, "school") ||
      iequalsAscii(cls, "university") || iequalsAscii(cls, "hospital") || iequalsAscii(cls, "institutional")) return 4;
  if (iequalsAscii(cls, "construction") || iequalsAscii(cls, "brownfield") || iequalsAscii(cls, "quarry")) return 5;
  if (iequalsAscii(cls, "railway")) return 6;
  if (iequalsAscii(cls, "parking")) return 10;
  if (iequalsAscii(cls, "pitch") || iequalsAscii(cls, "stadium") || iequalsAscii(cls, "track")) return 11;
  if (iequalsAscii(cls, "greenhouse") || iequalsAscii(cls, "greenhouse_horticulture")) return 12;
  return 0;
}

static inline bool isUnpavedSurface(std::string_view surf) {
  static constexpr std::string_view kList[] = {
    "unpaved", "gravel", "dirt", "earth", "ground", "sand", "mud", "compacted", "fine_gravel",
  };
  for (auto s : kList) if (iequalsAscii(surf, s)) return true;
  return false;
}

// 자연 토지피복 채널 코드 (RGBA: 1=R 숲, 2=G 초원/공원, 3=B 논밭, 4=A 모래/해변/갯벌, 0=암반/미분류)
static inline int classifyNaturalLanduseCode(std::string_view cls) {
  static constexpr std::string_view kForest[] = { "forest", "wood", "conservation", "nature_reserve" };
  for (auto s : kForest) if (iequalsAscii(cls, s)) return 1;
  static constexpr std::string_view kGrass[] = {
    "park", "grass", "grassland", "meadow", "cemetery", "recreation_ground", "village_green", "allotments", "wetland", "golf_course",
  };
  for (auto s : kGrass) if (iequalsAscii(cls, s)) return 2;
  static constexpr std::string_view kFarm[] = { "farmland", "farmyard", "paddy", "orchard", "vineyard" };
  for (auto s : kFarm) if (iequalsAscii(cls, s)) return 3;
  static constexpr std::string_view kSand[] = { "sand", "beach", "dune", "mud", "shingle" };
  for (auto s : kSand) if (iequalsAscii(cls, s)) return 4;
  static constexpr std::string_view kOtherNat[] = { "reservoir", "basin" };
  for (auto s : kOtherNat) if (iequalsAscii(cls, s)) return 2;
  return -1;
}

static inline int classifyNaturalLandcoverCode(std::string_view cls) {
  static constexpr std::string_view kForest[] = { "wood", "forest" };
  for (auto s : kForest) if (iequalsAscii(cls, s)) return 1;
  static constexpr std::string_view kGrass[] = { "grass", "grassland", "meadow", "wetland", "scrub", "heath", "allotments" };
  for (auto s : kGrass) if (iequalsAscii(cls, s)) return 2;
  static constexpr std::string_view kFarm[] = { "farmland", "farmyard", "paddy", "orchard", "vineyard" };
  for (auto s : kFarm) if (iequalsAscii(cls, s)) return 3;
  static constexpr std::string_view kSand[] = { "sand", "beach", "dune", "mud", "shingle" };
  for (auto s : kSand) if (iequalsAscii(cls, s)) return 4;
  static constexpr std::string_view kBare[] = { "glacier", "ice", "rock", "bare_rock", "cliff", "scree" };
  for (auto s : kBare) if (iequalsAscii(cls, s)) return 0;
  return -1;
}

static inline double roadWidthM(std::string_view cls, bool& isLit, bool& isCement, bool& noSidewalk) {
  isLit = false;
  isCement = false;
  noSidewalk = false;
  if (iequalsAscii(cls, "motorway")) { isLit = true; noSidewalk = true; return 24.0; }
  if (iequalsAscii(cls, "trunk")) { isLit = true; noSidewalk = true; return 20.0; }
  if (iequalsAscii(cls, "primary")) { isLit = true; return 16.0; }
  if (iequalsAscii(cls, "secondary")) { isLit = true; return 12.0; }
  if (iequalsAscii(cls, "tertiary")) return 10.0;
  if (iequalsAscii(cls, "minor")) return 7.0;
  if (iequalsAscii(cls, "service")) { isCement = true; noSidewalk = true; return 5.0; }
  return 0.0;
}

static inline double waterwayHalfM(std::string_view cls) {
  if (iequalsAscii(cls, "river")) return 7.0;
  if (iequalsAscii(cls, "canal")) return 5.5;
  if (iequalsAscii(cls, "stream")) return 2.2;
  if (iequalsAscii(cls, "drain")) return 1.6;
  if (iequalsAscii(cls, "ditch")) return 1.4;
  return 2.5;
}

struct UrbanCmdBuffer {
  std::vector<float> meta;   // stride 4: [op, p0, p1, ptCount]
  std::vector<float> coords; // stride 2: [x, z]
};

static inline void pushRingCmd(
    UrbanCmdBuffer& out,
    int op, float p0, float p1,
    int tx, int ty, int z, double extent,
    double centerLat, double centerLon, double mPerDegLat, double mPerDegLon,
    const std::vector<RingPt>& ring) {
  const size_t n = ring.size();
  if (n < 2) return;
  constexpr double PI = 3.14159265358979323846;
  const double nTiles = (double)(1 << z);
  const double invExt = 1.0 / extent;
  const double invN = 1.0 / nTiles;
  const double radToDeg = 180.0 / PI;

  out.meta.push_back((float)op);
  out.meta.push_back(p0);
  out.meta.push_back(p1);
  out.meta.push_back((float)n);
  for (size_t i = 0; i < n; i++) {
    double lon = ((tx + ring[i].x * invExt) * invN) * 360.0 - 180.0;
    double mercN = PI - (2.0 * PI * (ty + ring[i].y * invExt)) * invN;
    double lat = radToDeg * std::atan(0.5 * (std::exp(mercN) - std::exp(-mercN)));
    float lx = (float)((lon - centerLon) * mPerDegLon);
    float lz = (float)(-(lat - centerLat) * mPerDegLat);
    out.coords.push_back(lx);
    out.coords.push_back(lz);
  }
}

static inline void pushOuterRingsCmd(
    UrbanCmdBuffer& out,
    int op, float p0, float p1,
    int tx, int ty, int z, double extent,
    double centerLat, double centerLon, double mPerDegLat, double mPerDegLon,
    const std::vector<std::vector<RingPt>>& rings) {
  if (rings.empty()) return;
  if (rings.size() == 1) {
    pushRingCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, rings[0]);
    return;
  }
  bool anyOuter = false;
  for (const auto& r : rings) {
    if (ringSignedArea(r) > 0.0) {
      pushRingCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, r);
      anyOuter = true;
    }
  }
  if (!anyOuter) {
    pushRingCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, rings[0]);
  }
}

// 구멍(섬)이 있는 물 다각형: 바깥 고리에서 구멍까지 갔다 돌아오는 선으로 이어 한 고리로 만듭니다.
// 짝홀 채우기에서 오간 선은 서로 지워지고 구멍만 빠집니다. (JS 짝: mvtTiles.ts `ringsWithHoles`)
static inline std::vector<std::vector<RingPt>> ringsWithHoles(const std::vector<std::vector<RingPt>>& rings) {
  std::vector<std::vector<RingPt>> out;
  for (const auto& r : rings) {
    if (r.size() < 3) continue;
    if (out.empty() || ringSignedArea(r) > 0.0) { out.push_back(r); continue; }
    auto& o = out.back();
    const RingPt back = o[0];
    o.push_back(back);
    o.insert(o.end(), r.begin(), r.end());
    o.push_back(r[0]);
    o.push_back(back);
  }
  return out;
}

// 가벼운 타일(lite-mvt-tiles.ts)의 건물 점지도 → 가로로 이어진 칸마다 네모 하나(op 9: 건물처럼 칠하되 윤곽 목록에는 안 넣음).
// skip 의 비트(북서 1 · 북동 2 · 남서 4 · 남동 8)가 선 사분면은 줌 14 윤곽이 대신합니다.
static inline void coverRuns(const uint8_t* d, size_t len, int z, int tx, int ty, double lat0, double lon0, double mLat, double mLon, int skip, UrbanCmdBuffer& out) {
  if (len < 2) return;
  const int n = d[0] | (d[1] << 8), half = n / 2;
  if (n < 2 || n > 4096 || len < 2 + ((size_t)n * n + 7) / 8) return;
  auto on = [&](int x, int y) { const size_t k = (size_t)y * n + x; return ((d[2 + (k >> 3)] >> (k & 7)) & 1) && !((skip >> ((y >= half ? 2 : 0) + (x >= half ? 1 : 0))) & 1); };
  for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) {
    if (!on(x, y)) continue;
    const int from = x;
    while (x + 1 < n && on(x + 1, y)) x++;
    pushRingCmd(out, 9, 0, 0, tx, ty, z, (double)n, lat0, lon0, mLat, mLon, { { from, y }, { x + 1, y }, { x + 1, y + 1 }, { from, y + 1 } });
  }
}

// 단일 비압축 MVT(.pbf) 타일에서 도시 마스크 8개 레이어의 래스터 명령을 추출합니다. buildingsOnly = 같은 자리의 줌 13 이 나머지를 이미 줌.
static inline void extractUrbanCommandsFromPbfTile(
    const uint8_t* pbfBytes, size_t pbfLen,
    int z, int tx, int ty,
    double centerLat, double centerLon, double mPerDegLat, double mPerDegLon,
    UrbanCmdBuffer& out, bool buildingsOnly = false, int coverSkip = 0) {
  if (!pbfBytes || pbfLen == 0) return;

  // 레이어별로 슬라이스 수집 (mvtTiles.ts 의 고정 레이어 처리 순서와 동일하게 유지)
  struct LayerSlice {
    size_t start = 0;
    size_t end = 0;
    bool present = false;
  };
  // index 1..8 = UrbanLayerKind
  LayerSlice layerSlices[9]{};

  Cursor tileCur{ pbfBytes, pbfLen, 0 };
  while (tileCur.pos < tileCur.len) {
    uint64_t tag = readVarint(tileCur);
    uint32_t fn = (uint32_t)(tag >> 3);
    uint32_t wt = (uint32_t)(tag & 7u);
    if (fn == 3 && wt == 2) {
      uint64_t len = readVarint(tileCur);
      size_t lStart = tileCur.pos;
      size_t lEnd = (len > tileCur.len - tileCur.pos) ? tileCur.len : tileCur.pos + (size_t)len;
      tileCur.pos = lEnd;

      // 레이어 이름만 빠르게 스캔
      Cursor lc{ pbfBytes, lEnd, lStart };
      std::string_view lName{};
      while (lc.pos < lc.len) {
        uint64_t lTag = readVarint(lc);
        uint32_t lFn = (uint32_t)(lTag >> 3);
        uint32_t lWt = (uint32_t)(lTag & 7u);
        if (lFn == 1 && lWt == 2) {
          uint64_t sLen = readVarint(lc);
          size_t sl = (sLen > lc.len - lc.pos) ? (lc.len - lc.pos) : (size_t)sLen;
          lName = std::string_view(reinterpret_cast<const char*>(pbfBytes + lc.pos), sl);
          break;
        } else {
          skipField(lc, lWt);
        }
      }
      UrbanLayerKind kind = classifyUrbanLayer(lName);
      if (kind != UrbanLayerKind::None) {
        layerSlices[(int)kind] = { lStart, lEnd, true };
      }
    } else if (fn == 15 && wt == 2) {
      const uint64_t len = readVarint(tileCur);
      const size_t n = (size_t)std::min<uint64_t>(len, tileCur.len - tileCur.pos);
      if (!buildingsOnly) coverRuns(pbfBytes + tileCur.pos, n, z, tx, ty, centerLat, centerLon, mPerDegLat, mPerDegLon, coverSkip, out);
      tileCur.pos += n;
    } else {
      skipField(tileCur, wt);
    }
  }

  // mvtTiles.ts 와 동일한 순서로 레이어 처리: landuse, landcover, park, building, transportation, water, waterway, aeroway
  static constexpr UrbanLayerKind kOrder[8] = {
    UrbanLayerKind::Landuse,
    UrbanLayerKind::Landcover,
    UrbanLayerKind::Park,
    UrbanLayerKind::Building,
    UrbanLayerKind::Transportation,
    UrbanLayerKind::Water,
    UrbanLayerKind::Waterway,
    UrbanLayerKind::Aeroway,
  };

  std::vector<std::string_view> keys;
  std::vector<MvtValue> values;
  std::vector<std::pair<size_t, size_t>> featSlices;
  std::vector<uint32_t> tags;
  std::vector<uint32_t> geomInts;
  std::vector<std::vector<RingPt>> rings;
  keys.reserve(64);
  values.reserve(256);
  featSlices.reserve(1024);
  tags.reserve(32);
  geomInts.reserve(128);

  for (UrbanLayerKind kind : kOrder) {
    const auto& sl = layerSlices[(int)kind];
    if (!sl.present || (buildingsOnly && kind != UrbanLayerKind::Building)) continue;

    keys.clear();
    values.clear();
    featSlices.clear();
    double extent = 4096.0;

    Cursor lc{ pbfBytes, sl.end, sl.start };
    while (lc.pos < lc.len) {
      uint64_t lTag = readVarint(lc);
      uint32_t lFn = (uint32_t)(lTag >> 3);
      uint32_t lWt = (uint32_t)(lTag & 7u);
      if (lFn == 2 && lWt == 2) {
        uint64_t fLen = readVarint(lc);
        size_t fl = (fLen > lc.len - lc.pos) ? (lc.len - lc.pos) : (size_t)fLen;
        featSlices.push_back({ lc.pos, lc.pos + fl });
        lc.pos += fl;
      } else if (lFn == 3 && lWt == 2) {
        uint64_t kLen = readVarint(lc);
        size_t kl = (kLen > lc.len - lc.pos) ? (lc.len - lc.pos) : (size_t)kLen;
        keys.emplace_back(reinterpret_cast<const char*>(pbfBytes + lc.pos), kl);
        lc.pos += kl;
      } else if (lFn == 4 && lWt == 2) {
        uint64_t vLen = readVarint(lc);
        size_t vl = (vLen > lc.len - lc.pos) ? (lc.len - lc.pos) : (size_t)vLen;
        values.push_back(parseValue(pbfBytes, lc.pos, lc.pos + vl));
        lc.pos += vl;
      } else if (lFn == 5 && lWt == 0) {
        uint64_t ex = readVarint(lc);
        if (ex > 0) extent = (double)ex;
      } else {
        skipField(lc, lWt);
      }
    }

    // 관심 키 인덱스 미리 찾기 ("class", "brunnel", "surface")
    int keyClass = -1;
    int keyBrunnel = -1;
    int keySurface = -1;
    for (int i = 0; i < (int)keys.size(); i++) {
      if (keys[i] == "class") keyClass = i;
      else if (keys[i] == "brunnel") keyBrunnel = i;
      else if (keys[i] == "surface") keySurface = i;
    }

    for (const auto& fs : featSlices) {
      Cursor fc{ pbfBytes, fs.second, fs.first };
      uint32_t fType = 0;
      tags.clear();
      geomInts.clear();
      while (fc.pos < fc.len) {
        uint64_t fTag = readVarint(fc);
        uint32_t fFn = (uint32_t)(fTag >> 3);
        uint32_t fWt = (uint32_t)(fTag & 7u);
        if (fFn == 2 && fWt == 2) {
          uint64_t pLen = readVarint(fc);
          size_t pEnd = (pLen > fc.len - fc.pos) ? fc.len : fc.pos + (size_t)pLen;
          Cursor pc{ pbfBytes, pEnd, fc.pos };
          while (pc.pos < pc.len) tags.push_back((uint32_t)readVarint(pc));
          fc.pos = pEnd;
        } else if (fFn == 3 && fWt == 0) {
          fType = (uint32_t)readVarint(fc);
        } else if (fFn == 4 && fWt == 2) {
          uint64_t pLen = readVarint(fc);
          size_t pEnd = (pLen > fc.len - fc.pos) ? fc.len : fc.pos + (size_t)pLen;
          Cursor pc{ pbfBytes, pEnd, fc.pos };
          while (pc.pos < pc.len) geomInts.push_back((uint32_t)readVarint(pc));
          fc.pos = pEnd;
        } else {
          skipField(fc, fWt);
        }
      }

      // 타입 조기 필터링 (불필요한 geometry 디코드 회피)
      if (kind == UrbanLayerKind::Landuse || kind == UrbanLayerKind::Landcover ||
          kind == UrbanLayerKind::Park || kind == UrbanLayerKind::Building ||
          kind == UrbanLayerKind::Water) {
        if (fType != 3) continue;
      } else if (kind == UrbanLayerKind::Transportation || kind == UrbanLayerKind::Waterway) {
        if (fType != 2) continue;
      } else if (kind == UrbanLayerKind::Aeroway) {
        if (fType != 2 && fType != 3) continue;
      }

      std::string_view cls{};
      std::string_view brunnel{};
      std::string_view surface{};
      if (keyClass >= 0 || keyBrunnel >= 0 || keySurface >= 0) {
        for (size_t i = 0; i + 1 < tags.size(); i += 2) {
          int kIdx = (int)tags[i];
          uint32_t vIdx = tags[i + 1];
          if (vIdx >= values.size()) continue;
          if (kIdx == keyClass && values[vIdx].isString) cls = values[vIdx].str;
          else if (kIdx == keyBrunnel && values[vIdx].isString) brunnel = values[vIdx].str;
          else if (kIdx == keySurface && values[vIdx].isString) surface = values[vIdx].str;
        }
      }

      // 속성 기반 조기 필터링
      int op = -1;
      float p0 = 0.0f, p1 = 0.0f;
      bool isPoly = (fType == 3);
      if (kind == UrbanLayerKind::Landuse) {
        int zc = classifyUrbanZoneCode(cls);
        if (zc > 0) {
          op = 0; p0 = (float)zc;
        } else {
          int lc = classifyNaturalLanduseCode(cls);
          if (lc < 0) continue;
          op = 1; p0 = (float)lc;
        }
      } else if (kind == UrbanLayerKind::Landcover) {
        int lc = classifyNaturalLandcoverCode(cls);
        if (lc < 0) continue;
        op = 1; p0 = (float)lc;
      } else if (kind == UrbanLayerKind::Park) {
        op = 1; p0 = 2.0f;
      } else if (kind == UrbanLayerKind::Building) {
        op = 2;
      } else if (kind == UrbanLayerKind::Transportation) {
        if (brunnel == "tunnel") continue;
        bool lit = false;
        bool isCement = false;
        bool noSidewalk = false;
        double w = roadWidthM(cls, lit, isCement, noSidewalk);
        if (w > 0.0) {
          int rFlags = (lit ? 1 : 0) | (isCement ? 2 : 0) | (noSidewalk ? 4 : 0);
          op = 5; p0 = (float)w; p1 = (float)rFlags;
        } else if (iequalsAscii(cls, "track") || isUnpavedSurface(surface)) {
          // 비포장 농로·임도(track/unpaved) → zoneGrid 코드 8 로 스탬핑
          op = 8; p0 = iequalsAscii(cls, "track") ? 11.0f : 9.0f;
        } else {
          continue;
        }
      } else if (kind == UrbanLayerKind::Water) {
        op = 3;
      } else if (kind == UrbanLayerKind::Waterway) {
        if (brunnel == "tunnel" || brunnel == "culvert") continue;
        op = 6; p0 = (float)waterwayHalfM(cls);
      } else if (kind == UrbanLayerKind::Aeroway) {
        bool isRunway = iequalsAscii(cls, "runway");
        bool isTaxiway = iequalsAscii(cls, "taxiway");
        bool isApron = iequalsAscii(cls, "apron");
        if (fType == 3) {
          op = 4;
          p0 = isRunway ? 1.0f : (isTaxiway || isApron) ? 2.0f : 0.0f;
        } else {
          double rM = isRunway ? 22.5 : (isTaxiway ? 9.0 : 0.0);
          if (rM <= 0.0) continue;
          op = 7; p0 = (float)rM; p1 = isRunway ? 1.0f : 0.0f;
        }
      }
      if (op < 0) continue;

      decodeGeometryRings(geomInts, rings);
      if (rings.empty()) continue;

      if (isPoly && op == 3) {
        for (const auto& r : ringsWithHoles(rings)) {
          pushRingCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, r);
        }
      } else if (isPoly) {
        pushOuterRingsCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, rings);
      } else {
        for (const auto& line : rings) {
          pushRingCmd(out, op, p0, p1, tx, ty, z, extent, centerLat, centerLon, mPerDegLat, mPerDegLon, line);
        }
      }
    }
  }
}

} // namespace mvt
} // namespace bake
