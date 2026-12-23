// What the hub tells its open pages when the library changes: an account offered an entry or withdrew it
// (library-api.ts), or a gallery's ideas are others than before (galleries.ts).

import type { ServerParts } from './context.ts';
import type { EventBus } from './events.ts';
import { adminNoticesChanged, noticesChanged } from './notice-events.ts';
import { recordOf } from './tile-updates.ts';

/** What changed: one entry, with the account whose entry it is, or any of the ideas of the galleries. */
export type LibraryChange = { entry: string; owner: string } | 'ideas';

/**
 * Tells every account with an open page that the library changed, and the index of the search by
 * meaning to look again. The accounts whose notices may be others now ask for them again too, and only
 * these, as working out an account's notices takes far more than this look at its board.
 */
export function libraryChanged(bus: EventBus, server: Pick<ServerParts, 'snapshots' | 'embed' | 'adminBus'>, change: LibraryChange): void {
  for (const user of bus.users()) {
    bus.publish(user, { event: 'library', data: {} });
    if (noticesMayChange(server, user, change)) noticesChanged(bus, user);
  }
  // An entry that is withdrawn takes its proposals to the gallery along, which wait among the administrators' notices.
  if (change !== 'ideas') adminNoticesChanged(server.adminBus);
  server.embed?.libraryChanged();
}

/**
 * Whether `change` may bring the account a notice or take one away (notices.ts): that a tile it took has
 * a newer version, by the record in the tile's manifest; or, for the entry's owner, that a copy they
 * prepared was not offered yet. A board that the hub does not hold in memory is not read for it: that
 * account asks.
 */
function noticesMayChange(server: Pick<ServerParts, 'snapshots'>, user: string, change: LibraryChange): boolean {
  if (change !== 'ideas' && change.owner === user) return true;
  const draft = server.snapshots.current(user, 'draft');
  if (draft === undefined) return true;
  return Object.values(draft?.snapshot.widgets ?? {}).some(({ manifest }) => {
    const from = recordOf(manifest);
    return change === 'ideas' ? from?.kind === 'idea' : from?.id === change.entry;
  });
}
