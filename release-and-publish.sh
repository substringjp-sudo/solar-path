#!/usr/bin/env bash
# release-and-publish.sh — ForeScape 프로덕션 릴리즈 빌드 + Firebase 앱 배포 + 웹 빌드 & 배포 원클릭 스크립트
#
# 사용법:
#   ./release-and-publish.sh [옵션]
#
# 옵션:
#   --notes "메모"      Firebase App Distribution 릴리즈 노트 (기본: 최근 git 커밋 + 해시)
#   --groups "그룹명"   Firebase App Distribution 테스터 그룹 (환경변수 FIREBASE_APP_DIST_GROUPS 가능)
#   --testers "이메일"  Firebase App Distribution 테스터 이메일 쉼표 구분 (환경변수 FIREBASE_APP_DIST_TESTERS 가능)
#   --gradle            EAS 로컬 빌드 대신 빠른 로컬 Gradle release APK 사용 (debug.keystore 서명)
#   --aab               APK 대신 Play Store용 프로덕션 AAB 빌드 및 배포
#   --skip-app          안드로이드 앱 빌드·배포 건너뛰고 웹만 빌드·배포
#   --skip-web          웹 빌드·배포 건너뛰고 안드로이드 앱만 빌드·배포
#   --no-typecheck      사전 TypeScript 타입 체크(tsc --noEmit) 건너뛰기
#   --dry-run           실제 실행 없이 수행할 명령만 출력
#   -h, --help          도움말 표시

set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

FIREBASE_APP_ID="${FIREBASE_APP_ID:-1:860206623180:android:97dd1ea9db20293e579569}"
FIREBASE_WEB_TARGET="${FIREBASE_WEB_TARGET:-hosting:web-app}"
FIREBASE_GROUPS="${FIREBASE_APP_DIST_GROUPS:-}"
FIREBASE_TESTERS="${FIREBASE_APP_DIST_TESTERS:-}"
RELEASE_NOTES=""

BUILD_MODE="eas-apk"   # eas-apk | eas-aab | gradle-apk
SKIP_APP=false
SKIP_WEB=false
RUN_TYPECHECK=true
DRY_RUN=false

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --notes)
      RELEASE_NOTES="${2:-}"
      shift 2
      ;;
    --groups)
      FIREBASE_GROUPS="${2:-}"
      shift 2
      ;;
    --testers)
      FIREBASE_TESTERS="${2:-}"
      shift 2
      ;;
    --gradle)
      BUILD_MODE="gradle-apk"
      shift
      ;;
    --aab)
      BUILD_MODE="eas-aab"
      shift
      ;;
    --skip-app)
      SKIP_APP=true
      shift
      ;;
    --skip-web)
      SKIP_WEB=true
      shift
      ;;
    --no-typecheck)
      RUN_TYPECHECK=false
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "❌ 알 수 없는 옵션: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

run_cmd() {
  if [ "$DRY_RUN" = true ]; then
    printf '  [dry-run] %q' "$1"
    shift
    for arg in "$@"; do printf ' %q' "$arg"; done
    printf '\n'
  else
    "$@"
  fi
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "❌ 필수 명령을 찾을 수 없습니다: $1" >&2
    exit 1
  fi
}

echo "🚀 ForeScape 프로덕션 릴리즈 & 배포 시작"
echo "   - 작업 경로: $ROOT_DIR"
echo "   - 앱 빌드 모드: $([ "$SKIP_APP" = true ] && echo '건너뜀' || echo "$BUILD_MODE")"
echo "   - 웹 배포: $([ "$SKIP_WEB" = true ] && echo '건너뜀' || echo "$FIREBASE_WEB_TARGET")"
echo ""

# 0. 필수 도구 및 의존성 확인
require_cmd node
require_cmd pnpm
require_cmd firebase
if [ "$SKIP_APP" = false ] && [ "$BUILD_MODE" != "gradle-apk" ]; then
  require_cmd eas
fi

if [ ! -d "$ROOT_DIR/node_modules" ]; then
  echo "📦 node_modules가 없어 pnpm install을 실행합니다..."
  run_cmd pnpm install
fi

# 기본 릴리즈 노트 생성
if [ -z "$RELEASE_NOTES" ]; then
  GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo 'nogit')"
  GIT_SUBJ="$(git log -1 --pretty=%s 2>/dev/null || echo 'Production release')"
  STAMP="$(date '+%Y-%m-%d %H:%M')"
  RELEASE_NOTES="[$STAMP] $GIT_SUBJ ($GIT_SHA)"
fi

# 프로덕션 환경 기본값 (개발 패널 끔; 지오 매니페스트 주소는 eas.json 및 build-web-app.sh 기본값 사용)
export EXPO_PUBLIC_DEV_PANEL="${EXPO_PUBLIC_DEV_PANEL:-0}"

# 1. 사전 TypeScript 타입 체크
if [ "$RUN_TYPECHECK" = true ]; then
  echo "🔍 [1/4] TypeScript 타입 체크..."
  run_cmd pnpm exec tsc --noEmit
  echo ""
fi

# 2. Android 프로덕션 릴리즈 빌드 + Firebase App Distribution
if [ "$SKIP_APP" = false ]; then
  echo "📱 [2/4] Android 프로덕션 릴리즈 빌드 ($BUILD_MODE)..."

  # expo-updates 내장 에셋 매니페스트가 UP-TO-DATE로 남는 문제 방지
  run_cmd rm -rf \
    android/app/build/generated/assets/createBundleReleaseJsAndAssets \
    android/app/build/generated/assets/createReleaseUpdatesResources

  case "$BUILD_MODE" in
    eas-apk)
      ARTIFACT_PATH="$ROOT_DIR/app-release.apk"
      run_cmd eas build -p android --profile production-apk --local --non-interactive --output "$ARTIFACT_PATH"
      ;;
    eas-aab)
      ARTIFACT_PATH="$ROOT_DIR/app-release.aab"
      run_cmd eas build -p android --profile production --local --non-interactive --output "$ARTIFACT_PATH"
      ;;
    gradle-apk)
      ARTIFACT_PATH="$ROOT_DIR/android/app/build/outputs/apk/release/app-release.apk"
      if [ "$DRY_RUN" = true ]; then
        echo "  [dry-run] (cd android && ./gradlew :app:packageRelease)"
      else
        (cd android && ./gradlew :app:packageRelease)
      fi
      ;;
  esac

  if [ "$DRY_RUN" = false ] && [ ! -f "$ARTIFACT_PATH" ]; then
    echo "❌ 빌드 산출물을 찾을 수 없습니다: $ARTIFACT_PATH" >&2
    exit 1
  fi

  echo ""
  echo "🔥 [3/4] Firebase App Distribution 배포..."
  echo "   - 산출물: $ARTIFACT_PATH"
  echo "   - 릴리즈 노트: $RELEASE_NOTES"

  DIST_ARGS=(
    appdistribution:distribute "$ARTIFACT_PATH"
    --app "$FIREBASE_APP_ID"
    --release-notes "$RELEASE_NOTES"
  )
  if [ -n "$FIREBASE_GROUPS" ]; then
    DIST_ARGS+=(--groups "$FIREBASE_GROUPS")
  fi
  if [ -n "$FIREBASE_TESTERS" ]; then
    DIST_ARGS+=(--testers "$FIREBASE_TESTERS")
  fi

  run_cmd firebase "${DIST_ARGS[@]}"
  echo ""
else
  echo "⏭️  [2~3/4] Android 앱 빌드·배포 건너뜀 (--skip-app)"
  echo ""
fi

# 3. 웹 빌드 + Firebase Hosting 배포
if [ "$SKIP_WEB" = false ]; then
  echo "🌐 [4/4] 웹 프로덕션 빌드 및 Firebase Hosting 배포..."
  run_cmd bash "$ROOT_DIR/tools/web/build-web-app.sh" "$ROOT_DIR/dist/web"
  run_cmd firebase deploy --only "$FIREBASE_WEB_TARGET"
  echo ""
else
  echo "⏭️  [4/4] 웹 빌드·배포 건너뜀 (--skip-web)"
  echo ""
fi

echo "✅ 모든 프로덕션 릴리즈 및 배포 단계가 완료되었습니다!"
