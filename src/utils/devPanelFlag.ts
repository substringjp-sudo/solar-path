/**
 * 개발 패널(길게 누르기로 여는 DevTuningPanel)을 쓸 수 있는지.
 * 개발 빌드는 늘 켜짐. 릴리스 빌드는 기본 꺼짐이고, 기기에서 성능 기록 · 실험 칩을 봐야 할 때만
 * `EXPO_PUBLIC_DEV_PANEL=1 ./build-and-install.sh` 로 빌드해 켭니다(테스터 배포본에는 넣지 않음).
 */
export const DEV_PANEL_ENABLED: boolean = __DEV__ || (typeof process !== 'undefined' && process.env.EXPO_PUBLIC_DEV_PANEL === '1');
