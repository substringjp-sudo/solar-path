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

  6) 하이브리드 빌드 (OSM 도로·수계·공원 + GIS건물통합정보 SHP 건물 교체 + z14/z15 소형 건물 보존):
     python3 tools/geo/build-kr-osm-pmtiles.py --pbf --download-pbf --region seoul \
       --building-shp-dir ~/Downloads/gis_bldg_shp --preserve-small-buildings \
       --out dist/web/geo --base-url /geo
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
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
    "jp-kanto": (138.40, 34.80, 140.90, 36.60),
    "jp-kansai": (134.80, 34.10, 136.30, 35.40),
    "jp-kyushu": (129.40, 31.10, 132.10, 34.00),
    "jp-chubu": (136.00, 34.50, 139.20, 37.60),
    "jp-hokkaido": (139.30, 41.30, 145.90, 45.60),
    "jp-tohoku": (139.50, 36.80, 142.10, 41.60),
    "jp-chugoku": (130.80, 33.70, 134.50, 35.70),
    "jp-shikoku": (132.00, 32.70, 134.80, 34.60),
    "jp-okinawa": (123.60, 24.00, 128.40, 27.10),
    "hk": (113.80, 22.14, 114.45, 22.58),
    "tw": (119.90, 21.85, 122.05, 25.35),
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
    "track": "track",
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

AEROWAY_POLY_CLASSES = {"runway", "taxiway", "apron", "aerodrome", "helipad"}
AEROWAY_LINE_CLASSES = {"runway", "taxiway"}
WATERWAY_CLASSES = {"river", "canal", "stream", "drain", "ditch"}
LANDCOVER_CLASSES = {
    "wood", "forest", "grass", "grassland", "meadow", "farmland", "paddy",
    "orchard", "vineyard", "allotments", "farmyard",
    "sand", "beach", "dune", "shingle", "mud", "bare_rock", "cliff", "scree",
    "heath", "scrub", "wetland",
}
PARK_CLASSES = {"park", "garden", "nature_reserve", "recreation_ground", "playground", "golf_course"}
SPORTS_PITCH_CLASSES = {"pitch", "track", "stadium"}
LANDUSE_CLASSES = {
    "residential", "commercial", "industrial", "retail", "institutional",
    "education", "school", "university", "hospital", "cemetery", "military",
    "construction", "brownfield", "quarry", "railway", "harbour", "port",
    "garages", "greenhouse_horticulture",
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
KR_HEIGHT_MAX_M = 600.0
# 이 높이 이상에서 한 층이 이보다 높으면 입력 오타(소수점 빠짐 등)로 본다
KR_TYPO_MIN_HEIGHT_M = 30.0
KR_TYPO_M_PER_FLOOR = 10.0
# 층수가 적어도 실제로 높을 수 있는 용도(AL_D010 A9): 첨탑 · 큰 홀 · 굴뚝 · 탑
KR_TALL_SINGLE_VOLUME_USES = {
    "종교시설", "문화및집회시설", "운동시설", "관광휴게시설",
    "발전시설", "방송통신시설", "분뇨.쓰레기처리시설",
}


def is_building_part_tags(tags: Dict[str, Any]) -> bool:
    bp = str(tags.get("building:part") or "").strip().lower()
    return bool(bp) and bp != "no"


def extract_overture_primary_name(names_val: Any) -> Optional[str]:
    if isinstance(names_val, dict):
        p = names_val.get("primary")
        if isinstance(p, str) and p.strip():
            return p.strip()
    elif isinstance(names_val, str) and names_val.strip().startswith("{"):
        try:
            parsed = json.loads(names_val)
            if isinstance(parsed, dict) and isinstance(parsed.get("primary"), str) and parsed["primary"].strip():
                return parsed["primary"].strip()
        except Exception:
            pass
    return None


def is_implausible_kr_height(h: float, tags: Dict[str, Any]) -> bool:
    """A16(높이)이 A26(지상층수)에 견줘 말이 안 되는지. 층수가 없으면 600m 초과만 거른다."""
    if h > KR_HEIGHT_MAX_M:
        return True
    floors = parse_float(tags.get("A26"))
    if not floors or floors <= 0 or h < KR_TYPO_MIN_HEIGHT_M:
        return False
    if str(tags.get("A9") or "").strip() in KR_TALL_SINGLE_VOLUME_USES:
        return False
    return h / floors > KR_TYPO_M_PER_FLOOR


def normalize_building_props(tags: Dict[str, Any]) -> Dict[str, Any]:
    h = (
        parse_float(tags.get("render_height"))
        or parse_float(tags.get("height"))
        or parse_float(tags.get("building:height"))
        # 한국 GIS건물통합정보 / 도로명주소
        or parse_float(tags.get("A16"))
        or parse_float(tags.get("HEIT"))
        or parse_float(tags.get("BLD_HGT"))
        or parse_float(tags.get("BULD_HGT"))
        or parse_float(tags.get("HEIGHT"))
        # 일본 MLIT PLATEAU (CityGML / MVT / GeoJSON)
        or parse_float(tags.get("bldg:measuredHeight"))
        or parse_float(tags.get("measuredHeight"))
        or parse_float(tags.get("measured_height"))
        or parse_float(tags.get("高さ"))
        # 홍콩 CSDI / LandsD iB1000
        or parse_float(tags.get("BUILDINGHEIGHT"))
        or parse_float(tags.get("BLDG_HGT"))
        or parse_float(tags.get("MAXHEIGHT"))
        # 대만 NLSC / TGOS 3D 건물
        or parse_float(tags.get("BUILD_H"))
        or parse_float(tags.get("BLDG_H"))
        or parse_float(tags.get("B_HEIGHT"))
        or parse_float(tags.get("高度"))
        or parse_float(tags.get("建物高度"))
        or parse_float(tags.get("屋頂高度"))
    )
    # 홍콩 iB1000 (TOPHEIGHT - BASEHEIGHT, mPD 표고 차) 및 대만 표고 차 지원
    if h is None or h <= 0:
        for top_k, base_k in (("TOPHEIGHT", "BASEHEIGHT"), ("TOP_ELEV", "BASE_ELEV"), ("ROOF_ELEV", "BASE_ELEV")):
            top_v = parse_float(tags.get(top_k))
            base_v = parse_float(tags.get(base_k))
            if top_v is not None and base_v is not None and top_v > base_v:
                h = top_v - base_v
                break
    # 한국 GIS건물통합정보(AL_D010) A16 입력 오타(9999m, 1층 404m 등)는 지상층수(A26)로 폴백
    if h is not None and parse_float(tags.get("A16")) == h and is_implausible_kr_height(h, tags):
        h = None
    if h is None or h <= 0:
        floors = (
            parse_float(tags.get("building:levels"))
            or parse_float(tags.get("levels"))
            or parse_float(tags.get("num_floors"))  # Overture Maps
            # 한국 (AL_D010 지상층수 = A26; A15는 면적 계열이므로 사용 금지)
            or parse_float(tags.get("GRO_FLO_CO"))
            or parse_float(tags.get("GRND_FLR"))
            or parse_float(tags.get("GRND_FLR_CNT"))
            or parse_float(tags.get("A26"))
            # 일본 PLATEAU
            or parse_float(tags.get("bldg:storeysAboveGround"))
            or parse_float(tags.get("storeysAboveGround"))
            or parse_float(tags.get("storeys_above_ground"))
            or parse_float(tags.get("地上階数"))
            # 홍콩 iB1000
            or parse_float(tags.get("NUM_OF_STOREY"))
            or parse_float(tags.get("NO_OF_STOREY"))
            or parse_float(tags.get("STOREY"))
            or parse_float(tags.get("STOREYS"))
            # 대만 NLSC / TGOS
            or parse_float(tags.get("FLOOR"))
            or parse_float(tags.get("FLOORS"))
            or parse_float(tags.get("FLR"))
            or parse_float(tags.get("BUILD_F"))
            or parse_float(tags.get("樓層"))
            or parse_float(tags.get("樓層數"))
            or parse_float(tags.get("地上層數"))
        )
        if floors and 0 < floors <= 200:
            roof_lv = parse_float(tags.get("roof:levels")) or 0.0
            h = floors * 3.2 + (roof_lv * 2.2 if roof_lv > 0 else 0.0)
        else:
            h = UNTAGGED_SENTINEL_HEIGHT_M
    h = max(2.0, min(900.0, round(h, 1)))
    min_lv = tags.get("building:min_level")
    if min_lv is None:
        min_lv = tags.get("min_floor")
    min_h = (
        parse_float(tags.get("render_min_height"))
        or parse_float(tags.get("min_height"))
        or parse_float(tags.get("building:min_height"))
        or ((parse_float(min_lv) or 0.0) * 3.2 if min_lv is not None else 0.0)
    )
    mm = str(tags.get("man_made") or "").strip().lower()
    raw_cat = (
        tags.get("class")
        or tags.get("subtype")
        or tags.get("building")
        or tags.get("building:part")
        or tags.get("USABILITY")
        or tags.get("A9")
        or tags.get("bldg:usage")
        or tags.get("usage")
        or tags.get("用途")
        or tags.get("BUILDINGSTRUCTURETYPE")
        or tags.get("BLDG_TYPE")
        or tags.get("USE_TYPE")
        or tags.get("BUILD_USE")
    )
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
    roof_shape = str(tags.get("roof:shape") or tags.get("roof_shape") or "").strip().lower()
    if roof_shape:
        props["roof:shape"] = roof_shape
    roof_height = parse_float(tags.get("roof:height")) or parse_float(tags.get("roof_height"))
    if roof_height is not None and roof_height > 0:
        props["roof:height"] = round(roof_height, 1)
    roof_orient = str(tags.get("roof:orientation") or tags.get("roof_orientation") or "").strip().lower()
    if roof_orient in ("across", "along"):
        props["roof:orientation"] = roof_orient
    raw_rdir = tags.get("roof:direction") or tags.get("roof_direction")
    if raw_rdir is not None:
        rdir_s = str(raw_rdir).strip().upper()
        cardinal_deg = {
            "N": 0.0, "NNE": 22.5, "NE": 45.0, "ENE": 67.5,
            "E": 90.0, "ESE": 112.5, "SE": 135.0, "SSE": 157.5,
            "S": 180.0, "SSW": 202.5, "SW": 225.0, "WSW": 247.5,
            "W": 270.0, "WNW": 292.5, "NW": 315.0, "NNW": 337.5,
        }
        rdir_val = cardinal_deg.get(rdir_s)
        if rdir_val is None:
            rdir_val = parse_float(rdir_s.replace("°", ""))
        if rdir_val is not None and math.isfinite(rdir_val):
            props["roof:direction"] = round(rdir_val % 360.0, 1)
    bname = (
        tags.get("name")
        or extract_overture_primary_name(tags.get("names"))
        or tags.get("BULD_NM")
        or tags.get("BLD_NM")
        or tags.get("BULD_NM_DC")
        or tags.get("BD_NM")
        or tags.get("gml:name")
        or tags.get("建物名")
        or tags.get("ENGLISHBUILDINGNAME")
        or tags.get("CHINESEBUILDINGNAME")
        or tags.get("ENG_NAME")
        or tags.get("CHI_NAME")
        or tags.get("BUILDINGNAME")
        or tags.get("BLDG_NAME")
        or tags.get("BUILD_NAME")
        or tags.get("BNAME")
        or tags.get("建物名稱")
    )
    if bname is not None and str(bname).strip():
        props["name"] = str(bname).strip()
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
        if hw.endswith("_link"):
            props["ramp"] = 1
        br_val = str(tags.get("bridge") or "").strip().lower()
        tn_val = str(tags.get("tunnel") or "").strip().lower()
        cv_val = str(tags.get("covered") or "").strip().lower()
        if br_val in ("yes", "true", "1", "viaduct", "cantilever", "trestle"):
            props["brunnel"] = "bridge"
        elif tn_val in ("yes", "true", "1", "building_passage", "avalanche_protector") or cv_val in ("yes", "true", "1"):
            props["brunnel"] = "tunnel"
        layer_raw = str(tags.get("layer") or "").strip().split(";")[0]
        if layer_raw:
            try:
                layer_num = int(round(float(layer_raw)))
                if layer_num != 0:
                    props["layer"] = max(-5, min(5, layer_num))
            except ValueError:
                pass
        oneway_raw = str(tags.get("oneway") or "").strip().lower()
        if oneway_raw in ("yes", "true", "1"):
            props["oneway"] = 1
        elif oneway_raw == "-1":
            props["oneway"] = -1
        lanes_raw = parse_float(str(tags.get("lanes") or "").split(";")[0])
        if lanes_raw is not None and 1 <= lanes_raw <= 16:
            props["lanes"] = int(round(lanes_raw))
        width_raw = parse_float(str(tags.get("width") or "").split(";")[0])
        if width_raw is not None and 2.0 <= width_raw <= 60.0:
            props["width"] = round(width_raw, 1)
        surface_raw = str(tags.get("surface") or "").strip().lower()
        if surface_raw:
            props["surface"] = surface_raw
        if tags.get("name"):
            props["name"] = str(tags["name"])
        return "transportation", props

    # 2-b) transportation (지상·고가 철도 — 지하·터널·복개 구간 제외)
    rw = str(tags.get("railway") or "").strip().lower()
    if is_line and rw in ("rail", "subway", "light_rail", "monorail", "tram", "narrow_gauge"):
        tunnel_v = str(tags.get("tunnel") or "").strip().lower()
        covered_v = str(tags.get("covered") or "").strip().lower()
        loc_v = str(tags.get("location") or "").strip().lower()
        layer_raw = str(tags.get("layer") or "").strip().split(";")[0]
        try:
            layer_num = float(layer_raw) if layer_raw else 0.0
        except ValueError:
            layer_num = 0.0
        if (
            tunnel_v in ("yes", "true", "1", "building_passage", "avalanche_protector")
            or covered_v in ("yes", "true", "1")
            or loc_v == "underground"
            or layer_num < 0
        ):
            return None
        props = {"class": "rail", "subclass": rw}
        bridge_v = str(tags.get("bridge") or "").strip().lower()
        if bridge_v in ("yes", "true", "1", "viaduct", "cantilever", "trestle") or layer_num > 0:
            props["brunnel"] = "bridge"
            if layer_num > 0:
                props["layer"] = int(round(layer_num))
        if tags.get("service"):
            props["service"] = str(tags["service"])
        if tags.get("name"):
            props["name"] = str(tags["name"])
        return "transportation", props

    # 2-c) aeroway (활주로·유도로·계류장·공항부지)
    aeroway = str(tags.get("aeroway") or "").strip().lower()
    if is_poly and aeroway in AEROWAY_POLY_CLASSES:
        return "aeroway", {"class": aeroway}
    if is_line and aeroway in AEROWAY_LINE_CLASSES:
        return "aeroway", {"class": aeroway}

    # 3) water / waterway (수계)
    natural = str(tags.get("natural") or "").strip().lower()
    waterway = str(tags.get("waterway") or "").strip().lower()
    water = str(tags.get("water") or "").strip().lower()
    landuse = str(tags.get("landuse") or "").strip().lower()
    leisure = str(tags.get("leisure") or "").strip().lower()
    amenity = str(tags.get("amenity") or "").strip().lower()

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

    # 4) park / landcover / landuse (노상주차장·운동장·비닐하우스·논·갯벌·암반 포함)
    if is_poly:
        if amenity == "parking":
            parking_type = str(tags.get("parking") or "").strip().lower()
            if parking_type not in ("underground", "multi-storey", "rooftop"):
                return "landuse", {"class": "parking"}
        if leisure in SPORTS_PITCH_CLASSES:
            return "landuse", {"class": leisure}
        if leisure in PARK_CLASSES or tags.get("boundary") == "national_park":
            cls = leisure if leisure in PARK_CLASSES else "park"
            return "park", {"class": cls}
        if landuse == "farmland" and str(tags.get("crop") or "").strip().lower() == "rice":
            return "landcover", {"class": "paddy"}
        if landuse == "salt_pond":
            return "landcover", {"class": "wetland"}
        if natural in LANDCOVER_CLASSES:
            return "landcover", {"class": natural}
        if landuse in LANDCOVER_CLASSES:
            return "landcover", {"class": landuse}
        if landuse in LANDUSE_CLASSES:
            return "landuse", {"class": landuse}

    return None


# ─────────────────────────── Overpass API Extractor ───────────────────────────

def build_overpass_query(
    south: float,
    west: float,
    north: float,
    east: float,
    include_buildings: bool = True,
    include_building_parts: bool = False,
) -> str:
    b = f"{south:.5f},{west:.5f},{north:.5f},{east:.5f}"
    if include_buildings:
        bldg_part = (
            f'way["building"]({b});'
            f'relation["building"]({b});'
            f'way["building:part"]({b});'
            f'relation["building:part"]({b});'
            f'way["man_made"~"^(tower|chimney|lighthouse)$"]({b});'
        )
    elif include_building_parts:
        bldg_part = (
            f'way["building:part"]({b});'
            f'relation["building:part"]({b});'
        )
    else:
        bldg_part = ""
    return (
        f"[out:json][timeout:90];("
        f"{bldg_part}"
        f'way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street|service|track)$"]({b});'
        f'way["aeroway"~"^(runway|taxiway|apron|aerodrome|helipad)$"]({b});'
        f'relation["aeroway"="aerodrome"]({b});'
        f'way["amenity"="parking"]({b});'
        f'relation["amenity"="parking"]({b});'
        f'way["natural"="water"]({b});'
        f'relation["natural"="water"]({b});'
        f'way["waterway"~"^(river|canal|stream|drain|ditch|riverbank)$"]({b});'
        f'way["leisure"~"^(park|garden|nature_reserve|recreation_ground|golf_course|pitch|track|stadium)$"]({b});'
        f'relation["leisure"~"^(park|garden|nature_reserve|golf_course|stadium)$"]({b});'
        f'way["natural"~"^(wood|grass|grassland|sand|beach|dune|shingle|mud|bare_rock|cliff|scree|heath|scrub|wetland)$"]({b});'
        f'relation["natural"~"^(wood|grassland|sand|beach|mud|bare_rock|heath|scrub|wetland)$"]({b});'
        f'way["landuse"~"^(forest|grass|meadow|farmland|paddy|orchard|vineyard|allotments|farmyard|greenhouse_horticulture|quarry|brownfield|construction|railway|harbour|port|garages|institutional|education|school|university|hospital|military|salt_pond|residential|commercial|industrial|retail|reservoir|recreation_ground)$"]({b});'
        f'relation["landuse"~"^(forest|farmland|paddy|orchard|greenhouse_horticulture|quarry|railway|harbour|port|institutional|military|salt_pond|residential|commercial|industrial|reservoir)$"]({b});'
        f");out body geom;"
    )


def fetch_overpass_chunk(
    south: float,
    west: float,
    north: float,
    east: float,
    cache_dir: Path,
    include_buildings: bool = True,
    include_building_parts: bool = False,
) -> Dict[str, Any]:
    prefix = "ov" if include_buildings else ("ov_parts" if include_building_parts else "ov_nobldg")
    key = f"{prefix}_{south:.4f}_{west:.4f}_{north:.4f}_{east:.4f}.json"
    cache_path = cache_dir / key
    if cache_path.exists() and cache_path.stat().st_size > 16:
        return json.loads(cache_path.read_text(encoding="utf-8"))

    query = build_overpass_query(
        south,
        west,
        north,
        east,
        include_buildings=include_buildings,
        include_building_parts=include_building_parts,
    )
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
        "aeroway": [],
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
            # 도로·철도·waterway는 라인 우선, 건물·수면·공원·토지·노상주차장·공항면은 폴리곤
            aw = str(tags.get("aeroway") or "").lower()
            wants_line = (
                bool(tags.get("highway"))
                or bool(tags.get("railway"))
                or (str(tags.get("waterway") or "").lower() in WATERWAY_CLASSES)
                or (aw in AEROWAY_LINE_CLASSES and not is_closed)
            )
            if is_closed and not wants_line:
                geom = {"type": "Polygon", "coordinates": [coords]}
            elif not wants_line and (
                tags.get("building") or tags.get("natural") == "water" or tags.get("leisure")
                or tags.get("landuse") or tags.get("amenity") == "parking" or aw in AEROWAY_POLY_CLASSES
            ):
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


HIDE_3D_MIN_COVERAGE = 0.55


def ring_area_deg2(ring: Sequence[Sequence[float]]) -> float:
    """폴리곤 외곽 링의 평면 면적(도^2, 비율 비교용이므로 cos(lat) 상쇄됨)을 구합니다."""
    n = len(ring)
    if n < 3:
        return 0.0
    acc = 0.0
    j = n - 1
    for i in range(n):
        acc += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
        j = i
    return abs(acc) * 0.5


def apply_hide_3d_to_buildings(
    raw_building_path: Path,
    final_building_path: Path,
    min_coverage: float = HIDE_3D_MIN_COVERAGE,
) -> Tuple[int, int]:
    """building:part가 외곽 면적의 min_coverage(기본 55%) 이상을 덮는 경우에만 hide_3d=true를 부여합니다."""
    GRID_SCALE = 500.0
    part_grid: Dict[Tuple[int, int], List[Tuple[float, float, float]]] = {}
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
            area = ring_area_deg2(ring)
            key = (int(math.floor(cx * GRID_SCALE)), int(math.floor(cy * GRID_SCALE)))
            part_grid.setdefault(key, []).append((cx, cy, area))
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
                parent_area = ring_area_deg2(ring)
                if parent_area > 0.0:
                    min_x = min(pt[0] for pt in ring)
                    max_x = max(pt[0] for pt in ring)
                    min_y = min(pt[1] for pt in ring)
                    max_y = max(pt[1] for pt in ring)
                    gx0 = int(math.floor(min_x * GRID_SCALE))
                    gx1 = int(math.floor(max_x * GRID_SCALE))
                    gy0 = int(math.floor(min_y * GRID_SCALE))
                    gy1 = int(math.floor(max_y * GRID_SCALE))
                    covered_area = 0.0
                    target_area = parent_area * min_coverage
                    for gx in range(gx0, gx1 + 1):
                        for gy in range(gy0, gy1 + 1):
                            pts = part_grid.get((gx, gy))
                            if not pts:
                                continue
                            for px, py, parea in pts:
                                if min_x <= px <= max_x and min_y <= py <= max_y and point_in_ring(px, py, ring):
                                    covered_area += parea
                                    if covered_area >= target_area:
                                        break
                            if covered_area >= target_area:
                                break
                        if covered_area >= target_area:
                            break
                    if covered_area >= target_area:
                        props["hide_3d"] = True
                        hide_count += 1
            dst.write(json.dumps(feat, ensure_ascii=False) + "\n")

    return part_count, hide_count


PolygonGrid = Dict[Tuple[int, int], List[Tuple[float, float, float, float, List[List[float]]]]]
BUILDING_GRID_SCALE = 500.0


def ring_centroid(ring: Sequence[Sequence[float]]) -> Tuple[float, float]:
    sx = 0.0
    sy = 0.0
    for pt in ring:
        sx += pt[0]
        sy += pt[1]
    n = max(1, len(ring))
    return sx / n, sy / n


def build_polygon_grid(geojsonl_path: Path, grid_scale: float = BUILDING_GRID_SCALE) -> PolygonGrid:
    grid: PolygonGrid = {}
    if not geojsonl_path.exists():
        return grid
    with open(geojsonl_path, "r", encoding="utf-8") as f:
        for line in f:
            try:
                feat = json.loads(line)
            except json.JSONDecodeError:
                continue
            ring = outer_ring_of_geom(feat.get("geometry") or {})
            if not ring:
                continue
            min_x = min(pt[0] for pt in ring)
            max_x = max(pt[0] for pt in ring)
            min_y = min(pt[1] for pt in ring)
            max_y = max(pt[1] for pt in ring)
            entry = (min_x, min_y, max_x, max_y, ring)
            gx0 = int(math.floor(min_x * grid_scale))
            gx1 = int(math.floor(max_x * grid_scale))
            gy0 = int(math.floor(min_y * grid_scale))
            gy1 = int(math.floor(max_y * grid_scale))
            for gx in range(gx0, gx1 + 1):
                for gy in range(gy0, gy1 + 1):
                    grid.setdefault((gx, gy), []).append(entry)
    return grid


def point_in_polygon_grid(
    px: float,
    py: float,
    grid: PolygonGrid,
    grid_scale: float = BUILDING_GRID_SCALE,
) -> bool:
    key = (int(math.floor(px * grid_scale)), int(math.floor(py * grid_scale)))
    candidates = grid.get(key)
    if not candidates:
        return False
    for min_x, min_y, max_x, max_y, ring in candidates:
        if min_x <= px <= max_x and min_y <= py <= max_y and point_in_ring(px, py, ring):
            return True
    return False


# 지도에 건물로도 그려진 다리 주탑(명석해협대교 등) 자리. 주탑은 도로 타일이 다리 모양대로 세우므로 상자 건물은 뺍니다.
BRIDGE_TOWERS: List[List[List[float]]] = []


def is_bridge_tower(tags: Dict[str, Any]) -> bool:
    return "bridge" in str(tags.get("tower:type") or "").lower() or str(tags.get("bridge:support") or "").lower() == "pylon"


def drop_bridge_towers(path: Path) -> int:
    """건물 자료(Overture 등)에 태그 없이 든 같은 주탑도 자리로 찾아 뺌"""
    if not BRIDGE_TOWERS:
        return 0
    boxes = [(min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r)) for r in BRIDGE_TOWERS]
    tmp, n = path.with_suffix(".towers"), 0
    with open(path, encoding="utf-8") as src, open(tmp, "w", encoding="utf-8") as dst:
        for line in src:
            ring = outer_ring_of_geom(json.loads(line).get("geometry") or {})
            if ring:
                x, y = (min(p[0] for p in ring) + max(p[0] for p in ring)) / 2, (min(p[1] for p in ring) + max(p[1] for p in ring)) / 2
                area = ring_area_deg2(ring)
                if any(b[0] <= x <= b[2] and b[1] <= y <= b[3] and area <= 3 * ring_area_deg2(r) for b, r in zip(boxes, BRIDGE_TOWERS)):
                    n += 1
                    continue
            dst.write(line)
    tmp.replace(path)
    return n


def stream_geojsonseq_to_layers(
    geojsonseq_path: Path,
    layer_files: Dict[str, Any],
    counts: Dict[str, int],
    bbox_acc: List[float],
    skip_layers: Optional[set] = None,
    only_building_parts: bool = False,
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
            if is_bridge_tower(props):
                if ring := outer_ring_of_geom(geom):
                    BRIDGE_TOWERS.append(ring)
                continue
            classified = classify_osm_feature(props, geom["type"])
            if not classified:
                continue
            lname, norm_props = classified
            if lname == "building" and only_building_parts:
                if not norm_props.get("_is_part"):
                    continue
            elif skip_layers and lname in skip_layers:
                continue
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
    include_buildings: bool = True,
    include_building_parts: bool = False,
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
    bldg_mode = "on" if include_buildings else ("parts-only" if include_building_parts else "off")
    print(f"[pbf] osmium 태그 필터링 중 (buildings={bldg_mode}): {src_pbf}")
    filter_exprs = []
    if include_buildings:
        filter_exprs.extend([
            "w/building", "r/building",
            "w/building:part", "r/building:part",
            "w/man_made=tower", "r/man_made=tower", "w/man_made=chimney", "w/man_made=lighthouse",
        ])
    elif include_building_parts:
        filter_exprs.extend([
            "w/building:part", "r/building:part",
        ])
    filter_exprs.extend([
        "wr/tower:type=*ridge*", "wr/bridge:support=pylon",
        "w/highway",
        "w/railway=rail,subway,light_rail,monorail,tram,narrow_gauge",
        "w/aeroway", "r/aeroway",
        "w/amenity=parking", "r/amenity=parking",
        "w/natural=water,wood,grass,grassland,sand,beach,dune,shingle,mud,bare_rock,cliff,scree,heath,scrub,wetland",
        "r/natural=water,wood,grassland,sand,beach,mud,bare_rock,heath,scrub,wetland",
        "w/waterway",
        "w/leisure", "r/leisure", "w/landuse", "r/landuse",
    ])
    subprocess.run(
        [osmium, "tags-filter", "--overwrite", str(src_pbf), *filter_exprs, "-o", str(filtered_pbf)],
        check=True,
    )
    print("[pbf] GeoJSONSeq 변환 중...")
    subprocess.run(
        [osmium, "export", "--overwrite", "-f", "geojsonseq", str(filtered_pbf), "-o", str(seq_path)],
        check=True,
    )
    print("[pbf] ForeScape 레이어 정규화 중...")
    only_parts = (not include_buildings) and include_building_parts
    skip_layers = None if (include_buildings or include_building_parts) else {"building"}
    stream_geojsonseq_to_layers(
        seq_path,
        layer_files,
        counts,
        bbox_acc,
        skip_layers=skip_layers,
        only_building_parts=only_parts,
    )


VECTOR_FILE_EXTS = {".shp", ".gpkg", ".fgb", ".geojson", ".json", ".gml", ".parquet", ".geojsonl", ".ndjson"}
PRESET_SHP_ENCODINGS = {
    "kr": "CP949",
    "jp": "CP932",
    "tw": "CP950",
    "hk": "UTF-8",
    "overture": "UTF-8",
}

# 한국 시·도별 여유 경계(bbox) — 지역별 ZIP이 한 폴더에 모여 있을 때 대상 권역 밖 ZIP 압축 해제를 건너뛰기 위함
KR_SIDO_BBOXES: Dict[str, Tuple[float, float, float, float]] = {
    "11": (126.70, 37.38, 127.25, 37.75),  # 서울
    "26": (128.70, 34.85, 129.38, 35.45),  # 부산
    "27": (128.30, 35.58, 128.85, 36.25),  # 대구
    "28": (124.55, 37.05, 126.85, 37.90),  # 인천
    "29": (126.60, 35.00, 127.08, 35.32),  # 광주
    "30": (127.20, 36.15, 127.60, 36.55),  # 대전
    "31": (128.95, 35.30, 129.52, 35.78),  # 울산
    "36": (127.08, 36.38, 127.45, 36.78),  # 세종
    "41": (126.35, 36.85, 127.90, 38.35),  # 경기
    "42": (127.05, 37.00, 129.40, 38.65),  # 강원(구 코드)
    "51": (127.05, 37.00, 129.40, 38.65),  # 강원특별자치도
    "43": (127.25, 36.00, 128.68, 37.30),  # 충북
    "44": (125.90, 35.95, 127.42, 37.10),  # 충남
    "45": (126.30, 35.25, 127.95, 36.20),  # 전북(구 코드)
    "52": (126.30, 35.25, 127.95, 36.20),  # 전북특별자치도
    "46": (125.00, 33.85, 127.95, 35.55),  # 전남
    "47": (127.75, 35.55, 130.98, 37.58),  # 경북
    "48": (127.55, 34.50, 129.28, 35.95),  # 경남
    "50": (126.10, 33.10, 127.02, 33.62),  # 제주
}
KR_SIDO_NAME_TO_CODE: List[Tuple[str, str]] = [
    ("서울", "11"), ("부산", "26"), ("대구", "27"), ("인천", "28"),
    ("광주", "29"), ("대전", "30"), ("울산", "31"), ("세종", "36"),
    ("경기", "41"), ("강원", "51"), ("충북", "43"), ("충청북", "43"),
    ("충남", "44"), ("충청남", "44"), ("전북", "52"), ("전라북", "52"),
    ("전남", "46"), ("전라남", "46"), ("경북", "47"), ("경상북", "47"),
    ("경남", "48"), ("경상남", "48"), ("제주", "50"),
]


def bboxes_intersect(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def detect_kr_sido_code(name: str) -> Optional[str]:
    for kw, code in KR_SIDO_NAME_TO_CODE:
        if kw in name:
            return code
    # V-World: AL_D010_11_20250101.zip / 도로명주소: F_FAC_BUILDING_11_... / 시군구 5자리(11680 등)
    for pat in (
        r"(?:D010|BUILDING|BULD|BLDG|SPBD)[_-](\d{2})(?:\d{3})?(?:[_.-]|$)",
        r"(?:^|[_-])(\d{2})[_-]\d{6,8}(?:[_.-]|$)",
    ):
        m = re.search(pat, name, re.IGNORECASE)
        if m and m.group(1) in KR_SIDO_BBOXES:
            return m.group(1)
    return None


def should_skip_for_clip_bbox(path: Path, clip_bbox: Optional[Tuple[float, float, float, float]]) -> bool:
    if clip_bbox is None:
        return False
    code = detect_kr_sido_code(path.stem)
    if not code:
        return False
    return not bboxes_intersect(KR_SIDO_BBOXES[code], clip_bbox)


@dataclass(frozen=True)
class VectorSource:
    ogr_path: str
    display_name: str
    stem: str
    ext: str
    has_cpg: bool = False
    local_path: Optional[Path] = None
    zip_path: Optional[Path] = None
    zip_member: Optional[str] = None


def decode_zip_member_name(info: zipfile.ZipInfo) -> str:
    raw_name = info.filename
    if info.flag_bits & 0x800:
        return raw_name
    try:
        return raw_name.encode("cp437").decode("cp949")
    except Exception:
        return raw_name


def inspect_zip_vector_sources(
    zip_path: Path,
    clip_bbox: Optional[Tuple[float, float, float, float]] = None,
) -> List[VectorSource]:
    """디스크에 압축을 풀지 않고 GDAL /vsizip/ 가상 경로로 ZIP 내부 벡터 파일을 직접 인덱싱합니다."""
    resolved_zip = zip_path.resolve()
    found: List[VectorSource] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        cpg_keys = set()
        for info in infos:
            norm_raw = info.filename.replace("\\", "/").lstrip("/")
            if norm_raw.lower().endswith(".cpg"):
                cpg_keys.add(norm_raw[:-4].lower())

        for info in infos:
            raw_norm = info.filename.replace("\\", "/").lstrip("/")
            decoded_norm = decode_zip_member_name(info).replace("\\", "/").lstrip("/")
            parts = [p for p in Path(decoded_norm).parts if p not in ("", ".", "..")]
            if not parts or any(p == "__MACOSX" or p.startswith(".") for p in parts):
                continue
            member_p = Path(*parts)
            ext = member_p.suffix.lower()
            if ext not in VECTOR_FILE_EXTS:
                continue
            if any(parent.suffix.lower() == ".gdb" for parent in member_p.parents):
                continue
            if should_skip_for_clip_bbox(member_p, clip_bbox):
                continue
            has_cpg = (raw_norm[:-len(ext)].lower() in cpg_keys) if ext == ".shp" else False
            found.append(VectorSource(
                ogr_path=f"/vsizip/{resolved_zip}/{raw_norm}",
                display_name=f"{zip_path.name}::{member_p.name}",
                stem=member_p.stem,
                ext=ext,
                has_cpg=has_cpg,
                zip_path=resolved_zip,
                zip_member=info.filename,
            ))
    return found


def _collect_unpacked_vectors(root: Path) -> List[Path]:
    if root.is_file():
        return [root] if root.suffix.lower() in VECTOR_FILE_EXTS else []
    if root.is_dir() and root.suffix.lower() == ".gdb":
        return [root]
    found: List[Path] = []
    for p in sorted(root.rglob("*")):
        if p.name.startswith(".") or "__MACOSX" in p.parts:
            continue
        if p.is_dir() and p.suffix.lower() == ".gdb":
            found.append(p)
        elif p.is_file() and p.suffix.lower() in VECTOR_FILE_EXTS:
            # .gdb 내부 파일은 상위 .gdb 단위로 읽으므로 건너뜀
            if any(parent.suffix.lower() == ".gdb" for parent in p.parents):
                continue
            found.append(p)
    return found


def _path_to_vector_source(p: Path) -> VectorSource:
    ext = p.suffix.lower()
    has_cpg = (p.with_suffix(".cpg").exists() or p.with_suffix(".CPG").exists()) if ext == ".shp" else False
    return VectorSource(
        ogr_path=str(p),
        display_name=p.name,
        stem=p.stem,
        ext=ext,
        has_cpg=has_cpg,
        local_path=p,
    )


def discover_vector_sources(
    root: Path,
    zip_cache_dir: Optional[Path] = None,
    clip_bbox: Optional[Tuple[float, float, float, float]] = None,
) -> List[VectorSource]:
    del zip_cache_dir  # /vsizip/ 직접 스트리밍으로 디스크 압축 해제 캐시 미사용
    if root.is_file():
        if root.suffix.lower() == ".zip":
            return inspect_zip_vector_sources(root, clip_bbox=clip_bbox)
        return [_path_to_vector_source(root)]
    if root.is_dir() and root.suffix.lower() == ".gdb":
        return [_path_to_vector_source(root)]

    found: List[VectorSource] = []
    for p in _collect_unpacked_vectors(root):
        if not should_skip_for_clip_bbox(p, clip_bbox):
            found.append(_path_to_vector_source(p))

    zips = [
        p for p in sorted(root.rglob("*.zip"))
        if p.is_file() and not p.name.startswith(".") and "__MACOSX" not in p.parts
    ]
    if zips:
        skipped_zips = 0
        used_zips = 0
        for zp in zips:
            if should_skip_for_clip_bbox(zp, clip_bbox):
                skipped_zips += 1
                continue
            zip_sources = inspect_zip_vector_sources(zp, clip_bbox=clip_bbox)
            if zip_sources:
                found.extend(zip_sources)
                used_zips += 1
        print(f"[zip] 압축 해제 없이 /vsizip/ 직접 스트리밍 (사용: {used_zips}개, 권역 밖 건너뜀: {skipped_zips}개)")

    return found


def infer_source_preset(region: Optional[str], explicit: str) -> str:
    if explicit and explicit != "auto":
        return explicit
    if not region:
        return "auto"
    if region.startswith("jp"):
        return "jp"
    if region == "hk":
        return "hk"
    if region == "tw":
        return "tw"
    if region.startswith("kr") or region in ("seoul", "seoul-central", "gangnam", "busan-central", "jeju-city"):
        return "kr"
    return "auto"


def resolve_shp_encoding(src: VectorSource, shp_encoding: str, source_preset: str) -> Optional[str]:
    if src.ext != ".shp":
        return None
    if shp_encoding and shp_encoding != "auto":
        return shp_encoding
    if src.has_cpg:
        return None
    if source_preset in PRESET_SHP_ENCODINGS:
        return PRESET_SHP_ENCODINGS[source_preset]
    stem_lower = src.stem.lower()
    if any(k in stem_lower for k in ("d010", "spbd", "buld", "bldg_kr")) or "건물" in src.stem:
        return "CP949"
    return None


def geom_intersects_bbox(geom: Dict[str, Any], clip_bbox: Tuple[float, float, float, float]) -> bool:
    ring = outer_ring_of_geom(geom)
    if not ring:
        return True
    min_x = min(pt[0] for pt in ring)
    max_x = max(pt[0] for pt in ring)
    min_y = min(pt[1] for pt in ring)
    max_y = max(pt[1] for pt in ring)
    return not (max_x < clip_bbox[0] or min_x > clip_bbox[2] or max_y < clip_bbox[1] or min_y > clip_bbox[3])


@contextmanager
def open_vector_source_lines(
    src: VectorSource,
    ogr2ogr: Optional[str],
    clip_bbox: Optional[Tuple[float, float, float, float]],
    shp_encoding: str,
    source_preset: str,
) -> Iterable[str]:
    """중간 GeoJSONSeq 파일을 디스크에 쓰지 않고 ogr2ogr /vsistdout/ 파이프로 한 줄씩 스트리밍합니다."""
    if src.ext in (".geojsonl", ".ndjson"):
        if src.zip_path is not None and src.zip_member is not None:
            with zipfile.ZipFile(src.zip_path, "r") as zf:
                with zf.open(src.zip_member, "r") as raw_f:
                    yield io.TextIOWrapper(raw_f, encoding="utf-8", errors="replace")
        else:
            with open(src.local_path or Path(src.ogr_path), "r", encoding="utf-8") as f:
                yield f
        return

    assert ogr2ogr is not None
    cmd = [ogr2ogr, "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326"]
    if clip_bbox is not None:
        cmd.extend([
            "-spat", str(clip_bbox[0]), str(clip_bbox[1]), str(clip_bbox[2]), str(clip_bbox[3]),
            "-spat_srs", "EPSG:4326",
        ])
    cmd.extend(["/vsistdout/", src.ogr_path])

    env = os.environ.copy()
    enc = resolve_shp_encoding(src, shp_encoding, source_preset)
    if enc:
        env["SHAPE_ENCODING"] = enc

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=None, env=env)
    assert proc.stdout is not None
    stream = io.TextIOWrapper(proc.stdout, encoding="utf-8", errors="replace")
    exc_occurred = False
    try:
        yield stream
    except BaseException:
        exc_occurred = True
        proc.terminate()
        raise
    finally:
        stream.close()
        ret = proc.wait()
        if not exc_occurred and ret != 0:
            raise subprocess.CalledProcessError(ret, cmd)


def extract_from_shp_dir(
    shp_dir: Path,
    tmp_dir: Path,
    layer_files: Dict[str, Any],
    counts: Dict[str, int],
    bbox_acc: List[float],
    clip_bbox: Optional[Tuple[float, float, float, float]] = None,
    only_layers: Optional[set] = None,
    shp_encoding: str = "auto",
    source_preset: str = "auto",
    existing_building_grid: Optional[PolygonGrid] = None,
    zip_cache_dir: Optional[Path] = None,
) -> Tuple[int, int]:
    del tmp_dir  # /vsistdout/ 파이프 스트리밍으로 중간 임시 파일 미생성
    sources = discover_vector_sources(shp_dir, zip_cache_dir=zip_cache_dir, clip_bbox=clip_bbox)
    if not sources:
        raise RuntimeError(f"벡터 데이터 파일(.zip/.shp/.gpkg/.fgb/.geojson/.gml/.parquet/.gdb)을 찾지 못했습니다: {shp_dir}")

    needs_ogr = any(s.ext not in (".geojsonl", ".ndjson") for s in sources)
    ogr2ogr = shutil.which("ogr2ogr") if needs_ogr else None
    if needs_ogr and not ogr2ogr:
        raise RuntimeError("SHP/GPKG/FGB/GeoJSON/GML/Parquet 변환에는 GDAL(ogr2ogr)이 필요합니다. 터미널에서 먼저 실행하세요: brew install gdal")

    building_only = only_layers == {"building"}
    added = 0
    skipped_dup = 0

    for idx, src in enumerate(sources):
        ext = src.ext
        if ext in (".geojsonl", ".ndjson"):
            print(f"[vec] NDJSON 스트리밍 읽기 ({idx + 1}/{len(sources)}): {src.display_name}")
        else:
            print(f"[vec] WGS84 스트리밍 변환 중 ({idx + 1}/{len(sources)}): {src.display_name}")

        stem_lower = src.stem.lower()
        with open_vector_source_lines(src, ogr2ogr, clip_bbox, shp_encoding, source_preset) as f:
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
                if ext in (".geojsonl", ".ndjson") and clip_bbox is not None and not geom_intersects_bbox(geom, clip_bbox):
                    continue
                props = dict(feat.get("properties") or {})
                is_overture_part = (
                    str(props.get("type") or "").strip().lower() == "building_part"
                    or "building_part" in stem_lower
                    or bool(props.get("building_id"))
                )
                if building_only:
                    if geom["type"] not in ("Polygon", "MultiPolygon"):
                        continue
                    if is_overture_part and not props.get("building:part"):
                        props["building:part"] = "yes"
                    elif not props.get("building"):
                        props["building"] = "yes"
                else:
                    if is_overture_part and not props.get("building:part"):
                        props["building:part"] = "yes"
                    elif not props.get("building") and (
                        "bldg" in stem_lower or "buld" in stem_lower or "building" in stem_lower
                        or "d010" in stem_lower or "spbd" in stem_lower or "ib1000" in stem_lower
                        or "건물" in src.stem or "建物" in src.stem
                    ):
                        props["building"] = "yes"
                    elif not props.get("highway") and ("road" in stem_lower or "도로" in src.stem):
                        props["highway"] = str(props.get("ROAD_RANK") or "secondary")
                    elif not props.get("waterway") and not props.get("natural") and ("water" in stem_lower or "river" in stem_lower or "수계" in src.stem or "하천" in src.stem):
                        if geom["type"] in ("Polygon", "MultiPolygon"):
                            props["natural"] = "water"
                        else:
                            props["waterway"] = "river"
                classified = classify_osm_feature(props, geom["type"])
                if not classified:
                    continue
                lname, norm_props = classified
                if only_layers and lname not in only_layers:
                    continue
                if lname == "building" and existing_building_grid is not None:
                    ring = outer_ring_of_geom(geom)
                    if ring:
                        cx, cy = ring_centroid(ring)
                        if point_in_polygon_grid(cx, cy, existing_building_grid):
                            skipped_dup += 1
                            continue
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
                added += 1

    return added, skipped_dup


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

    parser = argparse.ArgumentParser(description="ForeScape 도로·수계·공원·건물 통합 MVT PMTiles 빌더 (KR/JP/HK/TW/Overture)")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--overpass", action="store_true", help="Overpass API로 OSM 실제 건물·도로·수계·공원 자동 추출 (추가 도구 불필요)")
    mode.add_argument("--pbf", nargs="?", const="__DOWNLOAD__", help="로컬 .osm.pbf 경로 (경로 생략 또는 --download-pbf 시 Geofabrik 한국 PBF 자동 다운로드)")
    mode.add_argument("--shp-dir", type=str, help="공공 공간정보 벡터 폴더/파일 일괄 변환 (.shp/.gpkg/.fgb/.geojson/.gml/.parquet/.gdb, ogr2ogr 필요)")
    mode.add_argument("--self-test", action="store_true", help="오프라인 내장 Overpass 샘플로 전체 파이프라인 검증")

    parser.add_argument(
        "--building-data-dir", "--building-shp-dir",
        dest="building_data_dir",
        type=str,
        default=None,
        help="하이브리드 모드: OSM 도로·수계·공원은 유지하고 building 레이어만 공공/Overture 건물 벡터 폴더·파일(.shp/.gpkg/.fgb/.geojson/.gml/.parquet/.gdb)로 교체·보강",
    )
    parser.add_argument("--building-merge-mode", choices=("replace", "supplement"), default="replace", help="--building-data-dir 병합 방식: replace(완전 교체, 기본) 또는 supplement(기존 OSM 건물에 없는 건물만 추가)")
    parser.add_argument("--no-osm-parts", action="store_true", help="하이브리드 replace 모드에서도 OSM building:part 자동 보존을 끕니다 (Overture 프리셋은 기본 비활성)")
    parser.add_argument("--source-preset", choices=("auto", "kr", "jp", "hk", "tw", "overture"), default="auto", help="건물 데이터 소스 권역 프리셋 (SHP 기본 인코딩·속성 매핑: kr=CP949, jp=CP932, tw=CP950, hk/overture=UTF-8)")
    parser.add_argument("--shp-encoding", type=str, default="auto", help="SHP DBF 문자 인코딩 (기본 auto: .cpg 없을 때 --source-preset에 맞춰 자동 적용)")
    parser.add_argument("--preserve-small-buildings", action="store_true", help="z14/z15 소형 저층 건물 탈락 방지 프리셋 (--no-tiny-polygon-reduction, --no-feature-limit, 타일 용량 상한 3MB)")
    parser.add_argument("--max-tile-bytes", type=int, default=None, help="tippecanoe 타일당 최대 바이트 (기본 1000000, --preserve-small-buildings 시 3000000)")
    parser.add_argument("--no-tile-size-limit", action="store_true", help="tippecanoe 타일 용량 제한/밀집 탈락 완전 해제 (고밀도 도심 소형 건물 100%% 보존용)")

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

    if args.shp_dir and args.building_data_dir:
        print("ERROR: --shp-dir와 --building-data-dir(--building-shp-dir)는 함께 사용할 수 없습니다.", file=sys.stderr)
        return 1

    tippecanoe = shutil.which("tippecanoe")
    if not tippecanoe:
        print("ERROR: tippecanoe가 필요합니다. (macOS: brew install tippecanoe)", file=sys.stderr)
        return 1

    layer_names = ("building", "transportation", "aeroway", "water", "waterway", "park", "landuse", "landcover")
    counts: Dict[str, int] = {k: 0 for k in layer_names}
    bbox_acc = [180.0, 90.0, -180.0, -90.0]
    source_preset = infer_source_preset(args.region, args.source_preset)
    hybrid_replace = bool(args.building_data_dir) and args.building_merge_mode == "replace"
    hybrid_supplement = bool(args.building_data_dir) and args.building_merge_mode == "supplement"
    # AL_D010 등 자체 building:part가 없는 공공 데이터로 교체할 때 OSM building:part를 함께 보존 (Overture는 자체 building_part 포함)
    keep_osm_parts = hybrid_replace and (source_preset != "overture") and (not args.no_osm_parts)
    clip_bbox: Optional[Tuple[float, float, float, float]] = None
    if args.bbox:
        clip_bbox = parse_bbox(args.bbox)
    elif args.region and args.region != "kr":
        clip_bbox = REGION_PRESETS[args.region]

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
                    if hybrid_replace and lname == "building":
                        if not keep_osm_parts:
                            continue
                        feats = [ft for ft in feats if (ft.get("properties") or {}).get("_is_part")]
                    for feat in feats:
                        layer_files[lname].write(json.dumps(feat, ensure_ascii=False) + "\n")
                        counts[lname] += 1
                bbox_acc = [126.950, 37.515, 127.002, 37.576]
            elif args.overpass:
                bbox = parse_bbox(args.bbox) if args.bbox else REGION_PRESETS[args.region or "seoul-central"]
                clip_bbox = bbox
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
                        data = fetch_overpass_chunk(
                            s,
                            w,
                            n,
                            e,
                            cache_dir,
                            include_buildings=not hybrid_replace,
                            include_building_parts=keep_osm_parts,
                        )
                        grouped = overpass_elements_to_features(data.get("elements") or [], seen)
                        for lname, feats in grouped.items():
                            if hybrid_replace and lname == "building":
                                if not keep_osm_parts:
                                    continue
                                feats = [ft for ft in feats if (ft.get("properties") or {}).get("_is_part")]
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
                extract_from_pbf(
                    pbf_path,
                    tmp_dir,
                    layer_files,
                    counts,
                    bbox_acc,
                    clip_bbox=clip_bbox,
                    include_buildings=not hybrid_replace,
                    include_building_parts=keep_osm_parts,
                )
            else:
                extract_from_shp_dir(
                    Path(args.shp_dir),
                    tmp_dir,
                    layer_files,
                    counts,
                    bbox_acc,
                    clip_bbox=clip_bbox,
                    shp_encoding=args.shp_encoding,
                    source_preset=source_preset,
                    zip_cache_dir=Path(args.cache_dir) / "building-zips",
                )

            if args.building_data_dir:
                existing_grid: Optional[PolygonGrid] = None
                if hybrid_supplement and counts["building"] > 0:
                    layer_files["building"].flush()
                    print(f"[hybrid] 기존 OSM 건물 {counts['building']}개 공간 인덱스 생성 중...")
                    existing_grid = build_polygon_grid(layer_paths["building"])
                added_vec, skipped_vec = extract_from_shp_dir(
                    Path(args.building_data_dir),
                    tmp_dir,
                    layer_files,
                    counts,
                    bbox_acc,
                    clip_bbox=clip_bbox,
                    only_layers={"building"},
                    shp_encoding=args.shp_encoding,
                    source_preset=source_preset,
                    existing_building_grid=existing_grid,
                    zip_cache_dir=Path(args.cache_dir) / "building-zips",
                )
                print(
                    f"[hybrid] 건물 데이터 병합 완료 (preset={source_preset}, mode={args.building_merge_mode}): "
                    f"추가={added_vec}, OSM 중복 스킵={skipped_vec}, 총 building={counts['building']}"
                )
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
            if n := drop_bridge_towers(final_building):
                print(f"[build-kr-osm] 다리 주탑을 그린 건물 {n}채 뺌")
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
        ]
        if args.preserve_small_buildings:
            tipp_cmd.extend(["--no-tiny-polygon-reduction", "--no-feature-limit"])
        if args.no_tile_size_limit:
            tipp_cmd.append("--no-tile-size-limit")
        else:
            max_tile_bytes = args.max_tile_bytes if args.max_tile_bytes is not None else (
                3000000 if args.preserve_small_buildings else 1000000
            )
            tipp_cmd.extend([
                f"--maximum-tile-bytes={max_tile_bytes}",
                "--drop-densest-as-needed",
                "--extend-zooms-if-still-dropping",
            ])
        tipp_cmd.extend(["-o", str(pmtiles_path)])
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
