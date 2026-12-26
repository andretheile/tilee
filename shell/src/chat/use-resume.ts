import { useState } from 'react';
import { resumeAgent } from '../agents/index.ts';
import type { AgentName } from '../server/index.ts';
import type { Asking } from './use-asking.ts';

/** Ending the pause of the AI that answers. */
export interface Resume {
  run: () => void;
  busy: boolean;
}

export function useResume(active: AgentName | null, { attempt }: Asking): Resume {
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    if (!active) return;
    setBusy(true);
    await attempt(() => resumeAgent(active));
    setBusy(false);
  };
  return { busy, run: () => void resume() };
}
