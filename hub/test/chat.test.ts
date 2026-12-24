// Chat: messages and runs in the account's file, the queue of at most 5, the
// agent-run and run-cancel triggers, run events passed on as chat events, the 5-minute rule, the
// notice after an expired login, new conversations, and what another user must not see or do.
// These tests use the builder conversation; the assistant beside it, run tokens and suggestions are
// in conversations.test.ts, the chats of tiles in chat-tiles.test.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MESSAGES_KEPT } from '../src/account-files.ts';
import { ANSWER_MAX, RUN_STALE_MS } from '../src/chat.ts';
import type { ChatEvent, ChatResponse, PostMessageResponse } from '../src/shared/types.ts';
import { keptIn } from './chat-records.ts';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

async function setUp(options: Parameters<typeof createWorld>[0] = {}): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 400, ...options });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  runner = await world.runner('alice');
}

beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

const chat = async (as = 'alice') => (await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as })).body;
const send = (text: string, as = 'alice') =>
  world.api<PostMessageResponse>('POST', '/api/chat/messages', { as, body: { text, conversation: 'builder' } });
const events = (run: string, list: unknown[], token = 'alice') => world.api('POST', `/api/workspace/runs/${run}/events`, { token, body: { events: list } });
const runTriggers = (stream = runner) =>
  stream.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
const nextRun = async (count: number, stream = runner) => {
  await waitFor(() => (runTriggers(stream).length >= count ? true : undefined));
  return runTriggers(stream)[count - 1]!;
};
const chatEvents = (stream: EventStream) => stream.events.filter((e) => e.event === 'chat').map((e) => e.data as ChatEvent);
/** The kind of a chat event: `message`, `run`, or the run event's own `text` or `activity`. */
const kindOf = (e: ChatEvent): string => ('message' in e ? 'message' : 'event' in e ? e.event.type : 'run');
const runOf = (e: ChatEvent) => ('run' in e && typeof e.run === 'object' ? e.run : null);

describe('a message', () => {
  it('is stored and starts a run of the active agent at once', async () => {
    const page = await world.shell('alice');
    const res = await send('  Add a weather widget  ');
    expect(res.status).toBe(202);
    const { message, run } = res.body;
    expect(message).toEqual({
      id: expect.stringMatching(/^msg_/),
      conversation: 'builder',
      role: 'user',
      text: 'Add a weather widget',
      at: expect.any(String),
      run: run.id,
    });
    expect(run).toMatchObject({ id: expect.stringMatching(/^run_/), conversation: 'builder', origin: 'chat', status: 'running', agent: 'claude', endedAt: null, error: null });

    const trigger = await nextRun(1);
    expect(trigger).toEqual({
      id: expect.any(String),
      type: 'agent-run',
      run: run.id,
      agent: 'claude',
      prompt: 'Add a weather widget',
      conversation: expect.stringMatching(/^cv_/),
      newConversation: true,
      mode: 'builder',
      origin: 'chat',
      // Claude Code's builder default.
      model: 'opus',
      effort: null,
      // A builder run has a run token too.
      runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/),
    });
    // The log says when it went to the runner, with ids and times only.
    expect(world.log.filter((l) => l.startsWith('chat.dispatched'))).toEqual([expect.stringMatching(new RegExp(`^chat\\.dispatched run=${run.id} agent=claude mode=builder origin=chat ms=\\d+$`))]);
    const state = await chat();
    expect(state.messages).toEqual([message]);
    expect(state.run).toMatchObject({ id: run.id, status: 'running', text: '', activity: [] });
    expect(state.queued).toBe(0);
    await waitFor(() => (chatEvents(page).length >= 2 ? true : undefined));
    expect(chatEvents(page).slice(0, 2)).toEqual([
      { conversation: 'builder', message },
      { conversation: 'builder', run: expect.objectContaining({ id: run.id, status: 'running' }), queued: 0, queuedInMode: 0 },
    ]);
  });

  it('sent twice at once with one key is one message with one run, and both hear of that', async () => {
    const page = await world.shell('alice');
    const body = { text: 'Add a clock', conversation: 'builder', key: 'k'.repeat(24) };
    const twice = await Promise.all([1, 2].map(() => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body })));
    expect(twice.map((res) => res.status)).toEqual([202, 202]);
    expect(twice[1]!.body.message.id).toBe(twice[0]!.body.message.id);
    expect(twice[1]!.body.run.id).toBe(twice[0]!.body.run.id);
    await events(twice[0]!.body.run.id, [{ type: 'end', ok: true, text: 'Added.', error: null, commit: null }]);
    expect((await chat()).messages.map((m) => m.text)).toEqual(['Add a clock', 'Added.']);
    expect(runTriggers()).toHaveLength(1);
    expect(chatEvents(page).filter((e) => 'message' in e)).toHaveLength(2);
  });

  it('comes to an open page in the order the chat has it, whatever else is said and done at once', async () => {
    const page = await world.shell('alice');
    const first = (await send('one')).body.run;
    await nextRun(1);
    const [two, three] = await Promise.all([
      send('two'),
      send('three'),
      events(first.id, [{ type: 'end', ok: false, text: '', error: { kind: 'crash', message: 'It broke.' }, commit: null }]),
      send('/help'),
      send('four'),
    ]);
    await Promise.all([world.api('POST', `/api/chat/runs/${three.body.run.id}/cancel`, { as: 'alice' }), send('five'), events(two.body.run.id, [{ type: 'text', text: 'Hm.' }])]);
    const kept = (await chat()).messages.map((m) => m.id);
    // Five messages, /help with its answer, and what broke. The cancelled one says so as well, unless it was with the runner by then.
    expect(kept.length).toBeGreaterThanOrEqual(8);
    await waitFor(() => (chatEvents(page).filter((e) => 'message' in e).length >= kept.length ? true : undefined));
    expect(chatEvents(page).flatMap((e) => ('message' in e ? [e.message.id] : []))).toEqual(kept);
  });

  it('is refused when empty, too long, or when there is nobody to answer it', async () => {
    expect((await send('   ')).body).toMatchObject({ error: { code: 'empty_message' } });
    expect((await send('x'.repeat(8001))).body).toMatchObject({ error: { code: 'message_too_long' } });
    expect((await send('é'.repeat(8000))).status).toBe(202);
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 42 } })).status).toBe(400);
    // Bob has no workspace online.
    expect((await send('hi', 'bob')).body).toMatchObject({ error: { code: 'workspace_offline' } });
    await world.runner('bob');
    expect((await send('hi', 'bob')).body).toMatchObject({ error: { code: 'no_active_agent' } });
    // Alice's agent turns out to be signed out.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false } } } });
    const signedOut = await send('hi');
    expect(signedOut.status).toBe(409);
    expect(signedOut.body).toMatchObject({ error: { code: 'not_signed_in' } });
    // A token cannot write to the chat.
    expect((await world.api('POST', '/api/chat/messages', { token: 'alice', body: { text: 'hi' } })).status).toBe(403);
    expect((await world.api('GET', '/api/chat', { token: 'alice' })).status).toBe(403);
  });
});

describe('run events', () => {
  it('pass on to the page as chat events, and the end stores the answer', async () => {
    const page = await world.shell('alice');
    const { run } = (await send('Add a weather widget')).body;
    await nextRun(1);
    expect(
      (
        await events(run.id, [
          { type: 'activity', label: 'Reading board.json' },
          { type: 'text', text: 'I added ' },
          { type: 'activity', label: `Editing widgets/weather/index.html ${'and more '.repeat(20)}` },
          { type: 'text', text: 'a weather' },
        ])
      ).status,
    ).toBe(200);
    const live = (await chat()).run!;
    expect(live.text).toBe('I added a weather');
    expect(live.activity[0]).toBe('Reading board.json');
    expect(live.activity[1]).toHaveLength(120);

    await events(run.id, [{ type: 'end', ok: true, text: 'I added a weather widget.', error: null, commit: 'abc1234' }]);
    const state = await chat();
    expect(state.run).toBeNull();
    expect(state.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Add a weather widget'],
      ['agent', 'I added a weather widget.'],
    ]);
    expect(state.messages[1]?.run).toBe(run.id);
    await waitFor(() => (chatEvents(page).some((e) => runOf(e)?.status === 'done') ? true : undefined));
    expect(chatEvents(page).map(kindOf)).toEqual(['message', 'run', 'activity', 'text', 'activity', 'text', 'message', 'run']);
    expect(chatEvents(page).filter((e) => kindOf(e) === 'text')).toEqual([
      { conversation: 'builder', run: run.id, event: { type: 'text', text: 'I added ' } },
      { conversation: 'builder', run: run.id, event: { type: 'text', text: 'a weather' } },
    ]);
    // Over: further events are refused.
    expect((await events(run.id, [{ type: 'text', text: 'more' }])).status).toBe(409);
  });

  it('are checked, and only accepted for runs of the token’s own user', async () => {
    const { run } = (await send('hi')).body;
    for (const bad of [[{ type: 'shout', text: 'x' }], [{ type: 'end' }], [{ type: 'end', ok: false, error: { kind: 'oops' } }], 'nope']) {
      expect((await world.api('POST', `/api/workspace/runs/${run.id}/events`, { token: 'alice', body: { events: bad } })).status).toBe(400);
    }
    expect((await events(run.id, [{ type: 'end', ok: true, text: 'hijacked' }], 'bob')).status).toBe(404);
    expect((await events('run_doesnotexist000', [{ type: 'text', text: 'x' }])).status).toBe(404);
    expect((await world.api('POST', `/api/workspace/runs/${run.id}/events`, { as: 'alice', body: { events: [] } })).status).toBe(403);
    expect((await chat()).run?.status).toBe('running');
  });

  it('a failed run leaves a note of how it ended; only end.text becomes an answer', async () => {
    const { run } = (await send('Do something')).body;
    await events(run.id, [{ type: 'text', text: 'Starting on the way…' }]);
    await events(run.id, [{ type: 'end', ok: false, text: '', error: { kind: 'rate_limit', message: 'Usage limit reached; resets at 18:00.' }, commit: null }]);
    const state = await chat();
    expect(state.messages.slice(1).map((m) => [m.role, m.notice, m.text])).toEqual([['notice', 'failed', 'Usage limit reached; resets at 18:00.']]);
  });

  it('the activity the runner repeats during a long step keeps the run alive without adding lines', async () => {
    const page = await world.shell('alice');
    const { run } = (await send('Build it')).body;
    await events(run.id, [{ type: 'activity', label: 'Running pnpm build' }]);
    await events(run.id, [{ type: 'activity', label: 'Running pnpm build' }]);
    await events(run.id, [{ type: 'activity', label: 'Running pnpm build' }, { type: 'activity', label: 'Editing board.json' }]);
    expect((await chat()).run?.activity).toEqual(['Running pnpm build', 'Editing board.json']);
    await waitFor(() => (chatEvents(page).filter((e) => kindOf(e) === 'activity').length === 2 ? true : undefined));
  });

  it('an auth error adds a notice to sign in again, and signing in again says so', async () => {
    const page = await world.shell('alice');
    const { run } = (await send('Hello')).body;
    await events(run.id, [{ type: 'end', ok: false, text: '', error: { kind: 'auth', message: 'Not logged in' }, commit: null }]);
    const notice = (await chat()).messages.at(-1)!;
    expect(notice).toMatchObject({ role: 'notice', notice: 'auth', run: run.id, text: expect.stringMatching(/sign-in to Claude Code has ended. Sign in again/) });

    // The user signs in again through the guided sign-in.
    const login = (await world.api<{ login: string }>('POST', '/api/agents/claude/login', { as: 'alice' })).body.login;
    await world.api('POST', `/api/workspace/logins/${login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: 'Signed in.' } });
    const after = await waitFor(async () => (await chat()).messages.find((m) => m.notice === 'signed-in'));
    expect(after).toMatchObject({ role: 'notice', text: expect.stringMatching(/Signed in to Claude Code again/) });
    // A sign-in without an expired login before it adds nothing.
    const again = (await world.api<{ login: string }>('POST', '/api/agents/claude/login', { as: 'alice' })).body.login;
    await world.api('POST', `/api/workspace/logins/${again}/steps`, { token: 'alice', body: { step: 'done', ok: true } });
    // The first answer comes after the hub looked for such a login; the second would have a notice.
    await chat();
    expect((await chat()).messages.at(-1)?.id).toBe(after.id);
    expect(chatEvents(page).flatMap((e) => ('message' in e ? [e.message.notice] : []))).toEqual([
      undefined,
      'auth',
      'signed-in',
    ]);
  });
});

describe('the queue', () => {
  it('runs one at a time and in order, with at most 5 messages waiting', async () => {
    const first = (await send('one')).body.run;
    const waiting: string[] = [];
    for (const text of ['two', 'three', 'four', 'five', 'six']) {
      const res = await send(text);
      expect(res.status).toBe(202);
      expect(res.body.run.status).toBe('queued');
      waiting.push(res.body.run.id);
    }
    expect((await chat()).queued).toBe(5);
    const full = await send('seven');
    expect(full.status).toBe(429);
    expect(full.body).toMatchObject({ error: { code: 'queue_full' } });
    expect(runTriggers()).toHaveLength(1);

    await events(first.id, [{ type: 'end', ok: true, text: 'done one', error: null, commit: null }]);
    const second = await nextRun(2);
    expect(second).toMatchObject({ run: waiting[0], prompt: 'two', newConversation: false });
    expect((await chat()).queued).toBe(4);
    expect((await send('seven')).status).toBe(202);
  });

  it('waits while the runner is away, and goes on when it is back', async () => {
    const first = (await send('one')).body.run;
    const second = (await send('two')).body.run;
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    // The run still reports from the workspace and ends; nothing can start the next one now.
    await events(first.id, [{ type: 'end', ok: true, text: 'one done', error: null, commit: null }]);
    expect((await chat()).run).toBeNull();
    expect((await chat()).queued).toBe(1);
    runner = await world.runner('alice');
    expect(await nextRun(1)).toMatchObject({ run: second.id, prompt: 'two' });
    expect((await chat()).run?.id).toBe(second.id);
  });
});

describe('stopping a run', () => {
  it('a waiting run is cancelled at once, a running one through run-cancel', async () => {
    const page = await world.shell('alice');
    const first = (await send('one')).body.run;
    const second = (await send('two')).body.run;
    const cancelWaiting = await world.api('POST', `/api/chat/runs/${second.id}/cancel`, { as: 'alice' });
    expect(cancelWaiting.status).toBe(200);
    expect(cancelWaiting.body).toMatchObject({ run: { id: second.id, status: 'cancelled', error: { kind: 'cancelled' } }, stopping: false });
    expect((await chat()).queued).toBe(0);

    const cancelRunning = await world.api('POST', `/api/chat/runs/${first.id}/cancel`, { as: 'alice' });
    expect(cancelRunning.status).toBe(202);
    expect(cancelRunning.body).toMatchObject({ run: { id: first.id, status: 'running' }, stopping: true });
    const stop = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'run-cancel');
    expect(stop.data).toEqual({ id: expect.any(String), type: 'run-cancel', run: first.id });
    await world.answer('alice', (stop.data as { id: string }).id, true);
    await events(first.id, [{ type: 'end', ok: false, text: '', error: { kind: 'cancelled', message: 'The run was stopped.' }, commit: null }]);
    const state = await chat();
    expect(state.run).toBeNull();
    expect(state.messages.at(-1)).toMatchObject({ role: 'notice', notice: 'cancelled', text: 'The run was stopped.' });
    await waitFor(() => (chatEvents(page).some((e) => runOf(e)?.id === first.id && runOf(e)?.status === 'cancelled') ? true : undefined));
    expect((await world.api('POST', `/api/chat/runs/${first.id}/cancel`, { as: 'alice' })).body).toMatchObject({ error: { code: 'run_ended' } });
  });

  it('when the runner cannot stop it, the hub gives it up shortly after', async () => {
    const first = (await send('one')).body.run;
    await world.answer('alice', (await nextRun(1)).id, true);
    await world.api('POST', `/api/chat/runs/${first.id}/cancel`, { as: 'alice' });
    const stop = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'run-cancel');
    await world.answer('alice', (stop.data as { id: string }).id, false, 'no such run');
    await waitFor(async () => ((await chat()).run === null ? true : undefined), 8000);
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'notice', notice: 'cancelled' });
  });

  it('another user can neither read the chat nor stop a run', async () => {
    const first = (await send('private plans')).body.run;
    await events(first.id, [{ type: 'text', text: 'secret answer' }]);
    const bobs = await chat('bob');
    expect(bobs).toEqual({ conversation: 'builder', messages: [], run: null, queued: 0, queuedInMode: 0 });
    const res = await world.api('POST', `/api/chat/runs/${first.id}/cancel`, { as: 'bob' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: 'unknown_run' } });
    expect((await world.api('POST', `/api/chat/runs/${first.id}/cancel`, { token: 'alice' })).status).toBe(403);
    expect((await chat()).run?.status).toBe('running');
    const page = await world.shell('bob');
    await events(first.id, [{ type: 'text', text: ' more' }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(chatEvents(page)).toEqual([]);
  });
});

describe('the runner', () => {
  it('a run the runner refuses fails at once', async () => {
    const first = (await send('one')).body.run;
    const trigger = await nextRun(1);
    await world.answer('alice', trigger.id, false, 'Claude Code is not installed');
    const state = await chat();
    expect(state.run).toBeNull();
    expect(state.messages.at(-1)).toMatchObject({ role: 'notice', notice: 'failed', text: 'Claude Code is not installed', run: first.id });
  });

  it('a run without an answer and without any event fails after the trigger timeout', async () => {
    await send('one');
    await waitFor(async () => ((await chat()).run === null ? true : undefined), 3000);
    expect((await chat()).messages.at(-1)).toMatchObject({ role: 'notice', notice: 'failed', text: 'The workspace did not answer.' });
  });

  it('a run with no events for 5 minutes is marked failed with timeout', async () => {
    expect(RUN_STALE_MS).toBe(5 * 60_000);
    await world.close();
    await setUp({ runStaleMs: 300, runSweepMs: 50, triggerTimeoutMs: 60_000 });
    const page = await world.shell('alice');
    const first = (await send('one')).body.run;
    const second = (await send('two')).body.run;
    await nextRun(1);
    // Events keep it alive.
    await new Promise((r) => setTimeout(r, 200));
    await events(first.id, [{ type: 'activity', label: 'Thinking' }]);
    await new Promise((r) => setTimeout(r, 200));
    expect((await chat()).run?.id).toBe(first.id);
    // Silence ends it.
    const ended = await page.waitFor((e) => e.event === 'chat' && runOf(e.data as ChatEvent)?.status === 'failed', 3000);
    expect((ended.data as { run: unknown }).run).toMatchObject({ id: first.id, error: { kind: 'timeout' } });
    // The runner is told to stop it, and the next message runs.
    await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string; run: string }).type === 'run-cancel');
    expect(await nextRun(2)).toMatchObject({ run: second.id });
    expect((await chat()).messages.some((m) => m.notice === 'failed' && /No word from the workspace/.test(m.text))).toBe(true);
  });
});

describe('conversations', () => {
  it('a new conversation starts with the next message; earlier messages stay', async () => {
    const first = (await send('one')).body.run;
    const firstTrigger = await nextRun(1);
    await events(first.id, [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }]);
    const second = await nextRun(2).catch(() => null);
    expect(second).toBeNull();
    const two = (await send('two')).body.run;
    const twoTrigger = await nextRun(2);
    expect(twoTrigger).toMatchObject({ conversation: firstTrigger.conversation, newConversation: false });
    await events(two.id, [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }]);

    const res = await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'builder' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: { role: 'notice', notice: 'conversation', conversation: 'builder' } });
    // Twice gives one divider.
    await world.api('POST', '/api/chat/new', { as: 'alice', body: { conversation: 'builder' } });
    await send('three');
    const threeTrigger = await nextRun(3);
    expect(threeTrigger.newConversation).toBe(true);
    expect(threeTrigger.conversation).not.toBe(firstTrigger.conversation);
    const state = await chat();
    expect(state.messages.map((m) => m.notice ?? m.role)).toEqual(['user', 'agent', 'user', 'agent', 'conversation', 'user']);
  });
});

describe('storage', () => {
  it('keeps the last 500 messages of a conversation and shows the last 100', async () => {
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    const chatHub = world.hub.context.server!.chat;
    const own = await world.records('alice');
    await Promise.all(Array.from({ length: MESSAGES_KEPT + 20 }, (_, i) => chatHub.post(own, 'builder', `message ${i}`, 'claude')));
    expect(await keptIn(world).count(idFor('alice'))).toBe(MESSAGES_KEPT);
    const state = await chat();
    expect(state.messages).toHaveLength(100);
    expect(state.messages.at(-1)?.text).toBe(`message ${MESSAGES_KEPT + 19}`);
    expect(state.messages[0]?.text).toBe(`message ${MESSAGES_KEPT - 80}`);
  });

  it('cuts a very long answer', async () => {
    const { run } = (await send('write a lot')).body;
    await events(run.id, [{ type: 'end', ok: true, text: 'y'.repeat(ANSWER_MAX + 10), error: null, commit: null }]);
    expect((await chat()).messages.at(-1)?.text).toHaveLength(ANSWER_MAX);
  });
});
