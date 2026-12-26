// What the person asked their workspace to do with a tile or with the whole board: to run a tile's refresh now, or to put
// it back as it was. Each stands here from the press until it is put away, with how it went.

import { held } from '../parts/held.ts';
import { ask, outcomeOf } from '../server/index.ts';
import type { Said } from '../shared/index.ts';

export interface Task {
  id: string;
  type: 'restore' | 'refresh';
  /** The tile; none for the whole board. */
  widget?: string;
  /** The version to go back to. */
  sha?: string;
  status: 'pending' | 'ok' | 'failed';
  message: string;
  messageSaid?: Said | null;
}

export const tasks = held<readonly Task[]>([]);

/** One for each kind and tile: a new one takes the place of the one before. */
function add(task: Task): void {
  tasks.set([...tasks.get().filter((one) => one.type !== task.type || one.widget !== task.widget), task]);
}

async function follow(task: Omit<Task, 'status' | 'message'>): Promise<string> {
  add({ ...task, status: 'pending', message: '' });
  void outcomeOf(task.id).then((outcome) => {
    if (!outcome) return putAway(task.id);
    const { ok, message, messageSaid } = outcome;
    tasks.set(tasks.get().map((one) => (one.id === task.id ? { ...one, status: ok ? 'ok' : 'failed', message, messageSaid: messageSaid ?? null } : one)));
  });
  return task.id;
}

/** Puts the whole board back as it was in `sha`. Resolves with the task's id once the hub took it on. */
export async function restoreBoard(sha: string): Promise<string> {
  const { trigger } = await ask('POST /api/history/restore', { body: { sha } });
  return follow({ id: trigger, type: 'restore', sha });
}

/** The same for one tile, as it was in one of its own versions; for a removed one the version that removed it ("Bring back"). */
export async function restoreTile(tile: string, sha: string): Promise<string> {
  const { trigger } = await ask('POST /api/widgets/{tile}/history/restore', { tile, body: { sha } });
  return follow({ id: trigger, type: 'restore', widget: tile, sha });
}

/** Runs a tile's refresh now. */
export async function refreshTile(tile: string): Promise<string> {
  const { trigger } = await ask('POST /api/workspace/refresh/{tile}', { tile, query: {} });
  return follow({ id: trigger, type: 'refresh', widget: tile });
}

/** The hub did not take a refresh (while the workspace is away, for example): it is shown like one that failed. */
export const refreshRefused = (tile: string, message: string): void => add({ id: `refused-${Date.now()}`, type: 'refresh', widget: tile, status: 'failed', message });

/** It is over, and the person has seen how it went. */
export function putAway(id: string): void {
  tasks.set(tasks.get().filter((one) => one.id !== id));
}
