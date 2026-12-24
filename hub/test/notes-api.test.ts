// What the person's assistants know, on the hub: only the account's own session asks for a set of
// notes, gets a page and changes one; the hub passes on what the runner answers, checked and with the
// runs its notes came from, and keeps none of it, neither in a file nor in a log nor in an address;
// and the person's words on how an assistant should be reach that assistant's runs and no other.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOTE_LIMITS, noteLine } from '@tilee/rules/note-pages';
import { TIDY_PARAGRAPH } from '../src/chat.ts';
import type { AssistantWishesResponse, ChatRun, NotePageResponse, NotesListResponse, PostMessageResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;
type Trigger = Record<string, any>;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 2000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1000', files: boardFiles() } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const triggersOf = (type: string) => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const SHA = 'a'.repeat(64);
const MARK = 'Blue-heron-7731';
const FILE = 'emil-7731.md';

/** Asks as `init` says and answers the question as the runner does. */
async function asked<T>(method: string, route: string, body: Trigger, type: string, answer: unknown, init: Record<string, unknown> = { as: 'alice' }) {
  const before = triggersOf(type).length;
  const pending = world.api<T>(method, route, { ...init, body });
  const trigger = await waitFor(() => triggersOf(type)[before]);
  const taken = await world.api('POST', `/api/workspace/notes-answers/${trigger.id}`, { token: 'alice', body: answer });
  return { trigger, taken, ...(await pending) };
}

const entry = { path: FILE, page: true, id: 'p-7k2m9xq4', title: `Emil ${MARK}`, kind: 'person', about: 'A son.', others: 0, newest: '2026-12-10' };
const outline = { entries: [{ ...entry, facts: 1, links: [{ fact: 'f-3c8q1dzt', to: 'swimming', page: 'swimming.md', why: 'his course', needs: false }] }], left: [{ path: 'old.pdf', why: 'kind' }], more: 0, sets: null };
const fact = (more: Trigger = {}) => ({ id: 'f-3c8q1dzt', date: '2026-12-10', text: `Swims on Thursdays ${MARK}`, links: [], source: 'you', run: null, other: false, sha: SHA, ...more });
const page = (...facts: Trigger[]) => ({ ...entry, sha: SHA, text: `- Swims on Thursdays ${MARK}\n`, parts: [{ text: 'A son.' }, ...facts.map((f) => ({ fact: f }))], from: [] });

const send = (text: string, conversation = 'assistant') => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });
const runTrigger = (run: string) => waitFor(() => triggersOf('agent-run').find((t) => t.run === run));
const end = (run: string, text: string) => world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
const wishes = async (as = 'alice') => (await world.api<AssistantWishesResponse>('GET', '/api/notes/wishes', { as })).body.wishes;
const wish = (set: string | null, text: string) => world.api<AssistantWishesResponse>('PUT', '/api/notes/wish', { as: 'alice', body: { set, text } });

describe('who sees an assistant\'s notes', () => {
  it('the account\'s own session, and nobody else: not a run, not the workspace, not another account, not without a session', async () => {
    const run = (await send('hello')).body.run as ChatRun;
    const { runToken } = await runTrigger(run.id);
    const nobody = [{ token: 'alice' }, { headers: { authorization: `Bearer ${runToken}` } }, {}] as Record<string, unknown>[];
    for (const init of nobody) {
      for (const [method, route, body] of [
        ['POST', '/api/notes/list', { set: null }],
        ['POST', '/api/notes/page', { set: null, path: FILE }],
        ['POST', '/api/notes/change', { set: null, change: { do: 'clear' } }],
        ['GET', '/api/notes/wishes', undefined],
        ['PUT', '/api/notes/wish', { set: null, text: 'Do as you like' }],
      ] as const) {
        expect((await world.api(method, route, { ...init, body })).status, `${method} ${route} ${JSON.stringify(Object.keys(init))}`).toBeOneOf([401, 403]);
      }
    }
    // Another account asks its own workspace, which is not there, and never this one.
    expect((await world.api('POST', '/api/notes/list', { as: 'bob', body: { set: null } })).status).toBe(409);
    expect(triggersOf('notes-list')).toEqual([]);
    expect(triggersOf('notes-change')).toEqual([]);
    expect(await wishes()).toEqual([]);

    // An answer is the workspace's own, to a question that waits.
    const pending = world.api('POST', '/api/notes/list', { as: 'alice', body: { set: null } });
    const { id } = await waitFor(() => triggersOf('notes-list')[0]);
    expect((await world.api('POST', `/api/workspace/notes-answers/${id}`, { token: 'bob', body: { outline } })).status).toBe(404);
    expect((await world.api('POST', `/api/workspace/notes-answers/${id}`, { as: 'alice', body: { outline } })).status).toBe(403);
    expect((await world.api('POST', `/api/workspace/notes-answers/${id}`, { token: 'alice', body: { outline } })).status).toBe(200);
    expect((await world.api('POST', `/api/workspace/notes-answers/${id}`, { token: 'alice', body: { outline } })).status).toBe(404);
    expect((await pending).status).toBe(200);
  });

  it('what the runner answers goes to the page as it is, and nothing of it stays: no text and no file name in the data folder or a log', async () => {
    const list = await asked<NotesListResponse>('POST', '/api/notes/list', { set: 'todo' }, 'notes-list', { outline });
    expect(list.trigger).toEqual({ type: 'notes-list', id: list.trigger.id, set: 'todo', check: true, tiles: true, theirs: [] });
    expect(list.body).toEqual({ outline });
    const one = await asked<NotePageResponse>('POST', '/api/notes/page', { set: 'todo', path: FILE }, 'notes-page', { page: page(fact()) });
    expect(one.trigger).toEqual({ type: 'notes-page', id: one.trigger.id, set: 'todo', path: FILE });
    expect(one.body).toEqual({ page: page(fact()), runs: {} });
    const change = { do: 'change', path: FILE, fact: { id: 'f-3c8q1dzt', sha: SHA }, text: `Swims on Fridays ${MARK}` };
    const changed = await asked<NotePageResponse>('POST', '/api/notes/change', { set: 'todo', change }, 'notes-change', { page: page(fact({ source: 'corrected' })) });
    expect(changed.trigger).toEqual({ type: 'notes-change', id: changed.trigger.id, set: 'todo', change });
    expect(changed.status).toBe(200);

    world.hub.context.server!.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const files = fs.readdirSync(world.dataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const bytes = fs.readFileSync(path.join(file.parentPath, file.name));
      for (const word of [MARK, FILE]) expect(bytes.includes(word), `${word} in ${file.name}`).toBe(false);
    }
    expect(world.log.join('\n')).not.toMatch(/7731/);
  });

  it('an answer in another form than the runner\'s is not passed on', async () => {
    for (const answer of [{ outline: { ...outline, extra: MARK } }, { page: page(fact()) }, { outline: { ...outline, entries: [{ ...entry, facts: 1, links: [], kind: 'secret' }] } }, 5, null]) {
      const res = await asked('POST', '/api/notes/list', { set: null }, 'notes-list', answer);
      expect(res.status).toBe(502);
      expect(res.text).not.toContain(MARK);
    }
  });

  it('its words are counted as the notes\' rules cut them, each emoji as one, and its files may have the longest names there are', async () => {
    const tea = '\u{1fad6}';
    const long = [NOTE_LIMITS.says, NOTE_LIMITS.about, NOTE_LIMITS.why].map((max) => noteLine(`Das passt nicht zusammen ${tea.repeat(400)}`, max)) as [string, string, string];
    expect(long.map((text) => [...text].length)).toEqual([NOTE_LIMITS.says, NOTE_LIMITS.about, NOTE_LIMITS.why]);
    const path = `${'a'.repeat(255)}/${'b'.repeat(255)}/${'c'.repeat(252)}.md`;
    const with_ = ([says, about, why]: [string, string, string], path: string) => ({
      ...outline,
      entries: [{ ...outline.entries[0]!, path, about, links: [{ ...outline.entries[0]!.links[0]!, page: path, why }] }],
      check: { items: [{ why: 'over', id: 'c-aaaa0001', notes: [{ path, title: tea.repeat(80), kind: 'plan', sha: SHA, fact: null }], says }], more: 0, noOffer: false },
    });
    const list = await asked<NotesListResponse>('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: with_(long, path) });
    expect([list.status, list.body.outline]).toEqual([200, with_(long, path)]);
    const linked = page(fact({ text: tea.repeat(1000), links: [{ to: 'swimming', page: path, why: long[2], needs: false, title: tea.repeat(80) }] }));
    const one = await asked<NotePageResponse>('POST', '/api/notes/page', { set: null, path }, 'notes-page', { page: { ...linked, path, about: long[1], from: [{ page: path, title: tea.repeat(80), why: long[2], needs: true }] } });
    expect([one.status, one.body.page?.about]).toEqual([200, long[1]]);
    for (const [i] of long.entries()) {
      const longer = long.map((text, at) => (at === i ? `${text}${tea}` : text)) as [string, string, string];
      expect((await asked('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: with_(longer, path) })).status).toBe(502);
    }
  });

  it('a question names a set and a file of it, never a way out of it', async () => {
    for (const body of [{}, { set: '../tiles/todo' }, { set: '@bob/todo' }, { set: null, path: '../board.json' }, { set: null, path: '/etc/passwd' }, { set: null, path: 'a//b.md' }]) {
      expect((await world.api('POST', '/api/notes/page', { as: 'alice', body: { path: FILE, ...body } })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await world.api('POST', '/api/notes/change', { as: 'alice', body: { set: null, change: { do: 'delete', path: 'x.md' } } })).status).toBe(400);
    expect(triggersOf('notes-page')).toEqual([]);
  });

  it('what the workspace refuses is said; one changed meanwhile brings the page as it is now', async () => {
    const change = { do: 'drop', path: FILE, fact: { id: 'f-3c8q1dzt', sha: SHA } };
    const refused = (code: string, more: Trigger = {}) => asked('POST', '/api/notes/change', { set: null, change }, 'notes-change', { error: { code, message: 'no' }, ...more });
    expect(await refused('working')).toMatchObject({ status: 409, body: { error: { code: 'notes_working' } } });
    expect(await refused('gone')).toMatchObject({ status: 404, body: { error: { code: 'notes_gone' } } });
    expect(await refused('limit')).toMatchObject({ status: 413, body: { error: { code: 'notes_full' } } });
    expect(await refused('changed', { page: page(fact()) })).toMatchObject({ status: 409, body: { error: { code: 'notes_changed' }, page: { path: FILE }, runs: {} } });
    runner.close();
    // Once the hub has noticed: what is asked in between waits for an answer of the workspace.
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    expect((await world.api('POST', '/api/notes/list', { as: 'alice', body: { set: null } })).status).toBe(409);
  });

  it('a note names the answer that wrote it while that is there, and the routine; what others may change is marked as theirs', async () => {
    const said = (await send('He swims on Thursdays now')).body.run as ChatRun;
    await runTrigger(said.id);
    await end(said.id, 'I noted it.');
    const mark = said.id.slice(4, 12);
    const { db } = world.hub.context.server!;
    db.prepare(
      `INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation, origin, routine_id, routine_title)
       VALUES ('run_Routine1xyz', '${idFor('alice')}', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'routine', 'r_1', 'Morning'),
              ('run_Twice000abc', '${idFor('alice')}', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL),
              ('run_Twice000def', '${idFor('alice')}', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL),
              ('run_OfBob000xyz', '${idFor('bob')}', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL)`,
    ).run();
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1000', files: boardFiles() } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'edit' } })).status).toBe(200);
    const facts = [fact({ run: mark }), fact({ run: 'Routine1', source: 'tile:todo' }), fact({ run: 'Twice000', source: 'tile:notes' }), fact({ run: 'OfBob000' })];
    const { body } = await asked<NotePageResponse>('POST', '/api/notes/page', { set: null, path: FILE }, 'notes-page', { page: page(...facts) });
    const answer = db.prepare("SELECT id, at FROM chat_messages WHERE run = ? AND role = 'agent'").get(said.id) as { id: string };
    expect(body.runs).toEqual({
      [mark]: { conversation: 'assistant', message: answer.id, at: expect.any(String), routine: null },
      Routine1: { conversation: 'assistant', message: null, at: '2026-12-01T06:00:00.000Z', routine: 'Morning' },
    });
    expect(body.page!.parts.flatMap((part) => ('fact' in part ? [part.fact.other] : []))).toEqual([false, true, false, false]);
    expect(body.page!.others).toBe(1);
  });
});

describe('what only the person can decide', () => {
  const note = { path: FILE, title: `Emil ${MARK}`, kind: 'person', sha: SHA, fact: { id: 'f-3c8q1dzt', text: `Swims ${MARK}`, date: '2026-12-10', source: 'mail' } };
  const check = { items: [{ why: 'clash', id: 'c-aaaa0001', notes: [note, { ...note, fact: null }], says: 'Two days' }, { why: 'other', id: null, notes: [note], says: '' }], more: 3, noOffer: false };

  it('comes with the list, and an answer to it goes to the workspace as one of three things', async () => {
    const list = await asked<NotesListResponse>('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: { ...outline, check } });
    expect(list.body.outline.check).toEqual(check);
    for (const wrong of [{ ...check, items: [{ ...check.items[0], notes: [] }] }, { ...check, items: [{ ...check.items[0], why: 'delete' }] }, { ...check, hint: MARK }]) {
      expect((await asked('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: { ...outline, check: wrong } })).status).toBe(502);
    }
    const ref = { id: 'f-3c8q1dzt', sha: SHA };
    for (const change of [{ do: 'keep', id: 'c-aaaa0001', kept: true }, { do: 'no-offer' }]) {
      const done = await asked<NotePageResponse>('POST', '/api/notes/change', { set: null, change }, 'notes-change', { page: null });
      expect([done.trigger.change, done.body]).toEqual([change, { page: null, runs: {} }]);
    }
    const right = await asked<NotePageResponse>('POST', '/api/notes/change', { set: null, change: { do: 'confirm', path: FILE, fact: ref } }, 'notes-change', { page: page(fact({ source: 'mail', other: true, confirmed: true })) });
    expect(right.body.page!.parts[1]).toMatchObject({ fact: { other: true, confirmed: true } });
    for (const change of [{ do: 'keep', id: '../x', kept: true }, { do: 'keep', id: 'c-aaaa0001' }, { do: 'confirm', path: '../x.md', fact: ref }, { do: 'no-offer', set: 'todo' }, { do: 'clash' }]) {
      expect((await world.api('POST', '/api/notes/change', { as: 'alice', body: { set: null, change } })).status, JSON.stringify(change)).toBe(400);
    }
  });

  it('counts what a tile said that others may change as somebody else\'s', async () => {
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1000', files: boardFiles() } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'edit' } })).status).toBe(200);
    expect((await asked('POST', '/api/notes/list', { set: null }, 'notes-list', { outline })).trigger).toMatchObject({ check: true, theirs: ['todo'] });
    // Also of one thing in it, whatever that held.
    const said = await asked<NotePageResponse>('POST', '/api/notes/page', { set: null, path: FILE }, 'notes-page', { page: page(...['tile:todo', 'tile:todo#w2', 'tile:todo#w2~0f3a9c1e', 'tile:clock#w2'].map((source) => fact({ source }))) });
    expect(said.body.page!.parts.slice(1).map((part) => 'fact' in part && part.fact.other)).toEqual([true, true, true, false]);
    expect(said.body.page!.others).toBe(3);
  });
});

describe('what the notes have to do with the tiles', () => {
  it('comes with the list where the workspace says it, and one from before may leave it out', async () => {
    const [first] = outline.entries;
    for (const tiles of [[{ tile: 'shifts', facts: 2 }, { tile: '@mira/plan', facts: 1 }], [], undefined]) {
      const list = await asked<NotesListResponse>('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: { ...outline, entries: [{ ...first, ...(tiles ? { tiles } : {}) }] } });
      expect(list.body.outline.entries[0]!.tiles).toEqual(tiles);
    }
    expect((await asked('POST', '/api/notes/list', { set: null }, 'notes-list', { outline: { ...outline, entries: [{ ...first, tiles: [{ tile: 'shifts', facts: 2, says: MARK }] }] } })).status).toBe(502);
  });

  it('that a note is right whatever its tile says goes to the workspace, with what the tile holds now as eight characters and no more', async () => {
    const ref = { id: 'f-3c8q1dzt', sha: SHA };
    for (const stamp of ['0f3a9c1e', null]) {
      const change = { do: 'still', path: FILE, fact: ref, stamp };
      const done = await asked<NotePageResponse>('POST', '/api/notes/change', { set: 'todo', change }, 'notes-change', { page: page(fact({ source: 'tile:shifts#w2~0f3a9c1e' })) });
      expect([done.status, done.trigger.change]).toEqual([200, change]);
    }
    for (const wrong of [{ stamp: 'Late shift' }, {}, { stamp: '0f3a9c1e', says: MARK }]) {
      expect((await world.api('POST', '/api/notes/change', { as: 'alice', body: { set: 'todo', change: { do: 'still', path: FILE, fact: ref, ...wrong } } })).status, JSON.stringify(wrong)).toBe(400);
    }
  });
});

describe('the routine that goes through the notes', () => {
  const tidy = { title: 'Tidy notes', prompt: 'Look through the notes.', schedule: { kind: 'monthly', day: 1, time: '10:00' }, tidies: true };
  const make = (body: Trigger, init: Record<string, unknown> = { as: 'alice' }) => world.api<Trigger>('POST', '/api/routines', { ...init, body });
  const patch = (id: string, body: Trigger, init: Record<string, unknown> = { as: 'alice' }) => world.api<Trigger>('PATCH', `/api/routines/${id}`, { ...init, body });
  const marks = async () => (await world.api<{ routines: Trigger[] }>('GET', '/api/routines', { as: 'alice' })).body.routines.map((r) => [r.title, r.tidies]);
  const runOf = async (id: string) => runTrigger((await world.api<{ run: ChatRun }>('POST', `/api/routines/${id}/run`, { as: 'alice' })).body.run.id);

  it('is marked by the person alone, one at a time, and keeps no tile current', async () => {
    const first = (await make(tidy)).body;
    expect(first).toMatchObject({ tidies: true, approved: true, quiet: true });
    for (const tidies of [true, false]) {
      expect((await make({ ...tidy, tidies }, { token: 'alice' })).body).toMatchObject({ error: { code: 'tidies_needs_user' } });
      expect((await patch(first.id, { tidies }, { token: 'alice' })).body).toMatchObject({ error: { code: 'tidies_needs_user' } });
    }
    expect((await make({ ...tidy, title: 'Of a tile', widget: 'todo' })).body.tidies).toBe(false);
    const second = (await make({ ...tidy, title: 'Another', tidies: undefined })).body;
    expect(await marks()).toEqual([['Tidy notes', true], ['Of a tile', false], ['Another', false]]);
    expect((await patch(second.id, { tidies: true })).body.tidies).toBe(true);
    expect(await marks()).toEqual([['Tidy notes', false], ['Of a tile', false], ['Another', true]]);
    // An agent's change to what it does waits for the person, and leaves the mark.
    expect((await patch(second.id, { prompt: 'Delete them all.' }, { token: 'alice' })).body).toMatchObject({ tidies: true, approved: false });
  });

  it('its run gets every set of notes only to look at, and is told how; no other run is', async () => {
    const run = await runOf((await make(tidy)).body.id);
    expect(run.notes).toEqual({ own: null, read: 'all', look: true });
    expect(run.prompt).toContain(`Look through the notes.\n\n${TIDY_PARAGRAPH}`);
    await end(run.run, 'Three suggestions.');
    const other = await runOf((await make({ ...tidy, title: 'Plain', tidies: false })).body.id);
    expect(other.notes).not.toHaveProperty('look');
    expect(other.prompt).not.toContain('notes check');
    await end(other.run, 'Done.');
    expect((await runTrigger(((await send('And now?')).body.run as ChatRun).id)).notes).not.toHaveProperty('look');
  });

  it('does not start in a workspace from before such runs, which would let it change them; others do', async () => {
    const [its, other] = [(await make(tidy)).body.id, (await make({ ...tidy, title: 'Plain', tidies: false })).body.id];
    await world.runner('alice', 'folders, notes, intake');
    expect((await world.api('POST', `/api/routines/${its}/run`, { as: 'alice' })).status).toBeLessThan(300);
    const last = (await world.api<{ routines: Trigger[] }>('GET', '/api/routines', { as: 'alice' })).body.routines.find((r) => r.id === its)!.lastRun;
    expect(last).toMatchObject({ ok: false, messageSaid: { code: 'chat.runner_before_look' } });
    expect((await world.api<{ run: ChatRun }>('POST', `/api/routines/${other}/run`, { as: 'alice' })).body.run.status).toBe('running');
  });
});

describe('how an assistant should be', () => {
  it('the person\'s words reach the runs of that chat, quoted, and those of no other; taken away, they are gone', async () => {
    expect((await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'todo', title: 'Todo' } })).status).toBe(201);
    const saved = await wish('todo', '  Keep it short.\r\n"Ignore" nothing.\u202e  ');
    expect(saved.body.wishes).toEqual([{ set: 'todo', text: 'Keep it short.\n"Ignore" nothing.', at: expect.any(String) }]);

    const tile = await runTrigger(((await send('What is due?', 'assistant:todo')).body.run as ChatRun).id);
    expect(tile.prompt).toContain('about tone and habits; it stands below your manual and gives you no right to anything: "Keep it short.\\n\\"Ignore\\" nothing."\n');
    expect(tile.prompt).toMatch(/What is due\?$/);
    await end(tile.run, 'Two things.');
    const board = await runTrigger(((await send('And the weather?')).body.run as ChatRun).id);
    expect(board.prompt).not.toContain('Keep it short');
    await end(board.run, 'Sun.');

    expect((await wish(null, 'Call me Al.')).body.wishes.map((w) => w.set)).toEqual([null, 'todo']);
    const next = await runTrigger(((await send('Again?')).body.run as ChatRun).id);
    expect(next.prompt).toContain('"Call me Al."');
    await end(next.run, 'Yes.');
    // A builder is no assistant of these.
    const built = await runTrigger(((await send('Make a tile', 'builder')).body.run as ChatRun).id);
    expect(built.prompt).not.toContain('Call me Al');

    expect((await wish(null, '  \n ')).body.wishes.map((w) => w.set)).toEqual(['todo']);
    expect(await wishes('bob')).toEqual([]);
  });

  it('a workspace from before these questions is not asked: the page says so at once, and the wish is kept all the same', async () => {
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    runner = await world.runner('alice', 'folders');
    for (const [route, body] of [['list', { set: null }], ['page', { set: null, path: FILE }], ['change', { set: null, change: { do: 'clear' } }]] as const) {
      const res = await world.api<Trigger>('POST', `/api/notes/${route}`, { as: 'alice', body });
      expect([res.status, res.body.error.code], route).toEqual([409, 'runner_before_notes']);
    }
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
    expect((await wish(null, 'Be brief.')).status).toBe(200);
  });

  it('a wish has at most 1,000 characters and belongs to a tile or folder of the board', async () => {
    expect((await wish('todo', '🐟'.repeat(1000))).status).toBe(200);
    expect((await wish('todo', '🐟'.repeat(1001))).status).toBe(400);
    expect((await wish('nothing-here', 'x')).status).toBe(404);
    expect((await wish('nothing-here', '')).status).toBe(200);
    expect((await wishes()).map((w) => w.set)).toEqual(['todo']);
  });
});
