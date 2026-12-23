// A board that the hub edits (SnapshotStore.patch writes only the files an edit changed) and a board
// handed between the hub and a workspace. The hub remembers a widget document's version by what it is
// made of (the snapshot's digest and view, the widget, the theme's tokens) and answers a 304, or a
// kept compressed body, without rendering. Here, after every kind of edit and both ways of a
// hand-over, at every kind of address (/w/, /s/, /p/, /v/):
//
// - what is served is the version it is named (the SHA-256 of the body, as is and unpacked, is the
//   ETag's), so no remembered version or kept body of an earlier state goes out;
// - a browser that holds the version before the edit gets a 304 exactly when the document is the
//   same as it was, and the new document otherwise.

import { createHash } from 'node:crypto';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { boardCameToHub, seedHubBoard } from '../src/hub-board.ts';
import { loadSnapshotDir } from '../src/snapshots.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
afterEach(() => world.close());

const THEME = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };

interface Held {
  etag: string;
  body: string;
}

const digest24 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 24);
const unpack = (bytes: Buffer, encoding: string | null) => (encoding === 'br' ? zlib.brotliDecompressSync(bytes) : encoding === 'gzip' ? zlib.gunzipSync(bytes) : bytes).toString('utf8');

async function setUp(): Promise<{ widget: string; addresses: () => Promise<Record<string, string>> }> {
  world = await createWorld({ config: { pages: true } });
  const accounts = world.hub.context.server!.accounts;
  world.addUser('alice');
  world.addUser('bob');
  accounts.moveWorkspace(idFor('alice'), 'hub');
  await seedHubBoard(world.hub.context, idFor('alice'), 'en');
  // A new board has no tile: alice takes the gallery's to-do list.
  const version = (await world.api('GET', '/api/library/st_todo?lang=en', { as: 'alice' })).body.version;
  expect((await world.api('POST', '/api/library/st_todo/take?lang=en', { as: 'alice', body: { version, place: true } })).status).toBe(202);
  const board = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  // The tile with the largest page, so that its compressed body is kept.
  const widget = Object.keys(board.widgets).sort((a, b) => (board.widgets[b].size ?? 0) - (board.widgets[a].size ?? 0))[0]!;
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  expect((await world.api('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
  const publicToken = ((await world.api('POST', `/api/shares/${widget}/public-link`, { as: 'alice' })).body.url as string).split('/p/')[1]!;
  const addresses = async () => {
    const now = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
    const page = (await world.api('GET', '/api/pages/alice')).body;
    const publicDoc = (await world.api('GET', `/api/public/${publicToken}`)).body;
    const out: Record<string, string> = {
      shared: `${world.hub.config.widgetOrigin}/s/${world.hub.context.server!.sealer.seal('shared', { o: idFor('alice'), w: widget, u: idFor('bob') })}/`,
    };
    if (now.widgets[widget]?.url) out.owner = now.widgets[widget].url;
    if (page.widgets?.[widget]?.url) out.page = page.widgets[widget].url;
    if (publicDoc?.url) out.publicLink = publicDoc.url;
    return out;
  };
  return { widget, addresses };
}

/**
 * Every address checked against what the browser held before: the body served is the version named,
 * plain and compressed; a 304 only for the same document. Returns what the browser holds now.
 */
async function check(step: string, urls: Record<string, string>, held: Record<string, Held | null>): Promise<Record<string, Held | null>> {
  // The digest the versions are remembered by is the digest of the files as they are stored, in both
  // views: an edit that writes only what it changed (SnapshotStore.patch) moves it as a whole upload does.
  for (const view of ['published', 'draft'] as const) {
    const stored = await loadSnapshotDir(path.join(world.dataDir, 'users', idFor('alice'), 'snapshots', view));
    expect(world.hub.context.server!.snapshots.current(idFor('alice'), view)?.digest, `${step}: the ${view} view's digest`).toBe(stored?.digest);
  }
  const now: Record<string, Held | null> = {};
  for (const kind of ['owner', 'shared', 'publicLink', 'page']) {
    const url = urls[kind];
    const before = held[kind] ?? null;
    if (!url) {
      now[kind] = null;
      continue;
    }
    const plain = await world.hub.widgetApp.request(url, { headers: { 'accept-encoding': 'identity' } });
    if (plain.status === 404) {
      now[kind] = null;
      continue;
    }
    expect(plain.status, `${step}: ${kind}`).toBe(200);
    const body = await plain.text();
    const etag = plain.headers.get('etag')!;
    expect(etag, `${step}: ${kind} is served as the version it is named`).toBe(`"${digest24(body)}"`);
    // Twice compressed: the second from what was kept.
    for (let i = 0; i < 2; i++) {
      const packed = await world.hub.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
      const encoding = packed.headers.get('content-encoding');
      expect(unpack(Buffer.from(await packed.arrayBuffer()), encoding), `${step}: ${kind}, ${encoding ?? 'as it is'}, try ${i + 1}`).toBe(body);
      expect(packed.headers.get('etag'), `${step}: ${kind}`).toBe(encoding ? `"${digest24(body)}-${encoding}"` : `"${digest24(body)}"`);
    }
    if (before) {
      const revalidated = await world.hub.widgetApp.request(url, { headers: { 'accept-encoding': 'br', 'if-none-match': before.etag } });
      if (before.body === body) {
        expect(revalidated.status, `${step}: ${kind} unchanged, revalidated`).toBe(304);
      } else {
        expect(revalidated.status, `${step}: ${kind} changed, revalidated with the version before`).toBe(200);
        expect(unpack(Buffer.from(await revalidated.arrayBuffer()), revalidated.headers.get('content-encoding')), `${step}: ${kind}`).toBe(body);
      }
    }
    now[kind] = { etag, body };
  }
  return now;
}

const changed = (a: Record<string, Held | null>, b: Record<string, Held | null>) => Object.keys(b).filter((k) => a[k]?.body !== b[k]?.body);

describe('a board that the hub edits', () => {
  it('after a theme, a layout, a take from the gallery, a restore from the history, a removal and "Bring back": every address serves the state as it is', async () => {
    const { widget, addresses } = await setUp();
    let held = await check('seeded', await addresses(), {});
    expect(Object.values(held).filter(Boolean)).toHaveLength(4);

    // A theme: the owner's, the public link's and the page's documents carry it; bob's shared one has bob's.
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    let next = await check('theme', await addresses(), held);
    expect(changed(held, next).sort()).toEqual(['owner', 'page', 'publicLink']);
    held = next;

    // A layout: no document changes, so every revalidation is a 304 (the snapshot's digest changed).
    const pinned = (await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.board.pinned as Record<string, unknown>[];
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: pinned.map((t) => ({ ...t, x: 1 })) } })).status).toBe(202);
    next = await check('layout', await addresses(), held);
    expect(changed(held, next)).toEqual([]);
    held = next;

    // A take from the gallery: another tile; this one's documents are as they were.
    const version = (await world.api('GET', '/api/library/st_shopping?lang=en', { as: 'alice' })).body.version as number;
    expect((await world.api('POST', '/api/library/st_shopping/take?lang=en', { as: 'alice', body: { version } })).status).toBe(202);
    next = await check('take', await addresses(), held);
    expect(changed(held, next)).toEqual([]);
    held = next;

    // A restore from the hub's history, to the board before the theme: the theme goes again.
    const history = (await world.api('GET', '/api/history', { as: 'alice' })).body.commits as { sha: string; message: string }[];
    const beforeTheme = history.find((c) => c.message === `Add widgets/${widget}/ from the library`)!;
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: beforeTheme.sha.slice(0, 7) } })).status).toBe(202);
    next = await check('restore', await addresses(), held);
    expect(changed(held, next).sort()).toEqual(['owner', 'page', 'publicLink']);
    held = next;

    // A removal: gone at every address, also for a browser that holds its version.
    const kept = held;
    expect((await world.api('DELETE', `/api/widgets/${widget}`, { as: 'alice' })).status).toBe(202);
    const urlsBefore = await addresses();
    for (const kind of ['owner', 'shared', 'publicLink', 'page']) {
      const url = urlsBefore[kind];
      if (!url) continue;
      const gone = await world.hub.widgetApp.request(url, { headers: { 'accept-encoding': 'br', 'if-none-match': kept[kind]!.etag } });
      expect(gone.status, `removed: ${kind}`).toBe(404);
    }
    // "Bring back": the same document again, so the browser's version holds once more.
    const removed = (await world.api('GET', '/api/history', { as: 'alice' })).body.removedWidgets[widget];
    expect((await world.api('POST', `/api/widgets/${widget}/history/restore`, { as: 'alice', body: { sha: removed.removed } })).status).toBe(202);
    const back = await addresses();
    next = await check('brought back', back, kept);
    // The tile is back for its owner, as it was, so the version the browser held holds again; its
    // audiences went with it at the removal and are not brought back.
    expect(next.owner?.body).toBe(kept.owner!.body);
    console.log('[brought back]', Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v === null ? 'gone' : 'served'])));
  });
});

describe('a board handed between the hub and a workspace', () => {
  it('after the workspace took it over with a changed page, and after it came back to the hub: every address serves the state as it is', async () => {
    const { widget, addresses } = await setUp();
    const accounts = world.hub.context.server!.accounts;
    let held = await check('on the hub', await addresses(), {});

    // The workspace takes the board over as the hub hands it (the documents are the same), then
    // commits its own page for the tile.
    accounts.moveWorkspace(idFor('alice'), 'byo');
    const token = accounts.createWorkspaceToken(idFor('alice'));
    const handover = ((await (await world.request('GET', '/api/workspace/handover', { headers: { authorization: `Bearer ${token}` } })).json()) as { handover: { id: string; files: Record<string, string> } }).handover;
    const put = async (files: Record<string, string>, id?: string) => {
      for (const view of ['draft', 'published'] as const) {
        const res = await world.request('PUT', `/api/workspace/snapshot/${view}`, {
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(id ? { 'x-board-handover': id } : {}) },
          body: JSON.stringify({ commit: 'abc1234', files }),
        });
        expect(res.status, view).toBe(200);
      }
    };
    await put(handover.files, handover.id);
    expect(accounts.boardHandover(idFor('alice'))).toBeNull();
    let next = await check('taken over', await addresses(), held);
    expect(changed(held, next)).toEqual([]);
    held = next;
    await put({ ...handover.files, [`widgets/${widget}/index.html`]: `<!doctype html><p>${'the workspace wrote this page. '.repeat(60)}</p>` });
    next = await check('changed by the workspace', await addresses(), held);
    expect(changed(held, next).sort()).toEqual(['owner', 'page', 'publicLink', 'shared']);
    expect(next.owner!.body).toContain('the workspace wrote this page.');
    held = next;

    // Back to the hub: the board as the workspace published it.
    accounts.revokeWorkspaceToken(idFor('alice'));
    await boardCameToHub(world.hub.context, idFor('alice'), accounts.moveWorkspace(idFor('alice'), 'hub'));
    next = await check('came back', await addresses(), held);
    expect(next.owner!.body).toContain('the workspace wrote this page.');
    held = next;

    // And edited there again: the theme reaches the documents at once.
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: THEME })).status).toBe(202);
    next = await check('edited on the hub again', await addresses(), held);
    expect(changed(held, next).sort()).toEqual(['owner', 'page', 'publicLink']);
  });
});
