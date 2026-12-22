/**
 * volBakeBackend.ts — 플랫폼 백엔드 진입점 (TypeScript / Node 폴백).
 *
 * Metro/Expo 번들러는 플랫폼에 따라 자동으로 아래 파일을 선택합니다:
 * - 웹: `volBakeBackend.web.ts`
 * - iOS/Android: `volBakeBackend.native.ts`
 */
import { IS_WEB_RUNTIME } from './engineProfile';
import { nativeVolBakeBackend } from './volBakeBackend.native';
import { webVolBakeBackend } from './volBakeBackend.web';
import type { VolBakeBackend } from './volBakeBackend.types';

export type {
  PrecompileStepResult,
  VolBakeBackend,
  VolDiagState,
  VolPassTarget,
  VolPipelineInput,
  VolPipelineResult,
} from './volBakeBackend.types';

export const volBakeBackend: VolBakeBackend = IS_WEB_RUNTIME ? webVolBakeBackend : nativeVolBakeBackend;
