// A tile's own reader of a file: `intake` in its widget.json, a script in the tile's folder that turns one
// kind of file into the tile's new contents, without AI.
//
//   "intake": { "command": "./intake.py", "files": ["xls", "xlsx"] }
//
// The script gets one JSON object on its standard input,
//   { "file": "<the file's path>", "name": "<its name>", "data": <the tile's contents now, or null> }
// and prints one on its standard output: the whole new contents and what it was not sure of,
//   { "data": …, "unsure": ["FB", "K2"] }
// or one sentence saying why this is no file it knows:
//   { "refuse": "This is no duty roster: there is no line with the days of a month." }
//
// What it prints comes from a stranger's file. Nothing of it is written into the tile: the hub compares
// it with the tile's contents and proposes it, and only the person's press takes it over. The hub, the
// runner and the page read widget.json and the answer with this file, so that they agree on both.

import { codePoints, CONTROL_OR_INVISIBLE } from './text.ts';

/** At most this many kinds of file per tile. */
export const INTAKE_FILES_MAX = 10;
/** The end of a file's name, without the dot, in small letters. */
export const INTAKE_ENDING = /^[a-z0-9]{1,8}$/;
const COMMAND_MAX = 500;
/** How long the script may run, and how much it may print. */
export const INTAKE_SECONDS = 60;
export const INTAKE_OUT_BYTES = 1024 * 1024;
/** At most this many things it was not sure of are told of one by one, each cut to a length; the rest are counted. */
export const UNSURE_NAMED_MAX = 50;
const UNSURE_CHARS = 40;
/** The sentence of a script that does not know the file, at most. */
const REFUSE_CHARS = 240;

export interface Intake {
  command: string;
  /** The ends of the names of the files it reads, each once. */
  files: string[];
}

/** What a reader was not sure of: the first of them by name, and how many there are. */
export interface Unsure {
  names: string[];
  count: number;
}

/**
 * Why a file was not read, for the page to say in the person's words: the workspace has no fenced place
 * for a reader (`fence`), the file is not there or cannot be (`file`), the script ran too long (`time`),
 * printed too much (`size`), or failed or printed no answer (`script`), too many files wait (`busy`), the
 * tile changed all the while (`changed`), or nothing came back at all (`away`).
 */
export const INTAKE_FAILURES = ['fence', 'file', 'time', 'size', 'script', 'busy', 'changed', 'away'] as const;
export type IntakeFailure = (typeof INTAKE_FAILURES)[number];

export type IntakeAnswer = { data: unknown; unsure: Unsure | null } | { refuse: string } | { problem: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `intake` of a widget.json, checked; or what is wrong with it. */
export function readIntake(raw: unknown): { intake: Intake } | { problem: string } {
  const shape = '"intake" must be { "command": "./intake.py", "files": ["xlsx"] }, the script that reads a file for this tile and the kinds of file it knows';
  if (!isObject(raw)) return { problem: shape };
  const extra = Object.keys(raw).find((key) => key !== 'command' && key !== 'files' && !key.startsWith('$'));
  if (extra !== undefined) return { problem: `${shape}; it has "${line(extra, UNSURE_CHARS)}", which it does not take` };
  const { command, files } = raw;
  if (typeof command !== 'string' || command.trim() === '' || command.length > COMMAND_MAX) return { problem: `"intake.command" must be a script in the tile's folder, such as "./intake.py"` };
  if (!Array.isArray(files) || files.length < 1 || files.length > INTAKE_FILES_MAX || !files.every((f): f is string => typeof f === 'string' && INTAKE_ENDING.test(f))) {
    return { problem: `"intake.files" must be 1 to ${INTAKE_FILES_MAX} ends of file names in small letters and without the dot, such as ["xls", "xlsx"]` };
  }
  return { intake: { command: command.trim(), files: [...new Set(files)] } };
}

/** Whether a file of this name is of a kind the reader knows. */
export function intakeTakes(intake: Pick<Intake, 'files'>, name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && intake.files.includes(name.slice(dot + 1).toLowerCase());
}

const NOT_SHOWN = new RegExp(`(?:${CONTROL_OR_INVISIBLE.source}|[\\s\\u061c\\u2066-\\u2069\\ufeff\\p{Cs}])+`, 'gu');

/** One line without characters that do not show, cut to `max` characters, the "…" of a cut one included. */
function line(text: string, max: number): string {
  // Cut roughly first: what a script prints may be long.
  const plain = text.slice(0, max * 8).replace(NOT_SHOWN, ' ').trim();
  return codePoints(plain) <= max ? plain : `${[...plain].slice(0, max - 1).join('').trimEnd()}…`;
}

/** What a reader was not sure of, each thing once; null for nothing. */
export function readUnsure(raw: unknown): { unsure: Unsure | null } | { problem: string } {
  if (raw === undefined || raw === null) return { unsure: null };
  if (!Array.isArray(raw) || !raw.every((one) => typeof one === 'string' || typeof one === 'number')) {
    return { problem: '"unsure" must be a list of short texts, what the script did not know, such as ["FB", "K2"]' };
  }
  const names = new Set<string>();
  for (const one of raw) {
    const name = line(String(one), UNSURE_CHARS);
    if (name !== '') names.add(name);
  }
  return { unsure: names.size === 0 ? null : { names: [...names].slice(0, UNSURE_NAMED_MAX), count: names.size } };
}

/** The sentence of a script that does not know the file, as it is shown; '' when it is none. */
export const refusalLine = (raw: unknown): string => (typeof raw === 'string' ? line(raw, REFUSE_CHARS) : '');

/** What a reader printed, read; or what is wrong with it. */
export function readIntakeAnswer(text: string): IntakeAnswer {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: text.trim() === '' ? 'the script printed nothing' : 'what the script printed is not one JSON object' };
  }
  if (!isObject(raw)) return { problem: 'what the script printed is not one JSON object' };
  const { data, unsure, refuse, ...others } = raw;
  const extra = Object.keys(others)[0];
  if (extra !== undefined) return { problem: `the script printed "${line(extra, UNSURE_CHARS)}", which an answer does not have (it has "data" and "unsure", or "refuse")` };
  if (refuse !== undefined) {
    const said = refusalLine(refuse);
    if (said === '' || data !== undefined || unsure !== undefined) return { problem: '"refuse" must be one sentence saying why this is no file the script knows, and nothing beside it' };
    return { refuse: said };
  }
  if (data === undefined) return { problem: 'the script printed no "data", the whole new contents of the tile' };
  const read = readUnsure(unsure);
  return 'problem' in read ? read : { data, unsure: read.unsure };
}
