// What a workspace gives, under load and attack: what is on its way is bounded before it is read, goes to
// the disk, and costs the day what it declared when it does not come whole; an account's day; one account
// cannot hold the drawing of pictures; the files' own limits, which a tile cannot spend; and what the
// person and a run can see and delete.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { publish, REPORT } from '../support/board.ts';
import { give, givenHeaders, ownPicture, type Given } from '../support/given.ts';
import { plainPicture } from '../support/pictures.ts';
import { waitFor } from '../support/wait.ts';
import { createWorld, type World, type WorldOptions } from '../support/world.ts';

const MB = 1024 * 1024;
let world: World;
async function start(options: WorldOptions = {}, handles = ['alice']): Promise<void> {
  world = await createWorld(options);
  for (const handle of handles) {
    await world.addUser(handle);
    await publish(world, handle);
  }
}
afterEach(() => world.close());

/** A body of `total` bytes in pieces of 64 KB, sent as the server takes them; after `stallAfter` bytes it waits for `release`. */
function slow(total: number, stallAfter = Infinity) {
  const state = { sent: 0 };
  let release: () => void = () => {};
  const stalled = new Promise<void>((resolve) => (release = resolve));
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (state.sent >= stallAfter) await stalled;
        if (state.sent >= total) return controller.close();
        const size = Math.min(64 * 1024, total - state.sent);
        state.sent += size;
        controller.enqueue(new Uint8Array(size).fill(0x41));
      },
    },
    { highWaterMark: 0 },
  );
  return { body, state, release };
}
/** Gives a body that declares `length` bytes. */
const giving = (body: ReadableStream<Uint8Array>, given: Given, length: number | null, handle = 'alice') => world.api('POST', '/api/workspace/files', { token: handle, raw: body, headers: givenHeaders(given, length) });
const file = (bytes: number) => Buffer.alloc(bytes, 0x41);
const arriving = () => {
  const folder = path.join(world.dataDir, 'given-arriving');
  return fs.existsSync(folder) ? fs.readdirSync(folder).map((name) => fs.statSync(path.join(folder, name)).size) : [];
};
const refused = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('what is on its way is bounded before it is read', () => {
  it('an account at its limit, a body without a length, one larger than a file may be, and one for no tile: refused before it came', async () => {
    await start({ env: { UPLOADS_LIMIT_MB: '1' } });
    const { kept } = (await world.api('GET', '/api/files', { as: 'alice' })).body;
    expect((await give(world, 'alice', file(MB - kept - 100), { name: 'fill.txt' })).status).toBe(201);
    for (const [given, length, answer] of [
      [{ name: 'more.bin' }, 20 * MB, [413, 'workspace_uploads_full']],
      [{ name: 'x.bin' }, null, [411, 'length_required']],
      [{ name: 'x.bin' }, 21 * MB, [413, 'file_too_large']],
      [{ name: 'p.png', widget: 'nope', key: 'k' }, 20 * MB, [404, 'unknown_widget']],
    ] as const) {
      // The body stops after its first bytes: the answer cannot have waited for the rest.
      const large = slow(length ?? 20 * MB, 64 * 1024);
      expect(refused(await giving(large.body, given, length)), given.name).toEqual(answer);
      large.release();
    }
    expect(arriving()).toEqual([]);
  });

  it('at most 2 bodies of an account at once: one more is 503 busy with Retry-After', async () => {
    await start();
    const two = [slow(200 * 1024, 100 * 1024), slow(200 * 1024, 100 * 1024)];
    const answers = two.map(({ body }, i) => giving(body, { name: `a${i}.bin` }, 200 * 1024));
    // While it arrives, a body is on the disk.
    await waitFor(() => arriving().filter((size) => size > 0).length === 2);
    const third = await give(world, 'alice', file(1000), { name: 'a3.bin' });
    expect([...refused(third), third.headers.get('retry-after')]).toEqual([503, 'busy', '10']);
    for (const { release } of two) release();
    for (const answer of answers) expect((await answer).status).toBe(201);
    expect(arriving()).toEqual([]);
  });

  it("the server's room: an account holds at most a quarter of it, but always one file at its largest, and whoever comes when it is full waits", async () => {
    await start({ most: { 'given-file-bytes': MB }, env: { GIVEN_FILES_ARRIVING_MB: '2' } }, ['alice', 'bob', 'carol']);
    const large = ['alice', 'bob'].map((handle) => ({ handle, ...slow(MB, 256 * 1024) }));
    const answers = large.map(({ handle, body }) => giving(body, { name: 'large.bin' }, MB, handle));
    await waitFor(() => arriving().filter((size) => size > 0).length === 2);
    for (const handle of ['alice', 'carol']) expect(refused(await give(world, handle, file(1000), { name: 'c.bin' })), handle).toEqual([503, 'busy']);
    for (const { release } of large) release();
    for (const answer of answers) expect((await answer).status).toBe(201);
    expect((await give(world, 'carol', file(1000), { name: 'c.bin' })).status).toBe(201);
  });

  it('a body that does not arrive whole within its time is 408, keeps nothing, gives its place back, and costs the day what it declared', async () => {
    const handles = ['mallory', 'marvin', 'mabel', 'maxine'];
    await start({ waits: { 'given-body': 6000 }, env: { GIVEN_FILES_MB_PER_DAY: '16' } }, [...handles, 'alice']);
    // Made before, so that all four begin at once.
    await Promise.all(handles.map((handle) => world.tokenFor(handle)));
    // Four accounts hold the whole room with bodies of which nothing comes.
    const stalled = handles.map((handle) => giving(slow(16 * MB, 0).body, { name: 'slow.bin' }, 16 * MB, handle));
    // Seen on the disk: a file of alice's, given to find out, would take the room of the last of them.
    await waitFor(() => arriving().length === handles.length, 6000);
    expect(refused(await give(world, 'alice', file(1000), { name: 'a.txt' }))).toEqual([503, 'busy']);
    for (const answer of stalled) expect(refused(await answer)).toEqual([408, 'too_slow']);
    expect(arriving()).toEqual([]);
    for (const handle of handles) {
      expect((await world.api('GET', '/api/files', { as: handle })).body.files).toEqual([]);
      expect(refused(await give(world, handle, file(10), { name: 'more.txt' })), handle).toEqual([429, 'day_full']);
    }
    expect((await give(world, 'alice', file(1000), { name: 'a.txt' })).status).toBe(201);
  });

  it('what an account gives in a day is bounded, and refused before it is read', async () => {
    await start({ env: { GIVEN_FILES_MB_PER_DAY: '3' } });
    const day = { name: 'big.bin' };
    for (let i = 0; i < 3; i++) expect((await give(world, 'alice', file(900 * 1024), day)).status).toBe(201);
    const next = await give(world, 'alice', file(900 * 1024), day);
    expect(refused(next)).toEqual([429, 'day_full']);
    expect(Number(next.headers.get('retry-after'))).toBeGreaterThan(80_000);
    // A small one still fits.
    expect((await give(world, 'alice', file(1000), day)).status).toBe(201);
  });
});

it("one account cannot hold the drawing of pictures: most of its 30 slow ones are refused as busy, and another account's is drawn in about the time of one", { timeout: 60_000 }, async () => {
  await start({}, ['mallory', 'alice']);
  // 6,000 x 4,000 of one colour in 1 KB: about a second of drawing each.
  const large = await sharp({ create: { width: 6000, height: 4000, channels: 3, background: '#336699' } }).webp({ lossless: true }).toBuffer();
  const began = performance.now();
  expect((await give(world, 'mallory', large, { name: 'one.webp' })).body.picture).toBe(true);
  const one = performance.now() - began;
  const thirty = Array.from({ length: 30 }, (_, i) => give(world, 'mallory', large, { name: `s${i}.webp` }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const asked = performance.now();
  expect((await give(world, 'alice', await plainPicture(64, 64), { name: 'mine.png' })).body.picture).toBe(true);
  // At most the picture being drawn before hers, and her own.
  expect(performance.now() - asked).toBeLessThan(2.5 * one + 1000);
  const statuses = (await Promise.all(thirty)).map(({ status }) => status);
  expect(statuses.filter((status) => status === 503).length).toBeGreaterThanOrEqual(26);
});

describe('the files\' own limit', () => {
  it("a board that loads many pictures again and again is not refused its own: they do not share the public paths' 120 a minute", async () => {
    await start();
    expect((await give(world, 'alice', await plainPicture(2, 2), { name: 'a.png', widget: 'todo', key: 'a' })).status).toBe(201);
    const address = (await ownPicture(world, 'alice', 'todo', 'a'))!;
    const statuses = new Set<number>();
    for (let i = 0; i < 200; i++) statuses.add((await world.widget(address)).status);
    expect([...statuses]).toEqual([200]);
  });

  it('an address with a query is none, a picture is kept by the browser for good, and nonsense a tile asks for spends no allowance of real pictures', async () => {
    await start();
    expect((await give(world, 'alice', await plainPicture(2, 2), { name: 'a.png', widget: 'todo', key: 'a' })).status).toBe(201);
    const address = (await ownPicture(world, 'alice', 'todo', 'a'))!;
    expect((await world.widget(address)).headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    for (const query of ['?n=0', '?n=1', '?', '?a=b&c=d']) expect((await world.widget(`${address}${query}`)).status, query).toBe(404);
    const codes: Record<number, number> = {};
    for (let i = 0; i < 1200; i++) {
      const { status } = await world.widget(`/f/AAAA${i}`);
      codes[status] = (codes[status] ?? 0) + 1;
    }
    // The 4 queries above were refusals too: 600 refusals a minute in all, then 429 for nonsense only.
    expect(codes).toEqual({ 403: 596, 429: 604 });
    expect((await world.widget(address)).status).toBe(200);
  });
});

describe('what was given, seen and deleted', () => {
  /** A run of Alice's chat that goes on, and its token. */
  async function run(conversation: 'assistant' | 'builder'): Promise<{ token: string; end(): Promise<unknown> }> {
    const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Tidy up', conversation } });
    const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
    await world.answer('alice', trigger.id!, true);
    return { token: trigger.runToken!, end: () => world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } }) };
  }
  let runner: Awaited<ReturnType<World['runner']>>;
  async function withRunner(): Promise<void> {
    await start();
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    runner = await world.runner('alice');
  }

  it("the page lists and deletes with a session; a run lists and removes with its token; neither reaches the other's path", async () => {
    await withRunner();
    const page = await world.shell('alice');
    const [one, two] = [(await give(world, 'alice', Buffer.from('one\n'), { name: 'one.txt' })).body, (await give(world, 'alice', Buffer.from('two\n'), { name: 'two.txt' })).body];
    const picture = (await give(world, 'alice', await plainPicture(2, 2), { name: 'p.png', widget: 'todo', key: 'p' })).body;
    expect(page.events.map((e) => e.event)).toContain('given-files');

    const listed = (await world.api('GET', '/api/files', { as: 'alice' })).body.files as { name: string; ref: string | null; kind: string }[];
    expect(listed.map((f) => [f.name, f.ref, f.kind])).toEqual([['p.png', null, 'widget'], ['two.txt', two.ref, 'chat'], ['one.txt', one.ref, 'chat']]);
    expect((await world.api('DELETE', `/api/files/${one.id}`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('GET', '/api/workspace/files', { as: 'alice' })).status).toBe(403);

    for (const conversation of ['builder', 'assistant'] as const) {
      const { token, end } = await run(conversation);
      const seen = await world.api('GET', '/api/workspace/files', { token });
      expect(seen.status, conversation).toBe(200);
      expect(seen.body.files.map((f: { name: string }) => f.name)).toContain('two.txt');
      expect((await world.api('GET', '/api/files', { token })).status, conversation).toBe(403);
      if (conversation === 'assistant') {
        const remove = async (id: string) => (await world.api('DELETE', `/api/workspace/files/${id}`, { token })).status;
        expect([await remove(two.ref), await remove(picture.id), await remove(two.ref)]).toEqual([200, 200, 404]);
      }
      await end();
    }
    expect((await world.api('GET', '/api/files', { as: 'alice' })).body).toMatchObject({ used: 0, files: [] });
  });

  it("a run removes a picture of a widget where it may write that widget's data, also one that others see", async () => {
    await withRunner();
    expect((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    for (const conversation of ['assistant', 'builder'] as const) {
      const { body: picture } = await give(world, 'alice', await plainPicture(2, 2), { name: 'hero.png', widget: 'todo', key: 'hero' });
      const { token, end } = await run(conversation);
      expect((await world.api('PUT', '/api/data/todo', { token, body: { x: 1 } })).status, conversation).toBe(200);
      expect((await world.api('DELETE', `/api/workspace/files/${picture.id}`, { token })).status, conversation).toBe(200);
      await end();
    }
  });
});
