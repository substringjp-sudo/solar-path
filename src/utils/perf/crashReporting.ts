/**
 * Sentry 크래시 리포팅 래퍼.
 *
 * - `EXPO_PUBLIC_SENTRY_DSN` 환경변수가 설정된 릴리즈 빌드(`!__DEV__`)에서만 초기화됩니다.
 * - 패키지가 아직 설치되지 않았거나 Node 테스트 환경에서도 안전하게 no-op으로 동작합니다.
 * - 설치 명령: `pnpm add @sentry/react-native@~7.2.0`
 */

interface SentryLike {
  init: (options: {
    dsn: string;
    tracesSampleRate?: number;
    enableAutoSessionTracking?: boolean;
    environment?: string;
  }) => void;
  captureException: (error: unknown, context?: { extra?: Record<string, unknown> }) => void;
  wrap: <T>(component: T) => T;
}

let sentryClient: SentryLike | null = null;
let initialized = false;

function loadSentry(): SentryLike | null {
  if (sentryClient) return sentryClient;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@sentry/react-native') as Partial<SentryLike> | undefined;
    if (mod && typeof mod.init === 'function' && typeof mod.captureException === 'function') {
      sentryClient = mod as SentryLike;
      return sentryClient;
    }
  } catch {
    // 패키지 미설치 또는 번들 미포함 환경에서는 무시
  }
  return null;
}

export function initCrashReporting(): boolean {
  if (initialized) return sentryClient !== null;
  initialized = true;

  const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN?.trim();
  if (isDev || !dsn) return false;

  const client = loadSentry();
  if (!client) return false;

  try {
    client.init({
      dsn,
      tracesSampleRate: 0.1,
      enableAutoSessionTracking: true,
      environment: 'production',
    });
    return true;
  } catch {
    return false;
  }
}

export function captureException(error: unknown, extra?: Record<string, unknown>): void {
  const client = sentryClient;
  if (!client) return;
  try {
    client.captureException(error, extra ? { extra } : undefined);
  } catch {
    // 리포팅 실패가 앱을 죽이지 않도록 방어
  }
}

export function wrapWithCrashReporting<T>(Component: T): T {
  const client = sentryClient;
  if (!client || typeof client.wrap !== 'function') return Component;
  try {
    return client.wrap(Component);
  } catch {
    return Component;
  }
}
