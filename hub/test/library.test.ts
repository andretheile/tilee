// The library and the gallery on the hub: who may do what, the starters as entries, prepared
// copies, offering, withdrawing and removing, taking, the offer cards, the ideas, the administrator's
// commands and the reserved handle. The searches are library-search.test.ts, the preview documents
// library-preview.test.ts.

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { listStarters, renderTolerant } from '../../gallery/render.mjs';
import { runAdmin } from '../src/admin-commands.ts';
import { answerPartsJson, answerPartsOf, withoutContents } from '../src/chat.ts';
import { isReservedHandle, LIBRARY_CONSENT_VERSION, RESERVED_HANDLES, type LibraryEntry, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);

async function setUp(): Promise<World> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
  return world;
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = d?.count ?? "–"; });</script></body></html>\n';
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };
const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count');\nconsole.log(await res.text());\n";

function files(extra: Record<string, string> = {}, manifest: Record<string, unknown> = MANIFEST) {
  const out: Record<string, string> = { 'index.html': PAGE, 'widget.json': `${JSON.stringify(manifest, null, 2)}\n`, 'example.json': '{ "count": 3 }\n', ...extra };
  return Object.entries(out).map(([p, content]) => ({ path: p, content }));
}

const HASH = 'a'.repeat(64);
const upload = (handle: string, widget: string, copy = files(), problems: unknown[] = [], hash = HASH) =>
  world.api('PUT', `/api/workspace/offers/${widget}`, { token: handle, body: { commit: 'abc1234', files: copy, problems, hash } });
const prepared = (handle: string, widget: string) => world.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: handle });

/** Uploads a copy and offers it as the owner would, after looking at it in the dialog. */
async function offer(handle: string, widget: string, copy = files(), as = handle): Promise<LibraryEntryFull> {
  expect((await upload(handle, widget, copy)).status).toBe(200);
  const shown = await prepared(as, widget);
  expect(shown.status).toBe(200);
  expect(shown.body.problems).toEqual([]);
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as, body: { widget, consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const rows = (sql: string, ...params: string[]) => {
  const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as Record<string, any>[];
  } finally {
    db.close();
  }
};

type RunToken = { token: string; run: string };
async function runTokens(): Promise<{ runner: EventStream; token: (conversation: 'builder' | 'assistant') => Promise<RunToken>; routine: () => Promise<RunToken>; end: (run: string) => Promise<void> }> {
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  const runner = await world.runner('alice');
  const triggerOf = (run: string) => waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'agent-run' && t.run === run));
  return {
    runner,
    async token(conversation) {
      const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Add a tally', conversation } });
      expect(sent.status).toBe(202);
      const trigger = await triggerOf(sent.body.run.id);
      return { token: trigger.runToken as string, run: sent.body.run.id as string };
    },
    async routine() {
      const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
      const started = await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' });
      const trigger = await triggerOf(started.body.run.id);
      expect(trigger).toMatchObject({ origin: 'routine' });
      return { token: trigger.runToken as string, run: started.body.run.id as string };
    },
    async end(run) {
      expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: '' }] } })).status).toBe(200);
    },
  };
}

// Every path of the library and the gallery, with a body that would pass its checks.
const PATHS: [string, string, unknown?][] = [
  ['GET', '/api/library'],
  ['GET', '/api/library?q=weather'],
  ['GET', '/api/library/st_todo'],
  ['GET', '/api/library/prepared/tally'],
  ['GET', '/api/library/standing/tally'],
  ['POST', '/api/library', { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: HASH }],
  ['DELETE', '/api/library/le_aaaaaaaaaaaa'],
  ['POST', '/api/library/st_todo/take', { as: null, version: 1 }],
  ['POST', '/api/library/check', { widget: 'tally', files: [] }],
  ['GET', '/api/gallery/ideas'],
  ['GET', '/api/workspace/offers'],
  ['PUT', '/api/workspace/offers/tally', { commit: 'abc1234', files: [], hash: HASH }],
  ['DELETE', '/api/workspace/offers/tally'],
  ['POST', '/api/workspace/runs/run_x/offers', { offers: [{ entry: 'st_todo', sentence: 'Fits.' }] }],
];

describe('who may do what', () => {
  it('nobody without a session sees anything of the library or the gallery', async () => {
    await setUp();
    for (const [method, p, body] of PATHS) {
      const res = await world.api(method, p, { body });
      expect([401], `${method} ${p}`).toContain(res.status);
      expect(res.text, `${method} ${p}`).not.toMatch(/st_todo|Tally|starter/);
    }
    // A session that ended is no session.
    world.session('alice');
    const shown = await world.api('GET', '/api/library', { as: 'alice' });
    expect(shown.status).toBe(200);
    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBe(200);
    expect((await world.api('GET', '/api/library', { as: 'alice' })).status).toBe(401);
  });

  it('a workspace token may only upload and list its prepared copies', async () => {
    await setUp();
    for (const [method, p, body] of PATHS) {
      const res = await world.api(method, p, { token: 'alice', body });
      if (p.startsWith('/api/workspace/offers')) expect(res.status, `${method} ${p}`).toBe(200);
      else {
        expect(res.status, `${method} ${p}`).toBe(403);
        expect(res.body.error.code, `${method} ${p}`).toBe('token_not_allowed');
      }
    }
  });

  it('an assistant\'s and a routine\'s run token get 403 on every path here', async () => {
    await setUp();
    const runs = await runTokens();
    // One assistant run at a time: the routine's first, then the chat's.
    for (const start of [() => runs.routine(), () => runs.token('assistant')]) {
      const { token, run } = await start();
      for (const [method, p, body] of PATHS) {
        const res = await world.api(method, p, { headers: { authorization: `Bearer ${token}` }, body });
        expect(res.status, `${method} ${p}`).toBe(403);
        expect(res.body.error.code, `${method} ${p}`).toBe('token_not_allowed');
      }
      await runs.end(run);
    }
  });

  it('a builder\'s run token reads, searches, checks and offers cards, and never offers, takes or withdraws', async () => {
    await setUp();
    const runs = await runTokens();
    const { token, run } = await runs.token('builder');
    const as = { headers: { authorization: `Bearer ${token}` } };
    expect((await world.api('GET', '/api/library', as)).status).toBe(200);
    expect((await world.api('GET', '/api/library?q=weather', as)).status).toBe(200);
    const entry = await world.api<LibraryEntryFull>('GET', '/api/library/st_weather', as);
    expect(entry.status).toBe(200);
    // A run gets no preview address: that is for a signed-in viewer.
    expect(entry.body.preview).toBeUndefined();
    expect(entry.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'refresh.mjs']);
    expect((await world.api('POST', '/api/library/check', { ...as, body: { widget: 'tally', files: files() } })).body).toEqual({ problems: [], warnings: [], project: null, offered: null });
    // A field on the cover and a large default size: warnings, and no fault.
    const loud = files({ 'index.html': PAGE.replace('<p id="v">', '<form><input aria-label="Count"></form><p id="v">') }, { ...MANIFEST, size: { w: 6, h: 5 } });
    const checked = await world.api('POST', '/api/library/check', { ...as, body: { widget: 'tally', files: loud } });
    expect(checked.body.problems).toEqual([]);
    expect(checked.body.warnings.map((w: { file: string; line: number | null; reason: string }) => [w.file, w.line, w.reason])).toEqual([
      ['index.html', 1, 'cover_field'],
      ['index.html', 1, 'cover_field'],
      ['widget.json', null, 'cover_size'],
    ]);
    expect(checked.body.warnings[1]).toMatchObject({ message: expect.stringContaining('<input type="text"> is outside t-detail'), messageSaid: { code: 'library.warning.cover_field', values: { element: '<input type="text">' } } });
    expect(checked.body.warnings[2].message).toBe('The default size 6x5 is larger than 4x4. At rest a tile shows only what matters most: 3x2 for a figure, 3x3 for a short list, a chart at most 6x4.');
    expect((await world.api('POST', `/api/workspace/runs/${run}/offers`, { ...as, body: { offers: [{ entry: 'st_weather', sentence: 'It shows the weather.' }] } })).status).toBe(200);
    for (const [method, p, body] of PATHS.filter(([m, p]) => ['/api/library/prepared/tally', '/api/library/standing/tally', '/api/library/le_aaaaaaaaaaaa', '/api/library/st_todo/take', '/api/gallery/ideas', '/api/workspace/offers', '/api/workspace/offers/tally'].includes(p) || (m === 'POST' && p === '/api/library'))) {
      const res = await world.api(method, p, { ...as, body });
      expect(res.status, `${method} ${p}`).toBe(403);
      expect(res.body.error.code, `${method} ${p}`).toBe('token_not_allowed');
    }
  });

  it('warnings about the cover show in the offer dialog and stop no offer', async () => {
    await setUp();
    const copy = files({ 'index.html': PAGE.replace('<p id="v">', '<textarea aria-label="Note"></textarea><p id="v">') }, { ...MANIFEST, size: { w: 5, h: 3 } });
    expect((await upload('alice', 'tally', copy)).status).toBe(200);
    const shown = await prepared('alice', 'tally');
    expect(shown.body.problems).toEqual([]);
    expect(shown.body.warnings?.map((w) => w.reason)).toEqual(['cover_field', 'cover_size']);
    const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(made.status, made.text).toBe(201);
  });

  it('a person acting for a page account offers, takes and withdraws under that account\'s name', async () => {
    await setUp();
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'clubhouse', name: 'The Clubhouse' } })).status).toBe(201);
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'clubhouse' } })).status).toBe(200);
    const made = await offer('clubhouse', 'tally', files(), 'alice');
    expect(made).toMatchObject({ by: { name: 'The Clubhouse' }, mine: true });
    // The consent is recorded with the person who saw it.
    expect(rows('SELECT offered_by, consent FROM library_versions')).toEqual([{ offered_by: idFor('alice'), consent: LIBRARY_CONSENT_VERSION }]);
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'alice' })).status).toBe(200);
  });
});

describe('the starters and the ideas', () => {
  it('are listed as entries: st_<name>, the version of starter.json, by APP_NAME, in the asker\'s language', async () => {
    await setUp();
    const list = await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'alice' });
    const starters = list.body.entries.filter((e) => e.starter);
    expect(starters.map((e) => e.id)).toEqual(listStarters().map((n) => `st_${n}`));
    expect(starters.length).toBeGreaterThanOrEqual(12);
    const weather = starters.find((e) => e.id === 'st_weather')!;
    expect(weather).toMatchObject({ version: 1, title: 'Weather', by: { name: world.hub.config.appName }, hasScript: true, contacts: ['api.open-meteo.com'], wantsSecrets: [], mine: false, starter: true, widget: 'weather', offeredAt: null, taken: 0 });
    expect(weather.preview).toMatch(new RegExp(`^${world.hub.config.widgetOrigin}/l/[A-Za-z0-9_-]+/$`));
    const german = await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library?lang=de', { as: 'alice' });
    expect(german.body.entries.find((e) => e.id === 'st_weather')?.title).toBe('Wetter');
    // The account's language when the page names none.
    expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } })).status).toBe(200);
    const full = await world.api<LibraryEntryFull>('GET', '/api/library/st_todo', { as: 'bob' });
    expect(full.body.files.find((f) => f.path === 'widget.json')?.content).toContain('"from"');
    expect(JSON.parse(full.body.files.find((f) => f.path === 'widget.json')!.content)).toMatchObject({ from: { entry: 'st_todo', version: 1, by: world.hub.config.appName } });
    // The files a take writes: the page holds both languages, in its strings block.
    expect(full.body.files.find((f) => f.path === 'index.html')?.content).toContain('<script type="application/json" data-board-strings>');
    expect(full.body.example).not.toBeNull();
  });

  it('an administrator hides one and brings it back; a starter cannot be withdrawn or offered', async () => {
    await setUp();
    const out: string[] = [];
    const io = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
    expect(runAdmin(['library', 'remove', 'st_todo'], world.hub.config, io)).toBe(0);
    const ids = async () => (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'alice' })).body.entries.map((e) => e.id);
    expect(await ids()).not.toContain('st_todo');
    expect((await world.api('GET', '/api/library/st_todo', { as: 'alice' })).status).toBe(404);
    expect((await world.api('POST', '/api/library/st_todo/take', { as: 'alice', body: { version: 1 } })).status).toBe(404);
    out.length = 0;
    expect(runAdmin(['library', 'list'], world.hub.config, io)).toBe(0);
    expect(out.find((l) => l.includes('st_todo'))).toContain('[HIDDEN]');
    expect(runAdmin(['library', 'restore', 'st_todo'], world.hub.config, io)).toBe(0);
    expect(await ids()).toContain('st_todo');
    expect((await world.api('DELETE', '/api/library/st_todo', { as: 'alice' })).status).toBe(404);
    expect(runAdmin(['library', 'remove', 'st_nothing'], world.hub.config, io)).toBe(1);
    expect(runAdmin(['library', 'remove', 'nonsense'], world.hub.config, io)).toBe(1);
    expect(runAdmin(['library'], world.hub.config, io)).toBe(2);
  });

  it('the ideas, in both languages', async () => {
    await setUp();
    const en = await world.api<{ ideas: { id: string; title: string; needs: string | null }[] }>('GET', '/api/gallery/ideas', { as: 'alice' });
    const de = await world.api<{ ideas: { id: string; title: string }[] }>('GET', '/api/gallery/ideas?lang=de', { as: 'alice' });
    expect(en.body.ideas.length).toBeGreaterThanOrEqual(24);
    expect(de.body.ideas.map((i) => i.id)).toEqual(en.body.ideas.map((i) => i.id));
    expect(de.body.ideas[0]?.title).not.toBe(en.body.ideas[0]?.title);
    expect(en.body.ideas.some((i) => i.needs !== null)).toBe(true);
  });

  it('the handle gallery is reserved', () => {
    expect(RESERVED_HANDLES).toContain('gallery');
    expect(isReservedHandle('gallery')).toBe(true);
  });
});

describe('prepared copies', () => {
  it('the runner uploads one; the owner alone sees it, judged, with its hash and its preview', async () => {
    await setUp();
    const events = await world.shell('alice');
    expect((await upload('alice', 'tally')).status).toBe(200);
    await waitFor(() => events.events.find((e) => e.event === 'offers'));
    expect((await world.api('GET', '/api/workspace/offers', { token: 'alice' })).body).toEqual({ offers: [{ widget: 'tally', hash: HASH }] });
    const shown = await prepared('alice', 'tally');
    expect(shown.body).toMatchObject({ widget: 'tally', commit: 'abc1234', title: 'Tally', description: 'Counts what you tap', example: { count: 3 }, problems: [], hasScript: false, entry: null });
    expect(shown.body.preview).toMatch(/\/l\/[A-Za-z0-9_-]+\/$/);
    // Nobody else's.
    expect((await prepared('bob', 'tally')).status).toBe(404);
    expect((await world.api('DELETE', '/api/workspace/offers/tally', { token: 'alice' })).status).toBe(200);
    expect((await prepared('alice', 'tally')).status).toBe(404);
  });

  it('only the files a prepared copy may hold, each at most 256 KB, at most 512 KB together, at most 50 copies', async () => {
    await setUp();
    for (const name of ['notes.txt', '../x', 'refresh.mjs/x', 'widgets/a/index.html', 'example.json.bak', '.hidden']) {
      const res = await upload('alice', 'tally', [...files(), { path: name, content: 'x' }]);
      expect(res.status, name).toBe(400);
      expect(res.body.error.code).toBe('invalid_path');
    }
    expect((await upload('alice', 'tally', [...files(), { path: 'index.html', content: 'again' }])).status).toBe(400);
    expect((await upload('alice', 'tally', files({ 'refresh.mjs': 'x'.repeat(256 * 1024 + 1) }))).status).toBe(413);
    const big = 'y'.repeat(200 * 1024);
    expect((await upload('alice', 'tally', files({ 'index.html': big, 'refresh.mjs': big, 'connect.mjs': big }))).status).toBe(413);
    expect((await world.api('PUT', '/api/workspace/offers/Not_A_Name', { token: 'alice', body: { commit: 'abc1234', files: [], hash: HASH } })).status).toBe(400);
    for (let i = 0; i < 50; i++) expect((await upload('alice', `w${i}`)).status).toBe(200);
    const over = await upload('alice', 'w50');
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('too_many_prepared');
    expect((await upload('alice', 'w49')).status).toBe(200);
  });

  it('the runner\'s faults go with the copy and are said in both languages\' codes', async () => {
    await setUp();
    await upload('alice', 'tally', files(), [{ file: 'example.json', line: 2, reason: 'secret_value', secret: 'TALLY_KEY' }, { file: 'notes.txt', line: null, reason: 'not_allowed' }, { file: 'x', reason: 'made_up' }]);
    const shown = await prepared('alice', 'tally');
    expect(shown.body.problems.map((p) => [p.file, p.line, p.reason, p.messageSaid?.code])).toEqual([
      ['example.json', 2, 'secret_value', 'library.problem.secret_value'],
      ['notes.txt', null, 'not_allowed', 'library.problem.not_allowed'],
    ]);
  });
});

describe('offering', () => {
  it('makes an entry of exactly the bytes shown, with the consent\'s version, the time and the account', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files({ 'refresh.mjs': SCRIPT }, { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h', secrets: ['TALLY_KEY'] } }));
    expect(made).toMatchObject({ id: expect.stringMatching(/^le_[A-Za-z0-9_-]{12}$/), version: 1, title: 'Tally', by: { name: 'Alice Example' }, hasScript: true, contacts: ['api.example.org'], wantsSecrets: ['TALLY_KEY'], mine: true, starter: false, widget: 'tally', taken: 0 });
    expect(made.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'refresh.mjs']);
    expect(made.example).toEqual({ count: 3 });
    const [version] = rows('SELECT consent, offered_by, offered_at, shown FROM library_versions');
    expect(version).toMatchObject({ consent: LIBRARY_CONSENT_VERSION, offered_by: idFor('alice') });
    expect(Date.parse(version!.offered_at)).toBeGreaterThan(Date.now() - 60_000);
    // Bob sees it, with alice's name, not as his.
    const seen = await world.api<LibraryEntryFull>('GET', `/api/library/${made.id}`, { as: 'bob' });
    expect(seen.body).toMatchObject({ id: made.id, mine: false, by: { name: 'Alice Example' } });
    // A second offer of the same widget is the next version of the same entry.
    await upload('alice', 'tally', files({ 'example.json': '{ "count": 4 }' }), [], 'b'.repeat(64));
    // The copy that was offered is the entry as it is; the changed one is not, and says which entry it would change.
    const shown = await prepared('alice', 'tally');
    expect(shown.body.entry).toMatchObject({ id: made.id, version: 1, same: false, removed: false });
    expect(Date.parse(shown.body.preparedAt)).toBeGreaterThan(Date.now() - 60_000);
    // What it changes against version 1, in facts: the refresh script and its secret go, the example changes.
    expect(shown.body.changes).toEqual({
      since: 1,
      page: false,
      scripts: [{ path: 'refresh.mjs', kind: 'refresh', change: 'removed' }],
      secretsAdded: [],
      secretsRemoved: ['TALLY_KEY'],
      hostsAdded: [],
      dataVersion: null,
      card: false,
      example: true,
      playbook: false,
    });
    // Without a history the tile's last change is not known; with one, it is its newest commit's time.
    expect(shown.body.tileChangedAt).toBeNull();
    const at = '2026-12-15T10:00:00.000Z';
    const history = { head: 'abc1234', commits: [{ sha: 'abc1234', message: 'Tally', at, author: 'agent', widgets: ['tally'] }], widgets: { tally: [{ sha: 'abc1234', message: 'Tally', at, author: 'agent' }] } };
    expect((await world.api('PUT', '/api/workspace/history', { token: 'alice', body: history })).status).toBe(200);
    expect((await prepared('alice', 'tally')).body.tileChangedAt).toBe(at);
    const next = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(next.body).toMatchObject({ id: made.id, version: 2, hasScript: false, example: { count: 4 } });
    expect((await prepared('alice', 'tally')).body).toMatchObject({ entry: { id: made.id, version: 2, same: true }, changes: null });
    // Nothing prepared any more: the 404 still names the entry, for the Share dialog.
    expect((await world.api('DELETE', '/api/workspace/offers/tally', { token: 'alice' })).status).toBe(200);
    const none = await world.api<{ error: { code: string }; entry: unknown }>('GET', '/api/library/prepared/tally', { as: 'alice' });
    expect(none.status).toBe(404);
    expect(none.body).toMatchObject({ error: { code: 'not_prepared' }, entry: { id: made.id, version: 2, same: false, removed: false }, tileChangedAt: at });
    // The version before keeps its record, without its files.
    expect(rows('SELECT version, files FROM library_versions ORDER BY version')).toEqual([
      { version: 1, files: '[]' },
      { version: 2, files: expect.stringContaining('index.html') },
    ]);
  });

  it('a copy that changed after it was shown is refused with the new one (409 changed)', async () => {
    await setUp();
    await upload('alice', 'tally');
    const shown = await prepared('alice', 'tally');
    await upload('alice', 'tally', files({ 'example.json': '{ "count": 99 }' }), [], 'c'.repeat(64));
    const refused = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('changed');
    expect(refused.body.prepared.example).toEqual({ count: 99 });
    expect(refused.body.prepared.shown).not.toBe(shown.body.shown);
    expect(rows('SELECT id FROM library_entries')).toEqual([]);
  });

  it('a copy with a fault is refused with the same list (422), and nobody can wave it through', async () => {
    await setUp();
    // The owner's own data is in the example.
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: { 'board.json': '{"version":1}', 'widgets/tally/widget.json': '{"title":"Tally"}', 'widgets/tally/index.html': PAGE } } });
    expect((await world.api('PUT', '/api/data/tally', { as: 'alice', body: { count: 3, owner: 'Alice in Wonderland' } })).status).toBe(200);
    await upload('alice', 'tally', files({ 'example.json': '{\n  "count": 3,\n  "owner": "Alice in Wonderland",\n  "mail": "alice@example.org"\n}\n' }));
    const shown = await prepared('alice', 'tally');
    expect(shown.body.problems.map((p) => [p.file, p.line, p.reason])).toEqual([
      ['example.json', 3, 'owner_data'],
      ['example.json', 4, 'email'],
    ]);
    const refused = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('not_offerable');
    expect(refused.body.problems).toEqual(shown.body.problems);
    expect(rows('SELECT id FROM library_entries')).toEqual([]);
  });

  it('an old consent, nothing prepared, and the limits: 10 offers an hour, 50 entries', async () => {
    await setUp();
    await upload('alice', 'tally');
    const shown = await prepared('alice', 'tally');
    const old = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: '0', shown: shown.body.shown } });
    expect(old.status).toBe(409);
    expect(old.body).toMatchObject({ error: { code: 'consent_outdated' }, consent: { version: LIBRARY_CONSENT_VERSION, text: expect.stringContaining('I offer this tile') } });
    expect((await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'other', consent: LIBRARY_CONSENT_VERSION, shown: HASH } })).status).toBe(404);
    // The runner takes a prepared copy away when its folder goes; the entries stay (at most 50 copies are kept).
    const withdrawCopy = async (widget: string) => expect((await world.api('DELETE', `/api/workspace/offers/${widget}`, { token: 'alice' })).status).toBe(200);
    await withdrawCopy('tally');
    for (let i = 0; i < 10; i++) {
      await offer('alice', `w${i}`);
      await withdrawCopy(`w${i}`);
    }
    await upload('alice', 'w10');
    const eleventh = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'w10', consent: LIBRARY_CONSENT_VERSION, shown: (await prepared('alice', 'w10')).body.shown } });
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.error.code).toBe('too_many_offers');
    // 50 entries: made older than an hour so that the hourly limit does not count them.
    const db = world.hub.context.server!.db;
    db.prepare("UPDATE library_log SET at = '2020-01-01T00:00:00.000Z'").run();
    for (let i = 10; i < 50; i++) {
      await offer('alice', `w${i}`);
      await withdrawCopy(`w${i}`);
      if ((i + 1) % 10 === 0) db.prepare("UPDATE library_log SET at = '2020-01-01T00:00:00.000Z'").run();
    }
    await upload('alice', 'w50');
    const fiftyFirst = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'w50', consent: LIBRARY_CONSENT_VERSION, shown: (await prepared('alice', 'w50')).body.shown } });
    expect(fiftyFirst.status).toBe(409);
    expect(fiftyFirst.body.error.code).toBe('too_many_entries');
  }, 30_000);
});

describe('withdrawing and removing', () => {
  it('a withdrawn entry is gone from every answer at once, with its vectors; the owner alone withdraws', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const bobEvents = await world.shell('bob');
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(404);
    world.hub.context.server!.db.prepare("INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at) VALUES (?, '', 'h', 'hash+p1', x'00', 'now')").run(made.id);
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'alice' })).status).toBe(200);
    await waitFor(() => bobEvents.events.find((e) => e.event === 'library'));
    expect((await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' })).body.entries.map((e) => e.id)).not.toContain(made.id);
    expect((await world.api('GET', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(404);
    expect((await world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { script: 'seen', version: made.version } })).status).toBe(404);
    expect(rows('SELECT * FROM library_vectors')).toEqual([]);
    expect(rows('SELECT * FROM library_versions')).toEqual([]);
  });

  it('a suspended account’s entries are listed to nobody and cannot be opened; unsuspended, they are back', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const io = { out: () => {}, err: () => {} };
    expect(runAdmin(['suspend', 'alice'], world.hub.config, io)).toBe(0);
    expect((await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' })).body.entries.map((e) => e.id)).not.toContain(made.id);
    expect((await world.api('GET', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(404);
    expect(runAdmin(['unsuspend', 'alice'], world.hub.config, io)).toBe(0);
    expect((await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' })).body.entries.map((e) => e.id)).toContain(made.id);
  });

  it('an administrator removes an entry and restores it; a removed entry cannot get a new version', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const io = { out: () => {}, err: () => {} };
    expect(runAdmin(['library', 'remove', made.id], world.hub.config, io)).toBe(0);
    expect((await world.api('GET', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(404);
    expect((await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'alice' })).body.entries.map((e) => e.id)).not.toContain(made.id);
    await upload('alice', 'tally', files({ 'example.json': '{ "count": 5 }' }), [], 'd'.repeat(64));
    const again = await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: (await prepared('alice', 'tally')).body.shown } });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('entry_removed');
    const lines: string[] = [];
    expect(runAdmin(['library', 'list'], world.hub.config, { out: (l) => lines.push(l), err: () => {} })).toBe(0);
    expect(lines.find((l) => l.includes(made.id))).toContain('REMOVED');
    expect(runAdmin(['library', 'restore', made.id], world.hub.config, io)).toBe(0);
    expect((await world.api('GET', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(200);
  });

  it('when an account is deleted, its entries are withdrawn (its database step calls withdrawAll)', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    await upload('alice', 'other');
    const library = world.hub.context.server!.library;
    expect(library.withdrawAll(idFor('alice'))).toEqual([made.id]);
    expect((await world.api('GET', `/api/library/${made.id}`, { as: 'bob' })).status).toBe(404);
    expect(rows('SELECT * FROM library_prepared')).toEqual([]);
    expect(rows('SELECT * FROM library_versions')).toEqual([]);
  });
});

describe('taking', () => {
  it('sends the files without the example, widget.json with `from`, and the names to avoid; the copy starts without data', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const runner = await world.runner('bob');
    const events = await world.shell('bob');
    // Bob still has data of a widget "tally" that is gone: a copy never gets it.
    await world.hub.context.store.write(idFor('bob'), 'tally', '{"old":true}');
    const taken = await world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { as: null, version: made.version } });
    expect(taken.status).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    expect(trigger).toMatchObject({ id: taken.body.trigger, entry: made.id, version: 1, title: 'Tally', name: 'tally', avoid: ['tally'], place: true });
    expect(trigger.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(JSON.parse(trigger.files[1].content)).toMatchObject({ title: 'Tally', from: { entry: made.id, version: 1, by: 'Alice Example' } });
    // The runner chose tally-2 and answers with it.
    expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: true, message: '', widget: 'tally-2' } })).status).toBe(200);
    const outcome = await waitFor(() => events.events.find((e) => e.event === 'trigger' && (e.data as any).type === 'library-take'));
    expect(outcome.data).toMatchObject({ id: trigger.id, ok: true, entry: made.id, widget: 'tally-2' });
    expect((await world.api<LibraryEntry>('GET', `/api/library/${made.id}`, { as: 'alice' })).body.taken).toBe(1);
    // The example is the gallery's preview only: the copy has no data, and the old widget's stays its own.
    expect(await world.hub.context.store.get(idFor('bob'), 'tally-2')).toBeNull();
    expect(JSON.parse((await world.hub.context.store.get(idFor('bob'), 'tally'))!.json)).toEqual({ old: true });
  });

  it('another person\'s script is taken only once the page showed it; a starter and one\'s own need no such step', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files({ 'refresh.mjs': SCRIPT }, { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } }));
    const bobRunner = await world.runner('bob');
    await world.runner('alice');
    const unseen = await world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { version: made.version } });
    expect(unseen.status).toBe(409);
    expect(unseen.body.error.code).toBe('script_not_seen');
    expect((await world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { script: 'seen', version: made.version } })).status).toBe(202);
    // One take of an account at a time: bob's next waits for the answer to his first.
    const first = await waitFor(() => bobRunner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    expect((await world.api('POST', '/api/library/st_weather/take', { as: 'bob', body: { version: 1 } })).body.error.code).toBe('take_pending');
    expect((await world.api('POST', `/api/workspace/triggers/${first.id}/result`, { token: 'bob', body: { ok: true, widget: 'tally' } })).status).toBe(200);
    expect((await world.api('POST', '/api/library/st_weather/take', { as: 'bob', body: { version: 1 } })).status).toBe(202);
    expect((await world.api('POST', `/api/library/${made.id}/take`, { as: 'alice', body: { version: made.version } })).status).toBe(202);
  });

  it('an entry with instructions for the assistant holds them on their way to the gallery, and a take never writes them', async () => {
    await setUp();
    const playbook = '# Tally\n\nThe tile counts taps. Answer with the count.\n';
    // The owner sees them in the copy, last of its files, before offering it.
    expect((await upload('alice', 'tally', files({ 'playbook.md': playbook }))).status).toBe(200);
    expect((await prepared('alice', 'tally')).body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'example.json', 'playbook.md']);
    const made = await offer('alice', 'tally', files({ 'playbook.md': playbook }));
    expect(made.playbook).toBe(true);
    expect(rows('SELECT files FROM library_versions')[0]!.files).toContain('playbook.md');
    // Listed and read with the mark, and without the file: only what a take writes is shown.
    const listed = await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'bob' });
    expect(listed.body.entries.find((e) => e.id === made.id)?.playbook).toBe(true);
    expect(listed.body.entries.find((e) => e.id === 'st_weather')?.playbook).toBeUndefined();
    const seen = await world.api<LibraryEntryFull>('GET', `/api/library/${made.id}`, { as: 'bob' });
    expect(seen.body.playbook).toBe(true);
    expect(seen.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
    // The take: the tile's files only, and nothing for playbooks/.
    const runner = await world.runner('bob');
    expect((await world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { version: made.version } })).status).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    expect(trigger.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(JSON.stringify(trigger)).not.toContain('playbook');
    // A new copy that changes only them says so.
    await upload('alice', 'tally', files({ 'playbook.md': `${playbook}Count from zero.\n` }), [], 'b'.repeat(64));
    expect((await prepared('alice', 'tally')).body.changes).toMatchObject({ page: false, example: false, card: false, playbook: true });
  });

  it('a starter is taken in both languages, the same for every taker; the refusals of a take', async () => {
    await setUp();
    const runner = await world.runner('bob');
    expect((await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } })).status).toBe(200);
    const taken = await world.api('POST', '/api/library/st_shopping/take', { as: 'bob', body: { as: 'groceries', place: false, version: 1 } });
    expect(taken.status).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    expect(trigger).toMatchObject({ entry: 'st_shopping', name: 'groceries', place: false, avoid: [] });
    expect(JSON.parse(trigger.files.find((f: { path: string }) => f.path === 'widget.json').content)).toMatchObject({ title: 'Shopping list', en: { title: 'Shopping list' }, de: { title: 'Einkaufsliste' }, from: { entry: 'st_shopping', version: 1 } });
    expect(JSON.parse(trigger.files.find((f: { path: string }) => f.path === 'widget.json').content).from.lang).toBeUndefined();
    const page = trigger.files.find((f: { path: string }) => f.path === 'index.html').content;
    expect(page).toContain('{{t.');
    expect(renderTolerant(page, 'de')).toMatchObject({ problems: [] });
    expect(renderTolerant(page, 'de').html).toContain('Einkaufsliste');
    expect((await world.api('POST', '/api/library/st_countdown/take', { as: 'bob', body: { as: 'Not A Name', version: 1 } })).status).toBe(400);
    expect((await world.api('POST', '/api/library/st_nothing/take', { as: 'bob', body: { version: 1 } })).status).toBe(404);
    expect((await world.api('POST', '/api/library/le_xxxxxxxxxxxx/take', { as: 'bob', body: { version: 1 } })).status).toBe(404);
    const offline = await world.api('POST', '/api/library/st_todo/take', { as: 'carol', body: { version: 1 } });
    expect(offline.status).toBe(409);
    expect(offline.body.error.code).toBe('workspace_offline');
    // The runner's answer names a widget only for a take, and only a widget's name.
    expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: true, widget: '../../etc' } })).status).toBe(200);
    expect(await world.hub.context.store.widgetsWithData(idFor('bob'))).toEqual([]);
  });
});

describe('the offer cards', () => {
  it('a builder offers up to three entries under its answer; the hub checks each and cuts each sentence', async () => {
    await setUp();
    const made = await offer('bob', 'tally');
    const runs = await runTokens();
    const { token, run } = await runs.token('builder');
    const as = (body: unknown) => ({ headers: { authorization: `Bearer ${token}` }, body });
    const p = `/api/workspace/runs/${run}/offers`;
    expect((await world.api('POST', p, as({ offers: [{ entry: 'st_nothing', sentence: 'x' }] }))).status).toBe(404);
    expect((await world.api('POST', p, as({ offers: [{ entry: 'st_todo', sentence: '   ' }] }))).status).toBe(400);
    expect((await world.api('POST', p, as({ offers: [1, 2, 3, 4].map(() => ({ entry: 'st_todo', sentence: 'x' })) }))).status).toBe(400);
    expect((await world.api('POST', '/api/workspace/runs/run_other/offers', as({ offers: [{ entry: 'st_todo', sentence: 'x' }] }))).status).toBe(404);
    const long = `<b>Fits</b> ${'very '.repeat(100)}well.`;
    const ok = await world.api('POST', p, as({ offers: [{ entry: made.id, sentence: long }, { entry: 'st_todo', sentence: 'A plain list.\nWith a line.' }] }));
    expect(ok.status).toBe(200);
    expect(ok.body.offers[0].sentence).toHaveLength(300);
    expect(ok.body.offers[1].sentence).toBe('A plain list. With a line.');
    // The run ends without words of its own: the answer is the hub's sentence, with the cards.
    const events = await world.shell('alice');
    expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: '' }] } })).status).toBe(200);
    const message = await waitFor(() => events.events.map((e) => e.data as any).find((d) => d?.message?.role === 'agent')?.message);
    expect(message).toMatchObject({ text: 'I found something in the gallery that may fit.', textSaid: { code: 'chat.offers_only' }, offers: [{ entry: made.id }, { entry: 'st_todo', sentence: 'A plain list. With a line.' }] });
    const chat = await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' });
    expect(chat.body.messages.at(-1).offers).toHaveLength(2);
    // Over: no more cards.
    expect((await world.api('POST', p, as({ offers: [{ entry: 'st_todo', sentence: 'x' }] }))).status).toBe(401);
  });
});

describe('a copy for others from the builder\'s chat', () => {
  it('a builder\'s answer names the copies its run made and the tiles in the gallery it changed; the page asks where a tile stands', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const runs = await runTokens();
    const end = async (run: string, event: Record<string, unknown>) =>
      expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done.', ...event }] } })).status).toBe(200);
    const lastAnswer = async (conversation = 'builder') => (await world.api('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.messages.filter((m: { role: string }) => m.role === 'agent').at(-1);

    // A run that changed the tile in the gallery and one that is not: the hint for the one in the gallery only.
    let { token, run } = await runs.token('builder');
    await end(run, { widgets: ['clock', 'tally'] });
    let answer = await lastAnswer();
    expect(answer.changedOffered).toEqual(['tally']);
    expect(answer.prepared).toBeUndefined();
    const standing = await world.api('GET', '/api/library/standing/tally', { as: 'alice' });
    expect(standing.body).toEqual({ entry: { id: made.id, version: 1, offeredAt: made.offeredAt, same: true, removed: false }, preparedAt: expect.any(String) });
    expect((await world.api('GET', '/api/library/standing/clock', { as: 'alice' })).body).toEqual({ entry: null, preparedAt: null });
    expect((await world.api('GET', '/api/library/standing/Not_A_Name', { as: 'alice' })).status).toBe(400);

    // The check tells the builder which version is in the gallery, and what the copy changes against it.
    ({ token, run } = await runs.token('builder'));
    const checked = await world.api('POST', '/api/library/check', { headers: { authorization: `Bearer ${token}` }, body: { widget: 'tally', files: files({ 'example.json': '{ "count": 9 }\n' }) } });
    expect(checked.body.offered).toMatchObject({ version: 1, changes: { since: 1, page: false, example: true, card: false } });
    // A run that made the copy: its next step under the answer, and no hint for that tile; without words, the hub's sentence.
    expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: '', widgets: ['tally'], offers: ['tally'] }] } })).status).toBe(200);
    answer = await lastAnswer();
    expect(answer).toMatchObject({ text: 'The copy for others is ready.', textSaid: { code: 'chat.copy_only' }, prepared: ['tally'] });
    expect(answer.changedOffered).toBeUndefined();

    // A failed run and a run of the assistant name nothing; a name that is not a widget's is refused.
    ({ run } = await runs.token('builder'));
    expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: '', offers: ['../x'] }] } })).status).toBe(400);
    expect((await world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: false, text: 'Stopped.', error: { kind: 'crash', message: 'x' }, widgets: ['tally'], offers: ['tally'] }] } })).status).toBe(200);
    answer = await lastAnswer();
    expect(answer.text).toBe('Stopped.');
    expect(answer.prepared).toBeUndefined();
    expect(answer.changedOffered).toBeUndefined();
    ({ run } = await runs.token('assistant'));
    await end(run, { widgets: ['tally'], offers: ['tally'] });
    answer = await lastAnswer('assistant');
    expect(answer.prepared).toBeUndefined();
    expect(answer.changedOffered).toBeUndefined();

  });

  it('an answer keeps its parts in the column of its offer cards: a list of cards as before, an object with the tiles', () => {
    const cards = [{ entry: 'st_todo', sentence: 'A list.' }];
    expect(answerPartsJson({ offers: cards })).toBe(JSON.stringify(cards));
    expect(answerPartsJson({})).toBeNull();
    expect(answerPartsOf(JSON.stringify(cards))).toEqual({ offers: cards });
    const both = answerPartsJson({ offers: cards, prepared: ['tally', 'b', 'c', 'd'], changedOffered: ['clock'] });
    expect(answerPartsOf(both)).toEqual({ offers: cards, prepared: ['tally', 'b', 'c'], changedOffered: ['clock'] });
    expect(answerPartsOf(JSON.stringify({ prepared: ['../x', 'ok'], changedOffered: 'clock' }))).toEqual({ prepared: ['ok'] });
    expect(answerPartsOf('not json')).toEqual({});
    // What a run changed in tiles: only what is well formed, within the limits, and in no archive.
    const names = ['a', 'b', 'c', 'd', 'x\u202ey', 'x'.repeat(41), 7];
    const contents = [
      { tile: '@bob/list', changes: { lists: [{ list: 'items', added: { count: 9, names }, removed: { count: 0, names: [] }, changed: 'no' }, 'no'], other: false, more: 1 }, stands: 'back' },
      { tile: '../x', changes: null },
      { tile: 'list', changes: 'no' },
    ];
    const written = [{ tile: '@bob/list', changes: { lists: [{ list: 'items', added: { count: 9, names: ['a', 'b', 'c'] } }], other: false } }, { tile: 'list', changes: null }];
    expect(answerPartsOf(JSON.stringify({ contents }))).toEqual({ contents: written });
    const stored = answerPartsJson({ offers: cards, contents: written });
    expect(answerPartsOf(stored)).toEqual({ offers: cards, contents: written });
    expect(withoutContents(stored)).toBe(JSON.stringify(cards));
    expect(withoutContents(answerPartsJson({ contents: written }))).toBeNull();
  });
});
