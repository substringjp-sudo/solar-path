/**
 * 뭉게구름 표면 혹(billow) — 하네스 시제품, 기본 꺼짐. 설계: docs/WAVE_FIELD_DESIGN.md §8.
 *
 * 지금 종류 모형의 밀도(바닥 무늬 → 돔 단면)는 그대로 두고, 표면 근처에서만 3차원 혹 장 B 를 더해 경계면을 바깥·안쪽으로 밉니다.
 *  - B = Σ_j a_j·(2|F_j|/√6 − 1.596): 둥근 혹 사이에 날카로운 골(꽃양배추). F_j 는 방향 12 개 사인 합.
 *  - 단계별 파장 λ = billowKm·2^(−j)(j = 0, 1, 2). 화소 크기(mip 발자국)가 λ/4 를 넘으면 그 단계를 줄여 반짝임을 막음.
 *  - 혹은 밑면에서 꺼지고(높이 비율 0.05~0.3 에서 켜짐) 옆·꼭대기에서 켜짐.
 *  - 바깥으로 솟는 혹이 '빈 칸 건너뛰기'에 잘리지 않도록 날씨 밀도를 혹 세기만큼 부풀려 둡니다.
 * billowOn 0 이면 셰이더는 원래 경로 그대로입니다.
 */
import { Vector4 } from 'three';
import { mulberry32 as rng } from '../../utils/math';

const PER = 12, OCT = 3, N = PER * OCT;
type PatchableMaterial = { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };

const ST_GENUS = 'struct WeatherSample {\n  vec4 heightFraction;\n  vec4 density;\n  vec4 depth;\n};';
const MIX_ANCHOR = '  weather.density = mix(weather.density, gDensity, genusOn);';
const MEDIA_ANCHOR = '  vec4 density = weather.density;\n';

/** 단위 방향 36 개(구 위 고르게)와 위상. 파장은 셰이더에서 단계별로 곱함. */
function directions(seed: number): Vector4[] {
  const r = rng(seed * 104729 + 7), out: Vector4[] = [];
  for (let i = 0; i < N; i++) {
    const u = 2 * r() - 1, th = 2 * Math.PI * r(), s = Math.sqrt(1 - u * u);
    out.push(new Vector4(s * Math.cos(th), s * Math.sin(th), u, 2 * Math.PI * r()));
  }
  return out;
}


export interface BillowParams {
  /** 가장 큰 혹 파장(m) */
  lambdaM: number;
  /** 혹 세기(날씨 부호 값 단위, 경계면을 미는 양) */
  amp: number;
  /** 경계면을 안쪽으로 당기는 양(혹이 더한 구름 양을 상쇄) */
  bias?: number;
  /** 깎기만(골만 파고 바깥으로 솟지 않음) */
  carve?: boolean;
  seed?: number;
}

/** lanes: 레인별 켬(0/1). 모두 0 이거나 p 가 null 이면 끔. */
export function setBillowUniforms(mat: PatchableMaterial, p: BillowParams | null, lanes: number[]): void {
  const u = mat.uniforms;
  const on = !!p && lanes.some(x => x > 0);
  u.billowOn.value = on ? 1 : 0;
  (u.billowLanes.value as Vector4).set(lanes[0] ?? 0, lanes[1] ?? 0, lanes[2] ?? 0, lanes[3] ?? 0);
  if (!on || !p) return;
  (u.billowP.value as Vector4).set(p.lambdaM, p.amp, p.bias ?? 0, p.carve ? 1 : 0);
  const dirs = directions(p.seed ?? 1), cur = u.billowDir.value as Vector4[];
  dirs.forEach((d, i) => cur[i].copy(d));
}

/** 앱 기본값(§8 10회차에서 고른 것): 혹 400 m, 깎기 0.3. */
export const BILLOW_DEFAULT: BillowParams = { lambdaM: 400, amp: 0.3, carve: true };
