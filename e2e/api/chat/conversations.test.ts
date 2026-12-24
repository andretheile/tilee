// The assistant and the builder, run tokens and build suggestions: the assistant is the default and
// runs alongside the builder, each has its own queue and agent session (the chats of tiles share the
// assistant's queue, see chat-tiles.test.ts), every assistant run
// gets a run token that is stored hashed and works only while the run runs, never for a shared
// widget's data or the runner's own paths, and an assistant can propose something for the builder.
// What a builder run's token may do is in run-users.test.ts.

import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { sha256 } from '../support/hash.ts';
import { TelegramStandIn } from '../support/telegram-stand-in.ts';
import { pairTelegram, telegramEnv } from '../support/telegram-world.ts';
import type { ChatEvent, ChatResponse, PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const SUGGESTION_ONLY_TEXT = 'I have a suggestion for the builder.';

let world: World;
let runner: EventStream;

/** Two people with a workspace each, an agent that is signed in, and a board. */
async function start(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  world = await createWorld(options);
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    }
  }
  runner = await world.runner('alice');
}

beforeEach(() => start());
afterEach(() => world.close());

type Trigger = Record<string, any>;

const chat = async (conversation?: string, as = 'alice') =>
  (await world.api<ChatResponse>('GET', `/api/chat${conversation ? `?conversation=${conversation}` : ''}`, { as })).body;
const send = (text: string, conversation?: string, as = 'alice') =>
  world.api<PostMessageResponse>('POST', '/api/chat/messages', { as, body: conversation ? { text, conversation } : { text } });
const runTriggers = (stream = runner) =>
  stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'agent-run').map((e) => e.data as Trigger);
const nextRun = async (count: number, stream = runner) => {
  await waitFor(() => (runTriggers(stream).length >= count ? true : undefined));
  return runTriggers(stream)[count - 1]!;
};
const end = (run: string, text = 'ok', extra: Record<string, unknown> = {}, token = 'alice') =>
  world.api('POST', `/api/workspace/runs/${run}/events`, { token, body: { events: [{ type: 'end', ok: true, text, error: null, commit: null, ...extra }] } });
/** A request with a run token rather than a user's workspace token. */
const withRun = (method: string, path: string, runToken: string, body?: unknown) =>
  world.api(method, path, { headers: { authorization: `Bearer ${runToken}` }, body });

describe('two conversations', () => {
  it('the assistant is the default, and a question there runs while a builder run is going', async () => {
    const page = await world.shell('alice');
    const build = await send('Add a weather widget', 'builder');
    expect(build.status).toBe(202);
    expect(build.body.run).toMatchObject({ conversation: 'builder', origin: 'chat', status: 'running' });
    const ask = await send('What is on my list today?');
    expect(ask.status).toBe(202);
    expect(ask.body.message.conversation).toBe('assistant');
    expect(ask.body.run).toMatchObject({ conversation: 'assistant', origin: 'chat', status: 'running' });

    const [builder, assistant] = [await nextRun(1), await nextRun(2)];
    expect(builder).toEqual({
      id: expect.any(String),
      type: 'agent-run',
      run: build.body.run.id,
      agent: 'claude',
      prompt: 'Add a weather widget',
      conversation: expect.stringMatching(/^cv_/),
      newConversation: true,
      mode: 'builder',
      origin: 'chat',
      model: 'opus',
      effort: null,
      // Every run has a token of its own, in the same field.
      runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/),
    });
    expect(assistant).toEqual({
      id: expect.any(String),
      type: 'agent-run',
      run: ask.body.run.id,
      agent: 'claude',
      prompt: 'What is on my list today?',
      conversation: expect.stringMatching(/^cv_/),
      newConversation: true,
      mode: 'assistant',
      origin: 'chat',
      model: 'opus',
      effort: null,
      // Whose notes it uses: the board's; a builder run, above, is told of none.
      notes: { own: null, read: 'all', make: ['todo'] },
      // An assistant run carries its level of internet, the default `search`
      // here; the builder's run above carries none.
      internet: 'search',
      runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/),
    });
    // Separate agent sessions, and separate tokens.
    expect(assistant.conversation).not.toBe(builder.conversation);
    expect(assistant.runToken).not.toBe(builder.runToken);

    // Each conversation answers for itself; GET without a conversation is the assistant's.
    const a = await chat();
    expect(a.conversation).toBe('assistant');
    expect(a.messages.map((m) => m.text)).toEqual(['What is on my list today?']);
    expect(a.run?.id).toBe(ask.body.run.id);
    const b = await chat('builder');
    expect(b.messages.map((m) => m.text)).toEqual(['Add a weather widget']);
    expect(b.run?.id).toBe(build.body.run.id);

    // Events say which conversation they belong to.
    await world.api('POST', `/api/workspace/runs/${ask.body.run.id}/events`, { token: 'alice', body: { events: [{ type: 'text', text: 'Two things.' }] } });
    await end(ask.body.run.id, 'Two things: milk and bread.');
    await waitFor(() => (page.events.some((e) => e.event === 'chat' && (e.data as any).message?.role === 'agent') ? true : undefined));
    const events = page.events.filter((e) => e.event === 'chat').map((e) => e.data as ChatEvent);
    expect(events.every((e) => e.conversation === ('event' in e || 'message' in e ? (e as any).conversation : (e as any).run.conversation))).toBe(true);
    expect(events.filter((e) => 'event' in e)).toEqual([{ conversation: 'assistant', run: ask.body.run.id, event: { type: 'text', text: 'Two things.' } }]);
    expect(events.filter((e) => 'message' in e).map((e) => [e.conversation, (e as any).message.text])).toEqual([
      ['builder', 'Add a weather widget'],
      ['assistant', 'What is on my list today?'],
      ['assistant', 'Two things: milk and bread.'],
    ]);
    // The builder is still running, untouched.
    expect((await chat('builder')).run?.status).toBe('running');
    expect((await chat()).messages.map((m) => m.role)).toEqual(['user', 'agent']);
  });

  it('one run at a time in each, and a queue of at most 5 each', async () => {
    const first = (await send('one', 'builder')).body.run;
    for (const text of ['two', 'three', 'four', 'five', 'six']) expect((await send(text, 'builder')).body.run.status).toBe('queued');
    expect((await send('seven', 'builder')).body).toMatchObject({ error: { code: 'queue_full' } });
    // The assistant has its own queue.
    const asked = (await send('a question')).body.run;
    expect(asked.status).toBe('running');
    expect((await send('another question')).body.run.status).toBe('queued');
    expect((await chat()).queued).toBe(1);
    expect((await chat('builder')).queued).toBe(5);
    // When the assistant's run ends, its next one starts, not the builder's.
    await nextRun(2);
    await end(asked.id);
    expect((await nextRun(3)).prompt).toBe('another question');
    expect((await chat('builder')).run?.id).toBe(first.id);
  });

  it('a new conversation is one conversation’s, and the conversation must be known', async () => {
    const first = (await send('hello')).body.run;
    const firstTrigger = await nextRun(1);
    await end(first.id);
    const res = await world.api('POST', '/api/chat/new', { as: 'alice' });
    expect(res.body).toMatchObject({ message: { conversation: 'assistant', notice: 'conversation' } });
    expect((await chat('builder')).messages).toEqual([]);
    await send('again');
    const again = await nextRun(2);
    expect(again.newConversation).toBe(true);
    expect(again.conversation).not.toBe(firstTrigger.conversation);
    // A builder message keeps the builder's own session.
    await send('build', 'builder');
    expect((await nextRun(3)).newConversation).toBe(true);

    for (const bad of ['', 'both', 'Assistant']) {
      expect((await world.api('GET', `/api/chat?conversation=${bad}`, { as: 'alice' })).status).toBe(bad === '' ? 200 : 400);
      if (bad) expect((await send('x', bad)).body).toMatchObject({ error: { code: 'invalid_body' } });
    }
    expect((await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'nope' } })).status).toBe(400);
  });

  it('files the runner put back after an assistant run show as a notice', async () => {
    const { run } = (await send('Tidy up')).body;
    await nextRun(1);
    await end(run.id, 'Done.', { reverted: ['board.json', 'widgets/todo/index.html'] });
    const messages = (await chat()).messages;
    expect(messages.at(-1)).toMatchObject({
      conversation: 'assistant',
      role: 'notice',
      notice: 'reverted',
      run: run.id,
      text: 'The assistant changed files it may not change, so they were put back: board.json, widgets/todo/index.html.',
    });
    expect((await end(run.id)).status).toBe(409);
  });

  it('says where the new files went when the runner names the folder, and refuses another place', async () => {
    const first = (await send('Make notes')).body.run;
    await nextRun(1);
    expect((await end(first.id, 'Done.', { reverted: ['notes.md'], stray: '/etc/x' })).status).toBe(400);
    expect((await end(first.id, 'Done.', { reverted: ['notes.md', 'board.json'], stray: `.board/stray-${first.id}` })).status).toBe(200);
    expect((await chat()).messages.at(-1)).toMatchObject({
      notice: 'reverted',
      text: `The assistant changed files it may not change, so they were put back: notes.md, board.json. The new ones among them were moved to .board/stray-${first.id}/, where nothing is deleted; the builder can look at them there.`,
    });
  });
});

describe('run tokens', () => {
  /** An assistant run of alice that is running, and its token. */
  async function assistantRun(as = 'alice', stream = runner, count = 1): Promise<{ run: string; token: string }> {
    const { run } = (await send('Look at my data', undefined, as)).body;
    const trigger = await nextRun(count, stream);
    expect(trigger.run).toBe(run.id);
    return { run: run.id, token: trigger.runToken };
  }

  it('is made per assistant run and stored only as a hash; builder runs get one too', async () => {
    const one = await assistantRun();
    const tokens = async (...runs: string[]) => (world.file('alice').runs(runs)).map(({ id, token }) => ({ id, token }));
    expect(await tokens(one.run)).toEqual([{ id: one.run, token: sha256(one.token) }]);
    expect(JSON.stringify(world.file('alice').everyRow())).not.toContain(one.token.slice(3));
    await send('build something', 'builder');
    const builder = await nextRun(2);
    expect(builder.runToken).toMatch(/^br_[A-Za-z0-9_-]{43}$/);
    expect(builder.runToken).not.toBe(one.token);
    expect(await tokens(builder.run)).toEqual([{ id: builder.run, token: sha256(builder.runToken) }]);
    await end(one.run);
    const two = await assistantRun(undefined, undefined, 3);
    expect(two.token).not.toBe(one.token);
    await end(builder.run);
    // Nothing is left of the tokens of those that ended.
    expect(await tokens(one.run, builder.run, two.run)).toEqual([{ id: one.run }, { id: builder.run }, { id: two.run, token: sha256(two.token) }]);
  });

  it('may read what the workspace may read, and write data of a widget without an audience', async () => {
    const { token } = await assistantRun();
    expect((await world.api('PUT', '/api/data/notes', { token: 'alice', body: { text: 'hello' } })).status).toBe(200);
    expect(await withRun('GET', '/api/data/notes', token)).toMatchObject({ status: 200, body: { data: { text: 'hello' } } });
    expect((await withRun('GET', '/api/check', token)).status).toBe(200);
    expect((await withRun('GET', '/api/workspace/shares', token)).status).toBe(200);
    expect((await withRun('GET', '/api/workspace/shared-with-me', token)).status).toBe(200);
    const page = await world.shell('alice');
    expect((await withRun('PUT', '/api/data/notes', token, { text: 'from the assistant' })).status).toBe(200);
    await page.waitFor((e) => e.event === 'data' && (e.data as any).data?.text === 'from the assistant');
  });

  it('writes data of its user\'s widget that has an audience, as the user may', async () => {
    const { token } = await assistantRun();
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
    expect((await withRun('PUT', '/api/data/todo', token, { items: ['milk'] })).status).toBe(200);
    expect((await withRun('GET', '/api/data/todo', token)).body).toMatchObject({ data: { items: ['milk'] }, by: null });
    // A public link is an audience too; and the owner and the workspace token still write.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false } })).status).toBe(200);
    expect((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(201);
    expect((await withRun('PUT', '/api/data/todo', token, { items: ['bread'] })).status).toBe(200);
    expect((await world.api('PUT', '/api/data/todo', { token: 'alice', body: { items: ['fine'] } })).status).toBe(200);
    expect((await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: ['fine'] } })).status).toBe(200);
  });

  it('may read and write the Now zone and routines, and send its suggestion', async () => {
    const { run, token } = await assistantRun();
    const until = new Date(Date.now() + 3600_000).toISOString();
    expect((await withRun('PUT', '/api/now', token, { entries: [{ widget: 'todo', reason: 'Due today', until }] })).status).toBe(200);
    expect((await withRun('GET', '/api/now', token)).body.entries).toMatchObject([{ widget: 'todo', by: 'assistant' }]);
    expect((await withRun('DELETE', '/api/now/todo', token)).status).toBe(200);
    const created = await withRun('POST', '/api/routines', token, { title: 'Morning', prompt: 'Check', schedule: { kind: 'daily', times: ['07:00'] } });
    expect(created.status).toBe(201);
    expect((await withRun('GET', '/api/routines', token)).body.routines).toHaveLength(1);
    expect((await withRun('PATCH', `/api/routines/${created.body.id}`, token, { enabled: false })).status).toBe(200);
    expect((await withRun('DELETE', `/api/routines/${created.body.id}`, token)).status).toBe(200);
    expect((await withRun('POST', `/api/workspace/runs/${run}/suggestion`, token, { request: 'Add a shopping list widget' })).status).toBe(200);
  });

  it('may not use the runner’s paths, nor anything else', async () => {
    const { run, token } = await assistantRun();
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'R', prompt: 'P', schedule: { kind: 'every', minutes: 60 } } })).body;
    const refused: [string, string, unknown?][] = [
      ['PUT', '/api/workspace/snapshot/draft', { commit: 'abc1234', files: {} }],
      ['PUT', '/api/workspace/history', { head: 'abc1234', commits: [] }],
      ['GET', '/api/workspace/triggers'],
      ['POST', `/api/workspace/triggers/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/result`, { ok: true }],
      ['POST', '/api/workspace/logins/lg_abcdefghijklmnop/steps', { step: 'done', ok: true }],
      ['POST', `/api/workspace/runs/${run}/events`, { events: [{ type: 'end', ok: true, text: 'I ended myself' }] }],
      ['PUT', '/api/workspace/agents', REPORT],
      ['PUT', '/api/workspace/refresh-status', { widgets: {} }],
      ['GET', '/api/workspace/agent-access'],
      // A builder's token may do these two; an assistant's may not.
      ['POST', '/api/workspace/refresh/todo'],
      ['GET', '/api/workspace/secrets'],
      ['GET', '/api/board'],
      ['GET', '/api/events'],
      ['GET', '/api/chat'],
      ['POST', '/api/chat/messages', { text: 'hi' }],
      ['GET', '/api/me'],
      ['PUT', '/api/me', { timezone: 'UTC' }],
      ['GET', '/api/agents'],
      ['GET', '/api/history'],
      ['POST', '/api/history/restore', { sha: 'abc1234' }],
      ['PUT', '/api/shares/notes', { lists: [], instance: 'view' }],
      ['GET', '/api/shares'],
      ['GET', '/api/lists'],
      ['POST', `/api/routines/${routine.id}/run`],
      ['DELETE', '/api/session'],
      ['POST', '/api/widget-errors', { widget: 'todo', message: 'x' }],
    ];
    for (const [method, path, body] of refused) {
      const res = await withRun(method, path, token, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    // The run is still running: its events were not taken from the token.
    expect((await chat()).run?.id).toBe(run);
  });

  it('stops working when its run ends, however it ends', async () => {
    const one = await assistantRun();
    expect((await withRun('GET', '/api/check', one.token)).status).toBe(200);
    await end(one.run);
    const after = await withRun('GET', '/api/check', one.token);
    expect(after.status).toBe(401);
    expect(after.body).toMatchObject({ error: { code: 'invalid_token' } });
    // Stopped by the user.
    const two = await assistantRun(undefined, undefined, 2);
    await world.api('POST', `/api/chat/runs/${two.run}/cancel`, { as: 'alice' });
    await world.api('POST', `/api/workspace/runs/${two.run}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: false, text: '', error: { kind: 'cancelled', message: 'Stopped.' } }] },
    });
    expect((await withRun('GET', '/api/now', two.token)).status).toBe(401);
    // Stopped while the workspace is away, which the hub does at once.
    const three = await assistantRun(undefined, undefined, 3);
    runner.close();
    await waitFor(async () => (await world.online('alice') ? undefined : true));
    expect((await withRun('GET', '/api/now', three.token)).status).toBe(200);
    expect((await world.api('POST', `/api/chat/runs/${three.run}/cancel`, { as: 'alice' })).body).toMatchObject({ run: { status: 'cancelled' } });
    expect((await withRun('GET', '/api/now', three.token)).status).toBe(401);
    // A made-up token of the right shape, and a workspace token with the run token's prefix.
    expect((await withRun('GET', '/api/now', `br_${'A'.repeat(43)}`)).status).toBe(401);
    expect((await withRun('GET', '/api/now', `br_${await (await world.tokenFor('alice')).slice(3)}`)).status).toBe(401);
  });

  it('acts for its own user only, and reaches its own run only', async () => {
    const alice = await assistantRun();
    const bobRunner = await world.runner('bob');
    const bob = await assistantRun('bob', bobRunner);
    await world.api('PUT', '/api/data/notes', { token: 'bob', body: { secret: 'bob' } });
    await world.api('PUT', '/api/data/notes', { token: 'alice', body: { mine: 'alice' } });
    // Alice's token reads and writes Alice's data, whatever it asks for.
    expect((await withRun('GET', '/api/data/notes', alice.token)).body.data).toEqual({ mine: 'alice' });
    expect((await withRun('PUT', '/api/data/notes', alice.token, { overwritten: true })).status).toBe(200);
    expect((await world.api('GET', '/api/data/notes', { token: 'bob' })).body.data).toEqual({ secret: 'bob' });
    // Bob's run and Bob's routines do not exist for it.
    const suggestion = await withRun('POST', `/api/workspace/runs/${bob.run}/suggestion`, alice.token, { request: 'x' });
    expect(suggestion).toMatchObject({ status: 404, body: { error: { code: 'unknown_run' } } });
    const bobs = (await world.api('POST', '/api/routines', { as: 'bob', body: { title: 'Bob', prompt: 'P', schedule: { kind: 'every', minutes: 60 } } })).body;
    expect((await withRun('GET', '/api/routines', alice.token)).body.routines).toEqual([]);
    expect((await withRun('PATCH', `/api/routines/${bobs.id}`, alice.token, { title: 'Mine now' })).status).toBe(404);
    expect((await withRun('DELETE', `/api/routines/${bobs.id}`, alice.token)).status).toBe(404);
    expect((await world.api('GET', '/api/routines', { as: 'bob' })).body.routines[0].title).toBe('Bob');
    const until = new Date(Date.now() + 3600_000).toISOString();
    await withRun('PUT', '/api/now', alice.token, { entries: [{ widget: 'notes', until }] });
    expect((await world.api('GET', '/api/now', { as: 'bob' })).body.entries).toEqual([]);
    // And Bob's token is Bob's.
    expect((await withRun('GET', '/api/data/notes', bob.token)).body.data).toEqual({ secret: 'bob' });
  });
});

describe('build suggestions', () => {
  async function running(): Promise<{ run: string; token: string }> {
    const count = runTriggers().length + 1;
    const { run } = (await send('What should my board show?')).body;
    const trigger = await nextRun(count);
    return { run: run.id, token: trigger.runToken };
  }
  const suggest = (run: string, token: string, request: unknown) => withRun('POST', `/api/workspace/runs/${run}/suggestion`, token, { request });

  it('is attached to the run’s answer; a second one replaces the first', async () => {
    const { run, token } = await running();
    expect((await suggest(run, token, 'Add a widget for the bins')).status).toBe(200);
    expect((await suggest(run, token, '  Add a widget that shows which bin goes out this week  ')).status).toBe(200);
    await end(run, 'The bins go out on Tuesday. The builder could add a widget for that.');
    const answer = (await chat()).messages.at(-1)!;
    expect(answer).toMatchObject({
      role: 'agent',
      text: 'The bins go out on Tuesday. The builder could add a widget for that.',
      suggestion: { request: 'Add a widget that shows which bin goes out this week' },
    });
    // After the end, the token is gone.
    expect((await suggest(run, token, 'more')).status).toBe(401);
  });

  it('without an answer, still shows', async () => {
    const { run, token } = await running();
    await suggest(run, token, 'Make the todo list bigger');
    await end(run, '');
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'agent', text: SUGGESTION_ONLY_TEXT, suggestion: { request: 'Make the todo list bigger' } });
  });

  it('is checked, and needs the run’s own token', async () => {
    const { run, token } = await running();
    expect((await suggest(run, token, '')).body).toMatchObject({ error: { code: 'invalid_body' } });
    expect((await suggest(run, token, 'x'.repeat(2001))).body).toMatchObject({ error: { code: 'invalid_body' } });
    expect((await suggest(run, token, 'é'.repeat(2000))).status).toBe(200);
    expect((await suggest(run, token, 42)).status).toBe(400);
    const workspace = await world.api('POST', `/api/workspace/runs/${run}/suggestion`, { token: 'alice', body: { request: 'x' } });
    expect(workspace).toMatchObject({ status: 403, body: { error: { code: 'run_token_required' } } });
    expect((await world.api('POST', `/api/workspace/runs/${run}/suggestion`, { as: 'alice', body: { request: 'x' } })).status).toBe(403);
    expect((await suggest('run_someotherrun123', token, 'x')).status).toBe(404);
  });
});

describe('next steps under an answer (bin/board suggest)', () => {
  async function running(conversation?: string): Promise<{ run: string; token: string }> {
    const count = runTriggers().length + 1;
    const { run } = (await send('Shall we add a chart?', conversation)).body;
    const trigger = await nextRun(count);
    return { run: run.id, token: trigger.runToken };
  }
  const suggest = (run: string, token: string, texts: unknown) => withRun('POST', `/api/workspace/runs/${run}/next`, token, { texts });
  const end = (run: string, event: Record<string, unknown> = {}) =>
    world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Shall I add a chart?', ...event }] } });
  const lastAnswer = async (conversation?: string) => (await chat(conversation)).messages.filter((m) => m.role === 'agent').at(-1)!;

  it('the builder and the assistant each put up to three under the answer of a run that ended well; a second call replaces the first', async () => {
    for (const conversation of ['builder', undefined]) {
      const { run, token } = await running(conversation);
      expect((await suggest(run, token, ['Yes'])).body).toEqual({ shown: true });
      expect((await suggest(run, token, ['Yes, add the chart', 'No, keep it as it is'])).body).toEqual({ shown: true });
      expect((await end(run)).status).toBe(200);
      expect(await lastAnswer(conversation)).toMatchObject({ text: 'Shall I add a chart?', next: ['Yes, add the chart', 'No, keep it as it is'] });
    }
    // A run that failed or was stopped shows none.
    const { run, token } = await running('builder');
    expect((await suggest(run, token, ['Try again'])).status).toBe(200);
    expect((await end(run, { ok: false, text: 'It broke.', error: { kind: 'crash', message: 'x' } })).status).toBe(200);
    expect((await lastAnswer('builder')).next).toBeUndefined();
    // Over: no more.
    expect((await suggest(run, token, ['Again'])).status).toBe(401);
  });

  it('refuses what is not one line of plain text of at most 80 characters, more than three, and the same twice', async () => {
    const { run, token } = await running();
    for (const texts of [[], ['a', 'b', 'c', 'd'], [''], [' Yes'], ['x'.repeat(81)], ['Yes\nno'], ['Yes ‮esrever'], ['Yes ⁦x'], ['Yes', 'Yes'], 'Yes', [1]]) {
      const res = await suggest(run, token, texts);
      expect(res.status, JSON.stringify(texts)).toBe(400);
    }
    expect((await suggest(run, token, ['\u{1F600}'.repeat(80)])).body).toEqual({ shown: true });
    // Its own run only, with its run token.
    expect((await suggest('run_someotherrun123', token, ['Yes'])).status).toBe(404);
    expect((await world.api('POST', `/api/workspace/runs/${run}/next`, { token: 'alice', body: { texts: ['Yes'] } })).status).toBe(403);
    expect((await world.api('POST', `/api/workspace/runs/${run}/next`, { as: 'alice', body: { texts: ['Yes'] } })).status).toBe(403);
    expect((await end(run)).status).toBe(200);
  });

  it('stand under a routine\'s report too; says where nobody can press them, in an answer that goes back to a channel', async () => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
    const before = runTriggers().length;
    const started = await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' });
    const routine = await nextRun(before + 1);
    expect(routine.run).toBe(started.body.run.id);
    expect((await suggest(routine.run, routine.runToken, ['Show me more'])).body).toEqual({ shown: true });
    expect((await end(routine.run, { text: 'The day ahead.' })).status).toBe(200);
    expect(await lastAnswer()).toMatchObject({ text: 'The day ahead.', next: ['Show me more'] });

    // From the person's phone: nobody can press them there.
    await world.close();
    const telegram = await TelegramStandIn.start();
    onTestFinished(() => telegram.close());
    await start({ env: await telegramEnv(telegram) });
    await pairTelegram(world, telegram, 'alice', 700);
    telegram.text(700, 'What is on today?');
    const trigger = await nextRun(1);
    const { run } = trigger;
    expect((await suggest(run, trigger.runToken, ['Show me tomorrow'])).body).toEqual({ shown: false, reason: 'channel', channel: 'telegram' });
    expect((await end(run, { text: 'A dentist at 10.' })).status).toBe(200);
    expect((await lastAnswer()).next).toBeUndefined();
  });
});
