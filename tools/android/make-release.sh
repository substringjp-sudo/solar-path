#!/usr/bin/env bash
# 릴리스 APK 빌드(+ 선택 설치). 사용: bash tools/android/make-release.sh [--install]
# 왜 필요한가(2026-12-02): expo-updates 의 내장 자산 매니페스트(app/build/generated/assets/createReleaseUpdatesResources/app.manifest)는
#   릴리스 앱이 번들 이미지(require('...png'))의 주소(file:///android_res/drawable/...)를 찾는 유일한 지도인데, Gradle 이 이 작업을
#   `UP-TO-DATE` 로 건너뛰어 자산을 추가 · 바꾼 뒤에도 낡은 채로 남음 → 새 자산은 Asset.uri 가 빈 문자열 → 로딩 실패(지구본이 대체 화면으로).
#   그래서 매번 이 매니페스트를 지우고 빌드. (`./gradlew clean` 은 이 프로젝트에서 CMake 오류로 실패 — 쓰지 말 것.)
set -euo pipefail
cd "$(dirname "$0")/../../android"
rm -rf app/build/generated/assets/createReleaseUpdatesResources
./gradlew :app:packageRelease
APK=app/build/outputs/apk/release/app-release.apk
node -e "const m=JSON.parse(require('fs').readFileSync('app/build/generated/assets/createReleaseUpdatesResources/app.manifest','utf8'));console.log('내장 매니페스트 자산 '+(m.assets||[]).length+'개')"
if [ "${1:-}" = "--install" ]; then
  ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
  "$ADB" install -r "$APK"
fi
echo "APK: $(pwd)/$APK"
