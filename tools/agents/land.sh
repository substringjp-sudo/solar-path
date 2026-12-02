#!/usr/bin/env bash
# 작업 브랜치를 origin/main 에 반영합니다(통합 담당 전용). 검토는 먼저 끝낸 뒤 부를 것.
#   1) 최신 origin/main 위로 rebase  2) tsc 점검  3) 빨리감기 push  4) 워크트리 · 브랜치 정리
# 사용:  bash tools/agents/land.sh <브랜치>        예) bash tools/agents/land.sh agy/globe-cloud-cache
#        KEEP=1 이면 워크트리 · 브랜치를 남김.  SKIP_TSC=1 이면 타입 점검 건너뜀.
set -euo pipefail
BR="${1:?브랜치가 필요합니다}"
REPO="$(cd "$(dirname "$0")/../.." && git rev-parse --show-toplevel)"
WT="$(git -C "$REPO" worktree list --porcelain | awk -v b="refs/heads/$BR" '/^worktree /{w=$2} $0=="branch "b{print w}')"
[ -n "$WT" ] || { echo "$BR 를 체크아웃한 워크트리가 없습니다"; exit 1; }
[ -z "$(git -C "$WT" status --porcelain --untracked-files=no)" ] || { echo "$WT 에 커밋 안 된 변경이 있습니다 — 먼저 커밋"; git -C "$WT" status --short; exit 1; }

git -C "$REPO" fetch -q origin main
git -C "$WT" rebase origin/main
N="$(git -C "$WT" rev-list --count origin/main..HEAD)"
[ "$N" -gt 0 ] || { echo "반영할 커밋이 없습니다"; exit 0; }
git -C "$WT" log --oneline origin/main..HEAD
if [ -z "${SKIP_TSC:-}" ]; then (cd "$WT" && npx tsc --noEmit -p .); fi
git -C "$WT" push origin HEAD:main
echo "origin/main 에 $N 개 반영."
# 원래 폴더가 main 이고 깨끗하면 따라 올림(작업 중이면 건드리지 않음)
if [ "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" = main ]; then
  git -C "$REPO" merge --ff-only -q origin/main 2>/dev/null && echo "원래 폴더 main 도 갱신." || echo "원래 폴더는 작업 중이라 그대로(나중에 git pull)."
fi
if [ -z "${KEEP:-}" ] && [ "$WT" != "$REPO" ]; then
  git -C "$REPO" worktree remove "$WT" && git -C "$REPO" branch -D "$BR" && echo "워크트리 · 브랜치 정리: $BR"
fi
