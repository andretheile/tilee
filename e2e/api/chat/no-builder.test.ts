// Accounts without the builder: the default for new persons, every way to the builder refused with
// `builder_off`, a builder run and a queue stopped by the switch, the line before the assistant's
// prompt, and the person acting for a page account.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { idFor } from '../support/numbers.ts';
import type { ChatResponse, PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const BUILDER_OFF_MESSAGE = 'the builder is switched off for this account by an administrator of this server; write to the assistant instead';
const NO_BUILDER_LINE = 'This person works without a builder: nobody makes or changes tiles for them. Never offer to hand something to a builder or use `bin/board suggest-build`; say what can be done with their data, Today, routines or tiles from the gallery.';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld({ env: { ADMINS: 'olga' } });
  await world.addUser('olga');
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  }
  runner = await world.runner('alice');
});
afterEach(() => world.close());

type Trigger = Record<string, any>;

/** What the administrator does on their page. */
const switchBuilder = async (handle: string, on: boolean) => {
  const { status, body } = await world.api('PUT', `/api/admin/accounts/${handle}/builder`, { as: 'olga', body: { on } });
  return status === 200 ? 'done' : body.error.code;
};
const newOnesBuild = (on: boolean) => world.api('PUT', '/api/admin/new-accounts', { as: 'olga', body: { builder: on } });
const hasBuilder = async (handle: string) => (await world.api('GET', '/api/me', { as: handle })).body.noBuilder === undefined;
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
const status = async (run: string, user = 'alice') => (world.file(user).runs([run]))[0]!.status;
const REFUSED = { status: 403, body: { error: { code: 'builder_off', message: BUILDER_OFF_MESSAGE } } };

/** A session of its own for `handle`, acting for the page account `account`. */
async function actingCookie(handle: string, account: string): Promise<string> {
  const cookie = await world.session(handle);
  expect((await call(cookie, 'POST', '/api/session/act-as', { handle: account })).status).toBe(200);
  return cookie;
}

async function call(cookie: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  return world.api(method, path, { headers: { cookie }, body });
}

describe('the default for new accounts', () => {
  it('every account until now keeps the builder; with the default off, a person made by an invitation starts without it; a page account has no switch', async () => {
    expect((await world.api('GET', '/api/admin/new-accounts', { as: 'olga' })).body.builder).toBe(true);
    expect(await hasBuilder('alice')).toBe(true);

    expect((await newOnesBuild(false)).body.builder).toBe(false);
    await world.addUser('carol');
    expect(await hasBuilder('carol')).toBe(false);
    expect((world.db.prepare(`SELECT builder_off_at FROM users WHERE id = '${idFor('carol')}'`).get() as { builder_off_at: string }).builder_off_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await world.api('GET', '/api/me', { as: 'carol' })).body).toMatchObject({ user: { handle: 'carol' }, noBuilder: true });
    // Those made before keep what they had.
    expect(await hasBuilder('alice')).toBe(true);

    await newOnesBuild(true);
    await world.addUser('erin');
    expect(await hasBuilder('erin')).toBe(true);
    expect(await hasBuilder('carol')).toBe(false);

    // A page account gets no value and has no switch; what counts there is the person acting.
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    expect(world.db.prepare(`SELECT builder_off_at FROM users WHERE id = '${idFor('projectx')}'`).get()).toEqual({ builder_off_at: null });
    expect(await switchBuilder('projectx', false)).toBe('not_a_person');
    expect(await switchBuilder('nobody', false)).toBe('unknown_account');
    expect(await switchBuilder('carol', false)).toBe('done');
    expect(await switchBuilder('carol', true)).toBe('done');
    expect(await hasBuilder('carol')).toBe(true);
  });
});

describe('a person without the builder', () => {
  it('is refused every way to the builder, a command and a new conversation included, before a wake; the history stays readable', async () => {
    expect(await switchBuilder('alice', false)).toBe('done');
    expect(await send('Add a weather widget')).toMatchObject(REFUSED);
    expect(await send('/help')).toMatchObject(REFUSED);
    expect(await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'builder' } })).toMatchObject(REFUSED);
    expect((await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'assistant' } })).status).toBe(200);
    expect((await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).status).toBe(200);
    // Neither do they write a script themselves, which runs with what the board's others have.
    const script = { title: 'Files', language: 'python', code: 'print(1)', every: '1h', whileAsleep: false, secrets: [] };
    expect(await world.api('POST', '/api/scripts', { as: 'alice', body: { script } })).toMatchObject({ status: 403, body: { error: { code: 'builder_off' } } });
    // Bob's workspace is not connected: the refusal comes first, nothing is woken.
    await switchBuilder('bob', false);
    expect(await send('Add a widget', 'builder', 'bob')).toMatchObject(REFUSED);
    for (const who of ['alice', 'bob']) expect((world.file(who).messages()).filter((m) => m.conversation === 'builder')).toEqual([]);
    expect(triggers('agent-run')).toEqual([]);
  });

  it('has an assistant, tile chats and routines that are told so before the prompt; the assistant cannot hand anything to a builder', async () => {
    await switchBuilder('alice', false);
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
    await switchBuilder('alice', true);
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

    expect(await switchBuilder('alice', false)).toBe('done');
    await waitFor(() => (triggers('run-cancel').some((t) => t.run === first.id) ? true : undefined));
    expect([await status(second.id), await status(third.id)]).toEqual(['cancelled', 'cancelled']);
    expect((await chat()).queued).toBe(0);
    await page.waitFor((e) => e.event === 'builder');
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder).toBe(true);
    // The runner stops it; nothing that waited starts after it.
    await end(first.id, 'alice', { kind: 'cancelled', message: 'The run was stopped.' });
    expect(await status(first.id)).toBe('cancelled');
    expect(triggers('agent-run')).toHaveLength(1);

    expect(await switchBuilder('alice', true)).toBe('done');
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.noBuilder).toBeUndefined();
    const history = await chat();
    expect(history.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['Build one', 'Build two', 'Build three']);
    expect((await send('Build four')).status).toBe(202);
    const again = await nextRun(2);
    expect(again).toMatchObject({ mode: 'builder', prompt: 'Build four', conversation: started.conversation, newConversation: false });
  });
});

describe('a page account', () => {
  it('a person without the builder cannot build for it, and their builder run there stops; another manager’s goes on', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    expect((await world.api('PUT', '/api/page-accounts/projectx/managers/bob', { as: 'alice' })).status).toBeLessThan(300);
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

    await switchBuilder('alice', false);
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
