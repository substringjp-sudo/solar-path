#!/usr/bin/env bash
set -euo pipefail

BUCKET="${1:-forescape-geo}"
PREFIX="${2:-geo}"
SRC_DIR="${3:-dist/web/geo}"
RCLONE_REMOTE="${RCLONE_REMOTE:-r2}"
WRANGLER_MAX_BYTES=$((290 * 1024 * 1024))

if [ ! -d "$SRC_DIR" ]; then
  echo "Source directory not found: $SRC_DIR" >&2
  exit 1
fi

has_rclone_remote() {
  command -v rclone >/dev/null 2>&1 && rclone listremotes 2>/dev/null | grep -Fxq "${RCLONE_REMOTE}:"
}

upload_object() {
  local src_file="$1"
  local remote_key="$2"
  local content_type="$3"
  local cache_control="$4"
  local size_bytes
  size_bytes="$(wc -c < "$src_file" | tr -d '[:space:]')"

  if has_rclone_remote; then
    echo "Uploading (rclone) $(basename "$src_file") -> ${RCLONE_REMOTE}:${BUCKET}/${remote_key}"
    rclone copyto "$src_file" "${RCLONE_REMOTE}:${BUCKET}/${remote_key}" \
      --s3-no-check-bucket \
      --header-upload "Content-Type: ${content_type}" \
      --header-upload "Cache-Control: ${cache_control}" \
      --progress
    return 0
  fi

  if [ "$size_bytes" -gt "$WRANGLER_MAX_BYTES" ]; then
    echo "ERROR: $src_file is $((size_bytes / 1024 / 1024)) MiB (exceeds Wrangler 300 MiB limit)." >&2
    echo "Configure an rclone remote named '${RCLONE_REMOTE}' for Cloudflare R2 and re-run." >&2
    exit 1
  fi

  echo "Uploading (wrangler) $(basename "$src_file") -> ${BUCKET}/${remote_key}"
  wrangler r2 object put "${BUCKET}/${remote_key}" \
    --file "$src_file" \
    --remote \
    --content-type "$content_type" \
    --cache-control "$cache_control"
}

shopt -s nullglob
for f in "$SRC_DIR"/*.pmtiles; do
  base="$(basename "$f")"
  upload_object "$f" "${PREFIX}/${base}" "application/vnd.pmtiles" "public, max-age=31536000, immutable"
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
  upload_object "$tmp_manifest" "${PREFIX}/manifest.json" "application/json" "public, max-age=300"
fi

echo "Done uploading $SRC_DIR to R2 bucket $BUCKET/$PREFIX"
