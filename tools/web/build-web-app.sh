#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/dist/web}"

cd "$ROOT_DIR"

GEO_BACKUP=""
if [ -d "$OUT_DIR/geo" ]; then
  GEO_BACKUP="$(mktemp -d /tmp/forescape_geo_preserve_XXXXXX)"
  mv "$OUT_DIR/geo" "$GEO_BACKUP/geo"
fi

rm -rf "$OUT_DIR"

export EXPO_PUBLIC_GEO_MANIFEST_URL="${EXPO_PUBLIC_GEO_MANIFEST_URL:-https://geo.pplaner.com/geo/manifest.json}"
echo "[build-web-app] Exporting Expo web bundle -> $OUT_DIR (geo manifest: $EXPO_PUBLIC_GEO_MANIFEST_URL) ..."
./node_modules/.bin/expo export --platform web --output-dir "$OUT_DIR"

if [ -n "$GEO_BACKUP" ] && [ -d "$GEO_BACKUP/geo" ]; then
  mv "$GEO_BACKUP/geo" "$OUT_DIR/geo"
  rmdir "$GEO_BACKUP" 2>/dev/null || true
  echo "[build-web-app] Preserved existing $OUT_DIR/geo"
fi

# 대기 LUT 정적 에셋(.bin)이 있으면 함께 복사
if [ -d "node_modules/@takram/three-atmosphere/assets" ]; then
  mkdir -p "$OUT_DIR/assets"
  cp node_modules/@takram/three-atmosphere/assets/*.bin "$OUT_DIR/assets/" 2>/dev/null || true
fi

# Web Worker WASM 병렬 풀용 C++ WASM 바이너리 복사 (/wasm/native_bake_wasm.js)
if [ -f "modules/native-bake/wasm/native_bake_wasm.cjs" ]; then
  mkdir -p "$OUT_DIR/wasm"
  cp modules/native-bake/wasm/native_bake_wasm.cjs "$OUT_DIR/wasm/native_bake_wasm.js"
fi

# public/index.html(정적 랜딩 페이지)이 덮어쓰지 않도록 웹 앱 전용 index.html 생성
BUNDLE_JS="$(ls "$OUT_DIR/_expo/static/js/web/" | grep -E '^index-.*\.js$' | head -1)"
if [ -z "$BUNDLE_JS" ]; then
  echo "ERROR: web bundle JS not found in $OUT_DIR/_expo/static/js/web/" >&2
  exit 1
fi

cat > "$OUT_DIR/index.html" <<HTML
<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, shrink-to-fit=no" />
  <title>ForeScape — 3D Sky &amp; Sunset Simulator</title>
  <link rel="icon" href="/favicon.ico" />
  <style id="expo-reset">
    html, body {
      height: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      overscroll-behavior: none;
      touch-action: none;
      background: #070A12;
      color: #F8FAFC;
    }
    body {
      display: flex;
      flex-direction: column;
    }
    #root {
      display: flex;
      flex: 1;
      height: 100%;
      width: 100%;
    }
  </style>
</head>
<body>
  <noscript>You need to enable JavaScript to run this app.</noscript>
  <div id="root"></div>
  <script type="module" src="/_expo/static/js/web/$BUNDLE_JS"></script>
</body>
</html>
HTML

echo "[build-web-app] Done: $OUT_DIR (bundle: $BUNDLE_JS)"
