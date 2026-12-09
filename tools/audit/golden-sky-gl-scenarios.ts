export interface Scenario { name: string; store?: Record<string, any>; props?: Record<string, any>; settleMs?: number; offline?: boolean; steps?: ((host: HTMLElement) => Promise<void> | void)[] }
const H = { isCacheHydrated: true };
const at = (iso: string) => new Date(iso);
const scenarios: Scenario[] = [
  { name: 'gl-evening', store: H, settleMs: 150 },
  { name: 'gl-night', store: H, props: { currentTime: at('2026-06-21T15:00:00Z') }, settleMs: 150 },
  { name: 'gl-dawn', store: H, props: { currentTime: at('2026-06-20T19:50:00Z') }, settleMs: 150 },
  { name: 'gl-noon-expert', store: { ...H, expertMode: true }, props: { currentTime: at('2026-06-21T03:00:00Z') }, settleMs: 150 },
  { name: 'gl-lowGraphics', store: { ...H, graphicsQuality: 'low' }, settleMs: 150 },
  { name: 'gl-offline', store: H, offline: true, settleMs: 150 },
];
export default scenarios;
