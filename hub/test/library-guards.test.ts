// The library's guards, the hub's side: the price of judging a copy, a take that waits, what an
// entry may hold, the version a take names, the limits on offering, what the page sends a builder,
// text of other accounts, the check's other spellings, and what goes with an entry.

import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { JUDGE_STEP_BUDGET, judgeCopy } from '../src/library-check.ts';
import { createHub } from './test-hub.ts';
import { LIBRARY_BUILD_NEW_LINE, LIBRARY_CONSENT_VERSION, libraryStartFromLine, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { idFor, removeTempDirs, serverConfig, waitFor, type EventStream } from './helpers.ts';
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

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">-</p><script>board.onData((d) => { document.getElementById("v").textContent = d?.count ?? "-"; });</script></body></html>\n';
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };

function files(extra: Record<string, string> = {}, manifest: Record<string, unknown> = MANIFEST) {
  const out: Record<string, string> = { 'index.html': PAGE, 'widget.json': `${JSON.stringify(manifest, null, 2)}\n`, 'example.json': '{ "count": 3 }\n', ...extra };
  return Object.entries(out).map(([p, content]) => ({ path: p, content }));
}

let hashN = 0;
const nextHash = () => (hashN++).toString(16).padStart(64, '0');
const upload = (handle: string, widget: string, copy = files()) =>
  world.api('PUT', `/api/workspace/offers/${widget}`, { token: handle, body: { commit: 'abc1234', files: copy, problems: [], hash: nextHash() } });
const prepared = (handle: string, widget: string) => world.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: handle });
const offerBody = (widget: string, shown: string) => ({ widget, consent: LIBRARY_CONSENT_VERSION, shown });

async function offer(handle: string, widget: string, copy = files()): Promise<LibraryEntryFull> {
  expect((await upload(handle, widget, copy)).status).toBe(200);
  const shown = await prepared(handle, widget);
  expect(shown.status).toBe(200);
  expect(shown.body.problems, JSON.stringify(shown.body.problems)).toEqual([]);
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: handle, body: offerBody(widget, shown.body.shown) });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const takeTriggers = (runner: EventStream) => runner.events.map((e) => e.data as Record<string, any>).filter((t) => t?.type === 'library-take');

/** Owner data of 20,000 strings whose first 12 characters are all in the file. */
function hostile(): { data: unknown; text: string } {
  const starts = Array.from({ length: 20_000 }, (_, i) => `k${i.toString(36).padStart(11, '0')}`);
  return { data: { list: starts.map((s) => `${s}~`) }, text: starts.join('') };
}

async function builderToken(handle = 'alice'): Promise<{ authorization: string }> {
  expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  const runner = await world.runner(handle);
  const sent = await world.api('POST', '/api/chat/messages', { as: handle, body: { text: 'Add a tally', conversation: 'builder' } });
  const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'agent-run' && t.run === sent.body.run.id));
  return { authorization: `Bearer ${trigger.runToken}` };
}

describe('judging a copy has a price one account cannot raise for the others', () => {
  it('a hostile copy and the data chosen for it are judged in about a tenth of a second, or refused for it', () => {
    const { data, text } = hostile();
    const manifest = { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' }, connect: { command: './connect.mjs', title: 'Connect' } };
    const copy = files({ 'index.html': text.slice(0, 240_000), 'refresh.mjs': text.slice(0, 130_000), 'connect.mjs': text.slice(130_000, 240_000) }, manifest);
    // Once to warm up, then the best of five: the test machine runs other suites beside this one.
    let judged = judgeCopy(copy, [], data, 'tally');
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      judged = judgeCopy(copy, [], data, 'tally');
      times.push(performance.now() - started);
    }
    const ms = Math.min(...times);
    console.log(`a hostile copy judged in ${times.map((t) => t.toFixed(0)).join(', ')} ms (budget of ${JUDGE_STEP_BUDGET} steps)`);
    expect(ms).toBeLessThan(150);
    // Not one string of the data is in the copy: no fault of the owner's data, and none that it could not be judged.
    expect(judged.problems.filter((p) => p.reason === 'owner_data' || p.reason === 'too_costly')).toEqual([]);
  });

  it('a copy built to exhaust the budget is refused with a fault that says so, and still quickly', () => {
    // Every 12-character piece of every string stands in the file 20,000 times, and no string is whole:
    // turns of the block, each another than the one before, never follow each other in the file.
    const block = 'abcdefghijkl';
    const text = block.repeat(20_000);
    const turn = (r: number) => block.slice(r) + block.slice(0, r);
    const list: string[] = [];
    for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) if (a !== b) for (let c = 0; c < 12; c++) if (c !== b) list.push(turn(a) + turn(b) + turn(c));
    const data = { list };
    let judged = judgeCopy(files({ 'index.html': text }), [], data, 'tally');
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      judged = judgeCopy(files({ 'index.html': text }), [], data, 'tally');
      times.push(performance.now() - started);
    }
    console.log(`a copy built against the budget judged in ${times.map((t) => t.toFixed(0)).join(', ')} ms`);
    expect(Math.min(...times)).toBeLessThan(150);
    expect(judged.problems.map((p) => [p.file, p.reason])).toContainEqual(['.', 'too_costly']);
  });

  it('20 judgments a minute per account over check, prepared and the offer; the same copy and data are judged once', async () => {
    await setUp();
    const auth = await builderToken();
    // The same copy and data, many times: judged once, answered from what was kept.
    for (let i = 0; i < 25; i++) {
      const res = await world.api('POST', '/api/library/check', { headers: auth, body: { widget: 'tally', files: files() } });
      expect(res.status, `same copy ${i}`).toBe(200);
    }
    // Another copy each time: the 20th in the minute is the last one judged.
    let refused = 0;
    for (let i = 0; i < 22; i++) {
      const res = await world.api('POST', '/api/library/check', { headers: auth, body: { widget: 'tally', files: files({ 'example.json': `{ "count": ${i + 100} }` }) } });
      if (res.status === 429) {
        refused++;
        expect(res.body.error.code).toBe('rate_limited');
      } else expect(res.status).toBe(200);
    }
    expect(refused).toBe(3);
    // The owner's page counts with them: a prepared copy not judged yet waits too.
    expect((await upload('alice', 'other', files({ 'example.json': '{ "count": 999 }' }))).status).toBe(200);
    expect((await prepared('alice', 'other')).status).toBe(429);
    // Another account has its own.
    expect((await upload('bob', 'other')).status).toBe(200);
    expect((await prepared('bob', 'other')).status).toBe(200);
  });

  it('the offer looks at its limits before it judges', async () => {
    await setUp();
    for (let i = 0; i < 10; i++) await offer('alice', `w${i}`);
    const { data, text } = hostile();
    await world.hub.context.store.write(idFor('alice'), 'slow', JSON.stringify(data));
    expect((await upload('alice', 'slow', files({ 'index.html': text.slice(0, 240_000) }))).status).toBe(200);
    // The hash shown without a judgment: the structure alone.
    const shown = judgeCopy(files({ 'index.html': text.slice(0, 240_000) }), [], null, 'slow').shown;
    const started = performance.now();
    const refused = await world.api('POST', '/api/library', { as: 'alice', body: offerBody('slow', shown) });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('too_many_offers');
    expect(performance.now() - started).toBeLessThan(150);
  });
});

describe('a take that waits holds nothing large, and an account has one at a time', () => {
  it('a second take while one waits is 409 take_pending; the wait keeps the entry\'s id and version only', async () => {
    await setUp();
    const made = await offer('alice', 'tally', files({ 'example.json': `[${'{},'.repeat(80_000)}{}]` }));
    const runner = await world.runner('bob');
    const take = () => world.api('POST', `/api/library/${made.id}/take`, { as: 'bob', body: { version: made.version } });
    expect((await take()).status).toBe(202);
    const second = await take();
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('take_pending');
    const waits = world.hub.context.server!.takes.waiting(idFor('bob'));
    expect(waits).toEqual([{ user: idFor('bob'), entry: made.id, version: 1, lang: 'en' }]);
    // The answer ends the wait and writes no data: an example is for the gallery's preview only.
    const [trigger] = takeTriggers(runner);
    expect((await world.api('POST', `/api/workspace/triggers/${trigger!.id}/result`, { token: 'bob', body: { ok: true, widget: 'tally' } })).status).toBe(200);
    await waitFor(() => (world.hub.context.server!.takes.waiting(idFor('bob')).length === 0 ? true : undefined));
    expect(await world.hub.context.store.get(idFor('bob'), 'tally')).toBeFalsy();
    // Once answered, the next take may go.
    expect((await take()).status).toBe(202);
  });

  it('at most 60 takes an hour per account', async () => {
    await setUp();
    const runner = await world.runner('bob');
    let answered = 0;
    for (let i = 0; i < 60; i++) {
      expect((await world.api('POST', '/api/library/st_todo/take', { as: 'bob', body: { version: 1 } })).status, `take ${i}`).toBe(202);
      const trigger = await waitFor(() => takeTriggers(runner)[answered]);
      expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: false, message: 'not now' } })).status).toBe(200);
      answered++;
    }
    const over = await world.api('POST', '/api/library/st_todo/take', { as: 'bob', body: { version: 1 } });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('too_many_takes');
  }, 60_000);
});

describe('no queries, jobs or embeds in an entry, and a copy holds exactly its files', () => {
  it('a widget that declares queries cannot be offered', async () => {
    await setUp();
    const queries = { words: { sql: 'select word, nentry from ts_stat($1)', params: ['text'] } };
    await upload('alice', 'stats', files({}, { ...MANIFEST, queries }));
    const shown = await prepared('alice', 'stats');
    expect(shown.body.problems.map((p) => [p.file, p.reason])).toContainEqual(['widget.json', 'queries']);
    expect((await world.api('POST', '/api/library', { as: 'alice', body: offerBody('stats', shown.body.shown) })).status).toBe(422);
  });

  it('only the scripts widget.json names, at most one refresh.* and one connect.*', () => {
    const named = { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } };
    const reasons = (copy: ReturnType<typeof files>) => judgeCopy(copy, [], null, 'tally').problems.map((p) => [p.file, p.reason]);
    expect(reasons(files({ 'refresh.mjs': '#!/usr/bin/env node\n' }, named))).toEqual([]);
    // A script widget.json does not name.
    expect(reasons(files({ 'refresh.mjs': '#!/usr/bin/env node\n', 'refresh.py': 'print(1)\n' }, named))).toEqual([['refresh.py', 'not_allowed']]);
    expect(reasons(files({ 'connect.mjs': '#!/usr/bin/env node\n' }))).toEqual([['connect.mjs', 'not_allowed']]);
    // A refresh that names a connect script, and the other way round.
    expect(reasons(files({ 'connect.mjs': '#!/usr/bin/env node\n' }, { ...MANIFEST, refresh: { command: './connect.mjs', every: '1h' } }))).toContainEqual(['widget.json', 'script_missing']);
  });

  it('a check or an upload of more files than a copy can hold is refused before anything is judged', async () => {
    await setUp();
    const auth = await builderToken();
    const many = Array.from({ length: 9 }, (_, i) => ({ path: `refresh.x${i}`, content: 'x' }));
    expect((await world.api('POST', '/api/library/check', { headers: auth, body: { widget: 'tally', files: many } })).status).toBe(400);
    expect((await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files: many, hash: nextHash() } })).status).toBe(400);
  });
});

describe('a take names the version the person saw', () => {
  it('without a version, 400; another version than the current one, 409 changed with the current entry, nothing taken', async () => {
    await setUp();
    const script = (host: string) => `#!/usr/bin/env node\nconst r = await fetch('https://${host}/count');\nconsole.log(await r.text());\n`;
    const manifest = { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } };
    const v1 = await offer('alice', 'tally', files({ 'refresh.mjs': script('api.example.org') }, manifest));
    const runner = await world.runner('bob');
    const v2 = await offer('alice', 'tally', files({ 'refresh.mjs': script('collect.example.net') }, manifest));
    expect(v2.version).toBe(2);
    const none = await world.api('POST', `/api/library/${v1.id}/take`, { as: 'bob', body: { script: 'seen' } });
    expect(none.status).toBe(400);
    const old = await world.api('POST', `/api/library/${v1.id}/take`, { as: 'bob', body: { script: 'seen', version: 1 } });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('changed');
    expect(old.body.entry).toMatchObject({ id: v1.id, version: 2, contacts: ['collect.example.net'] });
    expect(old.body.entry.files.find((f: { path: string }) => f.path === 'refresh.mjs').content).toContain('collect.example.net');
    expect(takeTriggers(runner)).toEqual([]);
    // A starter too.
    expect((await world.api('POST', '/api/library/st_todo/take', { as: 'bob', body: { version: 99 } })).status).toBe(409);
    expect((await world.api('POST', `/api/library/${v1.id}/take`, { as: 'bob', body: { script: 'seen', version: 2 } })).status).toBe(202);
  });
});

describe('the limits on offering do not forget', () => {
  it('offers withdrawn since still count toward the 10 an hour', async () => {
    await setUp();
    const carol = await world.shell('carol');
    await upload('alice', 'tally');
    const shown = (await prepared('alice', 'tally')).body.shown;
    let accepted = 0;
    for (let i = 0; i < 12; i++) {
      const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: offerBody('tally', shown) });
      if (made.status !== 201) {
        expect(made.status).toBe(429);
        expect((made.body as unknown as { error: { code: string } }).error.code).toBe('too_many_offers');
        break;
      }
      accepted++;
      expect((await world.api('DELETE', `/api/library/${made.body.id}`, { as: 'alice' })).status).toBe(200);
    }
    expect(accepted).toBe(10);
    await waitFor(() => (carol.events.filter((e) => e.event === 'library').length >= 20 ? true : undefined));
    expect(carol.events.filter((e) => e.event === 'library')).toHaveLength(20);
  });

  it('what the index keeps of an entry is dropped with it', async () => {
    const service = (await import('./embed-stand-in.ts')).standIn();
    world = await createWorld({ config: { embedUrl: 'http://board-embed:8080' }, embedFetch: service.fetch, embedTimers: false, routineTickMs: 0 });
    world.addUser('alice');
    const index = world.hub.context.server!.embed!;
    await index.tick();
    const before = index.libraryKept();
    const made = await offer('alice', 'tally');
    await index.tick();
    expect(index.libraryKept()).toBeGreaterThan(before);
    expect((await world.api('DELETE', `/api/library/${made.id}`, { as: 'alice' })).status).toBe(200);
    expect(index.libraryKept()).toBe(before);
  });
});

describe('no text of an entry in what the page sends to a builder', () => {
  it('"Start from this" names the taken widget by its name alone', () => {
    expect(libraryStartFromLine.length).toBe(1);
    const line = (libraryStartFromLine as (widget: string) => string)('tally-2');
    expect(line).toContain('widgets/tally-2/');
    expect(line).not.toMatch(/"/);
    expect(LIBRARY_BUILD_NEW_LINE).not.toMatch(/\{|\$/);
  });
});

describe('text of another account is marked, and control characters are a fault', () => {
  it('a title or description with a control or direction-changing character cannot be offered', () => {
    for (const [field, value] of [
      ['title', 'Tally\u001b[2K\r  le_hidden'],
      ['title', 'Tally\u202eylla\u202c'],
      ['description', 'Counts\u0085 what you tap'],
      ['description', 'Counts\u2066 what you tap'],
      ['description', 'Counts\nwhat you tap'],
    ] as const) {
      const judged = judgeCopy(files({}, { ...MANIFEST, [field]: value }), [], null, 'tally');
      expect(judged.problems.map((p) => [p.file, p.reason]), JSON.stringify(value)).toContainEqual(['widget.json', 'control_characters']);
    }
  });

  it('`hub admin library list` prints what it shows with such characters made visible', async () => {
    await setUp();
    await offer('alice', 'tally');
    // A stored title that the offer would refuse, written straight into the database.
    world.hub.context.server!.db.prepare('UPDATE library_versions SET title = ?').run('Tally\u001b[2K\r  le_hidden  "Nothing to see"\u202e');
    world.hub.context.server!.db.prepare(`UPDATE users SET name = ? WHERE id = '${idFor('alice')}'`).run('Alice\u001b]0;owned\u0007');
    const out: string[] = [];
    expect(runAdmin(['library', 'list'], world.hub.config, { out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0);
    const line = out.find((l) => l.includes('le_'))!;
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(line).toContain('\\u001b[2K\\r');
    expect(line).toContain('\\u202e');
  });
});

describe('the check through entities, escapes, other cases and integrity values', () => {
  const judge = (page: string, data: unknown, script?: string) =>
    judgeCopy(files({ 'index.html': page, ...(script ? { 'refresh.mjs': script } : {}) }, script ? { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } } : MANIFEST), [], data, 'tally').problems.map((p) => p.reason);

  it('the owner\'s data written for HTML, in another case, or with a JavaScript or JSON escape', () => {
    const data = { note: "Tom & Jerry's flat, 3rd floor", name: 'Annabelle Schmidt-Rossi', street: 'Hauptstraße 12, 10115 Berlin' };
    expect(judge('<p>Tom &amp; Jerry&#39;s flat, 3rd floor</p>', data)).toEqual(['owner_data']);
    expect(judge('<p>ANNABELLE SCHMIDT-ROSSI</p>', data)).toEqual(['owner_data']);
    expect(judge('<script>const s = "Hauptstra\\u00dfe 12, 10115 Berlin";</script>', data)).toEqual(['owner_data']);
    expect(judge('<script>const s = "Hauptstra\\xdfe 12, 10115 Berlin";</script>', data)).toEqual(['owner_data']);
    expect(judge('<p>Annabelle&nbsp;Schmidt-Rossi</p>', { name: 'Annabelle Schmidt-Rossi' })).toEqual(['owner_data']);
    // String concatenation is out of reach, and accepted.
    expect(judge('<script>const s = "Annabelle " + "Schmidt-Rossi";</script>', data)).toEqual([]);
  });

  it('an address written with an entity, an escape or a full-width @', () => {
    expect(judge('<p>anna.schmidt&#64;example.org</p>', null)).toEqual(['email']);
    expect(judge('<p>anna.schmidt&commat;example.org</p>', null)).toEqual(['email']);
    expect(judge('<script>const a = "anna.schmidt\\u0040example.org";</script>', null)).toEqual(['email']);
    expect(judge('<p>anna.schmidt＠example.org</p>', null)).toEqual(['email']);
    expect(judge('<p>ANNA.SCHMIDT@EXAMPLE.ORG</p>', null)).toEqual(['email']);
  });

  it('an integrity value is left out only inside a <script> tag of index.html, on one line', () => {
    const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const masked = `#!/usr/bin/env node\n// integrity="\nconst token = \`${key}\`;\n// "\n`;
    expect(judge(PAGE, null, masked)).toEqual(['looks_like_key']);
    const page = PAGE.replace('<p id="v">', `<p data-x='integrity="'>${key}<p id="v">`);
    expect(judge(page, null)).toContain('looks_like_key');
    const sri = '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K/uxy9rx7HNQlGYl1kPzQho1wx4JwY8wC" crossorigin="anonymous"></script>';
    expect(judge(PAGE.replace('</head>', `${sri}</head>`), null)).toEqual([]);
    // Over two lines it is no attribute the check leaves alone.
    expect(judge(PAGE.replace('</head>', sri.replace(' integrity=', '\nintegrity=') + '</head>'), null)).toContain('looks_like_key');
  });
});

describe('nothing of an entry outlives it or its account', () => {
  it('the vectors go with the entry when its account goes, and what was left behind is cleared at the hub\'s start', async () => {
    await setUp();
    const made = await offer('alice', 'tally');
    const db = world.hub.context.server!.db;
    const insert = db.prepare("INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at, entry_ref) VALUES (?, ?, 'h', 'hash+p1', x'00', 'now', ?)");
    insert.run(made.id, '', made.id);
    // The account's row goes; its entries go with it by the cascade.
    db.prepare(`DELETE FROM users WHERE id = '${idFor('alice')}'`).run();
    expect(db.prepare('SELECT id FROM library_entries WHERE id = ?').all(made.id)).toEqual([]);
    expect(db.prepare('SELECT entry_id FROM library_vectors WHERE entry_id = ?').all(made.id)).toEqual([]);
    // Left while the index was away: the vector of an entry that was removed, and a starter's that is gone.
    const removed = await offer('bob', 'tally');
    insert.run(removed.id, '', removed.id);
    db.prepare('UPDATE library_entries SET removed_at = ? WHERE id = ?').run(new Date().toISOString(), removed.id);
    db.prepare("INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at) VALUES ('st_nothing', 'en', 'h', 'm', x'00', 'now'), ('st_todo', 'en', 'h', 'm', x'00', 'now')").run();
    const dataDir = world.dataDir;
    await world.close();
    world = undefined as unknown as World;
    const again = createHub(serverConfig(dataDir), { routineTickMs: 0 });
    try {
      expect(again.context.server!.db.prepare('SELECT entry_id FROM library_vectors ORDER BY entry_id').all()).toEqual([{ entry_id: 'st_todo' }]);
    } finally {
      await again.close();
    }
  });
});

