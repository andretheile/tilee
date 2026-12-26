// The mailbox that a person connects for their assistant (MAILBOXES). The page encrypts the user name and the
// password for the runner, which alone has them; the server keeps the name of the mail server and two dates.

import fs from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { encryptMailbox } from '../../../shell/src/server/login-crypto.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal } from '../support/database-world.ts';
import { fakeEncrypted, runnerKey, type RunnerKey } from '../support/runner-key.ts';
import { allFiles } from '../support/secret-files.ts';
import type { MailboxAnswer, MailboxResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const SERVER = 'imap.example.org';
const USER = 'ada.mailbox@example.org';
const PASSWORD = 'made-up-app-password-7c1e';
/** What a mail server might say of them. */
const SERVERS_WORDS = 'NO [AUTHENTICATIONFAILED] Invalid credentials (Failure) example-server-words';
const NOW = '2026-12-13T08:00:00.000Z';
const EARLIER = '2026-12-01T09:30:00.000Z';

let world: World;
let runner: EventStream;
let key: RunnerKey;

async function setUp({ mailboxes = 'on', waits = {} }: { mailboxes?: string; waits?: Record<string, number> } = {}): Promise<void> {
  world = await createWorld({ at: NOW, waits, env: { MAILBOXES: mailboxes } });
  key = runnerKey();
  for (const handle of ['alice', 'bob']) {
    await world.addUser(handle);
    await world.separateUsers(handle);
  }
  runner = await world.runner('alice');
  await reports('alice');
}
beforeEach(() => setUp());
afterEach(closeWorlds);

const reports = (handle: string, more: object = { protected: true }) => world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: key.publicJwk, ...more } });
const sealed = async (server = SERVER) => ({ server, ...(await encryptMailbox(server, USER, PASSWORD, key.publicJwk)) });
const view = async (as = 'alice') => (await world.api<MailboxResponse>('GET', '/api/mailbox', { as })).body;
const holds = (mailbox: unknown, handle = 'alice') => world.api('PUT', '/api/workspace/mailbox', { token: handle, body: { mailbox } });

/** Everything a person asks of a mailbox, with a body that is right. */
const ASKS = [
  ['GET', '/api/mailbox', undefined],
  ['PUT', '/api/mailbox', { server: SERVER, ...fakeEncrypted(40) }],
  ['POST', '/api/mailbox/test', undefined],
  ['DELETE', '/api/mailbox', undefined],
] as const;

type Said = { code: string; values?: Record<string, unknown> };
/** Alice asks for something, and her runner answers what it was told. */
async function asks(method: string, path: string, body: unknown, type: string, ok: boolean, message = '', messageSaid?: Said): Promise<{ trigger: any; answer: MailboxAnswer }> {
  const before = triggers(runner, type).length;
  const asked = world.api<MailboxAnswer>(method, path, { as: 'alice', body });
  const trigger = await waitFor(() => triggers(runner, type)[before]);
  expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'alice', body: { ok, message, ...(messageSaid ? { messageSaid } : {}) } })).status).toBe(200);
  const { status, body: answer, text } = await asked;
  expect(status, text).toBe(200);
  return { trigger, answer };
}
const connects = async (server = SERVER) => asks('PUT', '/api/mailbox', await sealed(server), 'mail-set', true);
const tests = (ok: boolean, message: string, said: Said) => asks('POST', '/api/mailbox/test', undefined, 'mail-test', ok, message, said);

test('the runner gets what the page encrypted, and the server keeps the name once the runner took it', async () => {
  const page = await world.shell('alice');
  expect(await view()).toMatchObject({ available: true, reason: null, mailbox: null, publicKey: key.publicJwk, workspace: { online: true } });
  const { trigger, answer } = await connects();
  expect(Object.keys(trigger).sort()).toEqual(['ciphertext', 'ephemeralKey', 'id', 'iv', 'server', 'type']);
  expect(JSON.parse(key.open('board-mail', SERVER, trigger))).toEqual({ user: USER, password: PASSWORD });
  // It is for this server: under another name it does not open.
  expect(() => key.open('board-mail', 'imap.example.net', trigger)).toThrow();
  const mailbox = { server: SERVER, setAt: NOW, refused: false };
  expect(answer).toEqual({ ok: true, message: '', mailbox });
  await page.waitFor((event) => event.event === 'mailbox');
  expect([(await view()).mailbox, (await view('bob')).mailbox]).toEqual([mailbox, null]);
  // Another one takes its place.
  await world.pass(1000);
  expect((await connects('imap.example.net')).answer.mailbox).toEqual({ server: 'imap.example.net', setAt: '2026-12-13T08:00:01.000Z', refused: false });
  // The pages hear of the mailbox, and not of what the runner was asked.
  expect(page.events.filter((event) => event.event === 'trigger')).toEqual([]);
});

test('what the runner does not take is not kept, and its sentence comes back', async () => {
  const said = { code: 'mail.not_decrypted' };
  expect((await asks('PUT', '/api/mailbox', await sealed(), 'mail-set', false, 'could not be decrypted', said)).answer).toEqual({ ok: false, message: 'could not be decrypted', messageSaid: said, mailbox: null });
  expect((await view()).mailbox).toBeNull();
});

test('a test says whether the server takes the password, and that there is none', async () => {
  expect(refusal(await world.api('POST', '/api/mailbox/test', { as: 'alice' }))).toEqual([409, 'no_mailbox']);
  await connects();
  const refused = await tests(false, 'The mail server refused the user name or password.', { code: 'mail.failed.auth' });
  expect(Object.keys(refused.trigger).sort()).toEqual(['id', 'type']);
  expect(refused.answer).toMatchObject({ ok: false, messageSaid: { code: 'mail.failed.auth' }, mailbox: { server: SERVER, refused: true } });
  const wait = { code: 'mail.test_wait', values: { n: 42 } };
  expect((await tests(false, 'try again in 42 seconds', wait)).answer).toMatchObject({ ok: false, messageSaid: wait, mailbox: { refused: true } });
  expect((await tests(true, 'taken', { code: 'mail.test_ok', values: { server: SERVER } })).answer).toMatchObject({ ok: true, mailbox: { refused: false } });
  expect((await tests(false, 'No mailbox is connected.', { code: 'mail.not_connected' })).answer).toMatchObject({ ok: false, mailbox: null });
  expect((await view()).mailbox).toBeNull();
});

test('it is removed once the runner forgot it', async () => {
  await connects();
  const forgets = (ok: boolean) => asks('DELETE', '/api/mailbox', undefined, 'mail-delete', ok);
  expect((await forgets(false)).answer).toMatchObject({ ok: false, mailbox: { server: SERVER } });
  const { trigger, answer } = await forgets(true);
  expect(Object.keys(trigger).sort()).toEqual(['id', 'type']);
  expect(answer).toEqual({ ok: true, message: '', mailbox: null });
});

test('what the runner says that it holds is what the server keeps', async () => {
  const page = await world.shell('alice');
  const heard = async (does: Promise<{ status: number }>) => {
    const before = page.events.filter((event) => event.event === 'mailbox').length;
    expect((await does).status).toBe(200);
    await world.caughtUp();
    return page.events.filter((event) => event.event === 'mailbox').length - before;
  };
  await connects();
  await world.caughtUp();
  // The server refused the password when the assistant used it.
  const refused = { server: SERVER, setAt: EARLIER, refused: true };
  expect(await heard(holds(refused))).toBe(1);
  expect((await view()).mailbox).toEqual(refused);
  expect(await heard(holds(refused)), 'the same again').toBe(0);
  expect(await heard(holds(null))).toBe(1);
  expect((await view()).mailbox).toBeNull();
  // One from before the workspace had a new token.
  const other = { server: 'imap.example.net', setAt: EARLIER, refused: false };
  expect(await heard(holds(other))).toBe(1);
  expect(await heard(holds(refused, 'bob')), "another's").toBe(0);
  expect((await view()).mailbox).toEqual(other);
  for (const body of [{ refused: true }, {}, { mailbox: null, more: 1 }]) expect((await world.api('PUT', '/api/workspace/mailbox', { token: 'alice', body })).status).toBe(400);
  for (const mailbox of [{ ...refused, server: 'IMAP.Example.org' }, { ...refused, setAt: 'yesterday' }, { ...refused, refused: 'no' }, { ...refused, user: USER }]) expect((await holds(mailbox)).status).toBe(400);
  expect((await view()).mailbox).toEqual(other);
});

test('only a person has one, for their own account, in a workspace that keeps secrets and is there', async () => {
  for (const [method, path, body] of ASKS) {
    const what = `${method} ${path}`;
    expect((await world.api(method, path, { body })).status, what).toBe(401);
    expect(refusal(await world.api(method, path, { token: 'alice', body })), what).toEqual([403, 'token_not_allowed']);
    if (method !== 'GET') expect((await world.api(method, path, { as: 'alice', body, headers: { origin: 'https://evil.example' } })).status, what).toBe(403);
  }
  // Bob's workspace says that it has no separate users.
  await world.runner('bob');
  await reports('bob', {});
  expect(refusal(await world.api('PUT', '/api/mailbox', { as: 'bob', body: await sealed() }))).toEqual([409, 'workspace_not_protected']);
  expect(await view('bob')).toMatchObject({ available: false, reason: 'not_protected', mailbox: null, publicKey: null });
  // Alice's goes away.
  await connects();
  runner.close();
  await expect.poll(async () => (await view()).workspace.online).toBe(false);
  for (const [method, path, body] of ASKS.slice(1)) expect(refusal(await world.api(method, path, { as: 'alice', body })), `${method} ${path}`).toEqual([409, 'workspace_offline']);
  expect(await view()).toMatchObject({ available: true, mailbox: { server: SERVER }, publicKey: null });
});

test('without a workspace nobody reads one', async () => {
  await world.workspace('bob', 'hub');
  for (const [method, path, body] of ASKS) expect(refusal(await world.api(method, path, { as: 'bob', body })), `${method} ${path}`).toEqual([409, 'no_workspace']);
});

test('a server is the name of a host, and the rest is what the page encrypted', async () => {
  const good = await sealed();
  for (const server of ['IMAP.Example.org', '127.0.0.1', 'imap.example.org:143', undefined, 7]) expect(refusal(await world.api('PUT', '/api/mailbox', { as: 'alice', body: { ...good, server } })), String(server)).toEqual([400, 'invalid_server']);
  for (const [body, status, code] of [
    [{ ...good, user: USER }, 400, 'invalid_mailbox'],
    [['not', 'an', 'object'], 400, 'invalid_mailbox'],
    [{ server: SERVER, ...fakeEncrypted(4096 + 3) }, 413, 'mailbox_too_large'],
    [{ ...good, pad: 'x'.repeat(9000) }, 413, 'mailbox_too_large'],
  ] as const) {
    expect(refusal(await world.api('PUT', '/api/mailbox', { as: 'alice', body }))).toEqual([status, code]);
  }
  expect(triggers(runner, 'mail-set')).toEqual([]);
});

test('a server that does not offer them has no such address', async () => {
  await setUp({ mailboxes: 'off' });
  for (const [method, path, body] of ASKS) expect((await world.api(method, path, { as: 'alice', body })).status, `${method} ${path}`).toBe(404);
  expect((await holds(null)).status).toBe(404);
});

test('a runner that says nothing in time changes nothing', async () => {
  await setUp({ waits: { trigger: 200 } });
  const { status, body } = await world.api<MailboxAnswer>('PUT', '/api/mailbox', { as: 'alice', body: await sealed() });
  expect([status, body]).toEqual([200, { ok: false, message: expect.any(String), messageSaid: { code: 'trigger.timeout', values: { n: expect.any(Number) } }, mailbox: null }]);
});

test('nothing of the user name, the password and what the mail server said is in a log or a file', async () => {
  const body = await sealed();
  await asks('PUT', '/api/mailbox', body, 'mail-set', true);
  const { answer } = await asks('POST', '/api/mailbox/test', undefined, 'mail-test', false, SERVERS_WORDS);
  await world.settled();
  const hidden = [USER, PASSWORD, body.ciphertext, SERVERS_WORDS];
  for (const words of hidden.slice(0, 3)) expect(JSON.stringify(answer)).not.toContain(words);
  const files = allFiles(world.dataDir).map((file) => [file, fs.readFileSync(file)] as const);
  for (const words of hidden) {
    expect(world.log.join('\n')).not.toContain(words);
    for (const [file, bytes] of files) expect(bytes.includes(words), file).toBe(false);
  }
});
