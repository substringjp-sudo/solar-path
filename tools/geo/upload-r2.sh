#!/usr/bin/env bash
set -euo pipefail

BUCKET="${1:-forescape-geo}"
PREFIX="${2:-geo}"
SRC_DIR="${3:-dist/web/geo}"

if [ ! -d "$SRC_DIR" ]; then
  echo "Source directory not found: $SRC_DIR" >&2
  exit 1
fi

shopt -s nullglob
for f in "$SRC_DIR"/*.pmtiles; do
  base="$(basename "$f")"
  echo "Uploading $base -> $BUCKET/$PREFIX/$base"
  wrangler r2 object put "$BUCKET/$PREFIX/$base" \
    --file "$f" \
    --remote \
    --content-type "application/vnd.pmtiles" \
    --cache-control "public, max-age=31536000, immutable"
done

if [ -f "$SRC_DIR/manifest.json" ]; then
  tmp_manifest="$(mktemp)"
  trap 'rm -f "$tmp_manifest"' EXIT
  python3 - "$SRC_DIR/manifest.json" "$tmp_manifest" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, "r", encoding="utf-8") as fh:
    data = json.load(fh)
for layer in data.get("layers", []):
    url = layer.get("url", "")
    if url.startswith("/geo/"):
        layer["url"] = "./" + url[len("/geo/"):]
with open(dst, "w", encoding="utf-8") as fh:
    json.dump(data, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
PY
  echo "Uploading manifest.json -> $BUCKET/$PREFIX/manifest.json"
  wrangler r2 object put "$BUCKET/$PREFIX/manifest.json" \
    --file "$tmp_manifest" \
    --remote \
    --content-type "application/json" \
    --cache-control "public, max-age=300"
fi

echo "Done uploading $SRC_DIR to R2 bucket $BUCKET/$PREFIX"
