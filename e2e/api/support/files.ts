// What a hub makes of a tile's or a board's files, asked without a hub (crates/trial/src/question.rs): for the tests of
// what has to agree with it and is not part of it.

import { execFileSync } from 'node:child_process';
import type { Problem, WidgetManifest } from '../../../shell/src/shared/types.ts';
import { built } from './trial.ts';

const asked = <T>(question: Record<string, unknown>): T =>
  JSON.parse(execFileSync(built('tilee-trial'), { input: JSON.stringify(question), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })) as T;

const told = ({ level, file, message }: Problem): Problem => ({ level, file, message });

/** How a `widget.json` is read: null when the tile cannot be shown. */
export function readManifest(manifest: unknown, file: string): { manifest: WidgetManifest | null; problems: Problem[] } {
  const read = asked<{ manifest: WidgetManifest | null; problems: Problem[] }>({ manifest: { file, text: JSON.stringify(manifest) } });
  return { manifest: read.manifest, problems: read.problems.map(told) };
}

/** What is wrong with a `board.json` on an account that has these tiles. */
export function boardProblems(board: unknown, tiles: readonly string[]): Problem[] {
  return asked<{ problems: Problem[] }>({ board: { text: JSON.stringify(board), tiles } }).problems.map(told);
}

/** A tile as somebody looks at it. */
export interface Shown {
  boardOrigin: string;
  tilesOrigin: string;
  name: string;
  page: string;
  language?: string;
  theme: unknown;
  /** The CSS of the look that the board is drawn in. */
  look?: string;
  /** The addresses of the pictures kept for the tile. */
  pictures: Record<string, string>;
}

/** The document that shows a tile in its frame, and the headers a hub sends with it. */
export const documentOf = (tile: Shown): { document: string; headers: Record<string, string> } => asked({ document: tile });
