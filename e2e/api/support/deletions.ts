// Deleting accounts: a server that does it without the waits of a real one, and a deletion that stands still
// at its first step, for what holds of an account while it goes.

import { expect } from 'vitest';
import { REPORT } from './board.ts';
import { createMailWorld, PASSWORD, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import type { ReceivedMail } from './smtp-stand-in.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World, WorldOptions } from './world.ts';

/** A server that deletes accounts without the waits of a real one, and finds by itself what the operator marked. */
export const DELETES_AT_ONCE = {
  waits: { 'deletion-logout': 300, 'deletion-keep': 0, 'deletion-checkpoint': 50, 'deletion-inventory': 0 },
  every: { deletions: 50 },
} satisfies WorldOptions;

/** Such a server with mail, unless `waits` and `every` say otherwise. */
export function createDeletingWorld({ waits, every, ...options }: MailWorldOptions = {}): Promise<MailWorld> {
  return createMailWorld({
    ...options,
    waits: { ...DELETES_AT_ONCE.waits, ...waits },
    every: { ...DELETES_AT_ONCE.every, ...every },
  });
}

/** The person deletes their account, with the page accounts that go with it. */
export const deletesOwn = (world: MailWorld, handle: string, pageAccounts?: string[]): Promise<Answer<any>> => world.api('DELETE', '/api/me', { as: handle, body: { password: PASSWORD, handle, pageAccounts } });

/** Waits until the accounts are gone and nothing is left to do for them, the mail that tells of it included. */
export async function gone(world: World, ...handles: string[]): Promise<void> {
  const going = (table: string) => (world.db.prepare(`SELECT handle FROM ${table}`).all() as { handle: string }[]).some(({ handle }) => handles.includes(handle));
  await waitFor(() => !going('users') && !going('account_deletions'), 15_000);
  await world.settled();
}

/** The person deletes their account, and it goes. */
export async function deleted(world: MailWorld, handle: string, ...pageAccounts: string[]): Promise<void> {
  const answer = await deletesOwn(world, handle, pageAccounts);
  expect([answer.status, answer.body]).toEqual([202, { deleted: true }]);
  await gone(world, handle, ...pageAccounts);
}

/** The mails that say to this address that its account was deleted, in either language. */
export const deletedMails = async (world: MailWorld, address: string): Promise<ReceivedMail[]> => (await world.mailsTo(address)).filter(({ subject }) => /account was deleted|Konto bei Example wurde gelöscht/.test(subject));

/**
 * From now on a deletion of this account stands still at its first step, as long as `deletion-logout` says:
 * its runner is asked to end the sign-in of an agent, and says nothing. The account's workspace is one that
 * the server made, as an account has it that is made here.
 */
export async function runnerThatIsAsked(world: MailWorld, handle: string): Promise<EventStream> {
  expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
  return world.runner(handle);
}
export const logouts = (runner: EventStream): { id: string; agent: string }[] => runner.events.filter(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'logout').map(({ data }) => data as { id: string; agent: string });
