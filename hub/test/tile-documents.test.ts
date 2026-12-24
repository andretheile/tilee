// The tiles' documents and their versions: a request whose document did not change costs the main loop next
// to nothing, a large document compressed for many (which the web front does, crates/front/src/documents.rs)
// holds nobody else up, and `/w/` has a limit of requests.

import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import type { BoardResponse } from '../src/shared/types.ts';
import { SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import { DOCUMENT_REQUESTS_PER_MINUTE, type WidgetApp } from '../src/widget-server.ts';
import { boardFiles, cookiesFrom, createInvite, freePort, idFor, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { createHub } from './test-hub.ts';

let hub: Hub | null = null;
afterEach(async () => {
  if (hub) await hub.close();
  hub = null;
});
afterAll(removeTempDirs);

const countsOf = (h: Hub) => (h.widgetApp as WidgetApp).documents.counts;

/** A widget page of `bytes` that compresses badly: base64 of random bytes in a script. */
function heavyPage(bytes: number): string {
  const head = '<!doctype html><script>const d="';
  const tail = '"</script>';
  return head + randomBytes(bytes).toString('base64').slice(0, bytes - head.length - tail.length - 16) + tail;
}

async function ownerWithWidget(html: string, ports?: { port: number; widgetPort: number }) {
  const dataDir = await tempDir('hub-compression-loop-');
  hub = createHub(serverConfig(dataDir, ports));
  const base = hub.context.config.publicOrigin;
  const code = createInvite(hub.context.server!.accounts, null);
  const signUp = await hub.shellApp.request(`${base}/api/invites/${code}/accept`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ handle: 'mallory', name: 'Mallory', password: 'correct horse battery' }),
  });
  const { cookie } = cookiesFrom(signUp);
  const upload = async (page: string) => {
    const wsToken = hub!.context.server!.accounts.createWorkspaceToken(idFor('mallory'));
    const put = await hub!.shellApp.request(`${base}/api/workspace/snapshot/published`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${wsToken}` },
      body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page }) }),
    });
    expect(put.status).toBe(200);
    const board = (await (await hub!.shellApp.request(`${base}/api/board?view=published`, { headers: { cookie } })).json()) as BoardResponse;
    return board.widgets.todo!.url;
  };
  const url = await upload(html);
  return { url, cookie, upload };
}

/** The main thread's processor time so far, in milliseconds. */
function computed(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

/** The most the main thread computed in one turn of its loop while `work` ran, and the longest turn by the clock. */
async function turnsDuring(work: () => Promise<void>): Promise<{ cpuMs: number; wallMs: number }> {
  let last = { at: performance.now(), cpu: computed() };
  let cpuMs = 0;
  let wallMs = 0;
  const timer = setInterval(() => {
    const now = { at: performance.now(), cpu: computed() };
    cpuMs = Math.max(cpuMs, now.cpu - last.cpu);
    wallMs = Math.max(wallMs, now.at - last.at);
    last = now;
  }, 1);
  await new Promise((resolve) => setTimeout(resolve, 3));
  await work();
  await new Promise((resolve) => setTimeout(resolve, 3));
  clearInterval(timer);
  return { cpuMs: Math.round(cpuMs * 10) / 10, wallMs: Math.round(wallMs * 10) / 10 };
}

describe('a widget document of 1 MB', () => {
  it('twenty requests at once for it leave another person\'s small request answered within 150 ms (best of three)', async () => {
    const ports = { port: await freePort(), widgetPort: await freePort() };
    const { url } = await ownerWithWidget(heavyPage(SNAPSHOT_MAX_FILE_BYTES), ports);
    await hub!.start();
    const get = (accept: string) => fetch(url, { headers: { 'accept-encoding': accept } }).then((res) => res.arrayBuffer());
    const healthOnce = async () => {
      const started = performance.now();
      await (await fetch(`http://127.0.0.1:${ports.port}/api/health`)).text();
      return performance.now() - started;
    };
    const tries: { during: number[]; floodMs: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      const flood = Array.from({ length: 20 }, () => get('gzip'));
      await new Promise((resolve) => setTimeout(resolve, 2));
      const during = await Promise.all([healthOnce(), new Promise((r) => setTimeout(r, 40)).then(healthOnce)]);
      await Promise.all(flood);
      tries.push({ during: during.map((ms) => Math.round(ms)), floodMs: Math.round(performance.now() - started) });
      if (Math.max(...during) < 150) break;
    }
    console.log('[twenty 1 MB documents at once]', JSON.stringify(tries));
    // A few milliseconds on a free machine; the bound has room for a loaded one (GitHub's runner took
    // 53 ms once). Making the document for each of them, or compressing it on the main loop, would hold a request for far longer.
    expect(Math.min(...tries.map((t) => Math.max(...t.during)))).toBeLessThan(150);
  });
});

describe('a version', () => {
  it("a document in two languages is two versions: each one's ETag is answered 304", async () => {
    const strings = '<script type="application/json" data-board-strings>{"en":{"hi":"Hello"},"de":{"hi":"Hallo"}}</script>';
    const { url } = await ownerWithWidget(`<!doctype html><p>{{t.hi}} ${'words. '.repeat(100)}</p>${strings}`);
    const ask = (locale: string, etag?: string) =>
      hub!.widgetApp.request(`${url}&locale=${locale}`, { headers: { ...(etag ? { 'if-none-match': etag } : {}) } });
    const de = await ask('de-DE');
    const en = await ask('en-GB');
    expect(await de.text()).toContain('<p>Hallo ');
    expect(await en.text()).toContain('<p>Hello ');
    expect(de.headers.get('etag')).not.toBe(en.headers.get('etag'));
    expect((await ask('de-DE', de.headers.get('etag')!)).status).toBe(304);
    expect((await ask('en-GB', de.headers.get('etag')!)).status).toBe(200);
    expect(countsOf(hub!).made).toBe(2);
    // A region is no version of its own: another German locale is the same document, its ETag
    // answered 304, and nothing more is kept, however many regions are asked for.
    const ch = await ask('de-CH');
    expect(ch.headers.get('etag')).toBe(de.headers.get('etag'));
    expect((await ask('de-LI', de.headers.get('etag')!)).status).toBe(304);
    for (const region of ['AA', 'BB', 'CC', 'DD']) expect((await ask(`de-${region}`)).status).toBe(200);
    expect(countsOf(hub!).made).toBe(2);
  });

});

describe('a revalidation costs next to nothing', () => {
  it('a request whose inputs are unchanged neither renders nor hashes the document: a 304, and a kept body', async () => {
    const html = heavyPage(SNAPSHOT_MAX_FILE_BYTES);
    const { url } = await ownerWithWidget(html);
    const first = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
    await first.arrayBuffer();
    expect(countsOf(hub!)).toEqual({ made: 1, known: 0 });
    const kept = await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br' } });
    expect(kept.headers.get('content-encoding')).toBe('br');
    const etag = kept.headers.get('etag')!;
    await kept.arrayBuffer();
    const cpu: number[] = [];
    for (let i = 0; i < 5; i++) {
      let status = 0;
      const m = await turnsDuring(async () => {
        status = (await hub!.widgetApp.request(url, { headers: { 'accept-encoding': 'br', 'if-none-match': etag } })).status;
      });
      expect(status).toBe(304);
      cpu.push(m.cpuMs);
    }
    console.log('[compression, a 304 of a 1 MB document whose inputs are unchanged, computing per turn]', cpu);
    // Rendered and hashed once, at the first request; every other answer was known without either.
    expect(countsOf(hub!)).toEqual({ made: 1, known: 6 });
  });

  it('a new upload, and another theme of the one looking, are new versions at once', async () => {
    const { url, upload } = await ownerWithWidget(`<!doctype html><p>${'first. '.repeat(300)}</p>`);
    const server = hub!.context.server!;
    const first = await hub!.widgetApp.request(url);
    const etag = first.headers.get('etag')!;
    expect((await hub!.widgetApp.request(url, { headers: { 'if-none-match': etag } })).status).toBe(304);
    const next = await upload(`<!doctype html><p>${'second. '.repeat(300)}</p>`);
    const changed = await hub!.widgetApp.request(next, { headers: { 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await changed.text()).toContain('second.');

    // Shared with bob: his own theme goes into the document he sees.
    server.accounts.acceptInvite(createInvite(server.accounts, null), { handle: 'bob', name: 'Bob', password: 'not used here' });
    const bobToken = server.accounts.createWorkspaceToken(idFor('bob'));
    const bobTheme = async (mode: string) => {
      const put = await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/workspace/snapshot/draft`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'theme.json': JSON.stringify({ version: 1, mode }) }) }),
      });
      expect(put.status).toBe(200);
    };
    await bobTheme('dark');
    const { sessionCookieName } = await import('../src/auth.ts');
    await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/shares/todo`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: hub!.context.config.publicOrigin, cookie: `${sessionCookieName(hub!.config)}=${server.accounts.createSession(idFor('mallory'))}` },
      body: JSON.stringify({ lists: [], instance: 'view' }),
    });
    const shared = `${hub!.context.config.widgetOrigin}/s/${server.sealer.seal('shared', { o: idFor('mallory'), w: 'todo', u: idFor('bob') })}/`;
    const dark = await hub!.widgetApp.request(shared);
    const darkTag = dark.headers.get('etag')!;
    expect((await hub!.widgetApp.request(shared, { headers: { 'if-none-match': darkTag } })).status).toBe(304);
    await bobTheme('light');
    const light = await hub!.widgetApp.request(shared, { headers: { 'if-none-match': darkTag } });
    expect(light.status).toBe(200);
    expect(light.headers.get('etag')).not.toBe(darkTag);
  });
});

describe('the limit of an account\'s own documents', () => {
  it('an account asks for its own widget documents at most DOCUMENT_REQUESTS_PER_MINUTE times a minute; another account is not touched', async () => {
    const { url } = await ownerWithWidget('<!doctype html><p>small</p>');
    hub!.context.server!.accounts.acceptInvite(createInvite(hub!.context.server!.accounts, null), { handle: 'bob', name: 'Bob', password: 'not used here' });
    let ok = 0;
    for (let i = 0; i < DOCUMENT_REQUESTS_PER_MINUTE; i++) {
      const res = await hub!.widgetApp.request(url);
      if (res.status === 200) ok++;
    }
    expect(ok).toBe(DOCUMENT_REQUESTS_PER_MINUTE);
    const refused = await hub!.widgetApp.request(url);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.clone().text()).toMatch(/Reload the page in a minute/);
    expect(refused.headers.get('cache-control')).toBe('no-store');
    // Another client address does not help: the limit is the account's.
    expect((await hub!.widgetApp.request(url, { headers: { 'x-forwarded-for': '198.51.100.7' } })).status).toBe(429);
    // What is shared with bob counts against bob, not against mallory.
    await hub!.shellApp.request(`${hub!.context.config.publicOrigin}/api/shares/todo`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: hub!.context.config.publicOrigin, cookie: `${(await import('../src/auth.ts')).sessionCookieName(hub!.config)}=${hub!.context.server!.accounts.createSession(idFor('mallory'))}` },
      body: JSON.stringify({ lists: [], instance: 'view' }),
    });
    const sealed = hub!.context.server!.sealer.seal('shared', { o: idFor('mallory'), w: 'todo', u: idFor('bob') });
    expect((await hub!.widgetApp.request(`${hub!.context.config.widgetOrigin}/s/${sealed}/`)).status).toBe(200);
    // A forged or tampered address is refused before it counts.
    expect((await hub!.widgetApp.request(url.replace(/t=[^&]+/, 't=0.forged'))).status).toBe(403);
  });
});
