// The tiles' documents and their versions: a request whose document did not change is answered with
// nothing of it, a large document compressed for many holds nobody else up, and `/w/` has a limit of
// requests.

import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles } from '../support/board.ts';
import type { BoardResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const SNAPSHOT_MAX_FILE_BYTES = 1024 * 1024;
const DOCUMENT_REQUESTS_PER_MINUTE = 1200;

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('mallory', 'bob');
});
afterEach(closeWorlds);

/** A widget page of `bytes` that compresses badly: base64 of random bytes in a script. */
function heavyPage(bytes: number): string {
  const head = '<!doctype html><script>const d="';
  const tail = '"</script>';
  return head + randomBytes(bytes).toString('base64').slice(0, bytes - head.length - tail.length - 16) + tail;
}

/** Mallory's board with this page as its tile `todo`; the tile's address. */
async function upload(page: string): Promise<string> {
  const put = await world.api('PUT', '/api/workspace/snapshot/published', { token: 'mallory', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page }) } });
  expect(put.status, put.text).toBe(200);
  return (await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'mallory' })).body.widgets.todo!.url;
}

/** Mallory shows the tile to everybody here; its address for bob. */
async function shareWithBob(): Promise<string> {
  expect((await world.api('PUT', '/api/shares/todo', { as: 'mallory', body: { lists: [], instance: 'view' } })).status).toBe(200);
  return (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets.find((tile: { owner: { handle: string } }) => tile.owner.handle === 'mallory').url;
}

const statusOf = async (url: string, etag: string) => (await world.widget(url, { headers: { 'if-none-match': etag } })).status;

describe('a widget document of 1 MB', () => {
  it('twenty requests at once for it leave another person\'s small request answered within 150 ms (best of three)', async () => {
    const url = await upload(heavyPage(SNAPSHOT_MAX_FILE_BYTES));
    // Without the test's own world between: it asks the server for more than this one answer.
    const ask = async (address: string) => (await fetch(address, { headers: { 'accept-encoding': 'gzip' } })).arrayBuffer();
    const healthOnce = async () => {
      const started = performance.now();
      await ask(`${world.origin}/api/health`);
      return performance.now() - started;
    };
    const tries: { during: number[]; floodMs: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      const flood = Array.from({ length: 20 }, () => ask(url));
      await new Promise((resolve) => setTimeout(resolve, 2));
      const during = await Promise.all([healthOnce(), new Promise((r) => setTimeout(r, 40)).then(healthOnce)]);
      await Promise.all(flood);
      tries.push({ during: during.map((ms) => Math.round(ms)), floodMs: Math.round(performance.now() - started) });
      if (Math.max(...during) < 150) break;
    }
    console.log('[twenty 1 MB documents at once]', JSON.stringify(tries));
    // A few milliseconds on a free machine; the bound has room for a loaded one (GitHub's runner took
    // 53 ms once). Making the document for each of them would hold a request for far longer.
    expect(Math.min(...tries.map((t) => Math.max(...t.during)))).toBeLessThan(150);
  });
});

describe('a version', () => {
  it("a document in two languages is two versions: each one's ETag is answered 304", async () => {
    const strings = '<script type="application/json" data-board-strings>{"en":{"hi":"Hello"},"de":{"hi":"Hallo"}}</script>';
    const url = await upload(`<!doctype html><p>{{t.hi}} ${'words. '.repeat(100)}</p>${strings}`);
    const ask = (locale: string) => world.widget(`${url}&locale=${locale}`);
    const de = await ask('de-DE');
    const en = await ask('en-GB');
    expect(await de.text()).toContain('<p>Hallo ');
    expect(await en.text()).toContain('<p>Hello ');
    const etag = de.headers.get('etag')!;
    expect(etag).not.toBe(en.headers.get('etag'));
    expect(await statusOf(`${url}&locale=de-DE`, etag)).toBe(304);
    expect(await statusOf(`${url}&locale=en-GB`, etag)).toBe(200);
    // A region is no version of its own: another German locale is the same document.
    for (const region of ['CH', 'LI', 'AA', 'BB']) {
      expect((await ask(`de-${region}`)).headers.get('etag')).toBe(etag);
      expect(await statusOf(`${url}&locale=de-${region}`, etag)).toBe(304);
    }
  });
});

describe('a document that did not change', () => {
  it('is answered 304 to who has it, and the same to who asks anew', async () => {
    const url = await upload(heavyPage(SNAPSHOT_MAX_FILE_BYTES));
    const headers = { 'accept-encoding': 'br' };
    const first = await world.widget(url, { headers });
    const whole = Buffer.from(await first.arrayBuffer());
    const kept = await world.widget(url, { headers });
    expect(kept.headers.get('content-encoding')).toBe('br');
    expect(Buffer.from(await kept.arrayBuffer()).equals(whole)).toBe(true);
    const etag = kept.headers.get('etag')!;
    expect(etag).toBe(first.headers.get('etag'));
    for (let i = 0; i < 5; i++) {
      const again = await world.widget(url, { headers: { ...headers, 'if-none-match': etag } });
      expect(again.status).toBe(304);
      expect((await again.arrayBuffer()).byteLength).toBe(0);
    }
  });

  it('a new upload, and another theme of the one looking, are new versions at once', async () => {
    const url = await upload(`<!doctype html><p>${'first. '.repeat(300)}</p>`);
    const etag = (await world.widget(url)).headers.get('etag')!;
    expect(await statusOf(url, etag)).toBe(304);
    const next = await upload(`<!doctype html><p>${'second. '.repeat(300)}</p>`);
    const changed = await world.widget(next, { headers: { 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await changed.text()).toContain('second.');

    // Shared with bob: his own theme goes into the document he sees.
    const bobTheme = async (mode: string) => {
      const files = boardFiles({ 'theme.json': JSON.stringify({ version: 1, mode }) });
      expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: 'abc1234', files } })).status).toBe(200);
    };
    await bobTheme('dark');
    const shared = await shareWithBob();
    const darkTag = (await world.widget(shared)).headers.get('etag')!;
    expect(await statusOf(shared, darkTag)).toBe(304);
    await bobTheme('light');
    const light = await world.widget(shared, { headers: { 'if-none-match': darkTag } });
    expect(light.status).toBe(200);
    expect(light.headers.get('etag')).not.toBe(darkTag);
  });
});

describe('the limit of an account\'s own documents', () => {
  it(`an account asks for its own widget documents at most ${DOCUMENT_REQUESTS_PER_MINUTE} times a minute; another account is not touched`, async () => {
    const url = await upload('<!doctype html><p>small</p>');
    const shared = await shareWithBob();
    for (let i = 0; i < DOCUMENT_REQUESTS_PER_MINUTE; i += 20) {
      const some = await Promise.all(Array.from({ length: 20 }, () => world.widget(url)));
      expect(some.map((res) => res.status)).toEqual(Array(20).fill(200));
    }
    const refused = await world.widget(url);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await refused.text()).toMatch(/Reload the page in a minute/);
    // Another client address does not help: the limit is the account's.
    expect((await world.widget(url, { from: '198.51.100.7' })).status).toBe(429);
    // What is shared with bob counts against bob, not against mallory.
    expect((await world.widget(shared)).status).toBe(200);
    // A forged or tampered address is refused before it counts.
    expect((await world.widget(url.replace(/t=[^&]+/, 't=0.forged'))).status).toBe(403);
  });
});
