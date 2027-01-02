// The tiles between this server and others (docs/between-servers.md), where this one takes part: what the person gave to
// somebody there, and what they are offered and took.

import { t } from '../i18n/index.ts';
import { ask, kept, type GivenAway, type ShareProposal, type TakenIn } from '../server/index.ts';
import { shared } from './shares.ts';

export const otherServers = kept('GET /api/other-servers');

type All = ReturnType<typeof otherServers.get>['value'];

/** What the person shares with people on other servers and has not ended, of one tile. */
export const givenIn = (all: All, tile: string): GivenAway[] => (all?.given ?? []).filter((share) => share.widget === tile && share.state !== 'ended');

/** Who somebody on another server is: their name once they took a tile, and their address always, since anybody chooses any name. */
export const farPerson = (share: GivenAway): string => (share.name === null ? `@${share.person}` : t('{name} (@{handle})', { name: share.name, handle: share.person }));

/** The first step of sharing a tile with somebody on another server, by their full address: what would be shared, for the person to look at. Nothing is shared yet. */
export const proposeFar = (widget: string, person: string): Promise<ShareProposal> => ask('POST /api/other-servers/given', { body: { widget, person } });

/** The second step: the person looked at what the code stands for and shares exactly that. */
export async function confirmFar(code: string): Promise<GivenAway> {
  const share = await ask('POST /api/other-servers/given/confirm', { body: { code } });
  await otherServers.load();
  return share;
}

/** Takes back what the person shares with somebody on another server, or offered to them. */
export async function stopFar(share: string): Promise<void> {
  await ask('DELETE /api/other-servers/given/{share}', { share });
  await otherServers.load();
}

/** Takes a tile that somebody on another server offers. */
export async function takeFar({ server, share }: TakenIn): Promise<void> {
  await ask('POST /api/other-servers/received/{server}/{share}/accept', { server: server.name, share });
  await Promise.all([otherServers.load(), shared.again()]);
}

/** Declines such an offer, or gives a tile back. */
export async function leaveFar({ server, share }: TakenIn): Promise<void> {
  await ask('DELETE /api/other-servers/received/{server}/{share}', { server: server.name, share });
  await Promise.all([otherServers.load(), shared.again()]);
}
