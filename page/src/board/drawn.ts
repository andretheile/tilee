import { useHeld } from '../parts/held.ts';
import { openSettings } from '../parts/settings-window.ts';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { tasks, troubles, type Task, type TileTrouble } from '../tile/index.ts';

/** What the tiles and the folders of the board are drawn with, wherever they stand. */
export interface Drawn {
  board: BoardResponse;
  tokens: ThemeTokens;
  /** What the workspace was asked to do with a tile, and what went wrong in the tiles' pages: for the marks of folders' covers. */
  tasks: readonly Task[];
  trouble: Readonly<Record<string, TileTrouble>>;
  /** A tile's title, or the name it has on the board. */
  titleOf: (tile: string) => string;
  /** Opens the settings at Secrets, where the board has settings. */
  onSecrets?: () => void;
  /** Opens them at Projects, or at a project's card. */
  onProjects?: (project?: string) => void;
}

export const tileProps = ({ board, tokens, onSecrets, onProjects }: Drawn, name: string) => ({ name, board, tokens, onSecrets, onProjects });

const openSecrets = () => openSettings('secrets');
/** At a project's card, from a tile's menu ("Settings of the project"). */
const openProjects = (project?: string) => openSettings('projects', project ? { project } : null);

export function useDrawn({ board, tokens, titleOf, server }: Pick<Drawn, 'board' | 'tokens' | 'titleOf'> & { server: boolean }): Drawn {
  return { board, tokens, titleOf, tasks: useHeld(tasks), trouble: useHeld(troubles), onSecrets: server ? openSecrets : undefined, onProjects: server ? openProjects : undefined };
}
