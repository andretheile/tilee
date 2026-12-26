// Whether something is wrong with a tile of the person's own, as its one mark says.

import type { BoardResponse } from '../../server/index.ts';
import { parseWidgetRef, type Problem } from '../../shared/index.ts';
import type { Task } from '../tasks.ts';
import { lastRefresh, refreshTrouble } from './refresh.tsx';

/** Problems that belong to one widget's directory. */
export function problemsFor(problems: readonly Problem[], name: string): Problem[] {
  const dir = `widgets/${name}`;
  return problems.filter((p) => p.file === dir || p.file.startsWith(`${dir}/`));
}

/**
 * Its frame stopped or threw (`troubled`), its refresh has a strip, its routine failed, or a file of it has
 * a problem. The cover of a folder carries the mark when any of its tiles has it. `asks`: the tile's
 * strip is in view and asks for the key its script misses, so the mark leaves that out.
 */
export function tileWrong(board: BoardResponse, name: string, tasks: readonly Task[], troubled: boolean, asks = false): boolean {
  if (parseWidgetRef(name)) return false;
  const info = board.widgets[name];
  // One that cannot be shown: a file of it is broken (a tile that is not there at all has no problem).
  if (!info) return problemsFor(board.problems, name).length > 0;
  return troubled || (!asks && refreshTrouble(info, board, lastRefresh(tasks, name))) || info.routine?.lastRun?.ok === false || problemsFor(board.problems, name).length > 0;
}
