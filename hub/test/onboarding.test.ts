// The first visit: the onboarding record of an account an invitation made, GET and PUT
// /api/onboarding with every refusal, who gets nothing from them, the workspace's state from the job
// that makes it, the greeting with its suggestions when a sign-in ends the first visit, `first` until
// the first chat message, the event, and accounts without a record.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SIGN_IN_HOSTS } from '../src/logins.ts';
import { OnboardingHub } from '../src/onboarding.ts';
import { plain } from '../src/said.ts';
import {
  AGENT_NAMES,
  ONBOARDING_AGENTS,
  SUGGESTION_TEXT_MAX,
  type ChatResponse,
  type NewInvitationResponse,
  type OnboardingResponse,
  type WorkspaceSetup,
} from '../src/shared/types.ts';
import { cookiesFrom, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
const PASSWORD = 'correct horse battery staple';

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 400, config: { admins: ['root'], maxWorkspaces: 8 } });
  // An administrator and an account without an onboarding record.
  for (const handle of ['root', 'olds']) world.addUser(handle);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;

/** A new account, made by an invitation from the page; its cookie. */
async function invited(handle: string, name = 'Pia Example'): Promise<string> {
  const made = await world.api<NewInvitationResponse>('POST', '/api/admin/invitations', { as: 'root', body: { note: name } });
  expect(made.status).toBe(201);
  const res = await world.request('POST', `/api/invites/${made.body.link.split('/').at(-1)}/accept`, { body: { handle, name, password: PASSWORD } });
  expect(res.status).toBe(201);
  return cookiesFrom(res).cookie;
}

async function call<T = any>(cookie: string, method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await world.request(method, url, { headers: { cookie }, body });
  return { status: res.status, body: (await res.json()) as T };
}

/** The account's event stream, as the page holds it open. */
async function stream(cookie: string): Promise<EventStream> {
  const controller = new AbortController();
  const res = await world.hub.shellApp.request('http://localhost:4400/api/events', { headers: { cookie }, signal: controller.signal });
  const { readEvents } = await import('./helpers.ts');
  return readEvents(res, controller);
}

/** A guided sign-in of `agent` that the runner plays to its end. */
async function signIn(cookie: string, handle: string, runner: EventStream, agent: string, ok: boolean): Promise<void> {
  const started = await call<{ login: string }>(cookie, 'POST', `/api/agents/${agent}/login`);
  expect(started.status).toBe(202);
  await runner.waitFor((e) => e.event === 'trigger' && (e.data as { login?: string }).login === started.body.login);
  const done = await world.api('POST', `/api/workspace/logins/${started.body.login}/steps`, { token: handle, body: { step: 'done', ok, message: ok ? 'Signed in.' : 'Not signed in.' } });
  expect(done.status).toBe(200);
}

const NONE = (since: string | null = null): WorkspaceSetup => ({ state: 'none', step: null, requestedAt: null, since: since ?? expect.any(String), message: null });
const READY: WorkspaceSetup = { state: 'ready', step: null, requestedAt: null, since: null, message: null };

describe('the onboarding record', () => {
  it('is made with an account an invitation makes: the first visit is ahead', async () => {
    const pia = await invited('pia');
    const created = server().accounts.user(idFor('pia'))!.createdAt;
    expect((await call(pia, 'GET', '/api/onboarding')).body).toEqual({ state: 'agent', agent: null, skipped: false, first: true, workspace: NONE(created) });
    expect((await call(pia, 'GET', '/api/me')).body).toMatchObject({ onboarding: 'agent', admin: false });
  });

  it('an account without an onboarding record counts as done: nothing of the first visit applies', async () => {
    expect((await world.api('GET', '/api/onboarding', { as: 'olds' })).body).toEqual({ state: 'done', agent: null, skipped: false, first: false, workspace: NONE() });
    expect((await world.api('GET', '/api/me', { as: 'olds' })).body).toMatchObject({ onboarding: 'done' });
    const put = await world.api('PUT', '/api/onboarding', { as: 'olds', body: { agent: 'claude' } });
    expect(put.status).toBe(409);
    expect(put.body.error.code).toBe('onboarding_done');
    expect((await world.api('PUT', '/api/onboarding', { as: 'olds', body: { skip: true } })).body.error.code).toBe('onboarding_done');
  });

  it('a page account has none: a session acting for one sees it done', async () => {
    const pia = await invited('pia');
    expect((await call(pia, 'POST', '/api/page-accounts', { handle: 'piapage', name: 'Pia page' })).status).toBe(201);
    expect((await call(pia, 'POST', '/api/session/act-as', { handle: 'piapage' })).status).toBe(200);
    expect((await call(pia, 'GET', '/api/onboarding')).body).toMatchObject({ state: 'done', first: false });
    expect((await call(pia, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'piapage' }, onboarding: 'done' });
  });
});

describe('PUT /api/onboarding', () => {
  it('keeps the choice of an agent with a guided sign-in', async () => {
    const pia = await invited('pia');
    const chosen = await call<{ onboarding: OnboardingResponse }>(pia, 'PUT', '/api/onboarding', { agent: 'codex' });
    expect(chosen.status).toBe(200);
    expect(chosen.body.onboarding).toMatchObject({ state: 'agent', agent: 'codex', skipped: false, first: true });
    expect((await call(pia, 'PUT', '/api/onboarding', { agent: 'grok' })).body.onboarding.agent).toBe('grok');
    expect((await call(pia, 'PUT', '/api/onboarding', { agent: 'claude' })).body.onboarding.agent).toBe('claude');
    expect((await call(pia, 'GET', '/api/onboarding')).body.agent).toBe('claude');
  });

  it('refuses an agent without a guided sign-in, or none at all: 400 invalid_agent; any other body: 400 invalid_body', async () => {
    const pia = await invited('pia');
    for (const agent of ['opencode', 'cursor', 'gpt', 42, null, '']) {
      const res = await call(pia, 'PUT', '/api/onboarding', { agent });
      expect(res.status, JSON.stringify(agent)).toBe(400);
      expect(res.body.error.code).toBe('invalid_agent');
    }
    for (const body of [{}, { skip: false }, { skip: 'yes' }, { agent: 'claude', skip: true }, [], JSON.stringify('claude')]) {
      const res = await call(pia, 'PUT', '/api/onboarding', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('invalid_body');
    }
    expect((await call(pia, 'GET', '/api/onboarding')).body).toMatchObject({ state: 'agent', agent: null });
  });

  it('skipping ends it without an agent; afterwards both bodies get 409 onboarding_done', async () => {
    const pia = await invited('pia');
    await call(pia, 'PUT', '/api/onboarding', { agent: 'claude' });
    const skipped = await call<{ onboarding: OnboardingResponse }>(pia, 'PUT', '/api/onboarding', { skip: true });
    expect(skipped.status).toBe(200);
    expect(skipped.body.onboarding).toMatchObject({ state: 'done', agent: null, skipped: true, first: true });
    expect((await call(pia, 'GET', '/api/me')).body.onboarding).toBe('done');
    for (const body of [{ agent: 'codex' }, { skip: true }]) {
      const res = await call(pia, 'PUT', '/api/onboarding', body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('onboarding_done');
    }
  });

  it('a token gets 403 token_not_allowed on both paths, a request without a session 401', async () => {
    const pia = await invited('pia');
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { skip: true }],
    ] as const) {
      const byToken = await world.api(method, '/api/onboarding', { token: 'pia', body });
      expect(byToken.status).toBe(403);
      expect(byToken.body.error.code).toBe('token_not_allowed');
      expect((await world.api(method, '/api/onboarding', { body })).status).toBe(401);
    }
    // A run token of the account's own run.
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'pia', body: REPORT })).status).toBe(200);
    expect((await call(pia, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const runner = await world.runner('pia');
    expect((await call(pia, 'POST', '/api/chat/messages', { text: 'Hello', conversation: 'assistant' })).status).toBe(202);
    const trigger = await runner.waitFor((e) => e.event === 'trigger' && typeof (e.data as { runToken?: string }).runToken === 'string');
    const token = (trigger.data as { runToken: string }).runToken;
    for (const method of ['GET', 'PUT']) {
      const res = await world.request(method, '/api/onboarding', { headers: { authorization: `Bearer ${token}` }, body: method === 'PUT' ? { skip: true } : undefined });
      expect(res.status).toBe(403);
    }
    expect((await call(pia, 'GET', '/api/onboarding')).body.state).toBe('agent');
  });
});

describe('the workspace', () => {
  it('is none until the account’s runner connects, then ready; the account and the administrators hear it', async () => {
    const pia = await invited('pia');
    const events = await stream(pia);
    const admin = await world.shell('root');
    const runner = await world.runner('pia');
    const event = await events.waitFor((e) => e.event === 'onboarding');
    expect(event.data).toEqual({ state: 'agent', agent: null, skipped: false, first: true, workspace: READY });
    await admin.waitFor((e) => e.event === 'invitations');
    expect((await call(pia, 'GET', '/api/onboarding')).body.workspace).toEqual(READY);
    // It stays ready while the runner is away.
    runner.close();
    await waitFor(() => (server().triggers.isOnline(idFor('pia')) ? undefined : true));
    expect((await call(pia, 'GET', '/api/onboarding')).body.workspace).toEqual(READY);
    events.close();
  });

  it('the job that makes a workspace plugs in through `setup`: the state of the account’s latest job, when it has one', () => {
    const failed: WorkspaceSetup = { state: 'failed', step: null, requestedAt: '2026-11-27T10:00:00.000Z', since: '2026-11-27T10:03:00.000Z', message: 'x' };
    const hub = new OnboardingHub({
      db: server().db,
      accounts: server().accounts,
      agents: server().agents,
      chat: server().chat,
      online: () => true,
      lastSeen: () => null,
      publish: () => {},
      invitationsChanged: () => {},
      setup: (user) => (user === idFor('olds') ? failed : null),
    });
    expect(hub.workspace(idFor('olds'))).toEqual(failed);
    expect(hub.workspace(idFor('root'))).toEqual(READY);
  });
});

describe('the end of the first visit', () => {
  it('a sign-in that ends well while it goes on ends it, and the builder conversation greets once, with three suggestions', async () => {
    const pia = await invited('pia');
    const events = await stream(pia);
    await call(pia, 'PUT', '/api/onboarding', { agent: 'codex' });
    const runner = await world.runner('pia');
    // One that does not end well changes nothing.
    await signIn(pia, 'pia', runner, 'claude', false);
    expect((await call(pia, 'GET', '/api/onboarding')).body).toMatchObject({ state: 'agent', agent: 'codex' });
    await signIn(pia, 'pia', runner, 'claude', true);
    const done = await events.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).state === 'done');
    expect(done.data).toEqual({ state: 'done', agent: 'claude', skipped: false, first: true, workspace: READY });
    const builder = (await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=builder')).body;
    expect(builder.messages).toEqual([
      {
        id: expect.stringMatching(/^msg_/),
        conversation: 'builder',
        role: 'notice',
        notice: 'welcome',
        text: "Claude Code is connected and builds your board here. Tell it what you'd like to see, in your own words.",
        at: expect.any(String),
        run: null,
        suggestions: ['Show the weather where I live', 'A list of things to do this week', 'Make the colours warmer'],
        // The codes the page shows them by, in its language.
        textSaid: { code: 'welcome.greeting', values: { agent: 'Claude Code' } },
        suggestionsSaid: [{ code: 'welcome.weather' }, { code: 'welcome.todo' }, { code: 'welcome.colours' }],
      },
    ]);
    expect((await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=assistant')).body.messages).toEqual([]);
    // The page heard the greeting as a chat message too.
    await events.waitFor((e) => e.event === 'chat' && (e.data as { message?: { notice?: string } }).message?.notice === 'welcome');
    // Another sign-in later greets nobody again.
    await signIn(pia, 'pia', runner, 'codex', true);
    expect((await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=builder')).body.messages).toHaveLength(1);
    expect((await call(pia, 'GET', '/api/onboarding')).body.agent).toBe('claude');
    events.close();
  });

  it('after skipping, a sign-in greets nobody; an account without a record is never greeted', async () => {
    const pia = await invited('pia');
    await call(pia, 'PUT', '/api/onboarding', { skip: true });
    const runner = await world.runner('pia');
    await signIn(pia, 'pia', runner, 'claude', true);
    expect((await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=builder')).body.messages).toEqual([]);
    const olds = await world.runner('olds');
    const cookie = `board_session=${server().accounts.createSession(idFor('olds'))}`;
    await signIn(cookie, 'olds', olds, 'claude', true);
    expect((await world.api<ChatResponse>('GET', '/api/chat?conversation=builder', { as: 'olds' })).body.messages).toEqual([]);
  });

  it('a person made without the builder is not greeted: its suggestions are builder requests', async () => {
    server().accounts.setNewAccountsWithoutBuilder(true);
    const pia = await invited('pia');
    expect((await call(pia, 'GET', '/api/me')).body).toMatchObject({ noBuilder: true, onboarding: 'agent' });
    const runner = await world.runner('pia');
    await signIn(pia, 'pia', runner, 'claude', true);
    expect((await call(pia, 'GET', '/api/onboarding')).body).toMatchObject({ state: 'done', agent: 'claude' });
    expect((await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=builder')).body.messages).toEqual([]);
    expect((await call<ChatResponse>(pia, 'GET', '/api/chat?conversation=assistant')).body.messages).toEqual([]);
  });

  it('first is true until the account’s first chat message, a command of the hub’s included', async () => {
    const pia = await invited('pia');
    const events = await stream(pia);
    expect((await call(pia, 'GET', '/api/onboarding')).body.first).toBe(true);
    expect((await call(pia, 'POST', '/api/chat/messages', { text: '/help', conversation: 'builder' })).status).toBe(200);
    expect((await call(pia, 'GET', '/api/onboarding')).body.first).toBe(false);
    await events.waitFor((e) => e.event === 'onboarding' && (e.data as OnboardingResponse).first === false);
    events.close();
  });

  it('a notice carries at most 3 suggestions of at most 60 characters; nothing else carries any', async () => {
    const long = 'x'.repeat(SUGGESTION_TEXT_MAX + 1);
    const last = async () => (await server().chat.state(idFor('olds'), 'builder')).messages.at(-1)!;
    server().chat.notice(idFor('olds'), 'builder', plain('Hello'), 'welcome', ['a', long, 'b', 'c', 'd'].map(plain));
    expect(await last()).toMatchObject({ text: 'Hello', suggestions: ['a', 'b', 'c'] });
    server().chat.notice(idFor('olds'), 'builder', plain('Plain'), 'welcome');
    expect(await last()).toMatchObject({ text: 'Plain' });
    expect(await last()).not.toHaveProperty('suggestions');
  });
});

describe('the agents /welcome offers', () => {
  it('are exactly those with a guided sign-in', () => {
    expect([...ONBOARDING_AGENTS].sort()).toEqual(AGENT_NAMES.filter((agent) => SIGN_IN_HOSTS[agent].length > 0).sort());
  });
});
