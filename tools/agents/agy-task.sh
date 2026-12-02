#!/usr/bin/env bash
# Antigravity(agy) 에게 작업 하나를 맡깁니다 — origin/main 에서 전용 워크트리를 만들고 그 안에서 `agy -p` 실행.
# 합치기(main 반영)는 통합 담당(Claude)이 tools/agents/land.sh 로 — 이 스크립트는 푸시하지 않습니다.
#
# 사용:  bash tools/agents/agy-task.sh <작업명> "<지시>" [agy 추가 인자…]
#   예)  bash tools/agents/agy-task.sh globe-cloud-cache "지구본 구름을 지구 고정 텍스처로 캐시해 줘" --model gemini-4-neon-high
# 결과:  워크트리 .claude/worktrees/agy-<작업명> (브랜치 agy/<작업명>), 기록 .harness/agents/<작업명>/{prompt.txt,out.log}
set -euo pipefail
NAME="${1:?작업명이 필요합니다}"; TASK="${2:?지시가 필요합니다}"; shift 2
case "$NAME" in *[!a-z0-9-]*) echo "작업명은 소문자 · 숫자 · - 만"; exit 1;; esac
REPO="$(cd "$(dirname "$0")/../.." && git rev-parse --show-toplevel)"
WT="$REPO/.claude/worktrees/agy-$NAME"
BR="agy/$NAME"
LOG="$REPO/.harness/agents/$NAME"
mkdir -p "$LOG"

git -C "$REPO" fetch -q origin main
if [ -d "$WT" ]; then
  echo "이미 있는 워크트리를 이어서 씁니다: $WT"
else
  git -C "$REPO" worktree add -q -b "$BR" "$WT" origin/main
  # 의존성은 원래 폴더 것을 링크(설치 안 함)
  [ -d "$REPO/node_modules" ] && ln -s "$REPO/node_modules" "$WT/node_modules"
fi

RULES="[작업 규칙 — 꼭 지킬 것]
- 작업 폴더는 $WT 하나(git 브랜치 $BR). 다른 폴더 · 브랜치는 읽기만, 수정 · 체크아웃 금지.
- 먼저 CLAUDE.md 와 docs/wiki/handoff.md, 관련 위키 쪽을 읽을 것. 답과 커밋 메시지는 한국어.
- 끝나면 이 브랜치에 커밋(git add 는 바꾼 파일만 경로로). push · merge · rebase · branch 삭제 금지 — 합치기는 통합 담당이 함.
- docs/wiki/log.md 는 고치지 말고, 기록할 한 줄을 응답 맨 끝에 'LOG: …' 로 적을 것(통합 담당이 넣음). 다른 위키 쪽은 고쳐도 됨.
- 점검: npx tsc --noEmit -p . (구름 셰이더를 바꿨으면 node tools/shader-preview/verify-cloud-light.js 도). 결과를 응답에 적을 것.
- 응답 끝에 요약: 바꾼 것 · 점검 결과 · 기기 확인이 필요한 것.

[작업]
$TASK"
printf '%s\n' "$RULES" > "$LOG/prompt.txt"
echo "agy 실행: $WT (기록 $LOG/out.log)"
cd "$WT"
agy -p "$RULES" --add-dir "$WT" --mode accept-edits "$@" 2>&1 | tee "$LOG/out.log"
echo
echo "── 브랜치 $BR 의 새 커밋 ──"
git -C "$WT" log --oneline origin/main..HEAD || true
git -C "$WT" status --short | head -20
