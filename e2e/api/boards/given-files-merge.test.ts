// Pictures that a workspace gave, where they meet the documents that show them: a picture's address is
// part of what a document's version is remembered by, stays for an hour and holds for half a day, and a
// new picture reaches a tile that is open; and a board that came back to the server, which has no
// workspace any more that could give.

import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { freePort } from '../support/folders.ts';
import { give, ownPicture, pictureIn } from '../support/given.ts';
import { ownWorkspace, unpair, workspaceOf } from '../support/hub-board.ts';
import { plainPicture } from '../support/pictures.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
afterEach(() => world.close());

const givePicture = async (picture: Promise<Buffer>, handle = 'alice') => expect((await give(world, handle, await picture, { name: 'chart.png', widget: 'todo', key: 'chart' })).status).toBe(201);
const boardAt = async (view = 'published') => (await world.api('GET', `/api/board?view=${view}`, { as: 'alice' })).body;

describe("a picture's address is part of the version of its document", () => {
  it('at every kind of address: 304 within the hour, a new version for a replaced picture and for a new hour, and never a body of another version', async () => {
    world = await createWorld({ at: '2026-12-04T10:05:00Z' });
    await world.addUsers('alice', 'bob');
    await publish(world, 'alice', boardFiles({ 'widgets/todo/index.html': `<!doctype html><p>${'a widget long enough to be compressed. '.repeat(40)}</p>` }));
    await givePicture(plainPicture(8, 8, '#0a78c8'));
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
    const link = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
    const addresses = async (): Promise<Record<string, string>> => ({
      owner: (await boardAt()).widgets.todo.url,
      shared: (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets[0].url,
      page: (await world.api('GET', '/api/pages/alice')).body.widgets.todo.url,
      publicLink: (await world.api('GET', `/api/public/${link}`)).body.url,
    });

    type Seen = Record<string, { status: number; etag: string; picture: string }>;
    /** Each address asked as a browser that holds `held` would ask; the version served is checked against its body. */
    const ask = async (held: Seen = {}): Promise<Seen> => {
      const out: Seen = {};
      for (const [kind, address] of Object.entries(await addresses())) {
        const res = await world.widget(address, { headers: held[kind] ? { 'if-none-match': held[kind].etag } : {} });
        const etag = res.headers.get('etag') ?? '';
        const body = await res.text();
        // What is served is the version it is named: the ETag is the SHA-256 of this very body.
        if (res.status === 200) expect(etag, kind).toBe(`"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`);
        out[kind] = { status: res.status, etag, picture: /"chart":"([^"]*)"/.exec(body)?.[1] ?? '' };
      }
      return out;
    };
    const statusOf = async (address: string) => (await world.widget(address)).status;

    const first = await ask();
    for (const [kind, seen] of Object.entries(first)) expect([seen.status, await statusOf(seen.picture)], kind).toEqual([200, 200]);
    // Each viewer's address of the picture is its own.
    expect(new Set(Object.values(first).map((seen) => seen.picture)).size).toBe(4);

    // Within the hour the addresses stay, and so does the version: 304 everywhere.
    await world.setClock('2026-12-04T10:40:00Z');
    expect(Object.values(await ask(first)).map((seen) => seen.status)).toEqual([304, 304, 304, 304]);

    // The picture replaced under its key: a new version everywhere, with the new picture's address.
    await givePicture(plainPicture(8, 8, '#c878c8'));
    const replaced = await ask(first);
    for (const [kind, seen] of Object.entries(replaced)) {
      expect(seen.etag, kind).not.toBe(first[kind]!.etag);
      expect([seen.status, await statusOf(seen.picture), await statusOf(first[kind]!.picture)], kind).toEqual([200, 200, 404]);
    }

    // A new hour: the addresses are sealed anew, and the version with them.
    await world.setClock('2026-12-04T11:01:00Z');
    for (const [kind, seen] of Object.entries(await ask(replaced))) {
      expect(seen.status, kind).toBe(200);
      expect([seen.picture, seen.etag], kind).not.toEqual([replaced[kind]!.picture, replaced[kind]!.etag]);
    }
    // A widget without pictures keeps its version across the hour (nothing of it changed).
    const etag = (await world.widget((await boardAt()).widgets.notes.url)).headers.get('etag')!;
    await world.setClock('2026-12-04T12:30:00Z');
    expect((await world.widget((await boardAt()).widgets.notes.url, { headers: { 'if-none-match': etag } })).status).toBe(304);
  });

  it('is the same for an hour, another in the next, and holds to the end of the hour 12 hours on', async () => {
    world = await createWorld({ at: '2026-12-04T10:05:00Z' });
    await world.addUser('alice');
    await publish(world, 'alice');
    await givePicture(plainPicture());
    const first = (await ownPicture(world, 'alice', 'todo', 'chart'))!;
    await world.setClock('2026-12-04T10:55:00Z');
    expect(await ownPicture(world, 'alice', 'todo', 'chart')).toBe(first);
    await world.setClock('2026-12-04T11:00:01Z');
    const second = (await ownPicture(world, 'alice', 'todo', 'chart'))!;
    expect(second).not.toBe(first);
    expect(second).toHaveLength(first.length);
    await world.setClock('2026-12-04T22:59:59Z');
    expect((await world.widget(first)).status).toBe(200);
    await world.setClock('2026-12-04T23:00:00Z');
    expect([(await world.widget(first)).status, (await world.widget(second)).status]).toEqual([403, 200]);
  });

  it('a replaced picture reaches an open widget: a new address, the old one 404, and every open frame is told a new revision', async () => {
    world = await createWorld();
    await world.addUsers('alice', 'bob');
    await publish(world, 'alice');
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const [page, bobs] = [await world.shell('alice'), await world.shell('bob')];
    const revisions = async () => [(await boardAt('draft')).widgets.todo.revision, (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets[0].revision] as [string, string];
    const plain = await revisions();
    await givePicture(plainPicture(2, 2));
    const before = await revisions();
    expect(before[0]).not.toBe(plain[0]);
    const document = (await boardAt('draft')).widgets.todo.url as string;
    const first = (await pictureIn(world, document, 'chart'))!;
    await givePicture(plainPicture(3, 3));
    const second = (await pictureIn(world, document, 'chart'))!;
    expect((await world.widget(first)).status).toBe(404);
    expect((await sharp(Buffer.from(await (await world.widget(second)).arrayBuffer())).metadata()).width).toBe(3);

    const [own, shared] = await revisions();
    expect([own, shared]).not.toEqual(before);
    type Told = { name?: string; revision: string; view?: string };
    expect((await page.waitFor((e) => e.event === 'widget' && (e.data as Told).revision === own && (e.data as Told).view === 'draft')).data).toMatchObject({ name: 'todo' });
    await bobs.waitFor((e) => e.event === 'shared-widget' && (e.data as Told).revision === shared);
  });
});

it("a board that came back to the server: no workspace can give; what one gave stays the person's, does not count for the edits of the board, and a tile that is removed shows its pictures no more, which are kept for 30 days", async () => {
  world = await createWorld({ env: { UPLOADS_LIMIT_MB: '1', WORKSPACE_MODE: 'hybrid' } });
  const token = await ownWorkspace(world, 'alice', boardFiles());
  const files = async () => (await world.api('GET', '/api/files', { as: 'alice' })).body;
  const picture = (await give(world, token, await plainPicture(), { name: 'chart.png', widget: 'todo', key: 'chart' })).body;
  // Nearly all the room the account has.
  const file = (await give(world, token, Buffer.alloc(1024 * 1024 - (await files()).kept - 200, 66), { name: 'export.bin' })).body;
  await unpair(world, 'alice');
  expect((await workspaceOf(world, 'alice')).mode).toBe('hub');

  expect((await give(world, token, await plainPicture(), { name: 'more.png' })).status).toBe(401);
  // Listed, and the tile shows its picture as it last had it.
  const ids = async () => (await files()).files.map((one: { id: string }) => one.id);
  expect(await ids()).toEqual([file.id, picture.id]);
  const address = (await ownPicture(world, 'alice', 'todo', 'chart'))!;
  expect((await world.widget(address)).status).toBe(200);
  const edited = await world.api('PUT', '/api/theme', { as: 'alice', body: { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' } });
  expect(edited, edited.text).toMatchObject({ status: 202, body: { outcome: { ok: true } } });
  expect(await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).toMatchObject({ status: 202, body: { outcome: { ok: true } } });
  expect((await files()).files.map((one: { id: string; expiresAt: string | null }) => [one.id, one.expiresAt])).toEqual([[file.id, expect.any(String)], [picture.id, expect.any(String)]]);
  expect((await world.widget(address)).status).toBe(404);
  expect((await world.api('DELETE', `/api/files/${file.id}`, { as: 'alice' })).status).toBe(200);
});

it('the figures say what these addresses answered and how the pictures were drawn', async () => {
  const port = await freePort();
  world = await createWorld({ env: { METRICS_PORT: String(port) } });
  await world.addUser('alice');
  await publish(world, 'alice');
  await givePicture(plainPicture());
  const address = (await ownPicture(world, 'alice', 'todo', 'chart'))!;
  for (const [tried, status] of [[address, 200], [`${address}?v=2`, 404], [`/f/${'A'.repeat(60)}`, 403]] as const) expect((await world.widget(tried)).status).toBe(status);
  const figures = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
  for (const line of [
    'tilee_given_file_answers_total{answer="served"} 1',
    'tilee_given_file_answers_total{answer="not_valid"} 1',
    'tilee_given_file_answers_total{answer="not_found"} 1',
    'tilee_given_file_answers_total{answer="too_many"} 0',
    'tilee_pictures_total{outcome="drawn"} 1',
    'tilee_picture_lane_refused_total{reason="lane_full"} 0',
    'tilee_picture_lane_refused_total{reason="account"} 0',
    'tilee_picture_lane_wait_ms_count 1',
  ]) expect(figures).toContain(line);
});
