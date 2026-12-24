// Agents and the guided sign-in, from both sides: the runner's reports
// and steps with its token, the user's choices with a session, and what another user, a workspace
// token or a request without a session must not be able to do. The encrypted code of a sign-in may
// pass through the hub to the runner's trigger stream and nowhere else: not into a store, a log, an
// event, an error message or a trigger record.

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkEncryptedCode } from '../src/agents-api.ts';
import { LOGIN_LIMIT_MS } from '../src/logins.ts';
import type { AgentsResponse, LoginEvent, PublicJwk } from '../src/shared/types.ts';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, RUNS_WITH, type World } from './world.ts';

let world: World;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 400 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
});
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
const report = (handle: string, body: unknown = REPORT) => world.api('PUT', '/api/workspace/agents', { token: handle, body });
const agents = async (handle: string) => (await world.api<AgentsResponse>('GET', '/api/agents', { as: handle })).body;
const triggers = (stream: EventStream) => stream.events.filter((e) => e.event === 'trigger').map((e) => e.data as Record<string, unknown>);
const nextTrigger = async (stream: EventStream, type: string) =>
  (await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === type)).data as Record<string, any>;
const loginEvents = (stream: EventStream) => stream.events.filter((e) => e.event === 'login').map((e) => e.data as LoginEvent);

function publicJwk(): PublicJwk {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  return { kty: 'EC', crv: 'P-256', x, y };
}

/** Starts a sign-in for alice and returns its id; the runner stream receives the login-start. */
async function startLogin(runner: EventStream, agent = 'claude', as = 'alice'): Promise<string> {
  const res = await world.api<{ login: string }>('POST', `/api/agents/${agent}/login`, { as });
  expect(res.status, res.text).toBe(202);
  expect(res.body.login).toMatch(/^lg_[A-Za-z0-9_-]{22}$/);
  await runner.waitFor((e) => e.event === 'trigger' && (e.data as { login?: string }).login === res.body.login);
  return res.body.login;
}
const step = (login: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/logins/${login}/steps`, { token, body });

describe('the agents report', () => {
  it("is stored, cleaned and shown to the session's own user, with an event only when it changed", async () => {
    const events = await world.shell('alice');
    const noisy = {
      agents: {
        ...REPORT.agents,
        claude: { ...REPORT.agents.claude, detail: 'Signed in as alice@example.com', version: `2.1.326 ${'x'.repeat(100)}` },
        codex: { ...REPORT.agents.codex, detail: `Token sk-ant-oat01-${'a1'.repeat(30)} expired` },
        antigravity: { installed: true, version: '1.0', signedIn: null, method: null, expiresAt: '2026-12-01T00:00:00Z', detail: '  Needs a keyring\n', ...RUNS_WITH },
      },
    };
    expect((await report('alice', noisy)).status).toBe(200);
    await events.waitFor((e) => e.event === 'agents');
    const body = await agents('alice');
    expect(body.agents.claude).toEqual({
      ...REPORT.agents.claude,
      detail: '',
      version: expect.stringMatching(/^2\.1\.326 x+$/),
      access: expect.any(Object),
      separation: expect.any(Object),
    });
    expect(body.agents.claude?.version).toHaveLength(64);
    expect(body.agents.codex?.detail).toBe('');
    expect(body.agents.antigravity).toEqual({
      installed: true,
      version: '1.0',
      signedIn: null,
      method: null,
      expiresAt: '2026-12-01T00:00:00Z',
      detail: 'Needs a keyring',
      ...RUNS_WITH,
      access: expect.any(Object),
      separation: expect.any(Object),
    });
    expect(JSON.stringify(body)).not.toMatch(/alice@example|sk-ant/);
    // Claude Code is the only agent signed in (Antigravity cannot say), so it answers the chat.
    expect(body).toMatchObject({ active: 'claude', workspace: { online: false, lastSeen: expect.any(String) }, login: null });

    // The same report again: no event.
    await report('alice', noisy);
    await new Promise((r) => setTimeout(r, 50));
    expect(events.events.filter((e) => e.event === 'agents')).toHaveLength(1);
    // Another user sees nothing of it.
    expect((await agents('bob')).agents).toEqual({});
  });

  it('reads the stored report with the route\'s schema: one the route would not take reads as none, named once in the log, until the next report', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { internetLevels: _, separationRev: __, ...without } = REPORT.agents.claude;
    for (const [stored, found] of [
      [JSON.stringify({ ...REPORT.agents, claude: without }), 'claude.internetLevels: internetLevels is a list of levels'],
      [JSON.stringify({ ...REPORT.agents, codex: { ...REPORT.agents.codex, signedIn: 'yes' } }), 'codex.signedIn: signedIn must be true, false or null'],
      [JSON.stringify([REPORT.agents.claude]), 'the report: agents must be an object keyed by agent name'],
      ['{"claude":', 'it is not JSON'],
    ] as const) {
      expect((await report('alice')).status).toBe(200);
      expect(Object.keys((await agents('alice')).agents).sort()).toEqual(['claude', 'codex', 'grok']);
      server().db.prepare(`UPDATE agent_state SET report = ? WHERE user_id = '${idFor('alice')}'`).run(stored);
      logged.mockClear();
      expect((await agents('alice')).agents, found).toEqual({});
      expect((await agents('alice')).active, found).toBe('claude');
      expect(logged.mock.calls.map(([line]) => line), found).toEqual([`agents.stored @alice: the stored report is not one the runner's report takes (${found}); it reads as no report until the runner's next one`]);
      expect((server().db.prepare(`SELECT report FROM agent_state WHERE user_id = '${idFor('alice')}'`).get() as { report: string }).report, found).toBe(stored);
    }
    expect((await report('alice')).status).toBe(200);
    expect((await agents('alice')).agents.claude).toMatchObject({ internetLevels: REPORT.agents.claude.internetLevels, separationRev: 1 });
  });

  it('a chosen agent stored without how it was chosen says null, named once in the log, until the next choice', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await report('alice')).status).toBe(200);
    expect(await agents('alice')).toMatchObject({ active: 'claude', activeChosenBy: 'only' });
    for (const value of [null, 'auto']) {
      server().db.prepare(`UPDATE agent_state SET chosen_by = ? WHERE user_id = '${idFor('alice')}'`).run(value);
      logged.mockClear();
      expect(await agents('alice')).toMatchObject({ active: 'claude', activeChosenBy: null });
      expect(await agents('alice')).toMatchObject({ active: 'claude', activeChosenBy: null });
      expect(logged.mock.calls.map(([line]) => line)).toEqual([`agents.chosen-by @alice: claude is chosen, with chosen_by ${JSON.stringify(value)}, not one of user, only, takeover; how it was chosen reads as unknown until the next choice`]);
      expect((server().db.prepare(`SELECT chosen_by FROM agent_state WHERE user_id = '${idFor('alice')}'`).get() as { chosen_by: string | null }).chosen_by).toBe(value);
      expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
      expect(await agents('alice')).toMatchObject({ active: 'claude', activeChosenBy: 'user' });
    }
  });

  it('refuses malformed entries and names, and is for the runner only; an agent it does not know is left out', async () => {
    // A runner newer than the hub: the agent the hub does not know is left out, the rest counts.
    expect((await report('alice', { agents: { gemini: REPORT.agents.claude, claude: REPORT.agents.claude } })).status).toBe(200);
    expect(Object.keys((await agents('alice')).agents)).toEqual(['claude']);
    for (const bad of [
      { agents: { 'Not An Agent': REPORT.agents.claude } },
      { agents: { gemini: { ...REPORT.agents.claude, signedIn: 'yes' } } },
      { agents: { claude: { ...REPORT.agents.claude, signedIn: 'yes' } } },
      { agents: { claude: { ...REPORT.agents.claude, method: 'password' } } },
      { agents: { claude: { ...REPORT.agents.claude, expiresAt: 'next week' } } },
      { agents: [] },
      {},
    ]) {
      expect((await report('alice', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await world.api('PUT', '/api/workspace/agents', { as: 'alice', body: REPORT })).status).toBe(403);
    expect((await world.api('GET', '/api/agents', { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/agents')).status).toBe(401);
  });
  it('takes a report of a runner older than the hub, which still names Cursor, without it, with or without Grok Build', async () => {
    const grok = { installed: true, version: '2.0.15', signedIn: false, method: null, expiresAt: null, detail: '', internetLevels: ['off', 'search', 'open'], separationRev: 1, models: [] };
    expect((await report('alice', { agents: { claude: REPORT.agents.claude, cursor: { ...REPORT.agents.claude, version: '2026.11.22' } } })).status).toBe(200);
    expect(Object.keys((await agents('alice')).agents)).toEqual(['claude']);
    expect(Object.keys(JSON.parse((server().db.prepare(`SELECT report FROM agent_state WHERE user_id = '${idFor('alice')}'`).get() as { report: string }).report))).toEqual(['claude']);
    expect((await report('alice', { agents: { claude: REPORT.agents.claude, cursor: REPORT.agents.claude, grok } })).status).toBe(200);
    const listed = (await agents('alice')).agents;
    expect(Object.keys(listed).sort()).toEqual(['claude', 'grok']);
    expect(listed.grok).toMatchObject({ installed: true, version: '2.0.15', signedIn: false, internetLevels: ['off', 'search', 'open'] });
    // Cursor cannot be chosen, signed in to or checked: it is no agent of this hub.
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'cursor' } })).status).toBe(400);
    expect((await world.api('POST', '/api/agents/cursor/login', { as: 'alice' })).status).toBe(400);
  });

});

describe('the active agent', () => {
  it('can be any installed agent that is not known to be signed out', async () => {
    await report('alice');
    const events = await world.shell('alice');
    const choose = (agent: unknown, as = 'alice') => world.api('PUT', '/api/agents/active', { as, body: { agent } });
    expect((await choose('gemini')).status).toBe(400);
    expect((await choose('grok')).body).toMatchObject({ error: { code: 'unknown_agent' } });
    expect((await choose('antigravity')).status).toBe(404);
    const signedOut = await choose('codex');
    expect(signedOut.status).toBe(409);
    expect(signedOut.body).toMatchObject({ error: { code: 'not_signed_in' } });
    expect((await choose('claude')).body).toEqual({ active: 'claude' });
    await events.waitFor((e) => e.event === 'agents');
    expect((await agents('alice')).active).toBe('claude');
    // signedIn null (the CLI cannot tell without spending usage) is allowed.
    await report('alice', { agents: { ...REPORT.agents, codex: { ...REPORT.agents.codex, signedIn: null } } });
    expect((await choose('codex')).status).toBe(200);
    // Bob's choice is his own, and a token cannot choose.
    expect((await choose('claude', 'bob')).status).toBe(404);
    expect((await agents('alice')).active).toBe('codex');
    expect((await world.api('PUT', '/api/agents/active', { token: 'alice', body: { agent: 'claude' } })).status).toBe(403);
  });
});

describe('signing out of an agent', () => {
  it("sends a logout trigger to the user's own runner, and the answer to the page", async () => {
    expect((await world.api('POST', '/api/agents/codex/logout', { as: 'alice' })).body).toMatchObject({ error: { code: 'workspace_offline' } });
    const runner = await world.runner('alice');
    const bobs = await world.runner('bob');
    const events = await world.shell('alice');
    const res = await world.api<{ trigger: string }>('POST', '/api/agents/codex/logout', { as: 'alice' });
    expect(res.status).toBe(202);
    expect(await nextTrigger(runner, 'logout')).toEqual({ id: res.body.trigger, type: 'logout', agent: 'codex' });
    expect(await world.answer('alice', res.body.trigger, true)).toBe(200);
    const outcome = await events.waitFor((e) => e.event === 'trigger');
    expect(outcome.data).toEqual({ id: res.body.trigger, type: 'logout', ok: true, message: '', agent: 'codex' });
    expect(triggers(bobs)).toEqual([]);
    expect((await world.api('POST', '/api/agents/nope/logout', { as: 'alice' })).status).toBe(400);
    expect((await world.api('POST', '/api/agents/codex/logout', { token: 'alice' })).status).toBe(403);
  });
});

describe('starting a guided sign-in', () => {
  it('only a session can, for its own workspace; a workspace token cannot', async () => {
    const runner = await world.runner('alice');
    const byToken = await world.api('POST', '/api/agents/claude/login', { token: 'alice' });
    expect(byToken.status).toBe(403);
    expect(byToken.body).toMatchObject({ error: { code: 'token_not_allowed' } });
    expect((await world.api('POST', '/api/agents/claude/login')).status).toBe(401);
    // A browser on another origin, or a request without one, cannot either.
    expect((await world.api('POST', '/api/agents/claude/login', { as: 'alice', noOrigin: true })).status).toBe(403);
    expect((await world.api('POST', '/api/agents/claude/login', { as: 'alice', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    // Bob's session starts nothing in Alice's workspace: his own is offline.
    expect((await world.api('POST', '/api/agents/claude/login', { as: 'bob' })).body).toMatchObject({ error: { code: 'workspace_offline' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(triggers(runner)).toEqual([]);
    expect(server().logins.current(idFor('alice'))).toBeNull();

    const login = await startLogin(runner);
    expect(triggers(runner)).toEqual([{ id: expect.any(String), type: 'login-start', login, agent: 'claude' }]);
    expect((await agents('alice')).login).toEqual({ id: login, agent: 'claude', startedAt: expect.any(String), step: null, link: null });
    expect((await agents('bob')).login).toBeNull();
  });

  it('one at a time, at most 5 starts in 10 minutes', async () => {
    const runner = await world.runner('alice');
    const first = await startLogin(runner);
    const again = await world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: 'login_in_progress' } });
    for (let i = 0; i < 4; i++) {
      const current = server().logins.current(idFor('alice'))!.id;
      expect((await world.api('POST', `/api/agents/logins/${current}/cancel`, { as: 'alice' })).status).toBe(202);
      await startLogin(runner);
    }
    expect(server().logins.current(idFor('alice'))?.id).not.toBe(first);
    await world.api('POST', `/api/agents/logins/${server().logins.current(idFor('alice'))!.id}/cancel`, { as: 'alice' });
    const limited = await world.api('POST', '/api/agents/claude/login', { as: 'alice' });
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ error: { code: 'too_many_logins' } });
    // Bob has his own allowance.
    await world.runner('bob');
    expect((await world.api('POST', '/api/agents/claude/login', { as: 'bob' })).status).toBe(202);
  });

  it('refuses an unknown agent, one the runner reports as not installed, and an offline workspace', async () => {
    expect((await world.api('POST', '/api/agents/claude/login', { as: 'alice' })).body).toMatchObject({ error: { code: 'workspace_offline' } });
    await world.runner('alice');
    await report('alice');
    expect((await world.api('POST', '/api/agents/gemini/login', { as: 'alice' })).status).toBe(400);
    expect((await world.api('POST', '/api/agents/grok/login', { as: 'alice' })).body).toMatchObject({ error: { code: 'not_installed' } });
    expect(server().logins.current(idFor('alice'))).toBeNull();
  });

  it('ends at once when the runner refuses to start it', async () => {
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const login = await startLogin(runner);
    const trigger = await nextTrigger(runner, 'login-start');
    await world.answer('alice', trigger.id, false, 'unknown trigger type "login-start"');
    const done = await events.waitFor((e) => e.event === 'login');
    expect(done.data).toEqual({ step: 'done', ok: false, message: 'unknown trigger type "login-start"', login, agent: 'claude' });
    expect(server().logins.current(idFor('alice'))).toBeNull();
  });
});

describe('the steps of a sign-in', () => {
  it("pass on to the user's page, and end with done", async () => {
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const bobsEvents = await world.shell('bob');
    const login = await startLogin(runner, 'codex');
    const link = { step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' };
    expect((await step(login, link)).status).toBe(200);
    expect((await events.waitFor((e) => e.event === 'login')).data).toEqual({ ...link, login, agent: 'codex' });
    expect((await agents('alice')).login?.step).toEqual(link);
    // Bob's token cannot report steps for Alice's sign-in.
    expect((await step(login, { step: 'done', ok: true }, 'bob')).status).toBe(404);
    expect(server().logins.current(idFor('alice'))).not.toBeNull();

    expect((await step(login, { step: 'done', ok: true, message: 'Signed in to Codex.' })).status).toBe(200);
    await waitFor(() => (loginEvents(events).length === 2 ? true : undefined));
    expect(loginEvents(events)[1]).toEqual({ step: 'done', ok: true, message: 'Signed in to Codex.', login, agent: 'codex' });
    // A page that did not hear it learns it with the agents; nobody else does.
    expect((await agents('alice')).loginEnded).toEqual(loginEvents(events)[1]);
    expect((await agents('bob')).loginEnded).toBeUndefined();
    expect((await agents('alice')).login).toBeNull();
    // Over: later steps are refused.
    expect((await step(login, link)).status).toBe(409);
    expect(bobsEvents.events.filter((e) => e.event === 'login')).toEqual([]);
  });

  it('are checked: an https link, a user code of at most 20 characters, a public key only', async () => {
    const runner = await world.runner('alice');
    const login = await startLogin(runner);
    const cases: [unknown, number][] = [
      [{ step: 'link', url: 'http://claude.ai/oauth', userCode: null }, 400],
      [{ step: 'link', url: 'https://user:pw@claude.ai/oauth', userCode: null }, 400],
      [{ step: 'link', url: 'javascript:alert(1)', userCode: null }, 400],
      [{ step: 'link', url: 'https://claude.ai/oauth', userCode: 'A'.repeat(21) }, 400],
      [{ step: 'link', url: 'https://claude.ai/oauth', userCode: 'AB CD' }, 400],
      [{ step: 'link', url: `https://claude.ai/${'a'.repeat(2100)}`, userCode: null }, 400],
      [{ step: 'need-code', publicKey: { ...publicJwk(), d: 'secret' } }, 400],
      [{ step: 'need-code', publicKey: { ...publicJwk(), crv: 'P-384' } }, 400],
      [{ step: 'need-code' }, 400],
      [{ step: 'typed', text: 'x' }, 400],
      [{ step: 'link', url: 'https://claude.ai/oauth', userCode: 'A'.repeat(20) }, 200],
      [{ step: 'link', url: 'https://claude.ai/oauth' }, 200],
      [{ step: 'need-code', publicKey: publicJwk() }, 200],
    ];
    for (const [body, status] of cases) expect((await step(login, body)).status, JSON.stringify(body).slice(0, 120)).toBe(status);
    expect((await step('lg_unknown_login_id', { step: 'done', ok: false })).status).toBe(404);
    // A session cannot report steps.
    expect((await world.api('POST', `/api/workspace/logins/${login}/steps`, { as: 'alice', body: { step: 'done', ok: true } })).status).toBe(403);
  });
});

describe('the code of a sign-in', () => {
  /** A code as the page sends it; the ciphertext is made of a recognisable marker. */
  function encrypted(marker = 'MARKER') {
    const iv = randomBytes(12).toString('base64url');
    const ciphertext = Buffer.concat([Buffer.from(`${marker}-${randomBytes(8).toString('hex')}-`), randomBytes(40)]).toString('base64url');
    return { ephemeralKey: { ...publicJwk(), ext: true, key_ops: [] }, iv, ciphertext };
  }

  async function waitingForCode(runner: EventStream): Promise<string> {
    const login = await startLogin(runner);
    expect((await step(login, { step: 'link', url: 'https://claude.ai/oauth/authorize?x=1', userCode: null })).status).toBe(200);
    expect((await step(login, { step: 'need-code', publicKey: publicJwk() })).status).toBe(200);
    return login;
  }

  it('is relayed to the runner, and kept, logged and echoed nowhere', async () => {
    const consoleLines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void consoleLines.push(args.map(String).join(' ')));
    }
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const bobsRunner = await world.runner('bob');
    const login = await waitingForCode(runner);
    const code = encrypted();
    const secrets = [code.ciphertext, code.iv, code.ephemeralKey.x, code.ciphertext.slice(10, 40)];

    // Bob cannot send a code into Alice's sign-in, and a token cannot send one at all.
    expect((await world.api('POST', `/api/agents/logins/${login}/code`, { as: 'bob', body: code })).status).toBe(404);
    expect((await world.api('POST', `/api/agents/logins/${login}/code`, { token: 'alice', body: code })).status).toBe(403);

    const res = await world.api<{ trigger: string }>('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: code });
    expect(res.status).toBe(202);
    for (const secret of secrets) expect(res.text).not.toContain(secret);

    // The runner gets exactly what the page sent, with the page's key reduced to kty, crv, x and y.
    const relayed = await nextTrigger(runner, 'login-code');
    const { ext: _ext, key_ops: _ops, ...key } = code.ephemeralKey;
    expect(relayed).toEqual({ id: res.body.trigger, type: 'login-code', login, ephemeralKey: key, iv: code.iv, ciphertext: code.ciphertext });

    // While the hub waits for the answer, its record of the trigger names the sign-in and nothing else.
    const pending = server().triggers.pending(idFor('alice'));
    expect(pending.find((p) => p.type === 'login-code')).toEqual({ id: res.body.trigger, type: 'login-code', login });
    for (const record of pending) expect(Object.keys(record).sort()).toEqual(expect.arrayContaining(['id', 'type']));
    for (const secret of secrets) expect(JSON.stringify(pending)).not.toContain(secret);

    // A second code before the runner asks again is refused.
    const twice = await world.api('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: encrypted('SECOND') });
    expect(twice.status).toBe(409);
    expect(twice.body).toMatchObject({ error: { code: 'not_waiting_for_code' } });

    // The runner's answer reaches the page as a trigger event without the code.
    await world.answer('alice', res.body.trigger, false, 'The code could not be decrypted. Paste it again.');
    const outcome = await events.waitFor((e) => e.event === 'trigger');
    expect(outcome.data).toEqual({
      id: res.body.trigger,
      type: 'login-code',
      ok: false,
      message: 'The code could not be decrypted. Paste it again.',
      login,
    });
    await step(login, { step: 'done', ok: true, message: 'Signed in to Claude Code.' });
    await events.waitFor((e) => e.event === 'login' && (e.data as LoginEvent).step === 'done');

    // Nowhere else: not in an event, a log line, the database or any file the hub wrote.
    const everything = [
      JSON.stringify(events.events),
      JSON.stringify(bobsRunner.events),
      JSON.stringify(server().triggers.pending(idFor('alice'))),
      JSON.stringify(await agents('alice')),
      world.log.join('\n'),
      consoleLines.join('\n'),
      dumpDatabase(),
      readAllFiles(world.dataDir),
    ].join('\n');
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(everything).not.toContain('MARKER');
    // It went out on the runner's stream, once.
    expect(JSON.stringify(runner.events).split(code.ciphertext)).toHaveLength(2);
  });

  it('can be sent again after a bad one, once the runner asks again with a fresh key', async () => {
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const login = await waitingForCode(runner);
    const first = await world.api<{ trigger: string }>('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: encrypted() });
    expect(first.status).toBe(202);
    await world.answer('alice', first.body.trigger, false, 'The code could not be decrypted. Paste it again.');
    expect((await world.api('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: encrypted() })).status).toBe(409);
    const fresh = publicJwk();
    await step(login, { step: 'need-code', publicKey: fresh });
    await waitFor(() => (loginEvents(events).filter((e) => e.step === 'need-code').length === 2 ? true : undefined));
    expect(loginEvents(events).at(-1)).toEqual({ login, agent: 'claude', step: 'need-code', publicKey: fresh });
    expect((await agents('alice')).login?.step).toEqual({ step: 'need-code', publicKey: fresh });
    // The link stays with the latest step, for a page that did not see the `link` event.
    expect((await agents('alice')).login?.link).toEqual({ step: 'link', url: 'https://claude.ai/oauth/authorize?x=1', userCode: null });
    expect((await world.api('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: encrypted() })).status).toBe(202);
  });

  it('is checked for size and shape, with errors that repeat none of it', async () => {
    const runner = await world.runner('alice');
    const login = await waitingForCode(runner);
    const send = (body: unknown) => world.api('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body });
    const good = encrypted('SHAPE');
    // 2 KB of ciphertext is allowed; one byte more is not.
    const atLimit = { ...good, ciphertext: randomBytes(2048).toString('base64url') };
    const overLimit = { ...good, ciphertext: randomBytes(2049).toString('base64url') };
    const cases: [unknown, number, string][] = [
      [overLimit, 413, 'code_too_large'],
      [{ ...good, ciphertext: 'A'.repeat(5000) }, 413, 'code_too_large'],
      [{ ...good, iv: Buffer.from('SHAPE-iv-too-long!!').toString('base64url') }, 400, 'invalid_code'],
      [{ ...good, ciphertext: 'SHAPE+not/base64url' }, 400, 'invalid_code'],
      [{ ...good, ciphertext: 'U0hBUEU' }, 400, 'invalid_code'],
      [{ ...good, ephemeralKey: { ...good.ephemeralKey, d: 'SHAPEprivate' } }, 400, 'invalid_code'],
      [{ ...good, ephemeralKey: { ...good.ephemeralKey, crv: 'P-521' } }, 400, 'invalid_code'],
      [{ ...good, ephemeralKey: 'SHAPE' }, 400, 'invalid_code'],
      [{ ...good, plaintext: 'SHAPE-the-code-itself' }, 400, 'invalid_code'],
      [['SHAPE'], 400, 'invalid_code'],
      ['{"ephemeralKey": SHAPE', 400, 'invalid_json'],
    ];
    for (const [body, status, code] of cases) {
      const res = await send(body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(status);
      expect(res.body).toMatchObject({ error: { code } });
      expect(res.text).not.toMatch(/SHAPE|U0hBUE/);
    }
    expect(triggers(runner).filter((t) => t.type === 'login-code')).toEqual([]);
    expect((await send(atLimit)).status).toBe(202);
    expect(checkEncryptedCode(atLimit)).toMatchObject({ ok: true });
  });

  it('is refused for a sign-in that is not waiting for one, or does not exist', async () => {
    const runner = await world.runner('alice');
    const login = await startLogin(runner);
    const notYet = await world.api('POST', `/api/agents/logins/${login}/code`, { as: 'alice', body: encrypted() });
    expect(notYet.status).toBe(409);
    expect((await world.api('POST', '/api/agents/logins/lg_doesnotexist123/code', { as: 'alice', body: encrypted() })).status).toBe(404);
    expect((await world.api('POST', '/api/agents/logins/../code', { as: 'alice', body: encrypted() })).status).toBe(404);
  });
});

describe('ending a sign-in', () => {
  it('cancel sends login-cancel and ends it at once; nobody else can cancel it', async () => {
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const login = await startLogin(runner);
    expect((await world.api('POST', `/api/agents/logins/${login}/cancel`, { as: 'bob' })).status).toBe(404);
    expect((await world.api('POST', `/api/agents/logins/${login}/cancel`, { token: 'alice' })).status).toBe(403);
    expect(server().logins.current(idFor('alice'))?.id).toBe(login);
    const cancelled = await world.api<{ trigger: string }>('POST', `/api/agents/logins/${login}/cancel`, { as: 'alice' });
    expect(cancelled.status).toBe(202);
    expect(await nextTrigger(runner, 'login-cancel')).toEqual({ id: cancelled.body.trigger, type: 'login-cancel', login });
    expect((await events.waitFor((e) => e.event === 'login')).data).toEqual({ step: 'done', ok: false, message: 'The sign-in was cancelled.', messageSaid: { code: 'login.cancelled' }, login, agent: 'claude' });
    // The runner's own done after stopping the CLI is told the sign-in is over; cancelling again is fine.
    const late = await step(login, { step: 'done', ok: false, message: 'The sign-in was cancelled.' });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ error: { code: 'login_ended' } });
    expect((await world.api('POST', `/api/agents/logins/${login}/cancel`, { as: 'alice' })).status).toBe(200);
    expect(loginEvents(events)).toHaveLength(1);
    // A new one can start right away.
    await startLogin(runner);
  });

  it('ends when the runner goes away', async () => {
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const login = await startLogin(runner);
    runner.close();
    const done = await events.waitFor((e) => e.event === 'login');
    expect(done.data).toMatchObject({ step: 'done', ok: false, login, message: expect.stringMatching(/went offline/) });
    expect(server().logins.current(idFor('alice'))).toBeNull();
  });

  it('ends after the time limit when the runner never reports the end', async () => {
    expect(LOGIN_LIMIT_MS).toBe(10 * 60_000);
    await world.close();
    world = await createWorld({ loginLimitMs: 150, loginGraceMs: 50 });
    world.addUser('alice');
    const runner = await world.runner('alice');
    const events = await world.shell('alice');
    const login = await startLogin(runner);
    const done = await events.waitFor((e) => e.event === 'login', 2000);
    expect(done.data).toMatchObject({ step: 'done', ok: false, login, message: expect.stringMatching(/took longer/) });
    expect(await nextTrigger(runner, 'login-cancel')).toMatchObject({ login });
  });

  it('is logged when it starts and ends, with nothing of its content', async () => {
    const runner = await world.runner('alice');
    const login = await startLogin(runner);
    await step(login, { step: 'link', url: 'https://claude.ai/oauth/authorize?state=SECRETSTATE', userCode: 'USERCODE42' });
    const key = publicJwk();
    await step(login, { step: 'need-code', publicKey: key });
    await step(login, { step: 'done', ok: false, message: 'The CLI said: PRIVATE OUTPUT' });
    expect(world.log).toEqual([`sign-in ${login}: started by @alice for claude`, `sign-in ${login}: ended, not signed in`]);
    expect(world.log.join('\n')).not.toMatch(/SECRETSTATE|USERCODE42|PRIVATE OUTPUT|claude\.ai/);
    expect(world.log.join('\n')).not.toContain(key.x);
  });
});

describe('in local mode', () => {
  it('none of this exists', async () => {
    const { createHub } = await import('../src/hub.ts');
    const { serverConfig } = await import('./helpers.ts');
    const local = createHub({ ...serverConfig(world.dataDir), mode: 'local', workspaces: { local: world.dataDir } });
    for (const [method, path] of [
      ['GET', '/api/agents'],
      ['POST', '/api/agents/claude/login'],
      ['GET', '/api/chat'],
      ['POST', '/api/chat/messages'],
    ] as const) {
      const res = await local.shellApp.request(`http://localhost:4400${path}`, { method, headers: { origin: 'http://localhost:4400' } });
      expect(res.status, path).toBe(404);
    }
    await local.close();
  });
});

function dumpDatabase(): string {
  const db = server().db;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  return JSON.stringify(tables.map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()));
}

function readAllFiles(dir: string): string {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(fs.readFileSync(path.join(entry.parentPath, entry.name)).toString('latin1'));
  }
  return out.join('\n');
}
