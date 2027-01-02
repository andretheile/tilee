// With whom the person shares: their tiles, their lists of people, and what others share with them.

import { ask, hear, kept, useKept, useOf, type AccountUser, type Audience, type AudienceUpdate, type ManyShares, type ShareAccess, type Shares } from '../server/index.ts';

/** Every tile of theirs that is shared, with whom. */
export const shares = kept('GET /api/shares');
/** The tiles that the builder finished, which are those that can be shared. */
export const finishedTiles = async (): Promise<ReadonlySet<string>> => new Set(Object.keys((await ask('GET /api/board', { query: { view: 'published' } })).widgets));
/** Their lists of people, and those of others that they are on. */
export const lists = kept('GET /api/lists');
/** The tiles that others share with them. */
export const shared = kept('GET /api/shared');
/** What they said to the tiles that asked for their name. */
export const answers = kept('GET /api/me/people');

hear<{ key?: string; marks?: unknown }>('people', ({ key, marks }) => {
  // A tile's people set marks all the time, which change nothing here.
  if (key !== undefined && marks) return;
  void shared.again();
  void answers.again();
});
hear<{ ref: string; revision: string }>('shared-widget', ({ ref, revision }) =>
  shared.change(({ widgets }) => ({ widgets: widgets.map((tile) => (tile.ref === ref ? { ...tile, revision } : tile)) })),
);

const NOBODY: Audience = { lists: [], instance: false, public: null, page: false };

export const audienceIn = (shares: Shares | null, tile: string): Audience => shares?.widgets[tile] ?? NOBODY;
/** With whom one tile is shared, in a component that shows nothing of the others. */
export const useAudience = (tile: string): Audience => useOf(shares, ({ value }) => audienceIn(value, tile));

/** The people that the person shares a tile with by name or has on a list, each once, by name. */
export function useKnownPeople(): AccountUser[] {
  const [owned, tiles] = [useKept(lists).value?.owned, useKept(shares).value?.widgets];
  const all = new Map<string, AccountUser>();
  for (const list of owned ?? []) for (const member of list.members) all.set(member.handle, { handle: member.handle, name: member.name });
  for (const audience of Object.values(tiles ?? {})) for (const person of audience.persons ?? []) all.set(person.handle, { handle: person.handle, name: person.name });
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name) || a.handle.localeCompare(b.handle));
}

// --- a tile ---------------------------------------------------------------------------------

function isNobody({ lists, persons, instance, public: link, page }: Audience): boolean {
  return lists.length === 0 && !persons?.length && !instance && !link && !page;
}

/** Whom these tiles are shared with now, as the hub answered. */
function put(changed: Record<string, Audience>): void {
  if (shares.get().value === null) return void shares.load();
  shares.change(({ widgets }) => ({ widgets: Object.fromEntries(Object.entries({ ...widgets, ...changed }).filter(([, audience]) => !isNobody(audience))) }));
}

export async function setAudience(tile: string, body: AudienceUpdate): Promise<void> {
  put({ [tile]: await ask('PUT /api/shares/{tile}', { tile, body }) });
}

/** Shares a tile with one person, by their exact handle, or changes what they may do; whom else it is shared with stays. */
export async function sharePerson(tile: string, handle: string, access: ShareAccess): Promise<Audience> {
  const audience = await ask('PUT /api/shares/{tile}/people/{handle}', { tile, handle, body: { access } });
  put({ [tile]: audience });
  return audience;
}

/** Stops sharing a tile with one person; a list they are on still shows it to them. */
export async function stopPerson(tile: string, handle: string): Promise<void> {
  put({ [tile]: await ask('DELETE /api/shares/{tile}/people/{handle}', { tile, handle }) });
}

/** Shares several of their own tiles with the same people, lists and everyone here in one go, each besides whom it has. */
export async function shareTiles(tiles: string[], to: Omit<ManyShares, 'widgets'>): Promise<void> {
  put((await ask('POST /api/shares', { body: { widgets: tiles, ...to } })).widgets);
}

export async function createPublicLink(tile: string): Promise<void> {
  const { url } = await ask('POST /api/shares/{tile}/public-link', { tile });
  put({ [tile]: { ...audienceIn(shares.get().value, tile), public: { url, createdAt: new Date().toISOString() } } });
}

export async function revokePublicLink(tile: string): Promise<void> {
  await ask('DELETE /api/shares/{tile}/public-link', { tile });
  put({ [tile]: { ...audienceIn(shares.get().value, tile), public: null } });
}

// --- the lists ------------------------------------------------------------------------------

export async function createList(name: string): Promise<void> {
  await ask('POST /api/lists', { body: { name } });
  await lists.load();
}

export async function renameList(list: string, name: string): Promise<void> {
  await ask('PATCH /api/lists/{list}', { list, body: { name } });
  await Promise.all([lists.load(), shares.load()]);
}

export async function deleteList(list: string): Promise<void> {
  await ask('DELETE /api/lists/{list}', { list });
  await Promise.all([lists.load(), shares.load()]);
}

export async function addMember(list: string, handle: string): Promise<void> {
  await ask('PUT /api/lists/{list}/members/{handle}', { list, handle: handle.trim().toLowerCase() });
  await lists.load();
}

/** Removes a member from one of the person's lists, or, with their own handle, leaves a list. */
export async function removeMember(list: string, handle: string): Promise<void> {
  await ask('DELETE /api/lists/{list}/members/{handle}', { list, handle });
  await lists.load();
}

/** The person no longer wants what `owner` shares with them one by one; a list of theirs is left by itself (removeMember). */
export async function leaveOwner(owner: string): Promise<void> {
  await ask('DELETE /api/shared/{owner}', { owner });
  await lists.load();
}

/** The person clears their own marks in a tile, several as one change. */
export async function clearOwnMarks(owner: string, tile: string, keys: string[]): Promise<void> {
  await ask('POST /api/people/{owner}/{tile}/marks/clear', { owner, tile, body: { keys } });
  await answers.load();
}
