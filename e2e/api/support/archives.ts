// Archives of an account, as the scripts for them write, send and read them.

import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { AdminRun } from './trial.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** `hub.json`, the server's part of an archive. */
export type Archive = Record<string, any>;

export const ARCHIVED_AT = '2026-12-01T12:00:00.000Z';

/** A server on which these people have workspaces that it runs. */
export async function serverOf(handles: string[], options?: WorldOptions): Promise<World> {
  const world = await createWorld(options);
  for (const handle of handles) {
    await world.addUser(handle);
    await world.workspace(handle, 'provisioned');
  }
  return world;
}

/** An archive as it was written, what is in it, and what was said of it. An encrypted one may have the tokens and the logins. */
export async function exported(world: World, handle: string, { encrypted = false } = {}): Promise<{ text: string; file: Archive; summary: Record<string, any> }> {
  const { code, out, err } = await world.tryAdmin('export-account', handle, ...(encrypted ? ['--with-tokens', '--with-logins'] : []));
  expect([code, err.length], err.join('\n')).toEqual([0, 1]);
  const text = out.join('\n');
  return { text, file: JSON.parse(text), summary: JSON.parse(err[0]!).summary };
}

/** The archive with its manifest before it, as scripts/import-workspace sends it. The server that `signs` it says that it is its own. */
export async function framed(text: string, signs: World | null, change: object = {}): Promise<string> {
  const { account, server } = JSON.parse(text);
  const parts = { 'hub.json': { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) } };
  const manifest = JSON.stringify({ handle: account.handle, accountCreatedAt: account.createdAt, server, parts, ...change });
  const mac = signs ? JSON.parse((await signs.adminReading(manifest, 'archive-mac')).out.join('')).mac : 'none';
  return `board-archive-import 1\nmac ${mac}\nmanifest ${Buffer.byteLength(manifest)}\n${manifest}\n${text}`;
}

export interface ImportOptions {
  /** The server whose signature the archive has. */
  signs?: World;
  /** It was opened from an encrypted one. */
  encrypted?: boolean;
  /** More for the command: `--replace`, `--check-only`, `--keep-since`. */
  how?: string[];
}

export async function tryImport(world: World, handle: string, file: Archive, { signs, encrypted, how = [] }: ImportOptions = {}): Promise<AdminRun> {
  return world.adminReading(await framed(JSON.stringify(file), signs ?? null), 'import-account', handle, '--framed', ...(encrypted ? ['--opened-encrypted'] : []), ...how);
}

/** What was said of an import that was made, or only checked. */
export function planOf({ code, out, err }: AdminRun): Record<string, any> & { leftOut: string[]; broughtBack: string[] } {
  expect(code, err.join('\n')).toBe(0);
  return JSON.parse(out.join('\n'));
}

export const imported = async (...args: Parameters<typeof tryImport>) => planOf(await tryImport(...args));

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
const daily = { kind: 'daily', times: ['09:00'], days: ['mon', 'fri'] };
const routine = {
  ...{ id: 'r_morning', title: 'Morning briefing', prompt: 'Say what is due.', schedule: daily, enabled: true, quiet: false, nextRun: '2026-12-04T08:00:00.000Z', lastRun: null, createdAt: ARCHIVED_AT },
  ...{ widget: 'todo', writes: ['todo'], wantsWrites: [], orphaned: false, approved: true, internet: 'open', onEvent: true, wantsOnEvent: false, maxEventRuns: 6, recentRuns: [], tell: ['telegram'], wantsTell: [], tidies: false },
  allowed: { title: 'Morning briefing', prompt: 'Say what is due.', schedule: daily, quiet: false, widget: 'todo', internet: 'open' },
};
/** A rule of what must fit, for each entry of the tile `todo`, by what another tile says. */
const rule = (say: string, tile: string) => ({
  rule: { say, each: { tile: 'todo', list: 'items', day: 'date', within: 14 }, must: { nothingIn: { tile, list: 'times', day: 'from', same: { who: 'who' } } }, gap: '{title}: away' },
  tiles: [{ tile: 'todo', title: 'Todo', version: 1 }, { tile, title: 'Away', ...(tile.startsWith('@') ? { owner: 'Bob' } : {}), version: 2 }],
  enabled: true,
  createdAt: ARCHIVED_AT,
});
const CHOSEN = { model: 'sonnet', effort: null };

/** The archive of somebody who lived with their board: something of everything that belongs to them alone. */
export const lived = (file: Archive): Archive => ({
  ...file,
  withTokens: true,
  withLogins: true,
  account: { ...file.account, timezone: 'Europe/Berlin', language: 'de' },
  nowZone: { entries: JSON.stringify([{ widget: 'todo', summary: '1 item' }]), updatedAt: ARCHIVED_AT },
  routines: [routine, { ...routine, id: 'r_notes', title: 'Tidy notes', widget: null, writes: [], onEvent: false, allowed: { ...routine.allowed, title: 'Tidy notes', widget: null }, schedule: { kind: 'monthly', day: 22, time: '10:00' }, tidies: true }],
  rules: [rule('Nobody is away', 'away'), rule('Bob is there', '@bob/away')],
  chat: {
    messages: [
      {
        ...{ conversation: 'builder', role: 'user', text: 'Why is this red? \u001b[31mERROR\u001b[0m', at: '2026-12-01T11:00:00.000Z', channel: 'telegram', app: 'Notes on her phone' },
        attachments: [{ id: `up_${'a'.repeat(32)}`, name: 'list.png', size: 3, type: 'image/png', preview: `data:image/png;base64,${png}` }],
      },
      {
        ...{ conversation: 'builder', role: 'agent', text: 'It is mended.', at: '2026-12-01T11:01:00.000Z', model: 'sonnet', offers: [{ entry: 'st_todo', sentence: 'A list to tick off.' }] },
        ...{ prepared: ['todo'], changedOffered: ['clock'], merged: ['todo'], playbooks: ['todo'], next: ['Show me tomorrow'], long: true },
      },
      { conversation: 'assistant', role: 'agent', text: 'Rain from 15:00.', at: '2026-12-01T11:02:00.000Z', routine: { id: 'r_morning', title: 'Morning briefing' }, suggestion: { request: 'Build an umbrella tile' } },
      { conversation: 'assistant', role: 'notice', text: 'Welcome', at: '2026-12-01T11:03:00.000Z', notice: 'welcome', textSaid: { code: 'chat.welcome' }, suggestions: ['What can you do?'], suggestionsSaid: [{ code: 'chat.welcome.ask' }] },
      { conversation: 'assistant:todo', role: 'user', text: 'What is due?', at: '2026-12-01T11:04:00.000Z' },
    ],
    sessions: [{ conversation: 'assistant:todo', session: 'sess-tile', fresh: false }, { conversation: 'builder', session: 'sess-1', fresh: false }],
    tileChats: [{ widget: 'todo', title: 'My tasks', createdAt: ARCHIVED_AT }],
    wishes: [{ set: null, text: 'Short answers.', at: ARCHIVED_AT }, { set: 'todo', text: 'No jokes.', at: '2026-12-02T12:00:00.000Z' }],
  },
  agents: {
    chosen: { agent: 'claude', by: 'user' },
    settings: [{ agent: 'claude', settings: { builder: CHOSEN, assistant: { model: null, effort: null }, routine: { model: 'sonnet', effort: 'low' } } }],
    internet: { assistant: 'open', routine: 'search', sites: [] },
    access: [{ agent: 'claude', stay: 4, signedInUntil: '2099-01-01T00:00:00.000Z', counting: true, paused: false, pausedUntil: null }],
  },
});
