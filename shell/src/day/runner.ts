// Which AI does the runs of the person's routines, and with how much internet.

import { agents, models } from '../agents/index.ts';
import { useKept, type Agents } from '../server/index.ts';
import type { InternetLevel } from '../shared/index.ts';

export interface Runner {
  /** The person's AIs, with the one that does the runs; null until they are known. */
  agents: Agents | null;
  /** The person's level of internet for routines, which one without its own follows; null until it is known. */
  level: InternetLevel | null;
}

/** What is known of it now. It loads nothing. */
export function useRunner(): Runner {
  return { agents: useKept(agents).value, level: useKept(models).value?.internet.routine ?? null };
}
