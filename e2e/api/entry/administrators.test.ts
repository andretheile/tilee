// Who runs the server from its page: the people that ADMINS names, and what nobody else gets.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { createInviting, type Inviting } from '../support/new-accounts.ts';
import { accept, codeOf } from '../support/sign-up.ts';
import { createWorld } from '../support/world.ts';

let world: Inviting;
beforeEach(async () => {
  world = await createInviting();
});
afterEach(() => world.close());

const PATHS = [
  ['GET', '/api/admin/new-accounts'],
  ['PUT', '/api/admin/new-accounts'],
  ['POST', '/api/admin/invitations'],
  ['DELETE', '/api/admin/invitations/iv_AAAAAAAAAAAA'],
  ['POST', '/api/admin/workspaces/alice/retry'],
] as const;
/** What each of the paths answers: the same status and code, or the test fails. */
async function everyPath(init: { as?: string; token?: string }): Promise<unknown> {
  const answers = [];
  for (const [method, path] of PATHS) {
    const { status, body } = await world.api(method, path, { ...init, body: method === 'GET' ? undefined : {} });
    answers.push([status, body.error?.code]);
  }
  expect(new Set(answers.map(String)).size, JSON.stringify(answers)).toBe(1);
  // None of them did anything.
  expect((await world.places()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
  return answers[0];
}
const actAs = (person: string, handle: string) => world.api('POST', '/api/session/act-as', { as: person, body: { handle } });

describe('ADMINS', () => {
  it('names handles in any case; what is none stops the server', async () => {
    await world.restart(undefined, { ADMINS: ' Alice, bob ,,alice' });
    const admin = async (handle: string) => (await world.api('GET', '/api/me', { as: handle })).body.admin;
    expect([await admin('alice'), await admin('bob'), await admin('ruth')]).toEqual([true, true, false]);
    await expect(createWorld({ env: { ADMINS: 'thea,not valid' } })).rejects.toThrow(/ADMINS/);
    await expect(createWorld({ env: { MAX_WORKSPACES: 'many' } })).rejects.toThrow(/MAX_WORKSPACES/);
    await expect(createWorld({ env: { REGISTRATION: 'public' } })).rejects.toThrow(/REGISTRATION/);
  });

  it('a page account is no administrator, even named there; the log says so at the start', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    await world.restart();
    expect(world.log.filter((line) => line.includes('ADMINS')).at(-1)).toMatch(/club.*page account/);
    // alice acts for it, and is not one either.
    expect((await actAs('alice', 'club')).status).toBe(200);
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body).toMatchObject({ user: { handle: 'club' }, admin: false });
    expect(await everyPath({ as: 'alice' })).toEqual([403, 'not_admin']);
  });
});

describe('the paths of an administrator', () => {
  it('are for a person that ADMINS names, also while they act for a page account', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'ruth', body: { handle: 'ruthpage', name: 'Ruth page' } })).status).toBe(201);
    expect((await actAs('ruth', 'ruthpage')).status).toBe(200);
    expect((await world.api('GET', '/api/me', { as: 'ruth' })).body).toMatchObject({ user: { handle: 'ruthpage' }, admin: true, onboarding: 'done' });
    const made = await world.invites('From the page account');
    expect([made.status, made.body.invitation.madeBy]).toEqual([201, 'ruth']);
  });

  it('are for nobody else: another person, a workspace, nobody at all, another page', async () => {
    expect(await everyPath({ as: 'alice' })).toEqual([403, 'not_admin']);
    expect(await everyPath({ token: 'ruth' })).toEqual([403, 'token_not_allowed']);
    expect(await everyPath({})).toEqual([401, 'not_signed_in']);
    expect((await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: {}, noOrigin: true })).status).toBe(403);
    expect(await world.invitations()).toEqual([]);
  });

  it("nor for a run of the administrator's own agents", async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'ruth', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'ruth', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('ruth');
    for (const conversation of ['assistant', 'builder']) {
      const { run } = (await world.api('POST', '/api/chat/messages', { as: 'ruth', body: { text: 'Hello', conversation } })).body;
      const { data } = await runner.waitFor(({ event, data }) => event === 'trigger' && (data as { run?: string }).run === run.id);
      expect(await everyPath({ token: (data as { runToken: string }).runToken })).toEqual([403, 'token_not_allowed']);
    }
  });
});

describe('whether new accounts get the builder', () => {
  const newcomer = async (handle: string) => {
    expect((await accept(world, codeOf((await world.invites()).body.link), { handle })).status).toBe(201);
    await world.session(handle);
  };
  const without = async (handle: string) => (await world.api('GET', '/api/me', { as: handle })).body.noBuilder ?? false;
  const settle = (body: unknown) => world.api('PUT', '/api/admin/new-accounts', { as: 'ruth', body });

  it('they do unless an administrator says no; that is for those who come after, and every administrator hears it', async () => {
    const admin = await world.shell('ruth');
    const off = await settle({ builder: false });
    expect([off.status, off.body]).toEqual([200, expect.objectContaining({ builder: false, invitations: [] })]);
    expect((await world.places()).builder).toBe(false);
    expect(admin.events.filter(({ event }) => event === 'invitations')).toHaveLength(1);
    await newcomer('nora');
    expect((await settle({ builder: true })).body.builder).toBe(true);
    await newcomer('otto');
    expect([await without('alice'), await without('nora'), await without('otto')]).toEqual([false, true, false]);
  });

  it('any other wish is refused and changes nothing', async () => {
    for (const body of [{}, { builder: 'no' }, { builder: false, extra: 1 }, { on: false }, '{ nope']) expect((await settle(body)).status, JSON.stringify(body)).toBe(400);
    expect((await world.places()).builder).toBe(true);
  });
});

describe('trying again to make a workspace', () => {
  const retry = async (handle: string) => {
    const { status, body } = await world.api('POST', `/api/admin/workspaces/${handle}/retry`, { as: 'ruth' });
    return [status, body.error.code];
  };

  it('needs a server that makes workspaces; without one the operator is told how to add it', async () => {
    expect([await retry('nobody'), await retry('alice')]).toEqual([[404, 'unknown_account'], [409, 'no_provisioner']]);
    const { code, err } = await world.tryAdmin('provision', 'alice');
    expect([code, err.join('\n')]).toEqual([1, expect.stringMatching(/PROVISIONER_SOCKET[^]*scripts\/add-workspace alice/)]);
    expect([(await world.tryAdmin('provision', 'nobody')).code, (await world.tryAdmin('provision')).code]).toEqual([1, 2]);
  });
});
