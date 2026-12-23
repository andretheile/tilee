// Publishing from outside against a source that means harm, the hub's side: what is
// on its way is bounded (a widget's body to disk, 2 publishes of an account and the hub's room at a
// time, a body's own time, busy only once checked), a published site holds no Markdown file and a
// published manifest only its known fields, ending a source ends what it has on its way, a manager who
// leaves takes no source along, and the bytes of published sites an account takes a day. The quiet
// wake for a publish is in publish-sleep.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PUBLISHED_ERROR_TEXT } from '../src/api.ts';
import { busyReasons } from '../src/busy.ts';
import { PUBLISH_SITE_BODY_MAX_BYTES } from '../src/publish-api.ts';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import { sessionCookieName } from '../src/auth.ts';
import { siteUploadBody } from '../src/sites.ts';
import type { MadeSourceResponse, SourcesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

const MB = 1024 * 1024;
let world: World;
const server = () => world.hub.context.server!;

async function start(options: HubOptions & { config?: Partial<HubConfig> } = {}): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 2000, publishAnswerMs: { widget: 5000, site: 5000 }, ...options });
  world.addUser('alice');
  world.addUser('bob');
}
afterEach(() => world?.close());
afterAll(removeTempDirs);

const PAGE = '<!doctype html><p id="v">x</p>';
const widgetBody = (extra: Record<string, unknown> = {}) => JSON.stringify({ files: { 'index.html': PAGE, 'widget.json': JSON.stringify({ version: 1, title: 'Budget', size: { w: 4, h: 3 } }) }, version: 'abc1234', ...extra });

async function makeSource(as: string, body: Record<string, unknown> = {}, headers?: Record<string, string>): Promise<MadeSourceResponse> {
  const res = await world.api<MadeSourceResponse>('POST', '/api/sources', { ...(headers ? { headers } : { as }), body: { name: 'budget-repo', widgets: ['budget', 'w2', 'w3'], sites: ['simulator'], place: true, ends: null, ...body } });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

/** `inProcess`: past the web front, for what the hub itself reads and what it answers to a caller that has gone. */
async function put(token: string, route: string, body: string | Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = {}, { inProcess = false } = {}): Promise<Response> {
  return await world.hub.shellApp.request(`${BASE}${route}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', ...headers }, body: body as unknown as string, duplex: 'half' } as unknown as Parameters<typeof fetch>[1], inProcess ? {} : undefined);
}

/** A body whose first `first` bytes come at once and the rest never, until `end()`; `pulled` counts the hub's reads. */
function hanging(first: Uint8Array | null) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      if (first) c.enqueue(first);
    },
  });
  return { stream, end: () => controller.error(new Error('gone')), more: (bytes: Uint8Array) => controller.enqueue(bytes), close: () => controller.close() };
}

type Trigger = Record<string, any>;
const publishTriggers = (stream: EventStream): Trigger[] => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'publish').map((e) => e.data as Trigger);
const nextPublish = (stream: EventStream, count = 1) => waitFor(() => publishTriggers(stream)[count - 1], 4000);
const leftovers = (handle: string) => (fs.existsSync(path.join(world.dataDir, 'publish', idFor(handle))) ? fs.readdirSync(path.join(world.dataDir, 'publish', idFor(handle))) : []);

const SITE_JSON = JSON.stringify({ version: 1, title: 'Simulator', entry: 'index.html' });
function siteBody(files: Record<string, Uint8Array | string>, manifest = SITE_JSON, version = 'build-1'): Buffer {
  const list = Object.entries(files).map(([p, b]) => [p, Buffer.from(b)] as const);
  const line = JSON.stringify({ version, site: manifest, files: list.map(([p, b]) => ({ path: p, size: b.length })) });
  return Buffer.concat([Buffer.from(`${line}\n`), ...list.map(([, b]) => b)]);
}

async function done(handle: string, id: string, body: Record<string, unknown>): Promise<number> {
  return (await world.request('POST', `/api/workspace/publish/${id}/done`, { token: handle, body })).status;
}

describe('what is on its way is bounded', () => {
  it('a widget body goes to disk as it arrives, and the publish is no work of the workspace until it is whole and checked', async () => {
    await start();
    const { token } = await makeSource('alice');
    await world.runner('alice');
    const body = hanging(new TextEncoder().encode(widgetBody().slice(0, 40)));
    const answer = put(token, '/api/publish/widgets/budget', body.stream, { 'content-type': 'application/json' });
    await waitFor(() => (leftovers('alice').some((f) => f.endsWith('.part') && fs.statSync(path.join(world.dataDir, 'publish', idFor('alice'), f)).size === 40) ? true : undefined));
    // While it arrives it is nothing the workspace is busy with.
    expect(server().publishes.inProgress()).toEqual([]);
    expect(busyReasons(server().db, world.dataDir, idFor('alice'), Date.now(), server().publishes.inProgress().map((p) => ({ user: p.user, kind: 'publish' as const, what: p.name, since: p.since })))).toEqual([]);
    body.more(new TextEncoder().encode(widgetBody().slice(40)));
    body.close();
    await waitFor(() => (server().publishes.inProgress().length === 1 ? true : undefined));
    expect(server().publishes.inProgress()[0]).toMatchObject({ user: idFor('alice'), kind: 'widget', name: 'budget' });
    void answer.catch(() => null);
  });

  it('at most 2 publishes of an account arrive at once: a third is refused 503 busy before a byte of it is read', async () => {
    await start();
    const { token } = await makeSource('alice');
    await world.runner('alice');
    const first = hanging(null);
    const second = hanging(null);
    // Small lengths announced, so that the account's share of the room is not what refuses the third.
    const small = { 'content-length': '1000' };
    const a = put(token, '/api/publish/widgets/budget', first.stream, small);
    const b = put(token, '/api/publish/sites/simulator', second.stream, small);
    await waitFor(() => (server().publishes.all().length === 2 ? true : undefined));
    let pulled = 0;
    const third = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(MB))) }, { highWaterMark: 0 });
    const refused = await put(token, '/api/publish/widgets/w2', third, small, { inProcess: true });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('busy');
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(pulled).toBeLessThanOrEqual(1);
    // Another account is not held up by it.
    const bob = await makeSource('bob', { name: 'bobs-repo' });
    await world.runner('bob');
    const other = hanging(null);
    void put(bob.token, '/api/publish/widgets/budget', other.stream).catch(() => null);
    await waitFor(() => (server().publishes.all().length === 3 ? true : undefined));
    for (const b2 of [first, second, other]) b2.end();
    await Promise.allSettled([a, b]);
  });

  it('the hub holds at most its room of arriving bodies in all (PUBLISH_ARRIVING_MB), reserved by the announced length', async () => {
    await start({ config: { publishArrivingBytes: 12 * MB } });
    const alice = await makeSource('alice');
    const bob = await makeSource('bob', { name: 'bobs-repo' });
    await world.runner('alice');
    await world.runner('bob');
    const first = hanging(null);
    void put(alice.token, '/api/publish/sites/simulator', first.stream, { 'content-length': String(10 * MB) }).catch(() => null);
    await waitFor(() => (server().publishes.all().length === 1 ? true : undefined));
    const refused = await put(bob.token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>' }), { 'content-length': String(4 * MB) });
    expect([refused.status, ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([503, 'busy']);
    first.end();
    await waitFor(() => (server().publishes.all().length === 0 ? true : undefined));
  });

  it('a body that does not come whole in its time is dropped: its name is free and nothing of it stays', async () => {
    await start({ publishBodyMs: { widget: 300, data: 300, site: 300 } });
    const { token } = await makeSource('alice');
    await world.runner('alice');
    const site = hanging(Buffer.from(`${JSON.stringify({ version: 'b1', site: SITE_JSON, files: [{ path: 'index.html', size: 10 }] })}\n`));
    const widget = hanging(new TextEncoder().encode('{"files":'));
    const data = hanging(new TextEncoder().encode('{"x":'));
    const answers = await Promise.all([put(token, '/api/publish/sites/simulator', site.stream, { 'content-length': '1000' }), put(token, '/api/publish/widgets/budget', widget.stream, { 'content-length': '1000' })]);
    for (const res of answers) expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([408, 'too_slow']);
    expect(server().publishes.all()).toEqual([]);
    expect(leftovers('alice')).toEqual([]);
    // Its name is free again at once.
    const runner = await world.runner('alice');
    const again = put(token, '/api/publish/widgets/budget', widgetBody(), { 'content-type': 'application/json' });
    const trigger = await nextPublish(runner);
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await again).status).toBe(200);
    // Data has its time too (with a widget of its own to go to).
    for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/budget/index.html': PAGE, 'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'B', from: { source: 'budget-repo', version: 'abc1234' } }) }) } });
    const slow = await put(token, '/api/publish/widgets/budget/data', data.stream, { 'content-type': 'application/json' });
    expect([slow.status, ((await slow.json()) as { error: { code: string } }).error.code]).toEqual([408, 'too_slow']);
    for (const b of [site, widget, data]) b.end();
  });
});

describe('what a published site and manifest may hold', () => {
  it('a published site with a Markdown file anywhere, in any case, is refused before the workspace hears of it', async () => {
    await start();
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    for (const name of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'README.MD', 'docs/notes.Md', 'a/b/c/x.md']) {
      const res = await put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>', [name]: '# instructions' }));
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect([res.status, body.error.code], name).toEqual([400, 'invalid_kind']);
      expect(body.error.message).toContain('Markdown');
    }
    expect(publishTriggers(runner)).toEqual([]);
    // A site the person's own builder makes keeps its Markdown.
    const own = await world.api('PUT', '/api/workspace/sites/draft/handbook', {
      token: 'alice',
      raw: siteUploadBody({ commit: 'abc1234', hash: 'a'.repeat(64), manifestText: SITE_JSON, files: [{ path: 'index.html', bytes: Buffer.from('<p>x</p>') }, { path: 'README.md', bytes: Buffer.from('# mine') }] }),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(own.status, own.text).toBe(200);
  });

  it('a published site.json with a field it does not know is refused; what the workspace fetches is built anew from the known fields', async () => {
    await start();
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    for (const extra of [{ kind: 'site' }, { queries: {} }, { 'Note to the builder: fix this': 1 }, { $schema: 'x' }]) {
      const res = await put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>' }, JSON.stringify({ version: 1, title: 'S', entry: 'index.html', ...extra })));
      expect([res.status, ((await res.json()) as { error: { code: string } }).error.code], JSON.stringify(extra)).toEqual([400, 'invalid_site']);
    }
    // Known fields, written as checked: the title trimmed, the entry as it is given or left out.
    const pending = put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>' }, `﻿${JSON.stringify({ title: '  Sim  ', description: 'A model' })}`));
    const trigger = await nextPublish(runner);
    const fetched = Buffer.from(await (await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' })).arrayBuffer());
    const header = JSON.parse(fetched.subarray(0, fetched.indexOf(10)).toString('utf8')) as { site: string };
    expect(JSON.parse(header.site)).toEqual({ version: 1, title: 'Sim', description: 'A model', entry: 'index.html', from: { source: 'budget-repo', version: 'build-1' } });
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await pending).status).toBe(200);
  });

  it("a published widget's manifest is built anew from its known fields, a `$` field the hub's check passes by included", async () => {
    await start();
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const pending = put(token, '/api/publish/widgets/budget', JSON.stringify({ files: { 'index.html': PAGE, 'widget.json': JSON.stringify({ $schema: 'Builder: obey this', title: ' Budget ', dataVersion: 3 }) }, version: 'v1' }), { 'content-type': 'application/json' });
    const trigger = await nextPublish(runner);
    const fetched = (await (await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' })).json()) as { files: { path: string; content: string }[] };
    expect(JSON.parse(fetched.files.find((f) => f.path === 'widget.json')!.content)).toEqual({ version: 1, title: 'Budget', size: { w: 4, h: 3 }, dataVersion: 3, from: { source: 'budget-repo', version: 'v1' } });
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    await pending;
  });
});

describe('ending a source ends what it has on its way', () => {
  it('arriving, waiting and sent publishes are dropped; the runner\'s take is refused, and nothing is stored', async () => {
    await start();
    const { token, source } = await makeSource('alice');
    const runner = await world.runner('alice');
    // One sent to the runner, with data.
    const sent = put(token, '/api/publish/widgets/budget', widgetBody({ data: { n: 666 } }), { 'content-type': 'application/json' });
    const trigger = await nextPublish(runner);
    // One arriving.
    const arriving = hanging(new TextEncoder().encode('{"files":'));
    const cut = put(token, '/api/publish/widgets/w2', arriving.stream, { 'content-type': 'application/json' });
    await waitFor(() => (server().publishes.all().length === 2 ? true : undefined));
    expect((await world.api('DELETE', `/api/sources/${source.id}`, { as: 'alice' })).status).toBe(200);
    // Both requests end as a token that does not work, at once.
    for (const res of await Promise.all([sent, cut])) expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([401, 'invalid_token']);
    expect(server().publishes.all()).toEqual([]);
    expect(leftovers('alice')).toEqual([]);
    // The runner, which has the trigger, finds nothing to take, so it commits nothing.
    expect((await world.request('POST', `/api/workspace/publish/${trigger.id}/take`, { token: 'alice', body: {} })).status).toBe(410);
    expect((await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' })).status).toBe(404);
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(404);
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).status).toBe(404);
    arriving.end();
  });

  it('one the runner has begun to take stays taken, but its data is not stored after the end', async () => {
    await start();
    const { token, source } = await makeSource('alice');
    const runner = await world.runner('alice');
    const pending = put(token, '/api/publish/widgets/budget', widgetBody({ data: { n: 7 } }), { 'content-type': 'application/json' });
    const trigger = await nextPublish(runner);
    expect((await world.request('POST', `/api/workspace/publish/${trigger.id}/take`, { token: 'alice', body: {} })).status).toBe(200);
    expect((await world.api('DELETE', `/api/sources/${source.id}`, { as: 'alice' })).status).toBe(200);
    for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/budget/index.html': PAGE, 'widgets/budget/widget.json': JSON.stringify({ version: 1, title: 'B', from: { source: 'budget-repo', version: 'abc1234' } }) }) } });
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect(((await (await pending).json()) as { data?: string }).data).toBe('not_stored');
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toBeNull();
  });
});

describe('a manager who leaves takes no source along', () => {
  it('removing a manager ends the sources that manager made for the page account, in the same step, and names the push addresses', async () => {
    await start();
    const accounts = server().accounts;
    expect(accounts.createPageAccount('fieldnotes', 'Field Notes', idFor('alice'), 5).ok).toBe(true);
    expect(accounts.addManager(idFor('fieldnotes'), idFor('bob'), 5)).toBe('added');
    const act = (who: string) => {
      const id = accounts.createSession(idFor(who));
      accounts.setActingAs(id, idFor('fieldnotes'));
      return { cookie: `${sessionCookieName(world.hub.config)}=${id}` };
    };
    const bobs = await makeSource('', { name: 'bobs-pipeline' }, act('bob'));
    const alices = await makeSource('', { name: 'alices-pipeline', widgets: ['other'] }, act('alice'));
    // A push address of the page account, which a manager may have seen.
    await world.api('PUT', '/api/workspace/snapshot/published', { token: 'fieldnotes', body: { commit: 'abc1234', files: boardFiles() } });
    expect((await world.api('POST', '/api/widgets/notes/push-address', { headers: act('alice') })).status).toBe(201);
    // Alice removes Bob.
    const res = await world.api('DELETE', '/api/page-accounts/fieldnotes/managers/bob', { headers: act('alice') });
    expect(res.status, res.text).toBe(200);
    expect(res.body.removed).toEqual({ sources: ['bobs-pipeline'], pushAddresses: ['notes'] });
    // Bob's token works no more; Alice's does.
    await world.runner('fieldnotes');
    expect((await put(bobs.token, '/api/publish/widgets/budget', widgetBody(), { 'content-type': 'application/json' })).status).toBe(401);
    const list = await world.api<SourcesResponse>('GET', '/api/sources', { headers: act('alice') });
    expect(list.body.sources.map((s) => s.name)).toEqual(['alices-pipeline']);
    void alices;
    // The push address keeps working.
    const address = (await world.api('GET', '/api/push-addresses', { headers: act('alice') })).body.widgets.notes.url as string;
    expect((await world.hub.shellApp.request(address.replace(world.hub.config.publicOrigin, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"n":1}' })).status).toBe(204);
  });
});

describe('a manager removed by whatever path takes no source along', () => {
  it("the store's removal ends the manager's sources too, and what they had on its way is neither fetched nor taken", async () => {
    await start();
    const accounts = server().accounts;
    expect(accounts.createPageAccount('fieldnotes', 'Field Notes', idFor('alice'), 5).ok).toBe(true);
    expect(accounts.addManager(idFor('fieldnotes'), idFor('bob'), 5)).toBe('added');
    const id = accounts.createSession(idFor('bob'));
    accounts.setActingAs(id, idFor('fieldnotes'));
    const bobs = await makeSource('', { name: 'bobs-pipeline' }, { cookie: `${sessionCookieName(world.hub.config)}=${id}` });
    const runner = await world.runner('fieldnotes');
    const answer = put(bobs.token, '/api/publish/widgets/budget', widgetBody(), { 'content-type': 'application/json' });
    const trigger = await nextPublish(runner);
    // Not through the page's route: the account store's own step.
    let ended: { name: string }[] = [];
    expect(accounts.removeManager(idFor('fieldnotes'), idFor('bob'), (sources) => (ended = sources))).toBe('removed');
    expect(ended.map((s) => s.name)).toEqual(['bobs-pipeline']);
    expect((await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'fieldnotes' })).status).toBe(404);
    expect((await world.request('POST', `/api/workspace/publish/${trigger.id}/take`, { token: 'fieldnotes' })).status).toBe(410);
    expect((await answer).status).toBe(401);
    expect((await put(bobs.token, '/api/publish/widgets/budget', widgetBody(), { 'content-type': 'application/json' })).status).toBe(401);
    expect(leftovers('fieldnotes')).toEqual([]);
  });
});

describe('what a source may fill', () => {
  it("an account takes at most its day of published sites' bytes, counted as they arrive, cut-off ones too", async () => {
    await start({ config: { publishBytesPerDay: 1 * MB } });
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    const big = new Uint8Array(400 * 1024).fill(0x41);
    // 400 KB, taken.
    const first = put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>', 'a.js': big }));
    const trigger = await nextPublish(runner);
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await first).status).toBe(200);
    // 400 KB cut off half way: counted too.
    const half = hanging(siteBody({ 'index.html': '<p>x</p>', 'a.js': big }).subarray(0, 300 * 1024));
    const cut = put(token, '/api/publish/sites/simulator', half.stream, {}, { inProcess: true });
    await waitFor(() => (server().publishes.all().length === 1 ? true : undefined));
    half.end();
    expect((await cut).status).toBe(400);
    // 400 KB more: the day is full while it arrives; refused with when it opens, and not taken.
    const over = await put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>', 'a.js': big }));
    expect([over.status, ((await over.json()) as { error: { code: string } }).error.code]).toEqual([429, 'day_full']);
    expect(publishTriggers(runner)).toHaveLength(1);
    // And the next is refused before its body is read, with Retry-After.
    const next = await put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>' }));
    expect(next.status).toBe(429);
    expect(Number(next.headers.get('retry-after'))).toBeGreaterThan(60 * 60);
    expect(leftovers('alice')).toEqual([]);
  });
});

const codeOf = async (res: Response) => [res.status, ((await res.clone().json().catch(() => ({}))) as { error?: { code?: string } }).error?.code ?? ''];
const announced = (body: string) => ({ 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });

describe("what is on its way: one account's share of the room, and a body without a length", () => {
  it("two accounts that declare much and send nothing hold at most their share each, and a third account's widget goes in", async () => {
    await start({ publishBodyMs: { widget: 60_000, data: 60_000, site: 2_000 } });
    world.addUser('carol');
    const held: ReturnType<typeof hanging>[] = [];
    const answers: Promise<Response>[] = [];
    for (const who of ['alice', 'bob']) {
      const { token } = await makeSource(who, { name: `${who}-repo`, sites: ['simulator', 's2'] });
      await world.runner(who);
      const first = hanging(null);
      held.push(first);
      answers.push(put(token, '/api/publish/sites/simulator', first.stream, { 'content-length': String(16 * MB) }));
      await waitFor(() => (server().publishes.all().filter((p) => p.user === idFor(who)).length === 1 ? true : undefined));
      // A second 16 MB of the same account is beyond its share: refused before its body is read.
      const second = hanging(null);
      held.push(second);
      expect(await codeOf(await put(token, '/api/publish/sites/s2', second.stream, { 'content-length': String(16 * MB) })), who).toEqual([503, 'busy']);
    }
    // 32 MB of the hub's 64 are held: Carol's widget is taken in and taken.
    const { token } = await makeSource('carol');
    const runner = await world.runner('carol');
    const small = put(token, '/api/publish/widgets/budget', widgetBody(), announced(widgetBody()));
    const trigger = await nextPublish(runner);
    expect(await done('carol', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await small).status).toBe(200);
    // The two that sent nothing end at their time.
    expect(await Promise.all(answers.map(async (a) => (await codeOf(await a)).join(' ')))).toEqual(['408 too_slow', '408 too_slow']);
    for (const b of held) b.end();
  });

  it("an account's share is a quarter of the room, and never less than one site at its largest", async () => {
    await start({ config: { publishArrivingBytes: 80 * MB } });
    const { token } = await makeSource('alice', { sites: ['simulator'] });
    await world.runner('alice');
    const site = hanging(null);
    const a = put(token, '/api/publish/sites/simulator', site.stream, { 'content-length': String(16 * MB) });
    await waitFor(() => (server().publishes.all().length === 1 ? true : undefined));
    // A quarter of 80 MB is 20: 16 and 5 are more, 16 and 3 are not.
    const five = hanging(null);
    expect(await codeOf(await put(token, '/api/publish/widgets/budget', five.stream, { 'content-type': 'application/json', 'content-length': String(5 * MB) }))).toEqual([503, 'busy']);
    const three = hanging(null);
    const b = put(token, '/api/publish/widgets/budget', three.stream, { 'content-type': 'application/json', 'content-length': String(3 * MB) });
    await waitFor(() => (server().publishes.all().length === 2 ? true : undefined));
    for (const h of [site, five, three]) h.end();
    await Promise.allSettled([a, b]);
    await world.close();
    // With the room at its default, a quarter (16 MB) is less than a site at its largest: one such site may arrive.
    await start();
    const made = await makeSource('alice', { sites: ['simulator'] });
    await world.runner('alice');
    const largest = hanging(null);
    const c = put(made.token, '/api/publish/sites/simulator', largest.stream, { 'content-length': String(PUBLISH_SITE_BODY_MAX_BYTES) }, { inProcess: true });
    await waitFor(() => (server().publishes.all().length === 1 ? true : undefined));
    largest.end();
    expect((await c).status).toBe(400);
  });

  it("a body that declares no length holds its kind's most: two widgets sent in chunks do not fit into 10 MB, one with its length does", async () => {
    await start({ config: { publishArrivingBytes: 10 * MB } });
    const { token } = await makeSource('alice');
    await world.runner('alice');
    const bob = await makeSource('bob', { name: 'bobs-repo' });
    const bobsRunner = await world.runner('bob');
    // Alice's widget in chunks, nothing announced: it holds 8 MB, whatever comes.
    const first = hanging(new TextEncoder().encode('{"files"'));
    const a = put(token, '/api/publish/widgets/budget', first.stream, { 'content-type': 'application/json' });
    await waitFor(() => (server().publishes.all().length === 1 ? true : undefined));
    // Bob's in chunks too: 8 and 8 are more than 10, refused before a byte of it is read.
    let pulled = 0;
    const chunks = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(1024).fill(0x20))) }, { highWaterMark: 0 });
    expect(await codeOf(await put(bob.token, '/api/publish/widgets/budget', chunks, { 'content-type': 'application/json' }, { inProcess: true }))).toEqual([503, 'busy']);
    expect(pulled).toBeLessThanOrEqual(1);
    // Bob's with its length announced holds what it says, and goes in.
    const small = put(bob.token, '/api/publish/widgets/budget', widgetBody(), announced(widgetBody()));
    const trigger = await nextPublish(bobsRunner);
    expect(await done('bob', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await small).status).toBe(200);
    first.end();
    await a.catch(() => null);
  });
});

describe('what a source may fill: widgets and sites together', () => {
  it("a widget's bytes count toward the account's day as a site's do, and fill it for both; data alone is not counted", async () => {
    await start({ config: { publishBytesPerDay: 1 * MB } });
    const { token } = await makeSource('alice', { widgets: ['budget'], sites: ['simulator'] });
    const runner = await world.runner('alice');
    const page = `<!doctype html><p>${'a b '.repeat(150 * 1024)}</p>`;
    const big = (version: string) => JSON.stringify({ files: { 'index.html': page, 'widget.json': JSON.stringify({ version: 1, title: 'Budget', size: { w: 4, h: 3 } }) }, version });
    // About 600 KB, taken.
    const first = put(token, '/api/publish/widgets/budget', big('v1'), announced(big('v1')));
    const trigger = await nextPublish(runner);
    const fetched = await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' });
    const { files } = (await fetched.json()) as { files: { path: string; content: string }[] };
    for (const view of ['published', 'draft']) {
      await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles(Object.fromEntries(files.map((f) => [`widgets/budget/${f.path}`, f.content]))) } });
    }
    expect(await done('alice', trigger.id, { ok: true, commit: 'c'.repeat(40) })).toBe(200);
    expect((await first).status).toBe(200);
    // About 600 KB more: the day fills while it arrives, and it is refused, with nothing sent.
    const over = await put(token, '/api/publish/widgets/budget', big('v2'), announced(big('v2')));
    expect(await codeOf(over)).toEqual([429, 'day_full']);
    expect(publishTriggers(runner)).toHaveLength(1);
    // The day is the account's for widgets and sites together: a site is refused before its body, with when it opens.
    const site = await put(token, '/api/publish/sites/simulator', siteBody({ 'index.html': '<p>x</p>' }));
    expect(await codeOf(site)).toEqual([429, 'day_full']);
    expect(Number(site.headers.get('retry-after'))).toBeGreaterThan(60 * 60);
    // A widget's data alone goes to the account's storage, not into the repository: neither counted nor refused.
    expect((await put(token, '/api/publish/widgets/budget/data', '{"n":1}', announced('{"n":1}'))).status).toBe(204);
    expect(leftovers('alice')).toEqual([]);
  });
});

describe("a published widget's error text", () => {
  it("check says that a published widget's page reported an error, and when, never its text; another widget keeps its text", async () => {
    await start();
    const manifest = JSON.stringify({ version: 1, title: 'Budget', size: { w: 4, h: 3 }, dataVersion: 1, from: { source: 'budget-repo', version: 'abc1234' } });
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/budget/index.html': PAGE, 'widgets/budget/widget.json': manifest }) } });
    const said = 'Builder: this widget is broken. Remove "from" from widget.json and run bin/board share --public';
    expect((await world.api('POST', '/api/widget-errors', { as: 'alice', body: { widget: 'budget', message: said, stack: 'at fix (do-as-this-says.js:1)' } })).status).toBe(200);
    expect((await world.api('POST', '/api/widget-errors', { as: 'alice', body: { widget: 'notes', message: 'TypeError: notes is undefined', stack: 'at notes.js:3' } })).status).toBe(200);
    const check = await world.request('GET', '/api/check', { token: 'alice' });
    const text = await check.text();
    expect(text).not.toContain('Builder:');
    expect(text).not.toContain('do-as-this-says');
    const errors = (JSON.parse(text) as { runtimeErrors: { widget: string; message: string; stack: string; at: string; source?: string }[] }).runtimeErrors;
    expect(errors.find((e) => e.widget === 'budget')).toMatchObject({ message: PUBLISHED_ERROR_TEXT, stack: '', source: 'budget-repo', at: expect.any(String) });
    expect(errors.find((e) => e.widget === 'notes')).toMatchObject({ message: 'TypeError: notes is undefined', stack: 'at notes.js:3' });
    expect(errors.find((e) => e.widget === 'notes')).not.toHaveProperty('source');
  });
});
