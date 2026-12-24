// Administrators and invitations: the settings, who may use the paths and who gets nothing from them,
// the places with accounts of long standing and invitations in every state, the note, withdrawing,
// the retry path without a provisioner, accepting an invitation, the event to the administrators'
// streams, and the admin CLI.

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INVITATION_KEEP_MS } from '../src/accounts.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig, serverName } from '../src/config.ts';
import type { HubConfig } from '../src/config.ts';
import type { AdminAccountsResponse, NewAccountsResponse, NewInvitationResponse } from '../src/shared/types.ts';
import { cookiesFrom, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;
const PASSWORD = 'correct horse battery staple';

async function setUp(config: Partial<HubConfig> = {}): Promise<void> {
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 400, config: { admins: ['root', 'club'], maxWorkspaces: 8, ...config } });
  // root is an administrator; alice and bob are not. All three are accounts of long standing: each has
  // a workspace, and the records of their invites ended long ago.
  for (const handle of ['root', 'alice', 'bob']) {
    world.addUser(handle);
    world.tokenFor(handle);
  }
  const db = new DatabaseSync(path.join(world.hub.config.dataDir, 'hub.sqlite'));
  db.exec('DELETE FROM invites');
  db.close();
}

beforeEach(() => setUp());
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
const list = async (as = 'root') => (await world.api<NewAccountsResponse>('GET', '/api/admin/new-accounts', { as })).body;
const make = (note?: unknown, as = 'root') => world.api<NewInvitationResponse & { error: { code: string } }>('POST', '/api/admin/invitations', { as, body: note === undefined ? {} : { note } });
const withdraw = (id: string, as = 'root') => world.api('DELETE', `/api/admin/invitations/${id}`, { as });
const codeOf = (link: string) => link.split('/').at(-1)!;

/** Accepts an invitation as a stranger would, in the page; returns the new account's cookie. */
async function accept(code: string, handle: string, name = 'New Person'): Promise<{ status: number; body: any; cookie: string }> {
  const res = await world.request('POST', `/api/invites/${code}/accept`, { body: { handle, name, password: PASSWORD } });
  return { status: res.status, body: await res.json(), cookie: cookiesFrom(res).cookie };
}

/** A request with a cookie the world does not know (an account made by an invitation, or a second session). */
async function withCookie(cookie: string, method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await world.request(method, url, { headers: { cookie }, body });
  return { status: res.status, body: await res.json() };
}

const database = () => new DatabaseSync(path.join(world.hub.config.dataDir, 'hub.sqlite'));

/** Lets an open invitation run out a moment ago. */
function expireNow(id: string): void {
  const db = database();
  db.prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 5).toISOString(), id);
  db.close();
}

/** A world on the same data with other settings, as after a change of the hub's settings and a restart; the same people signed in. */
async function restart(config: Partial<HubConfig>): Promise<void> {
  const dataDir = world.hub.config.dataDir;
  await world.close();
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 400, config: { admins: ['root', 'club'], maxWorkspaces: 8, ...config, dataDir } });
  for (const handle of ['root', 'alice', 'bob']) world.session(handle);
}

/** Moves an invitation's times into the past, as if it had been made `ms` ago. */
function age(id: string, ms: number): void {
  const db = database();
  const shift = (iso: string | null) => (iso === null ? null : new Date(Date.parse(iso) - ms).toISOString());
  const row = db.prepare('SELECT created_at, expires_at, used_at, withdrawn_at FROM invites WHERE id = ?').get(id) as Record<string, string | null>;
  db.prepare('UPDATE invites SET created_at = ?, expires_at = ?, used_at = ?, withdrawn_at = ? WHERE id = ?').run(
    shift(row.created_at!),
    shift(row.expires_at!),
    shift(row.used_at!),
    shift(row.withdrawn_at!),
    id,
  );
  db.close();
}

describe('the settings', () => {
  it('ADMINS are handles in any case, MAX_WORKSPACES is 8 and REGISTRATION invite by default', () => {
    const plain = loadConfig({ MODE: 'server' }, []);
    expect(plain).toMatchObject({ admins: [], maxWorkspaces: 8, registration: 'invite' });
    expect(loadConfig({ ADMINS: ' Thea, anna ,,thea' }, []).admins).toEqual(['thea', 'anna']);
    expect(() => loadConfig({ ADMINS: 'thea,not valid' }, [])).toThrow(/ADMINS/);
    expect(loadConfig({ MAX_WORKSPACES: '3', REGISTRATION: 'Closed' }, [])).toMatchObject({ maxWorkspaces: 3, registration: 'closed' });
    expect(loadConfig({ REGISTRATION: 'Open' }, [])).toMatchObject({ registration: 'open' });
    expect(() => loadConfig({ MAX_WORKSPACES: 'many' }, [])).toThrow(/MAX_WORKSPACES/);
    expect(() => loadConfig({ REGISTRATION: 'public' }, [])).toThrow(/REGISTRATION/);
  });

  it('a page account named in ADMINS is ignored, and the log says so once at start', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    await restart({});
    expect(world.log.filter((line) => line.includes('"club"'))).toEqual(['ADMINS names "club", a page account: ignored, only persons are administrators']);
    expect(server().invitations.isAdmin(idFor('club'))).toBe(false);
    expect(server().invitations.isAdmin(idFor('root'))).toBe(true);
  });
});

describe('who may use the paths', () => {
  const paths: [string, string][] = [
    ['GET', '/api/admin/new-accounts'],
    ['PUT', '/api/admin/new-accounts'],
    ['POST', '/api/admin/invitations'],
    ['DELETE', '/api/admin/invitations/iv_AAAAAAAAAAAA'],
    ['POST', '/api/admin/workspaces/alice/retry'],
  ];

  it('an administrator may; GET /api/me says who is one', async () => {
    expect((await world.api('GET', '/api/me', { as: 'root' })).body).toMatchObject({ admin: true });
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body).toMatchObject({ admin: false });
    // root, alice and bob have their workspaces.
    expect((await list()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
  });

  it('an account that is not an administrator gets 403 not_admin, and nothing else', async () => {
    const before = server().accounts.places(8);
    for (const [method, url] of paths) {
      const res = await world.api(method, url, { as: 'alice', body: method === 'GET' ? undefined : {} });
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body, `${method} ${url}`).toEqual({ error: { code: 'not_admin', message: expect.any(String) } });
    }
    expect(server().accounts.places(8)).toEqual(before);
    expect(server().accounts.invitations()).toEqual([]);
  });

  it('a page account gets nothing, even one named in ADMINS: being an administrator is the person’s', async () => {
    // alice manages "club", which ADMINS names; acting for it she is still not an administrator.
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    const cookie = `board_session=${server().accounts.createSession(idFor('alice'))}`;
    expect((await withCookie(cookie, 'POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
    expect((await withCookie(cookie, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'club' }, admin: false });
    for (const [method, url] of paths) {
      const res = await withCookie(cookie, method, url, method === 'GET' ? undefined : {});
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error.code).toBe('not_admin');
    }
    // An administrator acting for a page account stays one.
    expect((await world.api('POST', '/api/page-accounts', { as: 'root', body: { handle: 'rootpage', name: 'Root page' } })).status).toBe(201);
    const rootCookie = `board_session=${server().accounts.createSession(idFor('root'))}`;
    expect((await withCookie(rootCookie, 'POST', '/api/session/act-as', { handle: 'rootpage' })).status).toBe(200);
    expect((await withCookie(rootCookie, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'rootpage' }, admin: true, onboarding: 'done' });
    const made = await withCookie(rootCookie, 'POST', '/api/admin/invitations', { note: 'From the page account' });
    expect(made.status).toBe(201);
    expect(made.body.invitation.madeBy).toBe('root');
  });

  it('a workspace token and a run token get 403 token_not_allowed, also the administrator’s', async () => {
    for (const [method, url] of paths) {
      const res = await world.api(method, url, { token: 'root', body: method === 'GET' ? undefined : {} });
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error.code).toBe('token_not_allowed');
    }
    // A run token of an assistant run and of a builder run of the administrator.
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'root', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'root', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('root');
    for (const conversation of ['assistant', 'builder']) {
      expect((await world.api('POST', '/api/chat/messages', { as: 'root', body: { text: 'Hello', conversation } })).status).toBe(202);
    }
    const tokens = await waitFor(() => {
      const found = runner.events.filter((e) => e.event === 'trigger' && (e.data as { runToken?: string }).runToken).map((e) => (e.data as { runToken: string }).runToken);
      return found.length === 2 ? found : undefined;
    });
    for (const token of tokens) {
      for (const [method, url] of paths) {
        const res = await world.request(method, url, { headers: { authorization: `Bearer ${token}` }, body: method === 'GET' ? undefined : {} });
        expect(res.status, `${method} ${url}`).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('token_not_allowed');
      }
    }
    expect(server().accounts.invitations()).toEqual([]);
  });

  it('without a session: 401; a state-changing request without Origin: 403', async () => {
    for (const [method, url] of paths) expect((await world.api(method, url, { body: method === 'GET' ? undefined : {} })).status).toBe(401);
    expect((await world.api('POST', '/api/admin/invitations', { as: 'root', body: {}, noOrigin: true })).status).toBe(403);
    expect(server().accounts.invitations()).toEqual([]);
  });
});

describe('making an invitation', () => {
  it('answers 201 with the invitation and its link, which is in that answer only', async () => {
    const res = await make('  Anna,   climbing club ');
    expect(res.status, res.text).toBe(201);
    const { invitation, link } = res.body;
    expect(link).toMatch(new RegExp(`^${BASE}/invite/[A-Za-z0-9_-]{43}$`));
    expect(invitation).toEqual({
      id: expect.stringMatching(/^iv_[A-Za-z0-9_-]{12}$/),
      note: 'Anna, climbing club',
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
      state: 'open',
      endedAt: null,
      madeBy: 'root',
      handle: null,
      account: null,
    });
    expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBe(7 * 24 * 60 * 60 * 1000);
    // The link works, and the list never shows it again; the hub keeps only the hash of its code.
    expect((await world.api('GET', `/api/invites/${codeOf(link)}`)).body).toEqual({ valid: true, handle: null, address: false });
    const listed = await list();
    expect(listed).toEqual({ places: { total: 8, used: 3, held: 1, left: 4 }, registration: 'invite', invitations: [invitation], builder: true });
    expect(JSON.stringify(listed)).not.toContain(codeOf(link));
    const db = database();
    expect(JSON.stringify(db.prepare('SELECT * FROM invites').all())).not.toContain(codeOf(link));
    db.close();
    // The note is never in a log.
    expect(world.log.join('\n')).not.toContain('climbing');
  });

  it('takes a note of at most 80 characters, without control or invisible characters; an empty one is null', async () => {
    // Each is withdrawn again at once, so that the places last.
    const noteOf = async (note?: unknown) => {
      const res = await make(note);
      expect(res.status, res.text).toBe(201);
      expect((await withdraw(res.body.invitation.id)).status).toBe(200);
      return res.body.invitation.note;
    };
    expect(await noteOf('')).toBeNull();
    expect(await noteOf('   ')).toBeNull();
    expect(await noteOf(null)).toBeNull();
    expect(await noteOf()).toBeNull();
    const bare = await world.api('POST', '/api/admin/invitations', { as: 'root' });
    expect(bare.status).toBe(201);
    expect((await withdraw(bare.body.invitation.id)).status).toBe(200);
    // NFC, runs of spaces made one, and "@" and brackets are fine in a note.
    expect(await noteOf('Ben  (@ben)   Cafe\u0301')).toBe('Ben (@ben) Caf\u00e9');
    expect(await noteOf('x'.repeat(80))).toBe('x'.repeat(80));
    for (const bad of ['x'.repeat(81), 'line\nbreak', 'zero\u200bwidth', 'right\u202eleft', 42, ['a'], { a: 1 }]) {
      const res = await make(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.error.code).toBe('invalid_note');
    }
    expect((await world.api('POST', '/api/admin/invitations', { as: 'root', body: { note: 'a', handle: 'x' } })).body.error.code).toBe('invalid_note');
    expect((await world.api('POST', '/api/admin/invitations', { as: 'root', body: '{ nope' })).body.error.code).toBe('invalid_json');
    expect(server().accounts.invitations().filter((i) => i.state === 'open')).toEqual([]);
  });

  it('needs a place left: 409 no_places_left', async () => {
    await restart({ maxWorkspaces: 5 });
    expect((await make('one')).status).toBe(201);
    expect((await make('two')).status).toBe(201);
    const full = await make('three');
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('no_places_left');
    expect((await list()).places).toEqual({ total: 5, used: 3, held: 2, left: 0 });
  });

  it('is refused with REGISTRATION=closed; open invitations stay listed, can be withdrawn, and cannot be accepted', async () => {
    const open = (await make('before')).body;
    await restart({ registration: 'closed' });
    const res = await make('after');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('registration_closed');
    const listed = await list();
    expect(listed.registration).toBe('closed');
    expect(listed.invitations.map((i) => [i.id, i.state])).toEqual([[open.invitation.id, 'open']]);
    const refused = await accept(codeOf(open.link), 'newbie');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('registration_closed');
    expect(server().accounts.user(idFor('newbie'))).toBeNull();
    expect((await withdraw(open.invitation.id)).status).toBe(200);
    // Existing accounts still sign in.
    const reset = server().accounts.createPasswordReset(idFor('alice'));
    expect((await world.request('POST', `/api/password-resets/${reset}`, { body: { password: PASSWORD } })).status).toBe(200);
    const signIn = await world.request('POST', '/api/session', { body: { login: 'alice', password: PASSWORD } });
    expect(signIn.status).toBe(200);
  });
});

describe('the places', () => {
  it('count accounts of long standing with a token, accounts made by an invitation, and open invitations only', async () => {
    // root, alice and bob have workspace tokens. A page account counts once it has a workspace token.
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    expect((await list()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
    world.tokenFor('club');
    expect((await list()).places).toEqual({ total: 8, used: 4, held: 0, left: 4 });

    const open = (await make('open')).body;
    const used = (await make('used')).body;
    const withdrawn = (await make('withdrawn')).body;
    const expired = (await make('expired')).body;
    expect((await list()).places).toEqual({ total: 8, used: 4, held: 4, left: 0 });
    expect((await make('one more')).body.error.code).toBe('no_places_left');

    // Used: the place it held is used now. Withdrawn and expired: their places are free.
    expect((await accept(codeOf(used.link), 'dora')).status).toBe(201);
    expect((await withdraw(withdrawn.invitation.id)).status).toBe(200);
    age(expired.invitation.id, 8 * 24 * 60 * 60 * 1000);
    const listed = await list();
    expect(listed.places).toEqual({ total: 8, used: 5, held: 1, left: 2 });
    expect(Object.fromEntries(listed.invitations.map((i) => [i.note, i.state]))).toEqual({ open: 'open', used: 'used', withdrawn: 'withdrawn', expired: 'expired' });
    void open;
  });

  it('an account made by an invitation keeps its place without a workspace, also after the invitation’s record is gone', async () => {
    const invitation = (await make('gone later')).body;
    expect((await accept(codeOf(invitation.link), 'erin')).status).toBe(201);
    world.tokenFor('erin');
    server().accounts.revokeWorkspaceToken(idFor('erin'));
    expect((await list()).places.used).toBe(4);
    age(invitation.invitation.id, INVITATION_KEEP_MS + 60_000);
    const listed = await list();
    expect(listed.invitations).toEqual([]);
    // Its onboarding record says an invitation made it.
    expect(listed.places.used).toBe(4);
  });

  it('a MAX_WORKSPACES lowered below what is used leaves none, and refuses only the accepting that would go beyond it', async () => {
    const first = (await make('first')).body;
    const second = (await make('second')).body;
    expect((await list()).places).toEqual({ total: 8, used: 3, held: 2, left: 3 });
    await restart({ maxWorkspaces: 2 });
    expect((await list()).places).toEqual({ total: 2, used: 3, held: 2, left: 0 });
    expect((await make('third')).body.error.code).toBe('no_places_left');
    const refused = await accept(codeOf(first.link), 'frank');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('no_places_left');
    expect(server().accounts.user(idFor('frank'))).toBeNull();
    // Still open: raised again, it works.
    await restart({ maxWorkspaces: 4 });
    expect((await accept(codeOf(first.link), 'frank')).status).toBe(201);
    expect((await list()).places).toEqual({ total: 4, used: 4, held: 1, left: 0 });
    // The second one held a place that is not there any more: refused.
    expect((await accept(codeOf(second.link), 'gina')).body.error.code).toBe('no_places_left');
  });
});

describe('the list', () => {
  it('shows every open invitation oldest first, then at most 50 ended ones, newest first; records go 90 days after they ended', async () => {
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push((await make(`open ${i}`)).body.invitation.id);
    // 52 ended ones, the newest last made.
    for (let i = 0; i < 52; i++) {
      const id = (await world.api('POST', '/api/admin/invitations', { as: 'root', body: { note: `ended ${i}` } })).body.invitation.id;
      expect((await withdraw(id)).status).toBe(200);
      age(id, (60 - i) * 60_000);
    }
    age(made[0]!, 3 * 60_000);
    age(made[1]!, 2 * 60_000);
    const listed = (await list()).invitations;
    expect(listed.slice(0, 3).map((i) => i.note)).toEqual(['open 0', 'open 1', 'open 2']);
    expect(listed.slice(3).map((i) => i.note)).toEqual(Array.from({ length: 50 }, (_, i) => `ended ${51 - i}`));
    // One that ended 91 days ago is gone, also from the database.
    const old = (await make('old')).body.invitation.id;
    expect((await withdraw(old)).status).toBe(200);
    age(old, 91 * 24 * 60 * 60 * 1000);
    expect((await list()).invitations.some((i) => i.id === old)).toBe(false);
    expect(server().accounts.invitation(old)).toBeNull();
  });

  it('a used invitation shows its account; its workspace and AI are in the account’s row (Accounts)', async () => {
    const invitation = (await make('Hana')).body;
    const hana = await accept(codeOf(invitation.link), 'hana', 'Hana Example');
    expect(hana.status).toBe(201);
    const shown = (await list()).invitations[0]!;
    expect(shown).toMatchObject({ state: 'used', endedAt: expect.any(String), account: { handle: 'hana', name: 'Hana Example' } });
    expect(shown).not.toHaveProperty('workspace');
    const row = async () => (await world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'root' })).body.accounts.find((a) => a.handle === 'hana')!.workspace;
    expect(await row()).toMatchObject({ setup: { state: 'none', step: null, requestedAt: null, since: expect.any(String), message: null }, agentConnected: false });
    // Its runner connects: ready. It reports an agent signed in: connected, for good.
    const runner = await world.runner('hana');
    expect((await row()).setup).toEqual({ state: 'ready', step: null, requestedAt: null, since: null, message: null });
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'hana', body: REPORT })).status).toBe(200);
    expect((await row()).agentConnected).toBe(true);
    const signedOut = { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false } } };
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'hana', body: signedOut })).status).toBe(200);
    expect((await row()).agentConnected).toBe(true);
    runner.close();
  });
});

describe('withdrawing', () => {
  it('stops the link at once and frees its place; a second time, or for a used one, 409; an unknown one 404', async () => {
    const res = (await make('Ida')).body;
    const code = codeOf(res.link);
    const withdrawn = await withdraw(res.invitation.id);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toEqual({ invitation: { ...res.invitation, state: 'withdrawn', endedAt: expect.any(String) } });
    // Answered as an unknown invitation.
    expect((await world.api('GET', `/api/invites/${code}`)).body).toEqual({ valid: false, handle: null, address: false });
    const refused = await accept(code, 'ida');
    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('invalid_invite');
    expect((await list()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
    expect((await withdraw(res.invitation.id)).body.error.code).toBe('invitation_ended');
    const used = (await make('used')).body;
    expect((await accept(codeOf(used.link), 'josie')).status).toBe(201);
    expect((await withdraw(used.invitation.id)).status).toBe(409);
    for (const id of ['iv_AAAAAAAAAAAA', 'nope', 'iv_with spaces']) {
      const unknown = await withdraw(id);
      expect(unknown.status, id).toBe(404);
      expect(unknown.body.error.code).toBe('unknown_invitation');
    }
  });
});

describe('whether new accounts get the builder', () => {
  it('on by default; switched off, a person who accepts an invitation afterwards starts without it, and those before keep theirs; on again, the next one has it', async () => {
    expect((await list()).builder).toBe(true);
    const admin = await world.shell('root');
    const heard = () => admin.events.filter((e) => e.event === 'invitations').length;
    const off = await world.api<NewAccountsResponse>('PUT', '/api/admin/new-accounts', { as: 'root', body: { builder: false } });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ builder: false, places: expect.any(Object), invitations: [] });
    expect((await list()).builder).toBe(false);
    // Every administrator's page hears it.
    await waitFor(() => (heard() >= 1 ? true : undefined));

    const nora = await accept(codeOf((await make('Nora')).body.link), 'nora', 'Nora');
    expect(nora.status).toBe(201);
    expect((await withCookie(nora.cookie, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'nora' }, noBuilder: true });
    // Those made before keep what they have.
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body).not.toHaveProperty('noBuilder');

    expect((await world.api('PUT', '/api/admin/new-accounts', { as: 'root', body: { builder: true } })).body.builder).toBe(true);
    const otto = await accept(codeOf((await make('Otto')).body.link), 'otto', 'Otto');
    expect((await withCookie(otto.cookie, 'GET', '/api/me')).body).not.toHaveProperty('noBuilder');
    expect((await withCookie(nora.cookie, 'GET', '/api/me')).body).toMatchObject({ noBuilder: true });
    admin.close();
  });

  it('refuses any other body with 400, and changes nothing', async () => {
    for (const body of [{}, { builder: 'no' }, { builder: false, extra: 1 }, { on: false }, '{ nope']) {
      const res = await world.api('PUT', '/api/admin/new-accounts', { as: 'root', body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await list()).builder).toBe(true);
  });
});

describe('trying again to make a workspace', () => {
  it('answers 404 unknown_account, and 409 no_provisioner for an account while there is no provisioner', async () => {
    const unknown = await world.api('POST', '/api/admin/workspaces/nobody/retry', { as: 'root' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('unknown_account');
    const known = await world.api('POST', '/api/admin/workspaces/alice/retry', { as: 'root' });
    expect(known.status).toBe(409);
    expect(known.body.error.code).toBe('no_provisioner');
  });
});

describe('the invitations event', () => {
  it('goes to every administrator’s streams when an invitation is made, used, withdrawn or runs out, and when its account’s workspace changes', async () => {
    const admin = await world.shell('root');
    const other = await world.shell('alice');
    const count = (stream: EventStream) => stream.events.filter((e) => e.event === 'invitations').length;
    const made = (await make('Kim')).body;
    await waitFor(() => (count(admin) === 1 ? true : undefined));
    expect(admin.events.find((e) => e.event === 'invitations')!.data).toEqual({});
    expect((await accept(codeOf(made.link), 'kim')).status).toBe(201);
    await waitFor(() => (count(admin) === 2 ? true : undefined));
    // Kim's runner connects for the first time: the workspace is there.
    const runner = await world.runner('kim');
    await waitFor(() => (count(admin) === 3 ? true : undefined));
    const second = (await make('Lou')).body;
    await waitFor(() => (count(admin) === 4 ? true : undefined));
    expect((await withdraw(second.invitation.id)).status).toBe(200);
    await waitFor(() => (count(admin) === 5 ? true : undefined));
    // One that runs out: the timer looks, and says so once.
    const third = (await make('Max')).body;
    await waitFor(() => (count(admin) === 6 ? true : undefined));
    expireNow(third.invitation.id);
    server().invitations.tick();
    await waitFor(() => (count(admin) === 7 ? true : undefined));
    server().invitations.tick();
    await new Promise((r) => setTimeout(r, 50));
    expect(count(admin)).toBe(7);
    // Nobody else hears any of it.
    expect(count(other)).toBe(0);
    runner.close();
  });
});

describe('accepting an invitation', () => {
  it('accepting makes the account with its first visit ahead, and the invitation is used', async () => {
    const made = (await make('Nora')).body;
    const res = await accept(codeOf(made.link), 'nora', 'Nora');
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ user: { handle: 'nora', name: 'Nora' }, server: serverName(world.hub.config), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });
    expect((await list()).invitations[0]).toMatchObject({ id: made.invitation.id, state: 'used', account: { handle: 'nora', name: 'Nora' } });
    expect((await world.api('GET', `/api/invites/${codeOf(made.link)}`)).body).toEqual({ valid: false, handle: null, address: false });
  });

  it('a handle of the first visit or of a forgotten password cannot be taken', async () => {
    for (const handle of ['welcome', 'forgot']) {
      const res = await accept(codeOf((await make(handle)).body.link), handle);
      expect(res.status, handle).toBe(400);
      expect(res.body.error.code).toBe('reserved_handle');
    }
  });

  it('nor the name of one of the system\'s containers or services; an account that has one keeps it', async () => {
    // A refused accept leaves the invitation open: one serves for all six.
    const code = codeOf((await make('Services')).body.link);
    for (const handle of ['hub', 'embed', 'provisioner', 'workspace', 'board', 'traefik']) {
      const res = await accept(code, handle);
      expect(res.status, handle).toBe(400);
      expect(res.body.error.code).toBe('reserved_handle');
    }
    // One made before the rule: written into the database as the hub made accounts then.
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'));
    try {
      db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES ('${idFor('board')}', 'board', 'Board From Before', 'x', ?)`).run(new Date().toISOString());
    } finally {
      db.close();
    }
    world.session('board');
    expect((await world.api('GET', '/api/me', { as: 'board' })).body.user).toEqual({ handle: 'board', name: 'Board From Before' });
  });
});

describe('the admin CLI', () => {
  const admin = (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runAdmin(args, world.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out, err: err.join('\n') };
  };

  it('invite --note makes the same record, without a maker, and prints the link', async () => {
    const res = admin('invite', '--note', 'Olga, from work', '--handle', 'olga');
    expect(res.code, res.err).toBe(0);
    expect(res.out).toEqual([expect.stringMatching(new RegExp(`^${BASE}/invite/[A-Za-z0-9_-]{43}$`))]);
    expect((await list()).invitations).toEqual([expect.objectContaining({ note: 'Olga, from work', madeBy: null, handle: 'olga', state: 'open' })]);
    expect(admin('invite', '--note', 'x'.repeat(81)).code).toBe(2);
    expect(admin('invite', '--note').code).toBe(2);
  });

  it('refuses when no place is left and names MAX_WORKSPACES, and with REGISTRATION=closed', async () => {
    const config = { ...world.hub.config, maxWorkspaces: 1 };
    const run = (cfg: HubConfig, ...args: string[]) => {
      const err: string[] = [];
      return { code: runAdmin(args, cfg, { out: () => {}, err: (line) => err.push(line) }), err: err.join('\n') };
    };
    // root takes the only place.
    const full = run(config, 'invite');
    expect(full.code).toBe(1);
    expect(full.err).toMatch(/MAX_WORKSPACES/);
    const closed = run({ ...world.hub.config, registration: 'closed' }, 'invite');
    expect(closed.code).toBe(1);
    expect(closed.err).toMatch(/closed/);
    expect(server().accounts.invitations()).toEqual([]);
  });

  it('provision does what the retry path does: without a provisioner it says how to make the workspace', () => {
    const res = admin('provision', 'alice');
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/PROVISIONER_SOCKET/);
    expect(res.err).toMatch(/scripts\/add-workspace alice/);
    expect(admin('provision', 'nobody').code).toBe(1);
    expect(admin('provision').code).toBe(2);
  });
});
