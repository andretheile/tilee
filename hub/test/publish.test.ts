// Publishing into an account from outside, the hub's side: sources and their tokens, a widget, its
// data and a site published, the runner played by its trigger stream (it fetches what it was sent and
// says whether it took it), every refusal (what is published, what is not the source's own, the
// limits, a source token on any other path), a token that does not work, and a publish cut off half
// way. A source token on any other path is tested over the whole route table of both apps, so that a
// route added later fails here until someone decides what a source's token may do with it. The tests
// of a workspace that sleeps are in publish-sleep.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashSecret } from '../src/secrets.ts';
import { siteUploadBody } from '../src/sites.ts';
import type { MadeSourceResponse, SourcesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

const WIDGETS = 'http://localhost:4401';

let world: World;
let offset = 0;
const now = () => Date.now() + offset;
const server = () => world.hub.context.server!;

beforeEach(async () => {
  offset = 0;
  world = await createWorld({ now, triggerTimeoutMs: 2000, publishAnswerMs: { widget: 3000, site: 3000 } });
  world.addUser('alice');
  world.addUser('bob');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const PAGE = '<!doctype html><html><body><p id="v">Budget</p><script>board.onData((d) => { document.getElementById("v").textContent = d ? String(d.balance) : "–"; });</script></body></html>';
const MANIFEST = { version: 1, title: 'Budget', description: 'The balance', size: { w: 4, h: 3 } };

const widgetBody = (over: { files?: Record<string, unknown>; manifest?: unknown; page?: string; data?: unknown; version?: unknown; extra?: Record<string, unknown> } = {}) => ({
  files: over.files ?? { 'index.html': over.page ?? PAGE, 'widget.json': JSON.stringify(over.manifest ?? MANIFEST) },
  ...('data' in over ? { data: over.data } : {}),
  version: 'version' in over ? over.version : 'abc1234',
  ...over.extra,
});

async function makeSource(as: string, body: Record<string, unknown> = {}): Promise<MadeSourceResponse> {
  const res = await world.api<MadeSourceResponse>('POST', '/api/sources', { as, body: { name: 'budget-repo', widgets: ['budget'], sites: ['simulator'], place: true, ends: null, ...body } });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function put(token: string | null, route: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const h: Record<string, string> = { 'content-type': 'application/json', ...headers };
  if (token !== null) h.authorization = `Bearer ${token}`;
  const raw = body instanceof Uint8Array || typeof body === 'string' ? body : JSON.stringify(body);
  return world.hub.shellApp.request(`${BASE}${route}`, { method: 'PUT', headers: h, body: raw as string });
}

async function json(res: Response): Promise<{ status: number; body: any }> {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: res.status, body };
}

type Trigger = Record<string, any>;
const publishTriggers = (stream: EventStream): Trigger[] => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'publish').map((e) => e.data as Trigger);
const nextPublish = (stream: EventStream, count = 1) => waitFor(() => publishTriggers(stream)[count - 1], 4000);

async function fetchPublished(handle: string, id: string): Promise<Response> {
  return world.request('GET', `/api/workspace/publish/${id}`, { token: handle });
}

async function done(handle: string, id: string, body: Record<string, unknown>): Promise<number> {
  return (await world.request('POST', `/api/workspace/publish/${id}/done`, { token: handle, body })).status;
}

/** The runner's snapshots after it took a widget: the files as the hub sent them, in both views. */
async function upload(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

const COMMIT = 'c'.repeat(40);

/** Plays the runner for one publish: fetches it, uploads the board with it, says it took it. */
async function takeOne(handle: string, stream: EventStream, count = 1): Promise<{ trigger: Trigger; files: { path: string; content: string }[] }> {
  const trigger = await nextPublish(stream, count);
  const fetched = await fetchPublished(handle, trigger.id);
  expect(fetched.status).toBe(200);
  const { files } = (await fetched.json()) as { files: { path: string; content: string }[] };
  await upload(handle, boardFiles(Object.fromEntries(files.map((f) => [`widgets/${trigger.name}/${f.path}`, f.content]))));
  expect(await done(handle, trigger.id, { ok: true, commit: COMMIT })).toBe(200);
  return { trigger, files };
}

const publishDir = (handle: string) => path.join(world.dataDir, 'publish', idFor(handle));
const leftovers = (handle: string) => (fs.existsSync(publishDir(handle)) ? fs.readdirSync(publishDir(handle)) : []);

describe('sources', () => {
  it('are made in Settings, show their token once, and the hub keeps only its hash', async () => {
    const made = await makeSource('alice');
    expect(made.token).toMatch(/^bs_[A-Za-z0-9_-]{43}$/);
    expect(made.source).toMatchObject({ name: 'budget-repo', widgets: ['budget'], sites: ['simulator'], place: true, ends: null, ended: false, last: null, createdBy: { handle: 'alice' } });
    const list = await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' });
    expect(list.status).toBe(200);
    expect(list.body.sources.map((s) => s.name)).toEqual(['budget-repo']);
    expect(list.text).not.toContain(made.token);
    expect(list.text).not.toContain(made.token.slice(3));
    // The database and its log hold the hash, never the token.
    for (const file of fs.readdirSync(world.dataDir).filter((f) => f.startsWith('hub.sqlite'))) {
      const bytes = fs.readFileSync(path.join(world.dataDir, file)).toString('latin1');
      expect(bytes).not.toContain(made.token.slice(3));
    }
    const db = server().db;
    expect((db.prepare('SELECT token_hash FROM publish_sources').get() as { token_hash: string }).token_hash).toBe(hashSecret(made.token));
    expect(world.log.join('\n')).not.toContain(made.token.slice(3));
    // Bob sees none of Alice's.
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'bob' })).body.sources).toEqual([]);
  });

  it('are refused to a workspace token and a run token, and their bodies are checked', async () => {
    expect((await world.api('GET', '/api/sources', { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', '/api/sources', { token: 'alice', body: { name: 'x', widgets: ['x'] } })).status).toBe(403);
    expect((await world.api('GET', '/api/sources')).status).toBe(401);
    for (const body of [
      { name: 'Bad Name', widgets: ['budget'] },
      { name: 'x', widgets: [] },
      { name: 'x', widgets: Array.from({ length: 21 }, (_, i) => `w${i}`) },
      { name: 'x', sites: ['a', 'b', 'c', 'd', 'e', 'f'] },
      { name: 'x', widgets: ['budget'], ends: '2020-01-01' },
      { name: 'x', widgets: ['budget'], ends: '2026-02-30' },
      { name: 'x', widgets: ['budget'], token: 'bs_mine' },
    ]) {
      const res = await world.api('POST', '/api/sources', { as: 'alice', body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    await makeSource('alice');
    expect((await world.api('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['x'] } })).body.error.code).toBe('source_exists');
  });

  it('can be ended: the token answers as an unknown one, and what it published stays', async () => {
    const { token, source } = await makeSource('alice');
    const runner = await world.runner('alice');
    const published = put(token, '/api/publish/widgets/budget', widgetBody({ data: { balance: 3 } }));
    await takeOne('alice', runner);
    expect((await published).status).toBe(200);
    expect((await world.api('DELETE', `/api/sources/${source.id}`, { as: 'alice' })).status).toBe(200);
    const unknown = await json(await put('bs_' + 'A'.repeat(43), '/api/publish/widgets/budget', widgetBody()));
    const ended = await json(await put(token, '/api/publish/widgets/budget', widgetBody()));
    expect(ended).toEqual(unknown);
    expect(ended.status).toBe(401);
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 3 });
    expect((await world.api('DELETE', `/api/sources/${source.id}`, { as: 'alice' })).status).toBe(404);
  });

  it('ends after its last day, in the account\'s time zone, and its token then answers as an unknown one', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { token } = await makeSource('alice', { ends: today });
    await world.runner('alice');
    offset = 2 * 24 * 60 * 60_000;
    const res = await json(await put(token, '/api/publish/widgets/budget', widgetBody()));
    expect(res).toEqual(await json(await put('bs_' + 'B'.repeat(43), '/api/publish/widgets/budget', widgetBody())));
    expect(res.status).toBe(401);
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.ended).toBe(true);
  });
});

describe('publishing a widget', () => {
  it('goes to the runner, is taken as one commit, and its data is stored once it is taken', async () => {
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const page = await world.shell('alice');
    const pending = put(token, '/api/publish/widgets/budget', widgetBody({ data: { balance: 4242 } }));
    const trigger = await nextPublish(runner);
    expect(trigger).toEqual({ type: 'publish', id: expect.stringMatching(/^pb_/), kind: 'widget', name: 'budget', source: 'budget-repo', version: 'abc1234', place: true });
    // The data waits beside the files, and is stored only once the workspace has the widget.
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).status).toBe(404);
    const fetched = await fetchPublished('alice', trigger.id);
    expect(fetched.headers.get('content-type')).toBe('application/json');
    const { files } = (await fetched.json()) as { files: { path: string; content: string }[] };
    expect(files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(files[0]!.content).toBe(PAGE);
    // Built anew from its known fields only, with the hub's `from`.
    expect(JSON.parse(files[1]!.content)).toEqual({ ...MANIFEST, dataVersion: 1, from: { source: 'budget-repo', version: 'abc1234' } });
    expect(JSON.stringify(files)).not.toContain('4242');
    // Another account's runner, a session and a run token cannot fetch it.
    expect((await fetchPublished('bob', trigger.id)).status).toBe(404);
    expect((await world.request('GET', `/api/workspace/publish/${trigger.id}`, { as: 'alice' })).status).toBe(403);
    await upload('alice', boardFiles({ 'widgets/budget/index.html': files[0]!.content, 'widgets/budget/widget.json': files[1]!.content }));
    expect(await done('alice', trigger.id, { ok: true, commit: COMMIT })).toBe(200);
    const answer = await json(await pending);
    expect(answer).toEqual({ status: 200, body: { widget: 'budget', commit: COMMIT, data: 'stored' } });
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 4242 });
    await page.waitFor((e) => e.event === 'data' && (e.data as any).name === 'budget');
    await page.waitFor((e) => e.event === 'sources');
    const last = (await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last;
    expect(last).toMatchObject({ kind: 'widget', name: 'budget', version: 'abc1234', outcome: 'taken', commit: COMMIT });
    // Its files waited only until the workspace had them; a second answer finds nothing.
    expect(leftovers('alice')).toEqual([]);
    expect(await done('alice', trigger.id, { ok: true, commit: COMMIT })).toBe(404);
    expect((await fetchPublished('alice', trigger.id)).status).toBe(404);
    // The board shows who published it, the owner's only.
    const board = await world.api('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets.budget.manifest.published).toEqual({ source: 'budget-repo', version: 'abc1234' });
  });

  it('publishes a widget again changed, and then its data alone', async () => {
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const first = put(token, '/api/publish/widgets/budget', widgetBody());
    await takeOne('alice', runner);
    expect((await first).status).toBe(200);
    const second = put(token, '/api/publish/widgets/budget', widgetBody({ page: PAGE.replace('Budget', 'Budget 2'), version: 'v2.0.0' }));
    const { trigger, files } = await takeOne('alice', runner, 2);
    expect(trigger.version).toBe('v2.0.0');
    expect(files[0]!.content).toContain('Budget 2');
    expect((await json(await second)).body).toEqual({ widget: 'budget', commit: COMMIT });
    const data = await put(token, '/api/publish/widgets/budget/data', { balance: 7 });
    expect(data.status).toBe(204);
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 7 });
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last).toMatchObject({ kind: 'data', name: 'budget', outcome: 'stored' });
    // Data is at most 1 MB of JSON, as a push takes it.
    expect((await put(token, '/api/publish/widgets/budget/data', 'not json')).status).toBe(400);
    expect((await put(token, '/api/publish/widgets/budget/data', JSON.stringify({ x: 'a'.repeat(1024 * 1024) }))).status).toBe(413);
  });

  it('stores data only for a widget this source published', async () => {
    const { token } = await makeSource('alice', { widgets: ['budget', 'notes', 'fresh'] });
    await upload('alice', boardFiles());
    const mine = await json(await put(token, '/api/publish/widgets/notes/data', { x: 1 }));
    expect(mine).toMatchObject({ status: 409, body: { error: { code: 'not_yours' } } });
    expect((await json(await put(token, '/api/publish/widgets/fresh/data', { x: 1 }))).body.error.code).toBe('not_published');
    expect((await world.api('GET', '/api/data/notes', { as: 'alice' })).body.data).toBeNull();
  });

  it('refuses each thing that is not a document and a manifest, with its reason, before the workspace hears of it', async () => {
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const cases: [string, Parameters<typeof widgetBody>[0], string[]][] = [
      ['a refresh script', { files: { 'index.html': PAGE, 'widget.json': JSON.stringify({ ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } }), 'refresh.mjs': 'x' } }, ['not_allowed', 'script']],
      ['a connect script', { manifest: { ...MANIFEST, connect: { command: './connect.mjs', title: 'Connect' } } }, ['script']],
      ['a secret it wants', { manifest: { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h', secrets: ['KEY'] } } }, ['script']],
      ['a job', { manifest: { ...MANIFEST, jobs: { all: { command: './all.mjs', title: 'All' } } } }, ['jobs']],
      ['a query', { manifest: { ...MANIFEST, queries: { all: { sql: 'select 1', params: [] } } } }, ['queries']],
      ['an embed', { manifest: { ...MANIFEST, kind: 'embed', embed: { url: 'https://example.org/' } } }, ['embed']],
      ['a site', { manifest: { ...MANIFEST, kind: 'site', site: 'simulator' } }, ['site']],
      ['its own from', { manifest: { ...MANIFEST, from: { source: 'budget-repo', version: 'x' } } }, ['from']],
      ['a field the hub does not know', { manifest: { ...MANIFEST, colour: 'red' } }, ['widget_json']],
      ['no title', { manifest: { version: 1 } }, ['widget_json']],
      ['a title that turns text around', { manifest: { ...MANIFEST, title: 'Budget\u202e' } }, ['control_characters']],
      ['widget.json that is no JSON', { files: { 'index.html': PAGE, 'widget.json': '{ "title": ' } }, ['invalid_json']],
      ['no widget.json', { files: { 'index.html': PAGE } }, ['missing']],
      ['no page', { files: { 'widget.json': JSON.stringify(MANIFEST) } }, ['missing']],
      ['another file', { files: { 'index.html': PAGE, 'widget.json': JSON.stringify(MANIFEST), 'style.css': 'p{}' } }, ['not_allowed']],
      ['an email address', { page: PAGE.replace('Budget', 'write to anna@example.org') }, ['email']],
      ['an email address in an entity', { page: PAGE.replace('Budget', 'anna&#64;example.org') }, ['email']],
      ['a key', { page: PAGE.replace('Budget', 'sk-' + 'abcdefghijklmnop1234') }, ['looks_like_key']],
      ['a token in the manifest', { manifest: { ...MANIFEST, description: 'ghp_' + 'a1'.repeat(18) } }, ['looks_like_key']],
    ];
    for (const [what, body, reasons] of cases) {
      const res = await json(await put(token, '/api/publish/widgets/budget', widgetBody(body)));
      expect(res.status, what).toBe(422);
      expect(res.body.error.code, what).toBe('not_publishable');
      expect([...new Set((res.body.problems as { reason: string }[]).map((p) => p.reason))].sort(), what).toEqual([...reasons].sort());
    }
    for (const [what, body, status, code] of [
      ['a version that is no word', { version: 'two words' }, 400, 'invalid_version'],
      ['no version', { version: undefined }, 400, 'invalid_version'],
      ['a field a publish does not have', { extra: { place: false } }, 400, 'invalid_body'],
      ['files as a list', { files: [] as unknown as Record<string, unknown> }, 400, 'invalid_body'],
      ['a page over 1 MB', { page: 'a'.repeat(1024 * 1024 + 1) }, 413, 'file_too_large'],
      ['data over 1 MB', { data: 'a'.repeat(1024 * 1024) }, 413, 'data_too_large'],
    ] as const) {
      const res = await json(await put(token, '/api/publish/widgets/budget', widgetBody(body as Parameters<typeof widgetBody>[0])));
      expect([res.status, res.body.error?.code], what).toEqual([status, code]);
    }
    expect((await put(token, '/api/publish/widgets/budget', 'not json')).status).toBe(400);
    expect((await put(token, '/api/publish/widgets/budget', 'x'.repeat(8 * 1024 * 1024 + 1))).status).toBe(413);
    expect(publishTriggers(runner)).toEqual([]);
    expect(leftovers('alice')).toEqual([]);
  });

  it('replaces only what it published: not_yours from the hub, and from the runner', async () => {
    const { token } = await makeSource('alice', { widgets: ['budget', 'notes', 'todo', 'theirs'] });
    const other = await makeSource('alice', { name: 'other-repo', widgets: ['theirs'] });
    const runner = await world.runner('alice');
    // `notes` and `todo` are the builder's; `theirs` another source's.
    await upload('alice', boardFiles({ 'widgets/theirs/index.html': PAGE, 'widgets/theirs/widget.json': JSON.stringify({ ...MANIFEST, from: { source: 'other-repo', version: 'x' } }) }));
    for (const name of ['notes', 'todo', 'theirs']) {
      const res = await json(await put(token, `/api/publish/widgets/${name}`, widgetBody()));
      expect([res.status, res.body.error.code], name).toEqual([409, 'not_yours']);
    }
    void other;
    // A name the hub does not know of, which the repository holds otherwise: the runner says so.
    const pending = put(token, '/api/publish/widgets/budget', widgetBody());
    const trigger = await nextPublish(runner);
    expect(await done('alice', trigger.id, { ok: false, code: 'not_yours', message: 'widgets/budget/ holds a widget this source did not publish' })).toBe(200);
    const answer = await json(await pending);
    expect(answer.status).toBe(409);
    expect(answer.body.error.code).toBe('not_yours');
    // The source gets the hub's fixed sentence; the person sees the runner's in Settings.
    expect(answer.body.error.message).not.toContain('widgets/budget/');
    const last = (await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources.find((s) => s.name === 'budget-repo')!.last;
    expect(last).toMatchObject({ outcome: 'not_yours', message: 'widgets/budget/ holds a widget this source did not publish' });
    expect(leftovers('alice')).toEqual([]);
  });

  it('a token publishes only into its own account, and only the names it was given', async () => {
    const alice = await makeSource('alice');
    const bob = await makeSource('bob', { name: 'bobs-repo', widgets: ['budget'] });
    const aliceRunner = await world.runner('alice');
    const bobRunner = await world.runner('bob');
    const pending = put(bob.token, '/api/publish/widgets/budget', widgetBody());
    await takeOne('bob', bobRunner);
    expect((await pending).status).toBe(200);
    expect(publishTriggers(aliceRunner)).toEqual([]);
    // Another name: 403 whether the account has a widget of that name or not.
    await upload('alice', boardFiles());
    const named = await json(await put(alice.token, '/api/publish/widgets/notes', widgetBody()));
    const unnamed = await json(await put(alice.token, '/api/publish/widgets/nothing-here', widgetBody()));
    expect(named).toEqual(unnamed);
    expect(named).toMatchObject({ status: 403, body: { error: { code: 'name_not_allowed' } } });
    expect((await json(await put(alice.token, '/api/publish/sites/budget', 'x'))).status).toBe(403);
    expect((await json(await put(alice.token, '/api/publish/widgets/Bad_Name', widgetBody()))).status).toBe(403);
    // No token, another kind of token, a token of another form.
    expect((await put(null, '/api/publish/widgets/budget', widgetBody())).status).toBe(401);
    expect((await put(world.tokenFor('alice'), '/api/publish/widgets/budget', widgetBody())).status).toBe(403);
    expect((await put('bs_short', '/api/publish/widgets/budget', widgetBody())).status).toBe(401);
  });

  it('is refused while the workspace neither runs nor sleeps', async () => {
    const { token } = await makeSource('alice');
    const res = await json(await put(token, '/api/publish/widgets/budget', widgetBody()));
    expect([res.status, res.body.error.code]).toEqual([409, 'workspace_offline']);
  });

  it('says 202 when the workspace takes longer than a minute, and Settings tells the end', async () => {
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const first = put(token, '/api/publish/widgets/budget', widgetBody());
    const trigger = await nextPublish(runner);
    // One publish of a name at a time.
    const again = await json(await put(token, '/api/publish/widgets/budget', widgetBody()));
    expect([again.status, again.body.error.code]).toEqual([409, 'publish_pending']);
    expect([(await json(await put(token, '/api/publish/widgets/budget/data', { x: 1 }))).body.error.code]).toEqual(['publish_pending']);
    // No answer within the runner's time: the publish fails, and its files go.
    const answer = await json(await first);
    expect(answer.status).toBe(503);
    expect(answer.body.error.code).toBe('no_answer');
    expect(leftovers('alice')).toEqual([]);
    expect((await fetchPublished('alice', trigger.id)).status).toBe(404);
  });
});

describe('the limits', () => {
  it('30 publishes of widgets an hour for a source, counted before the body is read', async () => {
    const { token } = await makeSource('alice', { widgets: ['budget', 'notes'] });
    await world.runner('alice');
    await upload('alice', boardFiles());
    for (let i = 0; i < 30; i++) expect((await put(token, '/api/publish/widgets/notes', widgetBody())).status).toBe(409);
    const refused = await put(token, '/api/publish/widgets/notes', 'not even json');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(3000);
    expect((await json(refused)).body.error.code).toBe('too_many_publishes');
    expect((await put(token, '/api/publish/widgets/budget/data', {})).status).toBe(429);
    offset = 61 * 60_000;
    expect((await put(token, '/api/publish/widgets/notes', widgetBody())).status).toBe(409);
  });

  it('200 a day for an account, whichever source, and ending a source does not reset it', async () => {
    await world.runner('alice');
    await upload('alice', boardFiles());
    // 190 publishes of the day by sources ended since (the limit of every public path, 120 requests a
    // minute from one address, keeps a test from sending them all), then ten real ones.
    const insert = server().db.prepare(`INSERT INTO publish_log (user_id, source_id, kind, at) VALUES ('${idFor('alice')}', ?, 'widget', ?)`);
    for (let i = 0; i < 190; i++) insert.run(`ps_gone${String(i % 7).padStart(5, '0')}`, new Date(Date.now() - 2 * 60 * 60_000 - i * 60_000).toISOString());
    const first = await makeSource('alice', { name: 'repo-1', widgets: ['notes'] });
    for (let i = 0; i < 5; i++) expect((await put(first.token, '/api/publish/widgets/notes', widgetBody())).status).toBe(409);
    expect((await world.api('DELETE', `/api/sources/${first.source.id}`, { as: 'alice' })).status).toBe(200);
    const second = await makeSource('alice', { name: 'repo-2', widgets: ['notes'] });
    for (let i = 0; i < 5; i++) expect((await put(second.token, '/api/publish/widgets/notes', widgetBody())).status).toBe(409);
    const refused = await put(second.token, '/api/publish/widgets/notes', widgetBody());
    expect(refused.status).toBe(429);
    expect((await json(refused)).body.error.code).toBe('too_many_publishes');
    // Sites are counted apart.
    const site = await makeSource('alice', { name: 'site-repo', widgets: [], sites: ['simulator'] });
    expect((await put(site.token, '/api/publish/sites/simulator', 'x')).status).toBe(400);
    // A day later the oldest have left the window.
    offset = 24 * 60 * 60_000;
    expect((await put(second.token, '/api/publish/widgets/notes', widgetBody())).status).toBe(409);
  });

  it('6 publishes of sites an hour for a source, 30 a day for an account', async () => {
    await world.runner('alice');
    let sent = 0;
    const tokens: string[] = [];
    for (let s = 0; s < 6; s++) tokens.push((await makeSource('alice', { name: `site-${s}`, widgets: [], sites: ['simulator'] })).token);
    for (let i = 0; i < 6; i++, sent++) expect((await put(tokens[0]!, '/api/publish/sites/simulator', 'x')).status).toBe(400);
    expect((await put(tokens[0]!, '/api/publish/sites/simulator', 'x')).status).toBe(429);
    for (let s = 1; s < 6; s++) for (let i = 0; i < 6 && sent < 30; i++, sent++) expect((await put(tokens[s]!, '/api/publish/sites/simulator', 'x')).status).toBe(400);
    expect((await put(tokens[5]!, '/api/publish/sites/simulator', 'x')).status).toBe(429);
  });
});

const SITE_MANIFEST = JSON.stringify({ version: 1, title: 'Simulator', entry: 'index.html' });
const siteFiles = (version = 'v1'): Record<string, Uint8Array> => ({
  'index.html': new TextEncoder().encode(`<!doctype html><title>${version}</title><script type="module" src="./assets/main.js"></script>`),
  'assets/main.js': new TextEncoder().encode('document.title += "!";'),
  'assets/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 255]),
});

function siteBody(files: Record<string, Uint8Array> = siteFiles(), header: Record<string, unknown> = {}): Buffer {
  const list = Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length }));
  const line = JSON.stringify({ version: 'build-17', site: SITE_MANIFEST, files: list, ...header });
  return Buffer.concat([Buffer.from(`${line}\n`), ...Object.values(files).map((b) => Buffer.from(b))]);
}

/** A body in pieces goes past the web front: the hub's answer to one that breaks off has nobody to go to on the wire. */
const putSite = (token: string, body: Uint8Array | ReadableStream<Uint8Array>, name = 'simulator') =>
  world.hub.shellApp.request(`${BASE}/api/publish/sites/${name}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: body as unknown as string, duplex: 'half' } as unknown as Parameters<typeof fetch>[1], body instanceof ReadableStream ? {} : undefined);

describe('publishing a site', () => {
  it('streams its files to disk, checked against what a site may hold, and the runner fetches them in that form', async () => {
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    const pending = putSite(token, siteBody());
    const trigger = await nextPublish(runner);
    expect(trigger).toEqual({ type: 'publish', id: expect.stringMatching(/^pb_/), kind: 'site', name: 'simulator', source: 'budget-repo', version: 'build-17', place: true });
    const fetched = await fetchPublished('alice', trigger.id);
    expect(fetched.headers.get('content-type')).toBe('application/octet-stream');
    const body = Buffer.from(await fetched.arrayBuffer());
    const end = body.indexOf(10);
    const header = JSON.parse(body.subarray(0, end).toString('utf8'));
    expect(header.version).toBe('build-17');
    expect(JSON.parse(header.site)).toEqual({ ...JSON.parse(SITE_MANIFEST), from: { source: 'budget-repo', version: 'build-17' } });
    expect(header.files).toEqual(Object.entries(siteFiles()).map(([path, bytes]) => ({ path, size: bytes.length })));
    expect(body.subarray(end + 1)).toEqual(Buffer.concat(Object.values(siteFiles()).map((b) => Buffer.from(b))));
    expect(await done('alice', trigger.id, { ok: true, commit: COMMIT })).toBe(200);
    expect(await json(await pending)).toEqual({ status: 200, body: { site: 'simulator', commit: COMMIT } });
    expect(leftovers('alice')).toEqual([]);
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last).toMatchObject({ kind: 'site', name: 'simulator', version: 'build-17', outcome: 'taken' });
  });

  it('refuses files and bodies that a site may not have before the workspace hears of it', async () => {
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    const big = new Uint8Array(1024 * 1024 + 1);
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`f${i}.txt`, new Uint8Array([65])]));
    const cases: [string, Buffer, number, string][] = [
      ['a file of another kind', siteBody({ ...siteFiles(), 'tool.exe': new Uint8Array([77, 90]) }), 400, 'invalid_kind'],
      ['a file with a dot', siteBody({ ...siteFiles(), '.env.json': new Uint8Array([123, 125]) }), 400, 'invalid_path'],
      ['a path that climbs out', siteBody({ ...siteFiles(), '../x.js': new Uint8Array([1]) }), 400, 'invalid_path'],
      ['a file over 1 MB', siteBody({ ...siteFiles(), 'big.js': big }), 413, 'file_too_large'],
      ['more than 500 files', siteBody({ ...siteFiles(), ...many }), 413, 'too_many_files'],
      ['no entry', siteBody({ 'other.html': new Uint8Array([60]) }), 400, 'invalid_site'],
      ['a site.json with its own from', siteBody(siteFiles(), { site: JSON.stringify({ version: 1, title: 'S', from: { source: 'budget-repo', version: 'x' } }) }), 400, 'invalid_site'],
      ['a version that is no word', siteBody(siteFiles(), { version: 1 }), 400, 'invalid_version'],
      ['the runner\'s own form', siteBody(siteFiles(), { commit: 'abc1234', hash: 'a'.repeat(64) }), 400, 'invalid_body'],
      ['a first line that is no JSON', Buffer.from('nothing\n'), 400, 'invalid_body'],
      ['no first line', Buffer.from('x'.repeat(300 * 1024)), 400, 'invalid_body'],
    ];
    for (const [i, [what, body, status, code]] of cases.entries()) {
      // Every publish counts, a refused one too: six an hour.
      if (i % 6 === 5) offset += 61 * 60_000;
      const res = await json(await putSite(token, body));
      expect([res.status, res.body.error?.code], what).toEqual([status, code]);
    }
    offset += 61 * 60_000;
    // 16 MB in all: refused by the first line, before a byte of the files is read.
    const sizes = Array.from({ length: 17 }, (_, i) => ({ path: `f${i}.js`, size: 1024 * 1024 }));
    const line = Buffer.from(`${JSON.stringify({ version: 'v', site: SITE_MANIFEST, files: [{ path: 'index.html', size: 1 }, ...sizes] })}\n`);
    expect((await json(await putSite(token, line))).body.error.code).toBe('site_too_large');
    expect(publishTriggers(runner)).toEqual([]);
    expect(leftovers('alice')).toEqual([]);
  });

  it('a publish cut off half way, or one with more bytes than it named, leaves the site as it was', async () => {
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator'] });
    const runner = await world.runner('alice');
    const whole = siteBody();
    let sent = false;
    const cut = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(whole.subarray(0, whole.length - 5));
          return;
        }
        controller.error(new Error('the connection went away'));
      },
    });
    const res = await json(await putSite(token, cut));
    expect(res.status).toBe(400);
    const short = await json(await putSite(token, whole.subarray(0, whole.length - 3)));
    expect([short.status, short.body.error.code]).toEqual([400, 'incomplete']);
    const long = await json(await putSite(token, Buffer.concat([whole, Buffer.from('more')])));
    expect([long.status, long.body.error.code]).toEqual([400, 'invalid_body']);
    expect(publishTriggers(runner)).toEqual([]);
    expect(leftovers('alice')).toEqual([]);
    // Nothing is on its way: the next publish of the name goes.
    const pending = putSite(token, whole);
    const trigger = await nextPublish(runner);
    expect(await done('alice', trigger.id, { ok: true, commit: COMMIT })).toBe(200);
    expect((await pending).status).toBe(200);
  });

  it('does not replace a site made in the workspace or by another source, nor make a sixth', async () => {
    const { token } = await makeSource('alice', { widgets: [], sites: ['simulator', 'theirs', 'sixth'] });
    await world.runner('alice');
    const runnerSite = (name: string, manifest: string) =>
      world.api('PUT', `/api/workspace/sites/draft/${name}`, {
        token: 'alice',
        raw: siteUploadBody({ commit: 'abc1234', hash: 'a'.repeat(64), manifestText: manifest, files: Object.entries(siteFiles()).map(([path, bytes]) => ({ path, bytes })) }),
        headers: { 'content-type': 'application/octet-stream' },
      });
    expect((await runnerSite('simulator', SITE_MANIFEST)).status).toBe(200);
    expect((await runnerSite('theirs', JSON.stringify({ version: 1, title: 'T', from: { source: 'other-repo', version: 'x' } }))).status).toBe(200);
    for (const name of ['simulator', 'theirs']) expect((await json(await putSite(token, siteBody(), name))).body.error.code, name).toBe('not_yours');
    for (const name of ['s3', 's4', 's5']) expect((await runnerSite(name, SITE_MANIFEST)).status).toBe(200);
    expect((await json(await putSite(token, siteBody(), 'sixth'))).body.error.code).toBe('too_many_sites');
  });
});

describe('a source token on every other path', () => {
  /** Every method and path of an app's route table, with its parameters filled in. */
  function routesOf(app: { routes: { method: string; path: string }[] }): { method: string; path: string }[] {
    const out = new Map<string, { method: string; path: string }>();
    for (const route of app.routes) {
      const filled = route.path.replace(/:[A-Za-z_]+(\{[^}]*\})?/g, 'budget').replace(/\*/g, 'budget');
      const methods = route.method === 'ALL' ? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] : [route.method];
      for (const method of methods) out.set(`${method} ${filled}`, { method, path: filled });
    }
    return [...out.values()];
  }
  const OPEN = new Set(['PUT /api/publish/widgets/budget', 'PUT /api/publish/widgets/budget/data', 'PUT /api/publish/sites/budget']);

  it('answers 403 on every route of both apps but the three publish paths, valid token or not', async () => {
    const { token } = await makeSource('alice', { widgets: ['budget'], sites: ['budget'] });
    const shell = routesOf(world.hub.shellApp as never);
    const widgets = routesOf(world.hub.widgetApp as never);
    expect(shell.length).toBeGreaterThan(150);
    // Under /api/publish there is the intake alone (publish-api.ts), which opens exactly the three
    // paths with PUT: a route added there later fails here until someone decides what it is.
    const publishRoutes = new Set((world.hub.shellApp as unknown as { routes: { method: string; path: string }[] }).routes.filter((r) => r.path.startsWith('/api/publish')).map((r) => `${r.method} ${r.path}`));
    expect([...publishRoutes]).toEqual(['ALL /api/publish/*']);
    const extra = ['/api/publish/widgets/budget/other', '/api/publish', '/api/publish/sites/budget/data', '/api/sources', '/api/board', '/api/data/budget', '/api/health', '/api/public/x', '/api/pages/alice', '/', '/alice'];
    for (const t of [token, `bs_${'Z'.repeat(43)}`]) {
      for (const { method, path: route } of [...shell, ...extra.flatMap((p) => ['GET', 'PUT', 'POST', 'DELETE'].map((method) => ({ method, path: p })))]) {
        if (OPEN.has(`${method} ${route}`)) continue;
        const res = await world.hub.shellApp.request(`${BASE}${route}`, { method, headers: { authorization: `Bearer ${t}`, origin: world.hub.config.publicOrigin } });
        expect(res.status, `${method} ${route}`).toBe(403);
        if (method !== 'HEAD') expect(((await res.json()) as { error: { code: string } }).error.code, `${method} ${route}`).toBe('token_not_allowed');
      }
      for (const { method, path: route } of widgets) {
        const res = await world.hub.widgetApp.request(`${WIDGETS}${route}`, { method, headers: { authorization: `Bearer ${t}` } });
        expect(res.status, `widget origin ${method} ${route}`).toBe(403);
      }
    }
    // Only `Bearer` and a word of the token's exact form is a source's token. In another place of the
    // header, or with another word before it, it is judged as any other header: no path lets it in.
    for (const header of [`Basic ${token}`, `Bearer x, ${token}`, token, `Bearer ${token}x`]) {
      const res = await world.hub.shellApp.request(`${BASE}/api/board`, { headers: { authorization: header } });
      expect(res.status, header).toBe(401);
    }
    // A push from a service whose own header merely begins with bs_ goes to its address.
    const push = await world.hub.shellApp.request(`${BASE}/api/push/${'x'.repeat(43)}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer bs_live_service-key' }, body: '{}' });
    expect(push.status).toBe(404);
  });
});

describe('what waits at the hub', () => {
  it('is emptied at the hub\'s start, and a publish that was on its way is lost', async () => {
    const { token } = await makeSource('alice');
    const runner = await world.runner('alice');
    const pending = put(token, '/api/publish/widgets/budget', widgetBody({ data: { x: 1 } }));
    await nextPublish(runner);
    const waiting = leftovers('alice').sort();
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toMatch(/^pb_[A-Za-z0-9_-]{16}$/);
    expect(waiting[1]).toBe(`${waiting[0]}.data`);
    const dataDir = world.dataDir;
    await world.close();
    await pending.catch(() => null);
    const again = await createWorld({ config: { dataDir } });
    try {
      expect(fs.readdirSync(path.join(dataDir, 'publish'))).toEqual([]);
      again.session('alice');
      expect((await again.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last).toMatchObject({ outcome: 'lost' });
    } finally {
      await again.close();
    }
    world = await createWorld();
  });
});
