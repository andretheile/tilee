// A server with an administrator, ruth, who invites people, and alice and bob beside her. All three have a
// workspace, so three of the server's places are taken.

import type { Invitation, NewAccountsResponse, NewInvitationResponse } from './types.ts';
import { createWorld, type Answer, type World, type WorldOptions } from './world.ts';

/** What an administrator does about new accounts, on the page of theirs. */
export interface Inviting extends World {
  places(): Promise<NewAccountsResponse>;
  invitations(): Promise<Invitation[]>;
  invites(note?: unknown): Promise<Answer<NewInvitationResponse & { error: { code: string } }>>;
  withdraws(id: string): Promise<Answer<any>>;
}

export async function createInviting({ env, ...options }: WorldOptions = {}): Promise<Inviting> {
  const world = await createWorld({ ...options, env: { ADMINS: 'ruth,club', MAX_WORKSPACES: '8', ...env } });
  await world.addUsers('ruth', 'alice', 'bob');
  for (const handle of ['ruth', 'alice', 'bob']) await world.tokenFor(handle);
  // They were made long ago: the invitations they came with are forgotten.
  world.db.exec('DELETE FROM invites');
  const places = async () => (await world.api<NewAccountsResponse>('GET', '/api/admin/new-accounts', { as: 'ruth' })).body;
  return Object.assign(world, {
    places,
    invitations: async () => (await places()).invitations,
    invites: (note?: unknown) => world.api('POST', '/api/admin/invitations', { as: 'ruth', body: note === undefined ? {} : { note } }),
    withdraws: (id: string) => world.api('DELETE', `/api/admin/invitations/${id}`, { as: 'ruth' }),
  });
}
