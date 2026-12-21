#!/usr/bin/env bash
set -euo pipefail

# 한국 통합 벡터(건물 + 도로 + 수계 + 공원/토지피복) GeoJSON(또는 --demo 샘플)을
# ForeScape MVT 호환 단일 PMTiles + manifest.json 병합으로 변환합니다.
#
# 사용법 (간편 위치 인자):
#   bash tools/geo/build-kr-sample-pmtiles.sh --demo [출력폴더] [베이스URL]
#   bash tools/geo/build-kr-sample-pmtiles.sh buildings.geojson [출력폴더] [베이스URL]
#
# 사용법 (멀티 레이어 플래그):
#   bash tools/geo/build-kr-sample-pmtiles.sh \
#     --buildings seoul_buildings.geojson \
#     --roads seoul_roads.geojson \
#     --water seoul_water.geojson \
#     --park seoul_parks.geojson \
#     --landuse seoul_landuse.geojson \
#     --out dist/web/geo --base-url .

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v tippecanoe >/dev/null 2>&1; then
  echo "ERROR: tippecanoe가 필요합니다. (macOS: brew install tippecanoe)" >&2
  exit 1
fi

DEMO_MODE=0
BUILDINGS_IN=""
ROADS_IN=""
WATER_IN=""
PARK_IN=""
LANDUSE_IN=""
OUT_DIR=""
BASE_URL=""
VERSION="${GEO_VERSION:-v1}"
LAYER_ID="${GEO_LAYER_ID:-kr-buildings}"
MIN_ZOOM="${GEO_MIN_ZOOM:-12}"
MAX_ZOOM="${GEO_MAX_ZOOM:-14}"

if [[ $# -eq 0 ]]; then
  DEMO_MODE=1
elif [[ "${1:-}" == "--demo" ]]; then
  DEMO_MODE=1
  OUT_DIR="${2:-/tmp/forescape-geo-out}"
  BASE_URL="${3:-.}"
elif [[ "${1:-}" != --* ]]; then
  BUILDINGS_IN="$1"
  OUT_DIR="${2:-/tmp/forescape-geo-out}"
  BASE_URL="${3:-.}"
else
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --demo) DEMO_MODE=1; shift ;;
      --buildings) BUILDINGS_IN="$2"; shift 2 ;;
      --roads) ROADS_IN="$2"; shift 2 ;;
      --water) WATER_IN="$2"; shift 2 ;;
      --park) PARK_IN="$2"; shift 2 ;;
      --landuse) LANDUSE_IN="$2"; shift 2 ;;
      --out) OUT_DIR="$2"; shift 2 ;;
      --base-url) BASE_URL="$2"; shift 2 ;;
      --version) VERSION="$2"; shift 2 ;;
      --layer-id) LAYER_ID="$2"; shift 2 ;;
      --min-zoom) MIN_ZOOM="$2"; shift 2 ;;
      --max-zoom) MAX_ZOOM="$2"; shift 2 ;;
      *) echo "ERROR: 알 수 없는 옵션: $1" >&2; exit 1 ;;
    esac
  done
fi

OUT_DIR="${OUT_DIR:-/tmp/forescape-geo-out}"
BASE_URL="${BASE_URL:-.}"
PM_NAME="${GEO_FILENAME:-kr_buildings_${VERSION}.pmtiles}"

mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d /tmp/kr_vector_norm_XXXXXX)"
trap 'rm -rf "$TMP_DIR"' EXIT

python3 - \
  "$DEMO_MODE" "$BUILDINGS_IN" "$ROADS_IN" "$WATER_IN" "$PARK_IN" "$LANDUSE_IN" \
  "$TMP_DIR" "$OUT_DIR/manifest.json" "$BASE_URL" "$PM_NAME" "$VERSION" "$LAYER_ID" "$MIN_ZOOM" "$MAX_ZOOM" <<'PYEOF'
import datetime, json, math, os, sys

(
    demo_flag, bld_in, road_in, water_in, park_in, landuse_in,
    tmp_dir, manifest_path, base_url, pm_name, version, layer_id, min_zoom_s, max_zoom_s
) = sys.argv[1:15]

demo_mode = demo_flag == "1"
min_zoom = int(min_zoom_s)
max_zoom = int(max_zoom_s)

def parse_float(val):
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else None
    try:
        s = str(val).strip().replace('m', '').replace('M', '')
        v = float(s)
        return v if math.isfinite(v) else None
    except Exception:
        return None

def make_rect(lon, lat, w_m, d_m):
    dlat = (d_m / 2.0) / 111320.0
    dlon = (w_m / 2.0) / (111320.0 * math.cos(math.radians(lat)))
    return [[
        [lon - dlon, lat - dlat],
        [lon + dlon, lat - dlat],
        [lon + dlon, lat + dlat],
        [lon - dlon, lat + dlat],
        [lon - dlon, lat - dlat],
    ]]

def load_features(path):
    if not path:
        return []
    with open(path, "r", encoding="utf-8") as f:
        gj = json.load(f)
    return gj.get("features", [])

layers = {
    "building": [],
    "transportation": [],
    "water": [],
    "waterway": [],
    "park": [],
    "landuse": [],
    "landcover": [],
}

min_lon, min_lat, max_lon, max_lat = 180.0, 90.0, -180.0, -90.0

def scan_coords(coords):
    global min_lon, min_lat, max_lon, max_lat
    if not coords:
        return
    if isinstance(coords[0], (int, float)):
        lon, lat = float(coords[0]), float(coords[1])
        min_lon = min(min_lon, lon); max_lon = max(max_lon, lon)
        min_lat = min(min_lat, lat); max_lat = max(max_lat, lat)
    else:
        for c in coords:
            scan_coords(c)

ROAD_CLASS_MAP = {
    "motorway": "motorway", "motorway_link": "motorway", "고속도로": "motorway",
    "trunk": "trunk", "trunk_link": "trunk", "도시고속도로": "trunk", "자동차전용도로": "trunk",
    "primary": "primary", "primary_link": "primary", "일반국도": "primary", "대로": "primary",
    "secondary": "secondary", "secondary_link": "secondary", "지방도": "secondary", "로": "secondary",
    "tertiary": "tertiary", "tertiary_link": "tertiary", "시군도": "tertiary",
    "residential": "minor", "unclassified": "minor", "living_street": "minor", "길": "minor",
    "service": "service",
}

if demo_mode:
    # 1) 서울 광화문·시청·남산 샘플 건물
    samples = [
        ("서울시청 신청사", 126.9780, 37.5663, 75, 45, 71.0, "public"),
        ("더플라자 호텔", 126.9781, 37.5648, 85, 28, 84.0, "commercial"),
        ("서울파이낸스센터", 126.9784, 37.5683, 60, 55, 136.0, "office"),
        ("교보생명빌딩", 126.9779, 37.5709, 70, 55, 92.0, "office"),
        ("광화문 D타워", 126.9788, 37.5711, 55, 50, 105.0, "office"),
        ("KT 광화문빌딩", 126.9780, 37.5720, 60, 45, 95.0, "office"),
        ("N서울타워", 126.9882, 37.5512, 22, 22, 236.7, "landmark"),
    ]
    for name, lon, lat, wm, dm, h, cat in samples:
        geom = {"type": "Polygon", "coordinates": make_rect(lon, lat, wm, dm)}
        scan_coords(geom["coordinates"])
        layers["building"].append({
            "type": "Feature",
            "properties": {"name": name, "render_height": h, "render_min_height": 0.0, "class": cat},
            "geometry": geom,
        })

    # 2) 서울 주요 간선도로 (transportation)
    demo_roads = [
        ("세종대로", "primary", [[126.9768, 37.5758], [126.9770, 37.5710], [126.9773, 37.5662], [126.9752, 37.5605]]),
        ("을지로", "secondary", [[126.9773, 37.5660], [126.9845, 37.5660], [126.9920, 37.5661]]),
        ("종로", "secondary", [[126.9770, 37.5702], [126.9850, 37.5702], [126.9930, 37.5704]]),
        ("남산소월로", "tertiary", [[126.9795, 37.5565], [126.9855, 37.5528], [126.9920, 37.5505]]),
        ("강변북로", "trunk", [[126.9550, 37.5290], [126.9750, 37.5230], [126.9980, 37.5260]]),
    ]
    for name, cls, coords in demo_roads:
        geom = {"type": "LineString", "coordinates": coords}
        scan_coords(coords)
        layers["transportation"].append({
            "type": "Feature",
            "properties": {"name": name, "class": cls},
            "geometry": geom,
        })

    # 3) 수계 (한강 water 폴리곤 + 청계천 waterway 라인)
    han_river = [[[126.950, 37.524], [126.975, 37.516], [127.002, 37.520], [127.002, 37.527], [126.975, 37.523], [126.950, 37.530], [126.950, 37.524]]]
    scan_coords(han_river)
    layers["water"].append({
        "type": "Feature",
        "properties": {"name": "한강", "class": "river"},
        "geometry": {"type": "Polygon", "coordinates": han_river},
    })
    cheonggye = [[126.9775, 37.5690], [126.9840, 37.5689], [126.9925, 37.5692]]
    scan_coords(cheonggye)
    layers["waterway"].append({
        "type": "Feature",
        "properties": {"name": "청계천", "class": "stream"},
        "geometry": {"type": "LineString", "coordinates": cheonggye},
    })

    # 4) 공원 / 산림 / 토지이용 (park, landcover, landuse)
    namsan_poly = make_rect(126.9882, 37.5512, 1100, 750)
    scan_coords(namsan_poly)
    layers["park"].append({
        "type": "Feature",
        "properties": {"name": "남산공원", "class": "park"},
        "geometry": {"type": "Polygon", "coordinates": namsan_poly},
    })
    layers["landcover"].append({
        "type": "Feature",
        "properties": {"class": "wood"},
        "geometry": {"type": "Polygon", "coordinates": namsan_poly},
    })
    cbd_poly = make_rect(126.9795, 37.5685, 950, 850)
    scan_coords(cbd_poly)
    layers["landuse"].append({
        "type": "Feature",
        "properties": {"class": "commercial"},
        "geometry": {"type": "Polygon", "coordinates": cbd_poly},
    })
else:
    # 건물 정규화
    for feat in load_features(bld_in):
        geom = feat.get("geometry")
        if not geom or geom.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        scan_coords(geom.get("coordinates"))
        p = feat.get("properties") or {}
        h = (
            parse_float(p.get("render_height"))
            or parse_float(p.get("height"))
            or parse_float(p.get("A16"))
            or parse_float(p.get("HEIT"))
            or parse_float(p.get("BLD_HGT"))
        )
        if h is None or h <= 0:
            floors = (
                parse_float(p.get("building:levels"))
                or parse_float(p.get("floors"))
                or parse_float(p.get("GRO_FLO_CO"))
                or parse_float(p.get("GRND_FLR"))
                or parse_float(p.get("A15"))
            )
            h = (floors * 3.2) if (floors and floors > 0) else 10.0
        h = max(3.0, min(900.0, round(h, 1)))
        min_h = parse_float(p.get("render_min_height")) or parse_float(p.get("min_height")) or 0.0
        cat = str(p.get("class") or p.get("building") or p.get("USABILITY") or "building")
        layers["building"].append({
            "type": "Feature",
            "properties": {"render_height": h, "render_min_height": max(0.0, round(min_h, 1)), "class": cat},
            "geometry": geom,
        })

    # 도로 정규화 -> transportation
    for feat in load_features(road_in):
        geom = feat.get("geometry")
        if not geom or geom.get("type") not in ("LineString", "MultiLineString"):
            continue
        scan_coords(geom.get("coordinates"))
        p = feat.get("properties") or {}
        raw_cls = str(p.get("class") or p.get("highway") or p.get("ROAD_RANK") or p.get("KIND") or "minor").strip().lower()
        cls = ROAD_CLASS_MAP.get(raw_cls, "minor")
        props = {"class": cls}
        if p.get("brunnel"):
            props["brunnel"] = str(p["brunnel"])
        elif str(p.get("bridge") or "").lower() in ("yes", "true", "1"):
            props["brunnel"] = "bridge"
        elif str(p.get("tunnel") or "").lower() in ("yes", "true", "1"):
            props["brunnel"] = "tunnel"
        layers["transportation"].append({"type": "Feature", "properties": props, "geometry": geom})

    # 수계 정규화 -> water(Polygon) / waterway(LineString)
    for feat in load_features(water_in):
        geom = feat.get("geometry")
        if not geom:
            continue
        gtype = geom.get("type")
        p = feat.get("properties") or {}
        cls = str(p.get("class") or p.get("water") or p.get("waterway") or "river").strip().lower()
        if gtype in ("Polygon", "MultiPolygon"):
            scan_coords(geom.get("coordinates"))
            layers["water"].append({"type": "Feature", "properties": {"class": cls}, "geometry": geom})
        elif gtype in ("LineString", "MultiLineString"):
            scan_coords(geom.get("coordinates"))
            layers["waterway"].append({"type": "Feature", "properties": {"class": cls}, "geometry": geom})

    # 공원 정규화 -> park
    for feat in load_features(park_in):
        geom = feat.get("geometry")
        if not geom or geom.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        scan_coords(geom.get("coordinates"))
        p = feat.get("properties") or {}
        cls = str(p.get("class") or p.get("leisure") or "park").strip().lower()
        layers["park"].append({"type": "Feature", "properties": {"class": cls}, "geometry": geom})

    # 토지이용/피복 정규화 -> landuse / landcover / park
    for feat in load_features(landuse_in):
        geom = feat.get("geometry")
        if not geom or geom.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        scan_coords(geom.get("coordinates"))
        p = feat.get("properties") or {}
        cls = str(p.get("class") or p.get("landuse") or p.get("natural") or p.get("leisure") or "residential").strip().lower()
        target = "park" if cls in ("park", "garden") else ("landcover" if cls in ("wood", "forest", "grass", "meadow", "farmland", "sand") else "landuse")
        layers[target].append({"type": "Feature", "properties": {"class": cls}, "geometry": geom})

if min_lon > max_lon:
    print("ERROR: 변환할 피처가 없습니다.", file=sys.stderr)
    sys.exit(1)

written_layers = []
for lname, feats in layers.items():
    if not feats:
        continue
    lpath = os.path.join(tmp_dir, f"{lname}.geojson")
    with open(lpath, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f, ensure_ascii=False)
    written_layers.append((lname, lpath, len(feats)))

with open(os.path.join(tmp_dir, "layers.list"), "w", encoding="utf-8") as f:
    for lname, lpath, _ in written_layers:
        f.write(f"{lname}:{lpath}\n")

# manifest.json 병합 (기존 dem / satellite 레이어 유지)
url = f"{base_url.rstrip('/')}/{pm_name}" if base_url != "." else f"./{pm_name}"
pad = 0.005
new_entry = {
    "id": layer_id,
    "kind": "mvt",
    "url": url,
    "bbox": [round(min_lon - pad, 5), round(min_lat - pad, 5), round(max_lon + pad, 5), round(max_lat + pad, 5)],
    "minZoom": min_zoom,
    "maxZoom": max_zoom,
    "version": version,
    "priority": 100,
}

existing_layers = []
if os.path.exists(manifest_path):
    try:
        with open(manifest_path, "r", encoding="utf-8") as f:
            old = json.load(f)
        if isinstance(old.get("layers"), list):
            existing_layers = [l for l in old["layers"] if isinstance(l, dict) and l.get("id") != layer_id]
    except Exception:
        existing_layers = []

existing_layers.append(new_entry)
manifest = {
    "schemaVersion": 1,
    "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "layers": existing_layers,
}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
    f.write("\n")

summary = ", ".join(f"{lname}={cnt}" for lname, _, cnt in written_layers)
print(f"[build-kr-vector] 정규화 완료: {summary} | bbox={new_entry['bbox']}")
PYEOF

TIPP_ARGS=()
while IFS= read -r spec; do
  [[ -n "$spec" ]] && TIPP_ARGS+=("-L" "$spec")
done < "$TMP_DIR/layers.list"

tippecanoe \
  --force \
  -Z"$MIN_ZOOM" -z"$MAX_ZOOM" \
  --drop-densest-as-needed \
  --extend-zooms-if-still-dropping \
  "${TIPP_ARGS[@]}" \
  -o "$OUT_DIR/$PM_NAME"

echo "[build-kr-vector] 완료:"
echo "  - PMTiles:  $OUT_DIR/$PM_NAME"
echo "  - Manifest: $OUT_DIR/manifest.json"
