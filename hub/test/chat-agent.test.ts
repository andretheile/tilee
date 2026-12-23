// Which agent answers the chat: when exactly one agent is signed in, it answers
// without being chosen, set by the hub as soon as it learns of the sign-in; with more than one, the
// user's choice stays; when the chosen agent is signed out and exactly one other is signed in, that
// one takes over and the chat says so once, in both conversations. An agent whose CLI cannot say
// whether it is signed in never counts; nothing here signs anyone in or out; a paused agent stays
// chosen; a run that is going finishes with the agent it started with.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { runAgentLabel, type AgentsResponse, type ChatResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, readEvents, removeTempDirs, serverConfig, tempDir, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, REPORT, RUNS_WITH, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;

const agent = (signedIn: boolean | null, installed = true) => ({ installed, version: installed ? '1.0.0' : null, signedIn, method: signedIn ? 'subscription' : null, expiresAt: null, detail: '', ...RUNS_WITH });
const report = (agents: Record<string, ReturnType<typeof agent>>) => world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents } });
const active = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body.active;
const notices = async (conversation: 'assistant' | 'builder' = 'assistant') =>
  (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.messages.filter((m) => m.notice === 'agent').map((m) => m.text);
const triggers = (type: string) => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === type).map((e) => e.data as Record<string, any>);

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  world.addUser('alice');
  world.addUser('bob');
  runner = await world.runner('alice');
});
afterEach(() => world.close());

describe('the only signed-in agent answers the chat', () => {
  it('after the first guided sign-in, at once: no choice needed before the first message', async () => {
    expect((await report({ claude: agent(false), codex: agent(false) })).status).toBe(200);
    expect(await active()).toBeNull();
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'assistant' } })).body.error.code).toBe('no_active_agent');
    const page = await world.shell('alice');
    const started = await world.api<{ login: string }>('POST', '/api/agents/claude/login', { as: 'alice' });
    expect(started.status).toBe(202);
    const trigger = await waitFor(() => triggers('login-start')[0]);
    await world.answer('alice', trigger.id, true);
    expect((await world.api('POST', `/api/workspace/logins/${started.body.login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: 'Signed in.' } })).status).toBe(200);
    // Before the runner's report says so: the end of the sign-in is enough.
    expect(await active()).toBe('claude');
    await page.waitFor((e) => e.event === 'agents');
    // The runner reports the sign-in, as it does after every one; the first message needs no choice.
    await report({ claude: agent(true), codex: agent(false) });
    expect(await active()).toBe('claude');
    const res = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'assistant' } });
    expect(res.status, res.text).toBe(202);
    expect(await notices()).toEqual([]);
    // Bob's choice is his own.
    expect((await world.api<AgentsResponse>('GET', '/api/agents', { as: 'bob' })).body.active).toBeNull();
  });

  it('after a sign-in over the server\'s shell, when the runner reports it; the same report again changes nothing', async () => {
    const page = await world.shell('alice');
    await report({ claude: agent(false), codex: agent(false) });
    expect(await active()).toBeNull();
    await report({ claude: agent(false), codex: agent(true) });
    expect(await active()).toBe('codex');
    await page.waitFor((e) => e.event === 'agents');
    const events = page.events.filter((e) => e.event === 'agents').length;
    // The workspace reconnects and reports the same: nothing changes, no notice, no event.
    runner.close();
    runner = await world.runner('alice');
    await report({ claude: agent(false), codex: agent(true) });
    await new Promise((r) => setTimeout(r, 50));
    expect(await active()).toBe('codex');
    expect(page.events.filter((e) => e.event === 'agents').length).toBe(events);
    expect(await notices()).toEqual([]);
  });

  it('replaces a choice of an agent known not to be signed in, but not one that cannot say', async () => {
    await report({ claude: agent(false), antigravity: agent(null) });
    // An agent whose CLI cannot say whether it is signed in never counts: nothing is chosen.
    expect(await active()).toBeNull();
    await report({ claude: agent(true), antigravity: agent(null) });
    expect(await active()).toBe('claude');
    // Claude Code is signed out; Antigravity cannot say: no other one to take over, the choice stays.
    await report({ claude: agent(false), antigravity: agent(null) });
    expect(await active()).toBe('claude');
    // Chosen by hand, the agent that cannot say stays chosen when another signs in.
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'antigravity' } })).status).toBe(200);
    await report({ claude: agent(true), antigravity: agent(null) });
    expect(await active()).toBe('antigravity');
    // Uninstalled, the chosen agent that could not say is no choice any more.
    await report({ claude: agent(true), antigravity: agent(null, false) });
    expect(await active()).toBe('claude');
    expect(await notices()).toEqual([]);
  });
});

describe('more than one signed in', () => {
  it('the user\'s choice stays; nothing changes by itself, also when another one signs out', async () => {
    await report({ claude: agent(true), codex: agent(true) });
    expect(await active()).toBeNull();
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    await report({ claude: agent(true), codex: agent(false) });
    expect(await active()).toBe('claude');
    // Three signed in, the chosen one signs out: two remain, the user chooses.
    await report({ claude: agent(true), codex: agent(true), grok: agent(true) });
    await report({ claude: agent(false), codex: agent(true), grok: agent(true) });
    expect(await active()).toBe('claude');
    expect(await notices()).toEqual([]);
  });

  it('the chosen agent signed out with exactly one other signed in: that one takes over, said once in both conversations', async () => {
    const page = await world.shell('alice');
    await report({ claude: agent(true), codex: agent(true) });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    await report({ claude: agent(false), codex: agent(true) });
    expect(await active()).toBe('codex');
    await page.waitFor((e) => e.event === 'agents');
    const text = 'Codex answers the chat now, because Claude Code was signed out. Routines do not run with Codex until you choose it.';
    expect(await notices('assistant')).toEqual([text]);
    expect(await notices('builder')).toEqual([text]);
    // The same report again: said once.
    await report({ claude: agent(false), codex: agent(true) });
    expect(await notices('assistant')).toEqual([text]);
    const res = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Still there?', conversation: 'assistant' } });
    expect(res.status, res.text).toBe(202);
    expect(res.body.run.agent).toBe('codex');
  });

  it('a waiting run of an agent this hub does not offer ends with a sentence, and never goes to another agent', async () => {
    await report({ claude: agent(true) });
    const db = world.hub.context.server!.db;
    db.prepare(`INSERT INTO chat_messages (id, user_id, role, text, at, conversation) VALUES ('msg_old', '${idFor('alice')}', 'user', 'From before', '2026-12-01T00:00:00.000Z', 'assistant')`).run();
    db.prepare(`INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation) VALUES ('run_fromBefore', '${idFor('alice')}', 'queued', 'cursor', 'msg_old', 'cv_old', 0, '2026-12-01T00:00:00.000Z', 'assistant')`).run();
    const res = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'assistant' } });
    expect(res.status, res.text).toBe(202);
    const started = await waitFor(() => triggers('agent-run')[0]);
    expect(started).toMatchObject({ run: res.body.run.id, agent: 'claude' });
    expect(triggers('agent-run')).toHaveLength(1);
    expect(db.prepare("SELECT status, error_kind, error_message, error_said FROM chat_runs WHERE id = 'run_fromBefore'").get()).toEqual({
      status: 'failed',
      error_kind: 'unavailable',
      error_message: 'Cursor is not offered here, so this run did not finish. Choose another agent and send your message again.',
      error_said: JSON.stringify({ code: 'chat.agent_not_offered', values: { agent: 'Cursor' } }),
    });
  });

  it('a finished run of an agent that left is its own: the API names it, and nothing offers it for choosing', async () => {
    await report({ claude: agent(true) });
    const db = world.hub.context.server!.db;
    db.prepare(`INSERT INTO chat_messages (id, user_id, role, text, at, conversation, client_key, run) VALUES ('msg_old', '${idFor('alice')}', 'user', 'From before', '2026-12-01T00:00:00.000Z', 'assistant', 'key-from-before', 'run_doneBefore')`).run();
    db.prepare(`INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation) VALUES ('run_doneBefore', '${idFor('alice')}', 'done', 'cursor', 'msg_old', 'cv_old', 0, '2026-12-01T00:00:00.000Z', 'assistant')`).run();
    // The same message sent again with its key: the hub answers with what it holds of it.
    const again = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'From before', conversation: 'assistant', key: 'key-from-before' } });
    expect(again.body.run, again.text).toMatchObject({ id: 'run_doneBefore', agent: 'cursor', status: 'done' });
    expect(runAgentLabel(again.body.run.agent)).toBe('Cursor');
    expect(triggers('agent-run')).toHaveLength(0);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'cursor' } })).status).toBe(400);
  });

  it('the chosen agent\'s time is up and exactly one other is signed in: the same takeover', async () => {
    let clock = Date.parse('2026-11-27T10:00:00Z');
    await world.close();
    world = await createWorld({ routineTickMs: 0, now: () => clock });
    world.addUser('alice');
    runner = await world.runner('alice');
    await report({ claude: agent(true), codex: agent(true) });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    expect((await world.api('PUT', '/api/agents/claude/access', { as: 'alice', body: { staySignedIn: 1 } })).status).toBe(200);
    clock += 61 * 60 * 1000;
    // The runner signs Claude Code out at the end of the hour and reports it.
    await report({ claude: agent(false), codex: agent(true) });
    expect(await active()).toBe('codex');
    expect(await notices()).toEqual(['Codex answers the chat now, because Claude Code was signed out. Routines do not run with Codex until you choose it.']);
  });

  it('a paused agent stays the chosen one', async () => {
    await report({ claude: agent(true), codex: agent(false) });
    expect(await active()).toBe('claude');
    expect((await world.api('POST', '/api/agents/claude/pause', { as: 'alice', body: { hours: null } })).status).toBe(200);
    await report({ claude: agent(true), codex: agent(false) });
    expect(await active()).toBe('claude');
  });
});

describe('how the agent was chosen', () => {
  const agents = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;

  it('GET /api/agents says it: by the user, as the only one, or by a takeover', async () => {
    expect((await agents()).activeChosenBy).toBeNull();
    await report({ claude: agent(true), codex: agent(false) });
    expect(await agents()).toMatchObject({ active: 'claude', activeChosenBy: 'only' });
    await report({ claude: agent(true), codex: agent(true) });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'codex' } });
    expect(await agents()).toMatchObject({ active: 'codex', activeChosenBy: 'user' });
    await report({ claude: agent(true), codex: agent(false) });
    expect(await agents()).toMatchObject({ active: 'claude', activeChosenBy: 'takeover' });
  });

  it('Claude Code\'s time is up, Codex takes over the chat, and the next routine run does not go to Codex', async () => {
    const levels = (signedIn: boolean) => ({ ...agent(signedIn), internetLevels: ['off', 'open'] });
    for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { claude: levels(true), codex: levels(true) } } });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const routine = (await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Mail digest', prompt: 'Read my mail and tell me what matters.', schedule: { kind: 'every', minutes: 60 }, quiet: true } })).body;
    // Claude Code is signed out (its time was up): Codex takes over the chat.
    await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { claude: levels(false), codex: levels(true) } } });
    expect(await agents()).toMatchObject({ active: 'codex', activeChosenBy: 'takeover' });
    expect(await notices()).toEqual(['Codex answers the chat now, because Claude Code was signed out. Routines do not run with Codex until you choose it.']);
    // The chat goes on with Codex.
    const chat = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Still there?', conversation: 'assistant' } });
    expect(chat.body.run.agent).toBe('codex');
    // A routine does not: not when the user runs it, not when it is due.
    const now = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(now.status).toBe(409);
    expect(now.body.error.code).toBe('agent_took_over');
    world.hub.context.server!.db.prepare('UPDATE routines SET next_run = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), routine.id);
    world.hub.context.server!.routines.tick();
    const listed = (await world.api('GET', '/api/routines', { as: 'alice' })).body.routines.find((r: { id: string }) => r.id === routine.id);
    expect(listed.lastRun).toMatchObject({ ok: false, run: null, skipped: 'took_over', message: expect.stringMatching(/^Skipped: Codex took over the chat by itself/) });
    expect(triggers('agent-run').filter((t) => t.origin === 'routine')).toEqual([]);
    // The user chooses Codex by hand: routines run with it from then on.
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'codex' } })).status).toBe(200);
    expect(await agents()).toMatchObject({ active: 'codex', activeChosenBy: 'user' });
    const ran = await world.api('POST', `/api/routines/${routine.id}/run`, { as: 'alice' });
    expect(ran.status, ran.text).toBe(202);
    expect(ran.body.run.agent).toBe('codex');
  });

  it('the end of a guided sign-in of an agent whose CLI cannot say does not choose it', async () => {
    await report({ claude: agent(false), antigravity: agent(null) });
    expect(await active()).toBeNull();
    const started = await world.api<{ login: string }>('POST', '/api/agents/antigravity/login', { as: 'alice' });
    expect(started.status).toBe(202);
    const trigger = await waitFor(() => triggers('login-start')[0]);
    await world.answer('alice', trigger.id, true);
    expect((await world.api('POST', `/api/workspace/logins/${started.body.login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: 'Signed in.' } })).status).toBe(200);
    expect(await active()).toBeNull();
    await report({ claude: agent(false), antigravity: agent(null) });
    expect(await active()).toBeNull();
    // The user chooses it by hand.
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'antigravity' } })).status).toBe(200);
    expect(await agents()).toMatchObject({ active: 'antigravity', activeChosenBy: 'user' });
  });
});

describe('Antigravity that says whether it is signed in', () => {
  const agents = async () => (await world.api<AgentsResponse>('GET', '/api/agents', { as: 'alice' })).body;

  it('is chosen at the end of its guided sign-in when it is the only one signed in, like Claude Code', async () => {
    await report({ claude: agent(false), antigravity: agent(false) });
    expect(await active()).toBeNull();
    const started = await world.api<{ login: string }>('POST', '/api/agents/antigravity/login', { as: 'alice' });
    expect(started.status).toBe(202);
    const trigger = await waitFor(() => triggers('login-start')[0]);
    expect(trigger).toMatchObject({ agent: 'antigravity' });
    await world.answer('alice', trigger.id, true);
    expect((await world.api('POST', `/api/workspace/logins/${started.body.login}/steps`, { token: 'alice', body: { step: 'done', ok: true, message: 'Signed in.' } })).status).toBe(200);
    expect(await agents()).toMatchObject({ active: 'antigravity', activeChosenBy: 'only' });
    await report({ claude: agent(false), antigravity: agent(true) });
    expect(await active()).toBe('antigravity');
  });

  it('is the only one signed in by its report, takes over, and is taken over from, like the others', async () => {
    await report({ claude: agent(false), antigravity: agent(true) });
    expect(await agents()).toMatchObject({ active: 'antigravity', activeChosenBy: 'only' });
    await report({ claude: agent(true), antigravity: agent(true) });
    expect(await active()).toBe('antigravity');
    // Signed out (or its time was up): Claude Code takes over, and the chat says so.
    await report({ claude: agent(true), antigravity: agent(false) });
    expect(await agents()).toMatchObject({ active: 'claude', activeChosenBy: 'takeover' });
    expect(await notices()).toEqual(['Claude Code answers the chat now, because Antigravity was signed out. Routines do not run with Claude Code until you choose it.']);
    // And the other way round.
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    await report({ claude: agent(true), antigravity: agent(true) });
    await report({ claude: agent(false), antigravity: agent(true) });
    expect(await agents()).toMatchObject({ active: 'antigravity', activeChosenBy: 'takeover' });
  });

  it('reported as unable to say (null): still chosen only by hand', async () => {
    await report({ claude: agent(false), antigravity: agent(null) });
    expect(await active()).toBeNull();
    await report({ claude: agent(true), antigravity: agent(null) });
    expect(await active()).toBe('claude');
    // Claude Code signed out: an agent that cannot say does not take over.
    await report({ claude: agent(false), antigravity: agent(null) });
    expect(await active()).toBe('claude');
    expect(await notices()).toEqual([]);
  });
});

describe('a run that is going when the choice changes', () => {
  it('finishes with the agent it started with; the next one goes to the new agent', async () => {
    await report({ claude: agent(true), codex: agent(true) });
    await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
    const first = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'A long question', conversation: 'assistant' } });
    const trigger = await waitFor(() => triggers('agent-run')[0]);
    await world.answer('alice', trigger.id, true);
    expect(trigger.agent).toBe('claude');
    await report({ claude: agent(false), codex: agent(true) });
    expect(await active()).toBe('codex');
    // The run that was going still reports and ends as Claude Code's.
    const ended = await world.api('POST', `/api/workspace/runs/${first.body.run.id}/events`, {
      token: 'alice',
      body: { events: [{ type: 'end', ok: true, text: 'Here is the answer.', error: null, commit: null }] },
    });
    expect(ended.status).toBe(200);
    const chat = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
    expect(chat.messages.find((m) => m.role === 'agent')?.text).toBe('Here is the answer.');
    const next = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'And now?', conversation: 'assistant' } });
    expect(next.body.run.agent).toBe('codex');
    const second = await waitFor(() => triggers('agent-run')[1]);
    expect(second.agent).toBe('codex');
  });
});

describe('the hub restarting', () => {
  const hubs: Hub[] = [];
  afterEach(async () => {
    for (const hub of hubs.splice(0)) await hub.close();
  });

  it('keeps the choice; the reconnecting runner\'s same report changes nothing and says nothing', async () => {
    const dataDir = await tempDir('hub-choice-');
    const start = () => {
      const hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
      hubs.push(hub);
      return hub;
    };
    const call = async (hub: Hub, method: string, path: string, init: { cookie?: string; token?: string; body?: unknown } = {}) => {
      const headers: Record<string, string> = {};
      if (init.cookie) headers.cookie = init.cookie;
      if (init.token) headers.authorization = `Bearer ${init.token}`;
      if (method !== 'GET') headers.origin = BASE;
      if (init.body !== undefined) headers['content-type'] = 'application/json';
      const res = await hub.shellApp.request(`${BASE}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    let hub = start();
    const accounts = hub.context.server!.accounts;
    expect(accounts.acceptInvite(accounts.createInvite(null), { handle: 'carol', name: 'Carol', password: 'not used' }).ok).toBe(true);
    const cookie = `board_session=${accounts.createSession(idFor('carol'))}`;
    const token = accounts.createWorkspaceToken(idFor('carol'));
    await call(hub, 'PUT', '/api/workspace/agents', { token, body: REPORT });
    // REPORT: Claude Code signed in, Codex not, Grok Build not installed.
    expect((await call(hub, 'GET', '/api/agents', { cookie })).body.active).toBe('claude');
    await hub.close();
    hubs.length = 0;

    hub = start();
    expect((await call(hub, 'GET', '/api/agents', { cookie })).body.active).toBe('claude');
    const controller = new AbortController();
    const res = await hub.shellApp.request(`${BASE}/api/events`, { headers: { cookie }, signal: controller.signal });
    const page = await readEvents(res, controller);
    await call(hub, 'PUT', '/api/workspace/agents', { token, body: REPORT });
    await new Promise((r) => setTimeout(r, 50));
    expect(page.events.filter((e) => e.event === 'agents')).toEqual([]);
    expect((await call(hub, 'GET', '/api/agents', { cookie })).body.active).toBe('claude');
    const chat = (await call(hub, 'GET', '/api/chat?conversation=assistant', { cookie })).body as ChatResponse;
    expect(chat.messages.filter((m) => m.notice === 'agent')).toEqual([]);
    page.close();
  });
});
