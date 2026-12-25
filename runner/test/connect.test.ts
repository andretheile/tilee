// Connecting a service: the worked example in workspace-template/examples/connect end to end,
// against a stand-in for its made-up OAuth service, and the rules of a connect script: https links
// only, the pasted line encrypted for a one-time key, three bad codes, cancel, the time limit, and
// secrets applied only after a successful end.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectSession } from '../src/connect.ts';
import { NO_DATABASE, type Database } from '../src/db.ts';
import { readConnect } from '../src/manifest.ts';
import { SecretStore } from '../src/secrets.ts';
import type { RunnerTimings } from '../src/runner.ts';
import { agentWorkspace, call, pageEncrypt, pageEncryptSecret, secretsFile, startAgentRunner } from './agents-helpers.ts';
import { MANY_PROCESSES_MS, TEMPLATE_DIR, cleanupTmp, commitAll, isAlive, memoryLogger, tmpDir, until, write } from './helpers.ts';
import { MockHub, type ConnectRecord, type ConnectStep, type MockHubOptions } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const CLIENT_ID = `cid-${randomBytes(8).toString('hex')}`;
const CLIENT_SECRET = `csec-${randomBytes(16).toString('hex')}`;

/** A stand-in for Example Fitness: the token endpoint and the activities. */
async function fakeService() {
  const state = { code: `code-${randomBytes(6).toString('hex')}`, refresh: '', access: '', issued: [] as string[], calls: [] as string[] };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    state.calls.push(`${req.method} ${url.pathname} ${form.get('grant_type') ?? ''}`);
    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET) return send(401, { error: 'invalid_client' });
      const grant = form.get('grant_type');
      if (grant === 'authorization_code' && form.get('code') !== state.code) return send(400, { error: 'invalid_grant' });
      if (grant === 'refresh_token' && form.get('refresh_token') !== state.refresh) return send(400, { error: 'invalid_grant' });
      if (grant !== 'authorization_code' && grant !== 'refresh_token') return send(400, { error: 'unsupported_grant_type' });
      state.refresh = `rt-${randomBytes(12).toString('hex')}`; // rotated on every use
      state.access = `at-${randomBytes(12).toString('hex')}`;
      state.issued.push(state.refresh, state.access);
      return send(200, { access_token: state.access, refresh_token: state.refresh, token_type: 'bearer', expires_in: 3600 });
    }
    if (url.pathname === '/v1/activities' && req.headers.authorization === `Bearer ${state.access}`) {
      return send(200, { activities: [{ date: '2026-11-24T07:00:00Z', minutes: 45, kind: 'run' }, { date: '2026-11-25', minutes: 30, kind: 'bike' }] });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state };
}

async function setup(prepare: (dir: string) => void, opts: { serviceUrl?: string; timings?: Partial<RunnerTimings>; hub?: MockHubOptions; database?: Database } = {}) {
  // This runner runs without separate users (one machine), so its secrets report says nothing of
  // protection; this hub takes it anyway (that only a protected report counts is tested in
  // separation.test.ts and in real containers).
  const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false, ...opts.hub });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
  fs.chmodSync(path.join(ws.dir, 'bin', 'board'), 0o755);
  prepare(ws.dir);
  commitAll(ws.dir, ws.env, 'Add the widgets');
  const log = memoryLogger();
  const scriptEnv = opts.serviceUrl ? { EXAMPLE_SERVICE_URL: opts.serviceUrl } : {};
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, { log, secrets: true, scriptEnv, timings: opts.timings, database: opts.database });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.secrets && user.snapshots.draft, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  return { hub, ws, runner, log, user, cookie, token };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function setSecret(s: Setup, name: string, value: string) {
  const res = await call(s.hub, s.cookie, 'PUT', `/api/secrets/${name}`, await pageEncryptSecret(s.user.secrets!.publicKey, name, value));
  expect(res.status).toBe(202);
  expect(await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 10_000, 'secret-set')).toMatchObject({ ok: true });
}

async function connect(s: Setup, widget: string): Promise<ConnectRecord> {
  const res = await call(s.hub, s.cookie, 'POST', `/api/widgets/${widget}/connect`);
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.user.connects.get(res.json.connect)!;
}

const stepOf = <K extends ConnectStep['step']>(c: ConnectRecord, kind: K, nth = 0) => c.steps.filter((st) => st.step === kind)[nth] as Extract<ConnectStep, { step: K }> | undefined;
const done = (s: Setup, c: ConnectRecord) => s.hub.waitFor(() => stepOf(c, 'done'), 15_000, 'done');
const stored = (s: Setup) => (fs.existsSync(secretsFile(s.ws.home)) ? JSON.parse(fs.readFileSync(secretsFile(s.ws.home), 'utf8')).secrets : {});

/** A widget with a connect script of a test's own. */
function connectWidget(dir: string, name: string, script: string, secrets: string[] = []) {
  write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, connect: { command: './connect.mjs', title: `Connect ${name}`, secrets } }));
  write(dir, `widgets/${name}/index.html`, `<p>${name}</p>`);
  write(dir, `widgets/${name}/connect.mjs`, `#!/usr/bin/env node\nimport fs from 'node:fs';\nimport readline from 'node:readline';\nconst say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');\nconst lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();\nfs.writeFileSync(process.env.HOME + '/connect.pid', String(process.pid));\n${script}`, 0o755);
}

describe('the worked example: examples/connect', () => {
  it('connects through the page, stores the refresh token, and its refresh script renews it and stores the data', { timeout: MANY_PROCESSES_MS }, async () => {
    const service = await fakeService();
    const t = await setup((dir) => {
      fs.mkdirSync(path.join(dir, 'widgets', 'training'), { recursive: true });
      for (const f of ['widget.json', 'connect.mjs', 'refresh.mjs']) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, 'examples', 'connect', f), path.join(dir, 'widgets', 'training', f));
        fs.chmodSync(path.join(dir, 'widgets', 'training', f), fs.statSync(path.join(TEMPLATE_DIR, 'examples', 'connect', f)).mode & 0o777);
      }
      write(dir, 'widgets/training/index.html', '<p>training</p>');
    }, { serviceUrl: service.url });

    // Before the client id and secret are set, the first refresh says what is missing; Connect says so too.
    await t.hub.waitFor(() => t.user.refresh?.training?.lastRun, 10_000, 'the first run');
    expect(t.user.refresh!.training).toMatchObject({ ok: false, message: expect.stringContaining('are not set'), missingSecrets: ['EXAMPLE_CLIENT_ID', 'EXAMPLE_CLIENT_SECRET', 'EXAMPLE_REFRESH_TOKEN'] });
    const early = await connect(t, 'training');
    expect(await done(t, early)).toEqual({ step: 'done', ok: false, message: 'Enter EXAMPLE_CLIENT_ID and EXAMPLE_CLIENT_SECRET in Settings, Keys and passwords first, then press Connect again.' });

    await setSecret(t, 'EXAMPLE_CLIENT_ID', CLIENT_ID);
    await setSecret(t, 'EXAMPLE_CLIENT_SECRET', CLIENT_SECRET);
    const c = await connect(t, 'training');
    const need = await t.hub.waitFor(() => stepOf(c, 'need-code'), 10_000, 'need-code');
    const link = stepOf(c, 'link')!;
    const authorize = new URL(link.url);
    expect(authorize.host).toBe('auth.example.com');
    expect(authorize.searchParams.get('client_id')).toBe(CLIENT_ID); // the flow needs it in the link
    expect(link.note).toContain('Sign in to Example Fitness');
    expect(need.label).toBe('The code Example Fitness shows');
    expect(t.user.events.filter((e) => e.type === 'connect').map((e) => e.data.step)).toContain('need-code');

    // The user pastes the address the service sent them to; the page encrypts it for this step's key.
    const back = `https://auth.example.com/oauth/show-code?code=${service.state.code}&state=${authorize.searchParams.get('state')}`;
    const sent = await call(t.hub, t.cookie, 'POST', `/api/connects/${c.id}/code`, await pageEncrypt(need.publicKey, c.id, back));
    expect(sent.status).toBe(202);
    expect(await done(t, c)).toEqual({ step: 'done', ok: true, message: 'Connected to Example Fitness. The tile fills at its next refresh.' });
    const firstToken = service.state.issued[0]!;
    expect(stored(t).EXAMPLE_REFRESH_TOKEN.value).toBe(firstToken);
    await t.hub.waitFor(() => t.user.secrets!.secrets.some((e) => e.name === 'EXAMPLE_REFRESH_TOKEN'), 5000, 'reported');

    // The refresh script: renews the token (the service rotates it) and stores the week.
    const result = await t.hub.sendTrigger('ann', { type: 'refresh', widget: 'training' }).outcome;
    expect(result).toMatchObject({ ok: true, message: '' });
    expect(t.user.data.get('training')!.data).toMatchObject({ days: [{ date: '2026-11-24', minutes: 45, kind: 'run' }, { date: '2026-11-25', minutes: 30, kind: 'bike' }] });
    expect(stored(t).EXAMPLE_REFRESH_TOKEN.value).toBe(service.state.refresh);
    expect(service.state.refresh).not.toBe(firstToken);

    // Nothing secret in the log, the events or the answers; the log names the link's host only.
    const everything = [t.log.lines.join('\n'), JSON.stringify(t.user.events), JSON.stringify(t.user.outcomes), JSON.stringify(t.user.refresh), JSON.stringify(t.user.secrets)].join('\n');
    for (const value of [CLIENT_SECRET, service.state.code, ...service.state.issued]) expect(everything).not.toContain(value);
    expect(t.log.lines.join('\n')).not.toContain(CLIENT_ID);
    expect(t.log.events.find((e) => e.event === 'connect.link')!.fields).toEqual({ connect: c.id, host: 'auth.example.com' });
    expect(t.log.events.filter((e) => e.event === 'connect.end').at(-1)!.fields).toMatchObject({ ok: true, reason: 'connected', secretsUpdated: 'EXAMPLE_REFRESH_TOKEN' });
  });
});

describe('connect scripts', () => {
  it('a link that is not https is never shown, and the script is stopped', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `say({ step: 'link', url: 'http://evil.example/authorize' }); setInterval(() => {}, 1000);`));
    const c = await connect(s, 'svc');
    expect(await done(s, c)).toEqual({ step: 'done', ok: false, message: 'The connect script showed a link that is not an https address, so it is not shown.' });
    expect(c.steps.map((st) => st.step)).toEqual(['done']);
    const pid = Number(fs.readFileSync(path.join(s.ws.home, 'connect.pid'), 'utf8'));
    await until(() => !isAlive(pid), 5000, 'the script to be stopped');
    expect(JSON.stringify(s.user.events)).not.toContain('evil.example');
  });

  it('a link with a user name or password in it is never shown either, as the hub too would refuse it', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `say({ step: 'link', url: 'https://me:pw@auth.example.com/authorize' }); setInterval(() => {}, 1000);`));
    const c = await connect(s, 'svc');
    expect(await done(s, c)).toMatchObject({ step: 'done', ok: false });
    expect(c.steps.map((st) => st.step)).toEqual(['done']);
    expect(JSON.stringify(s.user.events)).not.toContain('me:pw');
  });

  it('a link the hub refuses (403 link_not_allowed, then connect-cancel) stops the script cleanly, as a cancel and not a crash', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `say({ step: 'link', url: 'https://refused.example/authorize' }); setInterval(() => {}, 1000);`), { hub: { refuseConnectHosts: ['refused.example'] } });
    const c = await connect(s, 'svc');
    // The hub ends it with its own message.
    expect(await done(s, c)).toMatchObject({ step: 'done', ok: false, message: expect.stringContaining('not a plain https address') });
    const pid = Number(fs.readFileSync(path.join(s.ws.home, 'connect.pid'), 'utf8'));
    await until(() => !isAlive(pid), 5000, 'the script to be stopped');
    await until(() => s.log.events.some((e) => e.event === 'connect.end'), 5000, 'the end in the log');
    expect(s.log.events.find((e) => e.event === 'connect.end')!.fields).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(s.log.events.filter((e) => e.level === 'error')).toEqual([]);
  });

  it('three codes that cannot be read end it; each need-code step has a fresh key', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `say({ step: 'link', url: 'https://auth.example.com/a' }); say({ step: 'need-code', label: 'The code' }); const l = await lines.next(); say({ step: 'done', ok: true, message: 'got ' + l.value.length });`));
    const c = await connect(s, 'svc');
    const first = await s.hub.waitFor(() => stepOf(c, 'need-code'), 10_000, 'need-code');
    // Sealed for another connect id, a control character, and a replay for the old key.
    await call(s.hub, s.cookie, 'POST', `/api/connects/${c.id}/code`, await pageEncrypt(first.publicKey, 'cn_other', 'abc'));
    const second = await s.hub.waitFor(() => stepOf(c, 'need-code', 1), 10_000, 'a second key');
    expect(second.publicKey).not.toEqual(first.publicKey);
    expect(second.label).toBe('The code');
    await call(s.hub, s.cookie, 'POST', `/api/connects/${c.id}/code`, await pageEncrypt(second.publicKey, c.id, 'abc\ndef'));
    await s.hub.waitFor(() => stepOf(c, 'need-code', 2), 10_000, 'a third key');
    await call(s.hub, s.cookie, 'POST', `/api/connects/${c.id}/code`, await pageEncrypt(first.publicKey, c.id, 'abc'));
    expect(await done(s, c)).toEqual({ step: 'done', ok: false, message: 'The code could not be decrypted. The connection was stopped after 3 attempts; start it again.' });
    expect(s.log.events.find((e) => e.event === 'connect.end')!.fields.reason).toBe('code-unreadable');
  });

  it('can be cancelled, and ends by itself at the time limit; secrets it wrote are then not applied', async () => {
    const script = `fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'SVC_TOKEN=never-applied-1234567890\\n'); say({ step: 'link', url: 'https://auth.example.com/a' }); setInterval(() => {}, 1000);`;
    const s = await setup((dir) => connectWidget(dir, 'svc', script, ['SVC_TOKEN']), { timings: { connect: { limitMs: 2000, graceMs: 300 } } });
    const c = await connect(s, 'svc');
    await s.hub.waitFor(() => stepOf(c, 'link'), 10_000, 'link');
    const pid = Number(fs.readFileSync(path.join(s.ws.home, 'connect.pid'), 'utf8'));
    const res = await call(s.hub, s.cookie, 'POST', `/api/connects/${c.id}/cancel`);
    expect(res.status).toBe(202);
    expect(await done(s, c)).toEqual({ step: 'done', ok: false, message: 'The connection was cancelled.' });
    await until(() => !isAlive(pid), 5000, 'the script to be stopped');

    const late = await connect(s, 'svc');
    expect(await done(s, late)).toEqual({ step: 'done', ok: false, message: 'The connection took longer than 2 seconds and was stopped.' });
    expect(stored(s).SVC_TOKEN).toBeUndefined();
  });

  it('a script that ends without "done" fails with its error output, its secrets replaced by their names', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `console.error('could not use ' + process.env.SVC_KEY); process.exit(3);`, ['SVC_KEY']));
    await setSecret(s, 'SVC_KEY', 'svc-key-1234567890');
    const c = await connect(s, 'svc');
    expect(await done(s, c)).toEqual({ step: 'done', ok: false, message: 'The connect script exited with code 3 before it was done: could not use [secret SVC_KEY]' });
  });

  it('a script that says done and exits with 0 stores what it wrote, its message redacted; one that says done but fails stores nothing', async () => {
    const ok = `fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'SVC_TOKEN=token-from-connect-123456\\n'); say({ step: 'done', ok: true, message: 'Connected with ' + process.env.SVC_KEY + ' in ' + process.env.BOARD_TIME_ZONE });`;
    const s = await setup((dir) => {
      connectWidget(dir, 'good', ok, ['SVC_KEY', 'SVC_TOKEN']);
      connectWidget(dir, 'liar', `${ok.replace('token-from-connect', 'token-from-liar')} process.exitCode = 1;`, ['SVC_KEY', 'SVC_TOKEN']);
    });
    await setSecret(s, 'SVC_KEY', 'svc-key-1234567890');
    const liar = await connect(s, 'liar');
    expect(await done(s, liar)).toEqual({ step: 'done', ok: false, message: 'The connect script said it was done, but exited with code 1; nothing was stored.' });
    expect(stored(s).SVC_TOKEN).toBeUndefined();
    const good = await connect(s, 'good');
    // The account's time zone too: UTC, as this hub has none for the account.
    expect(await done(s, good)).toEqual({ step: 'done', ok: true, message: 'Connected with [secret SVC_KEY] in UTC' });
    expect(stored(s).SVC_TOKEN.value).toBe('token-from-connect-123456');
  });

  it('what it wrote to BOARD_SECRETS_OUT is redacted from its last words, whether it connected or not', async () => {
    const write = (token: string) => `fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'SVC_TOKEN=${token}\\n');`;
    const s = await setup((dir) => {
      connectWidget(dir, 'good', `${write('token-good-123456')} say({ step: 'done', ok: true, message: 'Connected with token-good-123456' });`, ['SVC_TOKEN']);
      connectWidget(dir, 'refused', `${write('token-refused-123456')} say({ step: 'done', ok: false, message: 'It gave token-refused-123456 and then refused' }); process.exitCode = 1;`, ['SVC_TOKEN']);
      connectWidget(dir, 'crashed', `${write('token-crashed-123456')} console.error('crashed holding token-crashed-123456'); process.exit(3);`, ['SVC_TOKEN']);
    });
    expect(await done(s, await connect(s, 'refused'))).toEqual({ step: 'done', ok: false, message: 'It gave [secret SVC_TOKEN] and then refused' });
    expect(await done(s, await connect(s, 'crashed'))).toEqual({ step: 'done', ok: false, message: 'The connect script exited with code 3 before it was done: crashed holding [secret SVC_TOKEN]' });
    // A connection that failed changed nothing.
    expect(stored(s).SVC_TOKEN).toBeUndefined();
    expect(await done(s, await connect(s, 'good'))).toEqual({ step: 'done', ok: true, message: 'Connected with [secret SVC_TOKEN]' });
    expect(stored(s).SVC_TOKEN.value).toBe('token-good-123456');
  });

  it('only a session starts one, for a widget with a connect script, one at a time', async () => {
    const s = await setup((dir) => connectWidget(dir, 'svc', `say({ step: 'link', url: 'https://auth.example.com/a' }); setInterval(() => {}, 1000);`));
    const byToken = await fetch(`${s.hub.url}/api/widgets/svc/connect`, { method: 'POST', headers: { authorization: `Bearer ${s.token}` } });
    expect(byToken.status).toBe(403);
    expect((await call(s.hub, s.cookie, 'POST', '/api/widgets/notes/connect')).json.error.code).toBe('no_connect_script');
    const c = await connect(s, 'svc');
    await s.hub.waitFor(() => stepOf(c, 'link'), 10_000, 'link');
    expect((await call(s.hub, s.cookie, 'POST', '/api/widgets/svc/connect')).json.error.code).toBe('connect_in_progress');
    // The runner checks for itself too: no second one, and none for a widget without a script.
    const direct = (widget: string) => s.hub.sendTrigger('ann', { type: 'connect-start', connect: `cn_direct_${widget}`, widget }).outcome;
    expect(await direct('svc')).toMatchObject({ ok: true });
    await call(s.hub, s.cookie, 'POST', `/api/connects/${c.id}/cancel`);
    await done(s, c);
    expect(await direct('notes')).toMatchObject({ ok: true });
    await s.hub.waitFor(() => s.log.events.filter((e) => e.event === 'connect.refused').length === 2, 5000, 'two refusals');
    expect(s.log.events.filter((e) => e.event === 'connect.refused').map((e) => e.fields.reason)).toEqual(['busy', 'no-script']);
  });
  it('a connect script that declares the database waits for it; one whose database cannot be made does not start', async () => {
    const ensured: string[] = [];
    let ok = false;
    const database: Database = {
      ...NO_DATABASE,
      state: { state: 'absent', message: 'no database yet' },
      ensure: async () => {
        ensured.push(ok ? 'ok' : 'failed');
        return ok ? { ok: true } : { ok: false, error: 'the first set-up of the database failed (stand-in)' };
      },
    };
    const s = await setup((dir) => {
      connectWidget(dir, 'plain', `say({ step: 'done', ok: true, message: 'Connected' });`);
      connectWidget(dir, 'dbsvc', `say({ step: 'done', ok: true, message: 'Connected' });`);
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'widgets/dbsvc/widget.json'), 'utf8'));
      manifest.connect.database = true;
      fs.writeFileSync(path.join(dir, 'widgets/dbsvc/widget.json'), JSON.stringify(manifest));
    }, { database });
    const pidFile = path.join(s.ws.home, 'connect.pid');
    // (The widget's declaration alone is a first need at the runner's look at the manifests too.)
    let before = ensured.length;
    // Without the field, nothing is asked for.
    expect(await done(s, await connect(s, 'plain'))).toMatchObject({ ok: true });
    expect(ensured.length).toBe(before);
    expect(fs.existsSync(pidFile)).toBe(true);
    fs.rmSync(pidFile);
    // With it, the database is asked for first; when it cannot be made, the script never starts.
    const refused = await done(s, await connect(s, 'dbsvc'));
    expect(refused).toMatchObject({ ok: false });
    expect(refused?.message).toContain("Your database is not available: the first set-up of the database failed (stand-in)");
    expect(fs.existsSync(pidFile)).toBe(false);
    expect(ensured.length).toBe(before + 1);
    ok = true;
    before = ensured.length;
    expect(await done(s, await connect(s, 'dbsvc'))).toMatchObject({ ok: true });
    expect(ensured.slice(before)).toEqual(['ok']);
    expect(fs.existsSync(pidFile)).toBe(true);
  });
});

describe('a connect script of a widget that names a project', () => {
  it('writes its BOARD_SECRETS_OUT in the folder of the project\'s user, and what it wrote counts after its success', async () => {
    const home = tmpDir('home-');
    const scriptOut = tmpDir('script-out-');
    const projectOut = tmpDir('project-out-');
    const store = new SecretStore(path.join(home, 'secrets.json'), memoryLogger(), scriptOut);
    await store.load();
    const dir = tmpDir('ws-');
    connectWidget(dir, 'coach', `fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'COACH_SESSION=session-from-connect-123456\\n'); say({ step: 'done', ok: true, message: 'in ' + process.env.BOARD_SECRETS_OUT.slice(0, ${projectOut.length}) });`, ['COACH_SESSION']);
    const spec = await readConnect(dir, 'coach');
    if ('error' in spec) throw new Error(spec.error);
    const steps: ConnectStep[] = [];
    const session = new ConnectSession({
      id: 'cn_project',
      spec,
      env: { PATH: process.env.PATH, HOME: home },
      secrets: store,
      secretsOutDir: projectOut,
      send: (step) => void steps.push(step as ConnectStep),
      log: memoryLogger(),
    });
    session.start();
    expect(await session.ended).toMatchObject({ ok: true, updated: ['COACH_SESSION'] });
    expect(steps.at(-1)).toMatchObject({ step: 'done', ok: true, message: `in ${projectOut}` });
    expect(store.values()).toEqual([{ name: 'COACH_SESSION', value: 'session-from-connect-123456' }]);
    expect(fs.readdirSync(projectOut)).toEqual([]);
    expect(fs.readdirSync(scriptOut)).toEqual([]);
  });
});
