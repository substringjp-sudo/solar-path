# CLAUDE.md — 이 저장소에서 일하는 에이전트에게

## 먼저 읽을 것
0. `docs/wiki/handoff.md` → `docs/wiki/roadmap.md` — 지금 어디까지 했고, 무엇을 기다리고, 무엇을 먼저 할지(3대 목표 · 합격 지표 · 검증 환경 계획).
1. `docs/wiki/index.md` — 주제별 위키(LLM wiki). 지금 무엇이 참인지, 코드가 어디 있는지, 남은 일.
2. `docs/wiki/decisions.md` — 사용자와 정한 방향(한국어로 답, 비교 이미지, 하드코딩보다 물리, 실험은 기본 끔 등).
3. 깊이 들어갈 때만 원본 계획 문서(`docs/*.md`) 해당 절. 원본은 시간순 기록이라 길다(SKY_REBUILD_PLAN 1만 2천 줄).

## 브랜치 · 작업자 규칙(2026-12-03~: 원래 폴더 main 에서 번갈아)
- **모든 작업자(Claude · Antigravity · 사용자)가 원래 폴더 `/Users/yunhyeongseob/dev/solar-path` 의 main 에서 직접 작업·커밋한다.** 브랜치도 워크트리도 만들지 않는다. 빌드(`./build-and-install.sh`)도 같은 폴더 main 그대로 — 합치는 단계가 없으니 늘 최신 통합본이 빌드된다.
- **한 순간에 한쪽만, 번갈아 작업한다.** 시작할 때 `git status --short` 와 `git log --oneline -3` 로 남의 끝나지 않은 변경이 없는지 본다(있으면 건드리지 말고 사용자에게 묻는다). 끝나면 **반드시 커밋**해서 깨끗한 상태로 넘긴다(커밋 안 된 채 넘기지 않는다).
- push 는 사용자가 말할 때(또는 사용자가 시킨 작업의 마무리). 커밋은 main 에 쌓아 두고 push 를 미뤄도 된다.
- 예외: 위험한 실험·큰 갈아엎기, 완전히 동시에 돌려야 하는 두 작업만 임시 워크트리/브랜치를 쓰고, 끝나면 main 에 합쳐 바로 지운다. `tools/agents/*.sh` 는 그 예외용(선택).
- `docs/wiki/log.md` 맨 위 줄은 일을 끝낸 작업자가 직접 넣는다.
- Antigravity IDE 에서 직접 한 작업도 같은 main 에 커밋해 둔다.

## 위키 유지(작업 끝날 때마다)
- 바꾼 주제의 위키 쪽에서 **지금 상태 · 수치 · 코드 · 남은 일**을 고치고, `docs/wiki/log.md` 맨 위에 한 줄.
- 열린 문제가 생기거나 끝나면 `docs/wiki/open-issues.md` 를 고침.
- 새 주제면 쪽을 만들고 `index.md` 에 줄을 더함. 형식 · 규칙은 `docs/wiki/README.md`.
- 원본 계획 문서에는 하던 대로 새 절을 쓰고(기록), 위키에는 결론만 옮김.

## 기본 점검
- **한 번에: `npm run verify`**(타입 + 구름 판정 3종 + 세포 타일 + C++↔JS 바이트 비교 · 취소 · 분할 컴파일 · WASM, 약 20초). `npm run verify -- --bundle` 이면 Android 번들까지. 종료 코드 = 실패 단계 수. 구조 정리 · 최적화 커밋 전에 돌린다.
- 타입: `npx tsc --noEmit -p .`
- 구름 판정: `node tools/shader-preview/verify-cloud-light.js` · `verify-cloud-edge.js` · `verify-cloud-cells.js`
- 볼륨 하네스: `bash tools/genus-ruler/volsky/build.sh` 후 `node tools/genus-ruler/volsky/run.js jobs.json outDir W H` — 함정은 `docs/wiki/harness-verification.md`.
- **볼륨 하네스는 사용자 맥북(실제 GPU, 폰과 비슷한 한도)에서 돌리는 것이 기본**: `node tools/genus-ruler/volsky/run-desktop.js jobs.json outDir W H`(맥북 `_host`). 컨테이너 SwiftShader(`run.js`)는 텍스처 단위 한도 같은 기기 제약을 가려서 보조로만 쓴다.
