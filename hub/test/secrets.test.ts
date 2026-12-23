// Secrets, the hub's part: the hub relays a value
// the page encrypted for the runner's key and keeps names and times only. Only a session sets or
// deletes a secret; a workspace that does not run with separate users gets none.
//
// The refusals come first: each tries to get in before the test that shows the way that works.
// The last part sends a known value through and then looks for it, and for its encrypted bytes, in
// everything the hub has: its database files, its log, its events, its answers and what it keeps of
// the triggers it sent.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecretValue } from '../../shell/src/login-crypto.ts';
import { SECRET_CIPHERTEXT_MAX_BYTES } from '../src/secrets-api.ts';
import { MAX_SECRETS, SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES, type PostMessageResponse, type SecretsResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { fakeEncrypted, runnerKey, type RunnerKey } from './runner-key.ts';
import { allFiles, SECRET_FILES } from './secret-files.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;
let key: RunnerKey;

type Trigger = Record<string, any>;

async function upload(handle: string, files = SECRET_FILES): Promise<void> {
  for (const kind of ['published', 'draft']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } })).status).toBe(200);
  }
}

const report = (secrets: { name: string; updatedAt: string }[], extra: Record<string, unknown> = { protected: true }, handle = 'alice', publicKey = key.publicJwk) =>
  world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets, publicKey, ...extra } });

const AT = '2026-11-26T08:00:00.000Z';

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
    await upload(handle);
    // Started by scripts/add-workspace with an image of separate users: the administrator's mark.
    world.separateUsers(handle);
  }
  runner = await world.runner('alice');
  key = runnerKey();
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const withRun = <T = any>(token: string, method: string, path: string, body?: unknown) => world.api<T>(method, path, { headers: { authorization: `Bearer ${token}` }, body });

async function running(conversation: 'assistant' | 'builder'): Promise<string> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Do it', conversation } });
  expect(sent.status).toBe(202);
  const trigger = await waitFor(() => triggers('agent-run').find((t) => t.run === sent.body.run.id));
  return trigger.runToken as string;
}

describe('who may set, delete and read a secret (refusals first)', () => {
  it('a workspace token cannot set or delete one, nor read the list for the page', async () => {
    await report([]);
    const value = fakeEncrypted(40);
    for (const [method, path, body] of [
      ['PUT', '/api/secrets/WEATHER_API_KEY', value],
      ['DELETE', '/api/secrets/WEATHER_API_KEY', undefined],
      ['GET', '/api/secrets', undefined],
    ] as const) {
      const res = await world.api(method, path, { token: 'alice', body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
  });

  it("a run token cannot set or delete one, of a builder's run or an assistant's; only a builder's reads the names", async () => {
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }]);
    const builder = await running('builder');
    const assistant = await running('assistant');
    for (const token of [builder, assistant]) {
      for (const [method, path, body] of [
        ['PUT', '/api/secrets/WEATHER_API_KEY', fakeEncrypted(40)],
        ['DELETE', '/api/secrets/WEATHER_API_KEY', undefined],
        ['GET', '/api/secrets', undefined],
        ['PUT', '/api/workspace/secrets', { secrets: [], publicKey: key.publicJwk, protected: true }],
      ] as const) {
        const res = await withRun(token, method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body).toMatchObject({ error: { code: 'token_not_allowed' } });
      }
    }
    expect((await withRun(assistant, 'GET', '/api/workspace/secrets')).status).toBe(403);
    const names = await withRun(builder, 'GET', '/api/workspace/secrets');
    expect(names.status).toBe(200);
    expect(names.body.secrets).toEqual([{ name: 'WEATHER_API_KEY' }]);
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
  });

  it('nobody without a session, and no page of another site', async () => {
    await report([]);
    expect((await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { body: fakeEncrypted(40) })).status).toBe(401);
    expect((await world.api('GET', '/api/secrets')).status).toBe(401);
    const foreign = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(40), headers: { origin: 'https://evil.example' } });
    expect(foreign.status).toBe(403);
    const none = await world.api('DELETE', '/api/secrets/WEATHER_API_KEY', { as: 'alice', noOrigin: true });
    expect(none.status).toBe(403);
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
  });

  it("another user's session reaches only that user's own workspace, and never sees these names", async () => {
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }]);
    const bobs = await world.runner('bob');
    expect((await report([], { protected: true }, 'bob', runnerKey().publicJwk)).status).toBe(200);
    expect((await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'bob', body: fakeEncrypted(40) })).status).toBe(202);
    expect((await world.api('DELETE', '/api/secrets/WEATHER_API_KEY', { as: 'bob' })).status).toBe(202);
    await waitFor(() => (triggers('secret-delete', bobs).length === 1 ? true : undefined));
    expect(triggers('secret-set', bobs)).toHaveLength(1);
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
    const list = await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'bob' });
    expect(list.body.secrets).toEqual([]);
  });

  it('refuses every name that could replace a login or change how a tool runs, and names of another shape', async () => {
    await report([]);
    const names = [
      ...SECRET_RESERVED_PREFIXES.map((prefix) => `${prefix}TOKEN`),
      ...SECRET_RESERVED_NAMES,
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'OPENAI_API_KEY',
      'GIT_SSH_COMMAND',
      'LD_PRELOAD',
      'NODE_OPTIONS',
      'BOARD_TOKEN',
      'lower_case',
      'A',
      `A${'B'.repeat(64)}`,
      '1PASSWORD',
      'WITH-DASH',
      'WITH%2FSLASH',
    ];
    expect(names).toContain('DYLD_TOKEN');
    expect(names).toContain('PATH');
    for (const name of names) {
      const set = await world.api('PUT', `/api/secrets/${name}`, { as: 'alice', body: fakeEncrypted(40) });
      expect(set.status, name).toBe(400);
      expect(set.body.error.code, name).toBe('invalid_name');
      expect((await world.api('DELETE', `/api/secrets/${name}`, { as: 'alice' })).status, name).toBe(400);
    }
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
  });

  it(`keeps at most ${MAX_SECRETS}: a new name beyond that is refused, a set one can still be replaced`, async () => {
    const full = Array.from({ length: MAX_SECRETS }, (_, i) => ({ name: `KEY_${String(i).padStart(2, '0')}`, updatedAt: AT }));
    await report(full);
    const extra = await world.api('PUT', '/api/secrets/ONE_MORE', { as: 'alice', body: fakeEncrypted(40) });
    expect(extra.status).toBe(409);
    expect(extra.body.error.code).toBe('too_many_secrets');
    expect((await world.api('PUT', '/api/secrets/KEY_07', { as: 'alice', body: fakeEncrypted(40) })).status).toBe(202);
    expect(triggers('secret-set').map((t) => t.name)).toEqual(['KEY_07']);
    // A report of more than 50 is refused as a whole.
    const over = await report([...full, { name: 'ONE_MORE', updatedAt: AT }]);
    expect(over.status).toBe(400);
  });

  it('refuses a value over 8 KB (encrypted: 8 KB and its tag), and a body that is not exactly the three fields', async () => {
    await report([]);
    const over = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(SECRET_CIPHERTEXT_MAX_BYTES + 1) });
    expect(over.status).toBe(413);
    expect(over.body.error.code).toBe('secret_too_large');
    const huge = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: { ...fakeEncrypted(40), ciphertext: 'A'.repeat(40_000) } });
    expect(huge.status).toBe(413);
    expect((await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(SECRET_CIPHERTEXT_MAX_BYTES) })).status).toBe(202);
    const plain = 'a-plain-value-sent-by-mistake-1234';
    for (const body of [
      { ...fakeEncrypted(40), value: plain },
      { value: plain },
      { ...fakeEncrypted(40), ephemeralKey: { ...runnerKey().publicJwk, d: plain } },
      { ...fakeEncrypted(40), iv: plain },
      { ...fakeEncrypted(16) },
      plain,
    ]) {
      const res = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body });
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(res.text).not.toContain(plain);
    }
    expect(triggers('secret-set')).toHaveLength(1);
  });

  it('gives no secrets to a workspace that does not run with separate users', async () => {
    // A report without `protected` counts as not protected.
    for (const extra of [{}, { protected: false }]) {
      const answer = await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }], extra);
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ ok: true, stored: false });
      const list = await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' });
      expect(list.body).toMatchObject({ available: false, reason: 'not_protected', secrets: [], publicKey: null });
      // Everything the widgets declare is still wanted: the page can say what it is for.
      expect(list.body.wanted.map((w) => w.name)).toContain('WEATHER_API_KEY');
      const set = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(40) });
      expect(set.status).toBe(409);
      expect(set.body.error.code).toBe('workspace_not_protected');
      const del = await world.api('DELETE', '/api/secrets/WEATHER_API_KEY', { as: 'alice' });
      expect(del.status).toBe(409);
      expect(del.body.error.code).toBe('workspace_not_protected');
      expect((await world.api('GET', '/api/workspace/secrets', { token: 'alice' })).body).toEqual({ available: false, secrets: [], wanted: expect.any(Array), connectors: [] });
    }
    // The hub stored no report: not the names either.
    const rows = world.hub.context.server!.db.prepare('SELECT * FROM secret_reports').all();
    expect(rows).toEqual([]);
    expect(triggers('secret-set')).toEqual([]);
    expect(triggers('secret-delete')).toEqual([]);
    // A protected report, after an update, opens them.
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }]);
    expect((await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body).toMatchObject({ available: true, reason: null });
    // And a later report without it closes them again, and forgets the names.
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }], {});
    expect((await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body).toMatchObject({ available: false, reason: 'not_protected' });
    expect(world.hub.context.server!.db.prepare('SELECT * FROM secret_reports').all()).toEqual([]);
  });

  it('a workspace that never reported: offline means "start it", online means it needs an update', async () => {
    const bobs = await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'bob' });
    expect(bobs.body).toMatchObject({ available: false, reason: 'not_reported', workspace: { online: false } });
    expect((await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'bob', body: fakeEncrypted(40) })).body.error.code).toBe('workspace_offline');
    const alices = await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' });
    expect(alices.body).toMatchObject({ available: false, reason: 'not_reported', workspace: { online: true } });
    expect((await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(40) })).body.error.code).toBe('workspace_not_protected');
  });
});

describe("the runner's report", () => {
  it('is names and times and the key and nothing else: an entry that could carry a value is refused, and nothing is kept', async () => {
    const value = 'value-in-a-report-9a8b7c6d';
    const bad: unknown[] = [
      { secrets: [{ name: 'WEATHER_API_KEY', updatedAt: AT, value }], publicKey: key.publicJwk, protected: true },
      { secrets: [{ name: 'WEATHER_API_KEY', updatedAt: AT }], publicKey: key.publicJwk, protected: true, values: { WEATHER_API_KEY: value } },
      { secrets: [{ name: value.toUpperCase().replace(/-/g, '_'), updatedAt: value }], publicKey: key.publicJwk, protected: true },
      { secrets: [{ name: 'PATH', updatedAt: AT }], publicKey: key.publicJwk, protected: true },
      { secrets: [{ name: 'WEATHER_API_KEY', updatedAt: AT }, { name: 'WEATHER_API_KEY', updatedAt: AT }], publicKey: key.publicJwk, protected: true },
      { secrets: [], publicKey: { ...key.publicJwk, d: value }, protected: true },
      { secrets: [], publicKey: null, protected: true },
      { secrets: [], publicKey: key.publicJwk, protected: 'yes' },
    ];
    for (const body of bad) {
      const res = await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body });
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(res.text).not.toContain(value);
    }
    expect(world.hub.context.server!.db.prepare('SELECT * FROM secret_reports').all()).toEqual([]);
  });

  it('is the runner’s: a session cannot send one', async () => {
    const res = await world.api('PUT', '/api/workspace/secrets', { as: 'alice', body: { secrets: [], publicKey: key.publicJwk, protected: true } });
    expect(res.status).toBe(403);
  });

  it('publishes `secrets` when it changes, and the page gets names, times, who uses them, what is wanted and the key', async () => {
    const shell = await world.shell('alice');
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }, { name: 'UNUSED_KEY', updatedAt: AT }]);
    await shell.waitFor((e) => e.event === 'secrets');
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }, { name: 'UNUSED_KEY', updatedAt: AT }]);
    await report([{ name: 'UNUSED_KEY', updatedAt: AT }, { name: 'WEATHER_API_KEY', updatedAt: AT }]);
    expect(shell.events.filter((e) => e.event === 'secrets')).toHaveLength(1);
    await report([{ name: 'WEATHER_API_KEY', updatedAt: '2026-11-26T09:00:00.000Z' }, { name: 'UNUSED_KEY', updatedAt: AT }]);
    await waitFor(() => (shell.events.filter((e) => e.event === 'secrets').length === 2 ? true : undefined));
    expect(shell.events.find((e) => e.event === 'secrets')?.data).toEqual({});

    const list = (await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body;
    expect(list).toEqual({
      available: true,
      reason: null,
      secrets: [
        { name: 'UNUSED_KEY', updatedAt: AT, usedBy: [] },
        { name: 'WEATHER_API_KEY', updatedAt: '2026-11-26T09:00:00.000Z', usedBy: ['weather'] },
      ],
      wanted: [
        { name: 'SHARED_TOKEN', widgets: ['strava', 'weather'] },
        { name: 'STRAVA_CLIENT_ID', widgets: ['strava'] },
        { name: 'STRAVA_REFRESH_TOKEN', widgets: ['strava'] },
      ],
      publicKey: key.publicJwk,
      workspace: { online: true, lastSeen: expect.any(String) },
    });
    // The workspace and a builder: names only.
    expect((await world.api('GET', '/api/workspace/secrets', { token: 'alice' })).body).toEqual({
      available: true,
      secrets: [{ name: 'UNUSED_KEY' }, { name: 'WEATHER_API_KEY' }],
      wanted: list.wanted,
      connectors: [],
    });
  });

  it('forgets the key when the runner goes away, and keeps the names for the page', async () => {
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }]);
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    const list = (await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body;
    expect(list).toMatchObject({ available: true, publicKey: null, workspace: { online: false } });
    expect(list.secrets.map((s) => s.name)).toEqual(['WEATHER_API_KEY']);
    const set = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(40) });
    expect(set.status).toBe(409);
    expect(set.body.error.code).toBe('workspace_offline');
    // A new runner, with a new key, reports again.
    runner = await world.runner('alice');
    const next = runnerKey();
    await report([{ name: 'WEATHER_API_KEY', updatedAt: AT }], { protected: true }, 'alice', next.publicJwk);
    expect((await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body.publicKey).toEqual(next.publicJwk);
  });

  it('`wanted` follows the draft, and a declared name that is not allowed is a warning, not a lost widget', async () => {
    await report([]);
    const files = boardFiles({
      'widgets/bad/index.html': '<p>bad</p>',
      'widgets/bad/widget.json': JSON.stringify({ version: 1, title: 'Bad', refresh: { command: './r.mjs', every: '1h', secrets: ['GOOD_KEY', 'PATH', 'NODE_OPTIONS', 'lower'] } }),
    });
    await upload('alice', files);
    const list = (await world.api<SecretsResponse>('GET', '/api/secrets', { as: 'alice' })).body;
    expect(list.wanted).toEqual([{ name: 'GOOD_KEY', widgets: ['bad'] }]);
    const board = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets.bad.manifest.refresh).toEqual({ command: './r.mjs', every: '1h', secrets: ['GOOD_KEY'] });
    const warnings = board.problems.filter((p: { file: string }) => p.file === 'widgets/bad/widget.json');
    expect(warnings.map((p: { level: string }) => p.level)).toEqual(['warning', 'warning', 'warning']);
  });
});

describe('a value travels through and the hub never has it', () => {
  it('relays the encrypted value once, keeps the name only, and the value is nowhere: not in its files, log, events or answers', async () => {
    const VALUE = 'sk-test-ONLY-made-up-7e4f19c2d8b03a56';
    const logged: string[] = [];
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' '))),
    );
    try {
      const shell = await world.shell('alice');
      const answers: string[] = [];
      const call = async (...args: Parameters<World['api']>) => {
        const res = await world.api(...args);
        answers.push(res.text);
        return res;
      };
      await report([]);
      const page = (await call('GET', '/api/secrets', { as: 'alice' })).body as SecretsResponse;
      const encrypted = await encryptSecretValue(VALUE, 'WEATHER_API_KEY', page.publicKey!);
      const sent = await call('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: encrypted });
      expect(sent.status).toBe(202);

      // The runner gets the three fields and the name, and opens it with its key and the name.
      const trigger = await waitFor(() => triggers('secret-set')[0]);
      expect(Object.keys(trigger).sort()).toEqual(['ciphertext', 'ephemeralKey', 'id', 'iv', 'name', 'type']);
      expect(trigger).toMatchObject({ id: sent.body.trigger, name: 'WEATHER_API_KEY', ...encrypted });
      expect(key.open('board-secret', 'WEATHER_API_KEY', trigger as never)).toBe(VALUE);
      expect(() => key.open('board-secret', 'OTHER_NAME', trigger as never)).toThrow();
      // While it waits for the answer, the hub keeps the name and nothing of the bytes.
      expect(world.hub.context.server!.triggers.pending(idFor('alice'))).toEqual([{ id: trigger.id, type: 'secret-set', name: 'WEATHER_API_KEY' }]);
      expect(await world.answer('alice', trigger.id, true)).toBe(200);
      await report([{ name: 'WEATHER_API_KEY', updatedAt: new Date().toISOString() }]);
      const outcome = await shell.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).id === trigger.id);
      expect(outcome.data).toEqual({ id: trigger.id, type: 'secret-set', ok: true, message: '', name: 'WEATHER_API_KEY' });
      const listed = (await call('GET', '/api/secrets', { as: 'alice' })).body as SecretsResponse;
      expect(listed.secrets.map((s) => s.name)).toEqual(['WEATHER_API_KEY']);
      await call('GET', '/api/workspace/secrets', { token: 'alice' });
      await call('GET', '/api/board', { as: 'alice' });
      // And deleting it.
      const deleted = await call('DELETE', '/api/secrets/WEATHER_API_KEY', { as: 'alice' });
      expect(deleted.status).toBe(202);
      const deletion = await waitFor(() => triggers('secret-delete')[0]);
      expect(deletion).toEqual({ id: deleted.body.trigger, type: 'secret-delete', name: 'WEATHER_API_KEY' });
      await world.answer('alice', deletion.id, true);
      await shell.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).id === deletion.id);
      world.hub.context.server!.db.exec('PRAGMA wal_checkpoint(PASSIVE)');

      const needles = [VALUE, encrypted.ciphertext, encrypted.ciphertext.slice(0, 24), Buffer.from(VALUE).toString('base64'), Buffer.from(VALUE).toString('hex')];
      const files = allFiles(world.dataDir);
      expect(files.some((f) => f.endsWith('hub.sqlite'))).toBe(true);
      for (const file of files) {
        const bytes = fs.readFileSync(file);
        for (const needle of needles) expect(bytes.includes(Buffer.from(needle)), `${needle.slice(0, 12)}… in ${path.relative(world.dataDir, file)}`).toBe(false);
      }
      const texts = [...world.log, ...logged, ...answers, ...shell.events.map((e) => JSON.stringify(e)), JSON.stringify(world.hub.context.server!.triggers.pending(idFor('alice')))];
      for (const text of texts) for (const needle of needles) expect(text.includes(needle), `${needle.slice(0, 12)}… in ${text.slice(0, 80)}`).toBe(false);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('passes the runner’s refusal on as it said it, so the page can show it', async () => {
    await report([]);
    const shell = await world.shell('alice');
    const sent = await world.api('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: fakeEncrypted(40) });
    const trigger = await waitFor(() => triggers('secret-set')[0]);
    await world.answer('alice', trigger.id, false, 'The value of WEATHER_API_KEY could not be decrypted with this workspace’s key. Reload the page and enter it again.');
    const outcome = await shell.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).id === sent.body.trigger);
    expect(outcome.data).toMatchObject({ type: 'secret-set', ok: false, name: 'WEATHER_API_KEY', message: expect.stringContaining('could not be decrypted') });
  });
});

describe('bin/board refresh: the answer waits for the script (POST /api/workspace/refresh/:widget?wait=1)', () => {
  it('answers once the runner did, with its result, for the workspace token and a builder’s run token', async () => {
    const builder = await running('builder');
    const pending = withRun(builder, 'POST', '/api/workspace/refresh/weather?wait=1');
    const trigger = await waitFor(() => triggers('refresh')[0]);
    let done = false;
    void pending.then(() => (done = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    await world.answer('alice', trigger.id, true, 'It ran without WEATHER_API_KEY, which is not set.');
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ trigger: trigger.id, ok: true, message: 'It ran without WEATHER_API_KEY, which is not set.' });

    const failing = world.api('POST', '/api/workspace/refresh/weather?wait=1', { token: 'alice' });
    const second = await waitFor(() => triggers('refresh')[1]);
    await world.answer('alice', second.id, false, 'API answered 401 ([secret WEATHER_API_KEY] was refused)');
    expect((await failing).body).toEqual({ trigger: second.id, ok: false, message: 'API answered 401 ([secret WEATHER_API_KEY] was refused)' });
    // Without `wait` it answers at once.
    const quick = await world.api('POST', '/api/workspace/refresh/weather', { token: 'alice' });
    expect(quick.status).toBe(202);
    expect(quick.body).toEqual({ trigger: expect.any(String) });
  });

  it('answers 504 when the workspace does not answer in time', async () => {
    await world.close();
    world = await createWorld({ triggerTimeoutMs: 150, routineTickMs: 0 });
    world.addUser('alice');
    await upload('alice');
    runner = await world.runner('alice');
    const res = await world.api('POST', '/api/workspace/refresh/weather?wait=1', { token: 'alice' });
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('refresh_timeout');
  });

  it('keeps the names of the declared secrets that were missing in the refresh status, and refuses names that are not allowed', async () => {
    const status = (missingSecrets: unknown) =>
      world.api('PUT', '/api/workspace/refresh-status', {
        token: 'alice',
        body: { widgets: { weather: { ok: true, lastRun: AT, lastSuccess: AT, nextRun: null, message: '', missingSecrets } } },
      });
    expect((await status(['WEATHER_API_KEY', 'WEATHER_API_KEY'])).status).toBe(200);
    const board = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets.weather.refresh).toMatchObject({ ok: true, missingSecrets: ['WEATHER_API_KEY'] });
    expect((await status(['PATH'])).status).toBe(400);
    expect((await status('WEATHER_API_KEY')).status).toBe(400);
    expect((await status([])).status).toBe(200);
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.weather.refresh.missingSecrets).toBeUndefined();
  });

  it('passes on that a script runs again because of a secret just entered, until a status without it', async () => {
    const status = (more: object) =>
      world.api('PUT', '/api/workspace/refresh-status', {
        token: 'alice',
        body: { widgets: { weather: { ok: true, lastRun: AT, lastSuccess: AT, nextRun: AT, message: '', ...more } } },
      });
    const shown = async () => (await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.weather.refresh;
    expect((await status({ missingSecrets: ['WEATHER_API_KEY'], retrying: true })).status).toBe(200);
    expect(await shown()).toMatchObject({ missingSecrets: ['WEATHER_API_KEY'], retrying: true });
    // A runner that starts again reads it back, and makes up for the run.
    expect((await world.api('GET', '/api/workspace/refresh-status', { token: 'alice' })).body.widgets.weather.retrying).toBe(true);
    expect((await status({ retrying: 'yes' })).status).toBe(400);
    expect((await status({})).status).toBe(200);
    expect((await shown()).retrying).toBeUndefined();
  });
});
