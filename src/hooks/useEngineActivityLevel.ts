import { useEffect, useState } from 'react';
import {
  getEngineActivityLevel,
  subscribeEngineActivity,
  type EngineLoadLevel,
} from '../utils/perf/engineActivity';

export type { EngineLoadLevel };

export function useEngineActivityLevel(): EngineLoadLevel {
  const [level, setLevel] = useState<EngineLoadLevel>(() => getEngineActivityLevel());
  useEffect(() => subscribeEngineActivity(setLevel), []);
  return level;
}
