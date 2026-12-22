// What the person's assistants know, on the hub: only the account's own session asks for a set of
// notes, gets a page and changes one; the hub passes on what the runner answers, checked and with the
// runs its notes came from, and keeps none of it, neither in a file nor in a log nor in an address;
// and the person's words on how an assistant should be reach that assistant's runs and no other.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantWishesResponse, ChatRun, NotePageResponse, NotesListResponse, PostMessageResponse } from '../src/shared/types.ts';
import { boardFiles, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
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
    expect(list.trigger).toEqual({ type: 'notes-list', id: list.trigger.id, set: 'todo' });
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
    await waitFor(async () => (await world.api('POST', '/api/notes/list', { as: 'alice', body: { set: null } })).status === 409);
  });

  it('a note names the answer that wrote it while that is there, and the routine; what others may change is marked as theirs', async () => {
    const said = (await send('He swims on Thursdays now')).body.run as ChatRun;
    await runTrigger(said.id);
    await end(said.id, 'I noted it.');
    const mark = said.id.slice(4, 12);
    const { db } = world.hub.context.server!;
    db.prepare(
      `INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation, origin, routine_id, routine_title)
       VALUES ('run_Routine1xyz', 'alice', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'routine', 'r_1', 'Morning'),
              ('run_Twice000abc', 'alice', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL),
              ('run_Twice000def', 'alice', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL),
              ('run_OfBob000xyz', 'bob', 'done', 'claude', 'm', 'cv_1', 0, '2026-12-01T06:00:00.000Z', 'assistant', 'chat', NULL, NULL)`,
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
    await waitFor(() => !world.hub.context.server!.triggers.isOnline('alice'));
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
