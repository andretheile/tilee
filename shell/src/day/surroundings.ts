// What the day looks at that other areas have: whose board it is, which AI does the runs and with how much internet, and
// on which tiles. The page gives it (page/day.tsx) as long as those areas' answers have no types from the hub;
// then the day asks for them itself, as for its own.

import { createContext, useContext } from 'react';
import type { Agents } from '../server/index.ts';
import type { AgentName, InternetLevel, WorkspaceStatus } from '../shared/index.ts';

export interface Surroundings {
  /** What the server is called here. */
  appName: string;
  /** The person's account; null on a hub without accounts, which has no notices and no channels. */
  account: string | null;
  /** The board lives on the hub: the person has no AI yet. */
  onHub: boolean;
  workspace: WorkspaceStatus | null;
  agents: Agents | null;
  chooseAgent: (agent: AgentName) => Promise<void>;
  /** The person's level of internet for routines, which one without its own follows. */
  level: InternetLevel | null;
  /** The person's own tiles, by their titles. */
  tiles: readonly { name: string; title: string }[];
  /** Who sees a tile of theirs, in a sentence. */
  audienceOf: (tile: string) => string;
  /** Hands a text to the assistant's chat, as the person's. */
  askAssistant: (text: string) => void;
  loadAgents: () => void;
  loadLevel: () => void;
}

const Around = createContext<Surroundings | null>(null);

export const SurroundingsProvider = Around.Provider;

export function useSurroundings(): Surroundings {
  const around = useContext(Around);
  // i18n-ignore: for whoever puts the page together
  if (!around) throw new Error('The page gives the day its surroundings (page/day.tsx).');
  return around;
}
