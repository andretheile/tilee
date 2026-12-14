// What a taken tile is, as the hub and the runner both reckon it: the hash of its taken files, and
// what an update of it changes. One text that the hub and the runner both import (@tilee/rules);
// it imports nothing but Node's own hash.
//
// A take writes the page, widget.json and the scripts widget.json names (TAKE_FILE), and widget.json
// carries `from`: where the tile came from, which version, and the hash of the files as they were
// taken. The hash is over those files with `from` left out of widget.json (it cannot hold its own
// hash), so "changed since it was taken" is the same hash made again from the folder now. Other files
// of the folder are the person's and count for nothing here.
//
// Nothing here runs or shows what a file holds: the facts are hashes, names and numbers.

import { createHash } from 'node:crypto';
import { TAKE_FILE } from './board-rules.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A secret's name, as the hub and the runner accept one. */
const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/** A taken file: its name in the tile's folder and its text. */
export interface TakenFile {
  path: string;
  content: string;
}

/** What a script of a tile is for, by its name. */
export type ScriptKind = 'refresh' | 'connect' | 'job';

/** What an update compares of a tile: the same facts of the tile now and of the version it would get. */
export interface TileFacts {
  /** The taken files' hash (takenHash). */
  hash: string;
  /** The page's SHA-256; null when there is none. */
  page: string | null;
  /** Each script by its name, with its SHA-256. */
  scripts: Record<string, string>;
  /** The secrets widget.json names for its refresh, its connect and its jobs, sorted. */
  secrets: string[];
  /** The hosts the scripts name in an address (contactsOf). */
  hosts: string[];
  /** The project widget.json names; null for none. */
  project: string | null;
  /** widget.json's `dataVersion`, 1 when it has none. */
  dataVersion: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** widget.json as the hash reads it: without `from`, written as a take writes it; a text that is no JSON object as it is. */
function withoutFrom(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isObject(parsed)) return text;
  const out: Json = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== 'from') Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** Of a folder's files, those a take writes, by name. */
export function takenFiles<T extends { path: string }>(files: readonly T[]): T[] {
  return files.filter((f) => TAKE_FILE.test(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The hash of a tile's taken files: each name, its length and its text, widget.json without `from`. */
export function takenHash(files: readonly TakenFile[]): string {
  const hash = createHash('sha256');
  for (const file of takenFiles(files)) {
    const text = file.path === 'widget.json' ? withoutFrom(file.content) : file.content;
    hash.update(`${file.path}\u0000${Buffer.byteLength(text, 'utf8')}\u0000`);
    hash.update(text, 'utf8');
  }
  return hash.digest('hex');
}

/** The hosts the scripts name in an address (http, https, ws, wss), lower-case, sorted, at most 20. */
export function contactsOf(scripts: readonly string[]): string[] {
  const hosts = new Set<string>();
  for (const text of scripts) {
    for (const match of text.matchAll(/\b(?:https?|wss?):\/\/(?:[^\s/@"'`]{0,64}@)?(\[[0-9a-f:.]{2,45}\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)/gi)) {
      const host = (match[1] ?? '').toLowerCase().replace(/\.$/, '');
      if (host) hosts.add(host);
      if (hosts.size >= 20) break;
    }
  }
  return [...hosts].sort();
}

/** What a script's name says it is for; null for the page and widget.json. */
export function scriptKind(path: string): ScriptKind | null {
  const kind = /^(refresh|connect|job)\./.exec(path)?.[1];
  return kind === 'refresh' || kind === 'connect' || kind === 'job' ? kind : null;
}

/** The names of secrets in a list of widget.json, valid ones only. */
function secretNames(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string' && SECRET_NAME.test(n)) : [];
}

/** The facts of a tile's taken files. */
export function tileFacts(files: readonly TakenFile[]): TileFacts {
  const taken = takenFiles(files);
  let manifest: Json = {};
  try {
    const parsed: unknown = JSON.parse(taken.find((f) => f.path === 'widget.json')?.content ?? '');
    if (isObject(parsed)) manifest = parsed;
  } catch {
    manifest = {};
  }
  const secrets = new Set<string>();
  for (const kind of ['refresh', 'connect'] as const) {
    const part = manifest[kind];
    if (isObject(part)) for (const name of secretNames(part.secrets)) secrets.add(name);
  }
  if (isObject(manifest.jobs)) for (const job of Object.values(manifest.jobs)) if (isObject(job)) for (const name of secretNames(job.secrets)) secrets.add(name);
  const scripts: Record<string, string> = {};
  const texts: string[] = [];
  for (const file of taken) {
    if (scriptKind(file.path) === null) continue;
    scripts[file.path] = sha256(file.content);
    texts.push(file.content);
  }
  const page = taken.find((f) => f.path === 'index.html');
  const dataVersion = Number.isInteger(manifest.dataVersion) && (manifest.dataVersion as number) >= 1 ? (manifest.dataVersion as number) : 1;
  return {
    hash: takenHash(taken),
    page: page ? sha256(page.content) : null,
    scripts,
    secrets: [...secrets].sort(),
    hosts: contactsOf(texts),
    project: typeof manifest.project === 'string' ? manifest.project : null,
    dataVersion,
  };
}

/** The facts as they come from elsewhere (the runner's answer), checked; null when they are not facts. */
export function factsOf(raw: unknown): TileFacts | null {
  if (!isObject(raw)) return null;
  const hex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  const names = (v: unknown, max: number, pattern: RegExp): v is string[] => Array.isArray(v) && v.length <= max && v.every((n) => typeof n === 'string' && pattern.test(n));
  if (!hex(raw.hash) || !(raw.page === null || hex(raw.page)) || !isObject(raw.scripts)) return null;
  const scripts = Object.entries(raw.scripts);
  if (scripts.length > 8 || scripts.some(([path, sha]) => !TAKE_FILE.test(path) || scriptKind(path) === null || !hex(sha))) return null;
  if (!names(raw.secrets, 64, SECRET_NAME) || !names(raw.hosts, 20, /^[a-z0-9.:[\]-]{1,253}$/)) return null;
  if (!(raw.project === null || (typeof raw.project === 'string' && raw.project.length <= 64))) return null;
  if (!Number.isInteger(raw.dataVersion) || (raw.dataVersion as number) < 1) return null;
  return {
    hash: raw.hash,
    page: raw.page,
    scripts: Object.fromEntries(scripts as [string, string][]),
    secrets: [...raw.secrets],
    hosts: [...raw.hosts],
    project: raw.project as string | null,
    dataVersion: raw.dataVersion as number,
  };
}
