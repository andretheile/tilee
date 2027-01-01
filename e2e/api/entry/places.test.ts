// The places of a server: how many people may have a workspace on it, who has one, and what is held for an
// invitation.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInviting, type Inviting } from '../support/new-accounts.ts';
import { accept, codeOf, hasAccount } from '../support/sign-up.ts';
import { DAY_MS } from '../support/world.ts';

let world: Inviting;
beforeEach(async () => {
  world = await createInviting();
});
afterEach(() => world.close());

const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('the places', () => {
  it('are 8 where the operator says nothing', async () => {
    await world.restart(undefined, { MAX_WORKSPACES: '' });
    expect((await world.places()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
  });

  it('count the accounts with a workspace, those made by an invitation, and the open invitations', async () => {
    // An account that a person made for a page counts once it has a workspace.
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    expect((await world.places()).places).toEqual({ total: 8, used: 3, held: 0, left: 5 });
    await world.tokenFor('club');
    expect((await world.places()).places).toEqual({ total: 8, used: 4, held: 0, left: 4 });
    const [expired, used, withdrawn] = [(await world.invites('expired')).body, (await world.invites('used')).body, (await world.invites('withdrawn')).body];
    expect(expired.invitation.state).toBe('open');
    await world.pass(6 * DAY_MS);
    await world.invites('open');
    expect((await world.places()).places).toEqual({ total: 8, used: 4, held: 4, left: 0 });
    expect(refusal(await world.invites('one more'))).toEqual([409, 'no_places_left']);
    // Used: the place it held is used. Withdrawn and run out: theirs are free.
    expect((await accept(world, codeOf(used.link))).status).toBe(201);
    await world.withdraws(withdrawn.invitation.id);
    await world.pass(2 * DAY_MS);
    const { places, invitations } = await world.places();
    expect(places).toEqual({ total: 8, used: 5, held: 1, left: 2 });
    expect(Object.fromEntries(invitations.map(({ note, state }) => [note, state]))).toEqual({ open: 'open', used: 'used', withdrawn: 'withdrawn', expired: 'expired' });
  });

  it('an account made by an invitation keeps its place without a workspace, also when the invitation is long forgotten', async () => {
    expect((await accept(world, codeOf((await world.invites()).body.link))).status).toBe(201);
    await world.tokenFor('anna');
    await world.admin('revoke-token', 'anna');
    expect((await world.places()).places?.used).toBe(4);
    await world.pass(91 * DAY_MS);
    await world.session('ruth');
    const { places, invitations } = await world.places();
    expect([places?.used, invitations]).toEqual([4, []]);
  });

  it('made fewer than are used, none is left, and only the accepting that would go beyond them is refused', async () => {
    const [first, second] = [(await world.invites('first')).body, (await world.invites('second')).body];
    await world.restart(undefined, { MAX_WORKSPACES: '2' });
    expect((await world.places()).places).toEqual({ total: 2, used: 3, held: 2, left: 0 });
    expect(refusal(await world.invites('third'))).toEqual([409, 'no_places_left']);
    const cli = await world.tryAdmin('invite');
    expect([cli.code, cli.err.join('\n')]).toEqual([1, expect.stringMatching(/MAX_WORKSPACES/)]);
    expect(refusal(await accept(world, codeOf(first.link), { handle: 'frank' }))).toEqual([409, 'no_places_left']);
    expect(hasAccount(world, 'frank')).toBe(false);
    // The invitation is still open: with a place more it works, and the other one has none any more.
    await world.restart(undefined, { MAX_WORKSPACES: '4' });
    expect((await accept(world, codeOf(first.link), { handle: 'frank' })).status).toBe(201);
    expect((await world.places()).places).toEqual({ total: 4, used: 4, held: 1, left: 0 });
    expect(refusal(await accept(world, codeOf(second.link), { handle: 'gina' }))).toEqual([409, 'no_places_left']);
  });
});
