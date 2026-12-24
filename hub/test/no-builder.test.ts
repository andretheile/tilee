// Accounts without the builder: the default for new persons, every way to the builder refused with
// `builder_off`, a builder run and a queue stopped by the switch, the line before the assistant's
// prompt, and the person acting for a page account.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILDER_OFF_MESSAGE, setBuilder } from '../src/builder-switch.ts';
import { NO_BUILDER_LINE } from '../src/chat.ts';
import type { ChatResponse, PostMessageResponse } from '../src/shared/types.ts';
import { allMessages, keptIn } from './chat-records.ts';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  }
  runner = await world.runner('alice');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

type Trigger = Record<string, any>;

const server = () => world.hub.context.server!;
const switchBuilder = (handle: string, on: boolean) => setBuilder(server(), world.hub.context.bus, idFor(handle), on);
const chat = async (conversation = 'builder', as = 'alice') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as })).body;
const send = (text: string, conversation = 'builder', as = 'alice') => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as, body: { text, conversation } });
const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const nextRun = async (count: number, stream = runner) => {
  await waitFor(() => (triggers('agent-run', stream).length >= count ? true : undefined));
  return triggers('agent-run', stream)[count - 1]!;
};
const end = (run: string, token = 'alice', error: { kind: string; message: string } | null = null) =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token, body: { events: [{ type: 'end', ok: error === null, text: error ? '' : 'Done.', error, commit: null }] } });
const withRun = (method: string, path: string, runToken: string, body?: unknown) => world.api(method, path, { headers: { authorization: `Bearer ${runToken}` }, body });
const status = async (run: string, user = 'alice') => (await keptIn(world).runs(idFor(user), [run]))[0]!.status;
const REFUSED = { status: 403, body: { error: { code: 'builder_off', message: BUILDER_OFF_MESSAGE } } };

/** A session of its own for `handle`, acting for the page account `account`. */
async function actingCookie(handle: string, account: string): Promise<string> {
  const cookie = `board_session=${server().accounts.createSession(idFor(handle))}`;
  expect((await call(cookie, 'POST', '/api/session/act-as', { handle: account })).status).toBe(200);
  return cookie;
}

async function call(cookie: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { cookie };
  if (method !== 'GET') headers.origin = BASE;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await world.hub.shellApp.request(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

describe('the default for new accounts', () => {
  it('every account until now keeps the builder; with the default off, a person made by an invitation or by open registration starts without it; a page account has no switch', async () => {
    const accounts = server().accounts;
    expect(accounts.newAccountsWithoutBuilder()).toBe(false);
    expect(accounts.hasBuilder(idFor('alice'))).toBe(true);
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder).toBeUndefined();

    accounts.setNewAccountsWithoutBuilder(true);
    expect(accounts.newAccountsWithoutBuilder()).toBe(true);
    world.addUser('carol');
    expect(accounts.hasBuilder(idFor('carol'))).toBe(false);
    expect((server().db.prepare(`SELECT builder_off_at FROM users WHERE id = '${idFor('carol')}'`).get() as { builder_off_at: string }).builder_off_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await world.api('GET', '/api/me', { as: 'carol' })).body).toMatchObject({ user: { handle: 'carol' }, noBuilder: true });
    const open = accounts.createOpenAccount({ handle: 'dave', name: 'Dave Example', password: 'x' }, { registration: 'open', maxAccounts: 100, address: { lookup: 'dave@example.com', display: 'dave@example.com' } });
    expect(open.ok).toBe(true);
    expect(accounts.hasBuilder(idFor('dave'))).toBe(false);
    // Those made before keep what they had.
    expect(accounts.hasBuilder(idFor('alice'))).toBe(true);

    accounts.setNewAccountsWithoutBuilder(false);
    world.addUser('erin');
    expect(accounts.hasBuilder(idFor('erin'))).toBe(true);
    expect(accounts.hasBuilder(idFor('carol'))).toBe(false);

    // A page account gets no value and has no switch; what counts there is the person acting.
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    expect(server().db.prepare(`SELECT builder_off_at FROM users WHERE id = '${idFor('projectx')}'`).get()).toEqual({ builder_off_at: null });
    expect(switchBuilder('projectx', false)).toEqual({ ok: false, reason: 'not_a_person' });
    expect(switchBuilder('nobody', false)).toEqual({ ok: false, reason: 'not_found' });
    expect(switchBuilder('carol', false)).toEqual({ ok: true, changed: false });
    expect(switchBuilder('carol', true)).toEqual({ ok: true, changed: true });
    expect(accounts.hasBuilder(idFor('carol'))).toBe(true);
  });
});

describe('a person without the builder', () => {
  it('is refused every way to the builder, a command and a new conversation included, before a wake; the history stays readable', async () => {
    expect(switchBuilder('alice', false)).toEqual({ ok: true, changed: true });
    expect(await send('Add a weather widget')).toMatchObject(REFUSED);
    expect(await send('/help')).toMatchObject(REFUSED);
    expect(await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'builder' } })).toMatchObject(REFUSED);
    expect((await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant' } })).status).toBe(200);
    expect((await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).status).toBe(200);
    // Bob's workspace is not connected: the refusal comes first, nothing is woken.
    switchBuilder('bob', false);
    expect(await send('Add a widget', 'builder', 'bob')).toMatchObject(REFUSED);
    for (const who of ['alice', 'bob']) expect((await allMessages(world, idFor(who))).filter((m) => m.conversation === 'builder')).toEqual([]);
    expect(triggers('agent-run')).toEqual([]);
  });

  it('has an assistant, tile chats and routines that are told so before the prompt; the assistant cannot hand anything to a builder', async () => {
    switchBuilder('alice', false);
    const ask = await send('What is on my list?', 'assistant');
    expect(ask.status).toBe(202);
    const run = await nextRun(1);
    expect(run).toMatchObject({ mode: 'assistant', origin: 'chat', prompt: `${NO_BUILDER_LINE}\n\nWhat is on my list?` });
    expect(NO_BUILDER_LINE).toContain('`bin/board suggest-build`');
    const suggestion = await withRun('POST', `/api/workspace/runs/${run.run}/suggestion`, run.runToken, { request: 'Add a list widget' });
    expect(suggestion).toMatchObject({ status: 403, body: { error: { code: 'builder_off', message: 'this person has no builder: say what you would change instead, and never offer a hand-over' } } });
    await end(run.run);
    // A routine, whose person is its owner.
    const routine = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Often', prompt: 'Check.', schedule: { kind: 'every', minutes: 15 } } });
    expect(routine.status).toBe(201);
    expect((await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' })).status).toBe(202);
    const routineRun = await nextRun(2);
    expect(routineRun.origin).toBe('routine');
    expect(routineRun.prompt.startsWith(`${NO_BUILDER_LINE}\n\n`)).toBe(true);
    await end(routineRun.run);
    // With the builder again, the assistant is told nothing of it: before the message stands what the
    // routine wrote (chat-context.ts) and nothing else, and before the next one nothing at all.
    switchBuilder('alice', true);
    await send('And now?', 'assistant');
    const again = await nextRun(3);
    expect(again.prompt).not.toContain(NO_BUILDER_LINE);
    expect(again.prompt).toMatch(/^Said here earlier: [^\n]+\n- At [^ ]+Z, the routine "Often" wrote: "[^"\n]+"\n\nThe user's message:\nAnd now\?$/);
    await end(again.run);
    await send('And then?', 'assistant');
    expect((await nextRun(4)).prompt).toBe('And then?');
  });
});

describe('switching the builder off while it works', () => {
  it('stops the running builder run as Stop does, cancels what waits, tells the open pages; on again, the history and the agent session are as they were', async () => {
    const page = await world.shell('alice');
    const first = (await send('Build one')).body.run;
    const started = await nextRun(1);
    expect(started).toMatchObject({ run: first.id, mode: 'builder' });
    const second = (await send('Build two')).body.run;
    const third = (await send('Build three')).body.run;
    expect([second.status, third.status]).toEqual(['queued', 'queued']);

    expect(switchBuilder('alice', false)).toEqual({ ok: true, changed: true });
    await waitFor(() => (triggers('run-cancel').some((t) => t.run === first.id) ? true : undefined));
    expect([await status(second.id), await status(third.id)]).toEqual(['cancelled', 'cancelled']);
    expect((await chat()).queued).toBe(0);
    await page.waitFor((e) => e.event === 'builder');
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder).toBe(true);
    // The runner stops it; nothing that waited starts after it.
    await end(first.id, 'alice', { kind: 'cancelled', message: 'The run was stopped.' });
    expect(await status(first.id)).toBe('cancelled');
    expect(triggers('agent-run')).toHaveLength(1);

    expect(switchBuilder('alice', true)).toEqual({ ok: true, changed: true });
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder).toBeUndefined();
    const history = await chat();
    expect(history.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['Build one', 'Build two', 'Build three']);
    expect((await send('Build four')).status).toBe(202);
    const again = await nextRun(2);
    expect(again).toMatchObject({ mode: 'builder', prompt: 'Build four', conversation: started.conversation, newConversation: false });
  });

  it('a builder message that waited while the switch was set without the stop (another process) never starts', async () => {
    const first = (await send('Build one')).body.run;
    await nextRun(1);
    const second = (await send('Build two')).body.run;
    expect(server().accounts.setBuilderOff(idFor('alice'), true)).toBe('changed');
    await end(first.id);
    expect(await status(second.id)).toBe('cancelled');
    expect(triggers('agent-run')).toHaveLength(1);
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'notice', notice: 'cancelled' });
  });
});

describe('a page account', () => {
  it('a person without the builder cannot build for it, and their builder run there stops; another manager’s goes on', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    expect(server().accounts.addManager(idFor('projectx'), idFor('bob'), 5)).toBe('added');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'projectx', body: REPORT })).status).toBe(200);
    const alice = await actingCookie('alice', 'projectx');
    const bob = await actingCookie('bob', 'projectx');
    expect((await call(alice, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const project = await world.runner('projectx');

    const mine = await call(alice, 'POST', '/api/chat/messages', { text: 'Build for the project', conversation: 'builder' });
    expect(mine.status).toBe(202);
    await nextRun(1, project);
    const bobs = await call(bob, 'POST', '/api/chat/messages', { text: 'And this', conversation: 'builder' });
    expect(bobs.body.run.status).toBe('queued');

    switchBuilder('alice', false);
    await waitFor(() => (triggers('run-cancel', project).some((t) => t.run === mine.body.run.id) ? true : undefined));
    expect(await status(bobs.body.run.id, 'projectx')).toBe('queued');
    expect((await call(alice, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'projectx' }, actor: { handle: 'alice' }, noBuilder: true });
    expect((await call(bob, 'GET', '/api/me')).body.noBuilder).toBeUndefined();
    expect(await call(alice, 'POST', '/api/chat/messages', { text: 'Once more', conversation: 'builder' })).toMatchObject(REFUSED);
    expect(await call(alice, 'POST', '/api/chat/new', { conversation: 'builder' })).toMatchObject(REFUSED);
    // Her question to the page account's assistant carries the line, and its suggestion is refused.
    expect((await call(alice, 'POST', '/api/chat/messages', { text: 'What is planned?', conversation: 'assistant' })).status).toBe(202);
    const ask = await nextRun(2, project);
    expect(ask).toMatchObject({ mode: 'assistant', prompt: `${NO_BUILDER_LINE}\n\nWhat is planned?` });
    expect((await withRun('POST', `/api/workspace/runs/${ask.run}/suggestion`, ask.runToken, { request: 'x' })).body).toMatchObject({ error: { code: 'builder_off' } });
    // Her run ends; Bob's waiting one starts.
    await end(mine.body.run.id, 'projectx', { kind: 'cancelled', message: 'The run was stopped.' });
    const next = await nextRun(3, project);
    expect(next).toMatchObject({ run: bobs.body.run.id, mode: 'builder', prompt: 'And this' });
  });
});
