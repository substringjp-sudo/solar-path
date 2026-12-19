#!/usr/bin/env bash
# qa-device.sh — 연결된 Android 실기기에서 ForeScape 출시 전 자동 엣지케이스·성능 QA 실행 (`npm run qa:device`).
#
# 자동 검증 시나리오:
#   A. 권한 전부 거부(위치·카메라·알림 revoke) 상태 콜드 스타트 — 크래시/ANR 0건 확인
#   B. 오프라인(비행기 모드) 콜드 스타트 — 오프라인 폴백 및 크래시 0건 확인
#   C. 정상 기동 + 화면 팬/드래그 + 백그라운드 전환 후 복귀(GL 컨텍스트 복구) + 메모리(PSS)·프레임(gfxinfo) 측정
#
# 종료 시(중간 중단 포함) trap 으로 비행기 모드 해제 및 권한 원복을 보장합니다.
# 사용법:
#   bash tools/release/qa-device.sh                # 전체 시나리오 실행
#   bash tools/release/qa-device.sh --skip-offline # 비행기 모드 전환 생략
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PKG="com.pplaner.forescape"
ACTIVITY="${PKG}/.MainActivity"
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
if ! command -v "$ADB" >/dev/null 2>&1; then
  ADB="$(command -v adb || true)"
fi
if [ -z "$ADB" ]; then
  echo "FAIL: adb 를 찾을 수 없습니다. Android platform-tools 를 설치하거나 ANDROID_HOME 을 설정하세요."
  exit 1
fi

SKIP_OFFLINE=0
for arg in "$@"; do
  [ "$arg" = "--skip-offline" ] && SKIP_OFFLINE=1
done

SERIAL="$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
if [ -z "$SERIAL" ]; then
  echo "FAIL: 연결된 Android 기기가 없습니다. USB 디버깅 연결 후 다시 실행하세요."
  exit 1
fi
ADB_CMD=("$ADB" -s "$SERIAL")

if ! "${ADB_CMD[@]}" shell pm path "$PKG" >/dev/null 2>&1; then
  echo "FAIL: 기기($SERIAL)에 $PKG 가 설치되어 있지 않습니다."
  exit 1
fi

STAMP="$(date +%Y%m%d_%H%M%S)"
SHOT_DIR="/tmp/forescape-qa-${STAMP}"
REPORT_PATH="${ROOT}/docs/release/qa-device-report.md"
mkdir -p "$SHOT_DIR" "$(dirname "$REPORT_PATH")"

MODEL="$("${ADB_CMD[@]}" shell getprop ro.product.model | tr -d '\r')"
ANDROID_VER="$("${ADB_CMD[@]}" shell getprop ro.build.version.release | tr -d '\r')"
SIZE_RAW="$("${ADB_CMD[@]}" shell wm size | tail -n 1 | tr -d '\r')"
W="$(echo "$SIZE_RAW" | sed -E 's/.* ([0-9]+)x([0-9]+).*/\1/')"
H="$(echo "$SIZE_RAW" | sed -E 's/.* ([0-9]+)x([0-9]+).*/\2/')"
W="${W:-1080}"
H="${H:-2340}"

AIRPLANE_TOUCHED=0
restore_device() {
  if [ "$AIRPLANE_TOUCHED" -eq 1 ]; then
    "${ADB_CMD[@]}" shell cmd connectivity airplane-mode disable >/dev/null 2>&1 || true
  fi
  for perm in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION CAMERA POST_NOTIFICATIONS; do
    "${ADB_CMD[@]}" shell pm grant "$PKG" "android.permission.${perm}" >/dev/null 2>&1 || true
  done
}
trap restore_device EXIT

# 화면 깨우기
"${ADB_CMD[@]}" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true

FAILS=0
RESULTS=()

capture_shot() {
  local name="$1"
  "${ADB_CMD[@]}" exec-out screencap -p > "${SHOT_DIR}/${name}.png" 2>/dev/null || true
}

check_health() {
  local tag="$1"
  local log_file="${SHOT_DIR}/${tag}.log"
  "${ADB_CMD[@]}" logcat -d -v time > "$log_file" 2>/dev/null || true

  local pid
  pid="$("${ADB_CMD[@]}" shell pidof "$PKG" 2>/dev/null | tr -d '\r' || true)"
  local fatal_hits js_err_hits uri_hits
  fatal_hits="$(grep -E "FATAL EXCEPTION|ANR in ${PKG}|Fatal signal" "$log_file" | grep -v "chatty" | head -n 5 || true)"
  js_err_hits="$(grep -E "ReactNativeJS:.*(TypeError|ReferenceError|RangeError|Unhandled|Invariant Violation)" "$log_file" | head -n 5 || true)"
  uri_hits="$(grep -E "source\.uri should not be an empty string" "$log_file" | head -n 3 || true)"

  if [ -z "$pid" ]; then
    FAILS=$((FAILS + 1))
    RESULTS+=("| ${tag} | ❌ FAIL | 앱 프로세스 종료(크래시 의심) |")
    echo "FAIL  [${tag}] 프로세스가 실행 중이지 않음"
    [ -n "$fatal_hits" ] && echo "$fatal_hits" | sed 's/^/      │ /'
    return
  fi

  if [ -n "$fatal_hits" ] || [ -n "$js_err_hits" ] || [ -n "$uri_hits" ]; then
    FAILS=$((FAILS + 1))
    local summary=""
    [ -n "$fatal_hits" ] && summary="${summary}FATAL/ANR 감지; "
    [ -n "$js_err_hits" ] && summary="${summary}JS 런타임 에러 감지; "
    [ -n "$uri_hits" ] && summary="${summary}빈 이미지 URI 감지; "
    RESULTS+=("| ${tag} | ❌ FAIL | ${summary} |")
    echo "FAIL  [${tag}] ${summary}"
    [ -n "$fatal_hits" ] && echo "$fatal_hits" | sed 's/^/      │ /'
    [ -n "$js_err_hits" ] && echo "$js_err_hits" | sed 's/^/      │ /'
    [ -n "$uri_hits" ] && echo "$uri_hits" | sed 's/^/      │ /'
  else
    RESULTS+=("| ${tag} | ✅ PASS | 프로세스 정상(PID ${pid}) · FATAL/JS 에러 0건 |")
    echo "PASS  [${tag}] PID=${pid} · 에러 0건"
  fi
}

get_pss_mb() {
  "${ADB_CMD[@]}" shell dumpsys meminfo "$PKG" 2>/dev/null \
    | awk '/TOTAL PSS:/ { printf "%.1f", $3 / 1024; exit } /TOTAL[[:space:]]+[0-9]+/ { printf "%.1f", $2 / 1024; exit }' \
    || echo "N/A"
}

echo "=== ForeScape 실기기 자동 QA (${MODEL} · Android ${ANDROID_VER} · ${W}x${H}) ==="

# ── Suite A: 모든 민감 권한 거부 상태 콜드 스타트 ──
"${ADB_CMD[@]}" shell am force-stop "$PKG"
for perm in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION CAMERA POST_NOTIFICATIONS; do
  "${ADB_CMD[@]}" shell pm revoke "$PKG" "android.permission.${perm}" >/dev/null 2>&1 || true
done
"${ADB_CMD[@]}" logcat -c
"${ADB_CMD[@]}" shell am start -W -n "$ACTIVITY" >/dev/null 2>&1 || true
sleep 8
capture_shot "01_perm_denied"
check_health "A. 권한 전부 거부 콜드 스타트"

# 권한 복구
for perm in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION CAMERA POST_NOTIFICATIONS; do
  "${ADB_CMD[@]}" shell pm grant "$PKG" "android.permission.${perm}" >/dev/null 2>&1 || true
done

# ── Suite B: 오프라인(비행기 모드) 콜드 스타트 ──
if [ "$SKIP_OFFLINE" -eq 0 ]; then
  if "${ADB_CMD[@]}" shell cmd connectivity airplane-mode enable >/dev/null 2>&1; then
    AIRPLANE_TOUCHED=1
    sleep 2
    "${ADB_CMD[@]}" shell am force-stop "$PKG"
    "${ADB_CMD[@]}" logcat -c
    "${ADB_CMD[@]}" shell am start -W -n "$ACTIVITY" >/dev/null 2>&1 || true
    sleep 8
    capture_shot "02_offline"
    check_health "B. 오프라인(비행기 모드) 콜드 스타트"
    "${ADB_CMD[@]}" shell cmd connectivity airplane-mode disable >/dev/null 2>&1 || true
    AIRPLANE_TOUCHED=0
    sleep 4
  else
    RESULTS+=("| B. 오프라인(비행기 모드) | ⚠️ SKIP | 기기 정책상 ADB 비행기 모드 전환 미지원 |")
    echo "SKIP  [B. 오프라인] ADB 비행기 모드 전환 미지원 기기"
  fi
else
  RESULTS+=("| B. 오프라인(비행기 모드) | ⏭️ SKIP | --skip-offline 옵션으로 생략 |")
fi

# ── Suite C: 정상 실행 · 제스처 · 백그라운드 복귀(GL 복구) · 메모리/프레임 측정 ──
"${ADB_CMD[@]}" shell am force-stop "$PKG"
"${ADB_CMD[@]}" shell dumpsys gfxinfo "$PKG" reset >/dev/null 2>&1 || true
"${ADB_CMD[@]}" logcat -c
"${ADB_CMD[@]}" shell am start -W -n "$ACTIVITY" >/dev/null 2>&1 || true
sleep 10
capture_shot "03_normal_sky"
PSS_BEFORE="$(get_pss_mb)"

# 3D 하늘 수평 팬 제스처 3회
Y_MID=$((H * 42 / 100))
X_L=$((W * 20 / 100))
X_R=$((W * 80 / 100))
"${ADB_CMD[@]}" shell input swipe "$X_R" "$Y_MID" "$X_L" "$Y_MID" 350
sleep 1.5
"${ADB_CMD[@]}" shell input swipe "$X_L" "$Y_MID" "$X_R" "$Y_MID" 350
sleep 1.5
# 다이얼 트랙 좌우 스크럽(하단 ~82%)
Y_DIAL=$((H * 82 / 100))
"${ADB_CMD[@]}" shell input swipe "$((W * 65 / 100))" "$Y_DIAL" "$((W * 35 / 100))" "$Y_DIAL" 400
sleep 2
capture_shot "04_after_interaction"

# 백그라운드 전환 후 복귀 (GL 컨텍스트 복구 확인)
"${ADB_CMD[@]}" shell input keyevent KEYCODE_HOME
sleep 4
"${ADB_CMD[@]}" shell am start -W -n "$ACTIVITY" >/dev/null 2>&1 || true
sleep 5
capture_shot "05_after_bg_resume"
check_health "C. 정상 실행·조작·백그라운드 복귀(GL)"

PSS_AFTER="$(get_pss_mb)"
GFX_RAW="$("${ADB_CMD[@]}" shell dumpsys gfxinfo "$PKG" 2>/dev/null || true)"
TOTAL_FRAMES="$(echo "$GFX_RAW" | awk '/Total frames rendered:/ {print $4; exit}')"
JANKY_LINE="$(echo "$GFX_RAW" | grep -m1 "Janky frames:" | tr -d '\r' | sed 's/^[[:space:]]*//' || true)"
P95_LINE="$(echo "$GFX_RAW" | grep -m1 "95th percentile:" | tr -d '\r' | sed 's/^[[:space:]]*//' || true)"

echo ""
echo "메모리(PSS): 초기 ${PSS_BEFORE} MB → 조작/복귀 후 ${PSS_AFTER} MB"
echo "프레임(gfxinfo): ${TOTAL_FRAMES:-N/A} frames · ${JANKY_LINE:-N/A} · ${P95_LINE:-N/A}"
echo "스크린샷/로그 저장 위치: ${SHOT_DIR}"

# 마크다운 리포트 작성
{
  echo "# ForeScape 실기기 자동 QA 리포트"
  echo ""
  echo "- 실행 시각: $(date '+%Y-%m-%d %H:%M:%S %Z')"
  echo "- 기기: \`${MODEL}\` (Android ${ANDROID_VER}, ${W}×${H}, serial \`${SERIAL}\`)"
  echo "- 스크린샷/로그 디렉터리: \`${SHOT_DIR}\`"
  echo ""
  echo "## 시나리오 결과"
  echo "| 시나리오 | 결과 | 비고 |"
  echo "|---|---|---|"
  for row in "${RESULTS[@]}"; do
    echo "$row"
  done
  echo ""
  echo "## 성능 지표 (Suite C)"
  echo "- **메모리 (TOTAL PSS)**: 초기 \`${PSS_BEFORE} MB\` → 조작·백그라운드 복귀 후 \`${PSS_AFTER} MB\`"
  echo "- **렌더 프레임 (gfxinfo)**: 총 \`${TOTAL_FRAMES:-N/A}\` frames · ${JANKY_LINE:-N/A} · ${P95_LINE:-N/A}"
} > "$REPORT_PATH"

echo "리포트 저장: docs/release/qa-device-report.md"
[ "$FAILS" -eq 0 ] && echo "결과: 실기기 QA 모두 통과" || echo "결과: 실패 ${FAILS}건"
exit "$FAILS"
