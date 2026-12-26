// The secrets of a workspace's scripts. The page encrypts a value for the runner's key, the server hands it
// on, and keeps names and times alone. What of them an agent's run reaches is in run-tokens.test.ts, those of a
// connector in connector-secrets.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { encryptSecretValue } from '../../../shell/src/server/login-crypto.ts';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { fakeEncrypted, runnerKey, type RunnerKey } from '../support/runner-key.ts';
import { MAX_SECRETS, SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES, type SecretsResponse } from '../support/types.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

const AT = '2026-11-26T08:00:00.000Z';
/** What a value of 8 KB, the largest, is with the encryption's tag. */
const LARGEST = 8 * 1024 + 16;

/** Tiles that name secrets: for a refresh script, and for a connect script. */
const FILES = boardFiles({
  'widgets/weather/index.html': '<!doctype html><p>weather</p>',
  'widgets/weather/widget.json': JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '30m', secrets: ['WEATHER_API_KEY', 'SHARED_TOKEN'] } }),
  'widgets/fitness/index.html': '<!doctype html><p>fitness</p>',
  'widgets/fitness/widget.json': JSON.stringify({
    version: 1,
    title: 'Fitness',
    refresh: { command: './refresh.mjs', every: '1h', secrets: ['FITNESS_REFRESH_TOKEN'] },
    connect: { command: './connect.mjs', title: 'Connect Fitness', secrets: ['FITNESS_CLIENT_ID', 'FITNESS_REFRESH_TOKEN', 'SHARED_TOKEN'] },
  }),
});

let world: World;
let runner: EventStream;
let key: RunnerKey;

beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    await upload(handle);
    await world.separateUsers(handle);
  }
  runner = await world.runner('alice');
  key = runnerKey();
});
afterEach(closeWorlds);

async function upload(handle: string, files = FILES): Promise<void> {
  for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } })).status).toBe(200);
}
/** The runner's report, which says that its workspace runs with separate users unless `more` says otherwise. */
const report = (names: Record<string, string> = {}, { more = { protected: true }, as = 'alice', publicKey = key.publicJwk }: { more?: object; as?: string; publicKey?: object } = {}) =>
  world.api('PUT', '/api/workspace/secrets', { token: as, body: { secrets: Object.entries(names).map(([name, updatedAt]) => ({ name, updatedAt })), publicKey, ...more } });
const set = (name: string, body: unknown = fakeEncrypted(40), as = 'alice') => world.api('PUT', `/api/secrets/${name}`, { as, body });
const remove = (name: string, as = 'alice') => world.api('DELETE', `/api/secrets/${name}`, { as });
const list = async (as = 'alice') => (await world.api<SecretsResponse>('GET', '/api/secrets', { as })).body;
const code = ({ status, body }: Answer<any>) => [status, body.error?.code];
/** What the runner was asked to do with secrets. */
const asked = (stream = runner) => [...triggers(stream, 'secret-set'), ...triggers(stream, 'secret-delete')];

describe('who may type, delete and see them', () => {
  test("not the workspace's token, nobody without a session, and no page of another site", async () => {
    await report({ WEATHER_API_KEY: AT });
    for (const [method, name] of [['PUT', '/WEATHER_API_KEY'], ['DELETE', '/WEATHER_API_KEY'], ['GET', '']] as const) {
      const [url, body] = [`/api/secrets${name}`, method === 'PUT' ? fakeEncrypted(40) : undefined];
      expect(code(await world.api(method, url, { token: 'alice', body })), method).toEqual([403, 'token_not_allowed']);
      expect((await world.api(method, url, { body })).status, method).toBe(401);
      if (method !== 'GET') {
        expect((await world.api(method, url, { as: 'alice', body, headers: { origin: 'https://evil.example' } })).status, method).toBe(403);
        expect((await world.api(method, url, { as: 'alice', body, noOrigin: true })).status, method).toBe(403);
      }
    }
    expect(asked()).toEqual([]);
  });

  test("another person reaches their own workspace alone", async () => {
    await report({ WEATHER_API_KEY: AT });
    const bobs = await world.runner('bob');
    expect((await report({}, { as: 'bob', publicKey: runnerKey().publicJwk })).status).toBe(200);
    expect((await set('WEATHER_API_KEY', undefined, 'bob')).status).toBe(202);
    expect((await remove('WEATHER_API_KEY', 'bob')).status).toBe(202);
    expect(asked(bobs).map((trigger) => trigger.type)).toEqual(['secret-set', 'secret-delete']);
    expect(asked()).toEqual([]);
    expect((await list('bob')).secrets).toEqual([]);
  });
});

describe('what is taken', () => {
  test('no name that could stand for a sign-in or change how a tool runs, nor one of another form', async () => {
    await report();
    const names = [
      ...SECRET_RESERVED_PREFIXES.map((prefix) => `${prefix}TOKEN`),
      ...SECRET_RESERVED_NAMES,
      ...['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'GIT_SSH_COMMAND', 'LD_PRELOAD', 'DYLD_TOKEN', 'NODE_OPTIONS', 'BOARD_TOKEN', 'PATH'],
      ...['lower_case', 'A', `A${'B'.repeat(64)}`, '1PASSWORD', 'WITH-DASH', 'WITH%2FSLASH'],
    ];
    for (const name of names) {
      expect(code(await set(name)), name).toEqual([400, 'invalid_name']);
      expect(code(await remove(name)), name).toEqual([400, 'invalid_name']);
    }
    expect(asked()).toEqual([]);
  });

  test(`at most ${MAX_SECRETS}: another one is refused, and one that is there can still be typed again`, async () => {
    const full = Object.fromEntries(Array.from({ length: MAX_SECRETS }, (_, i) => [`KEY_${String(i).padStart(2, '0')}`, AT]));
    await report(full);
    expect(code(await set('ONE_MORE'))).toEqual([409, 'too_many_secrets']);
    expect((await set('KEY_07')).status).toBe(202);
    expect(asked().map((trigger) => trigger.name)).toEqual(['KEY_07']);
    expect((await report({ ...full, ONE_MORE: AT })).status).toBe(400);
  });

  test('a value of at most 8 KB, encrypted, and nothing beside it', async () => {
    await report();
    expect(code(await set('WEATHER_API_KEY', fakeEncrypted(LARGEST + 1)))).toEqual([413, 'secret_too_large']);
    expect((await set('WEATHER_API_KEY', { ...fakeEncrypted(40), ciphertext: 'A'.repeat(40_000) })).status).toBe(413);
    expect((await set('WEATHER_API_KEY', fakeEncrypted(LARGEST))).status).toBe(202);
    const plain = 'a-plain-value-sent-by-mistake-1234';
    for (const body of [{ ...fakeEncrypted(40), value: plain }, { value: plain }, { ...fakeEncrypted(40), ephemeralKey: { ...runnerKey().publicJwk, d: plain } }, { ...fakeEncrypted(40), iv: plain }, fakeEncrypted(16), plain]) {
      const refused = await set('WEATHER_API_KEY', body);
      expect(refused.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(refused.text).not.toContain(plain);
    }
    expect(asked()).toHaveLength(1);
  });
});

describe('a workspace that cannot keep them from its agents', () => {
  test('gets none, and nothing is kept of what it says', async () => {
    const isClosed = async () => {
      const shown = await list();
      expect(shown).toMatchObject({ available: false, reason: 'not_protected', secrets: [], publicKey: null });
      // What the tiles want is still shown, so that the page can say what this is for.
      expect(shown.wanted.map((want) => want.name)).toContain('WEATHER_API_KEY');
      expect(code(await set('WEATHER_API_KEY'))).toEqual([409, 'workspace_not_protected']);
      expect(code(await remove('WEATHER_API_KEY'))).toEqual([409, 'workspace_not_protected']);
      expect((await world.api('GET', '/api/workspace/secrets', { token: 'alice' })).body).toEqual({ available: false, secrets: [], wanted: expect.any(Array), connectors: [] });
    };
    for (const more of [{}, { protected: false }]) {
      expect((await report({ WEATHER_API_KEY: AT }, { more })).body).toEqual({ ok: true, stored: false });
      await isClosed();
    }
    // It has an update that separates its users, and later it runs without again.
    await report({ WEATHER_API_KEY: AT });
    expect(await list()).toMatchObject({ available: true, reason: null, secrets: [{ name: 'WEATHER_API_KEY' }] });
    await report({ WEATHER_API_KEY: AT }, { more: {} });
    await isClosed();
    expect(asked()).toEqual([]);
  });

  test('that never said whether it can needs an update when it is there, and to be started when it is not', async () => {
    expect(await list('bob')).toMatchObject({ available: false, reason: 'not_reported', workspace: { online: false } });
    expect(code(await set('WEATHER_API_KEY', undefined, 'bob'))).toEqual([409, 'workspace_offline']);
    expect(await list()).toMatchObject({ available: false, reason: 'not_reported', workspace: { online: true } });
    expect(code(await set('WEATHER_API_KEY'))).toEqual([409, 'workspace_not_protected']);
  });
});

describe("the runner's report", () => {
  test('is names, times and a key: anything that could carry a value is refused, and nothing is kept of it', async () => {
    const value = 'value-in-a-report-9a8b7c6d';
    const secrets = [{ name: 'WEATHER_API_KEY', updatedAt: AT }];
    const publicKey = key.publicJwk;
    const good = { secrets, publicKey, protected: true };
    for (const body of [
      { ...good, secrets: [{ ...secrets[0], value }] },
      { ...good, values: { WEATHER_API_KEY: value } },
      { ...good, secrets: [{ name: value.toUpperCase().replaceAll('-', '_'), updatedAt: value }] },
      { ...good, secrets: [{ name: 'PATH', updatedAt: AT }] },
      { ...good, secrets: [...secrets, ...secrets] },
      { ...good, publicKey: { ...publicKey, d: value } },
      { ...good, publicKey: null },
      { ...good, protected: 'yes' },
    ]) {
      const refused = await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body });
      expect(refused.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(refused.text).not.toContain(value);
    }
    expect((await world.api('PUT', '/api/workspace/secrets', { as: 'alice', body: good })).status).toBe(403);
    expect(await list()).toMatchObject({ reason: 'not_reported', secrets: [] });
  });

  test('is told to the pages when it says something new, and shown with who uses what', async () => {
    const page = await world.shell('alice');
    const told = () => page.events.filter((event) => event.event === 'secrets').map((event) => event.data);
    await report({ WEATHER_API_KEY: AT, UNUSED_KEY: AT });
    await report({ UNUSED_KEY: AT, WEATHER_API_KEY: AT });
    expect(told()).toEqual([{}]);
    const later = '2026-11-26T09:00:00.000Z';
    await report({ WEATHER_API_KEY: later, UNUSED_KEY: AT });
    expect(told()).toHaveLength(2);

    const wanted = [
      { name: 'FITNESS_CLIENT_ID', widgets: ['fitness'] },
      { name: 'FITNESS_REFRESH_TOKEN', widgets: ['fitness'] },
      { name: 'SHARED_TOKEN', widgets: ['fitness', 'weather'] },
    ];
    expect(await list()).toEqual({
      ...{ available: true, reason: null, wanted, publicKey: key.publicJwk, workspace: { online: true, lastSeen: expect.any(String) } },
      secrets: [
        { name: 'UNUSED_KEY', updatedAt: AT, usedBy: [] },
        { name: 'WEATHER_API_KEY', updatedAt: later, usedBy: ['weather'] },
      ],
    });
    // The workspace is told the names.
    const { body } = await world.api('GET', '/api/workspace/secrets', { token: 'alice' });
    expect(body).toEqual({ available: true, secrets: [{ name: 'UNUSED_KEY' }, { name: 'WEATHER_API_KEY' }], wanted, connectors: [] });
  });

  test('ends with its runner as far as the key goes: the names stay, and the next one has a key of its own', async () => {
    await report({ WEATHER_API_KEY: AT });
    runner.close();
    await expect.poll(() => list()).toMatchObject({ available: true, publicKey: null, workspace: { online: false }, secrets: [{ name: 'WEATHER_API_KEY' }] });
    expect(code(await set('WEATHER_API_KEY'))).toEqual([409, 'workspace_offline']);
    runner = await world.runner('alice');
    const { publicJwk } = runnerKey();
    await report({ WEATHER_API_KEY: AT }, { publicKey: publicJwk });
    expect((await list()).publicKey).toEqual(publicJwk);
  });

  test('is held against the draft for what is still wanted', async () => {
    await report();
    const refresh = { command: './r.mjs', every: '1h', secrets: ['GOOD_KEY', 'PATH', 'NODE_OPTIONS', 'lower'] };
    await upload('alice', boardFiles({ 'widgets/bad/index.html': '<p>bad</p>', 'widgets/bad/widget.json': JSON.stringify({ version: 1, title: 'Bad', refresh }) }));
    // Names that no secret has are left out, with a warning each.
    expect((await list()).wanted).toEqual([{ name: 'GOOD_KEY', widgets: ['bad'] }]);
    const { problems } = (await world.api('GET', '/api/check', { token: 'alice' })).body as { problems: { file: string; level: string }[] };
    expect(problems.filter((problem) => problem.file === 'widgets/bad/widget.json').map((problem) => problem.level)).toEqual(['warning', 'warning', 'warning']);
  });
});

describe('a value goes through the server', () => {
  test('and is nowhere in it: not in its files, its log, its events or its answers', async () => {
    const value = 'sk-test-ONLY-made-up-7e4f19c2d8b03a56';
    const page = await world.shell('alice');
    const answers: string[] = [];
    const call = async (...args: Parameters<World['api']>) => {
      const answer = await world.api(...args);
      answers.push(answer.text);
      return answer;
    };
    await report();
    const { publicKey } = (await call('GET', '/api/secrets', { as: 'alice' })).body as SecretsResponse;
    const encrypted = await encryptSecretValue(value, 'WEATHER_API_KEY', publicKey!);
    const sent = await call('PUT', '/api/secrets/WEATHER_API_KEY', { as: 'alice', body: encrypted });
    expect(sent.status).toBe(202);

    // The runner opens it with its key, and for this name alone.
    const [trigger] = triggers(runner, 'secret-set');
    expect(trigger).toEqual({ id: sent.body.trigger, type: 'secret-set', name: 'WEATHER_API_KEY', ...encrypted });
    expect(key.open('board-secret', 'WEATHER_API_KEY', trigger)).toBe(value);
    expect(() => key.open('board-secret', 'OTHER_NAME', trigger)).toThrow();
    expect(await world.answer('alice', trigger.id, true)).toBe(200);
    const heard = async (id: string) => (await page.waitFor((event) => event.event === 'trigger' && (event.data as { id: string }).id === id)).data;
    expect(await heard(trigger.id)).toEqual({ id: trigger.id, type: 'secret-set', ok: true, message: '', name: 'WEATHER_API_KEY' });
    await report({ WEATHER_API_KEY: AT });
    await call('GET', '/api/secrets', { as: 'alice' });
    await call('GET', '/api/workspace/secrets', { token: 'alice' });
    await call('GET', '/api/check', { token: 'alice' });

    const deleted = await call('DELETE', '/api/secrets/WEATHER_API_KEY', { as: 'alice' });
    expect(triggers(runner, 'secret-delete')).toEqual([{ id: deleted.body.trigger, type: 'secret-delete', name: 'WEATHER_API_KEY' }]);
    await world.answer('alice', deleted.body.trigger, true);
    await heard(deleted.body.trigger);

    const needles = [value, encrypted.ciphertext, encrypted.ciphertext.slice(0, 24), Buffer.from(value).toString('base64'), Buffer.from(value).toString('hex')];
    const files = fs.readdirSync(world.dataDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    expect(files.map((file) => path.basename(file))).toContain('hub.sqlite');
    const places = [...files.map((file) => [file, fs.readFileSync(file)] as const), ...[...world.log, ...answers, ...page.events.map((event) => JSON.stringify(event))].map((text) => [text.slice(0, 80), Buffer.from(text)] as const)];
    for (const [place, bytes] of places) for (const needle of needles) expect(bytes.includes(needle), `${needle.slice(0, 12)}… in ${place}`).toBe(false);
  });

  test('and what the runner says of it reaches the page', async () => {
    await report();
    const page = await world.shell('alice');
    const { trigger } = (await set('WEATHER_API_KEY')).body;
    const message = 'The value of WEATHER_API_KEY could not be decrypted with this workspace’s key. Reload the page and enter it again.';
    await world.answer('alice', trigger, false, message);
    const told = await page.waitFor((event) => event.event === 'trigger' && (event.data as { id: string }).id === trigger);
    expect(told.data).toEqual({ id: trigger, type: 'secret-set', ok: false, name: 'WEATHER_API_KEY', message });
  });
});
