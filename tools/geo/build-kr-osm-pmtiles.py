#!/usr/bin/env python3
"""
build-kr-osm-pmtiles.py — 한국 실제 도로·수계·공원·토지피복·건물 자동 추출 → ForeScape 통합 MVT PMTiles 빌더

추가 GIS 도구 설치 없이 Python 3 표준 라이브러리 + tippecanoe만으로 동작하는 `--overpass` 모드와,
전국 단위 고속 변환용 `--pbf` (Geofabrik South Korea OSM PBF, `osmium` 필요) 및
국토정보 SHP 일괄 변환용 `--shp-dir` (`ogr2ogr` 필요) 모드를 모두 지원합니다.

생성된 `.pmtiles`는 ForeScape `mvtTiles.ts`의 7개 레이어
(`building`, `transportation`, `water`, `waterway`, `park`, `landuse`, `landcover`) 스키마에 맞춰
정규화되며, 출력 폴더의 `manifest.json`에 기존 `kr-dem`/`kr-sat` 레이어를 유지한 채 병합됩니다.

사용 예시:
  1) 오프라인 셀프 테스트 (내장 Overpass 샘플 JSON → PMTiles + manifest 검증):
     python3 tools/geo/build-kr-osm-pmtiles.py --self-test --out /tmp/forescape-osm-test

  2) 서울 도심(광화문·시청·명동·남산·청계천) 실제 OSM 데이터 자동 추출 (추가 설치 불필요):
     python3 tools/geo/build-kr-osm-pmtiles.py --overpass --region seoul-central --out dist/web/geo --base-url /geo

  3) 서울 전역 또는 원하는 구역 실제 OSM 자동 분할 추출 (캐시 지원, 중단 후 재실행 가능):
     python3 tools/geo/build-kr-osm-pmtiles.py --overpass --region seoul --out dist/web/geo --base-url /geo

  4) 한국 전역 Geofabrik OSM PBF 고속 변환 (`brew install osmium-tool` 필요):
     python3 tools/geo/build-kr-osm-pmtiles.py --pbf --download-pbf --out dist/web/geo --base-url /geo

  5) 국토정보 SHP 폴더 일괄 변환 (`brew install gdal` 필요):
     python3 tools/geo/build-kr-osm-pmtiles.py --shp-dir ~/Downloads/kr_shp --out dist/web/geo --base-url /geo
"""
from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

# 권역 프리셋: (minLon, minLat, maxLon, maxLat)
REGION_PRESETS: Dict[str, Tuple[float, float, float, float]] = {
    "seoul-central": (126.960, 37.545, 127.010, 37.582),
    "gangnam": (127.015, 37.485, 127.075, 37.530),
    "seoul": (126.764, 37.428, 127.184, 37.701),
    "busan-central": (129.020, 35.090, 129.170, 35.190),
    "jeju-city": (126.450, 33.460, 126.580, 33.530),
    "kr": (124.50, 33.05, 131.05, 38.65),
}

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

GEOFABRIK_KR_PBF_URL = "https://download.geofabrik.de/asia/south-korea-latest.osm.pbf"

ROAD_CLASS_MAP: Dict[str, str] = {
    "motorway": "motorway",
    "motorway_link": "motorway",
    "trunk": "trunk",
    "trunk_link": "trunk",
    "primary": "primary",
    "primary_link": "primary",
    "secondary": "secondary",
    "secondary_link": "secondary",
    "tertiary": "tertiary",
    "tertiary_link": "tertiary",
    "residential": "minor",
    "unclassified": "minor",
    "living_street": "minor",
    "road": "minor",
    "service": "service",
    # 국토정보 도로 등급 매핑
    "고속도로": "motorway",
    "도시고속도로": "trunk",
    "자동차전용도로": "trunk",
    "일반국도": "primary",
    "대로": "primary",
    "지방도": "secondary",
    "로": "secondary",
    "시군도": "tertiary",
    "길": "minor",
}

WATERWAY_CLASSES = {"river", "canal", "stream", "drain", "ditch"}
LANDCOVER_CLASSES = {"wood", "forest", "grass", "meadow", "farmland", "sand", "heath", "scrub", "wetland"}
PARK_CLASSES = {"park", "garden", "nature_reserve", "recreation_ground", "playground"}
LANDUSE_CLASSES = {
    "residential", "commercial", "industrial", "retail", "institutional",
    "education", "school", "university", "hospital", "cemetery", "military", "construction",
}


def parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else None
    try:
        s = str(val).strip().lower().replace("m", "").replace(" ", "")
        if not s:
            return None
        v = float(s)
        return v if math.isfinite(v) else None
    except Exception:
        return None


def parse_bbox(raw: str) -> Tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in raw.split(",")]
    if len(parts) != 4:
        raise ValueError("bbox must be 'minLon,minLat,maxLon,maxLat'")
    return parts[0], parts[1], parts[2], parts[3]


def close_ring(coords: List[List[float]]) -> Optional[List[List[float]]]:
    if len(coords) < 3:
        return None
    ring = list(coords)
    if ring[0] != ring[-1]:
        ring.append(ring[0])
    return ring if len(ring) >= 4 else None


UNTAGGED_SENTINEL_HEIGHT_M = 5.0
MAN_MADE_TOWER_TYPES = {"tower", "chimney", "lighthouse"}


def is_building_part_tags(tags: Dict[str, Any]) -> bool:
    bp = str(tags.get("building:part") or "").strip().lower()
    return bool(bp) and bp != "no"


def normalize_building_props(tags: Dict[str, Any]) -> Dict[str, Any]:
    h = (
        parse_float(tags.get("render_height"))
        or parse_float(tags.get("height"))
        or parse_float(tags.get("building:height"))
        or parse_float(tags.get("A16"))
        or parse_float(tags.get("HEIT"))
        or parse_float(tags.get("BLD_HGT"))
    )
    if h is None or h <= 0:
        floors = (
            parse_float(tags.get("building:levels"))
            or parse_float(tags.get("levels"))
            or parse_float(tags.get("GRO_FLO_CO"))
            or parse_float(tags.get("GRND_FLR"))
            or parse_float(tags.get("A15"))
        )
        if floors and floors > 0:
            roof_lv = parse_float(tags.get("roof:levels")) or 0.0
            h = floors * 3.2 + (roof_lv * 2.2 if roof_lv > 0 else 0.0)
        else:
            h = UNTAGGED_SENTINEL_HEIGHT_M
    h = max(2.0, min(900.0, round(h, 1)))
    min_h = (
        parse_float(tags.get("render_min_height"))
        or parse_float(tags.get("min_height"))
        or parse_float(tags.get("building:min_height"))
        or (
            (parse_float(tags.get("building:min_level")) or 0.0) * 3.2
            if tags.get("building:min_level") is not None
            else 0.0
        )
    )
    mm = str(tags.get("man_made") or "").strip().lower()
    raw_cat = tags.get("class") or tags.get("building") or tags.get("building:part") or tags.get("USABILITY")
    if not raw_cat and mm in MAN_MADE_TOWER_TYPES:
        raw_cat = "tower"
    cat = str(raw_cat or "building").strip()
    if cat == "yes":
        cat = "building"
    props: Dict[str, Any] = {
        "render_height": h,
        "render_min_height": max(0.0, round(min_h or 0.0, 1)),
        "class": cat,
    }
    roof_shape = str(tags.get("roof:shape") or "").strip().lower()
    if roof_shape:
        props["roof:shape"] = roof_shape
    roof_height = parse_float(tags.get("roof:height"))
    if roof_height is not None and roof_height > 0:
        props["roof:height"] = round(roof_height, 1)
    roof_orient = str(tags.get("roof:orientation") or "").strip().lower()
    if roof_orient in ("across", "along"):
        props["roof:orientation"] = roof_orient
    if tags.get("name"):
        props["name"] = str(tags["name"])
    return props


def classify_osm_feature(
    tags: Dict[str, Any],
    geom_type: str,
) -> Optional[Tuple[str, Dict[str, Any]]]:
    """OSM 태그와 지오메트리 타입을 ForeScape MVT 7개 레이어 중 하나로 매핑합니다."""
    is_poly = geom_type in ("Polygon", "MultiPolygon")
    is_line = geom_type in ("LineString", "MultiLineString")

    # 1) building / building:part / man_made tower
    b_val = str(tags.get("building") or "").strip().lower()
    has_b = bool(b_val) and b_val != "no"
    has_bp = is_building_part_tags(tags)
    mm = str(tags.get("man_made") or "").strip().lower()
    has_tower = mm in MAN_MADE_TOWER_TYPES
    if is_poly and (has_b or has_bp or has_tower):
        props = normalize_building_props(tags)
        if has_bp:
            props["_is_part"] = True
        return "building", props

    # 2) transportation (도로)
    hw = str(tags.get("highway") or tags.get("ROAD_RANK") or "").strip().lower()
    if is_line and hw in ROAD_CLASS_MAP:
        props: Dict[str, Any] = {"class": ROAD_CLASS_MAP[hw]}
        if str(tags.get("bridge") or "").lower() in ("yes", "true", "1", "viaduct"):
            props["brunnel"] = "bridge"
        elif str(tags.get("tunnel") or "").lower() in ("yes", "true", "1", "building_passage"):
            props["brunnel"] = "tunnel"
        if tags.get("name"):
            props["name"] = str(tags["name"])
        return "transportation", props

    # 3) water / waterway (수계)
    natural = str(tags.get("natural") or "").strip().lower()
    waterway = str(tags.get("waterway") or "").strip().lower()
    water = str(tags.get("water") or "").strip().lower()
    landuse = str(tags.get("landuse") or "").strip().lower()
    leisure = str(tags.get("leisure") or "").strip().lower()

    if is_poly and (natural == "water" or waterway == "riverbank" or water or landuse == "reservoir"):
        cls = water or ("river" if waterway == "riverbank" else ("reservoir" if landuse == "reservoir" else "water"))
        props = {"class": cls}
        if tags.get("name"):
            props["name"] = str(tags["name"])
        return "water", props

    if is_line and waterway in WATERWAY_CLASSES:
        props = {"class": waterway}
        # 복개 · 관로는 물로 칠하지 않습니다(앱 mvtTiles 가 brunnel 을 보고 거름).
        if str(tags.get("tunnel") or "no").lower() != "no" or str(tags.get("covered") or "no").lower() != "no":
            props["brunnel"] = "tunnel"
        if tags.get("name"):
            props["name"] = str(tags["name"])
        return "waterway", props

    # 4) park / landcover / landuse
    if is_poly:
        if leisure in PARK_CLASSES or tags.get("boundary") == "national_park":
            cls = leisure if leisure in PARK_CLASSES else "park"
            return "park", {"class": cls}
        if natural in LANDCOVER_CLASSES:
            return "landcover", {"class": natural}
        if landuse in LANDCOVER_CLASSES:
            return "landcover", {"class": landuse}
        if landuse in LANDUSE_CLASSES:
            return "landuse", {"class": landuse}

    return None


# ─────────────────────────── Overpass API Extractor ───────────────────────────

def build_overpass_query(south: float, west: float, north: float, east: float) -> str:
    b = f"{south:.5f},{west:.5f},{north:.5f},{east:.5f}"
    return (
        f"[out:json][timeout:90];("
        f'way["building"]({b});'
        f'relation["building"]({b});'
        f'way["building:part"]({b});'
        f'relation["building:part"]({b});'
        f'way["man_made"~"^(tower|chimney|lighthouse)$"]({b});'
        f'way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street|service)$"]({b});'
        f'way["natural"="water"]({b});'
        f'relation["natural"="water"]({b});'
        f'way["waterway"~"^(river|canal|stream|drain|ditch|riverbank)$"]({b});'
        f'way["leisure"~"^(park|garden|nature_reserve|recreation_ground)$"]({b});'
        f'relation["leisure"~"^(park|garden|nature_reserve)$"]({b});'
        f'way["natural"~"^(wood|grass|sand|heath|scrub|wetland)$"]({b});'
        f'relation["natural"~"^(wood|wetland)$"]({b});'
        f'way["landuse"~"^(forest|grass|meadow|farmland|residential|commercial|industrial|retail|reservoir|recreation_ground)$"]({b});'
        f'relation["landuse"~"^(forest|residential|commercial|industrial|reservoir)$"]({b});'
        f");out body geom;"
    )


def fetch_overpass_chunk(
    south: float,
    west: float,
    north: float,
    east: float,
    cache_dir: Path,
) -> Dict[str, Any]:
    key = f"ov_{south:.4f}_{west:.4f}_{north:.4f}_{east:.4f}.json"
    cache_path = cache_dir / key
    if cache_path.exists() and cache_path.stat().st_size > 16:
        return json.loads(cache_path.read_text(encoding="utf-8"))

    query = build_overpass_query(south, west, north, east)
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")

    last_err: Optional[Exception] = None
    for endpoint in OVERPASS_ENDPOINTS:
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    endpoint,
                    data=payload,
                    headers={
                        "User-Agent": "ForeScape-OSM-Builder/1.0",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                )
                with urllib.request.urlopen(req, timeout=110) as resp:
                    raw = resp.read().decode("utf-8")
                data = json.loads(raw)
                cache_dir.mkdir(parents=True, exist_ok=True)
                cache_path.write_text(raw, encoding="utf-8")
                return data
            except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
                last_err = e
                wait_s = 2.0 * (attempt + 1)
                print(f"[overpass] 재시도 ({endpoint}, attempt {attempt + 1}/3): {e} — {wait_s:.0f}초 대기")
                time.sleep(wait_s)

    raise RuntimeError(f"Overpass API 요청 실패: {last_err}")


def stitch_way_segments(segments: List[List[List[float]]]) -> List[List[List[float]]]:
    """relation 멤버 way 세그먼트들을 이어 닫힌 폴리곤 링으로 조립합니다."""
    rings: List[List[List[float]]] = []
    pool = [list(seg) for seg in segments if len(seg) >= 2]
    while pool:
        cur = pool.pop(0)
        changed = True
        while changed and cur[0] != cur[-1]:
            changed = False
            for i, seg in enumerate(pool):
                if cur[-1] == seg[0]:
                    cur.extend(seg[1:])
                    pool.pop(i)
                    changed = True
                    break
                if cur[-1] == seg[-1]:
                    cur.extend(list(reversed(seg[:-1])))
                    pool.pop(i)
                    changed = True
                    break
                if cur[0] == seg[-1]:
                    cur = seg[:-1] + cur
                    pool.pop(i)
                    changed = True
                    break
                if cur[0] == seg[0]:
                    cur = list(reversed(seg[1:])) + cur
                    pool.pop(i)
                    changed = True
                    break
        closed = close_ring(cur)
        if closed:
            rings.append(closed)
    return rings


def overpass_elements_to_features(
    elements: Sequence[Dict[str, Any]],
    seen_ids: set,
) -> Dict[str, List[Dict[str, Any]]]:
    out: Dict[str, List[Dict[str, Any]]] = {
        "building": [],
        "transportation": [],
        "water": [],
        "waterway": [],
        "park": [],
        "landuse": [],
        "landcover": [],
    }
    for el in elements:
        etype = el.get("type")
        eid = el.get("id")
        if etype not in ("way", "relation"):
            continue
        uid = f"{etype}/{eid}"
        if uid in seen_ids:
            continue
        tags = el.get("tags") or {}
        if not tags:
            continue

        geom: Optional[Dict[str, Any]] = None
        if etype == "way":
            pts = el.get("geometry") or []
            if len(pts) < 2:
                continue
            coords = [[float(p["lon"]), float(p["lat"])] for p in pts if "lon" in p and "lat" in p]
            if len(coords) < 2:
                continue
            is_closed = len(coords) >= 4 and coords[0] == coords[-1]
            # 도로나 waterway는 라인 우선, 건물·수면·공원·토지는 폴리곤
            wants_line = bool(tags.get("highway")) or (str(tags.get("waterway") or "").lower() in WATERWAY_CLASSES)
            if is_closed and not wants_line:
                geom = {"type": "Polygon", "coordinates": [coords]}
            elif not wants_line and (tags.get("building") or tags.get("natural") == "water" or tags.get("leisure") or tags.get("landuse")):
                ring = close_ring(coords)
                if ring:
                    geom = {"type": "Polygon", "coordinates": [ring]}
            else:
                geom = {"type": "LineString", "coordinates": coords}
        elif etype == "relation":
            members = el.get("members") or []
            outer_segs: List[List[List[float]]] = []
            inner_segs: List[List[List[float]]] = []
            for m in members:
                if m.get("type") != "way" or not m.get("geometry"):
                    continue
                seg = [[float(p["lon"]), float(p["lat"])] for p in m["geometry"] if "lon" in p and "lat" in p]
                if len(seg) < 2:
                    continue
                role = m.get("role") or "outer"
                if role == "inner":
                    inner_segs.append(seg)
                else:
                    outer_segs.append(seg)
            outer_rings = stitch_way_segments(outer_segs)
            if not outer_rings:
                continue
            if len(outer_rings) == 1:
                inner_rings = stitch_way_segments(inner_segs)
                geom = {"type": "Polygon", "coordinates": [outer_rings[0], *inner_rings]}
            else:
                geom = {"type": "MultiPolygon", "coordinates": [[r] for r in outer_rings]}

        if not geom:
            continue
        classified = classify_osm_feature(tags, geom["type"])
        if not classified:
            continue
        layer_name, props = classified
        seen_ids.add(uid)
        out[layer_name].append({"type": "Feature", "properties": props, "geometry": geom})

    return out


# ─────────────────────────── Self-Test Offline Fixture ───────────────────────────

def make_self_test_overpass_payload() -> Dict[str, Any]:
    """오프라인 파이프라인 검증용 Overpass JSON 샘플 (서울 시청·청계천·남산·한강)."""
    return {
        "elements": [
            {
                "type": "way",
                "id": 1001,
                "tags": {"building": "public", "name": "서울시청", "height": "71"},
                "geometry": [
                    {"lat": 37.5661, "lon": 126.9776},
                    {"lat": 37.5661, "lon": 126.9784},
                    {"lat": 37.5665, "lon": 126.9784},
                    {"lat": 37.5665, "lon": 126.9776},
                    {"lat": 37.5661, "lon": 126.9776},
                ],
            },
            {
                "type": "way",
                "id": 1002,
                "tags": {"building": "office", "name": "광화문빌딩", "building:levels": "28"},
                "geometry": [
                    {"lat": 37.5706, "lon": 126.9775},
                    {"lat": 37.5706, "lon": 126.9783},
                    {"lat": 37.5712, "lon": 126.9783},
                    {"lat": 37.5712, "lon": 126.9775},
                    {"lat": 37.5706, "lon": 126.9775},
                ],
            },
            {
                "type": "way",
                "id": 2001,
                "tags": {"highway": "primary", "name": "세종대로"},
                "geometry": [
                    {"lat": 37.5758, "lon": 126.9768},
                    {"lat": 37.5662, "lon": 126.9773},
                    {"lat": 37.5605, "lon": 126.9752},
                ],
            },
            {
                "type": "way",
                "id": 2002,
                "tags": {"highway": "trunk", "name": "한강대교", "bridge": "yes"},
                "geometry": [
                    {"lat": 37.5210, "lon": 126.9590},
                    {"lat": 37.5150, "lon": 126.9595},
                ],
            },
            {
                "type": "way",
                "id": 3001,
                "tags": {"waterway": "stream", "name": "청계천"},
                "geometry": [
                    {"lat": 37.5690, "lon": 126.9775},
                    {"lat": 37.5692, "lon": 126.9925},
                ],
            },
            {
                "type": "relation",
                "id": 3002,
                "tags": {"type": "multipolygon", "natural": "water", "water": "river", "name": "한강"},
                "members": [
                    {
                        "type": "way",
                        "role": "outer",
                        "geometry": [
                            {"lat": 37.524, "lon": 126.950},
                            {"lat": 37.518, "lon": 126.975},
                            {"lat": 37.521, "lon": 127.002},
                        ],
                    },
                    {
                        "type": "way",
                        "role": "outer",
                        "geometry": [
                            {"lat": 37.521, "lon": 127.002},
                            {"lat": 37.527, "lon": 127.002},
                            {"lat": 37.524, "lon": 126.975},
                            {"lat": 37.530, "lon": 126.950},
                            {"lat": 37.524, "lon": 126.950},
                        ],
                    },
                ],
            },
            {
                "type": "way",
                "id": 4001,
                "tags": {"leisure": "park", "name": "남산공원"},
                "geometry": [
                    {"lat": 37.548, "lon": 126.982},
                    {"lat": 37.548, "lon": 126.995},
                    {"lat": 37.555, "lon": 126.995},
                    {"lat": 37.555, "lon": 126.982},
                    {"lat": 37.548, "lon": 126.982},
                ],
            },
            {
                "type": "way",
                "id": 4002,
                "tags": {"natural": "wood"},
                "geometry": [
                    {"lat": 37.549, "lon": 126.984},
                    {"lat": 37.549, "lon": 126.993},
                    {"lat": 37.554, "lon": 126.993},
                    {"lat": 37.554, "lon": 126.984},
                    {"lat": 37.549, "lon": 126.984},
                ],
            },
            {
                "type": "way",
                "id": 4003,
                "tags": {"landuse": "commercial"},
                "geometry": [
                    {"lat": 37.564, "lon": 126.974},
                    {"lat": 37.564, "lon": 126.985},
                    {"lat": 37.573, "lon": 126.985},
                    {"lat": 37.573, "lon": 126.974},
                    {"lat": 37.564, "lon": 126.974},
                ],
            },
        ]
    }


# ─────────────────────────── PBF (osmium) & SHP (ogr2ogr) ───────────────────────────

def outer_ring_of_geom(geom: Dict[str, Any]) -> Optional[List[List[float]]]:
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if not coords:
        return None
    if gtype == "Polygon":
        return coords[0] if coords and len(coords[0]) >= 3 else None
    if gtype == "MultiPolygon":
        return coords[0][0] if coords and coords[0] and len(coords[0][0]) >= 3 else None
    return None


def point_in_ring(px: float, py: float, ring: Sequence[Sequence[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-15) + xi):
            inside = not inside
        j = i
    return inside


def apply_hide_3d_to_buildings(raw_building_path: Path, final_building_path: Path) -> Tuple[int, int]:
    """building:part가 내부에 있는 외곽 building 폴리곤에 OpenMapTiles 규약대로 hide_3d=true를 부여합니다."""
    GRID_SCALE = 500.0
    part_grid: Dict[Tuple[int, int], List[Tuple[float, float]]] = {}
    part_count = 0
    hide_count = 0

    with open(raw_building_path, "r", encoding="utf-8") as f:
        for line in f:
            if '"_is_part"' not in line:
                continue
            try:
                feat = json.loads(line)
            except json.JSONDecodeError:
                continue
            props = feat.get("properties") or {}
            if not props.get("_is_part"):
                continue
            ring = outer_ring_of_geom(feat.get("geometry") or {})
            if not ring:
                continue
            sx = 0.0
            sy = 0.0
            for pt in ring:
                sx += pt[0]
                sy += pt[1]
            cx = sx / len(ring)
            cy = sy / len(ring)
            key = (int(math.floor(cx * GRID_SCALE)), int(math.floor(cy * GRID_SCALE)))
            part_grid.setdefault(key, []).append((cx, cy))
            part_count += 1

    with open(raw_building_path, "r", encoding="utf-8") as src, open(final_building_path, "w", encoding="utf-8") as dst:
        for line in src:
            if part_count == 0:
                dst.write(line)
                continue
            try:
                feat = json.loads(line)
            except json.JSONDecodeError:
                continue
            props = feat.get("properties") or {}
            if props.pop("_is_part", False):
                dst.write(json.dumps(feat, ensure_ascii=False) + "\n")
                continue
            ring = outer_ring_of_geom(feat.get("geometry") or {})
            if ring:
                min_x = min(pt[0] for pt in ring)
                max_x = max(pt[0] for pt in ring)
                min_y = min(pt[1] for pt in ring)
                max_y = max(pt[1] for pt in ring)
                gx0 = int(math.floor(min_x * GRID_SCALE))
                gx1 = int(math.floor(max_x * GRID_SCALE))
                gy0 = int(math.floor(min_y * GRID_SCALE))
                gy1 = int(math.floor(max_y * GRID_SCALE))
                found_part = False
                for gx in range(gx0, gx1 + 1):
                    for gy in range(gy0, gy1 + 1):
                        pts = part_grid.get((gx, gy))
                        if not pts:
                            continue
                        for px, py in pts:
                            if min_x <= px <= max_x and min_y <= py <= max_y and point_in_ring(px, py, ring):
                                found_part = True
                                break
                        if found_part:
                            break
                    if found_part:
                        break
                if found_part:
                    props["hide_3d"] = True
                    hide_count += 1
            dst.write(json.dumps(feat, ensure_ascii=False) + "\n")

    return part_count, hide_count


def stream_geojsonseq_to_layers(
    geojsonseq_path: Path,
    layer_files: Dict[str, Any],
    counts: Dict[str, int],
    bbox_acc: List[float],
) -> None:
    def scan(coords: Any) -> None:
        if not coords:
            return
        if isinstance(coords[0], (int, float)):
            lon, lat = float(coords[0]), float(coords[1])
            bbox_acc[0] = min(bbox_acc[0], lon)
            bbox_acc[1] = min(bbox_acc[1], lat)
            bbox_acc[2] = max(bbox_acc[2], lon)
            bbox_acc[3] = max(bbox_acc[3], lat)
        else:
            for c in coords:
                scan(c)

    with open(geojsonseq_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            try:
                feat = json.loads(line)
            except json.JSONDecodeError:
                continue
            geom = feat.get("geometry")
            if not geom or not geom.get("type"):
                continue
            props = feat.get("properties") or {}
            classified = classify_osm_feature(props, geom["type"])
            if not classified:
                continue
            lname, norm_props = classified
            scan(geom.get("coordinates"))
            layer_files[lname].write(
                json.dumps({"type": "Feature", "properties": norm_props, "geometry": geom}, ensure_ascii=False) + "\n"
            )
            counts[lname] += 1


def extract_from_pbf(
    pbf_path: Path,
    tmp_dir: Path,
    layer_files: Dict[str, Any],
    counts: Dict[str, int],
    bbox_acc: List[float],
    clip_bbox: Optional[Tuple[float, float, float, float]] = None,
) -> None:
    osmium = shutil.which("osmium")
    if not osmium:
        raise RuntimeError("PBF 고속 변환에는 osmium-tool이 필요합니다. 터미널에서 먼저 실행하세요: brew install osmium-tool")

    src_pbf = pbf_path
    if clip_bbox is not None:
        clipped_pbf = tmp_dir / "clipped.osm.pbf"
        bstr = f"{clip_bbox[0]},{clip_bbox[1]},{clip_bbox[2]},{clip_bbox[3]}"
        print(f"[pbf] osmium 권역 자르기 중 ({bstr})...")
        subprocess.run(
            [osmium, "extract", "--overwrite", "-b", bstr, str(pbf_path), "-o", str(clipped_pbf)],
            check=True,
        )
        src_pbf = clipped_pbf

    filtered_pbf = tmp_dir / "filtered.osm.pbf"
    seq_path = tmp_dir / "osm.geojsonseq"
    print(f"[pbf] osmium 태그 필터링 중: {src_pbf}")
    subprocess.run(
        [
            osmium, "tags-filter", "--overwrite", str(src_pbf),
            "w/building", "r/building",
            "w/building:part", "r/building:part",
            "w/man_made=tower", "r/man_made=tower", "w/man_made=chimney", "w/man_made=lighthouse",
            "w/highway",
            "w/natural=water", "r/natural=water", "w/waterway",
            "w/leisure", "r/leisure", "w/landuse", "r/landuse", "w/natural=wood", "r/natural=wood",
            "-o", str(filtered_pbf),
        ],
        check=True,
    )
    print("[pbf] GeoJSONSeq 변환 중...")
    subprocess.run(
        [osmium, "export", "--overwrite", "-f", "geojsonseq", str(filtered_pbf), "-o", str(seq_path)],
        check=True,
    )
    print("[pbf] ForeScape 7개 레이어 정규화 중...")
    stream_geojsonseq_to_layers(seq_path, layer_files, counts, bbox_acc)


def extract_from_shp_dir(
    shp_dir: Path,
    tmp_dir: Path,
    layer_files: Dict[str, Any],
    counts: Dict[str, int],
    bbox_acc: List[float],
) -> None:
    ogr2ogr = shutil.which("ogr2ogr")
    if not ogr2ogr:
        raise RuntimeError("SHP 변환에는 GDAL(ogr2ogr)이 필요합니다. 터미널에서 먼저 실행하세요: brew install gdal")

    shp_files = sorted(shp_dir.rglob("*.shp"))
    if not shp_files:
        raise RuntimeError(f"SHP 파일을 찾지 못했습니다: {shp_dir}")

    for idx, shp in enumerate(shp_files):
        out_seq = tmp_dir / f"shp_{idx}.geojsonseq"
        print(f"[shp] WGS84 변환 중 ({idx + 1}/{len(shp_files)}): {shp.name}")
        subprocess.run(
            [ogr2ogr, "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326", str(out_seq), str(shp)],
            check=True,
        )
        # 파일명 힌트가 건물/도로/수계인 경우 속성이 없더라도 기본 태그 보강
        stem_lower = shp.stem.lower()
        with open(out_seq, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip().lstrip("\x1e")
                if not line:
                    continue
                try:
                    feat = json.loads(line)
                except json.JSONDecodeError:
                    continue
                geom = feat.get("geometry")
                if not geom or not geom.get("type"):
                    continue
                props = dict(feat.get("properties") or {})
                if not props.get("building") and ("bldg" in stem_lower or "buld" in stem_lower or "d010" in stem_lower or "건물" in shp.stem):
                    props["building"] = "yes"
                elif not props.get("highway") and ("road" in stem_lower or "도로" in shp.stem):
                    props["highway"] = str(props.get("ROAD_RANK") or "secondary")
                elif not props.get("waterway") and not props.get("natural") and ("water" in stem_lower or "river" in stem_lower or "수계" in shp.stem or "하천" in shp.stem):
                    if geom["type"] in ("Polygon", "MultiPolygon"):
                        props["natural"] = "water"
                    else:
                        props["waterway"] = "river"
                classified = classify_osm_feature(props, geom["type"])
                if not classified:
                    continue
                lname, norm_props = classified
                # scan bbox
                stack = [geom.get("coordinates")]
                while stack:
                    cur = stack.pop()
                    if not cur:
                        continue
                    if isinstance(cur[0], (int, float)):
                        lon, lat = float(cur[0]), float(cur[1])
                        bbox_acc[0] = min(bbox_acc[0], lon)
                        bbox_acc[1] = min(bbox_acc[1], lat)
                        bbox_acc[2] = max(bbox_acc[2], lon)
                        bbox_acc[3] = max(bbox_acc[3], lat)
                    else:
                        stack.extend(cur)
                layer_files[lname].write(
                    json.dumps({"type": "Feature", "properties": norm_props, "geometry": geom}, ensure_ascii=False) + "\n"
                )
                counts[lname] += 1


# ─────────────────────────── Manifest Merge & Tippecanoe ───────────────────────────

def merge_manifest(manifest_path: Path, layer_entry: Dict[str, Any]) -> None:
    existing_layers: List[Dict[str, Any]] = []
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(old.get("layers"), list):
                existing_layers = [l for l in old["layers"] if isinstance(l, dict) and l.get("id") != layer_entry["id"]]
        except Exception:
            existing_layers = []

    existing_layers.append(layer_entry)
    manifest = {
        "schemaVersion": 1,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "layers": existing_layers,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")

    parser = argparse.ArgumentParser(description="ForeScape 한국 실제 도로·수계·공원·건물 통합 MVT PMTiles 빌더")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--overpass", action="store_true", help="Overpass API로 OSM 실제 건물·도로·수계·공원 자동 추출 (추가 도구 불필요)")
    mode.add_argument("--pbf", nargs="?", const="__DOWNLOAD__", help="로컬 .osm.pbf 경로 (경로 생략 또는 --download-pbf 시 Geofabrik 한국 PBF 자동 다운로드)")
    mode.add_argument("--shp-dir", type=str, help="국토정보 SHP 폴더 일괄 변환 (ogr2ogr 필요)")
    mode.add_argument("--self-test", action="store_true", help="오프라인 내장 Overpass 샘플로 전체 파이프라인 검증")

    parser.add_argument("--download-pbf", action="store_true", help="Geofabrik south-korea-latest.osm.pbf 자동 다운로드")
    parser.add_argument("--region", choices=sorted(REGION_PRESETS.keys()), default=None, help="권역 프리셋 (Overpass 기본 seoul-central, PBF 미지정 시 전국)")
    parser.add_argument("--bbox", type=str, default=None, help="사용자 지정 bbox: minLon,minLat,maxLon,maxLat")
    parser.add_argument("--tile-deg", type=float, default=0.06, help="Overpass 분할 요청 타일 크기(도, 기본 0.06)")
    parser.add_argument("--min-zoom", type=int, default=12, help="최소 줌 (기본 12)")
    parser.add_argument("--max-zoom", type=int, default=14, help="최대 줌 (기본 14)")
    parser.add_argument("--out", type=str, default="dist/web/geo", help="출력 디렉토리 (기본 dist/web/geo)")
    parser.add_argument("--base-url", type=str, default=".", help="manifest.json 내 베이스 URL (예: . 또는 /geo)")
    parser.add_argument("--filename", type=str, default="kr_buildings_v1.pmtiles", help="출력 PMTiles 파일명")
    parser.add_argument("--layer-id", type=str, default="kr-buildings", help="manifest.json 레이어 ID")
    parser.add_argument("--cache-dir", type=str, default=".cache/osm-extract", help="다운로드 캐시 경로")
    parser.add_argument("--priority", type=int, default=100, help="manifest.json 레이어 우선순위 (기본 100)")
    args = parser.parse_args()

    tippecanoe = shutil.which("tippecanoe")
    if not tippecanoe:
        print("ERROR: tippecanoe가 필요합니다. (macOS: brew install tippecanoe)", file=sys.stderr)
        return 1

    layer_names = ("building", "transportation", "water", "waterway", "park", "landuse", "landcover")
    counts: Dict[str, int] = {k: 0 for k in layer_names}
    bbox_acc = [180.0, 90.0, -180.0, -90.0]

    with tempfile.TemporaryDirectory(prefix="kr_osm_mvt_") as tmp_str:
        tmp_dir = Path(tmp_str)
        layer_paths = {k: tmp_dir / f"{k}.geojsonl" for k in layer_names}
        layer_files = {k: open(p, "w", encoding="utf-8") for k, p in layer_paths.items()}
        try:
            if args.self_test:
                payload = make_self_test_overpass_payload()
                seen: set = set()
                grouped = overpass_elements_to_features(payload["elements"], seen)
                for lname, feats in grouped.items():
                    for feat in feats:
                        layer_files[lname].write(json.dumps(feat, ensure_ascii=False) + "\n")
                        counts[lname] += 1
                bbox_acc = [126.950, 37.515, 127.002, 37.576]
            elif args.overpass:
                bbox = parse_bbox(args.bbox) if args.bbox else REGION_PRESETS[args.region or "seoul-central"]
                min_lon, min_lat, max_lon, max_lat = bbox
                step = max(0.02, args.tile_deg)
                nx = max(1, int(math.ceil((max_lon - min_lon) / step)))
                ny = max(1, int(math.ceil((max_lat - min_lat) / step)))
                total = nx * ny
                print(f"[overpass] 권역={list(bbox)}, 분할={nx}x{ny} ({total}청크)")
                cache_dir = Path(args.cache_dir) / "overpass"
                seen = set()
                done = 0
                for iy in range(ny):
                    s = min_lat + iy * step
                    n = min(max_lat, s + step)
                    for ix in range(nx):
                        w = min_lon + ix * step
                        e = min(max_lon, w + step)
                        data = fetch_overpass_chunk(s, w, n, e, cache_dir)
                        grouped = overpass_elements_to_features(data.get("elements") or [], seen)
                        for lname, feats in grouped.items():
                            for feat in feats:
                                layer_files[lname].write(json.dumps(feat, ensure_ascii=False) + "\n")
                                counts[lname] += 1
                        done += 1
                        print(f"[overpass] {done}/{total} 완료 (누적 피처: {sum(counts.values())})")
                        if done < total:
                            time.sleep(0.5)
                bbox_acc = [min_lon, min_lat, max_lon, max_lat]
            elif args.pbf:
                if args.pbf == "__DOWNLOAD__" or args.download_pbf:
                    pbf_cache = Path(args.cache_dir) / "south-korea-latest.osm.pbf"
                    if not pbf_cache.exists() or pbf_cache.stat().st_size < 1024 * 1024:
                        pbf_cache.parent.mkdir(parents=True, exist_ok=True)
                        print(f"[pbf] 다운로드 중: {GEOFABRIK_KR_PBF_URL}")
                        subprocess.run(["curl", "-L", "--fail", "-o", str(pbf_cache), GEOFABRIK_KR_PBF_URL], check=True)
                    pbf_path = pbf_cache
                else:
                    pbf_path = Path(args.pbf)
                clip_bbox: Optional[Tuple[float, float, float, float]] = None
                if args.bbox:
                    clip_bbox = parse_bbox(args.bbox)
                elif args.region and args.region != "kr":
                    clip_bbox = REGION_PRESETS[args.region]
                extract_from_pbf(pbf_path, tmp_dir, layer_files, counts, bbox_acc, clip_bbox=clip_bbox)
            else:
                extract_from_shp_dir(Path(args.shp_dir), tmp_dir, layer_files, counts, bbox_acc)
        finally:
            for f in layer_files.values():
                f.close()

        total_feats = sum(counts.values())
        if total_feats == 0:
            print("[build-kr-osm] 추출된 피처가 없습니다.", file=sys.stderr)
            return 1

        if counts["building"] > 0:
            final_building = tmp_dir / "building_final.geojsonl"
            part_count, hide_count = apply_hide_3d_to_buildings(layer_paths["building"], final_building)
            layer_paths["building"] = final_building
            print(f"[build-kr-osm] 3D 건물 파트 처리 완료: building:part={part_count}, hide_3d 외곽={hide_count}")

        out_dir = Path(args.out)
        out_dir.mkdir(parents=True, exist_ok=True)
        pmtiles_path = out_dir / args.filename

        tipp_cmd = [
            tippecanoe,
            "--force",
            "--read-parallel",
            f"-Z{args.min_zoom}",
            f"-z{args.max_zoom}",
            "--maximum-tile-bytes=1000000",
            "--drop-densest-as-needed",
            "--extend-zooms-if-still-dropping",
            "-o", str(pmtiles_path),
        ]
        for lname in layer_names:
            if counts[lname] > 0:
                tipp_cmd.extend(["-L", f"{lname}:{layer_paths[lname]}"])

        summary = ", ".join(f"{k}={v}" for k, v in counts.items() if v > 0)
        print(f"[build-kr-osm] 정규화 완료: {summary}")
        subprocess.run(tipp_cmd, check=True)

        pad = 0.005
        url = f"{args.base_url.rstrip('/')}/{args.filename}" if args.base_url != "." else f"./{args.filename}"
        manifest_path = out_dir / "manifest.json"
        merge_manifest(
            manifest_path,
            {
                "id": args.layer_id,
                "kind": "mvt",
                "url": url,
                "bbox": [
                    round(bbox_acc[0] - pad, 5),
                    round(bbox_acc[1] - pad, 5),
                    round(bbox_acc[2] + pad, 5),
                    round(bbox_acc[3] + pad, 5),
                ],
                "minZoom": args.min_zoom,
                "maxZoom": args.max_zoom,
                "version": "v1",
                "priority": args.priority,
            },
        )
        size_kb = pmtiles_path.stat().st_size / 1024.0
        print(f"[build-kr-osm] 완료:")
        print(f"  - PMTiles:  {pmtiles_path} ({size_kb:.1f} KB, 총 {total_feats}개 피처)")
        print(f"  - Manifest: {manifest_path}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
