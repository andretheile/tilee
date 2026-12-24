// The mailbox, the hub's part (MAILBOXES): the hub relays the user name and password the page sealed
// for the runner's key, waits for the runner's word, and keeps the server's name and dates only.
// Only a session connects, tries or removes it; an account without a workspace, or with one that does
// not run with separate users, gets none.
//
// The refusals come first. Then each trigger is relayed to a stand-in runner, which opens what the
// page sealed with its own key; what the hub keeps follows each answer. The last part looks for the
// user name, the password, the sealed bytes and the server's own words in everything the hub has.

import fs from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptMailbox } from '../../shell/src/login-crypto.ts';
import { MAILBOX_CIPHERTEXT_MAX_BYTES } from '@tilee/rules/mail';
import { hashPassword } from '../src/secrets.ts';
import type { MailboxAnswer, MailboxResponse, PostMessageResponse, SigninOptions } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { fakeEncrypted, runnerKey, type RunnerKey } from './runner-key.ts';
import { allFiles } from './secret-files.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;
let key: RunnerKey;

type Trigger = Record<string, any>;

const SERVER = 'imap.example.org';
const USER = 'ada.mailbox@example.org';
const PASSWORD = 'made-up-app-password-7c1e';
/** What a mail server might say on a refused sign-in; never anything the hub keeps or logs. */
const SERVER_WORDS = 'NO [AUTHENTICATIONFAILED] Invalid credentials (Failure) example-server-words';

const AT = '2026-12-13T08:00:00.000Z';
const report = (handle = 'alice', extra: Record<string, unknown> = { protected: true }, publicKey = key.publicJwk) =>
  world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey, ...extra } });

async function start(mailboxes = true): Promise<void> {
  world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, config: { mailboxes } });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    world.separateUsers(handle);
  }
  key = runnerKey();
}

afterEach(() => world.close());
afterAll(removeTempDirs);

const triggers = (type: string, stream = runner) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const sealed = (server = SERVER, user = USER, password = PASSWORD, publicKey = key.publicJwk) => encryptMailbox(server, user, password, publicKey);
const answer = (id: string, ok: boolean, message = '', messageSaid?: { code: string; values?: Record<string, unknown> }) =>
  world.request('POST', `/api/workspace/triggers/${id}/result`, { token: 'alice', body: { ok, message, ...(messageSaid ? { messageSaid } : {}) } });

/** Starts a person's request, plays the runner's answer to the trigger it sends, and gives the hub's answer. */
async function played(request: Promise<{ status: number; body: any }>, type: string, ok: boolean, message = '', said?: { code: string; values?: Record<string, unknown> }) {
  const before = triggers(type).length;
  const trigger = await waitFor(() => triggers(type)[before]);
  expect((await answer(trigger.id as string, ok, message, said)).status).toBe(200);
  const res = await request;
  return { trigger, res: res as { status: number; body: MailboxAnswer } };
}

describe('switched off', () => {
  beforeEach(() => start(false));

  it('no path exists, and the sign-in options say nothing of mailboxes', async () => {
    runner = await world.runner('alice');
    await report();
    for (const [method, path, body] of [
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', { server: SERVER, ...fakeEncrypted(40) }],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
    ] as const) {
      expect((await world.api(method, path, { as: 'alice', body })).status, `${method} ${path}`).toBe(404);
    }
    expect((await world.api('PUT', '/api/workspace/mailbox', { token: 'alice', body: { mailbox: null } })).status).toBe(404);
    expect(triggers('mail-set')).toEqual([]);
    const options = await world.api<SigninOptions>('GET', '/api/signin/options');
    expect(options.body.mailboxes).toBeUndefined();
  });
});

describe('who may connect, try and remove a mailbox (refusals first)', () => {
  beforeEach(async () => {
    await start();
    runner = await world.runner('alice');
    await report();
  });

  it('the sign-in options say the server offers it, and nothing of anyone', async () => {
    expect((await world.api<SigninOptions>('GET', '/api/signin/options')).body.mailboxes).toBe(true);
  });

  it('nobody without a session, no page of another site, no workspace token and no run token', async () => {
    const value = { server: SERVER, ...fakeEncrypted(40) };
    expect((await world.api('GET', '/api/mailbox')).status).toBe(401);
    expect((await world.api('PUT', '/api/mailbox', { body: value })).status).toBe(401);
    expect((await world.api('PUT', '/api/mailbox', { as: 'alice', body: value, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await world.api('DELETE', '/api/mailbox', { as: 'alice', noOrigin: true })).status).toBe(403);
    for (const [method, path, body] of [
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', value],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
    ] as const) {
      const res = await world.api(method, path, { token: 'alice', body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    // An assistant's run token: not these, and not the runner's own path either.
    const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Read my mail', conversation: 'assistant' } });
    const run = await waitFor(() => triggers('agent-run').find((t) => t.run === sent.body.run.id));
    for (const [method, path, body] of [
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', value],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
      ['PUT', '/api/workspace/mailbox', { mailbox: null }],
    ] as const) {
      const res = await world.api(method, path, { headers: { authorization: `Bearer ${run.runToken as string}` }, body });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(triggers('mail-set')).toEqual([]);
    expect(triggers('mail-test')).toEqual([]);
    expect(triggers('mail-delete')).toEqual([]);
  });

  it('an account whose board is kept on the hub has no workspace, and no mailbox', async () => {
    world.hub.context.server!.db.prepare(`UPDATE users SET workspace_mode = 'hub' WHERE id = '${idFor('bob')}'`).run();
    for (const [method, path, body] of [
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', { server: SERVER, ...(await sealed()) }],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
    ] as const) {
      const res = await world.api(method, path, { as: 'bob', body });
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(res.body).toMatchObject({ error: { code: 'no_workspace' } });
    }
  });

  it('a page account gets none: acting for it, every path refuses and no trigger goes out', async () => {
    const accounts = world.hub.context.server!.accounts;
    expect(accounts.createPageAccount('club', 'Club Example', idFor('alice'), 5).ok).toBe(true);
    world.separateUsers('club');
    const clubs = await world.runner('club');
    expect((await report('club')).status).toBe(200);
    const session = accounts.createSession(idFor('alice'));
    accounts.setActingAs(session, idFor('club'));
    const cookie = { cookie: `${(await import('../src/auth.ts')).sessionCookieName(world.hub.config)}=${session}` };
    for (const [method, path, body] of [
      ['GET', '/api/mailbox', undefined],
      ['PUT', '/api/mailbox', { server: SERVER, ...(await sealed()) }],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
    ] as const) {
      const res = await world.api(method, path, { headers: cookie, body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body).toMatchObject({ error: { code: 'mailbox_not_for_page_account' } });
    }
    expect(triggers('mail-set', clubs)).toEqual([]);
    expect(triggers('mail-test', clubs)).toEqual([]);
    expect(triggers('mail-delete', clubs)).toEqual([]);
    // Her own, from her own session, as before.
    expect((await world.api('GET', '/api/mailbox', { as: 'alice' })).status).toBe(200);
  });

  it('a workspace without separate users gets none; one offline is said so, as for secrets', async () => {
    // bob's runner says it does not keep secrets out of the agents' reach.
    const bobs = await world.runner('bob');
    expect((await report('bob', {}, runnerKey().publicJwk)).status).toBe(200);
    const unprotected = await world.api('PUT', '/api/mailbox', { as: 'bob', body: { server: SERVER, ...(await sealed()) } });
    expect(unprotected.status).toBe(409);
    expect(unprotected.body).toMatchObject({ error: { code: 'workspace_not_protected' } });
    const view = await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'bob' });
    expect(view.body).toMatchObject({ available: false, reason: 'not_protected', mailbox: null, publicKey: null });
    expect(triggers('mail-set', bobs)).toEqual([]);
    // alice's runner went away after it reported.
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    for (const [method, path, body] of [
      ['PUT', '/api/mailbox', { server: SERVER, ...(await sealed()) }],
      ['POST', '/api/mailbox/test', undefined],
      ['DELETE', '/api/mailbox', undefined],
    ] as const) {
      const res = await world.api(method, path, { as: 'alice', body });
      expect(res.status, `${method} ${path}`).toBe(409);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: { code: method === 'POST' ? 'no_mailbox' : 'workspace_offline' } });
    }
    const offline = await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' });
    expect(offline.body).toMatchObject({ available: true, mailbox: null, publicKey: null, workspace: { online: false } });
  });

  it('limits: the server is a host name, the body is the sealed fields and nothing else, and of a bounded size', async () => {
    const good = await sealed();
    const cases: [unknown, number, string][] = [
      [{ ...good, server: 'IMAP.Example.org' }, 400, 'invalid_server'],
      [{ ...good, server: '127.0.0.1' }, 400, 'invalid_server'],
      [{ ...good, server: 'imap.example.org:143' }, 400, 'invalid_server'],
      [{ ...good, server: undefined }, 400, 'invalid_server'],
      [{ ...good, server: SERVER, user: USER }, 400, 'invalid_mailbox'],
      [{ server: SERVER, ...fakeEncrypted(MAILBOX_CIPHERTEXT_MAX_BYTES + 3) }, 413, 'mailbox_too_large'],
      [['not', 'an', 'object'], 400, 'invalid_mailbox'],
    ];
    for (const [body, status, code] of cases) {
      const res = await world.api('PUT', '/api/mailbox', { as: 'alice', body });
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(status);
      expect(res.body).toMatchObject({ error: { code } });
    }
    const huge = await world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...good, pad: 'x'.repeat(9000) } });
    expect(huge.status).toBe(413);
    expect(triggers('mail-set')).toEqual([]);
    // The runner's own path takes its report and nothing else.
    for (const body of [
      { refused: true },
      {},
      { mailbox: { server: 'IMAP.Example.org', setAt: AT, refused: false } },
      { mailbox: { server: SERVER, setAt: 'yesterday', refused: false } },
      { mailbox: { server: SERVER, setAt: AT, refused: 'no' } },
      { mailbox: { server: SERVER, setAt: AT, refused: false, user: USER } },
      { mailbox: null, more: 1 },
    ]) {
      expect((await world.api('PUT', '/api/workspace/mailbox', { token: 'alice', body })).status).toBe(400);
    }
  });
});

describe('the triggers and what the hub keeps', () => {
  let page: EventStream;
  beforeEach(async () => {
    await start();
    runner = await world.runner('alice');
    await report();
    page = await world.shell('alice');
  });

  const kept = () => world.hub.context.server!.db.prepare('SELECT * FROM mailboxes').all().map((r) => ({ ...r }));
  const mailboxEvents = () => page.events.filter((e) => e.event === 'mailbox').length;

  it('connecting relays the sealed sign-in, which the runner opens with its key; the hub keeps the server and the time once it took it', async () => {
    const view = await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' });
    expect(view.body).toMatchObject({ available: true, reason: null, mailbox: null, publicKey: key.publicJwk, workspace: { online: true } });
    const body = { server: SERVER, ...(await sealed()) };
    const { trigger, res } = await played(world.api('PUT', '/api/mailbox', { as: 'alice', body }), 'mail-set', true);
    expect(Object.keys(trigger).sort()).toEqual(['ciphertext', 'ephemeralKey', 'id', 'iv', 'server', 'type']);
    expect(trigger.server).toBe(SERVER);
    expect(JSON.parse(key.open('board-mail', SERVER, trigger as never))).toEqual({ user: USER, password: PASSWORD });
    // Sealed for this server: under another name it does not open.
    expect(() => key.open('board-mail', 'imap.example.net', trigger as never)).toThrow();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, message: '', mailbox: { server: SERVER, refused: false } });
    expect(Date.parse(res.body.mailbox!.setAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(kept()).toEqual([{ user_id: idFor('alice'), server: SERVER, set_at: res.body.mailbox!.setAt, refused_at: null }]);
    await waitFor(() => (mailboxEvents() > 0 ? true : undefined));
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' })).body.mailbox).toEqual(res.body.mailbox);
    // bob sees nothing of it.
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'bob' })).body.mailbox).toBeNull();
    // Connecting again replaces it, and clears a refusal with it.
    world.hub.context.server!.db.prepare(`UPDATE mailboxes SET refused_at = ? WHERE user_id = '${idFor('alice')}'`).run(AT);
    const again = await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: 'imap.example.net', ...(await sealed('imap.example.net')) } }), 'mail-set', true);
    expect(again.res.body.mailbox).toMatchObject({ server: 'imap.example.net', refused: false });
    expect(kept()).toHaveLength(1);
  });

  it('a sign-in the runner did not take is not kept, and its sentence comes back with its code', async () => {
    const said = { code: 'mail.not_decrypted' };
    const { res } = await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } }), 'mail-set', false, 'could not be decrypted', said);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: false, message: 'could not be decrypted', messageSaid: said, mailbox: null });
    expect(kept()).toEqual([]);
  });

  it('Test: its answer comes back; a refused password is marked, a good one clears it, and a runner without one makes the hub forget', async () => {
    await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } }), 'mail-set', true);
    const refused = await played(world.api('POST', '/api/mailbox/test', { as: 'alice' }), 'mail-test', false, 'The mail server refused the user name or password.', { code: 'mail.failed.auth' });
    expect(Object.keys(refused.trigger).sort()).toEqual(['id', 'type']);
    expect(refused.res.body).toMatchObject({ ok: false, messageSaid: { code: 'mail.failed.auth' }, mailbox: { server: SERVER, refused: true } });
    const wait = await played(world.api('POST', '/api/mailbox/test', { as: 'alice' }), 'mail-test', false, 'try again in 42 seconds', { code: 'mail.test_wait', values: { n: 42 } });
    expect(wait.res.body).toMatchObject({ ok: false, messageSaid: { code: 'mail.test_wait', values: { n: 42 } }, mailbox: { refused: true } });
    const good = await played(world.api('POST', '/api/mailbox/test', { as: 'alice' }), 'mail-test', true, `${SERVER} took the sign-in`, { code: 'mail.test_ok', values: { server: SERVER } });
    expect(good.res.body).toMatchObject({ ok: true, mailbox: { refused: false } });
    const gone = await played(world.api('POST', '/api/mailbox/test', { as: 'alice' }), 'mail-test', false, 'No mailbox is connected.', { code: 'mail.not_connected' });
    expect(gone.res.body).toMatchObject({ ok: false, mailbox: null });
    expect(kept()).toEqual([]);
  });

  const held = (handle: string, mailbox: { server: string; setAt: string; refused: boolean } | null) => world.api('PUT', '/api/workspace/mailbox', { token: handle, body: { mailbox } });

  it("the runner's report of what it holds is the row: a refusal at an agent's use, a mailbox the hub did not know, none; the page hears each", async () => {
    await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } }), 'mail-set', true);
    let before = mailboxEvents();
    expect((await held('alice', { server: SERVER, setAt: AT, refused: true })).status).toBe(200);
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' })).body.mailbox).toEqual({ server: SERVER, setAt: AT, refused: true });
    await waitFor(() => (mailboxEvents() > before ? true : undefined));
    // The same report again changes nothing, and the time of the refusal stays the first one.
    const first = kept()[0]!.refused_at;
    before = mailboxEvents();
    expect((await held('alice', { server: SERVER, setAt: AT, refused: true })).status).toBe(200);
    expect(kept()[0]!.refused_at).toBe(first);
    // A runner that holds none: the hub forgets its row.
    expect((await held('alice', null)).status).toBe(200);
    expect(kept()).toEqual([]);
    await waitFor(() => (mailboxEvents() > before ? true : undefined));
    // One the hub did not know (a runner's file from before a new token): the row follows it.
    expect((await held('alice', { server: 'imap.example.net', setAt: AT, refused: false })).status).toBe(200);
    expect(kept()).toEqual([{ user_id: idFor('alice'), server: 'imap.example.net', set_at: AT, refused_at: null }]);
    // bob's runner reports bob's only.
    expect((await held('bob', { server: SERVER, setAt: AT, refused: true })).status).toBe(200);
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' })).body.mailbox).toMatchObject({ server: 'imap.example.net', refused: false });
  });

  it('Remove forgets it once the runner did; a trigger not answered in time keeps what was there', async () => {
    await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } }), 'mail-set', true);
    const refused = await played(world.api('DELETE', '/api/mailbox', { as: 'alice' }), 'mail-delete', false, 'not now');
    expect(refused.res.body).toMatchObject({ ok: false, mailbox: { server: SERVER } });
    const { trigger, res } = await played(world.api('DELETE', '/api/mailbox', { as: 'alice' }), 'mail-delete', true);
    expect(Object.keys(trigger).sort()).toEqual(['id', 'type']);
    expect(res.body).toEqual({ ok: true, message: '', mailbox: null });
    expect(kept()).toEqual([]);
  });
});

describe('a new workspace token', () => {
  it('the row is what the new runner reports, not a special forgetting', async () => {
    world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, config: { mailboxes: true, workspaceMode: 'byo' } });
    world.addUser('alice');
    world.separateUsers('alice');
    key = runnerKey();
    runner = await world.runner('alice');
    await report();
    await played(world.api('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } }), 'mail-set', true);
    const kept = () => world.hub.context.server!.db.prepare('SELECT * FROM mailboxes').all();
    world.hub.context.server!.db.prepare(`UPDATE users SET password = ?, workspace_mode = 'byo' WHERE id = '${idFor('alice')}'`).run(await hashPassword('the account password of alice'));
    const made = await world.api('POST', '/api/me/workspace/token', { as: 'alice', body: { password: 'the account password of alice' } });
    expect(made.status, made.text).toBe(201);
    // The runner of the old token is gone; until the new one reports, the hub keeps what it had.
    expect(kept()).toHaveLength(1);
    const token = (made.body as { token: string }).token;
    const held = (mailbox: unknown) => world.api('PUT', '/api/workspace/mailbox', { headers: { authorization: `Bearer ${token}` }, body: { mailbox } });
    // The new runner's file still holds it: the page shows it.
    expect((await held({ server: SERVER, setAt: AT, refused: false })).status).toBe(200);
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' })).body.mailbox).toEqual({ server: SERVER, setAt: AT, refused: false });
    // A runner without one: the page shows none.
    expect((await held(null)).status).toBe(200);
    expect((await world.api<MailboxResponse>('GET', '/api/mailbox', { as: 'alice' })).body.mailbox).toBeNull();
  });
});

describe('a short wait for the runner', () => {
  it('a trigger not answered in time is said with the hub’s sentence, and nothing is kept', async () => {
    world = await createWorld({ triggerTimeoutMs: 200, routineTickMs: 0, config: { mailboxes: true } });
    world.addUser('alice');
    world.separateUsers('alice');
    key = runnerKey();
    runner = await world.runner('alice');
    await report();
    const res = await world.api<MailboxAnswer>('PUT', '/api/mailbox', { as: 'alice', body: { server: SERVER, ...(await sealed()) } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, messageSaid: { code: 'trigger.timeout' }, mailbox: null });
  });
});

describe('the account goes, and what nobody may find', () => {
  it('deleting the account removes what the hub kept; no log line, file or answer holds the user name, the password, the sealed bytes or the server’s words', async () => {
    world = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0, config: { mailboxes: true }, deletionTimes: { logoutMs: 50, syncMs: 50, keepMs: 0, checkpointMs: 50 } });
    world.addUser('alice');
    world.addUser('bob');
    world.separateUsers('alice');
    key = runnerKey();
    runner = await world.runner('alice');
    await report();
    const body = { server: SERVER, ...(await sealed()) };
    const { res } = await played(world.api('PUT', '/api/mailbox', { as: 'alice', body }), 'mail-set', true);
    const answers = [JSON.stringify(res.body)];
    answers.push(JSON.stringify((await played(world.api('POST', '/api/mailbox/test', { as: 'alice' }), 'mail-test', false, SERVER_WORDS)).res.body));
    expect((await world.api('PUT', '/api/workspace/mailbox', { token: 'alice', body: { mailbox: { server: SERVER, setAt: AT, refused: true } } })).status).toBe(200);
    const db = world.hub.context.server!.db;
    expect(db.prepare('SELECT COUNT(*) AS n FROM mailboxes').get()).toEqual({ n: 1 });
    // The pending triggers keep the server's name only.
    for (const words of [USER, PASSWORD, body.ciphertext, SERVER_WORDS]) {
      for (const line of world.log) expect(line).not.toContain(words);
    }
    for (const words of [USER, PASSWORD, body.ciphertext]) for (const text of answers) expect(text).not.toContain(words);
    // Nothing of them in the database's files (the server's words passed through an answer, never kept).
    for (const file of allFiles(world.dataDir)) {
      const bytes = fs.readFileSync(file);
      for (const words of [USER, PASSWORD, body.ciphertext, SERVER_WORDS]) expect(bytes.includes(Buffer.from(words)), `${file}: ${words.slice(0, 12)}`).toBe(false);
    }
    db.prepare(`UPDATE users SET password = ? WHERE id = '${idFor('alice')}'`).run(await hashPassword('the account password of alice'));
    const deleted = await world.api('DELETE', '/api/me', { as: 'alice', body: { password: 'the account password of alice', handle: 'alice' } });
    expect(deleted.status, deleted.text).toBe(202);
    await waitFor(() => ((db.prepare(`SELECT COUNT(*) AS n FROM users WHERE id = '${idFor('alice')}'`).get() as { n: number }).n === 0 ? true : undefined), 8000);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mailboxes').get()).toEqual({ n: 0 });
  });
});
