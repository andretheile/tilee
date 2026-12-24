// A board that lives on the server, and its way to a workspace of the person's own and back, as the page
// and the runner make it. The way to a workspace needs WORKSPACE_MODE=byo or hybrid.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './hash.ts';
import { PASSWORD } from './mail-world.ts';
import { idFor } from './numbers.ts';
import type { BoardView } from './types.ts';
import type { Answer, World } from './world.ts';

/** What the workspace is to take over: the board as it is on the server. */
export interface Handover {
  id: string;
  files: Record<string, string>;
  /** Tiles that the workspace may not have, each with the reason. */
  left: Record<string, string>;
  /** Tiles taken from the library. */
  fromOthers: string[];
}

/** Somebody whose board is on the server, as after signing up where there are no workspaces. */
export async function hubPerson(world: World, handle: string): Promise<void> {
  await world.addUser(handle, undefined, { password: PASSWORD });
  await world.workspace(handle, 'hub');
}

/** The person connects a computer of their own: its token, and from now on the board waits to be handed over. */
export async function pair(world: World, handle: string): Promise<string> {
  return ok(await world.api('POST', '/api/me/workspace/token', { as: handle, body: { password: PASSWORD } }), 201).token;
}

/** Somebody whose own computer has uploaded this board, which was never on the server. Its token. */
export async function ownWorkspace(world: World, handle: string, published: Record<string, string>, draft = published): Promise<string> {
  await world.addUser(handle, undefined, { password: PASSWORD });
  await world.workspace(handle, 'byo');
  const token = await pair(world, handle);
  for (const [view, files] of [['published', published], ['draft', draft]] as const) ok(await putView(world, token, view, files), 200);
  return token;
}

/** The person takes the token away again: the board is the server's, and has gone on there. */
export async function unpair(world: World, handle: string): Promise<void> {
  ok(await world.api('DELETE', '/api/me/workspace/token', { as: handle, body: { password: PASSWORD } }), 200);
  await world.settled();
}

export async function handover(world: World, token: string): Promise<Handover | null> {
  return ok(await world.api('GET', '/api/workspace/handover', { token }), 200).handover;
}

/** The workspace uploads one view of the board, as part of the hand-over it names. */
export function putView(world: World, token: string, view: BoardView, files: Record<string, string>, handover?: string, more: Record<string, unknown> = {}): Promise<Answer<any>> {
  return world.api('PUT', `/api/workspace/snapshot/${view}`, { token, headers: handover ? { 'x-board-handover': handover } : {}, body: { commit: 'def5678', files, ...more } });
}

/** Where the person's board is, as Settings say it, and whether it still waits to be handed over. */
export async function workspaceOf(world: World, handle: string): Promise<{ mode: string; handover: boolean }> {
  await world.session(handle);
  const { mode, handover } = ok(await world.api('GET', '/api/me/workspace', { as: handle }), 200);
  return { mode, handover };
}

/** The person takes an entry of the library onto the board, which the server lets happen. The name of its tile. */
export async function take(world: World, handle: string, entry: string): Promise<string> {
  return ok(await tryTake(world, handle, entry), 202).widget;
}

/** The person asks for an entry of the library, a tile of it placed on the board. */
export async function tryTake(world: World, handle: string, entry: string): Promise<Answer<any>> {
  const { version } = ok(await world.api('GET', `/api/library/${entry}?lang=en`, { as: handle }), 200);
  return world.api('POST', `/api/library/${entry}/take?lang=en`, { as: handle, body: { version, place: true } });
}

/** Where a file of the board, or its folder, lies on the server's disk. */
export const placeOf = (world: World, handle: string, view: BoardView, file = ''): string => path.join(world.dataDir, 'users', idFor(handle), 'snapshots', view, ...file.split('/'));

/** A file of the board as it lies on the server's disk, or null. */
export function storedFile(world: World, handle: string, view: BoardView, file: string): string | null {
  const at = placeOf(world, handle, view, file);
  return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null;
}

function ok(answer: Answer<any>, status: number): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}

/**
 * An entry of `owner` in the library, as an earlier version of the server may have taken it in: not held
 * against the rules for what is offered today. Its id and version.
 */
export function olderEntry(world: World, owner: string, widget: string, manifest: { title: string; [more: string]: unknown }, more: Record<string, string> = {}): { id: string; version: number } {
  const id = `le_${createHash('sha256').update(`${owner} ${widget}`).digest('hex').slice(0, 12)}`;
  const files = { 'index.html': '<!doctype html><p>tile</p>', 'widget.json': JSON.stringify({ version: 1, ...manifest }), 'example.json': '{"a":1}', ...more };
  const at = new Date().toISOString();
  world.db.prepare('INSERT INTO library_entries (id, user_id, widget, version, created_at) VALUES (?, ?, ?, 1, ?)').run(id, idFor(owner), widget, at);
  world.db
    .prepare(
      `INSERT INTO library_versions (entry_id, version, title, description, files, example, contacts, wants_secrets, has_script, size, shown, consent, offered_by, offered_at)
       VALUES (?, 1, ?, '', ?, ?, '[]', '[]', ?, 100, ?, '1', ?, ?)`,
    )
    .run(id, manifest.title, JSON.stringify(Object.entries(files).map(([path, content]) => ({ path, content }))), files['example.json'], 'refresh.mjs' in files ? 1 : 0, 'x'.repeat(64), idFor(owner), at);
  return { id, version: 1 };
}

/** All files of one view of an account's board, as its record on the disk names them. */
export function storedFiles(world: World, handle: string, view: BoardView): Record<string, string> {
  const { files } = JSON.parse(fs.readFileSync(placeOf(world, handle, view, '.snapshot.json'), 'utf8')) as { files: Record<string, unknown> };
  return Object.fromEntries(Object.keys(files).map((file) => [file, fs.readFileSync(placeOf(world, handle, view, file), 'utf8')]));
}

/** Where the server keeps the one copy of a text that several boards have, once the round `snapshots` found it. */
export function sharedCopyOf({ dataDir }: World, text: string): string {
  const name = sha256(text);
  return path.join(dataDir, 'snapshots', 'blobs', name.slice(0, 2), name);
}

/** The board on the server has this tile from the library, with these files, as an earlier version may have let it in. */
export function wasTaken(world: World, handle: string, widget: string, entry: string, files: { html: string; manifest: string }): void {
  const file = path.join(world.dataDir, 'users', idFor(handle), 'hub-history', 'taken.json');
  const taken = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...taken, [widget]: { entry, html: sha256(files.html), manifest: sha256(files.manifest) } }));
}
