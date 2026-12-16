/**
 * src-read.js — 구름 판정(verify-cloud-light/edge/cells)이 소스 글자를 읽을 때 쓰는 공용 읽기.
 * 파일 이름을 하나씩 박아 두면 코드를 다른 파일로 쪼개거나 옮길 때마다 판정이 깨집니다(안정화 때 큰 파일 분할 · GLSL 정리를 막던 것).
 * 그래서 "볼륨 엔진 어디엔가 있다"는 확인은 `engineVolSrc()`(src/engine/volumetric/*.ts 전부 이어 붙임)로 읽습니다.
 * 특정 파일에 있어야 의미가 있는 확인(앵커가 두 패치 파일에 같은 글자로 있음 등)만 `readSrc(경로)` 로 파일을 지정합니다.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');

const readSrc = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let volCache = null;
/** src/engine/volumetric 안 모든 .ts 를 이어 붙인 글자(파일 이름 순, 한 번만 읽음). */
function engineVolSrc() {
  if (volCache) return volCache;
  const dir = path.join(ROOT, 'src/engine/volumetric');
  volCache = fs.readdirSync(dir).filter(f => f.endsWith('.ts')).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  return volCache;
}

module.exports = { readSrc, engineVolSrc, ROOT };
