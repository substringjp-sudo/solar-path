/**
 * layers.ts — 화면 겹침 순서(z) 한 곳. 규칙은 docs/wiki/ui-policy.md 「1. 겹침 규칙」.
 * 새 오버레이는 숫자를 직접 쓰지 말고 여기서 고른다(기존 코드는 손댈 때 옮긴다).
 *
 * 아래에서 위로: 세계(3D) → HUD(라벨 · 나침반 띠 · 조이스틱) → 독(아래 막대) → 시트 → 대화 → 알림.
 * 위 층이 아래 층을 덮을 때는 **불투명 면**(`GlassSurface solid`)이어야 뒤 글자가 비치지 않는다.
 */
export const LAYER = {
  world: 0,
  hud: 20,
  /** HUD 안에서의 상대 순서는 `hud + n`(0~9). */
  hudFloating: 28,
  dock: 40,
  /** 상단 헤더(위치 · 방위 · 설정) — 시트보다 아래, 독보다 위. */
  header: 600,
  sheet: 700,
  dialog: 800,
  toast: 900,
  /** 앱 시작 마지막 프레임 덮개. */
  startup: 9999,
} as const;

/** 면 종류별 불투명도 하한. 이 아래로 내리지 않는다. */
export const SURFACE = {
  /** 하늘 위 칩 · 단추 · 헤더: 뒤가 보여도 되는 유리(글자 대비는 glassTokens 가 보증). */
  glass: 'translucent',
  /** 시트 · 대화 · 펼친 독 · 스크롤 본문 위에 뜨는 막대: 반드시 불투명. */
  sheet: 'opaque',
} as const;
