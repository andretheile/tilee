// A workspace on a computer of the person's own: they pair it with a token that they make, replace and take
// away, with their password each time. How the board goes there and back is in boards/hub-board-ways.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { hubPerson, pair, unpair } from '../support/hub-board.ts';
import { Browser, createMailWorld, PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { runnerKey } from '../support/runner-key.ts';
import { invite, proven, signUp } from '../support/sign-up.ts';
import type { AgentsResponse, SecretsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

let world: MailWorld;
const start = async (env: Record<string, string> = {}, ...people: string[]) => {
  world = await createMailWorld({ env: { WORKSPACE_MODE: 'byo', ...env }, waits: { 'token-check': 50 } });
  for (const handle of people) {
    await hubPerson(world, handle);
    world.db.prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) SELECT id, ?, ?, created_at FROM users WHERE handle = ?').run(`${handle}@example.org`, `${handle}@example.org`, handle);
  }
};
afterEach(closeWorlds);

const TOKEN = '/api/me/workspace/token';
/** Every path about one's own workspace. */
const PATHS = [
  ['GET', '/api/me/workspace'],
  ['POST', TOKEN],
  ['DELETE', TOKEN],
  ['POST', '/api/me/workspace/request-managed'],
] as const;
const asks = (method: string, path: string, init: Record<string, unknown>) => world.api(method, path, { ...init, ...(method === 'GET' ? {} : { body: { password: PASSWORD } }) });
const workspace = async (as = 'alice') => (await world.api('GET', '/api/me/workspace', { as })).body;
/** Whether the server takes this token of a workspace. */
const holds = async (token: string) => (await world.api('GET', '/api/check', { token })).status === 200;

describe('the token', () => {
  it('is made, replaced and taken away with the password; the one before ends at once, with its connection', async () => {
    await start({}, 'alice');
    expect(await workspace()).toMatchObject({ mode: 'hub', serverMode: 'byo', hasToken: false, online: false, managedAvailable: false, managedSlotsLeft: 0 });
    const without = async (method: string, body: object) => {
      const { status, body: answered } = await world.api(method, TOKEN, { as: 'alice', body });
      return `${status} ${answered.error?.code}`;
    };
    expect([await without('POST', {}), await without('DELETE', {})]).toEqual(['400 password_required', '400 password_required']);
    expect((await workspace()).hasToken).toBe(false);
    // There is no other to ask for.
    expect((await world.api('POST', '/api/me/workspace/request-managed', { as: 'alice' })).body.error.code).toBe('managed_unavailable');

    const made = await asks('POST', TOKEN, { as: 'alice' });
    expect([made.status, made.body]).toEqual([201, expect.objectContaining({ token: expect.stringMatching(/^bw_[\w-]{43}$/), mode: 'byo' })]);
    const first: string = made.body.token;
    const runner = await world.events('/api/workspace/triggers', { token: first });
    expect(await workspace()).toMatchObject({ mode: 'byo', hasToken: true, ownToken: true, online: true });
    expect([await without('POST', {}), await without('POST', { password: 'wrong password here' })]).toEqual(['400 password_required', '401 bad_credentials']);
    expect(await holds(first)).toBe(true);

    const second = await pair(world, 'alice');
    await runner.ended;
    expect([await holds(first), await holds(second), (await workspace()).online]).toEqual([false, true, false]);
    expect([await without('DELETE', {}), await without('DELETE', { password: 'wrong password here' })]).toEqual(['400 password_required', '401 bad_credentials']);
    expect((await asks('DELETE', TOKEN, { as: 'alice' })).body).toEqual({ ok: true, mode: 'hub' });
    expect([await holds(second), (await workspace()).hasToken]).toEqual([false, false]);
  });

  it('is shown on their page at once, wherever that is open: whose computer it is on, and that it ended', async () => {
    await start({}, 'alice');
    const page = await world.shell('alice');
    const { body: made } = await asks('POST', TOKEN, { as: 'alice' });
    expect(made).toEqual({ token: expect.any(String), hubUrl: world.origin, createdAt: expect.any(String), mode: 'byo' });
    expect(await workspace()).toMatchObject({ tokenCreatedAt: made.createdAt });
    await Promise.all(['workspace', 'secrets', 'agents'].map((name) => page.waitFor(({ event }) => event === name)));
    const told = () => page.events.filter(({ event }) => event === 'workspace').map(({ data }) => data);
    expect(told()).toEqual([expect.objectContaining({ online: false, ownMachine: true })]);
    await unpair(world, 'alice');
    await page.waitFor(({ event, data }) => event === 'workspace' && !(data as { ownMachine?: true }).ownMachine);
    expect(told().at(-1)).toMatchObject({ online: false });
  });

  it('is made ten times a day at most, so that nobody fills a mailbox with what is said of it', async () => {
    await start({}, 'alice');
    for (let made = 0; made < 10; made++) await pair(world, 'alice');
    const refused = await asks('POST', TOKEN, { as: 'alice' });
    expect([refused.status, refused.body.error.code, Number(refused.headers.get('retry-after')) > 23 * 3600]).toEqual([429, 'too_many_tokens', true]);
    await world.pass(DAY_MS);
    await pair(world, 'alice');
  });

  it('is the business of the person on their page: not of a workspace, of another site, or of whoever acts for a page account', async () => {
    await start({ ADMINS: 'alice' }, 'alice');
    const token = await pair(world, 'alice');
    for (const [method, path] of PATHS) {
      expect([path, (await asks(method, path, {})).status, (await asks(method, path, { token })).status]).toEqual([path, 401, 403]);
      if (method !== 'GET') for (const more of [{ noOrigin: true }, { headers: { origin: 'https://evil.example' } }]) expect([path, (await asks(method, path, { as: 'alice', ...more })).status]).toEqual([path, 403]);
    }
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'club' } })).status).toBe(200);
    for (const [method, path] of PATHS) {
      const { status, body } = await asks(method, path, { as: 'alice' });
      expect([path, status, body.error.code]).toEqual([path, 403, 'acting_for_another']);
    }
    expect(world.db.prepare("SELECT 1 FROM workspace_tokens JOIN users ON users.id = user_id WHERE handle = 'club'").get()).toBeUndefined();
    expect(await holds(token)).toBe(true);
  });

  it('is told of when it is first used, by mail and on the board: whoever has the password could have made it', async () => {
    await start({}, 'alice');
    const token = await pair(world, 'alice');
    const notices = async () => (await world.api('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.filter(({ notice }: { notice?: string }) => notice === 'workspace').map(({ text }: { text: string }) => text);
    expect([await world.mailsTo('alice@example.org'), await notices()]).toEqual([[], []]);
    for (let i = 0; i < 2; i++) expect(await holds(token)).toBe(true);
    const mails = await world.mailsTo('alice@example.org');
    expect(mails.map(({ subject, text }) => [subject, text])).toEqual([[expect.stringContaining('A computer was connected'), expect.stringContaining('choose "Forgot your password?" on the sign-in page at once. A new password ends the key')]]);
    expect(await notices()).toEqual([expect.stringContaining('A computer was connected to your board')]);
  });

  it('goes when the board comes back to the server for a new password; one that the operator made stays', async () => {
    await start({}, 'alice', 'carl');
    const own = await pair(world, 'alice');
    const operators = await world.tokenFor('carl');
    for (const handle of ['alice', 'carl']) {
      const link = new URL(await world.admin('reset-password', handle)).pathname.split('/').at(-1);
      expect((await world.browser().api('POST', `/api/password-resets/${link}`, { password: 'another long password 2' })).status).toBe(200);
    }
    expect([await holds(own), await holds(operators)]).toEqual([false, true]);
  });
});

describe('who may have one', () => {
  it('whoever comes to a server that makes no workspaces: their board is on the server, and takes no place', async () => {
    await start({ MAX_WORKSPACES: '1' });
    const zoe = await proven(world, 'zoe@example.org', { code: await invite(world) });
    expect((await signUp(zoe, { handle: 'zoe' })).status).toBe(201);
    expect((await zoe.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'hub', hasToken: false });
    expect((await zoe.api('GET', '/api/onboarding')).body.workspace.state).toBe('ready');
    // The place is still there for another invitation.
    await invite(world);
    expect((await zoe.api('POST', TOKEN, { password: PASSWORD })).body.mode).toBe('byo');
  });

  it('nobody on a server that makes them all, where these paths are not to be found', async () => {
    world = await createMailWorld();
    const ann = await proven(world, 'ann@example.org', { code: await invite(world) });
    expect((await signUp(ann, { handle: 'ann' })).body.workspaceMode).toBe('provisioned');
    const operators = await world.tokenFor('ann');
    for (const [method, path] of PATHS.slice(0, 3)) {
      const { status, body } = await ann.api(method, path, method === 'GET' ? undefined : { password: PASSWORD });
      expect([method, status, body.error.code]).toEqual([method, 404, 'not_offered']);
    }
    expect(await holds(operators)).toBe(true);
  });

  it('nobody whose workspace the server made, also where others have their own', async () => {
    await start({ WORKSPACE_MODE: 'hybrid' }, 'dave');
    await world.workspace('dave', 'provisioned');
    const operators = await world.tokenFor('dave');
    expect(await workspace('dave')).toMatchObject({ mode: 'provisioned', hasToken: true, ownToken: false });
    for (const method of ['POST', 'DELETE']) {
      const { status, body } = await asks(method, TOKEN, { as: 'dave' });
      expect([method, status, body.error.code]).toEqual([method, 409, 'managed_workspace']);
    }
    expect(await holds(operators)).toBe(true);
  });

  it('until the operator makes a token for them, which ends theirs: the workspace is the server’s from then on', async () => {
    await start({}, 'alice');
    const own = await pair(world, 'alice');
    const { code, out, err } = await world.tryAdmin('workspace-token', 'alice');
    expect([code, out[0], err.join(' ')]).toEqual([0, expect.stringMatching(/^bw_/), expect.stringMatching(/ends the token "alice" made for a workspace of their own.*it is managed now/s)]);
    expect([await holds(own), await holds(out[0]!)]).toEqual([false, true]);
    expect((await asks('POST', TOKEN, { as: 'alice' })).body.error.code).toBe('managed_workspace');
  });

  it('a thief with their session alone cannot pair one', async () => {
    await start({}, 'alice');
    const alice = await world.signedIn('alice');
    const thief = new Browser(world, '192.0.2.66');
    for (const [name, value] of alice.cookies) thief.cookies.set(name, value);
    const refused = await thief.api('POST', TOKEN, {});
    expect([refused.status, refused.body.error.code, (await workspace()).hasToken]).toEqual([400, 'password_required', false]);
  });
});

describe('whether it keeps its agents apart from its secrets', () => {
  const report = async (token: string, isProtected: boolean) => expect((await world.api('PUT', '/api/workspace/secrets', { token, body: { secrets: [], publicKey: runnerKey().publicJwk, ...(isProtected ? { protected: true } : {}) } })).status).toBe(200);
  const secrets = async (as: string) => (await world.api<SecretsResponse>('GET', '/api/secrets', { as })).body;
  const agents = async (as: string) => (await world.api<AgentsResponse>('GET', '/api/agents', { as })).body;

  it('its runner says, and secrets are open or closed at once', async () => {
    await start({}, 'alice');
    const token = await pair(world, 'alice');
    await report(token, true);
    expect(await secrets('alice')).toMatchObject({ available: true, workspace: { ownMachine: true } });
    expect(await agents('alice')).toMatchObject({ separateUsers: true, workspace: { ownMachine: true } });
    await report(token, false);
    expect(await secrets('alice')).toMatchObject({ available: false, reason: 'not_protected' });
    expect((await agents('alice')).separateUsers).toBe(false);
  });

  it('what the runner of an earlier token said counts no more, nor what the operator marked', async () => {
    await start({}, 'alice', 'carl');
    await report(await pair(world, 'alice'), true);
    expect((await secrets('alice')).available).toBe(true);
    await world.pass(1000);
    const newer = await pair(world, 'alice');
    expect(await secrets('alice')).toMatchObject({ available: false, reason: 'not_reported' });
    await world.pass(1000);
    await report(newer, true);
    expect((await secrets('alice')).available).toBe(true);
    const marks = () => world.db.prepare('SELECT * FROM separate_users').all().length;
    await world.separateUsers('carl');
    expect(marks()).toBe(1);
    await pair(world, 'carl');
    expect(marks()).toBe(0);
  });

  it('of one that the server made, the operator says', async () => {
    await start({ WORKSPACE_MODE: 'hybrid' }, 'bob');
    await world.workspace('bob', 'provisioned');
    await report(await world.tokenFor('bob'), true);
    expect(await secrets('bob')).toMatchObject({ available: false, reason: 'not_protected' });
    expect((await secrets('bob')).workspace).not.toHaveProperty('ownMachine');
    await world.separateUsers('bob');
    expect((await secrets('bob')).available).toBe(true);
  });

  it('an open page hears of it when the operator takes back what they said, also right after the runner said its part', async () => {
    await start({ WORKSPACE_MODE: 'hybrid' }, 'bob');
    await world.workspace('bob', 'provisioned');
    await world.separateUsers('bob');
    await world.runner('bob');
    const page = await world.shell('bob');
    const heard = () => page.events.filter(({ event }) => event === 'agents').length;
    expect((await agents('bob')).separateUsers).toBe(false);
    await report(await world.tokenFor('bob'), true);
    expect([heard(), (await agents('bob')).separateUsers]).toEqual([1, true]);
    await world.separateUsers('bob', false);
    await waitFor(() => heard() === 2);
    expect((await agents('bob')).separateUsers).toBe(false);
  });
});

it('a board that comes back leaves nothing connected', async () => {
  await start({}, 'alice');
  const runner = await world.events('/api/workspace/triggers', { token: await pair(world, 'alice') });
  await unpair(world, 'alice');
  await runner.ended;
  await waitFor(async () => !(await world.online('alice')));
});
