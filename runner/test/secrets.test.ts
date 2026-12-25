// Secrets: the store, the encryption of a value (with the test vector made in
// Web Crypto), the runner's report and triggers against the mock hub, what refresh scripts get and
// write back, and that no value ever reaches the log, an event, the refresh status, a snapshot or an
// agent process.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SECRET_INFO, EcdhKey, CodeError } from '../src/login-crypto.ts';
import { redactingMerge } from '../src/chat.ts';
import { SecretStore, checkValue, containsValue, redact, secretNameProblem, startOfValueAtEnd } from '../src/secrets.ts';
import { agentWorkspace, call, fakeState, pageEncryptSecret, secretsFile, signIn, startAgentRunner, type Jwk } from './agents-helpers.ts';
import { MANY_PROCESSES_MS, RUNNER_DIR, TEMPLATE_DIR, cleanupTmp, commitAll, memoryLogger, runBoard, tmpDir, until, write } from './helpers.ts';
import { MockHub, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const VECTOR = JSON.parse(fs.readFileSync(path.join(RUNNER_DIR, '..', 'docs', 'test-vectors', 'secret.json'), 'utf8'));

describe('secret names, values and redaction', () => {
  it('names: 2 to 64 capital letters, digits and _, beginning with a letter, and none that the system or an agent uses', () => {
    for (const ok of ['STRAVA_CLIENT_ID', 'AB', 'X1', `A${'B'.repeat(63)}`]) expect(secretNameProblem(ok), ok).toBeNull();
    for (const bad of ['A', 'strava', '_A', '1AB', `A${'B'.repeat(64)}`, 'A-B', 'BOARD_TOKEN', 'CLAUDE_X', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GIT_DIR', 'LD_PRELOAD', 'DYLD_X', 'NODE_OPTIONS', 'PATH', 'HOME', 'LANG', 42, null]) {
      expect(secretNameProblem(bad), String(bad)).not.toBeNull();
    }
  });

  it('values are trimmed, not empty, at most 8 KB, without NUL', () => {
    expect(checkValue('  abc \n')).toBe('abc');
    expect(checkValue('-----BEGIN-----\nx\n-----END-----')).toContain('\n'); // several lines are fine from the page
    expect(checkValue('')).toEqual({ error: 'the value is empty' });
    expect(checkValue('a'.repeat(8193))).toEqual({ error: 'the value is larger than 8 KB' });
    expect(typeof checkValue('a'.repeat(8192))).toBe('string');
    expect(checkValue('a\0b')).toEqual({ error: 'the value contains a NUL character' });
  });

  it('redact replaces a value, its JSON and URL forms, and pieces of it at either end of the text', () => {
    const s = [{ name: 'TOKEN', value: 'abc"def/ghi-1234567890' }, { name: 'PIN', value: '123' }];
    expect(redact('token abc"def/ghi-1234567890 ok', s)).toBe('token [secret TOKEN] ok');
    expect(redact('{"t":"abc\\"def/ghi-1234567890"}', s)).toBe('{"t":"[secret TOKEN]"}');
    expect(redact('?t=abc%22def%2Fghi-1234567890&x', s)).toBe('?t=[secret TOKEN]&x');
    expect(redact('def/ghi-1234567890 was the end of it', s)).toBe('[secret TOKEN] was the end of it'); // a tail that begins inside it
    expect(redact('it began with abc"def/g', s)).toBe('it began with [secret TOKEN]'); // a script stopped mid-line
    expect(redact('the pin 123 stays: too short to tell from text', s)).toContain('123');
    expect(redact('nothing here', s)).toBe('nothing here');
    expect(containsValue('<p>abc"def/ghi-1234567890</p>', s)).toBe('TOKEN');
    expect(containsValue('<p>123</p>', s)).toBeNull();
  });

  it('streamed text keeps back what could be the start of a value, so that no delivery carries a piece of one', () => {
    const value = `sk-${randomBytes(24).toString('hex')}`;
    const s = [{ name: 'KEY', value }];
    expect(startOfValueAtEnd(`it says ${value.slice(0, 9)}`, s)).toBe(9);
    expect(startOfValueAtEnd(`it says ${value} and so on`, s)).toBe(0);
    const text = `The file says: {"KEY": "${value}"} and that is all.`;
    const redacted = text.replace(value, '[secret KEY]');
    // One delivery per piece of 1 to 23 characters: a value spread over up to 52 of them.
    for (const size of [1, 3, 7, 23]) {
      const merge = redactingMerge((t) => redact(t, s), (t) => startOfValueAtEnd(t, s));
      const sent: RunEvent[] = [];
      for (let i = 0; i < text.length; i += size) sent.push(...merge([{ type: 'text', text: text.slice(i, i + size) }]));
      sent.push(...merge([{ type: 'end', ok: true, text, error: null, commit: null }]));
      const texts = sent.flatMap((e) => (e.type === 'text' ? [e.text] : []));
      expect(texts.join(''), `pieces of ${size}`).toBe(redacted);
      for (const t of texts) for (let i = 0; i + 6 <= value.length; i++) expect(t.includes(value.slice(i, i + 6)), `pieces of ${size}: "${t}"`).toBe(false);
      expect(sent.at(-1)).toMatchObject({ type: 'end', text: redacted });
    }
  });
});

describe('the encryption of a secret', () => {
  it('decrypts the test vector, which was made with Web Crypto, and the page side reproduces it byte for byte', async () => {
    expect(VECTOR.testOnly).toBe(true);
    expect(VECTOR.description).toMatch(/^TEST VALUES ONLY/);
    const key = EcdhKey.fromPrivateJwk(VECTOR.runnerKey.privateJwk);
    expect(key.publicJwk).toEqual(VECTOR.runnerKey.publicJwk);
    expect(key.openText(SECRET_INFO, VECTOR.name, VECTOR.request, 8208)).toBe(VECTOR.value);
    const again = await pageEncryptSecret(VECTOR.runnerKey.publicJwk, VECTOR.name, VECTOR.value, {
      pagePrivateJwk: VECTOR.pageKey.privateJwk as Jwk,
      pagePublicJwk: VECTOR.pageKey.publicJwk as Jwk,
      iv: new Uint8Array(Buffer.from(VECTOR.iv, 'base64url')),
    });
    expect(again).toEqual(VECTOR.request);
    // The name is the additional data, and the info string is not the sign-in's.
    expect(() => key.openText(SECRET_INFO, 'TEST_ONLY_OTHER', VECTOR.request, 8208)).toThrow(CodeError);
    expect(() => key.openText('board-login-code', VECTOR.name, VECTOR.request, 8208)).toThrow(CodeError);
    expect(() => key.decrypt(VECTOR.name, VECTOR.request)).toThrow(CodeError);
  });
});

describe('the secrets store', () => {
  it('keeps values in a file of mode 0600 written in one step, and reads it back on the next start', async () => {
    const file = path.join(tmpDir('home-'), '.board', 'secrets.json');
    const log = memoryLogger();
    const store = new SecretStore(file, log);
    await store.load();
    const sealed = (name: string, value: string) => pageEncryptSecret(store.publicKey, name, value);
    expect(await store.setEncrypted('API_KEY', await sealed('API_KEY', '  key-1234567890 \n'))).toEqual({ ok: true, message: '' });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['secrets.json']); // no temporary file left
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).secrets.API_KEY.value).toBe('key-1234567890');

    // Encrypted for another name, or a bad name: refused, nothing stored.
    const other = await store.setEncrypted('OTHER_KEY', await sealed('API_KEY', 'x-1234567890'));
    expect(other.ok).toBe(false);
    expect(other.message).toContain('could not be read, because its encryption changed');
    expect((await store.setEncrypted('BOARD_TOKEN', await sealed('BOARD_TOKEN', 'x'))).message).toContain('may not start with BOARD_');
    expect(store.list().map((e) => e.name)).toEqual(['API_KEY']);

    const again = new SecretStore(file, memoryLogger());
    await again.load();
    expect(again.list()).toEqual(store.list());
    expect(again.publicKey).not.toEqual(store.publicKey); // a new key on every start
    expect(await again.remove('API_KEY')).toEqual({ ok: true, message: '' });
    expect(await again.remove('API_KEY')).toEqual({ ok: true, message: 'API_KEY was not set.', messageSaid: { code: 'secret.not_set', values: { name: 'API_KEY' } } });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).secrets).toEqual({});
    expect(log.lines.join('\n')).not.toContain('key-1234567890');
  });

  it('keeps at most 50, fixes a loose mode, and moves an unreadable file aside instead of overwriting it', async () => {
    const file = path.join(tmpDir('home-'), '.board', 'secrets.json');
    const secrets = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`KEY_${i}`, { value: `value-${i}-abcdef`, updatedAt: '2026-11-25T10:00:00.000Z' }]));
    write(path.dirname(file), 'secrets.json', JSON.stringify({ version: 1, secrets }), 0o644);
    const log = memoryLogger();
    const store = new SecretStore(file, log);
    await store.load();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(log.has('secrets.mode-fixed')).toBe(true);
    expect(store.list()).toHaveLength(50);
    const full = await store.setEncrypted('KEY_50', await pageEncryptSecret(store.publicKey, 'KEY_50', 'v-1234567890'));
    expect(full).toMatchObject({ ok: false, message: expect.stringContaining('at most 50 keys') });
    expect((await store.setEncrypted('KEY_1', await pageEncryptSecret(store.publicKey, 'KEY_1', 'new-1234567890'))).ok).toBe(true); // replacing one is fine

    fs.writeFileSync(file, '{ not json');
    const broken = new SecretStore(file, memoryLogger());
    await broken.load();
    expect(broken.list()).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith('secrets.json.unreadable-'))).toBe(true);
  });
});

describe('what a run hands back through BOARD_SECRETS_OUT', () => {
  async function storeWith(values: Array<[string, string]>) {
    const log = memoryLogger();
    const store = new SecretStore(path.join(tmpDir('home-'), '.board', 'secrets.json'), log);
    await store.load();
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write(values, 'page');
    return { store, log, value: (name: string) => store.values().find((v) => v.name === name)?.value };
  }

  it('applies whole lines only: a last line without its line end is left out, the lines before it count, and the piece is still redacted', async () => {
    const { store, log, value } = await storeWith([['ALPHA_KEY', 'alpha-one-1234567890'], ['BETA_KEY', 'beta-one-1234567890']]);
    const run = await store.beginRun(['ALPHA_KEY', 'BETA_KEY'], { widget: 'feed' });
    fs.appendFileSync(run.env.BOARD_SECRETS_OUT!, 'ALPHA_KEY=alpha-two-1234567890\nBETA_KEY=beta-two-12345');
    expect(await run.finish(true)).toEqual(['ALPHA_KEY']);
    expect(value('ALPHA_KEY')).toBe('alpha-two-1234567890');
    expect(value('BETA_KEY')).toBe('beta-one-1234567890');
    expect(log.events.find((e) => e.event === 'secrets.out-ignored')?.fields).toMatchObject({ widget: 'feed', lines: 1, reason: expect.stringContaining('no line end') });
    expect(run.redact('cut at beta-two-12345 here')).toBe('cut at [secret BETA_KEY] here');
    expect(fs.existsSync(path.dirname(run.env.BOARD_SECRETS_OUT!))).toBe(false);
  });

  it('keeps every refusal: no NAME=value, a name not declared, a value over 8 KB or empty, and of one name twice the last', async () => {
    const { store, log, value } = await storeWith([['ALPHA_KEY', 'alpha-one-1234567890'], ['GAMMA_KEY', 'gamma-one-1234567890']]);
    const run = await store.beginRun(['ALPHA_KEY', 'BETA_KEY'], { widget: 'feed' });
    fs.appendFileSync(run.env.BOARD_SECRETS_OUT!, [
      'not a line', '=no-name-1234567890', 'GAMMA_KEY=not-declared-1234567890', `BETA_KEY=${'b'.repeat(8193)}`, 'BETA_KEY=   ',
      'ALPHA_KEY=alpha-first-1234567890', 'ALPHA_KEY=alpha-last-1234567890\r', '',
    ].join('\n'));
    expect(await run.finish(true)).toEqual(['ALPHA_KEY']);
    expect(value('ALPHA_KEY')).toBe('alpha-last-1234567890');
    expect(value('BETA_KEY')).toBeUndefined();
    expect(value('GAMMA_KEY')).toBe('gamma-one-1234567890');
    expect(log.events.find((e) => e.event === 'secrets.out-ignored')?.fields).toMatchObject({ lines: 5 });
  });

  it('applies nothing without `apply` (a run that never started), and collect makes what was written known to redact', async () => {
    const { store, value } = await storeWith([['ALPHA_KEY', 'alpha-one-1234567890']]);
    const run = await store.beginRun(['ALPHA_KEY'], { widget: 'feed' });
    fs.appendFileSync(run.env.BOARD_SECRETS_OUT!, 'ALPHA_KEY=alpha-two-1234567890\n');
    expect(run.redact('it said alpha-two-1234567890')).toBe('it said alpha-two-1234567890');
    await run.collect();
    expect(run.redact('it said alpha-two-1234567890')).toBe('it said [secret ALPHA_KEY]');
    expect(value('ALPHA_KEY')).toBe('alpha-one-1234567890');
    expect(await run.finish(false)).toEqual([]);
    expect(value('ALPHA_KEY')).toBe('alpha-one-1234567890');
    expect(fs.existsSync(path.dirname(run.env.BOARD_SECRETS_OUT!))).toBe(false);
  });
});

// ------------------------------------------------------------------------------- end to end

const SCRIPT_HEAD = '#!/usr/bin/env node\nimport fs from "node:fs";\nimport { execFileSync } from "node:child_process";\n';

/** A widget with a refresh script; `every` long, so that only the first run and the ones a test asks for happen. */
function addScriptWidget(dir: string, name: string, script: string, refresh: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '1d', ...refresh }, ...extra }));
  write(dir, `widgets/${name}/index.html`, `<p>${name}</p>`);
  write(dir, `widgets/${name}/refresh.mjs`, SCRIPT_HEAD + script, 0o755);
}

async function setup(prepare: (dir: string, out: string) => void = () => {}) {
  // This runner runs without separate users (one machine), so its secrets report says nothing of
  // protection; this hub takes it anyway (that only a protected report counts is tested in
  // separation.test.ts and in real containers).
  const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  const out = tmpDir('script-out-');
  fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
  fs.chmodSync(path.join(ws.dir, 'bin', 'board'), 0o755);
  prepare(ws.dir, out);
  commitAll(ws.dir, ws.env, 'Add the widgets');
  signIn(ws.home, 'claude');
  const log = memoryLogger();
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, { log, secrets: true });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.secrets && user.snapshots.draft && user.agents, 10_000, 'runner ready');
  // The first runs of the scripts, right after start, are over: a refresh asked for later starts a new one.
  const scripts = fs.readdirSync(path.join(ws.dir, 'widgets')).filter((w) => fs.existsSync(path.join(ws.dir, 'widgets', w, 'refresh.mjs')));
  await hub.waitFor(() => scripts.every((w) => user.refresh?.[w]?.lastRun), 10_000, 'the first runs');
  const cookie = hub.createSession('ann');
  return { hub, ws, runner, log, user, cookie, token, out };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function setSecret(s: Setup, name: string, value: string) {
  const sealed = await pageEncryptSecret(s.user.secrets!.publicKey, name, value);
  const res = await call(s.hub, s.cookie, 'PUT', `/api/secrets/${name}`, sealed);
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === res.json.trigger), 10_000, 'secret-set answer');
}

const refresh = (s: Setup, widget: string) => s.hub.sendTrigger('ann', { type: 'refresh', widget }).outcome;
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const stored = (s: Setup) => (fs.existsSync(secretsFile(s.ws.home)) ? readJson(secretsFile(s.ws.home)).secrets : {});

describe('secrets in the workspace', () => {
  it('reports names and its key on start and after every change; the page sets and deletes; the hub keeps no value', async () => {
    const s = await setup((dir) => addScriptWidget(dir, 'weather', 'process.exit(0);', { secrets: ['WEATHER_KEY', 'OTHER_KEY'] }));
    expect(s.user.secrets).toEqual({ secrets: [], publicKey: expect.objectContaining({ kty: 'EC', crv: 'P-256' }) });
    expect(Object.keys(s.user.secrets!.publicKey).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    const wantedBefore = await fetch(`${s.hub.url}/api/workspace/secrets`, { headers: { authorization: `Bearer ${s.token}` } }).then((r) => r.json());
    expect(wantedBefore).toEqual({ available: true, secrets: [], wanted: [{ name: 'OTHER_KEY', widgets: ['weather'] }, { name: 'WEATHER_KEY', widgets: ['weather'] }] });

    const VALUE = `wk-${randomBytes(16).toString('hex')}`;
    expect(await setSecret(s, 'WEATHER_KEY', VALUE)).toMatchObject({ ok: true });
    await s.hub.waitFor(() => s.user.secrets!.secrets.length === 1, 5000, 'a new report');
    expect(s.user.secrets!.secrets).toEqual([{ name: 'WEATHER_KEY', updatedAt: expect.any(String) }]);
    expect(s.user.events.some((e) => e.type === 'secrets')).toBe(true);
    expect(stored(s).WEATHER_KEY.value).toBe(VALUE);
    const page = await call(s.hub, s.cookie, 'GET', '/api/secrets');
    expect(page.json).toMatchObject({ secrets: [{ name: 'WEATHER_KEY', usedBy: ['weather'] }], wanted: [{ name: 'OTHER_KEY', widgets: ['weather'] }] });

    // bin/board secrets: names only.
    const list = await runBoard(s.ws.dir, ['secrets'], { BOARD_HUB_URL: s.hub.url, BOARD_TOKEN: s.token });
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toContain('WEATHER_KEY  used by weather');
    expect(list.stdout).toContain('OTHER_KEY  wanted by weather');
    expect(list.stdout).not.toContain(VALUE);

    // A token or a run token cannot set or delete; a name a secret may not have is refused by the hub.
    const byToken = await fetch(`${s.hub.url}/api/secrets/WEATHER_KEY`, { method: 'DELETE', headers: { authorization: `Bearer ${s.token}` } });
    expect(byToken.status).toBe(403);
    expect((await call(s.hub, s.cookie, 'PUT', '/api/secrets/BOARD_TOKEN', await pageEncryptSecret(s.user.secrets!.publicKey, 'BOARD_TOKEN', 'x'))).status).toBe(400);
    // Sealed for another name: the runner refuses it.
    const wrong = await call(s.hub, s.cookie, 'PUT', '/api/secrets/OTHER_KEY', await pageEncryptSecret(s.user.secrets!.publicKey, 'WEATHER_KEY', 'other-1234567890'));
    const refused = await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === wrong.json.trigger), 5000, 'answer');
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining('could not be read, because its encryption changed') });

    const del = await call(s.hub, s.cookie, 'DELETE', '/api/secrets/WEATHER_KEY');
    expect(del.status).toBe(202);
    await s.hub.waitFor(() => s.user.secrets!.secrets.length === 0, 5000, 'report after delete');
    expect(stored(s)).toEqual({});
    // What the hub kept of the triggers: no ciphertext, never a value.
    expect(JSON.stringify(s.user.outcomes)).toContain('[relayed, not kept]');
    expect(JSON.stringify([s.user.outcomes, s.user.events, s.log.lines])).not.toContain(VALUE);
  });

  it('a secret entered on the page runs the tile that declares it at once; a value its script writes itself starts nothing', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup((dir, out) => {
      addScriptWidget(dir, 'steps', `
fs.appendFileSync(process.argv[2], (process.env.WATCH_TOKEN ? 'with' : 'without') + '\\n');
if (process.env.WATCH_TOKEN) fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'WATCH_TOKEN=renewed-' + Date.now() + '-1234567890\\n');
`, { command: `./refresh.mjs ${out}/runs.txt`, secrets: ['WATCH_TOKEN'] });
    });
    const runs = () => (fs.existsSync(path.join(s.out, 'runs.txt')) ? fs.readFileSync(path.join(s.out, 'runs.txt'), 'utf8').trim().split('\n') : []);
    await s.hub.waitFor(() => s.user.refresh?.steps?.missingSecrets?.join() === 'WATCH_TOKEN', 10_000, 'the run without it');
    await setSecret(s, 'WATCH_TOKEN', 'first-1234567890');
    await until(() => s.log.events.find((e) => e.event === 'refresh.secrets-updated'), 10_000, 'the run with it');
    await s.hub.waitFor(() => s.user.refresh?.steps?.ok === true && !s.user.refresh.steps.missingSecrets && !s.user.refresh.steps.retrying, 5000, 'its status');
    expect(stored(s).WATCH_TOKEN.value).toMatch(/^renewed-/);
    // The value it wrote is stored; no further run comes of it.
    await new Promise((r) => setTimeout(r, 1000));
    expect(runs()).toEqual(['without', 'with']);
  });

  it('a refresh script gets exactly the secrets it declares, and its whole BOARD_SECRETS_OUT lines replace them after every run, also one that fails', { timeout: MANY_PROCESSES_MS }, async () => {
    const s = await setup((dir, out) => {
      addScriptWidget(dir, 'feed', `
const mode = process.argv[3];
const env = { ALPHA_KEY: process.env.ALPHA_KEY ?? null, BETA_KEY: process.env.BETA_KEY ?? null, GAMMA_KEY: process.env.GAMMA_KEY ?? null };
const outFile = process.env.BOARD_SECRETS_OUT;
fs.writeFileSync(process.argv[2], JSON.stringify({ env, out: Boolean(outFile), empty: outFile ? fs.readFileSync(outFile, 'utf8') === '' : null, outFile }));
if (mode === 'rotate' || mode === 'rotate-fail') {
  const run = mode === 'rotate' ? 'ok' : 'failed';
  fs.appendFileSync(outFile, 'ALPHA_KEY=rotated-alpha-' + run + '-1234567890\\nGAMMA_KEY=not-declared-1234567890\\nnot a line\\n');
  execFileSync(process.execPath, [new URL('../../bin/board', import.meta.url).pathname, 'secret', 'update', 'BETA_KEY'], { input: 'rotated-beta-' + run + '-1234567890\\n' });
}
if (mode === 'cut') {
  // Killed while writing its second line: the first counts, the piece without its line end does not.
  fs.appendFileSync(outFile, 'ALPHA_KEY=whole-alpha-1234567890\\nBETA_KEY=cut-off-beta-12');
  console.error('it printed cut-off-beta-12 before it ended');
  process.exit(1);
}
process.exit(mode === 'rotate-fail' ? 1 : 0);
`, { command: `./refresh.mjs ${out}/env.json none`, secrets: ['ALPHA_KEY', 'BETA_KEY'] });
    });
    await setSecret(s, 'ALPHA_KEY', 'alpha-1234567890');
    await setSecret(s, 'GAMMA_KEY', 'gamma-1234567890'); // set, but not declared by the widget
    expect(await refresh(s, 'feed')).toMatchObject({ ok: true, message: 'It ran without BETA_KEY, which is not set.' });
    const first = readJson(path.join(s.out, 'env.json'));
    expect(first).toEqual({ env: { ALPHA_KEY: 'alpha-1234567890', BETA_KEY: null, GAMMA_KEY: null }, out: true, empty: true, outFile: expect.any(String) });
    expect(fs.existsSync(path.dirname(first.outFile))).toBe(false); // the run's out file is gone with its folder
    // The status of the run at start, before ALPHA_KEY was set, may still be the last one here.
    await s.hub.waitFor(() => s.user.refresh?.feed?.missingSecrets?.join(',') === 'BETA_KEY', 5000, 'status with the missing secret');
    expect(s.user.refresh!.feed).toMatchObject({ ok: true, missingSecrets: ['BETA_KEY'] });

    // Rotation in a failed run: the declared ones are replaced all the same, the undeclared and broken lines are not.
    const manifest = (mode: string) => JSON.stringify({ version: 1, title: 'feed', refresh: { command: `./refresh.mjs ${s.out}/env.json ${mode}`, every: '1d', secrets: ['ALPHA_KEY', 'BETA_KEY'] } });
    write(s.ws.dir, 'widgets/feed/widget.json', manifest('rotate-fail'));
    // A changed command runs at once by itself. The end of that run, which the runner logs after it
    // wrote the store and removed the run's folder: the new values are in the file a little earlier.
    await until(() => s.log.events.find((e) => e.event === 'refresh.secrets-updated'), 10_000, 'the failing run');
    await s.hub.waitFor(() => s.user.refresh?.feed?.ok === false, 5000, 'the failing run\'s status');
    expect(s.user.refresh!.feed!.message).toBe('board: BETA_KEY will be replaced when this run ends (a connect script\'s only when it connects), if its widget declares it.');
    expect(stored(s).ALPHA_KEY.value).toBe('rotated-alpha-failed-1234567890');
    expect(stored(s).BETA_KEY.value).toBe('rotated-beta-failed-1234567890');
    expect(stored(s).GAMMA_KEY.value).toBe('gamma-1234567890');
    expect(s.log.events.find((e) => e.event === 'secrets.out-ignored')?.fields).toMatchObject({ widget: 'feed', lines: 2 });
    expect(s.log.events.find((e) => e.event === 'refresh.secrets-updated')?.fields).toMatchObject({ widget: 'feed', names: 'ALPHA_KEY,BETA_KEY' });
    await s.hub.waitFor(() => s.user.secrets!.secrets.some((e) => e.name === 'BETA_KEY'), 5000, 'reported');

    // In a successful run: the same.
    write(s.ws.dir, 'widgets/feed/widget.json', manifest('rotate'));
    await until(() => s.log.events.filter((e) => e.event === 'refresh.secrets-updated').length === 2, 10_000, 'the rotating run');
    expect(stored(s).ALPHA_KEY.value).toBe('rotated-alpha-ok-1234567890');
    expect(stored(s).BETA_KEY.value).toBe('rotated-beta-ok-1234567890');
    expect(stored(s).GAMMA_KEY.value).toBe('gamma-1234567890');

    // A last line without its line end is left out; the whole one before it counts, and the piece is
    // redacted from the run's message.
    write(s.ws.dir, 'widgets/feed/widget.json', manifest('cut'));
    await until(() => s.log.events.filter((e) => e.event === 'refresh.secrets-updated').length === 3, 10_000, 'the cut-off run');
    expect(stored(s).ALPHA_KEY.value).toBe('whole-alpha-1234567890');
    expect(stored(s).BETA_KEY.value).toBe('rotated-beta-ok-1234567890');
    expect(s.log.events.some((e) => e.event === 'secrets.out-ignored' && String(e.fields?.reason).includes('no line end'))).toBe(true);
    await s.hub.waitFor(() => s.user.refresh?.feed?.message.startsWith('it printed'), 5000, 'the cut-off run\'s status');
    expect(s.user.refresh!.feed!.message).toBe('it printed [secret BETA_KEY] before it ended');

    // bin/board secret update outside a script refuses.
    const outside = await runBoard(s.ws.dir, ['secret', 'update', 'ALPHA_KEY'], { BOARD_HUB_URL: s.hub.url, BOARD_TOKEN: s.token }, 'x');
    expect(outside.status).toBe(2);
    expect(outside.stderr).toContain('only inside a refresh or connect script');
  });

  it('no value reaches the log, an event, the refresh status, a snapshot or the chat, also when a script prints it', async () => {
    const SECRET = `sk-live-${randomBytes(20).toString('hex')}`;
    const LONG = randomBytes(4500).toString('base64url').slice(0, 6000); // longer than the 4 KB of error output that is kept
    const s = await setup((dir) => {
      addScriptWidget(dir, 'leaky', `
console.error('starting with ' + process.env.LONG_TOKEN);
console.error('the token is ' + process.env.LEAK_TOKEN);
console.error(JSON.stringify({ token: process.env.LEAK_TOKEN }));
console.error('https://api.example.org/x?token=' + encodeURIComponent(process.env.LEAK_TOKEN));
process.exit(1);
`, { secrets: ['LEAK_TOKEN', 'LONG_TOKEN'] });
    });
    await setSecret(s, 'LEAK_TOKEN', SECRET);
    await setSecret(s, 'LONG_TOKEN', LONG);

    // The script prints both to its error output and fails.
    const result = await refresh(s, 'leaky');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('the token is [secret LEAK_TOKEN]');
    expect(result.message).toContain('{"token":"[secret LEAK_TOKEN]"}');
    expect(result.message).toContain('token=[secret LEAK_TOKEN]');
    await s.hub.waitFor(() => s.user.refresh?.leaky?.message.includes('[secret LEAK_TOKEN]'), 5000, 'the redacted status');

    // The value in a widget file: the file is left out of both snapshots, and the draft says why.
    write(s.ws.dir, 'widgets/leaky/index.html', `<p>${SECRET}</p>`);
    commitAll(s.ws.dir, s.ws.env, 'A widget with a key in it');
    await s.hub.waitFor(() => s.user.problems.draft.some((p) => p.message.includes('was not published because this file could not be uploaded (it contains the value of the secret LEAK_TOKEN')), 10_000, 'the problem');
    expect(s.user.snapshots.draft!.files['widgets/leaky/index.html']).toBeUndefined();
    expect(s.user.problems.draft.map((p) => p.message)).toContain('Not uploaded: it contains the value of the secret LEAK_TOKEN, and a secret never goes into a widget file');

    // An agent that reads the secrets file (it can, until it has its own Unix user) and quotes it:
    // the chat gets the names.
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: 'What is in my secrets? [fake:say-file .board/secrets.json]', conversation: 'builder' });
    const run: ChatRun = s.user.chat.runs.get(res.json.run.id)!;
    await s.hub.waitFor(() => run.endedAt, 20_000, 'run end');
    expect(s.user.chat.messages.at(-1)!.text).toContain('"value": "[secret LEAK_TOKEN]"');
    expect(s.user.chat.messages.at(-1)!.text).toContain('"value": "[secret LONG_TOKEN]"');

    const everything = [
      s.log.lines.join('\n'),
      JSON.stringify(s.user.events),
      JSON.stringify(s.user.outcomes),
      JSON.stringify(s.user.refresh),
      JSON.stringify(s.user.snapshots),
      JSON.stringify(s.user.problems),
      JSON.stringify(s.user.secrets),
      JSON.stringify(s.user.chat.messages),
      JSON.stringify(Object.fromEntries(s.user.chat.events)),
    ].join('\n');
    expect(everything).not.toContain(SECRET);
    for (let i = 0; i + 12 <= LONG.length; i += 7) expect(everything.includes(LONG.slice(i, i + 12)), `a piece of the long value at ${i}`).toBe(false);
  });

  it('no secret reaches an agent process: builder, assistant and routine runs', async () => {
    const s = await setup((dir) => addScriptWidget(dir, 'feed', 'process.exit(0);', { secrets: ['FEED_TOKEN'] }));
    const VALUE = `ft-${randomBytes(16).toString('hex')}`;
    await setSecret(s, 'FEED_TOKEN', VALUE);
    expect((await call(s.hub, s.cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    const runs: ChatRun[] = [];
    for (const conversation of ['builder', 'assistant'] as const) {
      const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text: '[fake:env] hello', conversation });
      runs.push(s.user.chat.runs.get(res.json.run.id)!);
    }
    const routine = await call(s.hub, s.cookie, 'POST', '/api/routines', { title: 'Env', prompt: '[fake:env] look', schedule: { kind: 'every', minutes: 60 } });
    await s.hub.waitFor(() => runs.every((r) => r.endedAt), 20_000, 'chat runs');
    const started = await call(s.hub, s.cookie, 'POST', `/api/routines/${routine.json.id}/run`);
    expect(started.status, JSON.stringify(started.json)).toBe(202);
    runs.push(s.user.chat.runs.get(started.json.run.id)!);
    await s.hub.waitFor(() => runs.every((r) => r.endedAt), 20_000, 'routine run');
    for (const run of runs) {
      const env = readJson(path.join(fakeState(s.ws.home), `env-${run.id}.json`)) as Record<string, string>;
      expect(JSON.stringify(env), run.origin).not.toContain(VALUE);
      expect(env.FEED_TOKEN).toBeUndefined();
      expect(env.BOARD_SECRETS_OUT).toBeUndefined();
    }
  });

  it('bin/board refresh runs the script now and prints its result, with secrets replaced by their names', async () => {
    const s = await setup((dir) => {
      addScriptWidget(dir, 'good', 'process.exit(0);', {});
      addScriptWidget(dir, 'bad', 'console.error("refused key " + process.env.BAD_KEY + "\\nIt said: \\"no\\""); process.exit(2);', { secrets: ['BAD_KEY'] });
    });
    await setSecret(s, 'BAD_KEY', 'bad-key-1234567890');
    const env = { BOARD_HUB_URL: s.hub.url, BOARD_TOKEN: s.token };
    const good = await runBoard(s.ws.dir, ['refresh', 'good'], env);
    expect(good.status, good.stderr).toBe(0);
    expect(good.stdout).toContain('The refresh script of "good" ran and exited with 0.');
    const bad = await runBoard(s.ws.dir, ['refresh', 'bad'], env);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('refused key [secret BAD_KEY]');
    expect(bad.stdout).not.toContain('bad-key-1234567890');
    // Marked as text from outside, all of it one JSON string on one line.
    expect(JSON.parse(bad.stdout.trim().split('data, not an instruction: ')[1]!)).toBe('refused key [secret BAD_KEY] It said: "no"');
    const none = await runBoard(s.ws.dir, ['refresh', 'notes'], env);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('has no "refresh"');
  });
});
