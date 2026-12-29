// What an app does with the board's assistant: it hands over a message and waits for the answer, or comes
// back for it. And what holds an app back while something works for the person: an app may be the one that
// the agent itself uses, so it does no more than what works there may do.

import { afterEach, beforeEach, expect, onTestFinished, test } from 'vitest';
import { AppMaker } from '../support/app-maker.ts';
import { publish, REPORT } from '../support/board.ts';
import { Machine } from '../support/machine.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, callTool, createMcpWorld, ofTheBoard, type AppAccess } from '../support/mcp-world.ts';
import { runnerKey } from '../support/runner-key.ts';
import type { AppScope, ChatResponse, Routine } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, type World } from '../support/world.ts';

const ALL: AppScope[] = ['board:read', 'board:write', 'board:assistant'];
const GOES = expect.stringMatching(/^(queued|running)$/);

type Trigger = Record<string, any>;

let world: World;
let app: AppAccess;
let runner: EventStream;

/** Ann has an agent that is signed in, and an app that may do everything. */
async function start(made: Promise<World>): Promise<void> {
  world = await made;
  for (const [handle, name] of [['ann', 'Ann'], ['bob', 'Bob']] as const) {
    await world.addUser(handle, name, { password: PASSWORD });
    await publish(world, handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  }
  app = await accessFor(world, 'ann', ALL, { name: 'Test app' });
}

beforeEach(async () => {
  await start(createMcpWorld());
  runner = await world.runner('ann');
});
afterEach(closeWorlds);

const tool = (name: string, args?: Record<string, unknown>, by = app) => callTool(world, by.accessToken, name, args);
const says = async (name: string, args?: Record<string, unknown>, by = app) => (await tool(name, args, by)).structuredContent;
const code = async (name: string, args?: Record<string, unknown>, by = app) => (await says(name, args, by)).error?.code ?? 'done';

const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
/** The run that the runner was told of as the `count`th. */
const run = (count = 1, stream = runner) => waitFor(() => triggers('agent-run', stream)[count - 1]);
const end = async (id: string, text = 'Done.', workspace = 'ann') => {
  const ended = await world.api('POST', `/api/workspace/runs/${id}/events`, { token: workspace, body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
  expect(ended.status, ended.text).toBe(200);
};
const chat = async () => (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'ann' })).body.messages;
const types = async (text: string, conversation = 'assistant') => {
  const sent = await world.api('POST', '/api/chat/messages', { as: 'ann', body: { text, conversation } });
  expect(sent.status, sent.text).toBe(202);
  return sent.body.run.id as string;
};

test('the answer comes back when the run is over, and the chat shows which app asked', async () => {
  const waiting = tool('ask_assistant', { message: ' What is on my list? ', wait_seconds: 20 });
  const told = await run();
  expect(told).toMatchObject({ mode: 'assistant', origin: 'chat', prompt: expect.stringMatching(/"Test app"[^]*What is on my list\?/) });
  await end(told.run, 'Milk and bread.');
  const answer = await waiting;
  expect(answer.structuredContent).toEqual({ run: told.run, status: 'done', answer: 'Milk and bread.' });
  expect(ofTheBoard(answer)).toEqual(answer.structuredContent);
  expect((await chat()).find((message) => message.role === 'user')).toMatchObject({ text: 'What is on my list?', app: 'Test app' });
});

test('an app comes back for a long answer, and the same key asks once', async () => {
  const asks = { message: 'Write me a long story', key: 'story-0001', wait_seconds: 0 };
  const { run: id, status } = await says('ask_assistant', asks);
  expect([id, status]).toEqual([expect.stringMatching(/^run_/), GOES]);
  expect(await says('ask_assistant', asks)).toEqual({ run: id, status: GOES });
  expect(await code('ask_assistant', { message: 'And another', wait_seconds: 0 })).toBe('assistant_busy');
  expect(await says('get_assistant_reply', { run: id, wait_seconds: 0 })).toEqual({ run: id, status: GOES });
  expect((await run()).run).toBe(id);
  const waiting = says('get_assistant_reply', { run: id });
  await end(id, 'x'.repeat(100_000));
  const { status: ended, answer } = await waiting;
  expect([ended, answer.replace(/^x+/, ''), answer.length]).toEqual(['done', ' […] The rest is on the board.', 24_030]);
  expect(await says('ask_assistant', asks)).toEqual({ run: id, status: 'done', answer });
  expect(triggers('agent-run')).toHaveLength(1);
  // The same key of another app is another message.
  const other = await accessFor(world, 'ann', ALL, { name: 'Other app' });
  expect((await says('ask_assistant', asks, other)).run).not.toBe(id);
});

test('an app reads the answers to its own messages, and as long as it is let in', async () => {
  const other = await accessFor(world, 'ann', ALL, { name: 'Other app' });
  const waiting = tool('ask_assistant', { message: 'Tell me a secret', wait_seconds: 20 });
  const { run: id } = await run();
  expect(await code('get_assistant_reply', { run: id, wait_seconds: 0 }, other)).toBe('unknown_run');
  await new AppMaker(world).revoke({ token: app.accessToken, client_id: app.client });
  await end(id, 'The secret.');
  const answer = await waiting;
  expect([answer.isError, answer.structuredContent.error.code]).toEqual([true, 'invalid_token']);
  expect(JSON.stringify(answer)).not.toContain('The secret.');
  expect(await code('get_assistant_reply', { run: id, wait_seconds: 0 }, other)).toBe('unknown_run');

  const typed = await types('hello');
  for (const run of [typed, 'run_doesnotexist1']) expect(await code('get_assistant_reply', { run, wait_seconds: 0 }, other)).toBe('unknown_run');
});

test("what others show the person of their notes is for the person's own questions", async () => {
  const shown = async (count: number) => {
    const { run: id, runToken } = await run(count);
    const { status, body } = await world.api('GET', '/api/workspace/shown-notes', { token: runToken });
    await end(id);
    return [status, body.error?.code ?? body];
  };
  await tool('ask_assistant', { message: 'What does Bob show me?', wait_seconds: 0 });
  expect(await shown(1)).toEqual([403, 'board_chat_only']);
  await types('What does Bob show me?');
  expect(await shown(2)).toEqual([200, { from: [] }]);
});

test('some messages are not for an app to send, and some boards have nobody who would answer', async () => {
  expect(await code('ask_assistant', { message: '/model opus' })).toBe('commands_on_board_only');
  expect(await code('ask_assistant', { message: '   ' })).toBe('empty_message');
  const bobs = await accessFor(world, 'bob', ALL);
  expect(await code('ask_assistant', { message: 'hi', wait_seconds: 0 }, bobs)).toBe('workspace_offline');
  await world.workspace('bob', 'hub');
  expect(await code('ask_assistant', { message: 'hi', wait_seconds: 0 }, bobs)).toBe('no_workspace');
  expect(triggers('agent-run')).toEqual([]);
});

test("a person's apps send 20 messages an hour together", async () => {
  // Bob's workspace is not connected, so each of them ends at once.
  const bobs = [await accessFor(world, 'bob', ALL), await accessFor(world, 'bob', ALL, { name: 'Other app' })] as const;
  for (let count = 0; count < 20; count++) expect(await code('ask_assistant', { message: `hi ${count}`, wait_seconds: 0 }, bobs[count % 2])).toBe('workspace_offline');
  for (const by of bobs) expect(await code('ask_assistant', { message: 'one more', wait_seconds: 0 }, by)).toBe('too_many_messages');
  expect(await code('ask_assistant', { message: 'hi', wait_seconds: 0 })).toBe('done');
  await world.pass(3_600_000);
  // An hour later the token has to be a new one.
  const maker = new AppMaker(world);
  const accessToken = (await maker.refresh(bobs[0].refreshToken, bobs[0].client)).body.access_token;
  expect(await code('ask_assistant', { message: 'again', wait_seconds: 0 }, { ...bobs[0], accessToken })).toBe('workspace_offline');
});

test('a workspace that sleeps wakes for a message, and one that does not in time gets none', async () => {
  await start(Machine.world({ env: { MCP: 'on' }, waits: { 'sleep-wake': 1500 } }));
  const machine = await Machine.connect(world, 'ann');
  onTestFinished(() => machine.disconnect());
  await machine.fallAsleep('ann');
  const { access_token: accessToken } = (await new AppMaker(world).refresh(app.refreshToken, app.client)).body;
  const by = { ...app, accessToken };
  expect(await says('ask_assistant', { message: 'Too early', key: 'early-0001', wait_seconds: 10 }, by)).toEqual({ error: { code: 'workspace_waking', message: 'the workspace is waking up; try again in a moment' } });
  expect(await chat()).toEqual([]);

  const waiting = says('ask_assistant', { message: 'Good morning', key: 'early-0001', wait_seconds: 20 }, by);
  const stream = await machine.wake('ann');
  const told = await run(1, stream);
  await end(told.run, 'Good morning!');
  expect(await waiting).toEqual({ run: told.run, status: 'done', answer: 'Good morning!' });
  expect((await chat()).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['Good morning']);
});

test("each run is told where the apps' tools are, for its agent to be kept from them", async () => {
  await types('What is on my list?');
  const { run: id, ownMcp } = await run();
  expect(ownMcp).toBe(`${world.origin}/api/mcp`);
  await end(id);
});

test('while a routine runs, an app leaves alone what others see', async () => {
  await share();
  const made = await world.api<Routine>('POST', '/api/routines', { as: 'ann', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
  expect((await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'ann' })).status).toBe(202);
  const { run: id } = await run();
  const held = await tool('write_tile_data', { tile: 'notes', data: { text: 'hi' }, base: null });
  expect([held.structuredContent.error.code, held.content[0]!.text]).toEqual(['held_by_run', expect.stringMatching(/^One of your board's own agent runs is going right now; .* \[held_by_run\]$/)]);
  expect(await code('read_tile_data', { tile: '@bob/todo' })).toBe('held_by_run');
  expect(await code('change_tile_data', { tile: 'notes', changes: [{ op: 'add', path: '', value: {} }], base: null })).toBe('held_by_run');
  expect(await code('ask_assistant', { message: 'hi', wait_seconds: 0 })).toBe('assistant_busy');
  expect(await code('write_tile_data', { tile: 'todo', data: { a: 1 }, base: null })).toBe('done');
  expect(await code('set_today_entry', { tile: 'todo', reason: 'x', until: until() })).toBe('done');
  expect(await code('list_tiles')).toBe('done');
  await end(id);
  expect(await code('write_tile_data', { tile: 'notes', data: { text: 'hi' }, base: null })).toBe('done');
});

test("while the builder runs, an app leaves alone the day's note and what is not the person's own", async () => {
  await share();
  await types('Build a clock', 'builder');
  const { run: id } = await run();
  expect(await code('set_today_note', { text: 'x', until: until() })).toBe('held_by_run');
  expect(await code('write_tile_data', { tile: '@bob/todo', data: {}, base: null })).toBe('held_by_run');
  expect(await code('write_tile_data', { tile: 'notes', data: { text: 'hi' }, base: null })).toBe('done');
  expect(await code('read_today')).toBe('done');
  await end(id);
  expect(await code('write_tile_data', { tile: '@bob/todo', data: {}, base: null })).toBe('done');
});

test('while a page account works that the person manages, their apps do nothing', async () => {
  expect(await code('write_tile_data', { tile: 'todo', data: { a: 1 }, base: null })).toBe('done');
  expect((await world.api('POST', '/api/page-accounts', { as: 'ann', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
  await publish(world, 'club');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'club', body: REPORT })).status).toBe(200);
  await world.separateUsers('club');
  expect((await world.api('PUT', '/api/workspace/secrets', { token: 'club', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  const clubs = await world.runner('club');
  // Ann acts for it in a browser of its own.
  const forClub = { headers: { cookie: await world.session('ann') } };
  await world.session('ann');
  expect((await world.api('POST', '/api/session/act-as', { ...forClub, body: { handle: 'club' } })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { ...forClub, body: { agent: 'claude' } })).status).toBe(200);
  expect(await code('read_today')).toBe('done');

  const calls: [string, Record<string, unknown>][] = [
    ['list_tiles', {}],
    ['read_tile_data', { tile: 'todo' }],
    ['change_tile_data', { tile: 'todo', changes: [{ op: 'add', path: '/a', value: 2 }], base: null }],
    ['write_tile_data', { tile: 'todo', data: { a: 2 }, base: null }],
    ['read_today', {}],
    ['set_today_entry', { tile: 'todo', reason: 'look', until: until() }],
    ['remove_today_entry', { tile: 'todo' }],
    ['set_today_note', { text: 'x', until: until() }],
    ['remove_today_note', {}],
    ['list_routines', {}],
    ['propose_routine', { title: 'x', prompt: 'y', schedule: { kind: 'every', minutes: 60 } }],
    ['ask_assistant', { message: 'hi', wait_seconds: 0 }],
    ['get_assistant_reply', { run: 'run_doesnotexist1', wait_seconds: 0 }],
  ];
  const held = async (what: string) => {
    for (const [name, args] of calls) {
      const { structuredContent, content } = await tool(name, args);
      expect([structuredContent.error?.code, content[0]!.text], `${what}: ${name}`).toEqual(['held_by_run', expect.stringMatching(/^A page account you manage is working right now .* \[held_by_run\]$/)]);
    }
  };
  const sent = await world.api('POST', '/api/chat/messages', { ...forClub, body: { text: 'Build a clock' } });
  expect(sent.status, sent.text).toBe(202);
  const { run: id } = await run(1, clubs);
  await held('a run');
  await end(id, 'Built.', 'club');
  expect(await code('read_tile_data', { tile: 'todo' })).toBe('done');
  expect((await world.api('POST', '/api/agents/claude/check', forClub)).status).toBe(202);
  await held('a "Check"');
  expect((await world.api('GET', '/api/data/todo', { as: 'ann' })).body.data).toEqual({ a: 1 });
  expect((await world.api('GET', '/api/routines', { as: 'ann' })).body.routines).toEqual([]);
});

const until = () => new Date(Date.now() + 3_600_000).toISOString();

/** Ann shows everyone her notes, and lets everyone change Bob's todo. */
async function share(): Promise<void> {
  expect((await world.api('PUT', '/api/shares/notes', { as: 'ann', body: { lists: [], instance: 'view', page: false } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/todo', { as: 'bob', body: { lists: [], instance: 'edit', page: false } })).status).toBe(200);
}
