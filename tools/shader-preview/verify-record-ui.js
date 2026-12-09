/**
 * **기록 피드백 저장소 이음새(소스 검사)** — 저장소(`MyPhoto.compare` · `setPhotoCompare`). 브라우저 · 네트워크 불필요.
 * 계산은 `verify-record-compare.js` 가 잰다. 여기서는 연결이 끊기지 않았는지만 소스에서 본다.
 *
 * 2026-12-09: 포털 잔재 정리로 피드백 칩(`CompareChips`) · 사진 상세(`PostDetailModal`)와 서버(Firestore) 쓰기를 지웠다 —
 * 그 둘을 보던 판정(칩 · 상세)도 함께 뺐고, 서버에 쓰던 부분은 "지역 목록만 고친다"로 바꿨다(되살릴 때 커밋 `839619e` 이전 기록 참고).
 *
 * ## ⚠ 재기 전에 정한 기준 (2026-11-20)
 *  1. 저장소: 사진(`MyPhoto`)에 `kind`(선택)와 `compare`(선택)가 있고, `setPhotoCompare(사진 id, 새 값)` 가 이전 값과 `mergeCompare` 로 합쳐 지역 목록을 고친다.
 *
 *   node tools/shader-preview/verify-record-ui.js
 */
const fs = require('fs');
const path = require('path');
const { REPO_ROOT } = require('./paths');

let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('  PASS: ' + l); } else { fail++; console.log('  FAIL: ' + l); } };
const read = (...p) => fs.readFileSync(path.join(REPO_ROOT, ...p), 'utf8');

const store = read('src', 'store', 'useCelestialStore.ts');

console.log('[1] 저장소');
ok(/kind\?: PhotoKind;\s+\/\*\* 한 번 누르는 피드백[^\n]*\n\s+compare\?: PhotoCompare;/.test(store), 'MyPhoto 에 kind · compare(선택)');
const act = (store.match(/setPhotoCompare: async \(photoId: string, next: PhotoCompare\) => \{[\s\S]*?\n      \},\n/) || [''])[0];
ok(/const merged = mergeCompare\(prev, next\);\s+set\(\(state\) => \(\{\s+myPhotos: state\.myPhotos\.map\(p => p\.id === photoId \? \{ \.\.\.p, compare: merged \} : p\),/.test(act) && !/updateDoc|firebase/.test(act), '합쳐서 지역 목록을 고친다(서버 쓰기 없음)');

console.log(fail ? `\n실패 있음 — pass ${pass} / fail ${fail}` : `\n모두 통과 — pass ${pass} / fail ${fail}`);
process.exit(fail ? 1 : 0);
