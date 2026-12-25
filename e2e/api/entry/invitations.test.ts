// Invitations: an administrator makes and withdraws them, sees what became of each, and a stranger with
// the link makes an account. Who has the places is in places.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { createInviting, type Inviting } from '../support/new-accounts.ts';
import { accept, codeOf, hasAccount } from '../support/sign-up.ts';
import type { AdminAccountsResponse } from '../support/types.ts';
import { DAY_MS } from '../support/world.ts';

let world: Inviting;
beforeEach(async () => {
  world = await createInviting();
});
afterEach(() => world.close());

const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('making an invitation', () => {
  it('answers with the invitation and its link, which is in that answer only', async () => {
    const made = await world.invites('  Anna,   climbing club ');
    expect(made.status, made.text).toBe(201);
    const { invitation, link } = made.body;
    expect(link).toMatch(/\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(link.startsWith(`${world.origin}/invite/`)).toBe(true);
    expect(invitation).toEqual({
      id: expect.stringMatching(/^iv_[A-Za-z0-9_-]{12}$/),
      note: 'Anna, climbing club',
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
      state: 'open',
      endedAt: null,
      madeBy: 'ruth',
      handle: null,
      account: null,
    });
    expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBe(7 * DAY_MS);
    expect((await world.api('GET', `/api/invites/${codeOf(link)}`)).body).toEqual({ valid: true, handle: null, address: false });
    // The list never shows the link again; the server keeps only the hash of its code.
    const listed = await world.places();
    expect(listed).toEqual({ places: { total: 8, used: 3, held: 1, left: 4 }, registration: 'invite', invitations: [invitation], builder: true });
    expect(JSON.stringify([listed, world.db.prepare('SELECT * FROM invites').all()])).not.toContain(codeOf(link));
    // What the administrator noted of a person is in no log.
    expect(world.log.join('\n')).not.toContain('climbing');
  });

  it('takes a note of at most 80 characters, without control or invisible ones; an empty one is none', async () => {
    const noteOf = async (note?: unknown) => {
      const { status, text, body } = await world.invites(note);
      expect(status, text).toBe(201);
      // The places are few.
      await world.withdraws(body.invitation.id);
      return body.invitation.note;
    };
    for (const none of ['', '   ', null, undefined]) expect(await noteOf(none)).toBeNull();
    expect((await world.api('POST', '/api/admin/invitations', { as: 'ruth' })).status).toBe(201);
    // Composed letters, runs of spaces made one; "@" and brackets are fine in a note.
    expect(await noteOf('Ben  (@ben)   Cafe\u0301')).toBe('Ben (@ben) Caf\u00e9');
    expect(await noteOf('x'.repeat(80))).toBe('x'.repeat(80));
    for (const bad of ['x'.repeat(81), 'line\nbreak', 'zero\u200bwidth', 'right\u202eleft', 42, ['a'], { a: 1 }]) {
      expect(refusal(await world.invites(bad)), JSON.stringify(bad)).toEqual([400, 'invalid_note']);
    }
    expect(refusal(await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: { note: 'a', handle: 'x' } }))[1]).toBe('invalid_note');
    expect(refusal(await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: '{ nope' }))[1]).toBe('invalid_json');
  });

  it('the operator makes the same with the admin CLI, without a maker, also for one handle', async () => {
    const link = await world.admin('invite', '--note', 'Olga, from work', '--handle', 'olga');
    expect(link).toMatch(/^\S+\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(await world.invitations()).toEqual([expect.objectContaining({ note: 'Olga, from work', madeBy: null, handle: 'olga', state: 'open' })]);
    expect((await world.api('GET', `/api/invites/${codeOf(link)}`)).body).toEqual({ valid: true, handle: 'olga', address: false });
    expect((await world.tryAdmin('invite', '--note', 'x'.repeat(81))).code).toBe(2);
    expect((await world.tryAdmin('invite', '--note')).code).toBe(2);
  });

  it('is refused where registration is closed; the open ones stay listed, can be withdrawn, and cannot be accepted', async () => {
    const open = (await world.invites('before')).body;
    await world.restart(undefined, { REGISTRATION: 'closed' });
    expect(refusal(await world.invites('after'))).toEqual([409, 'registration_closed']);
    const cli = await world.tryAdmin('invite');
    expect([cli.code, cli.err.join('\n')]).toEqual([1, expect.stringMatching(/closed/)]);
    const listed = await world.places();
    expect([listed.registration, listed.invitations.map(({ id, state }) => [id, state])]).toEqual(['closed', [[open.invitation.id, 'open']]]);
    expect(refusal(await accept(world, codeOf(open.link)))).toEqual([409, 'registration_closed']);
    expect(hasAccount(world, 'anna')).toBe(false);
    expect((await world.withdraws(open.invitation.id)).status).toBe(200);
  });
});

describe('accepting one', () => {
  it('makes the account with its first visit ahead, signs in, and uses the invitation up', async () => {
    const { invitation, link } = (await world.invites('Nora')).body;
    const made = await accept(world, codeOf(link), { handle: 'nora', name: 'Nora' });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ user: { handle: 'nora', name: 'Nora' }, server: expect.any(String), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });
    expect(made.headers.getSetCookie()).toEqual([expect.stringMatching(/^board_session=/)]);
    expect((await world.invitations())[0]).toMatchObject({ id: invitation.id, state: 'used', endedAt: expect.any(String), account: { handle: 'nora', name: 'Nora' } });
    expect((await world.api('GET', `/api/invites/${codeOf(link)}`)).body).toEqual({ valid: false, handle: null, address: false });
    expect(refusal(await accept(world, codeOf(link)))).toEqual([404, 'invalid_invite']);
  });

  it('a handle that is an address of the page, a container or a service of the system cannot be taken; an account that has one keeps it', async () => {
    // A refused one leaves the invitation open.
    const code = codeOf((await world.invites('Services')).body.link);
    for (const handle of ['welcome', 'forgot', 'hub', 'embed', 'provisioner', 'workspace', 'board', 'traefik']) {
      expect(refusal(await accept(world, code, { handle })), handle).toEqual([400, 'reserved_handle']);
    }
    // Made before the rule.
    await world.addUser('formerly', 'Board From Before');
    world.db.prepare("UPDATE users SET handle = 'board' WHERE handle = 'formerly'").run();
    await world.session('board');
    expect((await world.api('GET', '/api/me', { as: 'board' })).body.user).toEqual({ handle: 'board', name: 'Board From Before' });
  });

  it("the account's row says how its workspace gets on", async () => {
    expect((await accept(world, codeOf((await world.invites('Hana')).body.link), { handle: 'hana', name: 'Hana Example' })).status).toBe(201);
    expect((await world.invitations())[0]).not.toHaveProperty('workspace');
    const row = async () => (await world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'ruth' })).body.accounts.find(({ handle }) => handle === 'hana')!.workspace;
    expect(await row()).toMatchObject({ setup: { state: 'none', step: null, requestedAt: null, since: expect.any(String), message: null }, agentConnected: false });
    // Its runner connects, and has an agent that is signed in: that stays said for good.
    await world.runner('hana');
    expect((await row())!.setup).toEqual({ state: 'ready', step: null, requestedAt: null, since: null, message: null });
    for (const signedIn of [true, false]) {
      const agents = { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn } };
      expect((await world.api('PUT', '/api/workspace/agents', { token: 'hana', body: { agents } })).status).toBe(200);
      expect((await row())!.agentConnected).toBe(true);
    }
  });
});

describe('withdrawing one', () => {
  it('stops the link at once and frees its place; one that ended or was never made cannot be withdrawn', async () => {
    const { invitation, link } = (await world.invites('Ida')).body;
    const withdrawn = await world.withdraws(invitation.id);
    expect([withdrawn.status, withdrawn.body]).toEqual([200, { invitation: { ...invitation, state: 'withdrawn', endedAt: expect.any(String) } }]);
    // Answered as an invitation that nobody made.
    expect((await world.api('GET', `/api/invites/${codeOf(link)}`)).body).toEqual({ valid: false, handle: null, address: false });
    expect(refusal(await accept(world, codeOf(link)))).toEqual([404, 'invalid_invite']);
    expect((await world.places()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
    expect(refusal(await world.withdraws(invitation.id))).toEqual([409, 'invitation_ended']);
    const used = (await world.invites('used')).body;
    expect((await accept(world, codeOf(used.link))).status).toBe(201);
    expect((await world.withdraws(used.invitation.id)).status).toBe(409);
    for (const id of ['iv_AAAAAAAAAAAA', 'nope', 'iv_with spaces']) expect(refusal(await world.withdraws(id)), id).toEqual([404, 'unknown_invitation']);
  });
});

describe('the list', () => {
  it('has every open invitation, the oldest first, then the last 50 that ended, the newest first; what ended 90 days ago is gone', async () => {
    const oldest = (await world.invites('oldest')).body.invitation.id;
    for (const note of ['open 1', 'open 2']) {
      await world.pass(1000);
      await world.invites(note);
    }
    for (let i = 0; i < 52; i++) {
      await world.pass(1000);
      await world.withdraws((await world.invites(`ended ${i}`)).body.invitation.id);
    }
    const notes = (await world.invitations()).map(({ note }) => note);
    expect(notes.slice(0, 3)).toEqual(['oldest', 'open 1', 'open 2']);
    expect(notes.slice(3)).toEqual(Array.from({ length: 50 }, (_, i) => `ended ${51 - i}`));
    await world.withdraws(oldest);
    await world.pass(91 * DAY_MS);
    await world.session('ruth');
    // The other two ran out after a week, so their 90 days are not over.
    expect((await world.invitations()).map(({ note, state }) => [note, state])).toEqual([['open 2', 'expired'], ['open 1', 'expired']]);
    expect(world.db.prepare('SELECT 1 FROM invites WHERE id = ?').get(oldest)).toBeUndefined();
  });
});

it("every administrator's page is told when an invitation is made, used, withdrawn or runs out, and when its account's workspace connects; nobody else's is", async () => {
  const [admin, other] = [await world.shell('ruth'), await world.shell('alice')];
  /** How often the page was told in this. */
  const told = async (what: () => Promise<unknown>) => {
    admin.events.length = 0;
    await what();
    const events = admin.events.filter(({ event }) => event === 'invitations');
    for (const { data } of events) expect(data).toEqual({});
    return events.length;
  };
  const { link } = (await world.invites('Kim')).body;
  expect(await told(() => accept(world, codeOf(link), { handle: 'kim' }))).toBe(1);
  await world.tokenFor('kim');
  expect(await told(() => world.runner('kim'))).toBe(1);
  expect(await told(() => world.invites('Lou'))).toBe(1);
  expect(await told(async () => world.withdraws((await world.invitations())[0]!.id))).toBe(1);
  await world.invites('Max');
  await world.pass(8 * DAY_MS);
  expect(await told(() => world.round('invitations'))).toBe(1);
  // Said once.
  expect(await told(() => world.round('invitations'))).toBe(0);
  expect(other.events.filter(({ event }) => event === 'invitations')).toEqual([]);
});
