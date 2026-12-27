/** 자동으로 만든 파일 — 고치지 말 것. 앱 GLSL 에서 tools/webgpu/gen-cloud-wgsl.js 가 옮김. 원문 dd0b625bf45724cc */

/** uniforms: 이름 → [vec4 칸, 성분 수]. stride: 레인마다 칸 수(레인 넷짜리만 count > stride). textures: 이름 → 바인딩(표본기는 +1). */
export interface GeneratedPass {
  wgsl: string;
  uniforms: Record<string, readonly [number, number]>;
  count: number;
  stride: number;
  textures: Record<string, number>;
}

export const WEATHER_TILE_RAW: GeneratedPass = {
  uniforms: {"uCover":[0,1],"uSeed":[1,1],"uWindDir":[2,2],"uScale":[3,1],"uVeil":[4,1],"uTurb":[5,1],"uWaveCoh":[6,1],"uGenusType":[7,1]},
  count: 32,
  stride: 8,
  textures: {},
  wgsl: /* wgsl */ `struct UB {
    u: array<vec4<f32>, 32>,
}

struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

const TAU: f32 = 6.2831855f;

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
var<private> gOut: vec4<f32>;
var<private> gL: i32;
@group(0) @binding(0)
var<uniform> ub: UB;

fn wrapCell(p: vec2<f32>, period: f32) -> vec2<f32> {
    var p_1: vec2<f32>;
    var period_1: f32;

    p_1 = p;
    period_1 = period;
    let _e12 = p_1;
    let _e13 = period_1;
    let _e14 = vec2(_e13);
    let _e19 = period_1;
    let _e21 = ((_e12 - (floor((_e12 / _e14)) * _e14)) + vec2(_e19));
    let _e22 = period_1;
    let _e23 = vec2(_e22);
    return (_e21 - (floor((_e21 / _e23)) * _e23));
}

fn hash21p(p_2: vec2<f32>, period_2: f32, seed: f32) -> f32 {
    var p_3: vec2<f32>;
    var period_3: f32;
    var seed_1: f32;
    var w: vec2<f32>;
    var p3_: vec3<f32>;

    p_3 = p_2;
    period_3 = period_2;
    seed_1 = seed;
    let _e14 = p_3;
    let _e15 = period_3;
    let _e16 = wrapCell(_e14, _e15);
    w = _e16;
    let _e18 = w;
    let _e26 = seed_1;
    p3_ = fract(((vec3<f32>(_e18.xyx) * vec3<f32>(0.1031f, 0.103f, 0.0973f)) + vec3((_e26 * 0.137f))));
    let _e33 = p3_;
    let _e34 = p3_;
    let _e35 = p3_;
    p3_ = (_e33 + vec3(dot(_e34, (_e35.yzx + vec3(33.33f)))));
    let _e43 = p3_;
    let _e45 = p3_;
    let _e48 = p3_;
    return fract(((_e43.x + _e45.y) * _e48.z));
}

fn hash22p(p_4: vec2<f32>, period_4: f32, seed_2: f32) -> vec2<f32> {
    var p_5: vec2<f32>;
    var period_5: f32;
    var seed_3: f32;
    var w_1: vec2<f32>;
    var p3_1: vec3<f32>;

    p_5 = p_4;
    period_5 = period_4;
    seed_3 = seed_2;
    let _e14 = p_5;
    let _e15 = period_5;
    let _e16 = wrapCell(_e14, _e15);
    w_1 = _e16;
    let _e18 = w_1;
    let _e26 = seed_3;
    p3_1 = fract(((vec3<f32>(_e18.xyx) * vec3<f32>(0.1031f, 0.103f, 0.0973f)) + vec3((_e26 * 0.173f))));
    let _e33 = p3_1;
    let _e34 = p3_1;
    let _e35 = p3_1;
    p3_1 = (_e33 + vec3(dot(_e34, (_e35.yzx + vec3(33.33f)))));
    let _e43 = p3_1;
    let _e45 = p3_1;
    let _e48 = p3_1;
    return fract(((_e43.xx + _e45.yz) * _e48.zy));
}

fn vnoiseP(uv: vec2<f32>, period_6: f32, seed_4: f32) -> f32 {
    var uv_1: vec2<f32>;
    var period_7: f32;
    var seed_5: f32;
    var p_6: vec2<f32>;
    var i: vec2<f32>;
    var f: vec2<f32>;
    var u: vec2<f32>;
    var a: f32;
    var b: f32;
    var c: f32;
    var d: f32;

    uv_1 = uv;
    period_7 = period_6;
    seed_5 = seed_4;
    let _e14 = uv_1;
    let _e15 = period_7;
    p_6 = (_e14 * _e15);
    let _e18 = p_6;
    i = floor(_e18);
    let _e21 = p_6;
    f = fract(_e21);
    let _e24 = f;
    let _e25 = f;
    let _e29 = f;
    u = ((_e24 * _e25) * (vec2(3f) - (2f * _e29)));
    let _e35 = i;
    let _e36 = period_7;
    let _e37 = seed_5;
    let _e38 = hash21p(_e35, _e36, _e37);
    a = _e38;
    let _e40 = i;
    let _e45 = period_7;
    let _e46 = seed_5;
    let _e47 = hash21p((_e40 + vec2<f32>(1f, 0f)), _e45, _e46);
    b = _e47;
    let _e49 = i;
    let _e54 = period_7;
    let _e55 = seed_5;
    let _e56 = hash21p((_e49 + vec2<f32>(0f, 1f)), _e54, _e55);
    c = _e56;
    let _e58 = i;
    let _e63 = period_7;
    let _e64 = seed_5;
    let _e65 = hash21p((_e58 + vec2<f32>(1f, 1f)), _e63, _e64);
    d = _e65;
    let _e67 = a;
    let _e68 = b;
    let _e69 = u;
    let _e72 = c;
    let _e73 = d;
    let _e74 = u;
    let _e77 = u;
    return mix(mix(_e67, _e68, _e69.x), mix(_e72, _e73, _e74.x), _e77.y);
}

fn fbm4P(uv_2: vec2<f32>, baseP: f32, seed_6: f32) -> f32 {
    var uv_3: vec2<f32>;
    var baseP_1: f32;
    var seed_7: f32;
    var p_7: f32;
    var s: f32 = 0f;

    uv_3 = uv_2;
    baseP_1 = baseP;
    seed_7 = seed_6;
    let _e15 = baseP_1;
    p_7 = max(2f, floor((_e15 + 0.5f)));
    let _e23 = s;
    let _e25 = uv_3;
    let _e26 = p_7;
    let _e27 = seed_7;
    let _e28 = vnoiseP(_e25, _e26, _e27);
    s = (_e23 + (0.5333f * _e28));
    let _e31 = s;
    let _e33 = uv_3;
    let _e34 = p_7;
    let _e37 = seed_7;
    let _e40 = vnoiseP(_e33, (_e34 * 2f), (_e37 + 17.3f));
    s = (_e31 + (0.2667f * _e40));
    let _e43 = s;
    let _e45 = uv_3;
    let _e46 = p_7;
    let _e49 = seed_7;
    let _e52 = vnoiseP(_e45, (_e46 * 4f), (_e49 + 39.1f));
    s = (_e43 + (0.1333f * _e52));
    let _e55 = s;
    let _e57 = uv_3;
    let _e58 = p_7;
    let _e61 = seed_7;
    let _e64 = vnoiseP(_e57, (_e58 * 8f), (_e61 + 71.7f));
    s = (_e55 + (0.0667f * _e64));
    let _e67 = s;
    return _e67;
}

fn domainWarpP(uv_4: vec2<f32>, baseP_2: f32, seed_8: f32, amp: f32) -> vec2<f32> {
    var uv_5: vec2<f32>;
    var baseP_3: f32;
    var seed_9: f32;
    var amp_1: f32;
    var wx: f32;
    var wy: f32;

    uv_5 = uv_4;
    baseP_3 = baseP_2;
    seed_9 = seed_8;
    amp_1 = amp;
    let _e16 = uv_5;
    let _e17 = baseP_3;
    let _e18 = seed_9;
    let _e21 = fbm4P(_e16, _e17, (_e18 + 101f));
    wx = (_e21 - 0.5f);
    let _e25 = uv_5;
    let _e30 = baseP_3;
    let _e31 = seed_9;
    let _e34 = fbm4P((_e25 + vec2<f32>(0.37f, 0.61f)), _e30, (_e31 + 211f));
    wy = (_e34 - 0.5f);
    let _e38 = wx;
    let _e39 = wy;
    let _e41 = amp_1;
    return (vec2<f32>(_e38, _e39) * _e41);
}

fn voronoiDomeP(uv_6: vec2<f32>, baseP_4: f32, seed_10: f32, jitter: f32) -> f32 {
    var uv_7: vec2<f32>;
    var baseP_5: f32;
    var seed_11: f32;
    var jitter_1: f32;
    var period_8: f32;
    var p_8: vec2<f32>;
    var i0_: vec2<f32>;
    var f0_: vec2<f32>;
    var d1_: f32 = 8f;
    var d2_: f32 = 8f;
    var dy: i32 = -1i;
    var dx: i32;
    var nb: vec2<f32>;
    var rnd: vec2<f32>;
    var pt: vec2<f32>;
    var dist: f32;
    var dome: f32;
    var ridge: f32;

    uv_7 = uv_6;
    baseP_5 = baseP_4;
    seed_11 = seed_10;
    jitter_1 = jitter;
    let _e17 = baseP_5;
    period_8 = max(2f, floor((_e17 + 0.5f)));
    let _e23 = uv_7;
    let _e24 = period_8;
    p_8 = (_e23 * _e24);
    let _e27 = p_8;
    i0_ = floor(_e27);
    let _e30 = p_8;
    f0_ = fract(_e30);
    loop {
        let _e40 = dy;
        if !((_e40 <= 1i)) {
            break;
        }
        {
            dx = -1i;
            loop {
                let _e50 = dx;
                if !((_e50 <= 1i)) {
                    break;
                }
                {
                    let _e57 = dx;
                    let _e59 = dy;
                    nb = vec2<f32>(f32(_e57), f32(_e59));
                    let _e63 = i0_;
                    let _e64 = nb;
                    let _e66 = period_8;
                    let _e67 = seed_11;
                    let _e68 = hash22p((_e63 + _e64), _e66, _e67);
                    rnd = _e68;
                    let _e70 = nb;
                    let _e74 = rnd;
                    let _e78 = jitter_1;
                    pt = ((_e70 + vec2(0.5f)) + ((_e74 - vec2(0.5f)) * _e78));
                    let _e82 = pt;
                    let _e83 = f0_;
                    dist = length((_e82 - _e83));
                    let _e87 = dist;
                    let _e88 = d1_;
                    if (_e87 < _e88) {
                        {
                            let _e90 = d1_;
                            d2_ = _e90;
                            let _e91 = dist;
                            d1_ = _e91;
                        }
                    } else {
                        let _e92 = dist;
                        let _e93 = d2_;
                        if (_e92 < _e93) {
                            {
                                let _e95 = dist;
                                d2_ = _e95;
                            }
                        }
                    }
                }
                continuing {
                    let _e54 = dx;
                    dx = (_e54 + 1i);
                }
            }
        }
        continuing {
            let _e44 = dy;
            dy = (_e44 + 1i);
        }
    }
    let _e99 = d1_;
    dome = (1f - smoothstep(0.05f, 0.78f, _e99));
    let _e105 = d2_;
    let _e106 = d1_;
    ridge = smoothstep(0f, 0.35f, (_e105 - _e106));
    let _e110 = dome;
    let _e111 = dome;
    let _e114 = ridge;
    return mix(_e110, (_e111 * (0.65f + (0.35f * _e114))), 0.35f);
}

fn directionalWaveP(uv_8: vec2<f32>, dir: vec2<f32>, freq: f32, phase: f32) -> f32 {
    var uv_9: vec2<f32>;
    var dir_1: vec2<f32>;
    var freq_1: f32;
    var phase_1: f32;
    var k: vec2<f32>;

    uv_9 = uv_8;
    dir_1 = dir;
    freq_1 = freq;
    phase_1 = phase;
    let _e16 = dir_1;
    let _e17 = freq_1;
    k = floor(((_e16 * _e17) + vec2(0.5f)));
    let _e24 = k;
    let _e25 = k;
    if (dot(_e24, _e25) < 0.5f) {
        k = vec2<f32>(1f, 0f);
    }
    let _e34 = uv_9;
    let _e35 = k;
    let _e38 = phase_1;
    return (0.5f + (0.5f * sin(((TAU * dot(_e34, _e35)) + _e38))));
}

fn bodyMain() {
    var uv_10: vec2<f32>;
    var windDir: vec2<f32>;
    var wPerp: vec2<f32>;
    var seed_12: f32;
    var scale: f32;
    var turbN: f32;
    var warpScale: f32;
    var wavePatch: f32;
    var effWave: f32;
    var turbShift: vec2<f32>;
    var raw: f32 = 0.5f;
    var meanV: f32 = 0.5f;
    var stdV: f32 = 0.125f;
    var wuv: vec2<f32>;
    var dome_1: f32;
    var lobe: f32;
    var moist: f32;
    var wuv_1: vec2<f32>;
    var dome_2: f32;
    var turret: f32;
    var lobe_1: f32;
    var wuv_2: vec2<f32>;
    var core: f32;
    var shelf: f32;
    var wuv_3: vec2<f32>;
    var core_1: f32;
    var plume: f32;
    var eddy: f32;
    var wisp: f32;
    var wPlume: f32;
    var wuv_4: vec2<f32>;
    var cell: f32;
    var roll: f32;
    var eddy_1: f32;
    var sheet: f32;
    var wRoll: f32;
    var wuv_5: vec2<f32>;
    var cell_1: f32;
    var ripple: f32;
    var eddy_2: f32;
    var patchM: f32;
    var wRip: f32;
    var swarp: vec2<f32>;
    var wuv_6: vec2<f32>;
    var streak1_: f32;
    var streak2_: f32;
    var along: f32;
    var fibrilIso: f32;
    var aI: vec2<f32>;
    var bI: vec2<f32>;
    var local: vec2<f32>;
    var fiber: f32;
    var fibril: f32;
    var ciCoh: f32;
    var wS1_: f32;
    var wS2_: f32;
    var feather: f32;
    var veilSheet: f32;
    var wuv_7: vec2<f32>;
    var base: f32;
    var fine: f32;
    var wuv_8: vec2<f32>;
    var base_1: f32;
    var stria: f32;
    var eddy_3: f32;
    var wStria: f32;
    var wuv_9: vec2<f32>;
    var base_2: f32;
    var band: f32;
    var eddy_4: f32;
    var cell_2: f32;
    var wBand: f32;
    var wuv_10: vec2<f32>;
    var base_3: f32;
    var sheen: f32;
    var eddy_5: f32;
    var wSheen: f32;

    let _e8 = gL;
    let _e15 = ub.u[((_e8 * 8i) + 0i)];
    if (_e15.x <= 0.001f) {
        {
            gOut = vec4(0f);
            return;
        }
    }
    let _e21 = vUv_1;
    uv_10 = _e21;
    let _e23 = gL;
    let _e30 = ub.u[((_e23 * 8i) + 2i)];
    windDir = _e30.xy;
    let _e33 = windDir;
    let _e36 = windDir;
    wPerp = vec2<f32>(-(_e33.y), _e36.x);
    let _e40 = gL;
    let _e47 = ub.u[((_e40 * 8i) + 1i)];
    seed_12 = _e47.x;
    let _e50 = gL;
    let _e57 = ub.u[((_e50 * 8i) + 3i)];
    scale = _e57.x;
    let _e60 = gL;
    let _e67 = ub.u[((_e60 * 8i) + 5i)];
    turbN = clamp(_e67.x, 0f, 1f);
    let _e75 = turbN;
    warpScale = mix(0.65f, 2.2f, _e75);
    let _e80 = uv_10;
    let _e86 = seed_12;
    let _e89 = fbm4P((_e80 + vec2<f32>(0.19f, 0.43f)), 2f, (_e86 + 163f));
    wavePatch = smoothstep(0.36f, 0.72f, _e89);
    let _e92 = gL;
    let _e99 = ub.u[((_e92 * 8i) + 6i)];
    let _e106 = wavePatch;
    effWave = (clamp(_e99.x, 0f, 1f) * (0.18f + (0.82f * _e106)));
    let _e111 = uv_10;
    let _e117 = seed_12;
    let _e121 = turbN;
    let _e123 = domainWarpP((_e111 + vec2<f32>(0.53f, 0.27f)), 5f, (_e117 + 191f), (0.045f * _e121));
    turbShift = _e123;
    let _e131 = gL;
    let _e138 = ub.u[((_e131 * 8i) + 7i)];
    if (_e138.x == 0f) {
        {
            let _e142 = uv_10;
            let _e143 = turbShift;
            let _e147 = scale;
            let _e148 = seed_12;
            let _e149 = fbm4P((_e142 + (_e143 * 0.6f)), _e147, _e148);
            raw = _e149;
            meanV = 0.5f;
            stdV = 0.12f;
        }
    } else {
        let _e152 = gL;
        let _e159 = ub.u[((_e152 * 8i) + 7i)];
        if (_e159.x == 1f) {
            {
                let _e163 = uv_10;
                let _e164 = uv_10;
                let _e166 = seed_12;
                let _e170 = warpScale;
                let _e172 = domainWarpP(_e164, 3f, (_e166 + 5f), (0.08f * _e170));
                let _e174 = turbShift;
                wuv = ((_e163 + _e172) + _e174);
                let _e177 = wuv;
                let _e178 = scale;
                let _e179 = seed_12;
                let _e182 = turbN;
                let _e184 = voronoiDomeP(_e177, _e178, _e179, mix(0.78f, 0.96f, _e182));
                dome_1 = _e184;
                let _e186 = wuv;
                let _e187 = scale;
                let _e188 = seed_12;
                let _e191 = fbm4P(_e186, _e187, (_e188 + 31f));
                lobe = _e191;
                let _e193 = uv_10;
                let _e195 = seed_12;
                let _e198 = fbm4P(_e193, 2f, (_e195 + 67f));
                moist = _e198;
                let _e200 = dome_1;
                let _e203 = lobe;
                let _e207 = moist;
                raw = (((_e200 * 0.52f) + (_e203 * 0.28f)) + (_e207 * 0.2f));
                meanV = 0.48f;
                stdV = 0.145f;
            }
        } else {
            let _e213 = gL;
            let _e220 = ub.u[((_e213 * 8i) + 7i)];
            if (_e220.x == 2f) {
                {
                    let _e224 = uv_10;
                    let _e225 = uv_10;
                    let _e227 = seed_12;
                    let _e231 = warpScale;
                    let _e233 = domainWarpP(_e225, 2f, (_e227 + 9f), (0.1f * _e231));
                    let _e235 = turbShift;
                    wuv_1 = ((_e224 + _e233) + _e235);
                    let _e238 = wuv_1;
                    let _e240 = scale;
                    let _e244 = seed_12;
                    let _e247 = turbN;
                    let _e249 = voronoiDomeP(_e238, max(3f, (_e240 * 0.78f)), _e244, mix(0.82f, 0.98f, _e247));
                    dome_2 = _e249;
                    let _e251 = wuv_1;
                    let _e252 = scale;
                    let _e255 = seed_12;
                    let _e260 = turbN;
                    let _e262 = voronoiDomeP(_e251, (_e252 * 1.5f), (_e255 + 19f), mix(0.78f, 0.96f, _e260));
                    turret = _e262;
                    let _e264 = wuv_1;
                    let _e265 = scale;
                    let _e266 = seed_12;
                    let _e269 = fbm4P(_e264, _e265, (_e266 + 43f));
                    lobe_1 = _e269;
                    let _e271 = dome_2;
                    let _e274 = turret;
                    let _e278 = lobe_1;
                    raw = (((_e271 * 0.48f) + (_e274 * 0.22f)) + (_e278 * 0.3f));
                    meanV = 0.49f;
                    stdV = 0.14f;
                }
            } else {
                let _e284 = gL;
                let _e291 = ub.u[((_e284 * 8i) + 7i)];
                if (_e291.x == 3f) {
                    {
                        let _e295 = uv_10;
                        let _e296 = uv_10;
                        let _e298 = seed_12;
                        let _e302 = warpScale;
                        let _e304 = domainWarpP(_e296, 2f, (_e298 + 13f), (0.11f * _e302));
                        let _e306 = turbShift;
                        wuv_2 = ((_e295 + _e304) + _e306);
                        let _e309 = wuv_2;
                        let _e311 = scale;
                        let _e315 = seed_12;
                        let _e318 = turbN;
                        let _e320 = voronoiDomeP(_e309, max(2f, (_e311 * 0.55f)), _e315, mix(0.74f, 0.94f, _e318));
                        core = _e320;
                        let _e322 = wuv_2;
                        let _e324 = seed_12;
                        let _e327 = fbm4P(_e322, 3f, (_e324 + 53f));
                        shelf = _e327;
                        let _e329 = core;
                        let _e332 = shelf;
                        raw = ((_e329 * 0.62f) + (_e332 * 0.38f));
                        meanV = 0.47f;
                        stdV = 0.165f;
                    }
                } else {
                    let _e338 = gL;
                    let _e345 = ub.u[((_e338 * 8i) + 7i)];
                    if (_e345.x == 4f) {
                        {
                            let _e349 = uv_10;
                            let _e350 = uv_10;
                            let _e352 = seed_12;
                            let _e356 = warpScale;
                            let _e358 = domainWarpP(_e350, 2f, (_e352 + 13f), (0.09f * _e356));
                            let _e360 = turbShift;
                            wuv_3 = ((_e349 + _e358) + (_e360 * 0.8f));
                            let _e365 = wuv_3;
                            let _e367 = scale;
                            let _e371 = seed_12;
                            let _e374 = turbN;
                            let _e376 = voronoiDomeP(_e365, max(2f, (_e367 * 0.55f)), _e371, mix(0.72f, 0.92f, _e374));
                            core_1 = _e376;
                            let _e378 = wuv_3;
                            let _e379 = wPerp;
                            let _e381 = seed_12;
                            let _e384 = directionalWaveP(_e378, _e379, 3f, (_e381 * 1.7f));
                            plume = _e384;
                            let _e386 = wuv_3;
                            let _e392 = seed_12;
                            let _e395 = fbm4P((_e386 + vec2<f32>(0.23f, 0.17f)), 4f, (_e392 + 173f));
                            eddy = _e395;
                            let _e397 = wuv_3;
                            let _e399 = seed_12;
                            let _e402 = fbm4P(_e397, 4f, (_e399 + 83f));
                            wisp = _e402;
                            let _e405 = effWave;
                            wPlume = (0.2f * _e405);
                            let _e408 = core_1;
                            let _e411 = plume;
                            let _e412 = wPlume;
                            let _e415 = eddy;
                            let _e417 = wPlume;
                            let _e421 = wisp;
                            raw = ((((_e408 * 0.5f) + (_e411 * _e412)) + (_e415 * (0.2f - _e417))) + (_e421 * 0.3f));
                            meanV = 0.49f;
                            stdV = 0.15f;
                        }
                    } else {
                        let _e427 = gL;
                        let _e434 = ub.u[((_e427 * 8i) + 7i)];
                        if (_e434.x == 5f) {
                            {
                                let _e438 = uv_10;
                                let _e439 = uv_10;
                                let _e441 = seed_12;
                                let _e445 = warpScale;
                                let _e447 = domainWarpP(_e439, 3f, (_e441 + 23f), (0.075f * _e445));
                                let _e449 = turbShift;
                                wuv_4 = ((_e438 + _e447) + _e449);
                                let _e452 = wuv_4;
                                let _e453 = scale;
                                let _e454 = seed_12;
                                let _e457 = turbN;
                                let _e459 = voronoiDomeP(_e452, _e453, _e454, mix(0.68f, 0.95f, _e457));
                                cell = _e459;
                                let _e461 = wuv_4;
                                let _e462 = wPerp;
                                let _e464 = scale;
                                let _e468 = seed_12;
                                let _e471 = directionalWaveP(_e461, _e462, max(4f, (_e464 * 0.85f)), (_e468 * 2.1f));
                                roll = _e471;
                                let _e473 = wuv_4;
                                let _e479 = scale;
                                let _e483 = seed_12;
                                let _e486 = fbm4P((_e473 + vec2<f32>(0.31f, 0.19f)), max(4f, (_e479 * 0.85f)), (_e483 + 149f));
                                eddy_1 = _e486;
                                let _e488 = uv_10;
                                let _e489 = turbShift;
                                let _e494 = seed_12;
                                let _e497 = fbm4P((_e488 + (_e489 * 0.5f)), 3f, (_e494 + 47f));
                                sheet = _e497;
                                let _e500 = effWave;
                                wRoll = (0.2f * _e500);
                                let _e503 = cell;
                                let _e506 = roll;
                                let _e507 = wRoll;
                                let _e510 = eddy_1;
                                let _e512 = wRoll;
                                let _e516 = sheet;
                                raw = ((((_e503 * 0.45f) + (_e506 * _e507)) + (_e510 * (0.2f - _e512))) + (_e516 * 0.35f));
                                meanV = 0.5f;
                                stdV = 0.135f;
                            }
                        } else {
                            let _e522 = gL;
                            let _e529 = ub.u[((_e522 * 8i) + 7i)];
                            if (_e529.x == 6f) {
                                {
                                    let _e533 = uv_10;
                                    let _e534 = uv_10;
                                    let _e536 = seed_12;
                                    let _e540 = warpScale;
                                    let _e542 = domainWarpP(_e534, 4f, (_e536 + 29f), (0.06f * _e540));
                                    let _e544 = turbShift;
                                    wuv_5 = ((_e533 + _e542) + _e544);
                                    let _e547 = wuv_5;
                                    let _e548 = scale;
                                    let _e549 = seed_12;
                                    let _e552 = turbN;
                                    let _e554 = voronoiDomeP(_e547, _e548, _e549, mix(0.64f, 0.95f, _e552));
                                    cell_1 = _e554;
                                    let _e556 = wuv_5;
                                    let _e557 = wPerp;
                                    let _e559 = scale;
                                    let _e563 = seed_12;
                                    let _e566 = directionalWaveP(_e556, _e557, max(6f, (_e559 * 1.1f)), (_e563 * 1.3f));
                                    ripple = _e566;
                                    let _e568 = wuv_5;
                                    let _e574 = scale;
                                    let _e578 = seed_12;
                                    let _e581 = fbm4P((_e568 + vec2<f32>(0.41f, 0.29f)), max(5f, (_e574 * 0.9f)), (_e578 + 157f));
                                    eddy_2 = _e581;
                                    let _e583 = uv_10;
                                    let _e584 = turbShift;
                                    let _e589 = seed_12;
                                    let _e592 = fbm4P((_e583 + (_e584 * 0.5f)), 3f, (_e589 + 61f));
                                    patchM = _e592;
                                    let _e595 = effWave;
                                    wRip = (0.24f * _e595);
                                    let _e598 = cell_1;
                                    let _e601 = ripple;
                                    let _e602 = wRip;
                                    let _e605 = eddy_2;
                                    let _e607 = wRip;
                                    let _e611 = patchM;
                                    raw = ((((_e598 * 0.44f) + (_e601 * _e602)) + (_e605 * (0.24f - _e607))) + (_e611 * 0.32f));
                                    meanV = 0.5f;
                                    stdV = 0.132f;
                                }
                            } else {
                                let _e617 = gL;
                                let _e624 = ub.u[((_e617 * 8i) + 7i)];
                                if (_e624.x == 7f) {
                                    {
                                        let _e628 = uv_10;
                                        let _e630 = seed_12;
                                        let _e636 = turbN;
                                        let _e639 = domainWarpP(_e628, 2f, (_e630 + 37f), (0.14f * mix(0.85f, 1.55f, _e636)));
                                        swarp = _e639;
                                        let _e641 = uv_10;
                                        let _e642 = swarp;
                                        let _e644 = turbShift;
                                        wuv_6 = ((_e641 + _e642) + (_e644 * 0.7f));
                                        let _e649 = wuv_6;
                                        let _e650 = wPerp;
                                        let _e652 = scale;
                                        let _e656 = seed_12;
                                        let _e659 = directionalWaveP(_e649, _e650, max(5f, (_e652 * 1.15f)), (_e656 * 3.1f));
                                        streak1_ = _e659;
                                        let _e661 = wuv_6;
                                        let _e662 = swarp;
                                        let _e666 = wPerp;
                                        let _e668 = scale;
                                        let _e672 = seed_12;
                                        let _e675 = directionalWaveP((_e661 + (_e662 * 0.5f)), _e666, max(9f, (_e668 * 2.1f)), (_e672 * 5.7f));
                                        streak2_ = _e675;
                                        let _e677 = wuv_6;
                                        let _e678 = windDir;
                                        let _e680 = seed_12;
                                        let _e683 = directionalWaveP(_e677, _e678, 2f, (_e680 * 1.9f));
                                        along = _e683;
                                        let _e685 = wuv_6;
                                        let _e687 = scale;
                                        let _e691 = seed_12;
                                        let _e694 = fbm4P(_e685, max(4f, (_e687 * 0.85f)), (_e691 + 89f));
                                        fibrilIso = _e694;
                                        let _e696 = wPerp;
                                        aI = floor(((_e696 * 6f) + vec2(0.5f)));
                                        let _e704 = windDir;
                                        bI = floor((_e704 + vec2(0.5f)));
                                        let _e710 = aI;
                                        let _e712 = bI;
                                        let _e715 = aI;
                                        let _e717 = bI;
                                        if (abs(((_e710.x * _e712.y) - (_e715.y * _e717.x))) < 0.5f) {
                                            let _e724 = aI;
                                            let _e727 = aI;
                                            if (abs(_e724.x) > abs(_e727.y)) {
                                                local = vec2<f32>(0f, 1f);
                                            } else {
                                                local = vec2<f32>(1f, 0f);
                                            }
                                            let _e738 = local;
                                            bI = _e738;
                                        }
                                        let _e739 = wuv_6;
                                        let _e740 = aI;
                                        let _e742 = wuv_6;
                                        let _e743 = bI;
                                        let _e747 = seed_12;
                                        let _e750 = fbm4P(vec2<f32>(dot(_e739, _e740), dot(_e742, _e743)), 2f, (_e747 + 97f));
                                        fiber = _e750;
                                        let _e752 = fibrilIso;
                                        let _e753 = fiber;
                                        fibril = mix(_e752, _e753, 0.75f);
                                        let _e761 = effWave;
                                        let _e765 = turbN;
                                        ciCoh = mix(0.38f, 0.92f, clamp(((0.32f + (0.68f * _e761)) - (0.32f * _e765)), 0f, 1f));
                                        let _e774 = ciCoh;
                                        wS1_ = (0.4f * _e774);
                                        let _e778 = ciCoh;
                                        wS2_ = (0.22f * _e778);
                                        let _e781 = streak1_;
                                        let _e782 = wS1_;
                                        let _e784 = streak2_;
                                        let _e785 = wS2_;
                                        let _e788 = fibril;
                                        let _e790 = wS1_;
                                        let _e792 = wS2_;
                                        let _e799 = along;
                                        let _e800 = ciCoh;
                                        feather = ((((_e781 * _e782) + (_e784 * _e785)) + (_e788 * ((1f - _e790) - _e792))) * (0.72f + (0.28f * mix(0.5f, _e799, _e800))));
                                        let _e806 = uv_10;
                                        let _e808 = seed_12;
                                        let _e811 = fbm4P(_e806, 2f, (_e808 + 131f));
                                        veilSheet = _e811;
                                        let _e813 = feather;
                                        let _e814 = veilSheet;
                                        let _e815 = gL;
                                        let _e822 = ub.u[((_e815 * 8i) + 4i)];
                                        raw = mix(_e813, _e814, clamp(_e822.x, 0f, 0.75f));
                                        meanV = 0.46f;
                                        stdV = 0.135f;
                                    }
                                } else {
                                    let _e830 = gL;
                                    let _e837 = ub.u[((_e830 * 8i) + 7i)];
                                    if (_e837.x == 8f) {
                                        {
                                            let _e841 = uv_10;
                                            let _e842 = uv_10;
                                            let _e844 = seed_12;
                                            let _e848 = warpScale;
                                            let _e850 = domainWarpP(_e842, 2f, (_e844 + 41f), (0.06f * _e848));
                                            let _e852 = turbShift;
                                            wuv_7 = ((_e841 + _e850) + (_e852 * 0.6f));
                                            let _e857 = wuv_7;
                                            let _e859 = seed_12;
                                            let _e860 = fbm4P(_e857, 2f, _e859);
                                            base = _e860;
                                            let _e862 = uv_10;
                                            let _e863 = turbShift;
                                            let _e868 = seed_12;
                                            let _e871 = fbm4P((_e862 + (_e863 * 0.4f)), 5f, (_e868 + 73f));
                                            fine = _e871;
                                            let _e873 = base;
                                            let _e876 = fine;
                                            raw = ((_e873 * 0.72f) + (_e876 * 0.28f));
                                            meanV = 0.5f;
                                            stdV = 0.115f;
                                        }
                                    } else {
                                        let _e882 = gL;
                                        let _e889 = ub.u[((_e882 * 8i) + 7i)];
                                        if (_e889.x == 9f) {
                                            {
                                                let _e893 = uv_10;
                                                let _e894 = uv_10;
                                                let _e896 = seed_12;
                                                let _e900 = warpScale;
                                                let _e902 = domainWarpP(_e894, 2f, (_e896 + 59f), (0.07f * _e900));
                                                let _e904 = turbShift;
                                                wuv_8 = ((_e893 + _e902) + (_e904 * 0.6f));
                                                let _e909 = wuv_8;
                                                let _e911 = seed_12;
                                                let _e912 = fbm4P(_e909, 3f, _e911);
                                                base_1 = _e912;
                                                let _e914 = wuv_8;
                                                let _e915 = wPerp;
                                                let _e917 = seed_12;
                                                let _e920 = directionalWaveP(_e914, _e915, 4f, (_e917 * 2.3f));
                                                stria = _e920;
                                                let _e922 = wuv_8;
                                                let _e928 = seed_12;
                                                let _e931 = fbm4P((_e922 + vec2<f32>(0.17f, 0.39f)), 4f, (_e928 + 179f));
                                                eddy_3 = _e931;
                                                let _e934 = effWave;
                                                wStria = (0.2f * _e934);
                                                let _e937 = base_1;
                                                let _e940 = stria;
                                                let _e941 = wStria;
                                                let _e944 = eddy_3;
                                                let _e946 = wStria;
                                                raw = (((_e937 * 0.8f) + (_e940 * _e941)) + (_e944 * (0.2f - _e946)));
                                                meanV = 0.5f;
                                                stdV = 0.118f;
                                            }
                                        } else {
                                            let _e952 = gL;
                                            let _e959 = ub.u[((_e952 * 8i) + 7i)];
                                            if (_e959.x == 10f) {
                                                {
                                                    let _e963 = uv_10;
                                                    let _e964 = uv_10;
                                                    let _e966 = seed_12;
                                                    let _e970 = warpScale;
                                                    let _e972 = domainWarpP(_e964, 2f, (_e966 + 79f), (0.08f * _e970));
                                                    let _e974 = turbShift;
                                                    wuv_9 = ((_e963 + _e972) + (_e974 * 0.8f));
                                                    let _e979 = wuv_9;
                                                    let _e981 = seed_12;
                                                    let _e982 = fbm4P(_e979, 2f, _e981);
                                                    base_2 = _e982;
                                                    let _e984 = wuv_9;
                                                    let _e985 = wPerp;
                                                    let _e987 = seed_12;
                                                    let _e990 = directionalWaveP(_e984, _e985, 3f, (_e987 * 1.1f));
                                                    band = _e990;
                                                    let _e992 = wuv_9;
                                                    let _e998 = seed_12;
                                                    let _e1001 = fbm4P((_e992 + vec2<f32>(0.29f, 0.13f)), 4f, (_e998 + 181f));
                                                    eddy_4 = _e1001;
                                                    let _e1003 = wuv_9;
                                                    let _e1005 = seed_12;
                                                    let _e1010 = turbN;
                                                    let _e1012 = voronoiDomeP(_e1003, 4f, (_e1005 + 97f), mix(0.72f, 0.94f, _e1010));
                                                    cell_2 = _e1012;
                                                    let _e1015 = effWave;
                                                    wBand = (0.22f * _e1015);
                                                    let _e1018 = base_2;
                                                    let _e1021 = band;
                                                    let _e1022 = wBand;
                                                    let _e1025 = eddy_4;
                                                    let _e1027 = wBand;
                                                    let _e1031 = cell_2;
                                                    raw = ((((_e1018 * 0.58f) + (_e1021 * _e1022)) + (_e1025 * (0.22f - _e1027))) + (_e1031 * 0.2f));
                                                    meanV = 0.5f;
                                                    stdV = 0.125f;
                                                }
                                            } else {
                                                {
                                                    let _e1037 = uv_10;
                                                    let _e1038 = uv_10;
                                                    let _e1040 = seed_12;
                                                    let _e1044 = warpScale;
                                                    let _e1046 = domainWarpP(_e1038, 2f, (_e1040 + 109f), (0.05f * _e1044));
                                                    let _e1048 = turbShift;
                                                    wuv_10 = ((_e1037 + _e1046) + (_e1048 * 0.5f));
                                                    let _e1053 = wuv_10;
                                                    let _e1055 = seed_12;
                                                    let _e1056 = fbm4P(_e1053, 2f, _e1055);
                                                    base_3 = _e1056;
                                                    let _e1058 = wuv_10;
                                                    let _e1059 = wPerp;
                                                    let _e1061 = seed_12;
                                                    let _e1064 = directionalWaveP(_e1058, _e1059, 3f, (_e1061 * 2.9f));
                                                    sheen = _e1064;
                                                    let _e1066 = wuv_10;
                                                    let _e1072 = seed_12;
                                                    let _e1075 = fbm4P((_e1066 + vec2<f32>(0.37f, 0.11f)), 3f, (_e1072 + 193f));
                                                    eddy_5 = _e1075;
                                                    let _e1078 = effWave;
                                                    wSheen = (0.15f * _e1078);
                                                    let _e1081 = base_3;
                                                    let _e1084 = sheen;
                                                    let _e1085 = wSheen;
                                                    let _e1088 = eddy_5;
                                                    let _e1090 = wSheen;
                                                    raw = (((_e1081 * 0.85f) + (_e1084 * _e1085)) + (_e1088 * (0.15f - _e1090)));
                                                    meanV = 0.5f;
                                                    stdV = 0.112f;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let _e1096 = raw;
    gOut = vec4(clamp(_e1096, 0f, 1f));
    return;
}

fn main_1() {
    var o: vec4<f32> = vec4(0f);

    gL = 0i;
    let _e12 = gL;
    let _e19 = ub.u[((_e12 * 8i) + 0i)];
    if (_e19.x > 0.001f) {
        {
            bodyMain();
            let _e24 = gOut;
            o.x = _e24.x;
        }
    }
    gL = 1i;
    let _e27 = gL;
    let _e34 = ub.u[((_e27 * 8i) + 0i)];
    if (_e34.x > 0.001f) {
        {
            bodyMain();
            let _e39 = gOut;
            o.y = _e39.x;
        }
    }
    gL = 2i;
    let _e42 = gL;
    let _e49 = ub.u[((_e42 * 8i) + 0i)];
    if (_e49.x > 0.001f) {
        {
            bodyMain();
            let _e54 = gOut;
            o.z = _e54.x;
        }
    }
    gL = 3i;
    let _e57 = gL;
    let _e64 = ub.u[((_e57 * 8i) + 0i)];
    if (_e64.x > 0.001f) {
        {
            bodyMain();
            let _e69 = gOut;
            o.w = _e69.x;
        }
    }
    let _e71 = o;
    fragColor = _e71;
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e16 = fragColor;
    return FragmentOutput(_e16);
}
`,
};

export const WEATHER_TILE: GeneratedPass = {
  uniforms: {"uCover":[0,1],"uSeed":[1,1],"uWindDir":[2,2],"uScale":[3,1],"uDPow":[4,1],"uVeil":[5,1],"uTurb":[6,1],"uWaveCoh":[7,1],"uLane":[8,4],"uUseCdf":[9,1],"uGenusType":[10,1]},
  count: 44,
  stride: 11,
  textures: {"uCdf":1},
  wgsl: /* wgsl */ `struct UB {
    u: array<vec4<f32>, 44>,
}

struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

const TAU: f32 = 6.2831855f;

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
var<private> gOut: vec4<f32>;
var<private> gL: i32;
@group(0) @binding(0)
var<uniform> ub: UB;
@group(0) @binding(1)
var uCdf: texture_2d<f32>;
@group(0) @binding(2)
var uCdf_s: sampler;

fn fastTanh(x: f32) -> f32 {
    var x_1: f32;
    var e: f32;

    x_1 = x;
    let _e13 = x_1;
    e = exp((2f * clamp(_e13, -6f, 6f)));
    let _e21 = e;
    let _e24 = e;
    return ((_e21 - 1f) / (_e24 + 1f));
}

fn normalCdf(z: f32) -> f32 {
    var z_1: f32;

    z_1 = z;
    let _e15 = z_1;
    let _e19 = z_1;
    let _e21 = z_1;
    let _e25 = fastTanh(((0.7978846f * _e15) * (1f + ((0.044715f * _e19) * _e21))));
    return (0.5f + (0.5f * _e25));
}

fn wrapCell(p: vec2<f32>, period: f32) -> vec2<f32> {
    var p_1: vec2<f32>;
    var period_1: f32;

    p_1 = p;
    period_1 = period;
    let _e14 = p_1;
    let _e15 = period_1;
    let _e16 = vec2(_e15);
    let _e21 = period_1;
    let _e23 = ((_e14 - (floor((_e14 / _e16)) * _e16)) + vec2(_e21));
    let _e24 = period_1;
    let _e25 = vec2(_e24);
    return (_e23 - (floor((_e23 / _e25)) * _e25));
}

fn hash21p(p_2: vec2<f32>, period_2: f32, seed: f32) -> f32 {
    var p_3: vec2<f32>;
    var period_3: f32;
    var seed_1: f32;
    var w: vec2<f32>;
    var p3_: vec3<f32>;

    p_3 = p_2;
    period_3 = period_2;
    seed_1 = seed;
    let _e16 = p_3;
    let _e17 = period_3;
    let _e18 = wrapCell(_e16, _e17);
    w = _e18;
    let _e20 = w;
    let _e28 = seed_1;
    p3_ = fract(((vec3<f32>(_e20.xyx) * vec3<f32>(0.1031f, 0.103f, 0.0973f)) + vec3((_e28 * 0.137f))));
    let _e35 = p3_;
    let _e36 = p3_;
    let _e37 = p3_;
    p3_ = (_e35 + vec3(dot(_e36, (_e37.yzx + vec3(33.33f)))));
    let _e45 = p3_;
    let _e47 = p3_;
    let _e50 = p3_;
    return fract(((_e45.x + _e47.y) * _e50.z));
}

fn hash22p(p_4: vec2<f32>, period_4: f32, seed_2: f32) -> vec2<f32> {
    var p_5: vec2<f32>;
    var period_5: f32;
    var seed_3: f32;
    var w_1: vec2<f32>;
    var p3_1: vec3<f32>;

    p_5 = p_4;
    period_5 = period_4;
    seed_3 = seed_2;
    let _e16 = p_5;
    let _e17 = period_5;
    let _e18 = wrapCell(_e16, _e17);
    w_1 = _e18;
    let _e20 = w_1;
    let _e28 = seed_3;
    p3_1 = fract(((vec3<f32>(_e20.xyx) * vec3<f32>(0.1031f, 0.103f, 0.0973f)) + vec3((_e28 * 0.173f))));
    let _e35 = p3_1;
    let _e36 = p3_1;
    let _e37 = p3_1;
    p3_1 = (_e35 + vec3(dot(_e36, (_e37.yzx + vec3(33.33f)))));
    let _e45 = p3_1;
    let _e47 = p3_1;
    let _e50 = p3_1;
    return fract(((_e45.xx + _e47.yz) * _e50.zy));
}

fn vnoiseP(uv: vec2<f32>, period_6: f32, seed_4: f32) -> f32 {
    var uv_1: vec2<f32>;
    var period_7: f32;
    var seed_5: f32;
    var p_6: vec2<f32>;
    var i: vec2<f32>;
    var f: vec2<f32>;
    var u: vec2<f32>;
    var a: f32;
    var b: f32;
    var c: f32;
    var d: f32;

    uv_1 = uv;
    period_7 = period_6;
    seed_5 = seed_4;
    let _e16 = uv_1;
    let _e17 = period_7;
    p_6 = (_e16 * _e17);
    let _e20 = p_6;
    i = floor(_e20);
    let _e23 = p_6;
    f = fract(_e23);
    let _e26 = f;
    let _e27 = f;
    let _e31 = f;
    u = ((_e26 * _e27) * (vec2(3f) - (2f * _e31)));
    let _e37 = i;
    let _e38 = period_7;
    let _e39 = seed_5;
    let _e40 = hash21p(_e37, _e38, _e39);
    a = _e40;
    let _e42 = i;
    let _e47 = period_7;
    let _e48 = seed_5;
    let _e49 = hash21p((_e42 + vec2<f32>(1f, 0f)), _e47, _e48);
    b = _e49;
    let _e51 = i;
    let _e56 = period_7;
    let _e57 = seed_5;
    let _e58 = hash21p((_e51 + vec2<f32>(0f, 1f)), _e56, _e57);
    c = _e58;
    let _e60 = i;
    let _e65 = period_7;
    let _e66 = seed_5;
    let _e67 = hash21p((_e60 + vec2<f32>(1f, 1f)), _e65, _e66);
    d = _e67;
    let _e69 = a;
    let _e70 = b;
    let _e71 = u;
    let _e74 = c;
    let _e75 = d;
    let _e76 = u;
    let _e79 = u;
    return mix(mix(_e69, _e70, _e71.x), mix(_e74, _e75, _e76.x), _e79.y);
}

fn fbm4P(uv_2: vec2<f32>, baseP: f32, seed_6: f32) -> f32 {
    var uv_3: vec2<f32>;
    var baseP_1: f32;
    var seed_7: f32;
    var p_7: f32;
    var s: f32 = 0f;

    uv_3 = uv_2;
    baseP_1 = baseP;
    seed_7 = seed_6;
    let _e17 = baseP_1;
    p_7 = max(2f, floor((_e17 + 0.5f)));
    let _e25 = s;
    let _e27 = uv_3;
    let _e28 = p_7;
    let _e29 = seed_7;
    let _e30 = vnoiseP(_e27, _e28, _e29);
    s = (_e25 + (0.5333f * _e30));
    let _e33 = s;
    let _e35 = uv_3;
    let _e36 = p_7;
    let _e39 = seed_7;
    let _e42 = vnoiseP(_e35, (_e36 * 2f), (_e39 + 17.3f));
    s = (_e33 + (0.2667f * _e42));
    let _e45 = s;
    let _e47 = uv_3;
    let _e48 = p_7;
    let _e51 = seed_7;
    let _e54 = vnoiseP(_e47, (_e48 * 4f), (_e51 + 39.1f));
    s = (_e45 + (0.1333f * _e54));
    let _e57 = s;
    let _e59 = uv_3;
    let _e60 = p_7;
    let _e63 = seed_7;
    let _e66 = vnoiseP(_e59, (_e60 * 8f), (_e63 + 71.7f));
    s = (_e57 + (0.0667f * _e66));
    let _e69 = s;
    return _e69;
}

fn domainWarpP(uv_4: vec2<f32>, baseP_2: f32, seed_8: f32, amp: f32) -> vec2<f32> {
    var uv_5: vec2<f32>;
    var baseP_3: f32;
    var seed_9: f32;
    var amp_1: f32;
    var wx: f32;
    var wy: f32;

    uv_5 = uv_4;
    baseP_3 = baseP_2;
    seed_9 = seed_8;
    amp_1 = amp;
    let _e18 = uv_5;
    let _e19 = baseP_3;
    let _e20 = seed_9;
    let _e23 = fbm4P(_e18, _e19, (_e20 + 101f));
    wx = (_e23 - 0.5f);
    let _e27 = uv_5;
    let _e32 = baseP_3;
    let _e33 = seed_9;
    let _e36 = fbm4P((_e27 + vec2<f32>(0.37f, 0.61f)), _e32, (_e33 + 211f));
    wy = (_e36 - 0.5f);
    let _e40 = wx;
    let _e41 = wy;
    let _e43 = amp_1;
    return (vec2<f32>(_e40, _e41) * _e43);
}

fn voronoiDomeP(uv_6: vec2<f32>, baseP_4: f32, seed_10: f32, jitter: f32) -> f32 {
    var uv_7: vec2<f32>;
    var baseP_5: f32;
    var seed_11: f32;
    var jitter_1: f32;
    var period_8: f32;
    var p_8: vec2<f32>;
    var i0_: vec2<f32>;
    var f0_: vec2<f32>;
    var d1_: f32 = 8f;
    var d2_: f32 = 8f;
    var dy: i32 = -1i;
    var dx: i32;
    var nb: vec2<f32>;
    var rnd: vec2<f32>;
    var pt: vec2<f32>;
    var dist: f32;
    var dome: f32;
    var ridge: f32;

    uv_7 = uv_6;
    baseP_5 = baseP_4;
    seed_11 = seed_10;
    jitter_1 = jitter;
    let _e19 = baseP_5;
    period_8 = max(2f, floor((_e19 + 0.5f)));
    let _e25 = uv_7;
    let _e26 = period_8;
    p_8 = (_e25 * _e26);
    let _e29 = p_8;
    i0_ = floor(_e29);
    let _e32 = p_8;
    f0_ = fract(_e32);
    loop {
        let _e42 = dy;
        if !((_e42 <= 1i)) {
            break;
        }
        {
            dx = -1i;
            loop {
                let _e52 = dx;
                if !((_e52 <= 1i)) {
                    break;
                }
                {
                    let _e59 = dx;
                    let _e61 = dy;
                    nb = vec2<f32>(f32(_e59), f32(_e61));
                    let _e65 = i0_;
                    let _e66 = nb;
                    let _e68 = period_8;
                    let _e69 = seed_11;
                    let _e70 = hash22p((_e65 + _e66), _e68, _e69);
                    rnd = _e70;
                    let _e72 = nb;
                    let _e76 = rnd;
                    let _e80 = jitter_1;
                    pt = ((_e72 + vec2(0.5f)) + ((_e76 - vec2(0.5f)) * _e80));
                    let _e84 = pt;
                    let _e85 = f0_;
                    dist = length((_e84 - _e85));
                    let _e89 = dist;
                    let _e90 = d1_;
                    if (_e89 < _e90) {
                        {
                            let _e92 = d1_;
                            d2_ = _e92;
                            let _e93 = dist;
                            d1_ = _e93;
                        }
                    } else {
                        let _e94 = dist;
                        let _e95 = d2_;
                        if (_e94 < _e95) {
                            {
                                let _e97 = dist;
                                d2_ = _e97;
                            }
                        }
                    }
                }
                continuing {
                    let _e56 = dx;
                    dx = (_e56 + 1i);
                }
            }
        }
        continuing {
            let _e46 = dy;
            dy = (_e46 + 1i);
        }
    }
    let _e101 = d1_;
    dome = (1f - smoothstep(0.05f, 0.78f, _e101));
    let _e107 = d2_;
    let _e108 = d1_;
    ridge = smoothstep(0f, 0.35f, (_e107 - _e108));
    let _e112 = dome;
    let _e113 = dome;
    let _e116 = ridge;
    return mix(_e112, (_e113 * (0.65f + (0.35f * _e116))), 0.35f);
}

fn directionalWaveP(uv_8: vec2<f32>, dir: vec2<f32>, freq: f32, phase: f32) -> f32 {
    var uv_9: vec2<f32>;
    var dir_1: vec2<f32>;
    var freq_1: f32;
    var phase_1: f32;
    var k: vec2<f32>;

    uv_9 = uv_8;
    dir_1 = dir;
    freq_1 = freq;
    phase_1 = phase;
    let _e18 = dir_1;
    let _e19 = freq_1;
    k = floor(((_e18 * _e19) + vec2(0.5f)));
    let _e26 = k;
    let _e27 = k;
    if (dot(_e26, _e27) < 0.5f) {
        k = vec2<f32>(1f, 0f);
    }
    let _e36 = uv_9;
    let _e37 = k;
    let _e40 = phase_1;
    return (0.5f + (0.5f * sin(((TAU * dot(_e36, _e37)) + _e40))));
}

fn bodyMain() {
    var uv_10: vec2<f32>;
    var windDir: vec2<f32>;
    var wPerp: vec2<f32>;
    var seed_12: f32;
    var scale: f32;
    var turbN: f32;
    var warpScale: f32;
    var wavePatch: f32;
    var effWave: f32;
    var turbShift: vec2<f32>;
    var raw: f32 = 0.5f;
    var meanV: f32 = 0.5f;
    var stdV: f32 = 0.125f;
    var wuv: vec2<f32>;
    var dome_1: f32;
    var lobe: f32;
    var moist: f32;
    var wuv_1: vec2<f32>;
    var dome_2: f32;
    var turret: f32;
    var lobe_1: f32;
    var wuv_2: vec2<f32>;
    var core: f32;
    var shelf: f32;
    var wuv_3: vec2<f32>;
    var core_1: f32;
    var plume: f32;
    var eddy: f32;
    var wisp: f32;
    var wPlume: f32;
    var wuv_4: vec2<f32>;
    var cell: f32;
    var roll: f32;
    var eddy_1: f32;
    var sheet: f32;
    var wRoll: f32;
    var wuv_5: vec2<f32>;
    var cell_1: f32;
    var ripple: f32;
    var eddy_2: f32;
    var patchM: f32;
    var wRip: f32;
    var swarp: vec2<f32>;
    var wuv_6: vec2<f32>;
    var streak1_: f32;
    var streak2_: f32;
    var along: f32;
    var fibrilIso: f32;
    var aI: vec2<f32>;
    var bI: vec2<f32>;
    var local: vec2<f32>;
    var fiber: f32;
    var fibril: f32;
    var ciCoh: f32;
    var wS1_: f32;
    var wS2_: f32;
    var feather: f32;
    var veilSheet: f32;
    var wuv_7: vec2<f32>;
    var base: f32;
    var fine: f32;
    var wuv_8: vec2<f32>;
    var base_1: f32;
    var stria: f32;
    var eddy_3: f32;
    var wStria: f32;
    var wuv_9: vec2<f32>;
    var base_2: f32;
    var band: f32;
    var eddy_4: f32;
    var cell_2: f32;
    var wBand: f32;
    var wuv_10: vec2<f32>;
    var base_3: f32;
    var sheen: f32;
    var eddy_5: f32;
    var wSheen: f32;
    var cdfU: f32;
    var approxU: f32;
    var u_1: f32;
    var thr: f32;
    var val: f32 = 0f;
    var t: f32;

    let _e10 = gL;
    let _e17 = ub.u[((_e10 * 11i) + 0i)];
    if (_e17.x <= 0.001f) {
        {
            gOut = vec4(0f);
            return;
        }
    }
    let _e23 = vUv_1;
    uv_10 = _e23;
    let _e25 = gL;
    let _e32 = ub.u[((_e25 * 11i) + 2i)];
    windDir = _e32.xy;
    let _e35 = windDir;
    let _e38 = windDir;
    wPerp = vec2<f32>(-(_e35.y), _e38.x);
    let _e42 = gL;
    let _e49 = ub.u[((_e42 * 11i) + 1i)];
    seed_12 = _e49.x;
    let _e52 = gL;
    let _e59 = ub.u[((_e52 * 11i) + 3i)];
    scale = _e59.x;
    let _e62 = gL;
    let _e69 = ub.u[((_e62 * 11i) + 6i)];
    turbN = clamp(_e69.x, 0f, 1f);
    let _e77 = turbN;
    warpScale = mix(0.65f, 2.2f, _e77);
    let _e82 = uv_10;
    let _e88 = seed_12;
    let _e91 = fbm4P((_e82 + vec2<f32>(0.19f, 0.43f)), 2f, (_e88 + 163f));
    wavePatch = smoothstep(0.36f, 0.72f, _e91);
    let _e94 = gL;
    let _e101 = ub.u[((_e94 * 11i) + 7i)];
    let _e108 = wavePatch;
    effWave = (clamp(_e101.x, 0f, 1f) * (0.18f + (0.82f * _e108)));
    let _e113 = uv_10;
    let _e119 = seed_12;
    let _e123 = turbN;
    let _e125 = domainWarpP((_e113 + vec2<f32>(0.53f, 0.27f)), 5f, (_e119 + 191f), (0.045f * _e123));
    turbShift = _e125;
    let _e133 = gL;
    let _e140 = ub.u[((_e133 * 11i) + 10i)];
    if (_e140.x == 0f) {
        {
            let _e144 = uv_10;
            let _e145 = turbShift;
            let _e149 = scale;
            let _e150 = seed_12;
            let _e151 = fbm4P((_e144 + (_e145 * 0.6f)), _e149, _e150);
            raw = _e151;
            meanV = 0.5f;
            stdV = 0.12f;
        }
    } else {
        let _e154 = gL;
        let _e161 = ub.u[((_e154 * 11i) + 10i)];
        if (_e161.x == 1f) {
            {
                let _e165 = uv_10;
                let _e166 = uv_10;
                let _e168 = seed_12;
                let _e172 = warpScale;
                let _e174 = domainWarpP(_e166, 3f, (_e168 + 5f), (0.08f * _e172));
                let _e176 = turbShift;
                wuv = ((_e165 + _e174) + _e176);
                let _e179 = wuv;
                let _e180 = scale;
                let _e181 = seed_12;
                let _e184 = turbN;
                let _e186 = voronoiDomeP(_e179, _e180, _e181, mix(0.78f, 0.96f, _e184));
                dome_1 = _e186;
                let _e188 = wuv;
                let _e189 = scale;
                let _e190 = seed_12;
                let _e193 = fbm4P(_e188, _e189, (_e190 + 31f));
                lobe = _e193;
                let _e195 = uv_10;
                let _e197 = seed_12;
                let _e200 = fbm4P(_e195, 2f, (_e197 + 67f));
                moist = _e200;
                let _e202 = dome_1;
                let _e205 = lobe;
                let _e209 = moist;
                raw = (((_e202 * 0.52f) + (_e205 * 0.28f)) + (_e209 * 0.2f));
                meanV = 0.48f;
                stdV = 0.145f;
            }
        } else {
            let _e215 = gL;
            let _e222 = ub.u[((_e215 * 11i) + 10i)];
            if (_e222.x == 2f) {
                {
                    let _e226 = uv_10;
                    let _e227 = uv_10;
                    let _e229 = seed_12;
                    let _e233 = warpScale;
                    let _e235 = domainWarpP(_e227, 2f, (_e229 + 9f), (0.1f * _e233));
                    let _e237 = turbShift;
                    wuv_1 = ((_e226 + _e235) + _e237);
                    let _e240 = wuv_1;
                    let _e242 = scale;
                    let _e246 = seed_12;
                    let _e249 = turbN;
                    let _e251 = voronoiDomeP(_e240, max(3f, (_e242 * 0.78f)), _e246, mix(0.82f, 0.98f, _e249));
                    dome_2 = _e251;
                    let _e253 = wuv_1;
                    let _e254 = scale;
                    let _e257 = seed_12;
                    let _e262 = turbN;
                    let _e264 = voronoiDomeP(_e253, (_e254 * 1.5f), (_e257 + 19f), mix(0.78f, 0.96f, _e262));
                    turret = _e264;
                    let _e266 = wuv_1;
                    let _e267 = scale;
                    let _e268 = seed_12;
                    let _e271 = fbm4P(_e266, _e267, (_e268 + 43f));
                    lobe_1 = _e271;
                    let _e273 = dome_2;
                    let _e276 = turret;
                    let _e280 = lobe_1;
                    raw = (((_e273 * 0.48f) + (_e276 * 0.22f)) + (_e280 * 0.3f));
                    meanV = 0.49f;
                    stdV = 0.14f;
                }
            } else {
                let _e286 = gL;
                let _e293 = ub.u[((_e286 * 11i) + 10i)];
                if (_e293.x == 3f) {
                    {
                        let _e297 = uv_10;
                        let _e298 = uv_10;
                        let _e300 = seed_12;
                        let _e304 = warpScale;
                        let _e306 = domainWarpP(_e298, 2f, (_e300 + 13f), (0.11f * _e304));
                        let _e308 = turbShift;
                        wuv_2 = ((_e297 + _e306) + _e308);
                        let _e311 = wuv_2;
                        let _e313 = scale;
                        let _e317 = seed_12;
                        let _e320 = turbN;
                        let _e322 = voronoiDomeP(_e311, max(2f, (_e313 * 0.55f)), _e317, mix(0.74f, 0.94f, _e320));
                        core = _e322;
                        let _e324 = wuv_2;
                        let _e326 = seed_12;
                        let _e329 = fbm4P(_e324, 3f, (_e326 + 53f));
                        shelf = _e329;
                        let _e331 = core;
                        let _e334 = shelf;
                        raw = ((_e331 * 0.62f) + (_e334 * 0.38f));
                        meanV = 0.47f;
                        stdV = 0.165f;
                    }
                } else {
                    let _e340 = gL;
                    let _e347 = ub.u[((_e340 * 11i) + 10i)];
                    if (_e347.x == 4f) {
                        {
                            let _e351 = uv_10;
                            let _e352 = uv_10;
                            let _e354 = seed_12;
                            let _e358 = warpScale;
                            let _e360 = domainWarpP(_e352, 2f, (_e354 + 13f), (0.09f * _e358));
                            let _e362 = turbShift;
                            wuv_3 = ((_e351 + _e360) + (_e362 * 0.8f));
                            let _e367 = wuv_3;
                            let _e369 = scale;
                            let _e373 = seed_12;
                            let _e376 = turbN;
                            let _e378 = voronoiDomeP(_e367, max(2f, (_e369 * 0.55f)), _e373, mix(0.72f, 0.92f, _e376));
                            core_1 = _e378;
                            let _e380 = wuv_3;
                            let _e381 = wPerp;
                            let _e383 = seed_12;
                            let _e386 = directionalWaveP(_e380, _e381, 3f, (_e383 * 1.7f));
                            plume = _e386;
                            let _e388 = wuv_3;
                            let _e394 = seed_12;
                            let _e397 = fbm4P((_e388 + vec2<f32>(0.23f, 0.17f)), 4f, (_e394 + 173f));
                            eddy = _e397;
                            let _e399 = wuv_3;
                            let _e401 = seed_12;
                            let _e404 = fbm4P(_e399, 4f, (_e401 + 83f));
                            wisp = _e404;
                            let _e407 = effWave;
                            wPlume = (0.2f * _e407);
                            let _e410 = core_1;
                            let _e413 = plume;
                            let _e414 = wPlume;
                            let _e417 = eddy;
                            let _e419 = wPlume;
                            let _e423 = wisp;
                            raw = ((((_e410 * 0.5f) + (_e413 * _e414)) + (_e417 * (0.2f - _e419))) + (_e423 * 0.3f));
                            meanV = 0.49f;
                            stdV = 0.15f;
                        }
                    } else {
                        let _e429 = gL;
                        let _e436 = ub.u[((_e429 * 11i) + 10i)];
                        if (_e436.x == 5f) {
                            {
                                let _e440 = uv_10;
                                let _e441 = uv_10;
                                let _e443 = seed_12;
                                let _e447 = warpScale;
                                let _e449 = domainWarpP(_e441, 3f, (_e443 + 23f), (0.075f * _e447));
                                let _e451 = turbShift;
                                wuv_4 = ((_e440 + _e449) + _e451);
                                let _e454 = wuv_4;
                                let _e455 = scale;
                                let _e456 = seed_12;
                                let _e459 = turbN;
                                let _e461 = voronoiDomeP(_e454, _e455, _e456, mix(0.68f, 0.95f, _e459));
                                cell = _e461;
                                let _e463 = wuv_4;
                                let _e464 = wPerp;
                                let _e466 = scale;
                                let _e470 = seed_12;
                                let _e473 = directionalWaveP(_e463, _e464, max(4f, (_e466 * 0.85f)), (_e470 * 2.1f));
                                roll = _e473;
                                let _e475 = wuv_4;
                                let _e481 = scale;
                                let _e485 = seed_12;
                                let _e488 = fbm4P((_e475 + vec2<f32>(0.31f, 0.19f)), max(4f, (_e481 * 0.85f)), (_e485 + 149f));
                                eddy_1 = _e488;
                                let _e490 = uv_10;
                                let _e491 = turbShift;
                                let _e496 = seed_12;
                                let _e499 = fbm4P((_e490 + (_e491 * 0.5f)), 3f, (_e496 + 47f));
                                sheet = _e499;
                                let _e502 = effWave;
                                wRoll = (0.2f * _e502);
                                let _e505 = cell;
                                let _e508 = roll;
                                let _e509 = wRoll;
                                let _e512 = eddy_1;
                                let _e514 = wRoll;
                                let _e518 = sheet;
                                raw = ((((_e505 * 0.45f) + (_e508 * _e509)) + (_e512 * (0.2f - _e514))) + (_e518 * 0.35f));
                                meanV = 0.5f;
                                stdV = 0.135f;
                            }
                        } else {
                            let _e524 = gL;
                            let _e531 = ub.u[((_e524 * 11i) + 10i)];
                            if (_e531.x == 6f) {
                                {
                                    let _e535 = uv_10;
                                    let _e536 = uv_10;
                                    let _e538 = seed_12;
                                    let _e542 = warpScale;
                                    let _e544 = domainWarpP(_e536, 4f, (_e538 + 29f), (0.06f * _e542));
                                    let _e546 = turbShift;
                                    wuv_5 = ((_e535 + _e544) + _e546);
                                    let _e549 = wuv_5;
                                    let _e550 = scale;
                                    let _e551 = seed_12;
                                    let _e554 = turbN;
                                    let _e556 = voronoiDomeP(_e549, _e550, _e551, mix(0.64f, 0.95f, _e554));
                                    cell_1 = _e556;
                                    let _e558 = wuv_5;
                                    let _e559 = wPerp;
                                    let _e561 = scale;
                                    let _e565 = seed_12;
                                    let _e568 = directionalWaveP(_e558, _e559, max(6f, (_e561 * 1.1f)), (_e565 * 1.3f));
                                    ripple = _e568;
                                    let _e570 = wuv_5;
                                    let _e576 = scale;
                                    let _e580 = seed_12;
                                    let _e583 = fbm4P((_e570 + vec2<f32>(0.41f, 0.29f)), max(5f, (_e576 * 0.9f)), (_e580 + 157f));
                                    eddy_2 = _e583;
                                    let _e585 = uv_10;
                                    let _e586 = turbShift;
                                    let _e591 = seed_12;
                                    let _e594 = fbm4P((_e585 + (_e586 * 0.5f)), 3f, (_e591 + 61f));
                                    patchM = _e594;
                                    let _e597 = effWave;
                                    wRip = (0.24f * _e597);
                                    let _e600 = cell_1;
                                    let _e603 = ripple;
                                    let _e604 = wRip;
                                    let _e607 = eddy_2;
                                    let _e609 = wRip;
                                    let _e613 = patchM;
                                    raw = ((((_e600 * 0.44f) + (_e603 * _e604)) + (_e607 * (0.24f - _e609))) + (_e613 * 0.32f));
                                    meanV = 0.5f;
                                    stdV = 0.132f;
                                }
                            } else {
                                let _e619 = gL;
                                let _e626 = ub.u[((_e619 * 11i) + 10i)];
                                if (_e626.x == 7f) {
                                    {
                                        let _e630 = uv_10;
                                        let _e632 = seed_12;
                                        let _e638 = turbN;
                                        let _e641 = domainWarpP(_e630, 2f, (_e632 + 37f), (0.14f * mix(0.85f, 1.55f, _e638)));
                                        swarp = _e641;
                                        let _e643 = uv_10;
                                        let _e644 = swarp;
                                        let _e646 = turbShift;
                                        wuv_6 = ((_e643 + _e644) + (_e646 * 0.7f));
                                        let _e651 = wuv_6;
                                        let _e652 = wPerp;
                                        let _e654 = scale;
                                        let _e658 = seed_12;
                                        let _e661 = directionalWaveP(_e651, _e652, max(5f, (_e654 * 1.15f)), (_e658 * 3.1f));
                                        streak1_ = _e661;
                                        let _e663 = wuv_6;
                                        let _e664 = swarp;
                                        let _e668 = wPerp;
                                        let _e670 = scale;
                                        let _e674 = seed_12;
                                        let _e677 = directionalWaveP((_e663 + (_e664 * 0.5f)), _e668, max(9f, (_e670 * 2.1f)), (_e674 * 5.7f));
                                        streak2_ = _e677;
                                        let _e679 = wuv_6;
                                        let _e680 = windDir;
                                        let _e682 = seed_12;
                                        let _e685 = directionalWaveP(_e679, _e680, 2f, (_e682 * 1.9f));
                                        along = _e685;
                                        let _e687 = wuv_6;
                                        let _e689 = scale;
                                        let _e693 = seed_12;
                                        let _e696 = fbm4P(_e687, max(4f, (_e689 * 0.85f)), (_e693 + 89f));
                                        fibrilIso = _e696;
                                        let _e698 = wPerp;
                                        aI = floor(((_e698 * 6f) + vec2(0.5f)));
                                        let _e706 = windDir;
                                        bI = floor((_e706 + vec2(0.5f)));
                                        let _e712 = aI;
                                        let _e714 = bI;
                                        let _e717 = aI;
                                        let _e719 = bI;
                                        if (abs(((_e712.x * _e714.y) - (_e717.y * _e719.x))) < 0.5f) {
                                            let _e726 = aI;
                                            let _e729 = aI;
                                            if (abs(_e726.x) > abs(_e729.y)) {
                                                local = vec2<f32>(0f, 1f);
                                            } else {
                                                local = vec2<f32>(1f, 0f);
                                            }
                                            let _e740 = local;
                                            bI = _e740;
                                        }
                                        let _e741 = wuv_6;
                                        let _e742 = aI;
                                        let _e744 = wuv_6;
                                        let _e745 = bI;
                                        let _e749 = seed_12;
                                        let _e752 = fbm4P(vec2<f32>(dot(_e741, _e742), dot(_e744, _e745)), 2f, (_e749 + 97f));
                                        fiber = _e752;
                                        let _e754 = fibrilIso;
                                        let _e755 = fiber;
                                        fibril = mix(_e754, _e755, 0.75f);
                                        let _e763 = effWave;
                                        let _e767 = turbN;
                                        ciCoh = mix(0.38f, 0.92f, clamp(((0.32f + (0.68f * _e763)) - (0.32f * _e767)), 0f, 1f));
                                        let _e776 = ciCoh;
                                        wS1_ = (0.4f * _e776);
                                        let _e780 = ciCoh;
                                        wS2_ = (0.22f * _e780);
                                        let _e783 = streak1_;
                                        let _e784 = wS1_;
                                        let _e786 = streak2_;
                                        let _e787 = wS2_;
                                        let _e790 = fibril;
                                        let _e792 = wS1_;
                                        let _e794 = wS2_;
                                        let _e801 = along;
                                        let _e802 = ciCoh;
                                        feather = ((((_e783 * _e784) + (_e786 * _e787)) + (_e790 * ((1f - _e792) - _e794))) * (0.72f + (0.28f * mix(0.5f, _e801, _e802))));
                                        let _e808 = uv_10;
                                        let _e810 = seed_12;
                                        let _e813 = fbm4P(_e808, 2f, (_e810 + 131f));
                                        veilSheet = _e813;
                                        let _e815 = feather;
                                        let _e816 = veilSheet;
                                        let _e817 = gL;
                                        let _e824 = ub.u[((_e817 * 11i) + 5i)];
                                        raw = mix(_e815, _e816, clamp(_e824.x, 0f, 0.75f));
                                        meanV = 0.46f;
                                        stdV = 0.135f;
                                    }
                                } else {
                                    let _e832 = gL;
                                    let _e839 = ub.u[((_e832 * 11i) + 10i)];
                                    if (_e839.x == 8f) {
                                        {
                                            let _e843 = uv_10;
                                            let _e844 = uv_10;
                                            let _e846 = seed_12;
                                            let _e850 = warpScale;
                                            let _e852 = domainWarpP(_e844, 2f, (_e846 + 41f), (0.06f * _e850));
                                            let _e854 = turbShift;
                                            wuv_7 = ((_e843 + _e852) + (_e854 * 0.6f));
                                            let _e859 = wuv_7;
                                            let _e861 = seed_12;
                                            let _e862 = fbm4P(_e859, 2f, _e861);
                                            base = _e862;
                                            let _e864 = uv_10;
                                            let _e865 = turbShift;
                                            let _e870 = seed_12;
                                            let _e873 = fbm4P((_e864 + (_e865 * 0.4f)), 5f, (_e870 + 73f));
                                            fine = _e873;
                                            let _e875 = base;
                                            let _e878 = fine;
                                            raw = ((_e875 * 0.72f) + (_e878 * 0.28f));
                                            meanV = 0.5f;
                                            stdV = 0.115f;
                                        }
                                    } else {
                                        let _e884 = gL;
                                        let _e891 = ub.u[((_e884 * 11i) + 10i)];
                                        if (_e891.x == 9f) {
                                            {
                                                let _e895 = uv_10;
                                                let _e896 = uv_10;
                                                let _e898 = seed_12;
                                                let _e902 = warpScale;
                                                let _e904 = domainWarpP(_e896, 2f, (_e898 + 59f), (0.07f * _e902));
                                                let _e906 = turbShift;
                                                wuv_8 = ((_e895 + _e904) + (_e906 * 0.6f));
                                                let _e911 = wuv_8;
                                                let _e913 = seed_12;
                                                let _e914 = fbm4P(_e911, 3f, _e913);
                                                base_1 = _e914;
                                                let _e916 = wuv_8;
                                                let _e917 = wPerp;
                                                let _e919 = seed_12;
                                                let _e922 = directionalWaveP(_e916, _e917, 4f, (_e919 * 2.3f));
                                                stria = _e922;
                                                let _e924 = wuv_8;
                                                let _e930 = seed_12;
                                                let _e933 = fbm4P((_e924 + vec2<f32>(0.17f, 0.39f)), 4f, (_e930 + 179f));
                                                eddy_3 = _e933;
                                                let _e936 = effWave;
                                                wStria = (0.2f * _e936);
                                                let _e939 = base_1;
                                                let _e942 = stria;
                                                let _e943 = wStria;
                                                let _e946 = eddy_3;
                                                let _e948 = wStria;
                                                raw = (((_e939 * 0.8f) + (_e942 * _e943)) + (_e946 * (0.2f - _e948)));
                                                meanV = 0.5f;
                                                stdV = 0.118f;
                                            }
                                        } else {
                                            let _e954 = gL;
                                            let _e961 = ub.u[((_e954 * 11i) + 10i)];
                                            if (_e961.x == 10f) {
                                                {
                                                    let _e965 = uv_10;
                                                    let _e966 = uv_10;
                                                    let _e968 = seed_12;
                                                    let _e972 = warpScale;
                                                    let _e974 = domainWarpP(_e966, 2f, (_e968 + 79f), (0.08f * _e972));
                                                    let _e976 = turbShift;
                                                    wuv_9 = ((_e965 + _e974) + (_e976 * 0.8f));
                                                    let _e981 = wuv_9;
                                                    let _e983 = seed_12;
                                                    let _e984 = fbm4P(_e981, 2f, _e983);
                                                    base_2 = _e984;
                                                    let _e986 = wuv_9;
                                                    let _e987 = wPerp;
                                                    let _e989 = seed_12;
                                                    let _e992 = directionalWaveP(_e986, _e987, 3f, (_e989 * 1.1f));
                                                    band = _e992;
                                                    let _e994 = wuv_9;
                                                    let _e1000 = seed_12;
                                                    let _e1003 = fbm4P((_e994 + vec2<f32>(0.29f, 0.13f)), 4f, (_e1000 + 181f));
                                                    eddy_4 = _e1003;
                                                    let _e1005 = wuv_9;
                                                    let _e1007 = seed_12;
                                                    let _e1012 = turbN;
                                                    let _e1014 = voronoiDomeP(_e1005, 4f, (_e1007 + 97f), mix(0.72f, 0.94f, _e1012));
                                                    cell_2 = _e1014;
                                                    let _e1017 = effWave;
                                                    wBand = (0.22f * _e1017);
                                                    let _e1020 = base_2;
                                                    let _e1023 = band;
                                                    let _e1024 = wBand;
                                                    let _e1027 = eddy_4;
                                                    let _e1029 = wBand;
                                                    let _e1033 = cell_2;
                                                    raw = ((((_e1020 * 0.58f) + (_e1023 * _e1024)) + (_e1027 * (0.22f - _e1029))) + (_e1033 * 0.2f));
                                                    meanV = 0.5f;
                                                    stdV = 0.125f;
                                                }
                                            } else {
                                                {
                                                    let _e1039 = uv_10;
                                                    let _e1040 = uv_10;
                                                    let _e1042 = seed_12;
                                                    let _e1046 = warpScale;
                                                    let _e1048 = domainWarpP(_e1040, 2f, (_e1042 + 109f), (0.05f * _e1046));
                                                    let _e1050 = turbShift;
                                                    wuv_10 = ((_e1039 + _e1048) + (_e1050 * 0.5f));
                                                    let _e1055 = wuv_10;
                                                    let _e1057 = seed_12;
                                                    let _e1058 = fbm4P(_e1055, 2f, _e1057);
                                                    base_3 = _e1058;
                                                    let _e1060 = wuv_10;
                                                    let _e1061 = wPerp;
                                                    let _e1063 = seed_12;
                                                    let _e1066 = directionalWaveP(_e1060, _e1061, 3f, (_e1063 * 2.9f));
                                                    sheen = _e1066;
                                                    let _e1068 = wuv_10;
                                                    let _e1074 = seed_12;
                                                    let _e1077 = fbm4P((_e1068 + vec2<f32>(0.37f, 0.11f)), 3f, (_e1074 + 193f));
                                                    eddy_5 = _e1077;
                                                    let _e1080 = effWave;
                                                    wSheen = (0.15f * _e1080);
                                                    let _e1083 = base_3;
                                                    let _e1086 = sheen;
                                                    let _e1087 = wSheen;
                                                    let _e1090 = eddy_5;
                                                    let _e1092 = wSheen;
                                                    raw = (((_e1083 * 0.85f) + (_e1086 * _e1087)) + (_e1090 * (0.15f - _e1092)));
                                                    meanV = 0.5f;
                                                    stdV = 0.112f;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let _e1098 = raw;
    let _e1111 = textureSampleLevel(uCdf, uCdf_s, vec2<f32>((((clamp(_e1098, 0f, 1f) * 127f) + 0.5f) / 128f), 0.5f), 0f);
    let _e1112 = gL;
    let _e1119 = ub.u[((_e1112 * 11i) + 8i)];
    cdfU = dot(_e1111, _e1119);
    let _e1122 = raw;
    let _e1123 = meanV;
    let _e1125 = stdV;
    let _e1129 = normalCdf(((_e1122 - _e1123) / max(_e1125, 0.05f)));
    approxU = clamp(_e1129, 0f, 1f);
    let _e1134 = approxU;
    let _e1135 = cdfU;
    let _e1137 = gL;
    let _e1144 = ub.u[((_e1137 * 11i) + 9i)];
    u_1 = mix(_e1134, _e1135, step(0.5f, _e1144.x));
    let _e1150 = gL;
    let _e1157 = ub.u[((_e1150 * 11i) + 0i)];
    thr = (1f - clamp(_e1157.x, 0f, 1f));
    let _e1166 = u_1;
    let _e1167 = thr;
    if (_e1166 > _e1167) {
        {
            let _e1169 = u_1;
            let _e1170 = thr;
            let _e1172 = gL;
            let _e1179 = ub.u[((_e1172 * 11i) + 0i)];
            t = clamp(((_e1169 - _e1170) / max(_e1179.x, 0.0001f)), 0f, 1f);
            let _e1188 = t;
            let _e1190 = gL;
            let _e1197 = ub.u[((_e1190 * 11i) + 4i)];
            val = pow(_e1188, max(0.15f, _e1197.x));
        }
    }
    let _e1201 = val;
    gOut = vec4(_e1201);
    return;
}

fn main_1() {
    var o: vec4<f32> = vec4(0f);

    gL = 0i;
    let _e14 = gL;
    let _e21 = ub.u[((_e14 * 11i) + 0i)];
    if (_e21.x > 0.001f) {
        {
            bodyMain();
            let _e26 = gOut;
            o.x = _e26.x;
        }
    }
    gL = 1i;
    let _e29 = gL;
    let _e36 = ub.u[((_e29 * 11i) + 0i)];
    if (_e36.x > 0.001f) {
        {
            bodyMain();
            let _e41 = gOut;
            o.y = _e41.x;
        }
    }
    gL = 2i;
    let _e44 = gL;
    let _e51 = ub.u[((_e44 * 11i) + 0i)];
    if (_e51.x > 0.001f) {
        {
            bodyMain();
            let _e56 = gOut;
            o.z = _e56.x;
        }
    }
    gL = 3i;
    let _e59 = gL;
    let _e66 = ub.u[((_e59 * 11i) + 0i)];
    if (_e66.x > 0.001f) {
        {
            bodyMain();
            let _e71 = gOut;
            o.w = _e71.x;
        }
    }
    let _e73 = o;
    fragColor = _e73;
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e20 = fragColor;
    return FragmentOutput(_e20);
}
`,
};

export const WEATHER_CDF_ROW: GeneratedPass = {
  uniforms: {},
  count: 0,
  stride: 0,
  textures: {"uRaw":1},
  wgsl: /* wgsl */ `struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
@group(0) @binding(1)
var uRaw: texture_2d<f32>;
@group(0) @binding(2)
var uRaw_s: sampler;

fn bodyMain() {
    var v: f32;
    var y: f32;
    var cnt: vec4<f32> = vec4(0f);
    var x: i32 = 0i;

    let _e4 = vUv_1;
    v = ((floor((_e4.x * 128f)) / 127f) - 0.0019607844f);
    let _e16 = vUv_1;
    y = ((floor((_e16.y * 64f)) + 0.5f) / 64f);
    loop {
        let _e31 = x;
        if !((_e31 < 64i)) {
            break;
        }
        {
            let _e38 = cnt;
            let _e39 = x;
            let _e45 = y;
            let _e48 = textureSampleLevel(uRaw, uRaw_s, vec2<f32>(((f32(_e39) + 0.5f) / 64f), _e45), 0f);
            let _e49 = v;
            cnt = (_e38 + step(_e48, vec4(_e49)));
        }
        continuing {
            let _e35 = x;
            x = (_e35 + 1i);
        }
    }
    let _e53 = cnt;
    fragColor = (_e53 / vec4(64f));
    return;
}

fn main_1() {
    bodyMain();
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e11 = fragColor;
    return FragmentOutput(_e11);
}
`,
};

export const WEATHER_CDF_COL: GeneratedPass = {
  uniforms: {},
  count: 0,
  stride: 0,
  textures: {"uCdfRow":1},
  wgsl: /* wgsl */ `struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
@group(0) @binding(1)
var uCdfRow: texture_2d<f32>;
@group(0) @binding(2)
var uCdfRow_s: sampler;

fn bodyMain() {
    var sum: vec4<f32> = vec4(0f);
    var y: i32 = 0i;

    loop {
        let _e9 = y;
        if !((_e9 < 64i)) {
            break;
        }
        {
            let _e16 = sum;
            let _e17 = vUv_1;
            let _e19 = y;
            let _e27 = textureSampleLevel(uCdfRow, uCdfRow_s, vec2<f32>(_e17.x, ((f32(_e19) + 0.5f) / 64f)), 0f);
            sum = (_e16 + _e27);
        }
        continuing {
            let _e13 = y;
            y = (_e13 + 1i);
        }
    }
    let _e29 = sum;
    fragColor = (_e29 / vec4(64f));
    return;
}

fn main_1() {
    bodyMain();
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e11 = fragColor;
    return FragmentOutput(_e11);
}
`,
};

export const MACRO_SIM: GeneratedPass = {
  uniforms: {"uNwpMix":[0,1],"uInitMode":[1,1],"uTexelSize":[2,2],"uExtentKm":[3,1],"uDtHours":[4,1],"uSimPhase":[5,1],"uWindLow":[6,2],"uWindMid":[7,2],"uWindHigh":[8,2],"uDiffK":[9,3],"uNudgeAlpha":[10,1],"uCurlAmpKmH":[11,1],"uBaseMoisture":[12,1],"uInstability":[13,1],"uThermoOn":[14,1],"uDemOn":[15,1],"uDemScaleM":[16,1],"uOroStrength":[17,1],"uDemObs":[18,2],"uDemSpanKm":[19,1],"uDemBlock":[20,1],"uWaveOn":[21,1],"uWaveSpanKm":[22,1],"uWaveZKm":[23,4],"uWaveLayerKm":[24,2]},
  count: 25,
  stride: 25,
  textures: {"uStateTex":1,"uNwpPairTex":3,"uThermoTex":5,"uDemTex":7,"uWaveTex":9},
  wgsl: /* wgsl */ `struct UB {
    u: array<vec4<f32>, 25>,
}

struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
@group(0) @binding(0)
var<uniform> ub: UB;
@group(0) @binding(1)
var uStateTex: texture_2d<f32>;
@group(0) @binding(2)
var uStateTex_s: sampler;
@group(0) @binding(3)
var uNwpPairTex: texture_2d<f32>;
@group(0) @binding(4)
var uNwpPairTex_s: sampler;
@group(0) @binding(5)
var uThermoTex: texture_2d<f32>;
@group(0) @binding(6)
var uThermoTex_s: sampler;
@group(0) @binding(7)
var uDemTex: texture_2d<f32>;
@group(0) @binding(8)
var uDemTex_s: sampler;
@group(0) @binding(9)
var uWaveTex: texture_2d<f32>;
@group(0) @binding(10)
var uWaveTex_s: sampler;

fn waveEta(relKm: vec2<f32>, zKm: f32, inW: ptr<function, f32>) -> f32 {
    var relKm_1: vec2<f32>;
    var zKm_1: f32;
    var uv: vec2<f32>;
    var e: vec2<f32>;
    var t: vec4<f32>;
    var z: f32;

    relKm_1 = relKm;
    zKm_1 = zKm;
    let _e20 = relKm_1;
    let _e24 = ub.u[22];
    uv = ((_e20 / vec2(max(_e24.x, 1f))) + vec2(0.5f));
    let _e34 = uv;
    let _e36 = uv;
    e = min(_e34, (vec2(1f) - _e36));
    let _e43 = e;
    let _e45 = e;
    (*inW) = smoothstep(0.1f, 0.16f, min(_e43.x, _e45.y));
    let _e49 = (*inW);
    if (_e49 <= 0.0001f) {
        return 0f;
    }
    let _e53 = uv;
    let _e55 = textureSampleLevel(uWaveTex, uWaveTex_s, _e53, 0f);
    t = _e55;
    let _e57 = zKm_1;
    let _e61 = ub.u[23];
    let _e66 = ub.u[23];
    z = clamp(_e57, _e61.x, _e66.w);
    let _e70 = z;
    let _e74 = ub.u[23];
    if (_e70 < _e74.y) {
        let _e77 = t;
        let _e79 = t;
        let _e81 = z;
        let _e85 = ub.u[23];
        let _e91 = ub.u[23];
        let _e96 = ub.u[23];
        return mix(_e77.x, _e79.y, ((_e81 - _e85.x) / max((_e91.y - _e96.x), 0.001f)));
    }
    let _e103 = z;
    let _e107 = ub.u[23];
    if (_e103 < _e107.z) {
        let _e110 = t;
        let _e112 = t;
        let _e114 = z;
        let _e118 = ub.u[23];
        let _e124 = ub.u[23];
        let _e129 = ub.u[23];
        return mix(_e110.y, _e112.z, ((_e114 - _e118.y) / max((_e124.z - _e129.y), 0.001f)));
    }
    let _e136 = t;
    let _e138 = t;
    let _e140 = z;
    let _e144 = ub.u[23];
    let _e150 = ub.u[23];
    let _e155 = ub.u[23];
    return mix(_e136.z, _e138.w, ((_e140 - _e144.z) / max((_e150.w - _e155.z), 0.001f)));
}

fn waveW(relKm_2: vec2<f32>, zKm_2: f32, windMs: vec2<f32>, inW_1: ptr<function, f32>) -> f32 {
    var relKm_3: vec2<f32>;
    var zKm_3: f32;
    var windMs_1: vec2<f32>;
    var sp: f32;
    var dKm: f32;
    var d: vec2<f32>;
    var i1_: f32 = 0f;
    var i0_: f32 = 0f;
    var e1_: f32;
    var e0_: f32;

    relKm_3 = relKm_2;
    zKm_3 = zKm_2;
    windMs_1 = windMs;
    let _e22 = windMs_1;
    sp = length(_e22);
    (*inW_1) = 0f;
    let _e26 = sp;
    if (_e26 < 0.05f) {
        return 0f;
    }
    let _e33 = ub.u[22];
    dKm = (_e33.x / 128f);
    let _e38 = windMs_1;
    let _e39 = sp;
    let _e42 = dKm;
    d = ((_e38 / vec2(_e39)) * _e42);
    let _e49 = relKm_3;
    let _e50 = d;
    let _e52 = zKm_3;
    let _e55 = waveEta((_e49 + _e50), _e52, (&i1_));
    e1_ = _e55;
    let _e57 = relKm_3;
    let _e58 = d;
    let _e60 = zKm_3;
    let _e63 = waveEta((_e57 - _e58), _e60, (&i0_));
    e0_ = _e63;
    let _e65 = i1_;
    let _e66 = i0_;
    (*inW_1) = min(_e65, _e66);
    let _e68 = sp;
    let _e69 = e1_;
    let _e70 = e0_;
    let _e74 = dKm;
    return ((_e68 * (_e69 - _e70)) / ((2f * _e74) * 1000f));
}

fn sampleNwp(uv_1: vec2<f32>) -> vec3<f32> {
    var uv_2: vec2<f32>;
    var sz: vec2<i32>;
    var n: f32;
    var c: vec2<f32>;
    var isSingle: bool;
    var local: vec2<f32>;
    var uvA: vec2<f32>;
    var local_1: vec2<f32>;
    var uvB: vec2<f32>;
    var a: vec3<f32>;
    var b: vec3<f32>;
    var local_2: vec3<f32>;

    uv_2 = uv_1;
    let _e18 = textureDimensions(uNwpPairTex, 0i);
    sz = vec2<i32>(_e18);
    let _e22 = sz;
    n = max(1f, f32(_e22.y));
    let _e27 = uv_2;
    let _e29 = n;
    let _e34 = n;
    c = clamp(_e27, vec2((0.5f / _e29)), vec2((1f - (0.5f / _e34))));
    let _e40 = sz;
    let _e42 = sz;
    isSingle = (_e40.x <= _e42.y);
    let _e46 = isSingle;
    if _e46 {
        let _e47 = c;
        local = _e47;
    } else {
        let _e48 = c;
        let _e52 = c;
        local = vec2<f32>((_e48.x * 0.5f), _e52.y);
    }
    let _e56 = local;
    uvA = _e56;
    let _e58 = isSingle;
    if _e58 {
        let _e59 = c;
        local_1 = _e59;
    } else {
        let _e60 = c;
        let _e66 = c;
        local_1 = vec2<f32>(((_e60.x * 0.5f) + 0.5f), _e66.y);
    }
    let _e70 = local_1;
    uvB = _e70;
    let _e72 = uvA;
    let _e74 = textureSampleLevel(uNwpPairTex, uNwpPairTex_s, _e72, 0f);
    a = _e74.xyz;
    let _e77 = uvB;
    let _e79 = textureSampleLevel(uNwpPairTex, uNwpPairTex_s, _e77, 0f);
    b = _e79.xyz;
    let _e82 = isSingle;
    if _e82 {
        let _e83 = a;
        local_2 = _e83;
    } else {
        let _e84 = a;
        let _e85 = b;
        let _e89 = ub.u[0];
        local_2 = mix(_e84, _e85, vec3(clamp(_e89.x, 0f, 1f)));
    }
    let _e97 = local_2;
    return _e97;
}

fn mesoscaleCurlKmH(uv_3: vec2<f32>, phase: f32) -> vec2<f32> {
    var uv_4: vec2<f32>;
    var phase_1: f32;
    var p: vec2<f32>;
    var s1_: f32;
    var c1_: f32;
    var s2_: f32;
    var c2_: f32;
    var curl1_: vec2<f32>;
    var q: vec2<f32>;
    var curl2_: vec2<f32>;

    uv_4 = uv_3;
    phase_1 = phase;
    let _e19 = uv_4;
    p = ((_e19 * 6.2831855f) * 3f);
    let _e25 = p;
    let _e27 = phase_1;
    s1_ = sin((_e25.x + (_e27 * 0.35f)));
    let _e33 = p;
    let _e35 = phase_1;
    c1_ = cos((_e33.x + (_e35 * 0.35f)));
    let _e41 = p;
    let _e45 = phase_1;
    s2_ = sin(((_e41.y * 1.15f) - (_e45 * 0.27f)));
    let _e51 = p;
    let _e55 = phase_1;
    c2_ = cos(((_e51.y * 1.15f) - (_e55 * 0.27f)));
    let _e61 = s1_;
    let _e62 = c2_;
    let _e66 = c1_;
    let _e68 = s2_;
    curl1_ = vec2<f32>(((_e61 * _e62) * 1.15f), (-(_e66) * _e68));
    let _e72 = uv_4;
    q = (((_e72 * 6.2831855f) * 7f) + vec2<f32>(1.7f, -2.3f));
    let _e83 = q;
    let _e85 = phase_1;
    let _e90 = q;
    let _e92 = phase_1;
    curl2_ = (vec2<f32>(cos((_e83.y + (_e85 * 0.6f))), -(sin((_e90.x - (_e92 * 0.5f))))) * 0.45f);
    let _e102 = curl1_;
    let _e103 = curl2_;
    let _e108 = ub.u[11];
    return ((_e102 + _e103) * _e108.x);
}

fn sundqvistCover(rh: f32) -> f32 {
    var rh_1: f32;

    rh_1 = rh;
    let _e19 = rh_1;
    return (1f - sqrt(clamp(((1f - _e19) / 0.25f), 0f, 1f)));
}

fn backtraceUv(uv_5: vec2<f32>, windKmH: vec2<f32>, dtH: f32) -> vec2<f32> {
    var uv_6: vec2<f32>;
    var windKmH_1: vec2<f32>;
    var dtH_1: f32;
    var v0_: vec2<f32>;
    var uvMid: vec2<f32>;
    var vMid: vec2<f32>;

    uv_6 = uv_5;
    windKmH_1 = windKmH;
    dtH_1 = dtH;
    let _e21 = windKmH_1;
    let _e22 = uv_6;
    let _e26 = ub.u[5];
    let _e28 = mesoscaleCurlKmH(_e22, _e26.x);
    v0_ = (_e21 + _e28);
    let _e31 = uv_6;
    let _e32 = v0_;
    let _e34 = dtH_1;
    let _e41 = ub.u[3];
    uvMid = clamp((_e31 - ((_e32 * (0.5f * _e34)) / vec2(max(1f, _e41.x)))), vec2(0.002f), vec2(0.998f));
    let _e53 = windKmH_1;
    let _e54 = uvMid;
    let _e58 = ub.u[5];
    let _e60 = mesoscaleCurlKmH(_e54, _e58.x);
    vMid = (_e53 + _e60);
    let _e63 = uv_6;
    let _e64 = vMid;
    let _e65 = dtH_1;
    let _e71 = ub.u[3];
    return clamp((_e63 - ((_e64 * _e65) / vec2(max(1f, _e71.x)))), vec2(0.002f), vec2(0.998f));
}

fn sampleDemMeters(simUv: vec2<f32>, insideW: ptr<function, f32>) -> f32 {
    var simUv_1: vec2<f32>;
    var demUv: vec2<f32>;
    var relKm_4: vec2<f32>;
    var e_1: vec2<f32>;
    var d_1: vec4<f32>;
    var c_1: vec3<f32>;
    var h: f32;

    simUv_1 = simUv;
    let _e18 = simUv_1;
    demUv = _e18;
    (*insideW) = 1f;
    let _e24 = ub.u[19];
    let _e31 = ub.u[20];
    if ((_e24.x > 0.01f) && (_e31.x > 0.5f)) {
        {
            let _e36 = simUv_1;
            let _e43 = ub.u[3];
            relKm_4 = ((_e36 - vec2(0.5f)) * _e43.x);
            let _e50 = ub.u[18];
            let _e52 = relKm_4;
            let _e54 = relKm_4;
            let _e61 = ub.u[19];
            let _e69 = ub.u[20];
            demUv = ((_e50.xy + (vec2<f32>(_e52.x, -(_e54.y)) / vec2(_e61.x))) / vec2(_e69.x));
            let _e73 = demUv;
            let _e75 = demUv;
            e_1 = min(_e73, (vec2(1f) - _e75));
            let _e82 = e_1;
            let _e84 = e_1;
            (*insideW) = smoothstep(0.01f, 0.08f, min(_e82.x, _e84.y));
        }
    }
    let _e88 = demUv;
    let _e95 = textureSampleLevel(uDemTex, uDemTex_s, clamp(_e88, vec2(0.002f), vec2(0.998f)), 0f);
    d_1 = _e95;
    let _e97 = (*insideW);
    if (_e97 <= 0.0001f) {
        return 0f;
    }
    let _e104 = ub.u[16];
    if (_e104.x > 0f) {
        let _e109 = d_1;
        let _e114 = ub.u[16];
        return max(0f, (_e109.x * _e114.x));
    }
    let _e118 = d_1;
    c_1 = floor(((_e118.xyz * 255f) + vec3(0.5f)));
    let _e127 = c_1;
    let _e131 = c_1;
    let _e134 = c_1;
    h = ((((_e127.x * 256f) + _e131.y) + (_e134.z / 256f)) - 32768f);
    let _e143 = h;
    return max(0f, _e143);
}

fn bodyMain() {
    var nwp: vec3<f32>;
    var thTex: vec4<f32>;
    var th: vec4<f32>;
    var localMoist: f32;
    var localInstab: f32;
    var qTarget: f32;
    var uvL: vec2<f32>;
    var uvM: vec2<f32>;
    var uvH: vec2<f32>;
    var sLow: vec4<f32>;
    var cL: f32;
    var qAdv: f32;
    var cM: f32;
    var cH: f32;
    var adv: vec3<f32>;
    var dx: vec2<f32>;
    var dy: vec2<f32>;
    var sCenter: vec4<f32>;
    var sLap: vec4<f32>;
    var dtDiff: f32;
    var nextC: vec3<f32>;
    var nextQ: f32;
    var edgeDist: vec2<f32>;
    var edgeBlend: f32;
    var alpha: f32;
    var nudgeT: vec3<f32>;
    var relW: vec2<f32>;
    var iL: f32 = 0f;
    var iM: f32 = 0f;
    var eL: f32;
    var eM: f32;
    var rh_2: f32;
    var cellM: f32;
    var wE: f32 = 0f;
    var wW: f32 = 0f;
    var wN: f32 = 0f;
    var wS: f32 = 0f;
    var hE: f32;
    var hW: f32;
    var hN: f32;
    var hS: f32;
    var insideW_1: f32;
    var gradH: vec2<f32>;
    var windLowMs: vec2<f32>;
    var wOro: f32;
    var stepOro: f32;
    var xOro: f32;
    var oroDelta: f32;
    var midDelta: f32;
    var relW_1: vec2<f32>;
    var iL_1: f32 = 0f;
    var iM_1: f32 = 0f;
    var xl: f32;
    var xm: f32;
    var moistBoost: f32;
    var stepW: f32;
    var condFb: f32;

    let _e15 = vUv_1;
    let _e16 = sampleNwp(_e15);
    nwp = _e16;
    let _e18 = vUv_1;
    let _e20 = textureSampleLevel(uThermoTex, uThermoTex_s, _e18, 0f);
    thTex = _e20;
    let _e25 = ub.u[12];
    let _e31 = ub.u[13];
    let _e35 = thTex;
    let _e40 = ub.u[14];
    th = mix(vec4<f32>(_e25.x, 0.5f, _e31.x, 0.5f), _e35, vec4(step(0.5f, _e40.x)));
    let _e49 = ub.u[12];
    let _e51 = th;
    let _e56 = ub.u[14];
    localMoist = mix(_e49.x, _e51.x, _e56.x);
    let _e63 = ub.u[13];
    let _e65 = th;
    let _e70 = ub.u[14];
    localInstab = mix(_e63.x, _e65.z, _e70.x);
    let _e74 = localMoist;
    let _e75 = nwp;
    let _e77 = nwp;
    qTarget = clamp(mix(_e74, max(_e75.x, (_e77.y * 0.8f)), 0.45f), 0f, 1f);
    let _e91 = ub.u[1];
    if (_e91.x > 0.5f) {
        {
            let _e95 = nwp;
            let _e100 = clamp(_e95, vec3(0f), vec3(1f));
            let _e101 = qTarget;
            fragColor = vec4<f32>(_e100.x, _e100.y, _e100.z, _e101);
            return;
        }
    }
    let _e106 = vUv_1;
    let _e110 = ub.u[6];
    let _e115 = ub.u[4];
    let _e117 = backtraceUv(_e106, _e110.xy, _e115.x);
    uvL = _e117;
    let _e119 = vUv_1;
    let _e123 = ub.u[7];
    let _e128 = ub.u[4];
    let _e130 = backtraceUv(_e119, _e123.xy, _e128.x);
    uvM = _e130;
    let _e132 = vUv_1;
    let _e136 = ub.u[8];
    let _e141 = ub.u[4];
    let _e143 = backtraceUv(_e132, _e136.xy, _e141.x);
    uvH = _e143;
    let _e145 = uvL;
    let _e147 = textureSampleLevel(uStateTex, uStateTex_s, _e145, 0f);
    sLow = _e147;
    let _e149 = sLow;
    cL = _e149.x;
    let _e152 = sLow;
    qAdv = _e152.w;
    let _e155 = uvM;
    let _e157 = textureSampleLevel(uStateTex, uStateTex_s, _e155, 0f);
    cM = _e157.y;
    let _e160 = uvH;
    let _e162 = textureSampleLevel(uStateTex, uStateTex_s, _e160, 0f);
    cH = _e162.z;
    let _e165 = cL;
    let _e166 = cM;
    let _e167 = cH;
    adv = vec3<f32>(_e165, _e166, _e167);
    let _e173 = ub.u[2];
    dx = vec2<f32>(_e173.x, 0f);
    let _e183 = ub.u[2];
    dy = vec2<f32>(0f, _e183.y);
    let _e188 = vUv_1;
    let _e190 = textureSampleLevel(uStateTex, uStateTex_s, _e188, 0f);
    sCenter = _e190;
    let _e193 = vUv_1;
    let _e194 = dx;
    let _e202 = textureSampleLevel(uStateTex, uStateTex_s, clamp((_e193 + _e194), vec2(0.002f), vec2(0.998f)), 0f);
    let _e203 = vUv_1;
    let _e204 = dx;
    let _e212 = textureSampleLevel(uStateTex, uStateTex_s, clamp((_e203 - _e204), vec2(0.002f), vec2(0.998f)), 0f);
    let _e214 = vUv_1;
    let _e215 = dy;
    let _e223 = textureSampleLevel(uStateTex, uStateTex_s, clamp((_e214 + _e215), vec2(0.002f), vec2(0.998f)), 0f);
    let _e225 = vUv_1;
    let _e226 = dy;
    let _e234 = textureSampleLevel(uStateTex, uStateTex_s, clamp((_e225 - _e226), vec2(0.002f), vec2(0.998f)), 0f);
    let _e237 = sCenter;
    sLap = ((0.25f * (((_e202 + _e212) + _e223) + _e234)) - _e237);
    let _e243 = ub.u[4];
    dtDiff = clamp((_e243.x * 12f), 0f, 1f);
    let _e251 = adv;
    let _e255 = ub.u[9];
    let _e257 = dtDiff;
    let _e259 = sLap;
    nextC = (_e251 + ((_e255.xyz * _e257) * _e259.xyz));
    let _e264 = qAdv;
    let _e266 = dtDiff;
    let _e268 = sLap;
    nextQ = (_e264 + ((0.16f * _e266) * _e268.w));
    let _e273 = vUv_1;
    let _e275 = vUv_1;
    edgeDist = min(_e273, (vec2(1f) - _e275));
    let _e283 = edgeDist;
    let _e285 = edgeDist;
    edgeBlend = (1f - smoothstep(0.015f, 0.08f, min(_e283.x, _e285.y)));
    let _e294 = ub.u[10];
    let _e296 = edgeBlend;
    let _e299 = dtDiff;
    alpha = clamp(max(_e294.x, ((_e296 * 0.65f) * _e299)), 0f, 1f);
    let _e306 = nwp;
    nudgeT = _e306;
    let _e311 = ub.u[21];
    if (_e311.x > 0.5f) {
        {
            let _e315 = vUv_1;
            let _e322 = ub.u[3];
            relW = ((_e315 - vec2(0.5f)) * _e322.x);
            let _e330 = relW;
            let _e334 = ub.u[24];
            let _e339 = waveEta(_e330, _e334.x, (&iL));
            eL = (_e339 * 0.001f);
            let _e343 = relW;
            let _e347 = ub.u[24];
            let _e352 = waveEta(_e343, _e347.y, (&iM));
            eM = (_e352 * 0.001f);
            let _e356 = nextQ;
            rh_2 = clamp(_e356, 0f, 1f);
            let _e362 = nudgeT;
            let _e364 = iL;
            let _e365 = rh_2;
            let _e367 = eL;
            let _e371 = sundqvistCover((_e365 * exp((0.67f * _e367))));
            let _e372 = rh_2;
            let _e373 = sundqvistCover(_e372);
            nudgeT.x = (_e362.x + (_e364 * (_e371 - _e373)));
            let _e378 = nudgeT;
            let _e380 = iM;
            let _e381 = rh_2;
            let _e383 = eM;
            let _e387 = sundqvistCover((_e381 * exp((0.67f * _e383))));
            let _e388 = rh_2;
            let _e389 = sundqvistCover(_e388);
            nudgeT.y = (_e378.y + (_e380 * (_e387 - _e389)));
            let _e393 = nudgeT;
            nudgeT = clamp(_e393, vec3(0f), vec3(1f));
        }
    }
    let _e399 = nextC;
    let _e400 = nudgeT;
    let _e401 = alpha;
    nextC = mix(_e399, _e400, vec3(_e401));
    let _e404 = nextQ;
    let _e405 = qTarget;
    let _e406 = alpha;
    nextQ = mix(_e404, _e405, _e406);
    let _e411 = ub.u[15];
    let _e418 = ub.u[17];
    if ((_e411.x > 0.5f) && (_e418.x > 0.0001f)) {
        {
            let _e427 = ub.u[3];
            let _e434 = ub.u[2];
            cellM = max(500f, ((_e427.x * 1000f) * _e434.x));
            let _e448 = vUv_1;
            let _e449 = dx;
            let _e453 = sampleDemMeters((_e448 + _e449), (&wE));
            hE = _e453;
            let _e455 = vUv_1;
            let _e456 = dx;
            let _e460 = sampleDemMeters((_e455 - _e456), (&wW));
            hW = _e460;
            let _e462 = vUv_1;
            let _e463 = dy;
            let _e467 = sampleDemMeters((_e462 + _e463), (&wN));
            hN = _e467;
            let _e469 = vUv_1;
            let _e470 = dy;
            let _e474 = sampleDemMeters((_e469 - _e470), (&wS));
            hS = _e474;
            let _e476 = wE;
            let _e477 = wW;
            let _e479 = wN;
            let _e480 = wS;
            insideW_1 = min(min(_e476, _e477), min(_e479, _e480));
            let _e484 = insideW_1;
            if (_e484 > 0.0001f) {
                {
                    let _e487 = hE;
                    let _e488 = hW;
                    let _e490 = hN;
                    let _e491 = hS;
                    let _e495 = cellM;
                    gradH = (vec2<f32>((_e487 - _e488), (_e490 - _e491)) / vec2((2f * _e495)));
                    let _e503 = ub.u[6];
                    windLowMs = (_e503.xy / vec2(3.6f));
                    let _e509 = windLowMs;
                    let _e510 = gradH;
                    wOro = dot(_e509, _e510);
                    let _e513 = insideW_1;
                    let _e517 = ub.u[17];
                    let _e523 = ub.u[4];
                    stepOro = ((_e513 * _e517.x) * clamp((_e523.x * 4f), 0f, 1f));
                    let _e532 = wOro;
                    xOro = clamp((_e532 * 3.5f), -6f, 6f);
                    let _e540 = xOro;
                    let _e542 = xOro;
                    let _e543 = xOro;
                    let _e548 = stepOro;
                    oroDelta = ((_e540 / sqrt((1f + (_e542 * _e543)))) * _e548);
                    let _e552 = oroDelta;
                    midDelta = (0.45f * _e552);
                    let _e558 = ub.u[21];
                    if (_e558.x > 0.5f) {
                        {
                            let _e562 = vUv_1;
                            let _e569 = ub.u[3];
                            relW_1 = ((_e562 - vec2(0.5f)) * _e569.x);
                            let _e577 = relW_1;
                            let _e581 = ub.u[24];
                            let _e584 = windLowMs;
                            let _e587 = waveW(_e577, _e581.x, _e584, (&iL_1));
                            xl = clamp((_e587 * 3.5f), -6f, 6f);
                            let _e595 = relW_1;
                            let _e599 = ub.u[24];
                            let _e605 = ub.u[7];
                            let _e612 = waveW(_e595, _e599.y, (_e605.xy / vec2(3.6f)), (&iM_1));
                            xm = clamp((_e612 * 3.5f), -6f, 6f);
                            let _e620 = oroDelta;
                            let _e621 = xl;
                            let _e623 = xl;
                            let _e624 = xl;
                            let _e629 = stepOro;
                            let _e631 = iL_1;
                            oroDelta = mix(_e620, ((_e621 / sqrt((1f + (_e623 * _e624)))) * _e629), _e631);
                            let _e633 = midDelta;
                            let _e634 = xm;
                            let _e636 = xm;
                            let _e637 = xm;
                            let _e642 = stepOro;
                            let _e644 = iM_1;
                            midDelta = mix(_e633, ((_e634 / sqrt((1f + (_e636 * _e637)))) * _e642), _e644);
                        }
                    }
                    let _e646 = nextQ;
                    let _e647 = oroDelta;
                    let _e650 = nextQ;
                    nextQ = clamp((_e646 + (_e647 * (0.45f + (0.55f * _e650)))), 0f, 1f);
                    let _e660 = nextQ;
                    moistBoost = (0.55f + (0.65f * _e660));
                    let _e665 = nextC;
                    let _e667 = oroDelta;
                    let _e668 = moistBoost;
                    let _e672 = nextC;
                    nextC.x = (_e665.x + ((_e667 * _e668) * (0.35f + (0.65f * _e672.x))));
                    let _e679 = nextC;
                    let _e681 = midDelta;
                    let _e682 = moistBoost;
                    let _e686 = nextC;
                    nextC.y = (_e679.y + ((_e681 * _e682) * (0.25f + (0.75f * _e686.y))));
                }
            }
        }
    }
    let _e695 = ub.u[4];
    stepW = clamp((_e695.x * 4f), 0f, 1f);
    let _e703 = nextQ;
    let _e708 = localInstab;
    let _e712 = stepW;
    condFb = clamp((((_e703 - 0.62f) * (0.04f + (0.06f * _e708))) * _e712), -0.02f, 0.03f);
    let _e720 = nextC;
    let _e722 = condFb;
    nextC.x = (_e720.x + _e722);
    let _e725 = nextC;
    let _e727 = condFb;
    nextC.y = (_e725.y + (_e727 * 0.45f));
    let _e731 = nextC;
    let _e736 = clamp(_e731, vec3(0f), vec3(1f));
    let _e737 = nextQ;
    fragColor = vec4<f32>(_e736.x, _e736.y, _e736.z, clamp(_e737, 0f, 1f));
    return;
}

fn main_1() {
    bodyMain();
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e30 = fragColor;
    return FragmentOutput(_e30);
}
`,
};

export const CLOUD_DIST: GeneratedPass = {
  uniforms: {"uPixelAngle":[0,1],"uTileM":[1,1],"uMacroExtentM":[2,1],"uMacroOn":[3,1],"uMacroMix":[4,1],"uMacroTexInfo":[5,2],"uMacroDriftU":[6,4],"uMacroDriftV":[7,4],"uDensityScales":[8,4],"uIceFrac":[9,4],"uDriftU":[10,4],"uDriftV":[11,4],"uDriftKmU":[12,4],"uDriftKmV":[13,4],"uMacroBandIdx":[14,4],"uLife":[15,4],"uLifeW":[16,1],"uCycle":[17,4],"uCycleAmp":[18,4],"uSheetOn":[19,1],"uLsAmt":[20,1],"uGenusOn":[21,4],"uGenusFloor":[22,4],"uWisp":[23,4],"uCellLamKm":[24,4],"uWaveOn":[25,1],"uDistBakeGrid":[26,4],"uDistBakeSize":[27,2]},
  count: 28,
  stride: 28,
  textures: {"tWeather":1,"tMacro":3,"tMacroLut":5,"tNoiseTile":7},
  wgsl: /* wgsl */ `struct UB {
    u: array<vec4<f32>, 28>,
}

struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

const PI: f32 = 3.1415927f;
const RECIPROCAL_PI: f32 = 0.31830987f;
const RECIPROCAL_PI4_: f32 = 0.07957747f;

var<private> fragColor: vec4<f32>;
var<private> gTile: vec4<f32>;
@group(0) @binding(0)
var<uniform> ub_1: UB;
@group(0) @binding(1)
var tWeather: texture_2d<f32>;
@group(0) @binding(2)
var tWeather_s: sampler;
@group(0) @binding(3)
var tMacro: texture_2d<f32>;
@group(0) @binding(4)
var tMacro_s: sampler;
@group(0) @binding(5)
var tMacroLut: texture_2d<f32>;
@group(0) @binding(6)
var tMacroLut_s: sampler;
@group(0) @binding(7)
var tNoiseTile: texture_2d<f32>;
@group(0) @binding(8)
var tNoiseTile_s: sampler;
var<private> gGroundSt: vec4<f32>;
var<private> gGroundKmPerM: f32;
var<private> gl_FragCoord_1: vec4<f32>;

fn sampleMacroPair(muv: vec2<f32>, m: f32) -> vec4<f32> {
    var muv_1: vec2<f32>;
    var m_1: f32;
    var c: vec2<f32>;

    muv_1 = muv;
    m_1 = m;
    let _e22 = muv_1;
    let _e26 = ub_1.u[5];
    let _e34 = ub_1.u[5];
    c = clamp(_e22, vec2(_e26.y), vec2((1f - _e34.y)));
    let _e44 = ub_1.u[5];
    if (_e44.x < 0.5f) {
        let _e49 = c;
        let _e51 = textureSampleLevel(tMacro, tMacro_s, _e49, 0f);
        return _e51;
    }
    let _e52 = c;
    let _e56 = c;
    let _e60 = textureSampleLevel(tMacro, tMacro_s, vec2<f32>((_e52.x * 0.5f), _e56.y), 0f);
    let _e61 = c;
    let _e67 = c;
    let _e71 = textureSampleLevel(tMacro, tMacro_s, vec2<f32>(((_e61.x * 0.5f) + 0.5f), _e67.y), 0f);
    let _e72 = m_1;
    return mix(_e60, _e71, vec4(_e72));
}

fn genusSheetB(uvT: vec2<f32>) -> vec2<f32> {
    var uvT_1: vec2<f32>;

    uvT_1 = uvT;
    let _e28 = uvT_1;
    return (((mat2x2<f32>(vec2<f32>(0.7986355f, 0.601815f), vec2<f32>(-0.601815f, 0.7986355f)) * _e28) * 0.618034f) + vec2<f32>(0.3712f, 0.7139f));
}

fn genusSheetW(pKm: vec2<f32>) -> f32 {
    var pKm_1: vec2<f32>;
    var a: f32;
    var b: f32;

    pKm_1 = pKm;
    let _e20 = pKm_1;
    a = sin(((dot(_e20, vec2<f32>(0.2588f, 0.9659f)) * 0.16981582f) + 0.7f));
    let _e33 = pKm_1;
    b = sin(((dot(_e33, vec2<f32>(0.9063f, -0.4226f)) * 0.10300304f) + 2.2f));
    let _e51 = a;
    let _e54 = b;
    return smoothstep(-0.45f, 0.45f, ((0.6f * _e51) + (0.4f * _e54)));
}

fn genusSheetMix(aIn: vec4<f32>, bIn: vec4<f32>, wIn: vec4<f32>) -> vec4<f32> {
    var aIn_1: vec4<f32>;
    var bIn_1: vec4<f32>;
    var wIn_1: vec4<f32>;
    var a_1: vec4<f32>;
    var b_1: vec4<f32>;
    var w: vec4<f32>;
    var m_2: vec4<f32>;
    var s: vec4<f32>;
    var dryMix: vec4<f32>;
    var ua: vec4<f32>;
    var ub: vec4<f32>;
    var mu: vec4<f32>;
    var al: vec4<f32>;
    var be: vec4<f32>;
    var denom: vec4<f32>;
    var fLo: vec4<f32>;
    var fMid: vec4<f32>;
    var fHi: vec4<f32>;
    var uCdf: vec4<f32>;
    var uSat: vec4<f32>;
    var satMix: vec4<f32>;
    var bothSat: vec4<f32>;

    aIn_1 = aIn;
    bIn_1 = bIn;
    wIn_1 = wIn;
    let _e24 = aIn_1;
    a_1 = clamp(vec4<f32>(_e24), vec4(0f), vec4(1f));
    let _e32 = bIn_1;
    b_1 = clamp(vec4<f32>(_e32), vec4(0f), vec4(1f));
    let _e40 = wIn_1;
    w = clamp(vec4<f32>(_e40), vec4(0f), vec4(1f));
    let _e48 = a_1;
    let _e49 = b_1;
    let _e50 = w;
    m_2 = mix(_e48, _e49, _e50);
    let _e55 = w;
    let _e59 = w;
    let _e62 = w;
    let _e63 = w;
    s = max(sqrt((((vec4(1f) - _e55) * (vec4(1f) - _e59)) + (_e62 * _e63))), vec4(0.001f));
    let _e73 = m_2;
    let _e77 = s;
    dryMix = clamp((vec4(0.5f) + ((_e73 - vec4(0.5f)) / _e77)), vec4(0f), vec4(1f));
    let _e86 = a_1;
    ua = sqrt(_e86);
    let _e89 = b_1;
    ub = sqrt(_e89);
    let _e92 = ua;
    let _e93 = ub;
    let _e94 = w;
    mu = clamp(mix(_e92, _e93, _e94), vec4(0f), vec4(1f));
    let _e102 = w;
    let _e105 = w;
    al = min(_e102, (vec4(1f) - _e105));
    let _e111 = al;
    be = max((vec4(1f) - _e111), vec4(0.001f));
    let _e118 = al;
    let _e120 = be;
    denom = max(((2f * _e118) * _e120), vec4(0.001f));
    let _e126 = mu;
    let _e127 = mu;
    let _e129 = denom;
    fLo = clamp(((_e126 * _e127) / _e129), vec4(0f), vec4(1f));
    let _e137 = mu;
    let _e139 = al;
    let _e142 = be;
    fMid = clamp(((_e137 - (0.5f * _e139)) / _e142), vec4(0f), vec4(1f));
    let _e154 = mu;
    let _e158 = mu;
    let _e161 = denom;
    fHi = clamp((vec4(1f) - (((vec4(1f) - _e154) * (vec4(1f) - _e158)) / _e161)), vec4(0f), vec4(1f));
    let _e170 = fLo;
    let _e171 = fMid;
    let _e172 = al;
    let _e173 = mu;
    let _e176 = fHi;
    let _e177 = be;
    let _e178 = mu;
    uCdf = mix(mix(_e170, _e171, step(_e172, _e173)), _e176, step(_e177, _e178));
    let _e182 = mu;
    let _e183 = uCdf;
    let _e186 = al;
    uSat = mix(_e182, _e183, step(vec4(0.001f), _e186));
    let _e190 = uSat;
    let _e191 = uSat;
    let _e193 = a_1;
    let _e194 = b_1;
    satMix = max((_e190 * _e191), (min(_e193, _e194) * vec4(0.85f)));
    let _e207 = a_1;
    let _e208 = b_1;
    bothSat = smoothstep(vec4(0f), vec4(0.005882353f), min(_e207, _e208));
    let _e212 = dryMix;
    let _e213 = satMix;
    let _e214 = bothSat;
    return clamp(mix(_e212, _e213, _e214), vec4(0f), vec4(1f));
}

fn genusLsField(pKm_2: vec2<f32>) -> f32 {
    var pKm_3: vec2<f32>;
    var a_2: f32;
    var b_2: f32;
    var c_1: f32;
    var d: f32;

    pKm_3 = pKm_2;
    let _e20 = pKm_3;
    a_2 = sin(((dot(_e20, vec2<f32>(0.809f, 0.5878f)) * 0.11423974f) + 1.3f));
    let _e33 = pKm_3;
    b_2 = sin(((dot(_e33, vec2<f32>(-0.342f, 0.9397f)) * 0.07059759f) + 4.1f));
    let _e47 = pKm_3;
    c_1 = sin(((dot(_e47, vec2<f32>(0.9945f, -0.1045f)) * 0.043633234f) + 2.7f));
    let _e61 = pKm_3;
    d = sin(((dot(_e61, vec2<f32>(0.4695f, -0.8829f)) * 0.16981582f) + 0.6f));
    let _e78 = a_2;
    let _e81 = b_2;
    let _e85 = c_1;
    let _e89 = d;
    return (0.5f + (0.5f * ((((0.38f * _e78) + (0.28f * _e81)) + (0.18f * _e85)) + (0.16f * _e89))));
}

fn cycleHash(x: u32) -> u32 {
    var x_1: u32;

    x_1 = x;
    let _e20 = x_1;
    let _e21 = x_1;
    x_1 = (_e20 ^ (_e21 >> 16u));
    let _e25 = x_1;
    x_1 = (_e25 * 2146121005u);
    let _e28 = x_1;
    let _e29 = x_1;
    x_1 = (_e28 ^ (_e29 >> 15u));
    let _e33 = x_1;
    x_1 = (_e33 * 2221713035u);
    let _e36 = x_1;
    let _e37 = x_1;
    x_1 = (_e36 ^ (_e37 >> 16u));
    let _e41 = x_1;
    return _e41;
}

fn cycleCorner(c_2: vec2<f32>, clock: f32) -> f32 {
    var c_3: vec2<f32>;
    var clock_1: f32;
    var ic: vec2<u32>;
    var h: u32;
    var ph: f32;
    var rate: f32;

    c_3 = c_2;
    clock_1 = clock;
    let _e22 = c_3;
    let _e24 = vec2(4096f);
    ic = vec2<u32>((_e22 - (floor((_e22 / _e24)) * _e24)));
    let _e31 = ic;
    let _e35 = ic;
    let _e42 = cycleHash((((_e31.x * 1973u) + (_e35.y * 9277u)) + 26699u));
    h = _e42;
    let _e44 = h;
    ph = (f32((_e44 & 65535u)) / 65536f);
    let _e53 = h;
    rate = (0.7f + ((0.6f * f32((_e53 >> 16u))) / 65536f));
    let _e63 = clock_1;
    let _e64 = rate;
    let _e66 = ph;
    return sin((6.2831855f * fract(((_e63 * _e64) + _e66))));
}

fn cycleField(pKm_4: vec2<f32>, lamKm: f32, clock_2: f32) -> f32 {
    var pKm_5: vec2<f32>;
    var lamKm_1: f32;
    var clock_3: f32;
    var q: vec2<f32>;
    var i: vec2<f32>;
    var f: vec2<f32>;
    var w_1: vec2<f32>;
    var a_3: f32;
    var b_3: f32;
    var c_4: f32;
    var d_1: f32;

    pKm_5 = pKm_4;
    lamKm_1 = lamKm;
    clock_3 = clock_2;
    let _e32 = pKm_5;
    let _e34 = lamKm_1;
    q = (((mat2x2<f32>(vec2<f32>(0.8660254f, 0.5f), vec2<f32>(-0.5f, 0.8660254f)) * _e32) / vec2(max(_e34, 0.3f))) + vec2<f32>(0.37f, 0.71f));
    let _e44 = q;
    i = floor(_e44);
    let _e47 = q;
    f = fract(_e47);
    let _e50 = f;
    let _e51 = f;
    let _e55 = f;
    w_1 = ((_e50 * _e51) * (vec2(3f) - (2f * _e55)));
    let _e61 = i;
    let _e62 = clock_3;
    let _e63 = cycleCorner(_e61, _e62);
    a_3 = _e63;
    let _e65 = i;
    let _e70 = clock_3;
    let _e71 = cycleCorner((_e65 + vec2<f32>(1f, 0f)), _e70);
    b_3 = _e71;
    let _e73 = i;
    let _e78 = clock_3;
    let _e79 = cycleCorner((_e73 + vec2<f32>(0f, 1f)), _e78);
    c_4 = _e79;
    let _e81 = i;
    let _e86 = clock_3;
    let _e87 = cycleCorner((_e81 + vec2<f32>(1f, 1f)), _e86);
    d_1 = _e87;
    let _e89 = a_3;
    let _e90 = b_3;
    let _e91 = w_1;
    let _e94 = c_4;
    let _e95 = d_1;
    let _e96 = w_1;
    let _e99 = w_1;
    return mix(mix(_e89, _e90, _e91.x), mix(_e94, _e95, _e96.x), _e99.y);
}

fn warpWeatherUv(pKm_6: vec2<f32>, kKm: vec2<f32>, distK: f32, invTileKm: f32, footM: f32) -> vec2<f32> {
    var pKm_7: vec2<f32>;
    var kKm_1: vec2<f32>;
    var distK_1: f32;
    var invTileKm_1: f32;
    var footM_1: f32;
    var fade: f32;
    var pos: vec2<f32>;
    var dr: vec2<f32>;
    var n1_: vec4<f32>;
    var rPos: vec2<f32>;
    var n2_: vec4<f32>;

    pKm_7 = pKm_6;
    kKm_1 = kKm;
    distK_1 = distK;
    invTileKm_1 = invTileKm;
    footM_1 = footM;
    let _e31 = footM_1;
    fade = (1f - smoothstep(180f, 950f, _e31));
    let _e35 = fade;
    if (_e35 <= 0.01f) {
        return vec2(0f);
    }
    let _e40 = pKm_7;
    let _e41 = kKm_1;
    pos = (_e40 + _e41);
    let _e44 = distK_1;
    let _e47 = distK_1;
    dr = vec2<f32>((_e44 * 0.011f), (-(_e47) * 0.009f));
    let _e53 = pos;
    let _e56 = dr;
    let _e61 = textureSampleLevel(tNoiseTile, tNoiseTile_s, ((_e53 * 0.11f) + (_e56 * 0.5f)), 0f);
    n1_ = _e61;
    let _e71 = pos;
    rPos = (mat2x2<f32>(vec2<f32>(0.7986f, 0.6018f), vec2<f32>(-0.6018f, 0.7986f)) * _e71);
    let _e74 = rPos;
    let _e77 = dr;
    let _e80 = textureSampleLevel(tNoiseTile, tNoiseTile_s, ((_e74 * 0.29f) - _e77), 0f);
    n2_ = _e80;
    let _e82 = n1_;
    let _e89 = n2_;
    let _e97 = fade;
    let _e98 = invTileKm_1;
    return ((((_e82.yw - vec2(0.5f)) * 2.1f) + ((_e89.zw - vec2(0.5f)) * 0.95f)) * (_e97 * _e98));
}

fn clumpCloudCov(pKm_8: vec2<f32>, kKm_2: vec2<f32>, distK_2: f32, c_5: f32, wisp: f32, footM_2: f32) -> f32 {
    var pKm_9: vec2<f32>;
    var kKm_3: vec2<f32>;
    var distK_3: f32;
    var c_6: f32;
    var wisp_1: f32;
    var footM_3: f32;
    var fade_1: f32;
    var pos_1: vec2<f32>;
    var dr_1: vec2<f32>;
    var lod1_: f32;
    var t1_: vec4<f32>;
    var rPos_1: vec2<f32>;
    var t2_: vec4<f32>;
    var dome1_: f32;
    var dome2_: f32;
    var clump: f32;
    var edgeW: f32;
    var bodyW: f32;

    pKm_9 = pKm_8;
    kKm_3 = kKm_2;
    distK_3 = distK_2;
    c_6 = c_5;
    wisp_1 = wisp;
    footM_3 = footM_2;
    let _e30 = c_6;
    if (_e30 <= 0.003f) {
        let _e33 = c_6;
        return _e33;
    }
    let _e37 = footM_3;
    fade_1 = (1f - smoothstep(260f, 1400f, _e37));
    let _e41 = fade_1;
    if (_e41 <= 0.01f) {
        let _e44 = c_6;
        return _e44;
    }
    let _e45 = pKm_9;
    let _e46 = kKm_3;
    pos_1 = (_e45 + _e46);
    let _e49 = distK_3;
    let _e52 = distK_3;
    dr_1 = vec2<f32>((_e49 * 0.013f), (-(_e52) * 0.01f));
    let _e59 = footM_3;
    lod1_ = max(0f, (log2((max(_e59, 1f) / 18f)) - 1f));
    let _e69 = pos_1;
    let _e72 = dr_1;
    let _e76 = lod1_;
    let _e77 = textureSampleLevel(tNoiseTile, tNoiseTile_s, ((_e69 * 0.24f) + (_e72 * 0.6f)), _e76);
    t1_ = _e77;
    let _e87 = pos_1;
    let _e89 = t1_;
    rPos_1 = ((mat2x2<f32>(vec2<f32>(0.7986f, 0.6018f), vec2<f32>(-0.6018f, 0.7986f)) * _e87) + ((_e89.yw - vec2(0.5f)) * 0.85f));
    let _e98 = rPos_1;
    let _e101 = dr_1;
    let _e103 = lod1_;
    let _e104 = textureSampleLevel(tNoiseTile, tNoiseTile_s, ((_e98 * 0.58f) - _e101), _e103);
    t2_ = _e104;
    let _e106 = t1_;
    let _e111 = t1_;
    dome1_ = clamp((_e106.x * (0.65f + (0.35f * sqrt(clamp((1f - (_e111.y * 0.85f)), 0f, 1f))))), 0f, 1f);
    let _e127 = t2_;
    let _e132 = t2_;
    dome2_ = clamp((_e127.x * (0.65f + (0.35f * sqrt(clamp((1f - (_e132.y * 0.85f)), 0f, 1f))))), 0f, 1f);
    let _e148 = dome1_;
    let _e149 = t1_;
    let _e153 = wisp_1;
    let _e161 = dome2_;
    let _e162 = t2_;
    let _e166 = wisp_1;
    clump = (((mix(_e148, _e149.w, (0.25f + (0.5f * _e153))) - 0.44f) * 0.68f) + ((mix(_e161, _e162.w, (0.3f + (0.48f * _e166))) - 0.46f) * 0.46f));
    let _e178 = c_6;
    let _e183 = c_6;
    edgeW = (smoothstep(0.003f, 0.05f, _e178) * (1f - smoothstep(0.42f, 0.88f, _e183)));
    let _e190 = c_6;
    let _e195 = c_6;
    bodyW = (smoothstep(0.32f, 0.75f, _e190) * (1f - smoothstep(0.92f, 0.995f, _e195)));
    let _e200 = c_6;
    let _e201 = clump;
    let _e203 = edgeW;
    let _e206 = bodyW;
    let _e210 = fade_1;
    return clamp((_e200 + ((_e201 * ((0.58f * _e203) + (0.26f * _e206))) * _e210)), 0f, 1f);
}

fn breakCloudHole(pKm_10: vec2<f32>, kKm_4: vec2<f32>, distK_4: f32, ms: f32, wisp_2: f32) -> f32 {
    var pKm_11: vec2<f32>;
    var kKm_5: vec2<f32>;
    var distK_5: f32;
    var ms_1: f32;
    var wisp_3: f32;
    var rimW: f32;
    var pos_2: vec2<f32>;
    var drift: vec2<f32>;
    var t1_1: vec4<f32>;
    var rotPos: vec2<f32>;
    var warp: vec2<f32>;
    var t2_1: vec4<f32>;
    var t3_: f32;
    var c1_: f32;
    var c2_: f32;
    var clump_1: f32;

    pKm_11 = pKm_10;
    kKm_5 = kKm_4;
    distK_5 = distK_4;
    ms_1 = ms;
    wisp_3 = wisp_2;
    let _e28 = ms_1;
    let _e31 = ms_1;
    if ((_e28 <= 0.002f) || (_e31 >= 0.992f)) {
        let _e35 = ms_1;
        return _e35;
    }
    let _e38 = ms_1;
    let _e43 = ms_1;
    rimW = (smoothstep(0.002f, 0.032f, _e38) * (1f - smoothstep(0.86f, 0.992f, _e43)));
    let _e48 = pKm_11;
    let _e49 = kKm_5;
    pos_2 = (_e48 + _e49);
    let _e52 = distK_5;
    let _e55 = distK_5;
    drift = vec2<f32>((_e52 * 0.014f), (-(_e55) * 0.011f));
    let _e61 = pos_2;
    let _e64 = drift;
    let _e69 = textureSampleLevel(tNoiseTile, tNoiseTile_s, ((_e61 * 0.095f) + (_e64 * 0.5f)), 0f);
    t1_1 = _e69;
    let _e79 = pos_2;
    rotPos = (mat2x2<f32>(vec2<f32>(0.7986f, 0.6018f), vec2<f32>(-0.6018f, 0.7986f)) * _e79);
    let _e82 = t1_1;
    warp = ((_e82.yw - vec2(0.5f)) * 0.32f);
    let _e90 = rotPos;
    let _e93 = warp;
    let _e95 = drift;
    let _e98 = textureSampleLevel(tNoiseTile, tNoiseTile_s, (((_e90 * 0.27f) + _e93) + _e95), 0f);
    t2_1 = _e98;
    let _e100 = pos_2;
    let _e103 = drift;
    let _e112 = textureSampleLevel(tNoiseTile, tNoiseTile_s, (((_e100 * 0.72f) - (_e103 * 1.3f)) + vec2<f32>(0.31f, 0.67f)), 0f);
    t3_ = _e112.w;
    let _e115 = t1_1;
    let _e117 = t1_1;
    let _e121 = wisp_3;
    c1_ = mix(_e115.x, _e117.w, (0.42f + (0.38f * _e121)));
    let _e126 = t2_1;
    let _e128 = t2_1;
    let _e132 = wisp_3;
    c2_ = mix(_e126.x, _e128.w, (0.38f + (0.42f * _e132)));
    let _e137 = c1_;
    let _e142 = c2_;
    let _e148 = t3_;
    clump_1 = ((((_e137 - 0.5f) * 0.52f) + ((_e142 - 0.5f) * 0.44f)) + ((_e148 - 0.5f) * 0.26f));
    let _e155 = ms_1;
    let _e156 = rimW;
    let _e157 = clump_1;
    return clamp((_e155 + ((_e156 * _e157) * 0.72f)), 0f, 1f);
}

fn cloudThinK(planeM: vec2<f32>, footM_4: f32, thinCut: vec4<f32>) -> vec4<f32> {
    var planeM_1: vec2<f32>;
    var footM_5: f32;
    var thinCut_1: vec4<f32>;
    var mipW: f32;
    var coarseCov: vec4<f32>;

    planeM_1 = planeM;
    footM_5 = footM_4;
    thinCut_1 = thinCut;
    let _e25 = footM_5;
    let _e31 = ub_1.u[1];
    mipW = max(0f, log2((max(_e25, 1f) / max((_e31.x / 512f), 1f))));
    let _e41 = planeM_1;
    let _e45 = ub_1.u[1];
    let _e51 = mipW;
    let _e54 = textureSampleLevel(tWeather, tWeather_s, (_e41 / vec2(max(_e45.x, 500f))), (_e51 + 3f));
    coarseCov = _e54;
    let _e60 = coarseCov;
    let _e61 = thinCut_1;
    let _e65 = thinCut_1;
    return smoothstep(vec4(0.08f), vec4(0.6f), clamp(((_e60 - _e61) / max((vec4(1f) - _e65), vec4(0.001f))), vec4(0f), vec4(1f)));
}

fn bodyMain() {
    var theta: f32;
    var r: f32;
    var planeM_2: vec2<f32>;
    var footM_6: f32;
    var inLayer: vec4<f32>;
    var local: f32;
    var local_1: f32;
    var hf: vec4<f32>;
    var pKm_12: vec2<f32>;
    var invTileM: f32;
    var baseUv: vec2<f32>;
    var lane0Wave: bool;
    var k0_: vec2<f32>;
    var d0_: f32;
    var cov: vec4<f32>;
    var gSheetDiff: vec4<f32>;
    var gThinCut: vec4<f32>;
    var gLA: vec4<f32> = vec4(0f);
    var mipW_1: f32;
    var invTileKm_2: f32;
    var k1_: vec2<f32>;
    var k2_: vec2<f32>;
    var k3_: vec2<f32>;
    var d1_: f32;
    var d2_: f32;
    var d3_: f32;
    var iceWarpKeep: vec4<f32>;
    var local_2: vec2<f32>;
    var w0_: vec2<f32>;
    var local_3: vec2<f32>;
    var w1_: vec2<f32>;
    var local_4: vec2<f32>;
    var w2_: vec2<f32>;
    var local_5: vec2<f32>;
    var w3_: vec2<f32>;
    var u0_: vec2<f32>;
    var u1_: vec2<f32>;
    var u2_: vec2<f32>;
    var u3_: vec2<f32>;
    var gLA2_: vec4<f32> = vec4(0f);
    var gLB: vec4<f32> = vec4(0f);
    var gSw: vec4<f32> = vec4(0f);
    var b0_: vec2<f32>;
    var b1_: vec2<f32>;
    var b2_: vec2<f32>;
    var b3_: vec2<f32>;
    var gLB2_: vec4<f32> = vec4(0f);
    var gSw3D: vec4<f32>;
    var local_6: f32;
    var local_7: f32;
    var local_8: f32;
    var local_9: f32;
    var gLs: vec4<f32>;
    var gLsExp: vec4<f32>;
    var covC: vec4<f32>;
    var cycC: vec4<f32> = vec4(0f);
    var cycFade: vec4<f32>;
    var cycA: vec4<f32>;
    var cf: f32;
    var cf_1: f32;
    var cf_2: f32;
    var cf_3: f32;
    var extKm: f32;
    var gMC: vec4<f32> = vec4(1f);
    var gMS: vec4<f32> = vec4(0f);
    var mUv: vec2<f32>;
    var ms_2: vec4<f32>;
    var local_10: f32;
    var local_11: f32;
    var mUv_1: vec2<f32>;
    var ms_3: vec4<f32>;
    var local_12: f32;
    var local_13: f32;
    var mUv_2: vec2<f32>;
    var ms_4: vec4<f32>;
    var local_14: f32;
    var local_15: f32;
    var mUv_3: vec2<f32>;
    var ms_5: vec4<f32>;
    var local_16: f32;
    var local_17: f32;
    var gLin: vec4<f32>;
    var gEdgeTargetPow: vec4<f32>;
    var gMacroEdgePow: vec4<f32>;
    var cutCov: vec4<f32>;
    var hasMacro: vec4<f32>;
    var clumpW: vec4<f32>;
    var local_18: vec4<f32>;
    var local_19: vec4<f32>;

    let _e19 = gl_FragCoord_1;
    let _e21 = gTile;
    theta = ((_e19.x / _e21.y) * 6.2831855f);
    let _e30 = ub_1.u[26];
    let _e32 = gl_FragCoord_1;
    let _e34 = gTile;
    let _e37 = gTile;
    let _e43 = ub_1.u[26];
    r = (_e30.x * (exp((((_e32.y - _e34.w) / _e37.z) * _e43.y)) - 1f));
    let _e51 = theta;
    let _e53 = theta;
    let _e56 = r;
    planeM_2 = (vec2<f32>(sin(_e51), cos(_e53)) * _e56);
    let _e60 = r;
    let _e64 = ub_1.u[0];
    footM_6 = max(1f, (_e60 * _e64.x));
    let _e74 = ub_1.u[8];
    inLayer = step(vec4(0.000001f), _e74);
    let _e77 = gTile;
    if (_e77.x < 0.5f) {
        local_1 = 0.2f;
    } else {
        let _e82 = gTile;
        if (_e82.x < 1.5f) {
            local = 0.8f;
        } else {
            local = 0.5f;
        }
        let _e89 = local;
        local_1 = _e89;
    }
    let _e91 = local_1;
    hf = vec4(_e91);
    let _e94 = planeM_2;
    pKm_12 = (_e94 * 0.001f);
    let _e102 = ub_1.u[1];
    invTileM = (1f / max(_e102.x, 500f));
    let _e108 = planeM_2;
    let _e109 = invTileM;
    baseUv = (_e108 * _e109);
    let _e115 = ub_1.u[25];
    let _e119 = inLayer;
    lane0Wave = ((_e115.x > 0.5f) && (_e119.x > 0.5f));
    let _e128 = ub_1.u[12];
    let _e133 = ub_1.u[13];
    k0_ = vec2<f32>(_e128.x, _e133.x);
    let _e137 = k0_;
    d0_ = length(_e137);
    gSheetDiff = vec4(0f);
    let _e149 = footM_6;
    let _e155 = ub_1.u[1];
    mipW_1 = max(0f, log2((max(_e149, 1f) / max((_e155.x / 512f), 1f))));
    let _e166 = invTileM;
    invTileKm_2 = (1000f * _e166);
    let _e172 = ub_1.u[12];
    let _e177 = ub_1.u[13];
    k1_ = vec2<f32>(_e172.y, _e177.y);
    let _e184 = ub_1.u[12];
    let _e189 = ub_1.u[13];
    k2_ = vec2<f32>(_e184.z, _e189.z);
    let _e196 = ub_1.u[12];
    let _e201 = ub_1.u[13];
    k3_ = vec2<f32>(_e196.w, _e201.w);
    let _e205 = k1_;
    d1_ = length(_e205);
    let _e208 = k2_;
    d2_ = length(_e208);
    let _e211 = k3_;
    d3_ = length(_e211);
    cov = vec4(0f);
    gThinCut = vec4(0f);
    let _e228 = ub_1.u[9];
    iceWarpKeep = (vec4(1f) - (0.88f * smoothstep(vec4(0.45f), vec4(0.85f), _e228)));
    let _e233 = inLayer;
    let _e237 = lane0Wave;
    let _e243 = ub_1.u[21];
    if (((_e233.x > 0.5f) && !(_e237)) && (_e243.x > 0.5f)) {
        let _e248 = pKm_12;
        let _e249 = k0_;
        let _e250 = d0_;
        let _e251 = invTileKm_2;
        let _e252 = footM_6;
        let _e253 = warpWeatherUv(_e248, _e249, _e250, _e251, _e252);
        let _e254 = iceWarpKeep;
        local_2 = (_e253 * _e254.x);
    } else {
        local_2 = vec2(0f);
    }
    let _e260 = local_2;
    w0_ = _e260;
    let _e262 = inLayer;
    let _e269 = ub_1.u[21];
    if ((_e262.y > 0.5f) && (_e269.y > 0.5f)) {
        let _e274 = pKm_12;
        let _e275 = k1_;
        let _e276 = d1_;
        let _e277 = invTileKm_2;
        let _e278 = footM_6;
        let _e279 = warpWeatherUv(_e274, _e275, _e276, _e277, _e278);
        let _e280 = iceWarpKeep;
        local_3 = (_e279 * _e280.y);
    } else {
        local_3 = vec2(0f);
    }
    let _e286 = local_3;
    w1_ = _e286;
    let _e288 = inLayer;
    let _e295 = ub_1.u[21];
    if ((_e288.z > 0.5f) && (_e295.z > 0.5f)) {
        let _e300 = pKm_12;
        let _e301 = k2_;
        let _e302 = d2_;
        let _e303 = invTileKm_2;
        let _e304 = footM_6;
        let _e305 = warpWeatherUv(_e300, _e301, _e302, _e303, _e304);
        let _e306 = iceWarpKeep;
        local_4 = (_e305 * _e306.z);
    } else {
        local_4 = vec2(0f);
    }
    let _e312 = local_4;
    w2_ = _e312;
    let _e314 = inLayer;
    let _e321 = ub_1.u[21];
    if ((_e314.w > 0.5f) && (_e321.w > 0.5f)) {
        let _e326 = pKm_12;
        let _e327 = k3_;
        let _e328 = d3_;
        let _e329 = invTileKm_2;
        let _e330 = footM_6;
        let _e331 = warpWeatherUv(_e326, _e327, _e328, _e329, _e330);
        let _e332 = iceWarpKeep;
        local_5 = (_e331 * _e332.w);
    } else {
        local_5 = vec2(0f);
    }
    let _e338 = local_5;
    w3_ = _e338;
    let _e340 = baseUv;
    let _e344 = ub_1.u[10];
    let _e349 = ub_1.u[11];
    let _e353 = w0_;
    u0_ = ((_e340 + vec2<f32>(_e344.x, _e349.x)) + _e353);
    let _e356 = baseUv;
    let _e360 = ub_1.u[10];
    let _e365 = ub_1.u[11];
    let _e369 = w1_;
    u1_ = ((_e356 + vec2<f32>(_e360.y, _e365.y)) + _e369);
    let _e372 = baseUv;
    let _e376 = ub_1.u[10];
    let _e381 = ub_1.u[11];
    let _e385 = w2_;
    u2_ = ((_e372 + vec2<f32>(_e376.z, _e381.z)) + _e385);
    let _e388 = baseUv;
    let _e392 = ub_1.u[10];
    let _e397 = ub_1.u[11];
    let _e401 = w3_;
    u3_ = ((_e388 + vec2<f32>(_e392.w, _e397.w)) + _e401);
    let _e404 = inLayer;
    let _e408 = lane0Wave;
    if ((_e404.x > 0.5f) && !(_e408)) {
        let _e412 = u0_;
        let _e416 = ub_1.u[15];
        let _e419 = mipW_1;
        let _e420 = textureSampleLevel(tWeather, tWeather_s, (_e412 + _e416.xy), _e419);
        gLA.x = _e420.x;
    }
    let _e422 = inLayer;
    if (_e422.y > 0.5f) {
        let _e427 = u1_;
        let _e431 = ub_1.u[15];
        let _e434 = mipW_1;
        let _e435 = textureSampleLevel(tWeather, tWeather_s, (_e427 + _e431.xy), _e434);
        gLA.y = _e435.y;
    }
    let _e437 = inLayer;
    if (_e437.z > 0.5f) {
        let _e442 = u2_;
        let _e446 = ub_1.u[15];
        let _e449 = mipW_1;
        let _e450 = textureSampleLevel(tWeather, tWeather_s, (_e442 + _e446.xy), _e449);
        gLA.z = _e450.z;
    }
    let _e452 = inLayer;
    if (_e452.w > 0.5f) {
        let _e457 = u3_;
        let _e461 = ub_1.u[15];
        let _e464 = mipW_1;
        let _e465 = textureSampleLevel(tWeather, tWeather_s, (_e457 + _e461.xy), _e464);
        gLA.w = _e465.w;
    }
    let _e470 = ub_1.u[16];
    if (_e470.x > 0.002f) {
        {
            let _e477 = inLayer;
            let _e481 = lane0Wave;
            if ((_e477.x > 0.5f) && !(_e481)) {
                let _e485 = u0_;
                let _e489 = ub_1.u[15];
                let _e492 = mipW_1;
                let _e493 = textureSampleLevel(tWeather, tWeather_s, (_e485 + _e489.zw), _e492);
                gLA2_.x = _e493.x;
            }
            let _e495 = inLayer;
            if (_e495.y > 0.5f) {
                let _e500 = u1_;
                let _e504 = ub_1.u[15];
                let _e507 = mipW_1;
                let _e508 = textureSampleLevel(tWeather, tWeather_s, (_e500 + _e504.zw), _e507);
                gLA2_.y = _e508.y;
            }
            let _e510 = inLayer;
            if (_e510.z > 0.5f) {
                let _e515 = u2_;
                let _e519 = ub_1.u[15];
                let _e522 = mipW_1;
                let _e523 = textureSampleLevel(tWeather, tWeather_s, (_e515 + _e519.zw), _e522);
                gLA2_.z = _e523.z;
            }
            let _e525 = inLayer;
            if (_e525.w > 0.5f) {
                let _e530 = u3_;
                let _e534 = ub_1.u[15];
                let _e537 = mipW_1;
                let _e538 = textureSampleLevel(tWeather, tWeather_s, (_e530 + _e534.zw), _e537);
                gLA2_.w = _e538.w;
            }
            let _e540 = gLA;
            let _e541 = gLA2_;
            let _e545 = ub_1.u[16];
            gLA = mix(_e540, _e541, vec4(_e545.x));
        }
    }
    let _e552 = ub_1.u[19];
    if (_e552.x > 0.5f) {
        {
            let _e562 = baseUv;
            let _e563 = k0_;
            let _e564 = invTileKm_2;
            let _e567 = w0_;
            let _e569 = genusSheetB(((_e562 + (_e563 * _e564)) + _e567));
            b0_ = _e569;
            let _e571 = baseUv;
            let _e572 = k1_;
            let _e573 = invTileKm_2;
            let _e576 = w1_;
            let _e578 = genusSheetB(((_e571 + (_e572 * _e573)) + _e576));
            b1_ = _e578;
            let _e580 = baseUv;
            let _e581 = k2_;
            let _e582 = invTileKm_2;
            let _e585 = w2_;
            let _e587 = genusSheetB(((_e580 + (_e581 * _e582)) + _e585));
            b2_ = _e587;
            let _e589 = baseUv;
            let _e590 = k3_;
            let _e591 = invTileKm_2;
            let _e594 = w3_;
            let _e596 = genusSheetB(((_e589 + (_e590 * _e591)) + _e594));
            b3_ = _e596;
            let _e598 = inLayer;
            let _e602 = lane0Wave;
            if ((_e598.x > 0.5f) && !(_e602)) {
                {
                    let _e606 = b0_;
                    let _e610 = ub_1.u[15];
                    let _e613 = mipW_1;
                    let _e614 = textureSampleLevel(tWeather, tWeather_s, (_e606 + _e610.xy), _e613);
                    gLB.x = _e614.x;
                    let _e617 = pKm_12;
                    let _e618 = k0_;
                    let _e620 = genusSheetW((_e617 + _e618));
                    gSw.x = _e620;
                }
            }
            let _e621 = inLayer;
            if (_e621.y > 0.5f) {
                {
                    let _e626 = b1_;
                    let _e630 = ub_1.u[15];
                    let _e633 = mipW_1;
                    let _e634 = textureSampleLevel(tWeather, tWeather_s, (_e626 + _e630.xy), _e633);
                    gLB.y = _e634.y;
                    let _e637 = pKm_12;
                    let _e638 = k1_;
                    let _e640 = genusSheetW((_e637 + _e638));
                    gSw.y = _e640;
                }
            }
            let _e641 = inLayer;
            if (_e641.z > 0.5f) {
                {
                    let _e646 = b2_;
                    let _e650 = ub_1.u[15];
                    let _e653 = mipW_1;
                    let _e654 = textureSampleLevel(tWeather, tWeather_s, (_e646 + _e650.xy), _e653);
                    gLB.z = _e654.z;
                    let _e657 = pKm_12;
                    let _e658 = k2_;
                    let _e660 = genusSheetW((_e657 + _e658));
                    gSw.z = _e660;
                }
            }
            let _e661 = inLayer;
            if (_e661.w > 0.5f) {
                {
                    let _e666 = b3_;
                    let _e670 = ub_1.u[15];
                    let _e673 = mipW_1;
                    let _e674 = textureSampleLevel(tWeather, tWeather_s, (_e666 + _e670.xy), _e673);
                    gLB.w = _e674.w;
                    let _e677 = pKm_12;
                    let _e678 = k3_;
                    let _e680 = genusSheetW((_e677 + _e678));
                    gSw.w = _e680;
                }
            }
            let _e684 = ub_1.u[16];
            if (_e684.x > 0.002f) {
                {
                    let _e691 = inLayer;
                    let _e695 = lane0Wave;
                    if ((_e691.x > 0.5f) && !(_e695)) {
                        let _e699 = b0_;
                        let _e703 = ub_1.u[15];
                        let _e706 = mipW_1;
                        let _e707 = textureSampleLevel(tWeather, tWeather_s, (_e699 + _e703.zw), _e706);
                        gLB2_.x = _e707.x;
                    }
                    let _e709 = inLayer;
                    if (_e709.y > 0.5f) {
                        let _e714 = b1_;
                        let _e718 = ub_1.u[15];
                        let _e721 = mipW_1;
                        let _e722 = textureSampleLevel(tWeather, tWeather_s, (_e714 + _e718.zw), _e721);
                        gLB2_.y = _e722.y;
                    }
                    let _e724 = inLayer;
                    if (_e724.z > 0.5f) {
                        let _e729 = b2_;
                        let _e733 = ub_1.u[15];
                        let _e736 = mipW_1;
                        let _e737 = textureSampleLevel(tWeather, tWeather_s, (_e729 + _e733.zw), _e736);
                        gLB2_.z = _e737.z;
                    }
                    let _e739 = inLayer;
                    if (_e739.w > 0.5f) {
                        let _e744 = b3_;
                        let _e748 = ub_1.u[15];
                        let _e751 = mipW_1;
                        let _e752 = textureSampleLevel(tWeather, tWeather_s, (_e744 + _e748.zw), _e751);
                        gLB2_.w = _e752.w;
                    }
                    let _e754 = gLB;
                    let _e755 = gLB2_;
                    let _e759 = ub_1.u[16];
                    gLB = mix(_e754, _e755, vec4(_e759.x));
                }
            }
            let _e763 = gLA;
            let _e764 = gLB;
            gSheetDiff = clamp((_e763 - _e764), vec4(-1f), vec4(1f));
            let _e772 = gSw;
            let _e773 = gSw;
            let _e777 = hf;
            let _e781 = gSheetDiff;
            let _e793 = ub_1.u[21];
            gSw3D = clamp(mix(_e772, clamp((((_e773 * 0.44f) + (0.56f * _e777)) + (0.14f * _e781)), vec4(0f), vec4(1f)), (0.74f * _e793)), vec4(0f), vec4(1f));
            let _e802 = gLA;
            let _e803 = gLB;
            let _e804 = gSw3D;
            let _e805 = genusSheetMix(_e802, _e803, _e804);
            gLA = _e805;
        }
    }
    let _e806 = gLA;
    cov = _e806;
    let _e810 = ub_1.u[20];
    if (_e810.x > 0.001f) {
        {
            let _e814 = inLayer;
            if (_e814.x > 0.5f) {
                let _e818 = pKm_12;
                let _e819 = k0_;
                let _e821 = genusLsField((_e818 + _e819));
                local_6 = _e821;
            } else {
                local_6 = 0.5f;
            }
            let _e824 = local_6;
            let _e825 = inLayer;
            if (_e825.y > 0.5f) {
                let _e829 = pKm_12;
                let _e830 = k1_;
                let _e832 = genusLsField((_e829 + _e830));
                local_7 = _e832;
            } else {
                local_7 = 0.5f;
            }
            let _e835 = local_7;
            let _e836 = inLayer;
            if (_e836.z > 0.5f) {
                let _e840 = pKm_12;
                let _e841 = k2_;
                let _e843 = genusLsField((_e840 + _e841));
                local_8 = _e843;
            } else {
                local_8 = 0.5f;
            }
            let _e846 = local_8;
            let _e847 = inLayer;
            if (_e847.w > 0.5f) {
                let _e851 = pKm_12;
                let _e852 = k3_;
                let _e854 = genusLsField((_e851 + _e852));
                local_9 = _e854;
            } else {
                local_9 = 0.5f;
            }
            let _e857 = local_9;
            gLs = vec4<f32>(_e824, _e835, _e846, _e857);
            let _e863 = ub_1.u[20];
            let _e872 = ub_1.u[22];
            let _e879 = gLs;
            gLsExp = exp((((-(_e863.x) * (vec4(1f) - (0.65f * _e872))) * 0.75f) * ((2f * _e879) - vec4(1f))));
            let _e887 = cov;
            covC = clamp(_e887, vec4(0f), vec4(1f));
            let _e894 = covC;
            let _e898 = gLsExp;
            let _e902 = covC;
            cov = (pow(max(_e894, vec4(0.0001f)), _e898) * step(vec4(0.0001f), _e902));
        }
    }
    let _e911 = ub_1.u[18];
    let _e912 = inLayer;
    if (dot(_e911, _e912) > 0.001f) {
        {
            let _e921 = ub_1.u[24];
            let _e927 = ub_1.u[24];
            let _e930 = footM_6;
            cycFade = (vec4(1f) - smoothstep((_e921 * 500f), (_e927 * 2000f), vec4(_e930)));
            let _e938 = ub_1.u[18];
            let _e939 = cycFade;
            cycA = ((_e938 * _e939) * 0.25f);
            let _e944 = inLayer;
            let _e948 = lane0Wave;
            let _e951 = cycA;
            let _e956 = cov;
            if ((((_e944.x > 0.5f) && !(_e948)) && (_e951.x > 0.001f)) && (_e956.x > 0.0001f)) {
                {
                    let _e961 = cycA;
                    let _e963 = pKm_12;
                    let _e964 = k0_;
                    let _e969 = ub_1.u[24];
                    let _e974 = ub_1.u[17];
                    let _e976 = cycleField((_e963 + _e964), _e969.x, _e974.x);
                    cf = (_e961.x * _e976);
                    let _e982 = ub_1.u[3];
                    let _e989 = ub_1.u[14];
                    if ((_e982.x > 0.5f) && (_e989.x >= -0.5f)) {
                        let _e996 = cf;
                        cycC.x = _e996;
                    } else {
                        let _e998 = cov;
                        let _e1000 = cf;
                        cov.x = clamp((_e998.x + _e1000), 0.0001f, 1f);
                    }
                }
            }
            let _e1005 = inLayer;
            let _e1009 = cycA;
            let _e1014 = cov;
            if (((_e1005.y > 0.5f) && (_e1009.y > 0.001f)) && (_e1014.y > 0.0001f)) {
                {
                    let _e1019 = cycA;
                    let _e1021 = pKm_12;
                    let _e1022 = k1_;
                    let _e1027 = ub_1.u[24];
                    let _e1032 = ub_1.u[17];
                    let _e1034 = cycleField((_e1021 + _e1022), _e1027.y, _e1032.y);
                    cf_1 = (_e1019.y * _e1034);
                    let _e1040 = ub_1.u[3];
                    let _e1047 = ub_1.u[14];
                    if ((_e1040.x > 0.5f) && (_e1047.y >= -0.5f)) {
                        let _e1054 = cf_1;
                        cycC.y = _e1054;
                    } else {
                        let _e1056 = cov;
                        let _e1058 = cf_1;
                        cov.y = clamp((_e1056.y + _e1058), 0.0001f, 1f);
                    }
                }
            }
            let _e1063 = inLayer;
            let _e1067 = cycA;
            let _e1072 = cov;
            if (((_e1063.z > 0.5f) && (_e1067.z > 0.001f)) && (_e1072.z > 0.0001f)) {
                {
                    let _e1077 = cycA;
                    let _e1079 = pKm_12;
                    let _e1080 = k2_;
                    let _e1085 = ub_1.u[24];
                    let _e1090 = ub_1.u[17];
                    let _e1092 = cycleField((_e1079 + _e1080), _e1085.z, _e1090.z);
                    cf_2 = (_e1077.z * _e1092);
                    let _e1098 = ub_1.u[3];
                    let _e1105 = ub_1.u[14];
                    if ((_e1098.x > 0.5f) && (_e1105.z >= -0.5f)) {
                        let _e1112 = cf_2;
                        cycC.z = _e1112;
                    } else {
                        let _e1114 = cov;
                        let _e1116 = cf_2;
                        cov.z = clamp((_e1114.z + _e1116), 0.0001f, 1f);
                    }
                }
            }
            let _e1121 = inLayer;
            let _e1125 = cycA;
            let _e1130 = cov;
            if (((_e1121.w > 0.5f) && (_e1125.w > 0.001f)) && (_e1130.w > 0.0001f)) {
                {
                    let _e1135 = cycA;
                    let _e1137 = pKm_12;
                    let _e1138 = k3_;
                    let _e1143 = ub_1.u[24];
                    let _e1148 = ub_1.u[17];
                    let _e1150 = cycleField((_e1137 + _e1138), _e1143.w, _e1148.w);
                    cf_3 = (_e1135.w * _e1150);
                    let _e1156 = ub_1.u[3];
                    let _e1163 = ub_1.u[14];
                    if ((_e1156.x > 0.5f) && (_e1163.w >= -0.5f)) {
                        let _e1170 = cf_3;
                        cycC.w = _e1170;
                    } else {
                        let _e1172 = cov;
                        let _e1174 = cf_3;
                        cov.w = clamp((_e1172.w + _e1174), 0.0001f, 1f);
                    }
                }
            }
        }
    }
    let _e1182 = ub_1.u[3];
    if (_e1182.x > 0.5f) {
        {
            let _e1189 = ub_1.u[2];
            extKm = max((_e1189.x * 0.001f), 1f);
            let _e1202 = inLayer;
            let _e1209 = ub_1.u[14];
            if ((_e1202.x > 0.5f) && (_e1209.x >= -0.5f)) {
                {
                    let _e1215 = pKm_12;
                    let _e1219 = ub_1.u[6];
                    let _e1224 = ub_1.u[7];
                    let _e1228 = extKm;
                    mUv = clamp((((_e1215 + vec2<f32>(_e1219.x, _e1224.x)) / vec2(_e1228)) + vec2(0.5f)), vec2(0f), vec2(1f));
                    let _e1240 = mUv;
                    let _e1244 = ub_1.u[4];
                    let _e1246 = sampleMacroPair(_e1240, _e1244.x);
                    ms_2 = _e1246;
                    let _e1252 = ub_1.u[14];
                    if (_e1252.x < 0.5f) {
                        let _e1256 = ms_2;
                        local_11 = _e1256.x;
                    } else {
                        let _e1261 = ub_1.u[14];
                        if (_e1261.x < 1.5f) {
                            let _e1265 = ms_2;
                            local_10 = _e1265.y;
                        } else {
                            let _e1267 = ms_2;
                            local_10 = _e1267.z;
                        }
                        let _e1270 = local_10;
                        local_11 = _e1270;
                    }
                    let _e1272 = local_11;
                    gMC.x = _e1272;
                    let _e1274 = gMC;
                    let _e1278 = cycC;
                    gMC.x = clamp((_e1274.x * (1f + (4f * _e1278.x))), 0f, 1f);
                    let _e1287 = pKm_12;
                    let _e1288 = k0_;
                    let _e1289 = d0_;
                    let _e1290 = gMC;
                    let _e1298 = textureSampleLevel(tMacroLut, tMacroLut_s, vec2<f32>(clamp(_e1290.x, 0f, 1f), 0.5f), 0f);
                    let _e1303 = ub_1.u[23];
                    let _e1305 = breakCloudHole(_e1287, _e1288, _e1289, _e1298.x, _e1303.x);
                    gMS.x = _e1305;
                }
            }
            let _e1306 = inLayer;
            let _e1313 = ub_1.u[14];
            if ((_e1306.y > 0.5f) && (_e1313.y >= -0.5f)) {
                {
                    let _e1319 = pKm_12;
                    let _e1323 = ub_1.u[6];
                    let _e1328 = ub_1.u[7];
                    let _e1332 = extKm;
                    mUv_1 = clamp((((_e1319 + vec2<f32>(_e1323.y, _e1328.y)) / vec2(_e1332)) + vec2(0.5f)), vec2(0f), vec2(1f));
                    let _e1344 = mUv_1;
                    let _e1348 = ub_1.u[4];
                    let _e1350 = sampleMacroPair(_e1344, _e1348.x);
                    ms_3 = _e1350;
                    let _e1356 = ub_1.u[14];
                    if (_e1356.y < 0.5f) {
                        let _e1360 = ms_3;
                        local_13 = _e1360.x;
                    } else {
                        let _e1365 = ub_1.u[14];
                        if (_e1365.y < 1.5f) {
                            let _e1369 = ms_3;
                            local_12 = _e1369.y;
                        } else {
                            let _e1371 = ms_3;
                            local_12 = _e1371.z;
                        }
                        let _e1374 = local_12;
                        local_13 = _e1374;
                    }
                    let _e1376 = local_13;
                    gMC.y = _e1376;
                    let _e1378 = gMC;
                    let _e1382 = cycC;
                    gMC.y = clamp((_e1378.y * (1f + (4f * _e1382.y))), 0f, 1f);
                    let _e1391 = pKm_12;
                    let _e1392 = k1_;
                    let _e1393 = d1_;
                    let _e1394 = gMC;
                    let _e1402 = textureSampleLevel(tMacroLut, tMacroLut_s, vec2<f32>(clamp(_e1394.y, 0f, 1f), 0.5f), 0f);
                    let _e1407 = ub_1.u[23];
                    let _e1409 = breakCloudHole(_e1391, _e1392, _e1393, _e1402.y, _e1407.y);
                    gMS.y = _e1409;
                }
            }
            let _e1410 = inLayer;
            let _e1417 = ub_1.u[14];
            if ((_e1410.z > 0.5f) && (_e1417.z >= -0.5f)) {
                {
                    let _e1423 = pKm_12;
                    let _e1427 = ub_1.u[6];
                    let _e1432 = ub_1.u[7];
                    let _e1436 = extKm;
                    mUv_2 = clamp((((_e1423 + vec2<f32>(_e1427.z, _e1432.z)) / vec2(_e1436)) + vec2(0.5f)), vec2(0f), vec2(1f));
                    let _e1448 = mUv_2;
                    let _e1452 = ub_1.u[4];
                    let _e1454 = sampleMacroPair(_e1448, _e1452.x);
                    ms_4 = _e1454;
                    let _e1460 = ub_1.u[14];
                    if (_e1460.z < 0.5f) {
                        let _e1464 = ms_4;
                        local_15 = _e1464.x;
                    } else {
                        let _e1469 = ub_1.u[14];
                        if (_e1469.z < 1.5f) {
                            let _e1473 = ms_4;
                            local_14 = _e1473.y;
                        } else {
                            let _e1475 = ms_4;
                            local_14 = _e1475.z;
                        }
                        let _e1478 = local_14;
                        local_15 = _e1478;
                    }
                    let _e1480 = local_15;
                    gMC.z = _e1480;
                    let _e1482 = gMC;
                    let _e1486 = cycC;
                    gMC.z = clamp((_e1482.z * (1f + (4f * _e1486.z))), 0f, 1f);
                    let _e1495 = pKm_12;
                    let _e1496 = k2_;
                    let _e1497 = d2_;
                    let _e1498 = gMC;
                    let _e1506 = textureSampleLevel(tMacroLut, tMacroLut_s, vec2<f32>(clamp(_e1498.z, 0f, 1f), 0.5f), 0f);
                    let _e1511 = ub_1.u[23];
                    let _e1513 = breakCloudHole(_e1495, _e1496, _e1497, _e1506.z, _e1511.z);
                    gMS.z = _e1513;
                }
            }
            let _e1514 = inLayer;
            let _e1521 = ub_1.u[14];
            if ((_e1514.w > 0.5f) && (_e1521.w >= -0.5f)) {
                {
                    let _e1527 = pKm_12;
                    let _e1531 = ub_1.u[6];
                    let _e1536 = ub_1.u[7];
                    let _e1540 = extKm;
                    mUv_3 = clamp((((_e1527 + vec2<f32>(_e1531.w, _e1536.w)) / vec2(_e1540)) + vec2(0.5f)), vec2(0f), vec2(1f));
                    let _e1552 = mUv_3;
                    let _e1556 = ub_1.u[4];
                    let _e1558 = sampleMacroPair(_e1552, _e1556.x);
                    ms_5 = _e1558;
                    let _e1564 = ub_1.u[14];
                    if (_e1564.w < 0.5f) {
                        let _e1568 = ms_5;
                        local_17 = _e1568.x;
                    } else {
                        let _e1573 = ub_1.u[14];
                        if (_e1573.w < 1.5f) {
                            let _e1577 = ms_5;
                            local_16 = _e1577.y;
                        } else {
                            let _e1579 = ms_5;
                            local_16 = _e1579.z;
                        }
                        let _e1582 = local_16;
                        local_17 = _e1582;
                    }
                    let _e1584 = local_17;
                    gMC.w = _e1584;
                    let _e1586 = gMC;
                    let _e1590 = cycC;
                    gMC.w = clamp((_e1586.w * (1f + (4f * _e1590.w))), 0f, 1f);
                    let _e1599 = pKm_12;
                    let _e1600 = k3_;
                    let _e1601 = d3_;
                    let _e1602 = gMC;
                    let _e1610 = textureSampleLevel(tMacroLut, tMacroLut_s, vec2<f32>(clamp(_e1602.w, 0f, 1f), 0.5f), 0f);
                    let _e1615 = ub_1.u[23];
                    let _e1617 = breakCloudHole(_e1599, _e1600, _e1601, _e1610.w, _e1615.w);
                    gMS.w = _e1617;
                }
            }
            let _e1618 = cov;
            let _e1619 = gMS;
            let _e1623 = gMS;
            gLin = clamp(((_e1618 - _e1619) / max((vec4(1f) - _e1623), vec4(0.001f))), vec4(0f), vec4(1f));
            let _e1642 = ub_1.u[23];
            gEdgeTargetPow = mix(vec4(1.85f), vec4(1.12f), clamp(_e1642, vec4(0f), vec4(1f)));
            let _e1652 = gEdgeTargetPow;
            let _e1653 = gMS;
            let _e1667 = gMC;
            gMacroEdgePow = mix(vec4(1f), _e1652, (clamp((_e1653 * 1.25f), vec4(0f), vec4(1f)) * (vec4(1f) - smoothstep(vec4(0.72f), vec4(0.96f), _e1667))));
            let _e1673 = gLin;
            let _e1677 = gMacroEdgePow;
            let _e1681 = gLin;
            cutCov = (pow(max(_e1673, vec4(0.0001f)), _e1677) * step(vec4(0.0001f), _e1681));
            let _e1691 = ub_1.u[14];
            hasMacro = step(vec4(-0.5f), _e1691);
            let _e1694 = cov;
            let _e1695 = cutCov;
            let _e1696 = hasMacro;
            cov = mix(_e1694, _e1695, _e1696);
            let _e1700 = gMS;
            let _e1701 = hasMacro;
            gThinCut = mix(vec4(0f), _e1700, _e1701);
        }
    }
    let _e1713 = ub_1.u[22];
    let _e1727 = ub_1.u[9];
    clumpW = ((vec4(1f) - (0.65f * smoothstep(vec4(0.08f), vec4(0.32f), _e1713))) * (vec4(1f) - (0.78f * smoothstep(vec4(0.45f), vec4(0.85f), _e1727))));
    let _e1733 = inLayer;
    let _e1737 = lane0Wave;
    let _e1743 = ub_1.u[21];
    if (((_e1733.x > 0.5f) && !(_e1737)) && (_e1743.x > 0.5f)) {
        let _e1749 = cov;
        let _e1751 = pKm_12;
        let _e1752 = k0_;
        let _e1753 = d0_;
        let _e1754 = cov;
        let _e1759 = ub_1.u[23];
        let _e1761 = footM_6;
        let _e1762 = clumpCloudCov(_e1751, _e1752, _e1753, _e1754.x, _e1759.x, _e1761);
        let _e1763 = clumpW;
        cov.x = mix(_e1749.x, _e1762, _e1763.x);
    }
    let _e1766 = inLayer;
    let _e1773 = ub_1.u[21];
    if ((_e1766.y > 0.5f) && (_e1773.y > 0.5f)) {
        let _e1779 = cov;
        let _e1781 = pKm_12;
        let _e1782 = k1_;
        let _e1783 = d1_;
        let _e1784 = cov;
        let _e1789 = ub_1.u[23];
        let _e1791 = footM_6;
        let _e1792 = clumpCloudCov(_e1781, _e1782, _e1783, _e1784.y, _e1789.y, _e1791);
        let _e1793 = clumpW;
        cov.y = mix(_e1779.y, _e1792, _e1793.y);
    }
    let _e1796 = inLayer;
    let _e1803 = ub_1.u[21];
    if ((_e1796.z > 0.5f) && (_e1803.z > 0.5f)) {
        let _e1809 = cov;
        let _e1811 = pKm_12;
        let _e1812 = k2_;
        let _e1813 = d2_;
        let _e1814 = cov;
        let _e1819 = ub_1.u[23];
        let _e1821 = footM_6;
        let _e1822 = clumpCloudCov(_e1811, _e1812, _e1813, _e1814.z, _e1819.z, _e1821);
        let _e1823 = clumpW;
        cov.z = mix(_e1809.z, _e1822, _e1823.z);
    }
    let _e1826 = inLayer;
    let _e1833 = ub_1.u[21];
    if ((_e1826.w > 0.5f) && (_e1833.w > 0.5f)) {
        let _e1839 = cov;
        let _e1841 = pKm_12;
        let _e1842 = k3_;
        let _e1843 = d3_;
        let _e1844 = cov;
        let _e1849 = ub_1.u[23];
        let _e1851 = footM_6;
        let _e1852 = clumpCloudCov(_e1841, _e1842, _e1843, _e1844.w, _e1849.w, _e1851);
        let _e1853 = clumpW;
        cov.w = mix(_e1839.w, _e1852, _e1853.w);
    }
    let _e1856 = gTile;
    if (_e1856.x < 1.5f) {
        let _e1860 = cov;
        let _e1861 = inLayer;
        local_19 = (_e1860 * _e1861);
    } else {
        let _e1863 = gTile;
        if (_e1863.x < 2.5f) {
            let _e1867 = gSheetDiff;
            local_18 = ((_e1867 * 0.5f) + vec4(0.5f));
        } else {
            let _e1873 = planeM_2;
            let _e1874 = footM_6;
            let _e1875 = gThinCut;
            let _e1876 = cloudThinK(_e1873, _e1874, _e1875);
            local_18 = _e1876;
        }
        let _e1878 = local_18;
        local_19 = _e1878;
    }
    let _e1880 = local_19;
    fragColor = _e1880;
    return;
}

fn main_1() {
    var t: f32;

    let _e19 = gl_FragCoord_1;
    let _e24 = ub_1.u[27];
    t = floor((_e19.y / _e24.y));
    let _e30 = t;
    let _e34 = ub_1.u[27];
    let _e35 = _e34.xy;
    let _e36 = t;
    let _e40 = ub_1.u[27];
    gTile = vec4<f32>(_e30, _e35.x, _e35.y, (_e36 * _e40.y));
    bodyMain();
    return;
}

@fragment
fn main(@builtin(position) gl_FragCoord: vec4<f32>) -> FragmentOutput {
    gl_FragCoord_1 = gl_FragCoord;
    main_1();
    let _e36 = fragColor;
    return FragmentOutput(_e36);
}
`,
};

export const CLOUD_DIST_READ: GeneratedPass = {
  uniforms: {"uDistBake":[0,4],"uDistBakeV":[1,4],"uDensityScales":[2,4],"uProfExpTerms":[3,4],"uProfExponents":[4,4],"uProfLinearTerms":[5,4],"uProfConstTerms":[6,4],"uDensPow":[7,4],"uThin":[8,4],"uTauVar":[9,4],"uIceFrac":[10,4],"uDriftKmU":[11,4],"uDriftKmV":[12,4],"uGenusOn":[13,4],"uGenusMode":[14,4],"uGenusBase":[15,4],"uGenusTop":[16,4],"uGenusEdge":[17,4],"uGenusFloor":[18,4],"uErode":[19,4],"uCarve":[20,4],"uWisp":[21,4],"uCellAmp":[22,4],"uCellLamKm":[23,4],"uCellDir":[24,4],"uTurbulence":[25,4],"uWaveOn":[26,1]},
  count: 27,
  stride: 27,
  textures: {"tNoiseTile":8,"tDistBake":10},
  wgsl: /* wgsl */ `struct dm_UB {
    u: array<vec4<f32>, 27>,
}


const dm_PI: f32 = 3.1415927f;
const dm_RECIPROCAL_PI: f32 = 0.31830987f;
const dm_RECIPROCAL_PI4_: f32 = 0.07957747f;

@group(0) @binding(7)
var<uniform> dm_ub: dm_UB;
@group(0) @binding(8)
var dm_tNoiseTile: texture_2d<f32>;
@group(0) @binding(9)
var dm_tNoiseTile_s: sampler;
@group(0) @binding(10)
var dm_tDistBake: texture_2d<f32>;
@group(0) @binding(11)
var dm_tDistBake_s: sampler;

fn dm_distBakeTile(st: vec2<f32>, tile: f32) -> vec4<f32> {
    var st_1: vec2<f32>;
    var tile_1: f32;

    st_1 = st;
    tile_1 = tile;
    let _e17 = st_1;
    let _e19 = tile_1;
    let _e20 = st_1;
    let _e27 = textureSampleLevel(dm_tDistBake, dm_tDistBake_s, vec2<f32>(_e17.x, ((_e19 + _e20.y) / 4f)), 0f);
    return _e27;
}

fn dm_getLayerDensity(hf: vec4<f32>) -> vec4<f32> {
    var hf_1: vec4<f32>;

    hf_1 = hf;
    let _e18 = dm_ub.u[3];
    let _e22 = dm_ub.u[4];
    let _e23 = hf_1;
    let _e30 = dm_ub.u[5];
    let _e31 = hf_1;
    let _e37 = dm_ub.u[6];
    return (((_e18 * exp((_e22 * _e23))) + (_e30 * _e31)) + _e37);
}

fn dm_cloudUpperShade(cov: f32, densPow: f32, iceF: f32) -> f32 {
    var cov_1: f32;
    var densPow_1: f32;
    var iceF_1: f32;

    cov_1 = cov;
    densPow_1 = densPow;
    iceF_1 = iceF;
    let _e19 = cov_1;
    let _e22 = densPow_1;
    let _e26 = iceF_1;
    return (pow(max(_e19, 0.0001f), _e22) * mix(0.42f, 0.16f, _e26));
}

fn dm_evalCellLane(pKm: vec2<f32>, lam: f32, dir: f32, lw: f32, footM: f32, turb: f32) -> f32 {
    var pKm_1: vec2<f32>;
    var lam_1: f32;
    var dir_1: f32;
    var lw_1: f32;
    var footM_1: f32;
    var turb_1: f32;
    var w: vec2<f32>;
    var n: vec2<f32>;
    var aniso: f32;
    var q: vec2<f32>;
    var texelM: f32;
    var lod: f32;
    var t: vec3<f32>;
    var inner: f32;
    var dome: f32;
    var farW: f32;
    var g: f32;

    pKm_1 = pKm;
    lam_1 = lam;
    dir_1 = dir;
    lw_1 = lw;
    footM_1 = footM;
    turb_1 = turb;
    let _e25 = dir_1;
    let _e27 = dir_1;
    w = vec2<f32>(sin(_e25), cos(_e27));
    let _e31 = w;
    let _e34 = w;
    n = vec2<f32>(-(_e31.y), _e34.x);
    let _e40 = turb_1;
    aniso = mix(1.42f, 1.03f, clamp(_e40, 0f, 1f));
    let _e46 = pKm_1;
    let _e47 = w;
    let _e49 = aniso;
    let _e51 = pKm_1;
    let _e52 = n;
    let _e56 = lam_1;
    q = (vec2<f32>((dot(_e46, _e47) / _e49), dot(_e51, _e52)) / vec2((8f * max(_e56, 0.25f))));
    let _e64 = lam_1;
    texelM = (((8f * max(_e64, 0.25f)) * 1000f) / 256f);
    let _e74 = footM_1;
    let _e77 = texelM;
    lod = max(0f, (log2((max(_e74, 1f) / max(_e77, 1f))) - 1f));
    let _e86 = q;
    let _e87 = lod;
    let _e88 = textureSampleLevel(dm_tNoiseTile, dm_tNoiseTile_s, _e86, _e87);
    t = _e88.xyz;
    let _e91 = t;
    let _e95 = t;
    inner = clamp(((((_e91.x * 0.6f) + ((_e95.z - 0.5f) * 0.44f)) - 0.2f) / 0.12f), 0f, 1f);
    let _e111 = t;
    dome = sqrt(clamp((1f - ((_e111.y * 0.8f) / 0.9f)), 0f, 1f));
    let _e124 = lam_1;
    let _e129 = lam_1;
    let _e133 = footM_1;
    farW = smoothstep(((0.35f * _e124) * 1000f), ((1.2f * _e129) * 1000f), _e133);
    let _e137 = lw_1;
    g = min(1f, (_e137 * 1.8f));
    let _e142 = g;
    let _e143 = inner;
    let _e146 = dome;
    let _e151 = farW;
    return (_e142 * mix((_e143 * (0.55f + (0.45f * _e146))), 0.42f, _e151));
}

fn dm_cloudDistSt(planeM: vec2<f32>) -> vec2<f32> {
    var planeM_1: vec2<f32>;
    var r: f32;
    var v: f32;
    var local: f32;

    planeM_1 = planeM;
    let _e15 = planeM_1;
    r = length(_e15);
    let _e19 = r;
    let _e23 = dm_ub.u[0];
    let _e31 = dm_ub.u[1];
    v = (log((1f + (_e19 / _e23.w))) * _e31.x);
    let _e35 = r;
    if (_e35 > 0.001f) {
        let _e38 = planeM_1;
        let _e40 = planeM_1;
        local = (atan2(_e38.x, _e40.y) * 0.15915494f);
    } else {
        local = 0f;
    }
    let _e47 = local;
    let _e48 = v;
    let _e53 = dm_ub.u[1];
    let _e61 = dm_ub.u[1];
    return vec2<f32>(_e47, clamp(_e48, (0.5f / _e53.y), (1f - (0.5f / _e61.y))));
}

fn dm_cloudThinKMap(planeM_2: vec2<f32>) -> vec4<f32> {
    var planeM_3: vec2<f32>;

    planeM_3 = planeM_2;
    let _e15 = planeM_3;
    let _e16 = dm_cloudDistSt(_e15);
    let _e18 = dm_distBakeTile(_e16, 3f);
    return _e18;
}

fn dm_cloudDistMap(planeM_4: vec2<f32>, hf_2: vec4<f32>, inLayer: vec4<f32>, cov_2: ptr<function, vec4<f32>>, gSheetDiff: ptr<function, vec4<f32>>) {
    var planeM_5: vec2<f32>;
    var hf_3: vec4<f32>;
    var inLayer_1: vec4<f32>;
    var st_2: vec2<f32>;
    var wHi: vec4<f32>;

    planeM_5 = planeM_4;
    hf_3 = hf_2;
    inLayer_1 = inLayer;
    let _e21 = planeM_5;
    let _e22 = dm_cloudDistSt(_e21);
    st_2 = _e22;
    let _e24 = hf_3;
    wHi = clamp(((_e24 - vec4(0.2f)) / vec4(0.6f)), vec4(0f), vec4(1f));
    let _e37 = st_2;
    let _e39 = dm_distBakeTile(_e37, 0f);
    let _e42 = wHi;
    let _e45 = st_2;
    let _e47 = dm_distBakeTile(_e45, 1f);
    let _e48 = wHi;
    let _e51 = inLayer_1;
    (*cov_2) = (((_e39 * (vec4(1f) - _e42)) + (_e47 * _e48)) * _e51);
    let _e53 = st_2;
    let _e55 = dm_distBakeTile(_e53, 2f);
    let _e61 = inLayer_1;
    (*gSheetDiff) = (((_e55 * 2f) - vec4(1f)) * _e61);
    return;
}

fn dm_cloudCarveLo(dw: vec4<f32>, rawSum: f32, iceMix: f32, highDeckW: f32, hf_4: vec4<f32>, footM_2: f32) -> vec4<f32> {
    var dw_1: vec4<f32>;
    var rawSum_1: f32;
    var iceMix_1: f32;
    var highDeckW_1: f32;
    var hf_5: vec4<f32>;
    var footM_3: f32;
    var rimMask: f32;
    var carveFade: f32;
    var carveAmt: vec4<f32>;
    var hfAct: f32;
    var vertEdge: f32;

    dw_1 = dw;
    rawSum_1 = rawSum;
    iceMix_1 = iceMix;
    highDeckW_1 = highDeckW;
    hf_5 = hf_4;
    footM_3 = footM_2;
    let _e27 = rawSum_1;
    let _e32 = rawSum_1;
    rimMask = (smoothstep(0.01f, 0.14f, _e27) * (1f - smoothstep(0.32f, 0.78f, _e32)));
    let _e37 = highDeckW_1;
    let _e41 = footM_3;
    let _e45 = footM_3;
    carveFade = max(_e37, max((1f - smoothstep(4500f, 22000f, _e41)), (0.44f * exp((-(max((_e45 - 2200f), 0f)) / 14000f)))));
    let _e61 = dm_ub.u[20];
    let _e63 = highDeckW_1;
    let _e66 = rimMask;
    let _e71 = carveFade;
    let _e74 = iceMix_1;
    carveAmt = ((max(_e61, vec4(max((0.32f * _e63), (0.34f * _e66)))) * _e71) * (1f - _e74));
    let _e78 = carveAmt;
    let _e79 = dw_1;
    if (dot(_e78, _e79) <= 0.01f) {
        return vec4(0f);
    }
    let _e85 = hf_5;
    let _e86 = dw_1;
    hfAct = dot(_e85, _e86);
    let _e92 = hfAct;
    let _e99 = hfAct;
    vertEdge = (((1f - smoothstep(0f, 0.38f, _e92)) * 0.98f) + (smoothstep(0.34f, 0.98f, _e99) * 1.15f));
    let _e105 = carveAmt;
    let _e108 = vertEdge;
    return (_e105 * (0.82f + (0.48f * _e108)));
}

fn dm_cloudCarve(dens: vec4<f32>, lo: vec4<f32>, shapeN: vec4<f32>) -> vec4<f32> {
    var dens_1: vec4<f32>;
    var lo_1: vec4<f32>;
    var shapeN_1: vec4<f32>;
    var invShape: vec4<f32>;
    var gLo: vec4<f32>;

    dens_1 = dens;
    lo_1 = lo;
    shapeN_1 = shapeN;
    let _e21 = shapeN_1;
    invShape = clamp((vec4(1f) - _e21), vec4(0f), vec4(1f));
    let _e29 = lo_1;
    let _e30 = invShape;
    let _e40 = invShape;
    gLo = ((_e29 * pow(max(_e30, vec4(0.0001f)), vec4(1.12f))) * step(vec4(0.0001f), _e40));
    let _e44 = dens_1;
    let _e45 = gLo;
    let _e48 = gLo;
    let _e54 = dens_1;
    return (_e44 * smoothstep((_e45 * 0.28f), ((_e48 * 0.94f) + vec4(0.001f)), _e54));
}

fn dm_cloudErodeCarve(dens_2: vec4<f32>, dw_2: vec4<f32>, rawSum_2: f32, iceMix_2: f32, highDeckW_2: f32, hf_6: vec4<f32>, footM_4: f32, shapeN_2: vec4<f32>) -> vec4<f32> {
    var dens_3: vec4<f32>;
    var dw_3: vec4<f32>;
    var rawSum_3: f32;
    var iceMix_3: f32;
    var highDeckW_3: f32;
    var hf_7: vec4<f32>;
    var footM_5: f32;
    var shapeN_3: vec4<f32>;
    var erodeFade: vec4<f32>;
    var carved: vec4<f32>;
    var carveLo: vec4<f32>;

    dens_3 = dens_2;
    dw_3 = dw_2;
    rawSum_3 = rawSum_2;
    iceMix_3 = iceMix_2;
    highDeckW_3 = highDeckW_2;
    hf_7 = hf_6;
    footM_5 = footM_4;
    shapeN_3 = shapeN_2;
    let _e32 = footM_5;
    let _e39 = footM_5;
    let _e46 = dm_ub.u[21];
    let _e57 = footM_5;
    erodeFade = max(mix(vec4((1f - smoothstep(400f, 2200f, _e32))), vec4((1f - smoothstep(8000f, 45000f, _e39))), clamp(_e46, vec4(0f), vec4(1f))), vec4((0.52f * (1f - smoothstep(12000f, 65000f, _e57)))));
    let _e64 = dens_3;
    let _e70 = dm_ub.u[19];
    let _e71 = erodeFade;
    let _e74 = shapeN_3;
    carved = (_e64 * clamp((vec4(1f) + ((_e70 * _e71) * ((2f * _e74) - vec4(1f)))), vec4(0f), vec4(2f)));
    let _e88 = dw_3;
    let _e89 = rawSum_3;
    let _e90 = iceMix_3;
    let _e91 = highDeckW_3;
    let _e92 = hf_7;
    let _e93 = footM_5;
    let _e94 = dm_cloudCarveLo(_e88, _e89, _e90, _e91, _e92, _e93);
    carveLo = _e94;
    let _e96 = carveLo;
    if (dot(_e96, vec4(1f)) > 0f) {
        let _e102 = carved;
        let _e103 = carveLo;
        let _e104 = shapeN_3;
        let _e105 = dm_cloudCarve(_e102, _e103, _e104);
        carved = _e105;
    }
    let _e106 = carved;
    return _e106;
}

fn dm_cloudCarveMean(dens_4: vec4<f32>, lo_2: vec4<f32>) -> vec4<f32> {
    var dens_5: vec4<f32>;
    var lo_3: vec4<f32>;
    var g_1: vec4<f32>;
    var er: vec4<f32>;

    dens_5 = dens_4;
    lo_3 = lo_2;
    let _e17 = lo_3;
    g_1 = (_e17 * 0.46f);
    let _e24 = dm_ub.u[19];
    er = clamp(_e24, vec4(0f), vec4(0.6f));
    let _e31 = dens_5;
    let _e32 = g_1;
    let _e36 = er;
    let _e41 = g_1;
    let _e44 = er;
    let _e52 = dens_5;
    return (_e31 * smoothstep((-(_e32) * (vec4(0.16f) + (0.55f * _e36))), ((_e41 * (vec4(1.36f) + (0.3f * _e44))) + vec4(0.001f)), _e52));
}

fn dm_cloudCells(pKm_2: vec2<f32>, cov_3: vec4<f32>, inLayer_2: vec4<f32>, footM_6: f32) -> vec4<f32> {
    var pKm_3: vec2<f32>;
    var cov_4: vec4<f32>;
    var inLayer_3: vec4<f32>;
    var footM_7: f32;

    pKm_3 = pKm_2;
    cov_4 = cov_3;
    inLayer_3 = inLayer_2;
    footM_7 = footM_6;
    let _e24 = dm_ub.u[22];
    let _e25 = inLayer_3;
    if (dot(_e24, _e25) <= 0.001f) {
        let _e29 = cov_4;
        return _e29;
    }
    let _e30 = inLayer_3;
    let _e37 = dm_ub.u[26];
    let _e45 = dm_ub.u[22];
    let _e50 = cov_4;
    if ((((_e30.x > 0.5f) && (_e37.x < 0.5f)) && (_e45.x > 0.001f)) && (_e50.x > 0.0001f)) {
        let _e56 = cov_4;
        let _e58 = pKm_3;
        let _e62 = dm_ub.u[11];
        let _e67 = dm_ub.u[12];
        let _e74 = dm_ub.u[23];
        let _e79 = dm_ub.u[24];
        let _e81 = cov_4;
        let _e83 = footM_7;
        let _e87 = dm_ub.u[25];
        let _e89 = dm_evalCellLane((_e58 + vec2<f32>(_e62.x, _e67.x)), _e74.x, _e79.x, _e81.x, _e83, _e87.x);
        let _e93 = dm_ub.u[22];
        cov_4.x = mix(_e56.x, _e89, _e93.x);
    }
    let _e96 = inLayer_3;
    let _e103 = dm_ub.u[22];
    let _e108 = cov_4;
    if (((_e96.y > 0.5f) && (_e103.y > 0.001f)) && (_e108.y > 0.0001f)) {
        let _e114 = cov_4;
        let _e116 = pKm_3;
        let _e120 = dm_ub.u[11];
        let _e125 = dm_ub.u[12];
        let _e132 = dm_ub.u[23];
        let _e137 = dm_ub.u[24];
        let _e139 = cov_4;
        let _e141 = footM_7;
        let _e145 = dm_ub.u[25];
        let _e147 = dm_evalCellLane((_e116 + vec2<f32>(_e120.y, _e125.y)), _e132.y, _e137.y, _e139.y, _e141, _e145.y);
        let _e151 = dm_ub.u[22];
        cov_4.y = mix(_e114.y, _e147, _e151.y);
    }
    let _e154 = inLayer_3;
    let _e161 = dm_ub.u[22];
    let _e166 = cov_4;
    if (((_e154.z > 0.5f) && (_e161.z > 0.001f)) && (_e166.z > 0.0001f)) {
        let _e172 = cov_4;
        let _e174 = pKm_3;
        let _e178 = dm_ub.u[11];
        let _e183 = dm_ub.u[12];
        let _e190 = dm_ub.u[23];
        let _e195 = dm_ub.u[24];
        let _e197 = cov_4;
        let _e199 = footM_7;
        let _e203 = dm_ub.u[25];
        let _e205 = dm_evalCellLane((_e174 + vec2<f32>(_e178.z, _e183.z)), _e190.z, _e195.z, _e197.z, _e199, _e203.z);
        let _e209 = dm_ub.u[22];
        cov_4.z = mix(_e172.z, _e205, _e209.z);
    }
    let _e212 = inLayer_3;
    let _e219 = dm_ub.u[22];
    let _e224 = cov_4;
    if (((_e212.w > 0.5f) && (_e219.w > 0.001f)) && (_e224.w > 0.0001f)) {
        let _e230 = cov_4;
        let _e232 = pKm_3;
        let _e236 = dm_ub.u[11];
        let _e241 = dm_ub.u[12];
        let _e248 = dm_ub.u[23];
        let _e253 = dm_ub.u[24];
        let _e255 = cov_4;
        let _e257 = footM_7;
        let _e261 = dm_ub.u[25];
        let _e263 = dm_evalCellLane((_e232 + vec2<f32>(_e236.w, _e241.w)), _e248.w, _e253.w, _e255.w, _e257, _e261.w);
        let _e267 = dm_ub.u[22];
        cov_4.w = mix(_e230.w, _e263, _e267.w);
    }
    let _e270 = cov_4;
    return _e270;
}

fn dm_cloudCovLane(planeM_6: vec2<f32>, mask: vec4<f32>, footM_8: f32) -> f32 {
    var planeM_7: vec2<f32>;
    var mask_1: vec4<f32>;
    var footM_9: f32;
    var cov_5: vec4<f32>;
    var sd: vec4<f32>;

    planeM_7 = planeM_6;
    mask_1 = mask;
    footM_9 = footM_8;
    let _e21 = planeM_7;
    let _e24 = mask_1;
    dm_cloudDistMap(_e21, vec4(0.5f), _e24, (&cov_5), (&sd));
    let _e29 = planeM_7;
    let _e32 = cov_5;
    let _e33 = mask_1;
    let _e34 = footM_9;
    let _e35 = dm_cloudCells((_e29 * 0.001f), _e32, _e33, _e34);
    let _e36 = mask_1;
    return dot(_e35, _e36);
}

fn dm_farColumnDens(cov0_: f32, m: vec4<f32>, ds: f32) -> f32 {
    var cov0_1: f32;
    var m_1: vec4<f32>;
    var ds_1: f32;
    var gBase: f32;
    var gTop: f32;
    var gEdge: f32;
    var gMode: f32;
    var gFloor: f32;
    var gOn: f32;
    var gThin: f32;
    var dp: f32;
    var iceW: f32;
    var sheetW: f32;
    var floorMask: f32;
    var coreH: f32;
    var thinMul: f32;
    var sum: f32 = 0f;
    var j: i32 = 0i;
    var h: f32;
    var cv: f32;
    var ramp: f32;
    var dome_1: f32;
    var dist: f32;
    var lens: f32;
    var up: f32;
    var dn: f32;
    var domeL: f32;
    var hs: f32;
    var sd_1: f32;
    var covPow: f32;
    var gDens: f32;
    var vBox: f32;

    cov0_1 = cov0_;
    m_1 = m;
    ds_1 = ds;
    let _e22 = dm_ub.u[15];
    let _e23 = m_1;
    gBase = dot(_e22, _e23);
    let _e29 = dm_ub.u[16];
    let _e30 = m_1;
    gTop = dot(_e29, _e30);
    let _e36 = dm_ub.u[17];
    let _e37 = m_1;
    gEdge = dot(_e36, _e37);
    let _e43 = dm_ub.u[14];
    let _e44 = m_1;
    gMode = dot(_e43, _e44);
    let _e50 = dm_ub.u[18];
    let _e51 = m_1;
    gFloor = dot(_e50, _e51);
    let _e57 = dm_ub.u[13];
    let _e58 = m_1;
    gOn = dot(_e57, _e58);
    let _e64 = dm_ub.u[8];
    let _e65 = m_1;
    gThin = dot(_e64, _e65);
    let _e71 = dm_ub.u[7];
    let _e72 = m_1;
    dp = dot(_e71, _e72);
    let _e80 = dm_ub.u[10];
    let _e81 = m_1;
    iceW = smoothstep(0.45f, 0.85f, dot(_e80, _e81));
    let _e87 = gFloor;
    sheetW = smoothstep(0.05f, 0.25f, _e87);
    let _e92 = cov0_1;
    let _e96 = cov0_1;
    let _e98 = sheetW;
    floorMask = max(smoothstep(0.18f, 0.68f, _e92), (smoothstep(0.004f, 0.12f, _e96) * _e98));
    let _e102 = gBase;
    let _e106 = cov0_1;
    coreH = clamp(((_e102 * 1.08f) + ((1f - _e106) * 0.28f)), 0.16f, 0.72f);
    let _e117 = gThin;
    let _e122 = cov0_1;
    let _e126 = gThin;
    thinMul = mix(1f, mix((1f - _e117), 1f, smoothstep(0.08f, 0.6f, _e122)), step(0.001f, _e126));
    loop {
        let _e134 = j;
        if !((_e134 < 5i)) {
            break;
        }
        {
            let _e141 = j;
            h = ((f32(_e141) + 0.5f) * 0.2f);
            let _e148 = cov0_1;
            let _e149 = gFloor;
            let _e151 = cov0_1;
            let _e153 = floorMask;
            let _e156 = h;
            let _e157 = coreH;
            let _e160 = h;
            let _e161 = coreH;
            let _e166 = sheetW;
            let _e171 = gOn;
            cv = mix(_e148, mix(_e149, 1f, _e151), ((_e153 * mix(exp(((-6.5f * (_e156 - _e157)) * (_e160 - _e161))), 1f, (_e166 * 0.85f))) * _e171));
            let _e176 = gBase;
            let _e179 = h;
            ramp = smoothstep(0f, max(_e176, 0.0001f), _e179);
            let _e182 = ramp;
            let _e184 = h;
            let _e186 = gTop;
            dome_1 = (_e182 * pow((1f - _e184), max(_e186, 0.05f)));
            let _e192 = h;
            let _e198 = sheetW;
            let _e201 = cv;
            dist = clamp((abs((_e192 - 0.5f)) / max((mix(0.2f, 0.28f, _e198) + (0.3f * _e201)), 0.16f)), 0f, 1f);
            let _e212 = dist;
            let _e217 = sheetW;
            lens = (1f - pow(max(_e212, 0.0001f), mix(0.8f, 1.75f, _e217)));
            let _e222 = h;
            let _e223 = coreH;
            let _e226 = coreH;
            up = clamp(((_e222 - _e223) / max((1f - _e226), 0.001f)), 0f, 1f);
            let _e235 = coreH;
            let _e236 = h;
            let _e238 = coreH;
            dn = clamp(((_e235 - _e236) / max(_e238, 0.001f)), 0f, 1f);
            let _e246 = ramp;
            let _e248 = up;
            let _e253 = dn;
            domeL = (_e246 * clamp((1f - max(pow(max(_e248, 0.0001f), 0.78f), (pow(max(_e253, 0.0001f), 0.86f) * 0.96f))), 0f, 1f));
            let _e267 = dome_1;
            let _e268 = lens;
            let _e269 = gMode;
            let _e274 = domeL;
            let _e275 = gMode;
            hs = mix(mix(_e267, _e268, clamp(_e269, 0f, 1f)), _e274, clamp((_e275 - 1f), 0f, 1f));
            let _e283 = cv;
            let _e285 = hs;
            let _e288 = gEdge;
            let _e292 = cv;
            let _e293 = hs;
            let _e295 = gEdge;
            let _e300 = iceW;
            sd_1 = mix(((_e283 - (1f - _e285)) * max(_e288, 1f)), ((_e292 * _e293) * clamp(_e295, 0.35f, 1.2f)), _e300);
            let _e303 = cv;
            let _e306 = dp;
            covPow = pow(max(_e303, 0.0001f), _e306);
            let _e309 = sd_1;
            let _e313 = covPow;
            let _e319 = cv;
            let _e322 = thinMul;
            gDens = (((clamp(_e309, 0f, 1f) * _e313) * smoothstep(0f, 0.007843138f, _e319)) * _e322);
            let _e325 = covPow;
            let _e328 = h;
            let _e334 = h;
            vBox = ((_e325 * smoothstep(0f, 0.18f, _e328)) * (1f - smoothstep(0.68f, 1f, _e334)));
            let _e339 = sum;
            let _e340 = vBox;
            let _e341 = gDens;
            let _e342 = gOn;
            let _e345 = ds_1;
            let _e347 = h;
            let _e349 = dm_getLayerDensity(vec4(_e347));
            let _e350 = m_1;
            sum = (_e339 + clamp(((f32(mix(_e340, _e341, _e342)) * _e345) * f32(dot(_e349, _e350))), 0f, 1f));
        }
        continuing {
            let _e138 = j;
            j = (_e138 + 1i);
        }
    }
    let _e358 = sum;
    return (_e358 * 0.2f);
}

fn dm_laneMask(k: i32) -> vec4<f32> {
    var k_1: i32;
    var local_1: f32;
    var local_2: f32;
    var local_3: f32;
    var local_4: f32;

    k_1 = k;
    let _e15 = k_1;
    if (_e15 == 0i) {
        local_1 = 1f;
    } else {
        local_1 = 0f;
    }
    let _e21 = local_1;
    let _e22 = k_1;
    if (_e22 == 1i) {
        local_2 = 1f;
    } else {
        local_2 = 0f;
    }
    let _e28 = local_2;
    let _e29 = k_1;
    if (_e29 == 2i) {
        local_3 = 1f;
    } else {
        local_3 = 0f;
    }
    let _e35 = local_3;
    let _e36 = k_1;
    if (_e36 == 3i) {
        local_4 = 1f;
    } else {
        local_4 = 0f;
    }
    let _e42 = local_4;
    return vec4<f32>(_e21, _e28, _e35, _e42);
}

fn cloudLane(planeM_8: vec2<f32>, h_1: f32, k_2: i32, footM_10: f32, wantThin: f32) -> vec3<f32> {
    var planeM_9: vec2<f32>;
    var h_2: f32;
    var k_3: i32;
    var footM_11: f32;
    var wantThin_1: f32;
    var m_2: vec4<f32>;
    var cov_6: vec4<f32>;
    var sd_2: vec4<f32>;
    var thin: f32;
    var mul: f32 = 1f;
    var local_5: vec4<f32>;

    planeM_9 = planeM_8;
    h_2 = h_1;
    k_3 = k_2;
    footM_11 = footM_10;
    wantThin_1 = wantThin;
    let _e23 = k_3;
    let _e24 = dm_laneMask(_e23);
    m_2 = _e24;
    let _e28 = planeM_9;
    let _e29 = h_2;
    let _e31 = m_2;
    dm_cloudDistMap(_e28, vec4(_e29), _e31, (&cov_6), (&sd_2));
    let _e39 = dm_ub.u[8];
    let _e40 = m_2;
    thin = dot(_e39, _e40);
    let _e45 = wantThin_1;
    if (_e45 > 0.5f) {
        let _e49 = thin;
        let _e52 = planeM_9;
        let _e53 = dm_cloudThinKMap(_e52);
        let _e54 = m_2;
        mul = mix((1f - _e49), 1f, dot(_e53, _e54));
    } else {
        let _e58 = thin;
        let _e62 = cov_6;
        let _e63 = m_2;
        let _e74 = dm_ub.u[9];
        let _e75 = m_2;
        mul = ((1f - (_e58 * (1f - smoothstep(0.08f, 0.6f, dot(_e62, _e63))))) * exp((-0.35f * dot(_e74, _e75))));
    }
    let _e80 = footM_11;
    if (_e80 > 0f) {
        let _e83 = planeM_9;
        let _e86 = cov_6;
        let _e87 = m_2;
        let _e88 = footM_11;
        let _e89 = dm_cloudCells((_e83 * 0.001f), _e86, _e87, _e88);
        local_5 = _e89;
    } else {
        let _e90 = cov_6;
        local_5 = _e90;
    }
    let _e92 = local_5;
    let _e93 = m_2;
    let _e95 = sd_2;
    let _e96 = m_2;
    let _e98 = mul;
    return vec3<f32>(dot(_e92, _e93), dot(_e95, _e96), _e98);
}

fn cloudFarDens(planeM_10: vec2<f32>, k_4: i32, footM_12: f32) -> f32 {
    var planeM_11: vec2<f32>;
    var k_5: i32;
    var footM_13: f32;
    var m_3: vec4<f32>;
    var cov_7: f32;
    var local_6: f32;

    planeM_11 = planeM_10;
    k_5 = k_4;
    footM_13 = footM_12;
    let _e19 = k_5;
    let _e20 = dm_laneMask(_e19);
    m_3 = _e20;
    let _e22 = planeM_11;
    let _e23 = m_3;
    let _e24 = footM_13;
    let _e25 = dm_cloudCovLane(_e22, _e23, _e24);
    cov_7 = _e25;
    let _e27 = cov_7;
    if (_e27 <= 0.003f) {
        local_6 = 0f;
    } else {
        let _e31 = cov_7;
        let _e32 = m_3;
        let _e36 = dm_ub.u[2];
        let _e37 = m_3;
        let _e39 = dm_farColumnDens(_e31, _e32, dot(_e36, _e37));
        local_6 = _e39;
    }
    let _e41 = local_6;
    return _e41;
}

fn cloudCov(planeM_12: vec2<f32>, k_6: i32, footM_14: f32) -> f32 {
    var planeM_13: vec2<f32>;
    var k_7: i32;
    var footM_15: f32;

    planeM_13 = planeM_12;
    k_7 = k_6;
    footM_15 = footM_14;
    let _e19 = planeM_13;
    let _e20 = k_7;
    let _e21 = dm_laneMask(_e20);
    let _e22 = footM_15;
    let _e23 = dm_cloudCovLane(_e19, _e21, _e22);
    return _e23;
}

fn cloudShadeDens(planeM_14: vec2<f32>, k_8: i32, footM_16: f32) -> f32 {
    var planeM_15: vec2<f32>;
    var k_9: i32;
    var footM_17: f32;
    var m_4: vec4<f32>;
    var cov_8: f32;
    var local_7: f32;

    planeM_15 = planeM_14;
    k_9 = k_8;
    footM_17 = footM_16;
    let _e19 = k_9;
    let _e20 = dm_laneMask(_e19);
    m_4 = _e20;
    let _e22 = planeM_15;
    let _e23 = m_4;
    let _e24 = footM_17;
    let _e25 = dm_cloudCovLane(_e22, _e23, _e24);
    cov_8 = _e25;
    let _e27 = cov_8;
    if (_e27 <= 0.02f) {
        local_7 = 0f;
    } else {
        let _e31 = cov_8;
        let _e35 = dm_ub.u[7];
        let _e36 = m_4;
        let _e41 = dm_ub.u[10];
        let _e42 = m_4;
        let _e44 = dm_cloudUpperShade(_e31, dot(_e35, _e36), dot(_e41, _e42));
        let _e48 = dm_ub.u[2];
        let _e49 = m_4;
        local_7 = (_e44 * dot(_e48, _e49));
    }
    let _e53 = local_7;
    return _e53;
}

fn cloudSunCarve(dens_6: f32, h_3: f32, heightM: f32, k_10: i32) -> f32 {
    var dens_7: f32;
    var h_4: f32;
    var heightM_1: f32;
    var k_11: i32;
    var m_5: vec4<f32>;
    var lo_4: vec4<f32>;

    dens_7 = dens_6;
    h_4 = h_3;
    heightM_1 = heightM;
    k_11 = k_10;
    let _e21 = k_11;
    let _e22 = dm_laneMask(_e21);
    m_5 = _e22;
    let _e24 = m_5;
    let _e25 = dens_7;
    let _e31 = dm_ub.u[10];
    let _e32 = m_5;
    let _e37 = heightM_1;
    let _e39 = h_4;
    let _e42 = dm_cloudCarveLo(_e24, _e25, smoothstep(0.45f, 0.85f, dot(_e31, _e32)), smoothstep(5200f, 8200f, _e37), vec4(_e39), 1f);
    lo_4 = _e42;
    let _e44 = m_5;
    let _e45 = dens_7;
    let _e47 = lo_4;
    let _e48 = dm_cloudCarveMean((_e44 * _e45), _e47);
    let _e49 = m_5;
    return dot(_e48, _e49);
}

fn cloudViewCarve(dens_8: f32, h_5: f32, heightM_2: f32, footM_18: f32, shapeN_4: f32, k_12: i32) -> f32 {
    var dens_9: f32;
    var h_6: f32;
    var heightM_3: f32;
    var footM_19: f32;
    var shapeN_5: f32;
    var k_13: i32;
    var m_6: vec4<f32>;

    dens_9 = dens_8;
    h_6 = h_5;
    heightM_3 = heightM_2;
    footM_19 = footM_18;
    shapeN_5 = shapeN_4;
    k_13 = k_12;
    let _e25 = k_13;
    let _e26 = dm_laneMask(_e25);
    m_6 = _e26;
    let _e28 = m_6;
    let _e29 = dens_9;
    let _e31 = m_6;
    let _e32 = dens_9;
    let _e38 = dm_ub.u[10];
    let _e39 = m_6;
    let _e44 = heightM_3;
    let _e46 = h_6;
    let _e48 = footM_19;
    let _e49 = shapeN_5;
    let _e51 = dm_cloudErodeCarve((_e28 * _e29), _e31, _e32, smoothstep(0.45f, 0.85f, dot(_e38, _e39)), smoothstep(5200f, 8200f, _e44), vec4(_e46), _e48, vec4(_e49));
    let _e52 = m_6;
    return dot(_e51, _e52);
}



`,
};

export const CLOUD_LIGHT: GeneratedPass = {
  uniforms: {},
  count: 0,
  stride: 0,
  textures: {},
  wgsl: /* wgsl */ `
const cl_RECIPROCAL_PI4_: f32 = 0.07957747f;


fn cl_hgPhase(cosTheta: f32, g: f32) -> f32 {
    var cosTheta_1: f32;
    var g_1: f32;
    var g2_: f32;

    cosTheta_1 = cosTheta;
    g_1 = g;
    let _e6 = g_1;
    let _e7 = g_1;
    g2_ = (_e6 * _e7);
    let _e11 = g2_;
    let _e15 = g2_;
    let _e18 = g_1;
    let _e20 = cosTheta_1;
    return ((cl_RECIPROCAL_PI4_ * (1f - _e11)) / pow(max(((1f + _e15) - ((2f * _e18) * _e20)), 0.01f), 1.5f));
}

fn cloudPhase(cosTheta_2: f32, atten: f32, iceF: f32) -> f32 {
    var cosTheta_3: f32;
    var atten_1: f32;
    var iceF_1: f32;
    var g1_: f32;
    var g2_1: f32;
    var mixW: f32;

    cosTheta_3 = cosTheta_2;
    atten_1 = atten;
    iceF_1 = iceF;
    let _e10 = iceF_1;
    let _e12 = atten_1;
    g1_ = (mix(0.85f, 0.78f, _e10) * _e12);
    let _e19 = iceF_1;
    let _e21 = atten_1;
    g2_1 = (mix(-0.32f, -0.24f, _e19) * _e21);
    let _e26 = iceF_1;
    mixW = mix(0.28f, 0.32f, _e26);
    let _e29 = cosTheta_3;
    let _e30 = g1_;
    let _e31 = cl_hgPhase(_e29, _e30);
    let _e32 = cosTheta_3;
    let _e33 = g2_1;
    let _e34 = cl_hgPhase(_e32, _e33);
    let _e35 = mixW;
    return mix(_e31, _e34, _e35);
}

fn cl_approxMS(tauIn: f32, cosTheta_4: f32, ph0_: vec4<f32>, ph1_: vec4<f32>) -> f32 {
    var tauIn_1: f32;
    var cosTheta_5: f32;
    var ph0_1: vec4<f32>;
    var ph1_1: vec4<f32>;
    var tau: f32;
    var gC1_: f32;
    var gC2_: f32;
    var gSimT: f32;
    var e0_: f32;
    var e1_: f32;
    var e2_: f32;
    var e3_: f32;
    var e4_: f32;
    var e5_: f32;
    var e6_: f32;
    var e7_: f32;
    var b0_: vec4<f32>;
    var b1_: vec4<f32>;

    tauIn_1 = tauIn;
    cosTheta_5 = cosTheta_4;
    ph0_1 = ph0_;
    ph1_1 = ph1_;
    let _e10 = tauIn_1;
    tau = clamp(_e10, 0f, 64f);
    let _e20 = cosTheta_5;
    gC1_ = mix(1.25f, 2.15f, smoothstep(-0.45f, 0.75f, _e20));
    let _e29 = cosTheta_5;
    gC2_ = mix(0.28f, 0.62f, smoothstep(-0.45f, 0.75f, _e29));
    let _e35 = gC1_;
    let _e36 = tau;
    let _e39 = gC2_;
    let _e40 = tau;
    let _e42 = tau;
    gSimT = (1f / ((1f + (_e35 * _e36)) + ((_e39 * _e40) * _e42)));
    let _e47 = tau;
    e0_ = exp(-(_e47));
    let _e51 = e0_;
    e1_ = sqrt(_e51);
    let _e54 = e1_;
    e2_ = sqrt(_e54);
    let _e57 = e2_;
    e3_ = sqrt(_e57);
    let _e60 = e3_;
    e4_ = sqrt(_e60);
    let _e63 = e4_;
    e5_ = sqrt(_e63);
    let _e66 = e5_;
    e6_ = sqrt(_e66);
    let _e69 = e6_;
    e7_ = sqrt(_e69);
    let _e72 = e0_;
    let _e73 = e1_;
    let _e74 = gSimT;
    let _e76 = e2_;
    let _e77 = gSimT;
    let _e79 = e3_;
    let _e80 = gSimT;
    b0_ = vec4<f32>(_e72, min(_e73, _e74), min(_e76, _e77), min(_e79, _e80));
    let _e84 = e4_;
    let _e85 = gSimT;
    let _e87 = e5_;
    let _e88 = gSimT;
    let _e90 = e6_;
    let _e91 = gSimT;
    let _e93 = e7_;
    let _e94 = gSimT;
    b1_ = vec4<f32>(min(_e84, _e85), min(_e87, _e88), min(_e90, _e91), min(_e93, _e94));
    let _e98 = b0_;
    let _e105 = ph0_1;
    let _e107 = b1_;
    let _e114 = ph1_1;
    return (dot((_e98 * vec4<f32>(1f, 0.5f, 0.25f, 0.125f)), _e105) + dot((_e107 * vec4<f32>(0.0625f, 0.03125f, 0.015625f, 0.0078125f)), _e114));
}

fn cl_genusDiffuseField(tauAbove: f32, tauTotal: f32, k: f32) -> f32 {
    var tauAbove_1: f32;
    var tauTotal_1: f32;
    var k_1: f32;
    var ta: f32;
    var tt: f32;
    var T: f32;
    var x: f32;

    tauAbove_1 = tauAbove;
    tauTotal_1 = tauTotal;
    k_1 = k;
    let _e9 = tauAbove_1;
    ta = (max(0f, _e9) * 0.15f);
    let _e14 = ta;
    let _e16 = tauTotal_1;
    tt = max(_e14, (max(0f, _e16) * 0.15f));
    let _e22 = tt;
    if (_e22 <= 0.0001f) {
        return 0f;
    }
    let _e29 = tt;
    T = (1f / (1f + (0.75f * _e29)));
    let _e34 = ta;
    let _e35 = tt;
    x = clamp((_e34 / _e35), 0f, 1f);
    let _e43 = T;
    let _e46 = x;
    let _e49 = T;
    let _e50 = x;
    let _e53 = ta;
    let _e55 = k_1;
    return max(0f, ((((2f - _e43) * (1f - _e46)) + (_e49 * _e50)) - exp((-(_e53) * _e55))));
}

fn cl_cloudPowder(density: f32, cosTheta_6: f32, sunTau: f32, viewTau: f32, iceF_2: f32) -> f32 {
    var density_1: f32;
    var cosTheta_7: f32;
    var sunTau_1: f32;
    var viewTau_1: f32;
    var iceF_3: f32;
    var powderMask: f32;

    density_1 = density;
    cosTheta_7 = cosTheta_6;
    sunTau_1 = sunTau;
    viewTau_1 = viewTau;
    iceF_3 = iceF_2;
    let _e15 = cosTheta_7;
    let _e19 = sunTau_1;
    let _e25 = viewTau_1;
    powderMask = (1f - ((smoothstep(0.9f, 0.99f, _e15) * exp((-1.2f * _e19))) * exp((-0.8f * _e25))));
    let _e34 = powderMask;
    let _e36 = density_1;
    let _e44 = iceF_3;
    return mix(1f, (1f - ((0.8f * _e34) * exp((-(_e36) * 150f)))), (1f - _e44));
}

fn cl_cloudVertAmb(iceF_4: f32, hClamped: f32, cAO: f32, cDepth: f32) -> f32 {
    var iceF_5: f32;
    var hClamped_1: f32;
    var cAO_1: f32;
    var cDepth_1: f32;
    var iceThinW: f32;
    var gAoTerm: f32;

    iceF_5 = iceF_4;
    hClamped_1 = hClamped;
    cAO_1 = cAO;
    cDepth_1 = cDepth;
    let _e12 = iceF_5;
    iceThinW = smoothstep(0.45f, 0.85f, _e12);
    let _e18 = cAO_1;
    let _e20 = cDepth_1;
    gAoTerm = max(0.48f, exp(((-0.34f * _e18) * _e20)));
    let _e27 = iceThinW;
    let _e32 = hClamped_1;
    let _e37 = iceThinW;
    let _e40 = gAoTerm;
    return (mix(mix(0.58f, 0.94f, _e27), 1.08f, smoothstep(0.04f, 0.82f, _e32)) * mix(mix(0.65f, 0.94f, _e37), 1f, _e40));
}

fn cloudGroundSteps(q: vec4<f32>, a0_: f32) -> vec4<f32> {
    var q_1: vec4<f32>;
    var a0_1: f32;

    q_1 = q;
    a0_1 = a0_;
    let _e6 = q_1;
    let _e8 = a0_1;
    let _e10 = q_1;
    let _e12 = q_1;
    let _e14 = (_e10.yzw - _e12.xyz);
    return vec4<f32>((_e6.x - _e8), _e14.x, _e14.y, _e14.z);
}

fn cloudGroundAlb(st: vec4<f32>, a0_2: f32, dKm: f32) -> f32 {
    var st_1: vec4<f32>;
    var a0_3: f32;
    var dKm_1: f32;

    st_1 = st;
    a0_3 = a0_2;
    dKm_1 = dKm;
    let _e8 = a0_3;
    let _e9 = dKm_1;
    let _e28 = st_1;
    return (_e8 + dot(clamp(((vec4(_e9) - vec4<f32>(0f, 6f, 20f, 50f)) * vec4<f32>(0.166667f, 0.071429f, 0.033333f, 0.011111f)), vec4(0f), vec4(1f)), _e28));
}

fn cloudSampleLit(sunIrr: vec3<f32>, skyIrr: vec3<f32>, muLocal: f32, upDot: f32, cosTheta_8: f32, fwdW: f32, ph0_2: vec4<f32>, ph1_2: vec4<f32>, sunTau_2: f32, viewTau_2: f32, tauAbove_2: f32, tauTotal_2: f32, hClamped_2: f32, density_2: f32, iceF_6: f32, cAO_2: f32, cDepth_2: f32, cBeamT: f32, effBeamT: f32, farT: f32, isWaveDeck: f32, k_2: vec3<f32>) -> vec3<f32> {
    var sunIrr_1: vec3<f32>;
    var skyIrr_1: vec3<f32>;
    var muLocal_1: f32;
    var upDot_1: f32;
    var cosTheta_9: f32;
    var fwdW_1: f32;
    var ph0_3: vec4<f32>;
    var ph1_3: vec4<f32>;
    var sunTau_3: f32;
    var viewTau_3: f32;
    var tauAbove_3: f32;
    var tauTotal_3: f32;
    var hClamped_3: f32;
    var density_3: f32;
    var iceF_7: f32;
    var cAO_3: f32;
    var cDepth_3: f32;
    var cBeamT_1: f32;
    var effBeamT_1: f32;
    var farT_1: f32;
    var isWaveDeck_1: f32;
    var k_3: vec3<f32>;
    var tauPath: f32;
    var dirFrac: f32;
    var effPh0_: vec4<f32>;
    var effPh1_: vec4<f32>;
    var ms: f32;
    var thinRim: f32;
    var frontShadow: f32;
    var backShadow: f32;
    var sunSelfAtten: f32;
    var powder: f32;
    var diff3DTerm: vec3<f32> = vec3(0f);
    var gT3_: f32;
    var gMu3D: f32;
    var gDiff3DBack: f32;
    var thinIceDiffFade: f32;
    var deckDiffTerm: vec3<f32> = vec3(0f);
    var muPos: f32;
    var gMu0_: f32;
    var gDsun: f32;
    var gDsky: f32;
    var gSunW: f32;
    var selfSlantTau: f32;
    var gExtShadow: f32;
    var gDiffBacklit: f32;
    var gJ: vec3<f32>;
    var gTn: f32;
    var gDir: f32;
    var iceThinW_1: f32;
    var gVertAmb: f32;
    var gAntiSolarAmb: f32;
    var gSkyPhys: f32;
    var skyGrad: f32;
    var gSkyOld: f32;
    var gOverSkyT: f32;
    var gSkyBr: f32;
    var skyTerm: vec3<f32>;
    var gTbS: f32;
    var gGndTrans: f32;
    var gGndIrr: vec3<f32>;
    var groundBounce: vec3<f32>;

    sunIrr_1 = sunIrr;
    skyIrr_1 = skyIrr;
    muLocal_1 = muLocal;
    upDot_1 = upDot;
    cosTheta_9 = cosTheta_8;
    fwdW_1 = fwdW;
    ph0_3 = ph0_2;
    ph1_3 = ph1_2;
    sunTau_3 = sunTau_2;
    viewTau_3 = viewTau_2;
    tauAbove_3 = tauAbove_2;
    tauTotal_3 = tauTotal_2;
    hClamped_3 = hClamped_2;
    density_3 = density_2;
    iceF_7 = iceF_6;
    cAO_3 = cAO_2;
    cDepth_3 = cDepth_2;
    cBeamT_1 = cBeamT;
    effBeamT_1 = effBeamT;
    farT_1 = farT;
    isWaveDeck_1 = isWaveDeck;
    k_3 = k_2;
    let _e46 = sunTau_3;
    let _e47 = viewTau_3;
    let _e50 = tauTotal_3;
    tauPath = ((_e46 + _e47) + (0.35f * _e50));
    let _e56 = fwdW_1;
    let _e59 = tauPath;
    dirFrac = exp((-(mix(0.18f, 0.34f, _e56)) * _e59));
    let _e65 = ph0_3;
    let _e66 = dirFrac;
    effPh0_ = mix(vec4(0.07957747f), _e65, vec4(_e66));
    let _e72 = ph1_3;
    let _e73 = dirFrac;
    effPh1_ = mix(vec4(0.07957747f), _e72, vec4(_e73));
    let _e77 = sunTau_3;
    let _e78 = cosTheta_9;
    let _e79 = effPh0_;
    let _e80 = effPh1_;
    let _e81 = cl_approxMS(_e77, _e78, _e79, _e80);
    ms = _e81;
    let _e85 = sunTau_3;
    let _e90 = viewTau_3;
    thinRim = (exp((-0.55f * _e85)) * exp((-0.45f * _e90)));
    let _e98 = sunTau_3;
    let _e102 = sunTau_3;
    let _e104 = sunTau_3;
    frontShadow = (1f / ((1f + (0.14f * _e98)) + ((0.01f * _e102) * _e104)));
    let _e113 = sunTau_3;
    let _e117 = viewTau_3;
    let _e125 = sunTau_3;
    let _e129 = thinRim;
    backShadow = mix(max(0.24f, (1f / ((1f + (0.24f * _e113)) + (0.14f * _e117)))), (1f / (1f + (0.12f * _e125))), _e129);
    let _e132 = frontShadow;
    let _e133 = backShadow;
    let _e134 = fwdW_1;
    let _e141 = tauTotal_3;
    let _e148 = fwdW_1;
    let _e150 = dirFrac;
    sunSelfAtten = (mix(_e132, _e133, _e134) * mix(1f, max(0.48f, exp((-0.05f * max(0f, (_e141 - 2f))))), (_e148 * (1f - _e150))));
    let _e156 = density_3;
    let _e157 = cosTheta_9;
    let _e158 = sunTau_3;
    let _e159 = viewTau_3;
    let _e160 = iceF_7;
    let _e161 = cl_cloudPowder(_e156, _e157, _e158, _e159, _e160);
    powder = _e161;
    let _e166 = k_3;
    let _e170 = isWaveDeck_1;
    if ((_e166.x > 0f) && (_e170 < 0.5f)) {
        {
            let _e177 = sunTau_3;
            gT3_ = (1f / (1f + (0.1125f * _e177)));
            let _e185 = muLocal_1;
            gMu3D = smoothstep(-0.015f, 0.2f, _e185);
            let _e193 = sunTau_3;
            let _e200 = cosTheta_9;
            gDiff3DBack = mix(1f, (0.52f + (0.48f * exp((-0.28f * _e193)))), smoothstep(0.1f, 0.85f, _e200));
            let _e207 = tauTotal_3;
            let _e211 = iceF_7;
            thinIceDiffFade = mix(1f, smoothstep(0.25f, 1.4f, _e207), smoothstep(0.5f, 0.85f, _e211));
            let _e215 = sunIrr_1;
            let _e216 = k_3;
            let _e220 = farT_1;
            let _e222 = effBeamT_1;
            let _e224 = gMu3D;
            let _e226 = gDiff3DBack;
            let _e228 = gT3_;
            let _e231 = sunTau_3;
            let _e236 = thinIceDiffFade;
            diff3DTerm = (_e215 * ((((((((_e216.x * 0.159155f) * _e220) * _e222) * _e224) * _e226) * _e228) * (1f - exp(-(_e231)))) * _e236));
        }
    }
    let _e242 = isWaveDeck_1;
    let _e245 = tauTotal_3;
    if ((_e242 > 0.5f) && (_e245 > 0.01f)) {
        {
            let _e250 = muLocal_1;
            muPos = max(0f, _e250);
            let _e253 = muPos;
            let _e254 = muPos;
            let _e260 = muLocal_1;
            let _e268 = muLocal_1;
            gMu0_ = (sqrt(((_e253 * _e254) + (0.0625f * smoothstep(-0.015f, 0.14f, _e260)))) * smoothstep(-0.018f, 0.035f, _e268));
            let _e272 = tauAbove_3;
            let _e273 = tauTotal_3;
            let _e275 = gMu0_;
            let _e279 = cl_genusDiffuseField(_e272, _e273, (1f / max(_e275, 0.03f)));
            gDsun = _e279;
            let _e281 = tauAbove_3;
            let _e282 = tauTotal_3;
            let _e284 = cl_genusDiffuseField(_e281, _e282, 2f);
            gDsky = _e284;
            let _e290 = gMu0_;
            gSunW = (0.428571f * (1f + (2f * max(0.05f, _e290))));
            let _e296 = tauAbove_3;
            let _e297 = gMu0_;
            selfSlantTau = (_e296 / max(_e297, 0.22f));
            let _e304 = sunTau_3;
            let _e305 = selfSlantTau;
            gExtShadow = max(0.32f, exp(-(min((max(0f, (_e304 - (_e305 * 0.95f))) * 0.25f), 6f))));
            let _e324 = tauTotal_3;
            let _e334 = cosTheta_9;
            gDiffBacklit = mix(1f, (0.58f + (0.42f * exp((-0.18f * max(0f, (_e324 - 1.5f)))))), smoothstep(0.15f, 0.88f, _e334));
            let _e338 = sunIrr_1;
            let _e339 = effBeamT_1;
            let _e340 = gExtShadow;
            let _e342 = gDiffBacklit;
            let _e344 = gMu0_;
            let _e346 = gSunW;
            let _e348 = gDsun;
            let _e351 = skyIrr_1;
            let _e353 = gDsky;
            gJ = (((_e338 * (((((_e339 * _e340) * _e342) * _e344) * _e346) * _e348)) + (_e351 * (0.159155f * _e353))) * 0.159155f);
            let _e363 = tauTotal_3;
            gTn = (1f / (1f + (0.1125f * _e363)));
            let _e370 = gTn;
            let _e371 = gDsun;
            let _e378 = upDot_1;
            gDir = max(0f, (1f + (clamp((_e370 / max(_e371, 0.001f)), 0f, 1f) * _e378)));
            let _e383 = gJ;
            let _e384 = gDir;
            deckDiffTerm = (_e383 * _e384);
        }
    }
    let _e388 = iceF_7;
    iceThinW_1 = smoothstep(0.45f, 0.85f, _e388);
    let _e391 = iceF_7;
    let _e392 = hClamped_3;
    let _e393 = cAO_3;
    let _e394 = cDepth_3;
    let _e395 = cl_cloudVertAmb(_e391, _e392, _e393, _e394);
    gVertAmb = _e395;
    let _e399 = iceThinW_1;
    let _e404 = sunTau_3;
    gAntiSolarAmb = mix(mix(0.62f, 0.88f, _e399), 1f, exp((-0.18f * _e404)));
    let _e409 = tauAbove_3;
    let _e410 = tauTotal_3;
    let _e412 = cl_genusDiffuseField(_e409, _e410, 2f);
    let _e415 = tauAbove_3;
    let _e421 = gVertAmb;
    let _e423 = gAntiSolarAmb;
    gSkyPhys = ((((_e412 + exp((-0.3f * _e415))) * 0.02533f) * _e421) * _e423);
    let _e428 = hClamped_3;
    let _e433 = hClamped_3;
    let _e436 = iceThinW_1;
    let _e440 = iceThinW_1;
    let _e444 = cAO_3;
    let _e446 = cDepth_3;
    skyGrad = (mix((0.58f + (0.42f * _e428)), (0.94f + (0.08f * _e433)), _e436) * max(mix(0.5f, 0.88f, _e440), exp(((-0.75f * _e444) * _e446))));
    let _e456 = tauAbove_3;
    let _e460 = isWaveDeck_1;
    let _e462 = skyGrad;
    let _e464 = gAntiSolarAmb;
    gSkyOld = ((mix(0.02533f, (0.02533f * exp((-0.24f * _e456))), _e460) * _e462) * _e464);
    let _e469 = cBeamT_1;
    gOverSkyT = mix(0.48f, 1f, _e469);
    let _e472 = gSkyPhys;
    let _e473 = gSkyOld;
    let _e474 = gOverSkyT;
    gSkyBr = max(_e472, (_e473 * _e474));
    let _e478 = skyIrr_1;
    let _e479 = gSkyBr;
    let _e480 = gSkyOld;
    let _e481 = isWaveDeck_1;
    let _e484 = k_3;
    skyTerm = ((_e478 * mix(_e479, _e480, _e481)) * _e484.y);
    let _e488 = tauAbove_3;
    let _e489 = hClamped_3;
    let _e491 = hClamped_3;
    gTbS = (_e488 * (_e489 / max((1f - _e491), 0.12f)));
    let _e498 = gTbS;
    let _e499 = gTbS;
    let _e500 = tauTotal_3;
    let _e503 = cl_genusDiffuseField(_e498, max(_e499, _e500), 2f);
    let _e506 = gTbS;
    gGndTrans = ((_e503 + exp((-0.35f * _e506))) * 0.5f);
    let _e513 = sunIrr_1;
    let _e515 = muLocal_1;
    let _e520 = cBeamT_1;
    let _e524 = skyIrr_1;
    gGndIrr = ((((_e513 * max(0f, _e515)) * (0.25f + (0.55f * _e520))) + (_e524 * 0.22f)) * 0.159155f);
    let _e531 = gGndIrr;
    let _e532 = gGndTrans;
    let _e535 = isWaveDeck_1;
    let _e538 = k_3;
    let _e541 = k_3;
    groundBounce = (_e531 * (((_e532 * mix(1f, 0.65f, _e535)) * _e538.y) * _e541.z));
    let _e546 = sunIrr_1;
    let _e547 = ms;
    let _e548 = powder;
    let _e550 = farT_1;
    let _e552 = effBeamT_1;
    let _e554 = sunSelfAtten;
    let _e557 = diff3DTerm;
    let _e559 = deckDiffTerm;
    let _e561 = skyTerm;
    let _e563 = groundBounce;
    return (((((_e546 * ((((_e547 * _e548) * _e550) * _e552) * _e554)) + _e557) + _e559) + _e561) + _e563);
}

fn cloudFarLit(sunIrr_2: vec3<f32>, skyIrr_2: vec3<f32>, muLocal_2: f32, cosTheta_10: f32, fwdW_2: f32, ph0_4: vec4<f32>, ph1_4: vec4<f32>, sunTau_4: f32, tauCol: f32, tauRay: f32, iceF_8: f32, beamT: f32, farT_2: f32, isWaveDeck_2: f32, k_4: vec3<f32>) -> vec3<f32> {
    var sunIrr_3: vec3<f32>;
    var skyIrr_3: vec3<f32>;
    var muLocal_3: f32;
    var cosTheta_11: f32;
    var fwdW_3: f32;
    var ph0_5: vec4<f32>;
    var ph1_5: vec4<f32>;
    var sunTau_5: f32;
    var tauCol_1: f32;
    var tauRay_1: f32;
    var iceF_9: f32;
    var beamT_1: f32;
    var farT_3: f32;
    var isWaveDeck_3: f32;
    var k_5: vec3<f32>;
    var fDirFrac: f32;
    var fPh0_: vec4<f32>;
    var fPh1_: vec4<f32>;
    var fMs: f32;
    var fFrontS: f32;
    var fBackS: f32;
    var fPowderMask: f32;
    var fPowder: f32;
    var fSunTerm: vec3<f32>;
    var fDiffTerm: vec3<f32> = vec3(0f);
    var fMuPos: f32;
    var fMu0_: f32;
    var fDsun: f32;
    var fDsky: f32;
    var fSunW: f32;
    var fDiffBack: f32;
    var fT3_: f32;
    var fMu3D: f32;
    var fDiff3DBack: f32;
    var fAntiSolar: f32;
    var fSkyW: f32;
    var fSkyTerm: vec3<f32>;
    var fGndTrans: f32;
    var fGroundBounce: vec3<f32>;

    sunIrr_3 = sunIrr_2;
    skyIrr_3 = skyIrr_2;
    muLocal_3 = muLocal_2;
    cosTheta_11 = cosTheta_10;
    fwdW_3 = fwdW_2;
    ph0_5 = ph0_4;
    ph1_5 = ph1_4;
    sunTau_5 = sunTau_4;
    tauCol_1 = tauCol;
    tauRay_1 = tauRay;
    iceF_9 = iceF_8;
    beamT_1 = beamT;
    farT_3 = farT_2;
    isWaveDeck_3 = isWaveDeck_2;
    k_5 = k_4;
    let _e34 = fwdW_3;
    let _e37 = sunTau_5;
    let _e39 = tauRay_1;
    fDirFrac = exp((-(mix(0.18f, 0.34f, _e34)) * (_e37 + (0.45f * _e39))));
    let _e47 = ph0_5;
    let _e48 = fDirFrac;
    fPh0_ = mix(vec4(0.07957747f), _e47, vec4(_e48));
    let _e54 = ph1_5;
    let _e55 = fDirFrac;
    fPh1_ = mix(vec4(0.07957747f), _e54, vec4(_e55));
    let _e59 = sunTau_5;
    let _e60 = cosTheta_11;
    let _e61 = fPh0_;
    let _e62 = fPh1_;
    let _e63 = cl_approxMS(_e59, _e60, _e61, _e62);
    fMs = _e63;
    let _e68 = sunTau_5;
    let _e72 = sunTau_5;
    let _e74 = sunTau_5;
    fFrontS = (1f / ((1f + (0.14f * _e68)) + ((0.01f * _e72) * _e74)));
    let _e83 = sunTau_5;
    let _e87 = tauRay_1;
    fBackS = max(0.28f, (1f / ((1f + (0.24f * _e83)) + (0.12f * _e87))));
    let _e96 = cosTheta_11;
    let _e100 = sunTau_5;
    let _e106 = tauRay_1;
    fPowderMask = (1f - ((smoothstep(0.9f, 0.99f, _e96) * exp((-1.2f * _e100))) * exp((-0.8f * _e106))));
    let _e115 = fPowderMask;
    let _e117 = tauCol_1;
    let _e125 = iceF_9;
    fPowder = mix(1f, (1f - ((0.65f * _e115) * exp((-(_e117) * 0.8f)))), (1f - _e125));
    let _e129 = sunIrr_3;
    let _e130 = fMs;
    let _e131 = fPowder;
    let _e133 = farT_3;
    let _e135 = beamT_1;
    let _e137 = fFrontS;
    let _e138 = fBackS;
    let _e139 = fwdW_3;
    fSunTerm = (_e129 * ((((_e130 * _e131) * _e133) * _e135) * mix(_e137, _e138, _e139)));
    let _e147 = isWaveDeck_3;
    if (_e147 > 0.5f) {
        {
            let _e151 = muLocal_3;
            fMuPos = max(0f, _e151);
            let _e154 = fMuPos;
            let _e155 = fMuPos;
            let _e161 = muLocal_3;
            let _e169 = muLocal_3;
            fMu0_ = (sqrt(((_e154 * _e155) + (0.0625f * smoothstep(-0.015f, 0.14f, _e161)))) * smoothstep(-0.018f, 0.035f, _e169));
            let _e173 = tauCol_1;
            let _e176 = tauCol_1;
            let _e178 = fMu0_;
            let _e182 = cl_genusDiffuseField((_e173 * 0.5f), _e176, (1f / max(_e178, 0.03f)));
            fDsun = _e182;
            let _e184 = tauCol_1;
            let _e187 = tauCol_1;
            let _e189 = cl_genusDiffuseField((_e184 * 0.5f), _e187, 2f);
            fDsky = _e189;
            let _e195 = fMu0_;
            fSunW = (0.428571f * (1f + (2f * max(0.05f, _e195))));
            let _e207 = tauCol_1;
            let _e217 = cosTheta_11;
            fDiffBack = mix(1f, (0.58f + (0.42f * exp((-0.18f * max(0f, (_e207 - 1.5f)))))), smoothstep(0.15f, 0.88f, _e217));
            let _e221 = sunIrr_3;
            let _e222 = farT_3;
            let _e223 = beamT_1;
            let _e225 = fDiffBack;
            let _e227 = fMu0_;
            let _e229 = fSunW;
            let _e231 = fDsun;
            let _e234 = skyIrr_3;
            let _e236 = fDsky;
            fDiffTerm = (((_e221 * (((((_e222 * _e223) * _e225) * _e227) * _e229) * _e231)) + (_e234 * (0.159155f * _e236))) * 0.159155f);
        }
    } else {
        let _e242 = k_5;
        if (_e242.x > 0f) {
            {
                let _e249 = sunTau_5;
                fT3_ = (1f / (1f + (0.1125f * _e249)));
                let _e257 = muLocal_3;
                fMu3D = smoothstep(-0.015f, 0.2f, _e257);
                let _e265 = sunTau_5;
                let _e272 = cosTheta_11;
                fDiff3DBack = mix(1f, (0.52f + (0.48f * exp((-0.28f * _e265)))), smoothstep(0.1f, 0.85f, _e272));
                let _e276 = sunIrr_3;
                let _e277 = k_5;
                let _e281 = farT_3;
                let _e283 = beamT_1;
                let _e285 = fMu3D;
                let _e287 = fDiff3DBack;
                let _e289 = fT3_;
                let _e292 = sunTau_5;
                fDiffTerm = (_e276 * (((((((_e277.x * 0.159155f) * _e281) * _e283) * _e285) * _e287) * _e289) * (1f - exp(-(_e292)))));
            }
        }
    }
    let _e302 = sunTau_5;
    fAntiSolar = mix(0.62f, 1f, exp((-0.18f * _e302)));
    let _e310 = beamT_1;
    let _e316 = tauCol_1;
    let _e322 = isWaveDeck_3;
    let _e324 = fAntiSolar;
    fSkyW = (mix((0.02533f * mix(0.65f, 1f, _e310)), (0.02533f * exp(((-0.24f * _e316) * 0.5f))), _e322) * _e324);
    let _e327 = skyIrr_3;
    let _e328 = fSkyW;
    let _e329 = k_5;
    fSkyTerm = (_e327 * (_e328 * _e329.y));
    let _e334 = tauCol_1;
    let _e337 = tauCol_1;
    let _e341 = cl_genusDiffuseField((_e334 * 0.45f), max(_e337, 0.01f), 2f);
    let _e344 = tauCol_1;
    fGndTrans = ((_e341 + exp(((-0.35f * _e344) * 0.45f))) * 0.5f);
    let _e353 = sunIrr_3;
    let _e355 = muLocal_3;
    let _e360 = beamT_1;
    let _e364 = skyIrr_3;
    let _e369 = fGndTrans;
    let _e373 = isWaveDeck_3;
    let _e376 = k_5;
    let _e379 = k_5;
    fGroundBounce = ((((_e353 * max(0f, _e355)) * (0.25f + (0.55f * _e360))) + (_e364 * 0.22f)) * ((((0.159155f * _e369) * mix(1f, 0.65f, _e373)) * _e376.y) * _e379.z));
    let _e384 = fSunTerm;
    let _e385 = fDiffTerm;
    let _e387 = fSkyTerm;
    let _e389 = fGroundBounce;
    return (((_e384 + _e385) + _e387) + _e389);
}



`,
};

export const CLOUD_GROUND: GeneratedPass = {
  uniforms: {},
  count: 0,
  stride: 0,
  textures: {},
  wgsl: /* wgsl */ `

fn cg_volRegArea(c: f32, a1_: f32, a2_: f32, r: f32) -> f32 {
    var c_1: f32;
    var a1_1: f32;
    var a2_1: f32;
    var r_1: f32;
    var a: f32;
    var b: f32;

    c_1 = c;
    a1_1 = a1_;
    a2_1 = a2_;
    r_1 = r;
    let _e9 = r_1;
    a = min(_e9, 50f);
    let _e13 = r_1;
    b = clamp((_e13 - 50f), 0f, 90f);
    let _e22 = c_1;
    let _e23 = a;
    let _e25 = a1_1;
    let _e26 = c_1;
    let _e28 = a;
    let _e29 = a;
    let _e37 = a1_1;
    let _e38 = b;
    let _e41 = a2_1;
    let _e42 = a1_1;
    let _e44 = b;
    let _e45 = b;
    let _e55 = a2_1;
    let _e56 = r_1;
    return (((((_e22 * _e23) + ((_e25 - _e26) * ((_e28 * _e29) / 100f))) + (_e37 * _e38)) + ((_e41 - _e42) * ((_e44 * _e45) / 180f))) + (_e55 * max((_e56 - 140f), 0f)));
}

fn volRegSeg(q: vec4<f32>, c_2: vec2<f32>, r0_: f32, r1_: f32) -> vec2<f32> {
    var q_1: vec4<f32>;
    var c_3: vec2<f32>;
    var r0_1: f32;
    var r1_1: f32;

    q_1 = q;
    c_3 = c_2;
    r0_1 = r0_;
    r1_1 = r1_;
    let _e9 = c_3;
    let _e11 = q_1;
    let _e13 = q_1;
    let _e15 = r1_1;
    let _e16 = cg_volRegArea(_e9.x, _e11.x, _e13.y, _e15);
    let _e17 = c_3;
    let _e19 = q_1;
    let _e21 = q_1;
    let _e23 = r0_1;
    let _e24 = cg_volRegArea(_e17.x, _e19.x, _e21.y, _e23);
    let _e26 = c_3;
    let _e28 = q_1;
    let _e30 = q_1;
    let _e32 = r1_1;
    let _e33 = cg_volRegArea(_e26.y, _e28.z, _e30.w, _e32);
    let _e34 = c_3;
    let _e36 = q_1;
    let _e38 = q_1;
    let _e40 = r0_1;
    let _e41 = cg_volRegArea(_e34.y, _e36.z, _e38.w, _e40);
    let _e44 = r1_1;
    let _e45 = r0_1;
    return (vec2<f32>((_e16 - _e24), (_e33 - _e41)) / vec2((_e44 - _e45)));
}

fn volRegAz(en: vec2<f32>) -> vec2<f32> {
    var en_1: vec2<f32>;
    var local: f32;
    var az: f32;

    en_1 = en;
    let _e3 = en_1;
    if (length(_e3) > 0.0001f) {
        let _e7 = en_1;
        let _e9 = en_1;
        local = atan2(_e7.x, _e9.y);
    } else {
        local = 0f;
    }
    let _e14 = local;
    az = ((_e14 * 1.2732395f) + 8f);
    let _e20 = az;
    let _e21 = floor(_e20);
    let _e29 = az;
    let _e30 = az;
    return vec2<f32>((_e21 - (floor((_e21 / 8f)) * 8f)), smoothstep(0f, 1f, (_e29 - floor(_e30))));
}

fn cloudGroundTrans(dens: f32, tauV: f32, densPow: f32, isIce: f32, sinSun: f32) -> f32 {
    var dens_1: f32;
    var tauV_1: f32;
    var densPow_1: f32;
    var isIce_1: f32;
    var sinSun_1: f32;
    var slant: f32;
    var tr: f32;
    var local_1: f32;

    dens_1 = dens;
    tauV_1 = tauV;
    densPow_1 = densPow;
    isIce_1 = isIce;
    sinSun_1 = sinSun;
    let _e12 = sinSun_1;
    slant = (1f / max(_e12, 0.18f));
    let _e17 = tauV_1;
    let _e18 = dens_1;
    let _e19 = densPow_1;
    let _e25 = slant;
    let _e28 = isIce_1;
    tr = exp(-(min(((_e17 * pow(_e18, clamp(_e19, 0.4f, 2f))) * mix(_e25, 0.24f, step(0.5f, _e28))), 6f)));
    let _e37 = isIce_1;
    if (_e37 > 0.5f) {
        let _e40 = tr;
        local_1 = max(_e40, 0.72f);
    } else {
        let _e43 = tr;
        local_1 = _e43;
    }
    let _e45 = local_1;
    return _e45;
}

fn cloudGroundSky(skyE: vec3<f32>, cloudy: f32, airShade: f32) -> vec3<f32> {
    var skyE_1: vec3<f32>;
    var cloudy_1: f32;
    var airShade_1: f32;

    skyE_1 = skyE;
    cloudy_1 = cloudy;
    airShade_1 = airShade;
    let _e7 = skyE_1;
    let _e8 = skyE_1;
    let _e16 = cloudy_1;
    let _e17 = airShade_1;
    return mix(_e7, vec3(dot(_e8, vec3<f32>(0.2126f, 0.7152f, 0.0722f))), vec3((0.75f * max(_e16, (_e17 * 0.65f)))));
}

fn cloudGroundSkyMul(cloudT: f32) -> f32 {
    var cloudT_1: f32;

    cloudT_1 = cloudT;
    let _e5 = cloudT_1;
    return mix(0.74f, 1f, _e5);
}

fn cloudGroundFillMul(cloudT_2: f32) -> f32 {
    var cloudT_3: f32;

    cloudT_3 = cloudT_2;
    let _e4 = cloudT_3;
    let _e8 = cloudT_3;
    return ((1f - _e4) * mix(0.45f, 1f, _e8));
}

fn cloudUnderSky(sunUpE: vec3<f32>, skyE_2: vec3<f32>, shade: f32, skyT: f32) -> vec3<f32> {
    var sunUpE_1: vec3<f32>;
    var skyE_3: vec3<f32>;
    var shade_1: f32;
    var skyT_1: f32;
    var tdCloud: f32;
    var cloudWaterSpecT: vec3<f32>;

    sunUpE_1 = sunUpE;
    skyE_3 = skyE_2;
    shade_1 = shade;
    skyT_1 = skyT;
    let _e11 = skyT_1;
    let _e13 = shade_1;
    tdCloud = clamp((1f - ((1f - _e11) / max(_e13, 0.001f))), 0f, 1f);
    let _e31 = tdCloud;
    cloudWaterSpecT = exp((vec3<f32>(-0.085f, -0.032f, -0f) * -(log(max(_e31, 0.05f)))));
    let _e40 = shade_1;
    let _e42 = skyE_3;
    let _e44 = shade_1;
    let _e45 = tdCloud;
    let _e47 = sunUpE_1;
    let _e48 = skyE_3;
    let _e51 = cloudWaterSpecT;
    return (((1f - _e40) * _e42) + (((_e44 * _e45) * (_e47 + _e48)) * _e51));
}



`,
};

export const METER_CODES: GeneratedPass = {
  uniforms: {},
  count: 0,
  stride: 0,
  textures: {"tSrc":1},
  wgsl: /* wgsl */ `struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

const N: f32 = 16f;
const TAPS: f32 = 8f;
const LOG2_MIN: f32 = -22f;
const LOG2_SPAN: f32 = 28f;

var<private> vUv_1: vec2<f32>;
var<private> fragColor: vec4<f32>;
@group(0) @binding(1)
var tSrc: texture_2d<f32>;
@group(0) @binding(2)
var tSrc_s: sampler;

fn bodyMain() {
    var cell: vec2<f32>;
    var acc: f32 = 0f;
    var j: i32 = 0i;
    var i: i32;
    var uv: vec2<f32>;
    var c: vec3<f32>;
    var l: f32;
    var v: f32;

    let _e8 = vUv_1;
    cell = floor((_e8 * N));
    loop {
        let _e16 = j;
        if !((_e16 < 8i)) {
            break;
        }
        {
            i = 0i;
            loop {
                let _e25 = i;
                if !((_e25 < 8i)) {
                    break;
                }
                {
                    let _e32 = cell;
                    let _e33 = i;
                    let _e35 = j;
                    uv = ((_e32 + ((vec2<f32>(f32(_e33), f32(_e35)) + vec2(0.5f)) / vec2(8f))) / vec2(16f));
                    let _e49 = uv;
                    let _e51 = textureSampleLevel(tSrc, tSrc_s, _e49, 0f);
                    c = max(_e51.xyz, vec3(0f));
                    let _e57 = c;
                    l = clamp(dot(_e57, vec3<f32>(0.2126f, 0.7152f, 0.0722f)), 0.0000001f, 64f);
                    let _e67 = acc;
                    let _e68 = l;
                    acc = (_e67 + clamp(((log2(_e68) - LOG2_MIN) / LOG2_SPAN), 0f, 1f));
                }
                continuing {
                    let _e29 = i;
                    i = (_e29 + 1i);
                }
            }
        }
        continuing {
            let _e20 = j;
            j = (_e20 + 1i);
        }
    }
    let _e76 = acc;
    v = (_e76 / 64f);
    let _e82 = v;
    let _e83 = v;
    let _e84 = v;
    fragColor = vec4<f32>(_e82, _e83, _e84, 1f);
    return;
}

fn main_1() {
    bodyMain();
    return;
}

@fragment
fn main(@location(0) vUv: vec2<f32>) -> FragmentOutput {
    vUv_1 = vUv;
    main_1();
    let _e19 = fragColor;
    return FragmentOutput(_e19);
}
`,
};

export const METER_STEP: GeneratedPass = {
  uniforms: {"uMode":[0,1],"uTable":[1,1],"uPhysScale":[2,1],"uW":[3,1],"uDt":[4,1],"uTau":[5,1],"uK":[6,1]},
  count: 7,
  stride: 7,
  textures: {"tCodes":1,"tPrev":3},
  wgsl: /* wgsl */ `struct UB {
    u: array<vec4<f32>, 7>,
}

struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
}

const LOG2_MIN: f32 = -22f;
const LOG2_SPAN: f32 = 28f;
const KEY_DAY: f32 = 0.175f;
const KEY_SCOTOPIC: f32 = 0.036f;
const KEY_DARK: f32 = 0.0018f;
const ADAPT_LUM: f32 = 0.0012f;
const ADAPT_GAMMA: f32 = 0.38f;
const SCOTOPIC_LUM: f32 = 0.00000015f;
const SCOTOPIC_GAMMA: f32 = 0.62f;
const N: f32 = 16f;

var<private> fragColor: vec4<f32>;
@group(0) @binding(0)
var<uniform> ub: UB;
@group(0) @binding(1)
var tCodes: texture_2d<f32>;
@group(0) @binding(2)
var tCodes_s: sampler;
@group(0) @binding(3)
var tPrev: texture_2d<f32>;
@group(0) @binding(4)
var tPrev_s: sampler;

fn bodyMain() {
    var prev: vec4<f32>;
    var cur: f32;
    var acc: f32 = 0f;
    var wSum: f32 = 0f;
    var j: i32 = 0i;
    var wy: f32;
    var i: i32;
    var norm: f32;
    var l: f32;
    var lPhys: f32;
    var scotopic: f32;
    var photopic: f32;
    var key: f32;
    var phys: f32;
    var ratio: f32;
    var goal: f32;
    var a: f32;
    var g: f32;

    let _e21 = textureSampleLevel(tPrev, tPrev_s, vec2(0.5f), 0f);
    prev = _e21;
    let _e23 = prev;
    cur = max(_e23.x, 0.000001f);
    let _e31 = ub.u[0];
    if (_e31.x > 1.5f) {
        {
            let _e36 = prev;
            fragColor = vec4<f32>(1f, _e36.y, 0f, 1f);
            return;
        }
    }
    let _e44 = ub.u[0];
    if (_e44.x > 0.5f) {
        {
            let _e48 = cur;
            let _e53 = ub.u[6];
            let _e57 = prev;
            fragColor = vec4<f32>(exp((log(_e48) * _e53.x)), _e57.y, 0f, 1f);
            return;
        }
    }
    loop {
        let _e68 = j;
        if !((_e68 < 16i)) {
            break;
        }
        {
            let _e77 = j;
            wy = mix(0.55f, 1.45f, ((f32(_e77) + 0.5f) / N));
            i = 0i;
            loop {
                let _e86 = i;
                if !((_e86 < 16i)) {
                    break;
                }
                {
                    let _e93 = acc;
                    let _e94 = i;
                    let _e96 = j;
                    let _e106 = textureSampleLevel(tCodes, tCodes_s, ((vec2<f32>(f32(_e94), f32(_e96)) + vec2(0.5f)) / vec2(16f)), 0f);
                    let _e108 = wy;
                    acc = (_e93 + (_e106.x * _e108));
                    let _e111 = wSum;
                    let _e112 = wy;
                    wSum = (_e111 + _e112);
                }
                continuing {
                    let _e90 = i;
                    i = (_e90 + 1i);
                }
            }
        }
        continuing {
            let _e72 = j;
            j = (_e72 + 1i);
        }
    }
    let _e114 = acc;
    let _e115 = wSum;
    norm = (_e114 / _e115);
    let _e119 = norm;
    l = max(0.0000001f, exp2((LOG2_MIN + (_e119 * LOG2_SPAN))));
    let _e126 = l;
    let _e130 = ub.u[2];
    lPhys = max(0.000000000001f, (_e126 * max(_e130.x, 0.0000000001f)));
    let _e140 = lPhys;
    let _e141 = lPhys;
    scotopic = (KEY_DARK + (0.034199998f * pow((_e140 / (_e141 + SCOTOPIC_LUM)), SCOTOPIC_GAMMA)));
    let _e151 = lPhys;
    let _e152 = lPhys;
    photopic = (0.139f * pow((_e151 / (_e152 + ADAPT_LUM)), ADAPT_GAMMA));
    let _e158 = scotopic;
    let _e159 = photopic;
    key = (_e158 + _e159);
    let _e162 = key;
    let _e163 = l;
    phys = clamp((_e162 / _e163), 0.08f, 3500f);
    let _e169 = phys;
    let _e174 = ub.u[1];
    ratio = clamp((_e169 / max(0.0001f, _e174.x)), 0.15f, 2f);
    let _e182 = ratio;
    let _e186 = ub.u[3];
    goal = pow(_e182, _e186.x);
    let _e195 = ub.u[4];
    let _e203 = ub.u[5];
    a = (1f - exp((-(max(0f, _e195.x)) / max(0.001f, _e203.x))));
    let _e210 = cur;
    let _e212 = goal;
    let _e214 = cur;
    let _e217 = a;
    g = exp((log(_e210) + ((log(_e212) - log(_e214)) * _e217)));
    let _e222 = g;
    let _e223 = norm;
    fragColor = vec4<f32>(_e222, _e223, 0f, 1f);
    return;
}

fn main_1() {
    bodyMain();
    return;
}

@fragment
fn main() -> FragmentOutput {
    main_1();
    let _e34 = fragColor;
    return FragmentOutput(_e34);
}
`,
};

export const TONE_MAP: GeneratedPass = {
  uniforms: {"uToneChroma":[0,1],"uToneSunAlt":[1,1]},
  count: 2,
  stride: 2,
  textures: {},
  wgsl: /* wgsl */ `struct tm_UB {
    u: array<vec4<f32>, 2>,
}


@group(0) @binding(3)
var<uniform> tm_ub: tm_UB;

fn tm_volAcesFilmic(x: vec3<f32>) -> vec3<f32> {
    var x_1: vec3<f32>;
    var ACESInputMat: mat3x3<f32> = mat3x3<f32>(vec3<f32>(0.59719f, 0.076f, 0.0284f), vec3<f32>(0.35458f, 0.90834f, 0.13383f), vec3<f32>(0.04823f, 0.01566f, 0.83777f));
    var ACESOutputMat: mat3x3<f32> = mat3x3<f32>(vec3<f32>(1.60475f, -0.10208f, -0.00327f), vec3<f32>(-0.53108f, 1.10813f, -0.07276f), vec3<f32>(-0.07367f, -0.00605f, 1.07602f));
    var v: vec3<f32>;
    var a: vec3<f32>;
    var b: vec3<f32>;

    x_1 = x;
    let _e46 = ACESInputMat;
    let _e47 = x_1;
    v = (_e46 * (max(_e47, vec3(0f)) / vec3(0.6f)));
    let _e56 = v;
    let _e57 = v;
    a = ((_e56 * (_e57 + vec3(0.0245786f))) - vec3(0.000090537f));
    let _e66 = v;
    let _e68 = v;
    b = ((_e66 * ((0.983729f * _e68) + vec3(0.432951f))) + vec3(0.238081f));
    let _e78 = ACESOutputMat;
    let _e79 = a;
    let _e80 = b;
    return clamp((_e78 * (_e79 / _e80)), vec3(0f), vec3(1f));
}

fn volToneChromaMap(hdr: vec3<f32>) -> vec3<f32> {
    var hdr_1: vec3<f32>;
    var t: vec3<f32>;
    var w: f32;
    var LW: vec3<f32> = vec3<f32>(0.2126f, 0.7152f, 0.0722f);
    var h: vec3<f32>;
    var cP: vec3<f32>;

    hdr_1 = hdr;
    let _e6 = hdr_1;
    let _e7 = tm_volAcesFilmic(_e6);
    t = _e7;
    let _e12 = tm_ub.u[0];
    let _e20 = tm_ub.u[1];
    w = (_e12.x * (1f - smoothstep(15f, 35f, _e20.x)));
    let _e26 = w;
    if (_e26 <= 0f) {
        let _e29 = t;
        return _e29;
    }
    let _e35 = hdr_1;
    h = max(_e35, vec3(0f));
    let _e40 = h;
    let _e41 = t;
    let _e42 = LW;
    let _e44 = h;
    let _e45 = LW;
    cP = (_e40 * (dot(_e41, _e42) / max(dot(_e44, _e45), 0.000001f)));
    let _e52 = cP;
    let _e54 = cP;
    let _e56 = cP;
    let _e58 = cP;
    cP = (_e52 / vec3(max(1f, max(_e54.x, max(_e56.y, _e58.z)))));
    let _e65 = t;
    let _e66 = cP;
    let _e67 = w;
    return mix(_e65, _e66, vec3(min(_e67, 1f)));
}

fn volLinearToSrgb(c: vec3<f32>) -> vec3<f32> {
    var c_1: vec3<f32>;
    var hi: vec3<f32>;
    var lo: vec3<f32>;

    c_1 = c;
    let _e6 = c_1;
    hi = ((pow(max(_e6, vec3(0f)), vec3(0.41666666f)) * 1.055f) - vec3(0.055f));
    let _e21 = c_1;
    lo = (_e21 * 12.92f);
    let _e25 = lo;
    let _e26 = hi;
    let _e29 = c_1;
    return mix(_e25, _e26, step(vec3(0.0031308f), _e29));
}



`,
};
