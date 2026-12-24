// A script that a person puts on their board themselves, without an AI: they write what it does and how
// often it runs, and its tile shows what it printed. It is a tile like any other (`"kind": "script"`),
// so its script is the tile's `refresh`: the workspace runs it on its schedule, as the same user and
// with the same secrets, limits and notices as every refresh script. This says what the person may
// write, once, for the page's form, the hub and the runner, and how it lies in the tile's folder.

import { MAX_SECRETS, secretNameFault } from './secret-names.ts';

/** The languages, each with the file its script is in and the line that names what runs it. */
const LANGUAGES = {
  python: { file: 'refresh.py', runs: '#!/usr/bin/env python3' },
  javascript: { file: 'refresh.mjs', runs: '#!/usr/bin/env node' },
  shell: { file: 'refresh.sh', runs: '#!/usr/bin/env bash' },
} as const;
export type ScriptLanguage = keyof typeof LANGUAGES;
export const SCRIPT_LANGUAGES = Object.keys(LANGUAGES) as readonly ScriptLanguage[];

/** How often a script may run. */
export const SCRIPT_TIMES = ['5m', '15m', '1h', '6h', '1d', '7d'] as const;

export const SCRIPT_TITLE_MAX = 60;
/** At most this many characters of a script. */
export const SCRIPT_CODE_MAX = 64 * 1024;
/** At most this many characters of what a run printed are kept: the end of it. */
export const SCRIPT_OUTPUT_MAX = 4000;

export interface TileScript {
  title: string;
  language: ScriptLanguage;
  code: string;
  /** One of SCRIPT_TIMES, or what the tile's widget.json says where somebody else wrote it. */
  every: string;
  /** It also runs while nobody looks at the board, waking a sleeping workspace for it. */
  whileAsleep: boolean;
  /** The names of the secrets it gets. */
  secrets: string[];
}

/** What is wrong with a script somebody wrote. */
export type ScriptFault = 'title' | 'language' | 'code' | 'code_long' | 'every' | 'secrets';

const EVERY = /^[1-9]\d{0,5}[mhd]$/;
const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` as a script, or the first thing that is wrong with it. */
export function readTileScript(value: unknown): { script: TileScript } | { fault: ScriptFault } {
  const v = isObj(value) ? value : {};
  // One line, without the characters that nobody sees.
  const title = typeof v.title === 'string' ? v.title.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
  if (title === '' || [...title].length > SCRIPT_TITLE_MAX) return { fault: 'title' };
  if (typeof v.language !== 'string' || !Object.hasOwn(LANGUAGES, v.language)) return { fault: 'language' };
  if (typeof v.code !== 'string' || v.code.trim() === '' || v.code.includes('\0')) return { fault: 'code' };
  if (v.code.length > SCRIPT_CODE_MAX) return { fault: 'code_long' };
  if (typeof v.every !== 'string' || !EVERY.test(v.every)) return { fault: 'every' };
  const secrets = v.secrets ?? [];
  if (!Array.isArray(secrets) || secrets.length > MAX_SECRETS || secrets.some((name) => secretNameFault(name) !== null)) return { fault: 'secrets' };
  return {
    script: { title, language: v.language as ScriptLanguage, code: v.code, every: v.every, whileAsleep: v.whileAsleep === true, secrets: [...new Set(secrets as string[])] },
  };
}

/** The files of a script's tile. `manifest` is the widget.json it has already: what the person's form does not say stays as it is. */
export function scriptFiles(script: TileScript, manifest: Readonly<Record<string, unknown>> = { version: 1, kind: 'script', size: SCRIPT_SIZE }): { path: string; content: string }[] {
  const { file, runs } = LANGUAGES[script.language];
  // The page's line ends are a browser's; an interpreter's first line may not end with a carriage return.
  const code = script.code.replace(/\r\n?/g, '\n').replace(/\n*$/, '\n');
  const before = isObj(manifest.refresh) ? manifest.refresh : {};
  const refresh: Record<string, unknown> = { ...before, command: `./${file}`, every: script.every, whileAsleep: script.whileAsleep, secrets: script.secrets };
  if (!script.whileAsleep) delete refresh.whileAsleep;
  if (script.secrets.length === 0) delete refresh.secrets;
  return [
    { path: 'widget.json', content: `${JSON.stringify({ ...manifest, title: script.title, refresh }, null, 2)}\n` },
    { path: file, content: code.startsWith('#!') ? code : `${runs}\n${code}` },
  ];
}

/** The script of a tile's folder, given its files; null when they are none of a script's tile in this form. */
export function scriptOf(files: ReadonlyMap<string, string>): TileScript | null {
  let manifest: unknown;
  try {
    manifest = JSON.parse(files.get('widget.json') ?? '');
  } catch {
    return null;
  }
  if (!isObj(manifest) || manifest.kind !== 'script' || !isObj(manifest.refresh)) return null;
  const { command, every, whileAsleep, secrets } = manifest.refresh;
  const language = SCRIPT_LANGUAGES.find((each) => command === `./${LANGUAGES[each].file}`);
  if (language === undefined) return null;
  const { file, runs } = LANGUAGES[language];
  const text = files.get(file) ?? '';
  const code = text.startsWith(`${runs}\n`) ? text.slice(runs.length + 1) : text;
  const read = readTileScript({ title: manifest.title, language, code, every, whileAsleep, secrets });
  return 'script' in read ? read.script : null;
}

/** What the page shows of a tile's script to change it: the script, and the hash of the files it is from (taken.ts, takenHash). */
export interface ShownScript {
  script: TileScript;
  base: string;
}

/** A shown script as it comes from elsewhere (the runner's answer), checked; null when it is none. */
export function shownScriptOf(raw: unknown): ShownScript | null {
  if (!isObj(raw) || typeof raw.base !== 'string' || !/^[0-9a-f]{64}$/.test(raw.base)) return null;
  const read = readTileScript(raw.script);
  return 'script' in read ? { script: read.script, base: raw.base } : null;
}

/** The size of a new script's tile. */
export const SCRIPT_SIZE = { w: 4, h: 3 } as const;
