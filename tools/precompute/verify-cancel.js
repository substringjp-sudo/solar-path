// C++ std::atomic<uint64_t> 세대 번호 취소 + Kotlin/JS latest-wins 검증.
// 사용: node tools/precompute/verify-cancel.js
const fs = require('fs');
const path = require('path');
const Module = require('module');
const cp = require('child_process');
const os = require('os');

const root = path.join(__dirname, '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-cancel-'));
const bin = path.join(tmpDir, 'cancel_main');

console.log('=== [1] C++ 멀티스레드 std::atomic<uint64_t> 세대 취소 실측 ===');
cp.execFileSync(
  'clang++',
  [
    '-std=c++17',
    '-O3',
    '-fno-fast-math',
    '-ffp-contract=off',
    '-pthread',
    path.join(root, 'modules/native-bake/test/cancel_main.cpp'),
    '-o',
    bin,
  ],
  { stdio: 'inherit' },
);
const cppOut = cp.execFileSync(bin, [], { encoding: 'utf8' });
process.stdout.write(cppOut);
fs.rmSync(tmpDir, { recursive: true, force: true });

// ── [2] JS(modules/native-bake/index.ts + SceneComposer) latest-wins & 세대 동기화 검증 ──
const ts = require(path.join(root, 'node_modules/typescript'));
Module._extensions['.png'] = (m) => { m.exports = 0; };
Module._extensions['.jpg'] = (m) => { m.exports = 0; };
Module._extensions['.bin'] = (m) => { m.exports = 0; };
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  m._compile(out.outputText, filename);
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (
    request === 'react-native' ||
    request.startsWith('expo') ||
    request === '@shopify/react-native-skia'
  ) {
    return {
      Platform: { OS: 'node' },
      NativeModules: {},
      requireOptionalNativeModule: () => null,
      Skia: {},
      AlphaType: { Unpremul: 0, Opaque: 1 },
      ColorType: { RGBA_8888: 0 },
      BlendMode: { Lighten: 0 },
      ImageFormat: { JPEG: 0 },
      rect: (x, y, w, h) => ({ x, y, w, h }),
    };
  }
  return origLoad.call(this, request, ...rest);
};

const nb = require(path.join(root, 'modules/native-bake/index.ts'));
const sc = require(path.join(root, 'src/components/SkyScene3D/SceneComposer.ts'));

let jsPass = 0;
let jsFail = 0;
function ok(cond, label) {
  if (cond) {
    jsPass++;
    console.log(`  PASS: ${label}`);
  } else {
    jsFail++;
    console.log(`  FAIL: ${label}`);
  }
}

(async () => {
  console.log('\n=== [2] JS / Kotlin latest-wins 세대 토큰 및 캔버스 취소 경로 검증 ===');

  // Kotlin NativeBakeModule.kt 의 runLatestWins + C++ atomic 세대 테이블을 그대로 흉내내는 모의 백엔드
  const nativeGens = [0, 0, 0, 0, 0, 0];
  let abortedInNative = 0;
  let completedInNative = 0;
  let lastDemInts = null;

  const advanceNative = (ch, reqGen) => {
    if (ch < 0) {
      for (let i = 0; i < nativeGens.length; i++) nativeGens[i] = reqGen > 0 ? Math.max(nativeGens[i], reqGen) : nativeGens[i] + 1;
      return nativeGens[0];
    }
    nativeGens[ch] = reqGen > 0 ? Math.max(nativeGens[ch], reqGen) : nativeGens[ch] + 1;
    return nativeGens[ch];
  };

  const runDelayed = (ch, gen, delayMs, makeBytes) =>
    new Promise((resolve) => {
      const myGen = gen === 0 ? advanceNative(ch, 0) : advanceNative(ch, gen);
      if (gen > 0 && myGen > gen) {
        abortedInNative++;
        resolve(null);
        return;
      }
      setTimeout(() => {
        if (gen >= 0 && nativeGens[ch] !== myGen) {
          abortedInNative++;
          resolve(null);
          return;
        }
        completedInNative++;
        resolve(makeBytes(myGen));
      }, delayMs);
    });

  nb.__setNativeBakeBackendForTest({
    info: () => 'mock-native-latest-wins',
    cancelGeneration: (ch, reqGen) => advanceNative(ch, reqGen),
    getGeneration: (ch) => nativeGens[ch],
    bench: async () => [1, 1, 0],
    stratiform: (S, _p, gen = 0) => runDelayed(0, gen, 15, (g) => {
      const f = new Float32Array(S * S);
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
    cirrus: (S, _p, gen = 0) => runDelayed(0, gen, 15, (g) => {
      const f = new Float32Array(S * S);
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
    bakeWeather: (S, _sc, _ls, gen = 0) => {
      // 이전 요청일수록 더 늦게 끝나게(out-of-order) 설정해 latest-wins 검증
      const delay = gen === 1 ? 60 : gen === 2 ? 45 : gen === 3 ? 30 : gen === 4 ? 20 : 8;
      return runDelayed(0, gen, delay, (g) => {
        const buf = new Uint8Array(S * S * 4 + 25);
        buf.fill(g & 255, 0, S * S * 4);
        buf[S * S * 4] = 15;
        return buf;
      });
    },
    wave: (ints, _sc, _md, gen = 0) => runDelayed(1, gen, 12, (g) => {
      const f = new Float32Array(ints[0] * ints[0] * (ints[1] + 1));
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
    waveBakeProfile: (ints, _sc, _md, _pr, gen = 0) => runDelayed(1, gen, 25, (g) => {
      const halfBytes = ints[0] * ints[0] * ints[1] * 2;
      const buf = new Uint8Array(halfBytes + 32);
      buf[0] = g & 255;
      return buf;
    }),
    flattenDemPatch: (ints) => {
      lastDemInts = ints.slice();
      const lo = (ints[5] ?? 0) >>> 0;
      const hi = ints[6] ?? 0;
      const gen = lo + hi * 4294967296;
      const n = ints[0];
      return runDelayed(4, gen, 10, () => new Uint8Array(n * n * 4 + 16));
    },
    canvasCompositeFrame: (ints, _acc, _src, gen = 0) => runDelayed(2, gen, 12, (g) => {
      const f = new Float32Array(ints[0] * 4);
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
    canvasSkyPost: (ints, _sc, _scene, _ray, gen = 0) => runDelayed(2, gen, 40, (g) => {
      const f = new Float32Array(ints[0] * ints[1] * 4);
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
    canvasResolveAccum: (ints, _sc, _acc, _base, gen = 0) => runDelayed(2, gen, 30, (g) => {
      const f = new Float32Array(ints[0] * ints[1] * 4);
      f.fill(g);
      return new Uint8Array(f.buffer);
    }),
  });

  // 2a. 5개 연타 날씨 굽기 (역순 완료 시뮬레이션 → 1..4 모두 버리고 5만 채택)
  {
    const scArr = new Array(27).fill(0);
    const lsArr = new Array(4 * 32).fill(0);
    const gens = [1, 2, 3, 4, 5].map(() => nb.nextNativeBakeGen('weather'));
    const results = await Promise.all(gens.map((g) => nb.nativeBakeWeatherRaw(4, scArr, lsArr, g)));
    const discarded = results.slice(0, 4).every((r) => r === null);
    const kept = results[4] !== null && results[4].rgba[0] === gens[4];
    ok(discarded && kept, `날씨 5연타 latest-wins (구세대 4개 폐기=${discarded}, 최신 #${gens[4]} 채택=${kept})`);
  }

  // 2b. 같은 세대의 다중 스트립(canvasCompositeFrame)은 서로 취소하지 않음
  {
    const g = nb.nextNativeBakeGen('canvas');
    const src = new Uint8Array(16 * 4);
    const [s1, s2, s3] = await Promise.all([
      nb.nativeCanvasCompositeFrame(16, 0, 0, null, src, g),
      nb.nativeCanvasCompositeFrame(16, 0, 0, null, src, g),
      nb.nativeCanvasCompositeFrame(16, 0, 0, null, src, g),
    ]);
    ok(s1 !== null && s2 !== null && s3 !== null, `같은 세대(gen=${g}) 다중 캔버스 스트립 동시 성공`);
  }

  // 2c. 캔버스 후처리(composeSkyPostCanvasAsync) 실행 중 cancelNativeBake('canvas') 시 JS 폴백 없이 null 반환
  {
    const g = nb.nextNativeBakeGen('canvas');
    const sceneIn = new Float32Array(8 * 8 * 4);
    const p = sc.composeSkyPostCanvasAsync({
      w: 8, h: 8, bloomW: 4, bloomH: 4, encodeSrgb: true,
      bloomStrength: 0.5, threshold: 0.8, knee: 0.2, rayStrength: 0, dither: 1,
      sceneIn, gen: g,
    });
    setTimeout(() => nb.cancelNativeBake('canvas'), 5);
    const res = await p;
    ok(res === null && nb.isNativeBakeGenStale('canvas', g), `composeSkyPostCanvasAsync 취소 시 JS 폴백 없이 즉시 null (stale=${nb.isNativeBakeGenStale('canvas', g)})`);
  }

  // 2d. flattenDemPatch 8인자 제한 준수 + ints[5..6] 세대 전달 검증
  {
    const g = nb.nextNativeBakeGen('dem');
    const res = await nb.nativeFlattenDemPatch({
      rgba: new Uint8Array(4 * 4 * 4),
      n: 4, tileSpanM: 100, observerU: 0.5, observerV: 0.5,
      coverSize: 0, coverHalfM: 500, coverData: new Uint8Array(0),
      gen: g,
    });
    ok(
      res !== null && Array.isArray(lastDemInts) && lastDemInts.length === 7 && lastDemInts[5] === g && lastDemInts[6] === 0,
      `flattenDemPatch 8인자 준수 + ints[5..6] 세대 패킹 (gen=${g}, ints=[${lastDemInts?.join(',')}])`,
    );
  }

  // 2e. 채널 격리: weather 취소해도 canvas/wave 세대는 영향 없음
  {
    const gCanvas = nb.nextNativeBakeGen('canvas');
    const gWave = nb.nextNativeBakeGen('wave');
    nb.cancelNativeBake('weather');
    ok(
      !nb.isNativeBakeGenStale('canvas', gCanvas) && !nb.isNativeBakeGenStale('wave', gWave),
      '채널 격리: weather 취소가 canvas·wave 세대를 오염시키지 않음',
    );
  }

  nb.__setNativeBakeBackendForTest(null);
  console.log(`\n[verify-cancel] JS pass=${jsPass} fail=${jsFail} (nativeAborted=${abortedInNative}, nativeCompleted=${completedInNative})`);
  if (jsFail > 0) process.exit(1);
})();
