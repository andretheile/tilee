// Guided sign-in end to end: mock hub, runner, fake CLIs in a real
// pseudo-terminal, and the page's encryption in Web Crypto.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inTerminal } from '../src/login.ts';
import { agentWorkspace, agyLoginFile, call, copilotLoginFile, fakeState, grokLoginFile, pageEncrypt, readPid, setControl, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, isAlive, memoryLogger, until } from './helpers.ts';
import { MockHub, type LoginRecord, type LoginStep } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function setup(opts: Parameters<typeof startAgentRunner>[4] = {}) {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  const { runner, log } = await startAgentRunner(ws, hub, token, cleanups, opts);
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents, 10_000, 'runner online with an agents report');
  const cookie = hub.createSession('ann');
  return { hub, ws, runner, log, user, cookie, token };
}

async function startLogin(s: Awaited<ReturnType<typeof setup>>, agent: string): Promise<LoginRecord> {
  const res = await call(s.hub, s.cookie, 'POST', `/api/agents/${agent}/login`);
  expect(res.status).toBe(202);
  return s.user.logins.get(res.json.login)!;
}

const stepOf = <K extends LoginStep['step']>(login: LoginRecord, kind: K) => login.steps.find((st) => st.step === kind) as Extract<LoginStep, { step: K }> | undefined;
const done = (login: LoginRecord) => stepOf(login, 'done');
/** The runner's answer to a trigger, once the hub has it: it comes by a request of its own, after or before the steps. */
const answerTo = (s: Awaited<ReturnType<typeof setup>>, trigger: string) => s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === trigger), 10_000, `the answer to trigger ${trigger}`);

describe('guided sign-in', () => {
  it('Claude Code: shows the link, takes the pasted code encrypted for a one-time key, and reports the new login', async () => {
    const s = await setup();
    const CODE = 'ZmFrZS1hdXRoLWNvZGUtOTk5#fake-state-123';
    setControl(s.ws.home, { code: CODE });
    expect(s.user.agents!.claude!.signedIn).toBe(false);

    const login = await startLogin(s, 'claude');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    const link = stepOf(login, 'link')!;
    expect(link.userCode).toBeNull();
    expect(new URL(link.url).hostname).toBe('claude.com');
    expect(link.url).toContain('/cai/oauth/authorize?');
    expect(link.url).toContain('state=FAKEstate'); // the whole link, although it arrived in two pieces
    expect(login.steps.map((st) => st.step)).toEqual(['link', 'need-code']);

    const encrypted = await pageEncrypt(need.publicKey, login.id, CODE);
    const res = await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, encrypted);
    expect(res.status).toBe(202);
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end).toEqual({ step: 'done', ok: true, message: 'Signed in to Claude Code.' });
    await s.hub.waitFor(() => s.user.agents?.claude?.signedIn === true, 10_000, 'a fresh agents report');
    expect(s.user.agents!.claude).toEqual({ installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: '2030-01-01T00:00:00.000Z', detail: '', internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] });

    // The hub kept no part of the code; the runner logged the start and the end only.
    const relayed = await answerTo(s, res.json.trigger);
    expect(relayed.ok).toBe(true);
    expect(JSON.stringify(s.user.outcomes)).not.toContain(encrypted.ciphertext);
    const loginLines = s.log.events.filter((e) => e.event.startsWith('login.'));
    expect(loginLines.map((e) => e.event)).toEqual(['login.start', 'login.end']);
    expect(loginLines[1]!.fields).toEqual({ login: login.id, agent: 'claude', ok: true, reason: 'signed-in' });
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 3000, 'the CLI to exit');
  });

  it('Codex: shows the link and the user code, and finishes when the vendor side is done', async () => {
    const s = await setup();
    setControl(s.ws.home, { userCode: 'QX7P-4KD9M' });
    const login = await startLogin(s, 'codex');
    const link = await s.hub.waitFor(() => stepOf(login, 'link'), 10_000, 'link');
    expect(link).toEqual({ step: 'link', url: 'https://auth.openai.com/codex/device', userCode: 'QX7P-4KD9M' });
    expect(stepOf(login, 'need-code')).toBeUndefined();

    // A code sent anyway is refused: a device-code sign-in takes nothing back.
    const stray = await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt({ kty: 'EC', crv: 'P-256', x: 'zXqTqEjcoAaC1nuuYOjoYam8i0Aujz8xvIyZkk114aE', y: 'ZRtS1UX7_c9U1622zrH66WBu4uNclR2QIOzSYYLt3TE' }, login.id, 'x'));
    expect(stray.status).toBe(409);

    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), ''); // the user entered the code on OpenAI's site
    expect(await s.hub.waitFor(() => done(login), 10_000, 'done')).toEqual({ step: 'done', ok: true, message: 'Signed in to Codex.' });
    await s.hub.waitFor(() => s.user.agents?.codex?.signedIn === true, 10_000, 'report');
    expect(s.user.agents!.codex!.method).toBe('subscription');
  });

  // One test per CLI: each has a hub and a runner of its own, and its own time limit.
  for (const agent of ['claude', 'codex'] as const) {
    it(`a link to a host that is not on the allow-list is never shown, and the CLI is stopped (${agent})`, async () => {
      const s = await setup();
      setControl(s.ws.home, { login: 'evil-host' });
      const login = await startLogin(s, agent);
      const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
      expect(end.ok).toBe(false);
      expect(end.message).toContain('not one of its vendor');
      expect(end.message).toContain(inTerminal(agent).text);
      expect(login.steps.map((st) => st.step)).toEqual(['done']);
      expect(JSON.stringify(s.user.events)).not.toContain('evil.example');
      const pid = readPid(s.ws.home, 'login.pid')!;
      await until(() => !isAlive(pid), 5000, 'the CLI to be stopped');
    });
  }

  it('ends by itself at the time limit and stops the CLI', async () => {
    const s = await setup({ timings: { login: { limitMs: 1500, linkWaitMs: 10_000, exitWaitMs: 1000, graceMs: 300 } } });
    setControl(s.ws.home, { login: 'normal' });
    // Shows a link, then waits for a code that never comes. The limit is one timer from the start,
    // whatever the CLI got to; on a busy machine the CLI may not even have asked for the code within
    // 1.5 s. So the test waits for the end, not for a step that only a fast machine reaches in time.
    const login = await startLogin(s, 'claude');
    const end = await s.hub.waitFor(() => done(login), 30_000, 'done');
    expect(end).toEqual({ step: 'done', ok: false, message: 'The sign-in took longer than 2 seconds and was stopped.' });
    expect(s.log.events.find((e) => e.event === 'login.end')!.fields.reason).toBe('time-limit');
    // Whatever it got to, the CLI is stopped (it writes its pid first thing, if it started at all).
    const pid = readPid(s.ws.home, 'login.pid');
    if (pid !== null) await until(() => !isAlive(pid), 10_000, 'the CLI to be stopped');
  });

  it('a CLI that shows no link ends the sign-in with the message to sign in from a terminal, as its user', async () => {
    const s = await setup({ timings: { login: { limitMs: 20_000, linkWaitMs: 1000, exitWaitMs: 1000, graceMs: 300 } } });
    setControl(s.ws.home, { login: 'no-link' });
    const login = await startLogin(s, 'claude');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end.ok).toBe(false);
    expect(end.message).toBe("Claude Code did not show a sign-in link. Sign in from a terminal in the workspace instead, as the user claude, with the CLI's own sign-in; Settings, Agent sign-in says at its foot how to open one.");
  });

  it('can be cancelled from the page', async () => {
    const s = await setup();
    const login = await startLogin(s, 'codex');
    await s.hub.waitFor(() => stepOf(login, 'link'), 10_000, 'link');
    const pid = readPid(s.ws.home, 'login.pid')!;
    expect(isAlive(pid)).toBe(true);
    const res = await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/cancel`);
    expect(res.status).toBe(202);
    expect(await s.hub.waitFor(() => done(login), 10_000, 'done')).toEqual({ step: 'done', ok: false, message: 'The sign-in was cancelled.' });
    await until(() => !isAlive(pid), 5000, 'the CLI to be stopped');
    // A new sign-in may start once this one has ended; it is cancelled too, so that its CLI does not
    // outlive the test.
    const next = await startLogin(s, 'codex');
    await s.hub.waitFor(() => stepOf(next, 'link'), 10_000, 'the new sign-in\'s link');
    const nextPid = readPid(s.ws.home, 'login.pid')!;
    expect((await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${next.id}/cancel`)).status).toBe(202);
    await s.hub.waitFor(() => done(next), 10_000, 'the new sign-in cancelled');
    await until(() => !isAlive(nextPid), 5000, 'its CLI to be stopped');
  });

  it('a wrong, tampered or replayed code is refused; each key is used once; three failures end it', async () => {
    const s = await setup();
    const CODE = 'right-code#state';
    setControl(s.ws.home, { code: CODE });
    const login = await startLogin(s, 'claude');
    const first = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    const needCodes = () => login.steps.filter((st) => st.step === 'need-code') as Array<Extract<LoginStep, { step: 'need-code' }>>;

    // Tampered: one bit of the ciphertext flipped.
    const good = await pageEncrypt(first.publicKey, login.id, CODE);
    const bytes = Buffer.from(good.ciphertext, 'base64url');
    bytes[0] = bytes[0]! ^ 1;
    const tampered = await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, { ...good, ciphertext: bytes.toString('base64url') });
    expect(tampered.status).toBe(202);
    await s.hub.waitFor(() => needCodes().length === 2, 10_000, 'a new key after the failure');
    // The new key and the trigger's answer reach the hub by two requests, in either order.
    expect(await answerTo(s, tampered.json.trigger)).toMatchObject({ ok: false, message: 'The code could not be decrypted. Paste it again.' });
    expect(needCodes()[1]!.publicKey).not.toEqual(first.publicKey);

    // Replayed: the untampered code for the first key does not open the second.
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, good);
    await s.hub.waitFor(() => needCodes().length === 3, 10_000, 'a third key');

    // Encrypted for another login id (the id is the additional data).
    const other = await pageEncrypt(needCodes()[2]!.publicKey, 'lg_someone_else', CODE);
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, other);
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end).toEqual({ step: 'done', ok: false, message: 'The code could not be decrypted. The sign-in was stopped after 3 attempts; start it again.' });
    expect(s.user.agents!.claude!.signedIn).toBe(false);
    expect(s.log.events.find((e) => e.event === 'login.end')!.fields.reason).toBe('code-unreadable');
  });

  it('the CLI rejecting the code ends the sign-in without a login', async () => {
    const s = await setup();
    setControl(s.ws.home, { code: 'the-right-one' });
    const login = await startLogin(s, 'claude');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, 'a-wrong-one'));
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end).toEqual({ step: 'done', ok: false, message: 'The sign-in did not finish: Claude Code exited with code 1.' });
  });

  it('a code with control characters is never typed into the CLI', async () => {
    const s = await setup();
    setControl(s.ws.home, { code: 'abc' });
    const login = await startLogin(s, 'claude');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, 'abc\r\x1b[2J'));
    await s.hub.waitFor(() => login.steps.filter((st) => st.step === 'need-code').length === 2, 10_000, 'asked again');
    expect(done(login)).toBeUndefined();
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/cancel`);
  });

  it('OpenCode: no guided sign-in until it is confirmed; the message points to a terminal', async () => {
    const s = await setup();
    const login = await startLogin(s, 'opencode');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end).toEqual({ step: 'done', ok: false, message: `The guided sign-in for OpenCode is not confirmed yet. ${inTerminal('opencode').text}` });
    expect(login.steps).toHaveLength(1);
    expect(fs.existsSync(path.join(fakeState(s.ws.home), 'login.pid'))).toBe(false); // no CLI was started
  });

  it('the hub refuses a token, a second sign-in at once, and more than 5 starts in 10 minutes', async () => {
    const s = await setup();
    const byToken = await fetch(`${s.hub.url}/api/agents/claude/login`, { method: 'POST', headers: { authorization: `Bearer ${s.token}` } });
    expect(byToken.status).toBe(403);
    const login = await startLogin(s, 'codex');
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/claude/login')).json.error.code).toBe('login_in_progress');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/cancel`);
    await s.hub.waitFor(() => done(login), 10_000, 'cancelled');
    for (let i = 0; i < 4; i++) {
      const l = await startLogin(s, 'opencode');
      await s.hub.waitFor(() => done(l), 10_000, 'done');
    }
    expect((await call(s.hub, s.cookie, 'POST', '/api/agents/opencode/login')).status).toBe(429);
  });

  it('a sign-in code never appears in the runner log, the trigger results or the hub events', async () => {
    const log = memoryLogger();
    const s = await setup({ log });
    const CODE = 'SECRET-c0de-7a1f9e2b#state-5d8c';
    setControl(s.ws.home, { code: CODE, userCode: 'USRC-0D3XY' });

    // A wrong code first (the failure path), then the right one, then Codex's user code.
    const login = await startLogin(s, 'claude');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, `${CODE}x`.replace('SECRET', 'WRONG')));
    await s.hub.waitFor(() => done(login), 10_000, 'done');
    const login2 = await startLogin(s, 'claude');
    const need2 = await s.hub.waitFor(() => stepOf(login2, 'need-code'), 10_000, 'need-code');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login2.id}/code`, await pageEncrypt(need2.publicKey, login2.id, CODE));
    expect(await s.hub.waitFor(() => done(login2), 10_000, 'done')).toMatchObject({ ok: true });
    const login3 = await startLogin(s, 'codex');
    await s.hub.waitFor(() => stepOf(login3, 'link'), 10_000, 'link');
    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), '');
    await s.hub.waitFor(() => done(login3), 10_000, 'done');
    await s.hub.waitFor(() => s.user.agents?.codex?.signedIn, 10_000, 'report');

    const everything = [...log.lines, JSON.stringify(s.user.outcomes), JSON.stringify(s.user.events.filter((e) => e.type !== 'login' || e.data.step !== 'link'))].join('\n');
    for (const secret of [CODE, 'SECRET-c0de', 'c0de-7a1f9e2b', 'WRONG-c0de', 'USRC-0D3XY', 'FAKEchallenge', 'fake-user@example.invalid', 'Fake Org']) {
      expect(everything).not.toContain(secret);
    }
    // Nothing the CLI printed made it into a log line either.
    expect(log.lines.join('\n')).not.toMatch(/Paste code|Login successful|Logged in as|oauth|one-time code/i);
    expect(log.lines.length).toBeGreaterThan(5);
  });
});

describe('guided sign-in of the Antigravity CLI, with the stand-in agy', () => {
  const starts = (home: string) => {
    try {
      return fs.readFileSync(path.join(fakeState(home), 'agy-starts.log'), 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };

  it('shows the Google link, takes the code, ends the CLI itself after "Logged in as", confirms with agy models, and reports the login', async () => {
    const s = await setup();
    setControl(s.ws.home, { code: 'agy-code-4/0AfakeCode' });
    expect(s.user.agents!.antigravity!).toMatchObject({ signedIn: false, detail: 'Not signed in.' });
    const login = await startLogin(s, 'antigravity');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    const link = stepOf(login, 'link')!;
    expect(link.userCode).toBeNull();
    const url = new URL(link.url);
    expect([url.hostname, url.pathname, url.searchParams.get('redirect_uri')]).toEqual(['accounts.google.com', '/o/oauth2/auth', 'https://antigravity.google/oauth-callback']);
    expect(link.url).toContain('state=FAKEstate'); // the whole link
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, 'agy-code-4/0AfakeCode'));
    expect(await s.hub.waitFor(() => done(login), 15_000, 'done')).toEqual({ step: 'done', ok: true, message: 'Signed in to Antigravity CLI.' });
    // The stand-in, like the real program, does not end by itself: the runner ended it.
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 5000, 'the CLI to be ended');
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === true, 10_000, 'a fresh agents report');
    expect(s.user.agents!.antigravity).toMatchObject({ installed: true, version: '1.5.17', signedIn: true, method: 'subscription', detail: '' });
    // Every start of agy had the file storage; the sign-in also had an SSH variable; agy models ran once.
    const lines = starts(s.ws.home);
    expect(lines.every((l) => l.includes('storage=file')), lines.join('\n')).toBe(true);
    expect(lines.filter((l) => l.startsWith('acp-login'))).toEqual(['acp-login storage=file ssh=yes']);
    expect(lines.filter((l) => l.startsWith('models'))).toHaveLength(1);
    expect(fs.statSync(agyLoginFile(s.ws.home)).mode & 0o777).toBe(0o600);
    // Nothing the program printed beyond the link: not the account, not its lines.
    const everything = JSON.stringify([login.steps, s.user.events, s.user.outcomes, s.log.events]);
    for (const text of ['fake-user@example.invalid', 'Logged in as', 'Open this link', 'paste the authorization code', 'agy-code-4']) expect(everything).not.toContain(text);
    expect(s.log.events.filter((e) => e.event.startsWith('login.')).map((e) => e.event)).toEqual(['login.start', 'login.end']);

    // Sign-out: the file goes, through the same program.
    const out = await call(s.hub, s.cookie, 'POST', '/api/agents/antigravity/logout');
    expect(out.status, JSON.stringify(out.json)).toBeLessThan(300);
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === false, 15_000, 'signed out');
    expect(fs.existsSync(agyLoginFile(s.ws.home))).toBe(false);
  });

  it('one code per link: a refused code ends the sign-in at once, ends the CLI, and says to start again', async () => {
    const s = await setup();
    setControl(s.ws.home, { code: 'the-right-one' });
    const login = await startLogin(s, 'antigravity');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    const sent = Date.now();
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, 'a-made-up-code'));
    expect(await s.hub.waitFor(() => done(login), 10_000, 'done')).toEqual({ step: 'done', ok: false, message: 'Antigravity CLI did not accept the code. Each sign-in link takes one code: start the sign-in again.' });
    expect(Date.now() - sent).toBeLessThan(8000); // not the time limit
    expect(s.log.events.find((e) => e.event === 'login.end')!.fields.reason).toBe('code-refused');
    expect(login.steps.map((st) => st.step)).toEqual(['link', 'need-code', 'done']);
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 5000, 'the CLI to be ended');
    expect(JSON.stringify([login.steps, s.log.events])).not.toContain('token exchange failed');
    expect(s.user.agents!.antigravity!.signedIn).toBe(false);
  });

  it('a link to another host is not shown; another path or return address ends the sign-in at the code prompt, without a link', async () => {
    for (const [scenario, reason] of [['evil-host', 'host-not-allowed'], ['wrong-path', 'no-link'], ['wrong-redirect', 'no-link']] as const) {
      const s = await setup();
      setControl(s.ws.home, { login: scenario });
      const login = await startLogin(s, 'antigravity');
      const end = await s.hub.waitFor(() => done(login), 10_000, `done (${scenario})`);
      expect(end.ok, scenario).toBe(false);
      expect(end.message, scenario).toContain(inTerminal('antigravity').text);
      expect(login.steps.map((st) => st.step), scenario).toEqual(['done']);
      expect(s.log.events.find((e) => e.event === 'login.end')!.fields.reason, scenario).toBe(reason);
      expect(JSON.stringify(s.user.events), scenario).not.toContain('evil.example');
      const pid = readPid(s.ws.home, 'login.pid')!;
      await until(() => !isAlive(pid), 5000, `the CLI to be stopped (${scenario})`);
    }
  });

  it('"Logged in as" without a working agy models is not reported as a sign-in', async () => {
    const s = await setup();
    setControl(s.ws.home, { code: 'c0de', models: 'fail' });
    const login = await startLogin(s, 'antigravity');
    const need = await s.hub.waitFor(() => stepOf(login, 'need-code'), 10_000, 'need-code');
    await call(s.hub, s.cookie, 'POST', `/api/agents/logins/${login.id}/code`, await pageEncrypt(need.publicKey, login.id, 'c0de'));
    expect(await s.hub.waitFor(() => done(login), 15_000, 'done')).toEqual({ step: 'done', ok: false, message: 'Antigravity CLI said the sign-in worked, but it could not be confirmed. Start the sign-in again.' });
  });

  it('ends at the time limit and ends the CLI', async () => {
    const s = await setup({ timings: { login: { limitMs: 1500, linkWaitMs: 10_000, exitWaitMs: 1000, graceMs: 300 } } });
    const login = await startLogin(s, 'antigravity');
    expect(await s.hub.waitFor(() => done(login), 30_000, 'done')).toEqual({ step: 'done', ok: false, message: 'The sign-in took longer than 2 seconds and was stopped.' });
    const pid = readPid(s.ws.home, 'login.pid');
    if (pid !== null) await until(() => !isAlive(pid), 10_000, 'the CLI to be stopped');
  });

  it('a login made by hand (scripts/ws) is found the same way; one without a refresh token is not a login', async () => {
    const s = await setup();
    signIn(s.ws.home, 'agy');
    const report = async () => {
      // Any sign-in that ends is followed by a fresh agents report; OpenCode's ends at once.
      const login = await startLogin(s, 'opencode');
      await s.hub.waitFor(() => done(login), 10_000, 'done');
    };
    await report();
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === true, 10_000, 'signed in by the file');
    fs.writeFileSync(agyLoginFile(s.ws.home), JSON.stringify({ auth_method: 'consumer', token: { access_token: 'x', token_type: 'Bearer', expiry: 'y' } }));
    await report();
    await s.hub.waitFor(() => s.user.agents?.antigravity?.signedIn === false, 10_000, 'signed out by the file');
  });
});

describe('guided sign-in of Grok Build, with the stand-in grok', () => {
  // The stand-in's link, as the real program's: it returns to Cursor's page for a program's sign-in.
  const GROK_LINK = 'https://cursor.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3DSTAND-IN-challenge%26uuid%3DSTAND-IN-uuid%26mode%3Dlogin%26redirectTarget%3Dcli&force_login=true';
  const menuChoices = (home: string) => fs.readFileSync(path.join(fakeState(home), 'grok-menu.log'), 'utf8').trim().split('\n');
  const answered = (s: Awaited<ReturnType<typeof setup>>) => s.log.events.filter((e) => e.event === 'login.answered').map((e) => e.fields.question);

  it('chooses Grok on the menu, shows the cursor.com link at once without a code, finishes when the program does, and reports the login; sign-out removes the file', async () => {
    const s = await setup();
    expect(s.user.agents!.grok!).toMatchObject({ installed: true, signedIn: false });
    const login = await startLogin(s, 'grok');
    const link = await s.hub.waitFor(() => stepOf(login, 'link'), 10_000, 'link');
    expect(link).toEqual({ step: 'link', url: GROK_LINK, userCode: null });
    // Cursor's row was preselected: Down once, then Enter once on Grok's row.
    expect(menuChoices(s.ws.home)).toEqual(['Sign in with Grok']);
    expect(answered(s)).toEqual([0, 1]);
    expect(stepOf(login, 'need-code')).toBeUndefined();
    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), ''); // the person approved the sign-in on the vendor's site
    expect(await s.hub.waitFor(() => done(login), 10_000, 'done')).toEqual({ step: 'done', ok: true, message: 'Signed in to Grok Build.' });
    expect(login.steps.map((st) => st.step)).toEqual(['link', 'done']);
    await s.hub.waitFor(() => s.user.agents?.grok?.signedIn === true, 10_000, 'a fresh agents report');
    expect(s.user.agents!.grok!.method).toBe('subscription');
    expect(fs.statSync(grokLoginFile(s.ws.home)).mode & 0o777).toBe(0o600);
    const everything = JSON.stringify([login.steps, s.user.events, s.user.outcomes, s.log.events]);
    for (const text of ['STAND-IN-not-a-real-token', 'cursor.com/loginDeepControl', 'Choose a sign-in method']) expect(everything).not.toContain(text);
    const out = await call(s.hub, s.cookie, 'POST', '/api/agents/grok/logout');
    expect(out.status, JSON.stringify(out.json)).toBeLessThan(300);
    await s.hub.waitFor(() => s.user.agents?.grok?.signedIn === false, 15_000, 'signed out');
    expect(fs.existsSync(grokLoginFile(s.ws.home))).toBe(false);
  });

  it('when the program preselects Grok\'s row (the one used last), only Enter is typed', async () => {
    const s = await setup();
    setControl(s.ws.home, { grokRow: 'grok' });
    const login = await startLogin(s, 'grok');
    const link = await s.hub.waitFor(() => stepOf(login, 'link'), 10_000, 'link');
    expect(link).toEqual({ step: 'link', url: GROK_LINK, userCode: null });
    expect(menuChoices(s.ws.home)).toEqual(['Sign in with Grok']);
    expect(answered(s)).toEqual([1]);
    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), '');
    expect((await s.hub.waitFor(() => done(login), 10_000, 'done')).ok).toBe(true);
    expect(answered(s)).toEqual([1]);
  });

  it('Cursor\'s own sign-in page (the program without its menu) is never shown', async () => {
    const s = await setup({ timings: { login: { limitMs: 20_000, linkWaitMs: 1000, exitWaitMs: 1000, graceMs: 300 } } });
    setControl(s.ws.home, { login: 'no-chooser' });
    const login = await startLogin(s, 'grok');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end.ok).toBe(false);
    expect(login.steps.map((st) => st.step)).toEqual(['done']);
    expect(JSON.stringify([s.user.events, s.log.events])).not.toContain('loginDeepControl');
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 5000, 'the CLI to be stopped');
  });

  it('a link to another host is never shown, and the CLI is stopped', async () => {
    const s = await setup();
    setControl(s.ws.home, { login: 'evil-host' });
    const login = await startLogin(s, 'grok');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end.ok).toBe(false);
    expect(end.message).toContain(inTerminal('grok').text);
    expect(login.steps.map((st) => st.step)).toEqual(['done']);
    expect(JSON.stringify(s.user.events)).not.toContain('evil.example');
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 5000, 'the CLI to be stopped');
  });

  it('a sign-in the CLI gives up on ends without a login', async () => {
    const s = await setup();
    setControl(s.ws.home, { login: 'fail' });
    const login = await startLogin(s, 'grok');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end.ok).toBe(false);
    expect(fs.existsSync(grokLoginFile(s.ws.home))).toBe(false);
  });
});

describe('guided sign-in of GitHub Copilot CLI, with the stand-in copilot', () => {
  it('shows GitHub\'s device page and the code, answers the plaintext question yes once, and reports the login; sign-out removes the file', async () => {
    const s = await setup();
    setControl(s.ws.home, { userCode: 'AB12-CD34' });
    expect(s.user.agents!.copilot!).toMatchObject({ installed: true, version: '1.0.116', signedIn: false, detail: 'Not signed in.' });
    const login = await startLogin(s, 'copilot');
    const link = await s.hub.waitFor(() => stepOf(login, 'link'), 10_000, 'link');
    expect(link).toEqual({ step: 'link', url: 'https://github.com/login/device', userCode: 'AB12-CD34' });
    expect(stepOf(login, 'need-code')).toBeUndefined();
    fs.writeFileSync(path.join(fakeState(s.ws.home), 'approved'), ''); // the user entered the code at GitHub
    expect(await s.hub.waitFor(() => done(login), 10_000, 'done')).toEqual({ step: 'done', ok: true, message: 'Signed in to GitHub Copilot CLI.' });
    await s.hub.waitFor(() => s.user.agents?.copilot?.signedIn === true, 10_000, 'a fresh agents report');
    expect(fs.statSync(copilotLoginFile(s.ws.home)).mode & 0o777).toBe(0o600);
    // The question was answered once, and logged without anything of the screen.
    expect(s.log.events.filter((e) => e.event === 'login.answered')).toHaveLength(1);
    const everything = JSON.stringify([login.steps, s.user.events, s.user.outcomes, s.log.events]);
    for (const text of ['fake-user', 'STAND-IN-not-a-real-token', 'Store token in plaintext', 'Signed in successfully']) expect(everything).not.toContain(text);
    const out = await call(s.hub, s.cookie, 'POST', '/api/agents/copilot/logout');
    expect(out.status, JSON.stringify(out.json)).toBeLessThan(300);
    await s.hub.waitFor(() => s.user.agents?.copilot?.signedIn === false, 15_000, 'signed out');
    expect(fs.existsSync(copilotLoginFile(s.ws.home))).toBe(false);
  });

  it('a link to another host is never shown, and the CLI is stopped', async () => {
    const s = await setup();
    setControl(s.ws.home, { login: 'evil-host' });
    const login = await startLogin(s, 'copilot');
    const end = await s.hub.waitFor(() => done(login), 10_000, 'done');
    expect(end.ok).toBe(false);
    expect(login.steps.map((st) => st.step)).toEqual(['done']);
    expect(JSON.stringify(s.user.events)).not.toContain('evil.example');
    const pid = readPid(s.ws.home, 'login.pid')!;
    await until(() => !isAlive(pid), 5000, 'the CLI to be stopped');
  });
});
