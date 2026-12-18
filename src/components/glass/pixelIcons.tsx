/**
 * pixelIcons.tsx — 온오프 타일 배경 워터마크용 '도트 룩 아이콘'. 기존 선 아이콘을 깎는 대신, 항목의 뜻마다 16×16 칸으로 새로 그립니다.
 *
 * 칸 값: 1 = 꽉 찬 칸, 0.5 = 바둑판(디더) 절반, 0.25 = 성긴 점. 모양은 작은 그리기 함수(disc · rect · line …)로 만들어
 * 한 번만 칸 목록으로 굽고(캐시), 그릴 땐 칸마다 Path 한 덩어리로 찍습니다.
 */
import React from 'react';
import Svg, { Path } from 'react-native-svg';
import { Sun, Moon, Sparkles, Star, Cloud, Navigation, Milestone, Building, Building2, Sunrise, Sunset, SunDim, MoonStar, Clock, MapPin, Wind, CloudSun, Code2, Settings, SlidersHorizontal, Sliders, Layers, Calendar, CalendarDays, Timer, Aperture, ZoomIn, Mountain, Gauge, Compass, RotateCw, RotateCcw, RefreshCw, Bookmark, BookmarkPlus, Save, LocateFixed, Trash2, Camera, Image, Shield, ChevronUp } from '../ui/icons';

export type PixelKind =
  | 'sun' | 'moon' | 'crescent' | 'milkyway' | 'planet' | 'stars' | 'aurora' | 'cloud' | 'cloudShadow'
  | 'city' | 'building' | 'path' | 'sunrise' | 'sunset' | 'dim' | 'clock' | 'pin' | 'wind' | 'code'
  | 'gear' | 'sliders' | 'layers' | 'calendar' | 'timer' | 'aperture' | 'zoom' | 'mountain' | 'gauge' | 'compass' | 'rotate' | 'refresh'
  | 'camera' | 'image' | 'shield' | 'chevronUp'
  | 'bookmark' | 'bookmarkPlus' | 'save' | 'locate' | 'trash' | 'goArrow'
  | 'langKo' | 'langEn' | 'langJa' | 'device' | 'pixelGrid';

const N = 16;
type Grid = number[][];
const blank = (): Grid => Array.from({ length: N }, () => Array(N).fill(0));
const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < N && y < N;
const put = (g: Grid, x: number, y: number, v: number) => { x = Math.round(x); y = Math.round(y); if (inb(x, y)) g[y][x] = v; };
const disc = (g: Grid, cx: number, cy: number, r: number, v: number) => {
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.hypot(x - cx, y - cy) <= r) g[y][x] = v;
};
const rect = (g: Grid, x: number, y: number, w: number, h: number, v: number) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (inb(i, j)) g[j][i] = v; };
const line = (g: Grid, x0: number, y0: number, x1: number, y1: number, v: number) => {
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2) || 1;
  for (let i = 0; i <= n; i++) put(g, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, v);
};
const ring = (g: Grid, cx: number, cy: number, r: number, v: number) => {
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.abs(Math.hypot(x - cx, y - cy) - r) < 0.75) g[y][x] = v;
};
/** 영역(f 가 참인 칸 중 이미 찬 칸)을 디더 값으로 낮춥니다 — 그림자 쪽 음영. */
const shade = (g: Grid, f: (x: number, y: number) => boolean, v = 0.5) => { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (g[y][x] === 1 && f(x, y)) g[y][x] = v; };
/** 반짝이 별: |dx|^0.5 + |dy|^0.5 가 팔 길이 안쪽인 칸 — 가운데는 두툼하고 끝은 뾰족. */
const star4 = (g: Grid, cx: number, cy: number, arm: number) => {
  for (let dy = -arm; dy <= arm; dy++) for (let dx = -arm; dx <= arm; dx++) {
    if (Math.sqrt(Math.abs(dx)) + Math.sqrt(Math.abs(dy)) <= Math.sqrt(arm) + 0.15) put(g, cx + dx, cy + dy, 1);
  }
};

const BUILD: Record<PixelKind, () => Grid> = {
  gear: () => {
    const g = blank();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - 7.5, dy = y - 7.5, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      if (d <= 5.6) g[y][x] = 1;
      else if (d <= 7.5 && Math.cos(a * 8) > 0.1) g[y][x] = 1;
    }
    disc(g, 7.5, 7.5, 2.3, 0);
    return g;
  },
  sliders: () => {
    const g = blank();
    for (const [y, k] of [[3, 11], [8, 5], [13, 9]] as const) {
      rect(g, 1, y, 14, 1, 0.5);
      rect(g, k - 1, y - 2, 3, 5, 1);
    }
    return g;
  },
  // 겹친 마름모 세 장(위 꽉 찬 면 · 아래 두 장은 윤곽선) — 작게 써도 '층'으로 읽힘.
  layers: () => {
    const g = blank();
    const dia = (cy: number, fill: boolean) => {
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const k = Math.abs(x - 7.5) / 7 + Math.abs(y - cy) / 3.2;
        if (fill ? k <= 1 : k <= 1 && k > 0.62) g[y][x] = 1;
      }
    };
    dia(12.2, false); dia(8.4, false); dia(4.4, true);
    return g;
  },
  calendar: () => {
    const g = blank();
    rect(g, 1, 3, 14, 12, 0.25);
    rect(g, 1, 3, 14, 3, 1);
    rect(g, 1, 3, 14, 12, 0);
    rect(g, 1, 3, 14, 1, 1); rect(g, 1, 14, 14, 1, 1); rect(g, 1, 3, 1, 12, 1); rect(g, 14, 3, 1, 12, 1);
    rect(g, 1, 6, 14, 1, 1);
    rect(g, 4, 1, 1, 3, 1); rect(g, 11, 1, 1, 3, 1);
    for (const y of [8, 11]) for (const x of [4, 7, 10]) rect(g, x, y, 2, 2, 1);
    return g;
  },
  timer: () => {
    const g = blank();
    ring(g, 7.5, 8.5, 5.8, 1);
    rect(g, 6, 0, 3, 2, 1);
    disc(g, 7.5, 8.5, 1.1, 1);
    line(g, 7.5, 8.5, 7.5, 5.5, 1);
    line(g, 7.5, 8.5, 9.8, 10.3, 1);
    shade(g, (x, y) => x > 10 && y < 6, 0.5);
    return g;
  },
  aperture: () => {
    const g = blank();
    ring(g, 7.5, 7.5, 6.5, 1);
    for (let k = 0; k < 6; k++) { const a = (k * Math.PI) / 3 + 0.5; line(g, 7.5 + 2 * Math.cos(a), 7.5 + 2 * Math.sin(a), 7.5 + 6 * Math.cos(a + 0.6), 7.5 + 6 * Math.sin(a + 0.6), 1); }
    disc(g, 7.5, 7.5, 1.6, 0.5);
    return g;
  },
  zoom: () => {
    const g = blank();
    ring(g, 6.5, 6.5, 4.8, 1);
    disc(g, 6.5, 6.5, 3.6, 0.25);
    line(g, 10, 10, 14.5, 14.5, 1);
    rect(g, 4, 6, 5, 1, 1); rect(g, 6, 4, 1, 5, 1);
    return g;
  },
  mountain: () => {
    const g = blank();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const p1 = y >= 3 + Math.abs(x - 5) * 1.05, p2 = y >= 7 + Math.abs(x - 11.5) * 1.1;
      if ((p1 || p2) && y <= 14) g[y][x] = x > (p1 && !p2 ? 5 : 11) ? 0.5 : 1;
    }
    return g;
  },
  // 반원 호(굵게) + 눈금 점 + 바늘 — 셔터 속도 다이얼.
  gauge: () => {
    const g = blank();
    for (let y = 0; y < 12; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 7.5, y - 10.5);
      if (d <= 7.4 && d >= 5.2 && y <= 10) g[y][x] = 1;
    }
    for (const [x, y] of [[7, 1], [8, 1], [2, 4], [13, 4]]) put(g, x, y, 0);
    line(g, 7.5, 10.5, 11, 5.5, 1); line(g, 7.5, 10.5, 10.5, 5.5, 1);
    disc(g, 7.5, 10.5, 1.6, 1);
    rect(g, 1, 13, 14, 2, 0.5);
    return g;
  },
  compass: () => {
    const g = blank();
    ring(g, 7.5, 7.5, 6.5, 1);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - 7.5, dy = y - 7.5;
      if (Math.abs(dx) * 2.4 <= Math.max(0, 5 - Math.abs(dy))) { if (dy < 0) g[y][x] = 1; else if (dy > 0) g[y][x] = 0.5; }
    }
    return g;
  },
  rotate: () => {
    const g = blank();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5), a = (Math.atan2(y - 7.5, x - 7.5) * 180) / Math.PI;
      if (Math.abs(d - 5.8) < 0.8 && !(a > -80 && a < 10)) g[y][x] = 1;
    }
    line(g, 12.5, 2, 13.5, 6, 1); line(g, 13.5, 6, 9.5, 5.5, 1);
    return g;
  },
  refresh: () => {
    const g = blank();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5), a = (Math.atan2(y - 7.5, x - 7.5) * 180) / Math.PI;
      if (Math.abs(d - 5.8) < 0.8 && !(a > -60 && a < 60) && !(a > 120 && a < 240)) g[y][x] = a > 0 ? 1 : 0.5;
    }
    line(g, 12, 3, 12.5, 6.5, 1); line(g, 12.5, 6.5, 9, 5.5, 1);
    line(g, 3, 12, 2.5, 8.5, 1); line(g, 2.5, 8.5, 6, 9.5, 1);
    return g;
  },
  sun: () => {
    const g = blank();
    disc(g, 7.5, 7.5, 3.7, 1);
    shade(g, (x, y) => x + y > 16);
    for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; for (const r of [5.8, 6.8]) put(g, 7.5 + r * Math.cos(a), 7.5 + r * Math.sin(a), 1); }
    return g;
  },
  moon: () => {
    const g = blank();
    disc(g, 7.5, 7.5, 6.2, 1);
    disc(g, 11, 5.5, 5.2, 0);
    shade(g, (x, y) => x + y > 14 && x < 7);
    star4(g, 13, 12, 1);
    return g;
  },
  crescent: () => {
    const g = blank();
    disc(g, 6.5, 8, 6, 1);
    disc(g, 10, 6.5, 5.3, 0);
    star4(g, 12, 4, 2);
    put(g, 13, 12, 1);
    return g;
  },
  milkyway: () => {
    const g = blank();
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.abs(x + y - 15) / Math.SQRT2;
      g[y][x] = d < 1.6 ? 1 : d < 3.2 ? 0.5 : d < 4.8 ? 0.25 : 0;
    }
    for (const [x, y] of [[2, 3], [12, 1], [14, 8], [1, 12], [6, 14], [9, 2]]) put(g, x, y, 1);
    return g;
  },
  planet: () => {
    const g = blank();
    disc(g, 7.5, 7.5, 4.2, 1);
    shade(g, (x, y) => x + y > 15);
    for (let t = 0; t < 360; t += 5) {
      const a = (t * Math.PI) / 180, ex = 7.4 * Math.cos(a), ey = 2.3 * Math.sin(a), r = (-25 * Math.PI) / 180;
      const x = 7.5 + ex * Math.cos(r) - ey * Math.sin(r), y = 7.5 + ex * Math.sin(r) + ey * Math.cos(r);
      // 앞쪽 고리(sin>0)는 행성 위에서 비워 선처럼 보이게, 뒤쪽은 행성에 가려짐
      if (Math.hypot(x - 7.5, y - 7.5) <= 4.9) { if (Math.sin(a) > 0) put(g, x, y, 0); } else put(g, x, y, 1);
    }
    return g;
  },
  stars: () => {
    const g = blank();
    star4(g, 6, 8, 6);
    star4(g, 13, 3, 2);
    star4(g, 12, 13, 2);
    return g;
  },
  // 세로로 늘어진 빛 커튼 3줄(위 밝고 아래로 흐려짐) + 별 + 지평선.
  aurora: () => {
    const g = blank();
    for (const [cx, w, top] of [[3, 3, 5], [8, 4, 2], [13, 3, 4]] as const) {
      for (let x = cx - Math.floor(w / 2); x < cx - Math.floor(w / 2) + w; x++) {
        for (let y = top; y <= 12; y++) { const k = y - top; g[y][x] = k < 3 ? 1 : k < 6 ? 0.5 : 0.25; }
      }
    }
    put(g, 0, 1, 1); put(g, 15, 1, 1); put(g, 5, 0, 1); put(g, 11, 0, 1);
    rect(g, 0, 14, N, 2, 1);
    return g;
  },
  camera: () => {
    const g = blank();
    rect(g, 1, 4, 14, 10, 1); rect(g, 5, 2, 6, 2, 1);
    disc(g, 8, 9, 3.2, 0); disc(g, 8, 9, 1.8, 0.5);
    return g;
  },
  image: () => {
    const g = blank();
    rect(g, 1, 2, 14, 12, 1); rect(g, 3, 4, 10, 8, 0);
    disc(g, 10.5, 6.5, 1.3, 1);
    for (let x = 3; x < 13; x++) { const h = x < 7 ? x - 2 : 12 - x; for (let y = 11 - Math.max(0, h); y <= 11; y++) put(g, x, y, 1); }
    return g;
  },
  shield: () => {
    const g = blank();
    for (let y = 1; y < 15; y++) for (let x = 0; x < N; x++) {
      const half = y < 10 ? 6 : Math.max(0, 6 - (y - 9) * 1.3);
      if (Math.abs(x - 7.5) <= half) g[y][x] = 1;
    }
    for (let y = 3; y < 10; y++) for (let x = 0; x < N; x++) if (Math.abs(x - 7.5) <= 3.5) g[y][x] = 0.5;
    line(g, 6, 7, 7.5, 9, 1); line(g, 7.5, 9, 10, 5.5, 1);
    return g;
  },
  chevronUp: () => {
    const g = blank();
    for (let i = 0; i < 6; i++) { rect(g, 7 - i, 4 + i, 2, 2, 1); rect(g, 7 + i, 4 + i, 2, 2, 1); }
    return g;
  },
  cloud: () => {
    const g = blank();
    disc(g, 5, 9.5, 3.2, 1); disc(g, 9, 7, 4.2, 1); disc(g, 12, 10, 2.8, 1);
    rect(g, 4, 10, 9, 3, 1);
    shade(g, (x, y) => y >= 12);
    return g;
  },
  cloudShadow: () => {
    const g = blank();
    disc(g, 12, 4, 2.6, 1);
    for (const [x, y] of [[12, 0], [15, 4], [9, 4], [14, 1], [10, 1]]) put(g, x, y, 1);
    disc(g, 4.5, 8.5, 2.8, 0); disc(g, 8, 6.5, 3.8, 0); rect(g, 3, 9, 8, 3, 0);
    disc(g, 4.5, 8.5, 2.5, 1); disc(g, 8, 6.5, 3.5, 1); disc(g, 11, 9.5, 2.5, 1); rect(g, 3, 9, 9, 3, 1);
    for (let x = 2; x < 14; x++) { put(g, x, 13, 0.5); if (x % 2) put(g, x, 14, 0.25); }
    return g;
  },
  city: () => {
    const g = blank();
    rect(g, 1, 6, 6, 10, 0.5); rect(g, 8, 2, 6, 14, 0.5);
    for (const y of [8, 10, 12, 14]) for (const x of [2, 4]) put(g, x, y, 1);
    for (const y of [4, 6, 8, 10, 12, 14]) for (const x of [9, 11]) put(g, x, y, 1);
    put(g, 12, 7, 1); put(g, 13, 11, 1); put(g, 6, 9, 1);
    return g;
  },
  building: () => {
    const g = blank();
    rect(g, 3, 1, 10, 15, 1);
    for (const y of [3, 6, 9]) for (const x of [5, 8, 10]) rect(g, x, y, 1, 2, 0);
    rect(g, 7, 12, 3, 4, 0);
    shade(g, (x) => x > 10);
    return g;
  },
  path: () => {
    const g = blank();
    for (let t = 0; t <= 180; t += 15) { const a = (t * Math.PI) / 180; put(g, 7.5 + 6.6 * Math.cos(a), 13 - 10 * Math.sin(a), 1); }
    disc(g, 11, 5, 2, 1);
    rect(g, 0, 14, N, 1, 0.5);
    return g;
  },
  sunrise: () => {
    const g = blank();
    disc(g, 7.5, 11, 4.4, 1);
    rect(g, 0, 12, N, 4, 0);
    rect(g, 0, 11, N, 1, 1);
    for (const [x, y] of [[7, 3], [8, 3], [2, 6], [13, 6], [4, 4], [11, 4]]) put(g, x, y, 1);
    put(g, 7, 13, 1); put(g, 8, 13, 1); put(g, 6, 14, 1); put(g, 9, 14, 1); put(g, 5, 15, 1); put(g, 10, 15, 1);
    return g;
  },
  sunset: () => {
    const g = blank();
    disc(g, 7.5, 11, 4.4, 1);
    rect(g, 0, 12, N, 4, 0);
    rect(g, 0, 11, N, 1, 1);
    for (const [x, y] of [[7, 3], [8, 3], [2, 6], [13, 6], [4, 4], [11, 4]]) put(g, x, y, 1);
    put(g, 5, 13, 1); put(g, 10, 13, 1); put(g, 6, 14, 1); put(g, 9, 14, 1); put(g, 7, 15, 1); put(g, 8, 15, 1);
    return g;
  },
  dim: () => {
    const g = blank();
    disc(g, 7.5, 7.5, 3.2, 0.5);
    ring(g, 7.5, 7.5, 6, 0.5);
    for (let k = 0; k < 4; k++) { const a = (k * Math.PI) / 2; put(g, 7.5 + 6 * Math.cos(a), 7.5 + 6 * Math.sin(a), 1); }
    return g;
  },
  clock: () => {
    const g = blank();
    ring(g, 7.5, 7.5, 6.3, 1);
    line(g, 7.5, 7.5, 7.5, 3, 1); line(g, 7.5, 7.5, 11, 9.5, 1);
    put(g, 7, 7, 1); put(g, 8, 8, 1);
    return g;
  },
  pin: () => {
    const g = blank();
    disc(g, 7.5, 6, 4.6, 1);
    for (let y = 8; y <= 14; y++) { const w = Math.max(0, 4.4 - (y - 8) * 0.7); rect(g, Math.round(7.5 - w), y, Math.round(2 * w) + 1, 1, 1); }
    disc(g, 7.5, 6, 1.7, 0);
    shade(g, (x, y) => x > 9 && y > 6);
    return g;
  },
  wind: () => {
    const g = blank();
    line(g, 1, 4, 9, 4, 1); put(g, 10, 3, 1); put(g, 11, 3, 1); put(g, 12, 4, 1); put(g, 11, 5, 1);
    line(g, 1, 8, 13, 8, 1); put(g, 14, 7, 1); put(g, 15, 8, 0.5);
    line(g, 3, 12, 9, 12, 1); put(g, 10, 11, 1); put(g, 11, 11, 1); put(g, 12, 12, 1); put(g, 11, 13, 1);
    return g;
  },
  code: () => {
    const g = blank();
    line(g, 5, 4, 1, 8, 1); line(g, 1, 8, 5, 12, 1);
    line(g, 10, 4, 14, 8, 1); line(g, 14, 8, 10, 12, 1);
    line(g, 9, 3, 6, 13, 0.5);
    return g;
  },
  bookmark: () => {
    const g = blank();
    rect(g, 3, 1, 10, 14, 1);
    for (let i = 0; i < 4; i++) rect(g, 7 - i, 11 + i, 2 + i * 2, 1, 0);
    shade(g, (x, y) => x >= 9 && y >= 2, 0.5);
    return g;
  },
  bookmarkPlus: () => {
    const g = blank();
    rect(g, 2, 2, 9, 13, 1);
    rect(g, 6, 12, 1, 1, 0); rect(g, 5, 13, 3, 1, 0); rect(g, 4, 14, 5, 1, 0);
    shade(g, (x, y) => x >= 8 && y >= 7, 0.5);
    rect(g, 9, 0, 7, 7, 0);
    rect(g, 10, 3, 5, 1, 1); rect(g, 12, 1, 1, 5, 1);
    return g;
  },
  save: () => {
    const g = blank();
    rect(g, 1, 1, 14, 14, 1);
    put(g, 13, 1, 0); put(g, 14, 1, 0); put(g, 14, 2, 0);
    rect(g, 4, 1, 7, 5, 0); rect(g, 8, 2, 2, 3, 1);
    rect(g, 4, 9, 8, 6, 0); rect(g, 5, 11, 6, 1, 0.5); rect(g, 5, 13, 6, 1, 0.5);
    shade(g, (x, y) => x >= 12 && y >= 4, 0.5);
    return g;
  },
  locate: () => {
    const g = blank();
    ring(g, 7.5, 7.5, 4.8, 1);
    disc(g, 7.5, 7.5, 1.9, 1);
    rect(g, 7, 0, 2, 3, 1); rect(g, 7, 13, 2, 3, 1);
    rect(g, 0, 7, 3, 2, 1); rect(g, 13, 7, 3, 2, 1);
    shade(g, (x, y) => x > 8 && y > 8 && Math.hypot(x - 7.5, y - 7.5) > 3, 0.5);
    return g;
  },
  trash: () => {
    const g = blank();
    rect(g, 6, 1, 4, 1, 1); put(g, 5, 2, 1); put(g, 10, 2, 1);
    rect(g, 2, 3, 12, 2, 1);
    rect(g, 3, 6, 10, 9, 1); put(g, 3, 14, 0); put(g, 12, 14, 0);
    rect(g, 6, 7, 1, 6, 0); rect(g, 9, 7, 1, 6, 0);
    shade(g, (x, y) => x >= 10 && y >= 6, 0.5);
    return g;
  },
  goArrow: () => {
    const g = blank();
    const inTri = (px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
      const s1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
      const s2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
      const s3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
      return !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
    };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (inTri(x, y, 14, 1, 1, 7, 7, 8)) g[y][x] = 1;
      else if (inTri(x, y, 14, 1, 7, 8, 8, 14)) g[y][x] = 0.5;
    }
    line(g, 14, 1, 8, 14, 1);
    return g;
  },
  // 한국어('가'): 굵은 ㄱ + ㅏ 직각 도트 글리프
  langKo: () => {
    const g = blank();
    rect(g, 1, 3, 7, 2, 1); rect(g, 6, 3, 2, 10, 1);
    rect(g, 10, 1, 2, 14, 1); rect(g, 12, 7, 3, 2, 1);
    shade(g, (x, y) => x === 7 && y >= 9, 0.5);
    return g;
  },
  // English('A'): 굵은 직각 도트 A
  langEn: () => {
    const g = blank();
    rect(g, 4, 2, 8, 2, 1); rect(g, 2, 4, 2, 10, 1); rect(g, 12, 4, 2, 10, 1);
    rect(g, 2, 8, 12, 2, 1);
    shade(g, (x, y) => x >= 12 && y >= 10, 0.5);
    return g;
  },
  // 日本語('日'): 굵은 직각 도트 日
  langJa: () => {
    const g = blank();
    rect(g, 3, 2, 10, 2, 1); rect(g, 3, 7, 10, 2, 1); rect(g, 3, 12, 10, 2, 1);
    rect(g, 3, 2, 2, 12, 1); rect(g, 11, 2, 2, 12, 1);
    shade(g, (x, y) => x >= 11 && y >= 9, 0.5);
    return g;
  },
  // 시스템(자동 테마): 반쪽 밝음·반쪽 디더 어둠 화면 프레임
  device: () => {
    const g = blank();
    rect(g, 2, 1, 12, 14, 1); rect(g, 4, 3, 8, 9, 0);
    for (let y = 3; y < 12; y++) for (let x = 4; x < 12; x++) if (x + y >= 15) g[y][x] = 0.5;
    rect(g, 7, 13, 2, 1, 0);
    return g;
  },
  // 도트 화질: 3×3 픽셀 블록 격자
  pixelGrid: () => {
    const g = blank();
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      rect(g, 1 + c * 5, 1 + r * 5, 4, 4, (r + c) % 2 === 0 ? 1 : 0.5);
    }
    return g;
  },
};

const cellCache = new Map<PixelKind, string>();
/** 칸 값 → 그릴 칸. 0.5 는 바둑판, 0.25 는 두 칸 간격 점. */
function pixelPath(kind: PixelKind): string {
  const hit = cellCache.get(kind);
  if (hit !== undefined) return hit;
  const g = BUILD[kind]();
  let d = '';
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = g[y][x];
    const on = v >= 1 || (v >= 0.5 && (x + y) % 2 === 0) || (v >= 0.25 && x % 2 === 0 && y % 2 === 0);
    if (on) d += `M${x} ${y}h1.04v1.04h-1.04z`;
  }
  cellCache.set(kind, d);
  return d;
}

/** 아이콘 컴포넌트 → 도트 룩 아이콘 종류(뜻이 같은 것끼리). 모르는 아이콘은 undefined(타일이 기존 아이콘으로 대체). */
const BY_ICON = new Map<unknown, PixelKind>([
  [Sun, 'sun'], [Moon, 'moon'], [MoonStar, 'crescent'], [Milestone, 'milkyway'], [Star, 'planet'], [Sparkles, 'stars'],
  [Cloud, 'cloud'], [CloudSun, 'cloudShadow'], [Building2, 'city'], [Building, 'building'], [Navigation, 'path'],
  [Sunrise, 'sunrise'], [Sunset, 'sunset'], [SunDim, 'dim'], [Clock, 'clock'], [MapPin, 'pin'], [Wind, 'wind'], [Code2, 'code'],
  [Settings, 'gear'], [SlidersHorizontal, 'sliders'], [Sliders, 'sliders'], [Layers, 'layers'], [Calendar, 'calendar'], [CalendarDays, 'calendar'],
  [Timer, 'timer'], [Aperture, 'aperture'], [ZoomIn, 'zoom'], [Mountain, 'mountain'], [Gauge, 'gauge'], [Compass, 'compass'],
  [RotateCw, 'rotate'], [RotateCcw, 'rotate'], [RefreshCw, 'refresh'],
  [Bookmark, 'bookmark'], [BookmarkPlus, 'bookmarkPlus'], [Save, 'save'], [LocateFixed, 'locate'], [Trash2, 'trash'], [Camera, 'camera'], [Image, 'image'], [Shield, 'shield'], [ChevronUp, 'chevronUp'],
]);
export const pixelKindFor = (Icon: unknown): PixelKind | undefined => BY_ICON.get(Icon);

export const PixelIcon: React.FC<{ kind: PixelKind; size: number; color: string }> = ({ kind, size, color }) => (
  <Svg width={size} height={size} viewBox={`0 0 ${N} ${N}`}>
    <Path d={pixelPath(kind)} fill={color} />
  </Svg>
);

/** 도트 룩 아이콘이 있으면 그걸, 없으면 원래 아이콘을 그대로 그립니다(버튼 아이콘을 한 줄로 바꿔 끼우기 위함). */
export const DotIcon: React.FC<{ Icon: any; size: number; color: string; strokeWidth?: number }> = ({ Icon, size, color, strokeWidth }) => {
  const kind = pixelKindFor(Icon);
  return kind ? <PixelIcon kind={kind} size={size} color={color} /> : <Icon size={size} color={color} strokeWidth={strokeWidth} />;
};
