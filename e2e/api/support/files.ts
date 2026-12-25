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

/** What is wrong with a `theme.json`. */
export const themeProblems = (theme: unknown): Problem[] => asked<{ problems: Problem[] }>({ theme: { text: JSON.stringify(theme) } }).problems.map(told);

/** What is wrong with a tile's playbook, and in which line unless it is the whole file. */
export const playbookProblems = (text: string): { line: number | null; message: string }[] => asked<{ problems: { line: number | null; message: string }[] }>({ playbook: { text } }).problems;

/** A file of a tile: its name in the tile's folder, and its text. */
export interface TileFile {
  path: string;
  content: string;
}

/** What an update compares of a tile: the hash of its files and of each part, and the names in them. */
export interface TileFacts {
  hash: string;
  page: string | null;
  scripts: Record<string, string>;
  secrets: string[];
  hosts: string[];
  project: string | null;
  dataVersion: number;
}

/** What a workspace says of a tile with these files, once somebody looks for an update of it. */
export const tileFacts = (files: readonly TileFile[]): TileFacts => asked({ tile: { files } });

/** The hash of a taken tile's files, which its widget.json says beside where it is from. */
export const takenHash = (files: readonly TileFile[]): string => tileFacts(files).hash;

/** What is wrong with a `board.json` on an account that has these tiles. */
export function boardProblems(board: unknown, tiles: readonly string[]): Problem[] {
  return asked<{ problems: Problem[] }>({ board: { text: JSON.stringify(board), tiles } }).problems.map(told);
}
