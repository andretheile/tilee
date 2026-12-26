// What is in the tiles on the person's page: read once for all frames of a tile, kept as the hub changes it, and written
// through the one queue of the page (writes.ts), which holds what the hub cannot take yet.

import { useEffect, useState } from 'react';
import { t } from '../i18n/index.ts';
import { held } from '../parts/held.ts';
import { askQuery, errorFrom, errorSentence, hear, hubDown, HubError, hubFetch, hubFetchWatched, hubGet, onceForgotten, onceUp, signedOut, UnreachableError, whenBack, whenFirstUp, whenLeaving, whenMissed, whenSignedOut, type Me, type PutDataResponse, type QueryAnswer, type QueryParam, type TileHolds, type TileWriter } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { around, knownTitle } from './around.ts';
import { ChangedError, ReplacedError, type DataEntry, type WriteHow } from './data-source.ts';
import { tellsNews } from './news.ts';
import { ensurePeople } from './people.ts';
import { TileWrites, type WriteAnswer, type WritesAround } from './writes.ts';

type Hearer = (entry: DataEntry) => void;

const EMPTY: DataEntry = { data: null, updatedAt: null, by: null };

const entries = new Map<string, DataEntry>();
const hearers = new Map<string, Set<Hearer>>();
const inflight = new Map<string, Promise<DataEntry>>();
/** Counts who signed out here: an answer to one of them is not kept for whoever signs in next. */
let turn = 0;
/** The titles of the tiles that wrote: one that is gone from the board can still be named (changeLost). */
const titles = new Map<string, string>();

/** The tiles with a change that waits for the hub. */
export const waitingTiles = held<readonly string[]>([]);

/** The address of a tile's data: the person's own, or one someone shares (`@owner/name`). */
function dataPath(key: string): string {
  const ref = parseWidgetRef(key);
  return ref ? `/api/shared/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/data` : `/api/data/${encodeURIComponent(key)}`;
}

/** Whether what was stored at `next` is newer than what was stored at `current`. */
function isNewer(next: string | null, current: string | null): boolean {
  if (next === null) return false;
  return current === null || Date.parse(next) > Date.parse(current);
}

function apply(name: string, entry: DataEntry): void {
  const current = entries.get(name);
  if (current && !isNewer(entry.updatedAt, current.updatedAt)) return;
  entries.set(name, entry);
  for (const hearer of [...(hearers.get(name) ?? [])]) hearer(entry);
}

function read(name: string): Promise<DataEntry> {
  const running = inflight.get(name);
  if (running) return running;
  const asked = turn;
  const request = (async () => {
    let holds: DataEntry | null = null;
    let isKnown = true;
    try {
      const res = await hubGet(dataPath(name));
      if (res.ok) {
        const { data, updatedAt, by } = (await res.json()) as TileHolds;
        holds = { data, updatedAt, by: by ?? null };
      } else isKnown = res.status !== 401;
    } catch {
      // Offline: the tile starts with null and catches up after reconnecting.
    }
    if (asked !== turn) return EMPTY;
    inflight.delete(name);
    if (holds) apply(name, holds);
    if (!isKnown) signedOut();
    if (!entries.has(name)) entries.set(name, EMPTY);
    return entries.get(name) ?? EMPTY;
  })();
  inflight.set(name, request);
  return request;
}

/** What is in a tile, from the hub the first time. */
export function ensureData(name: string): Promise<DataEntry> {
  const there = entries.get(name);
  return there ? Promise.resolve(there) : read(name);
}

/** The same for a frame that still loads. What is read before the stream is up is read again (readAgain), so this waits for it. */
export const expectData = (name: string): void => onceUp(() => void ensureData(name));

export function subscribeData(name: string, hearer: Hearer): () => void {
  const all = hearers.get(name) ?? new Set();
  hearers.set(name, all.add(hearer));
  return () => all.delete(hearer);
}

/** What is in a tile, as it changes: null until that is known, and while no tile is asked for. One that cannot be read holds nothing. */
export function useTileData(name: string | null): DataEntry | null {
  const [entry, setEntry] = useState<DataEntry | null>(null);
  useEffect(() => {
    setEntry(null);
    if (name === null) return;
    let here = true;
    const off = subscribeData(name, setEntry);
    void ensureData(name).then((now) => here && setEntry(now));
    return () => {
      here = false;
      off();
    };
  }, [name]);
  return entry;
}

/**
 * Reads again what the tiles read: what is there and what is on its way. A request on its way may have begun before the
 * stream was up, and so may not have what changed since: another one follows it.
 */
function readAgain(): void {
  for (const name of new Set([...entries.keys(), ...inflight.keys()])) {
    const running = inflight.get(name);
    if (running) void running.then(() => read(name));
    else void read(name);
  }
}

const writes = new TileWrites({
  account: () => around().board()?.user ?? null,
  isStill,
  down: hubDown,
  back: whenBack,
  send,
  isTheirs,
  stored: (name) => entries.get(name) ?? EMPTY,
  heard: apply,
  waiting: waitingTiles.set,
  refused,
  notTheirs: () => {
    signedOut();
    void around().refresh();
  },
});

/**
 * Stores what is in a tile: one of the person's own, or someone else's that they may edit (`@owner/name`), whose write
 * the hub allows or refuses. With `base` only while that is still the stored version; else it throws ChangedError with
 * what is stored now. Every frame of the tile hears of it before this resolves.
 *
 * While the hub cannot be reached the write waits, in memory, and is sent once it is back (writes.ts says which, and in
 * what order).
 */
export function putData(name: string, data: unknown, base?: string | null, how: WriteHow = {}): Promise<string> {
  const title = knownTitle(name);
  if (title) titles.set(name, title);
  // A browser that cannot tell counts as pressed.
  const pressed = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false;
  return writes.put(name, data, base, how, pressed);
}

/** Whether the hub still knows this browser as `account`; null when it could not be asked. */
async function isStill(account: string | null): Promise<boolean | null> {
  // A local hub has no accounts.
  if (account === null) return true;
  try {
    const res = await hubFetch('/api/me', { headers: { Accept: 'application/json' } });
    if (res.ok) return ((await res.json()) as Me).user.handle === account;
    if (res.status === 401) return false;
  } catch {
    // As after any other answer that says nothing about the account.
  }
  return null;
}

/**
 * Whether `account` is the writer that the hub names. A tile that knows its people names each by an id of its own, and
 * nobody for whoever has not said yes to it.
 */
async function isTheirs(name: string, by: DataEntry['by'], account: string | null): Promise<boolean> {
  const id = by?.id ?? null;
  if (id === account) return true;
  const people = await ensurePeople(name);
  return people !== null && people.me === id;
}

/** Sends a tile's data once (WritesAround, `send`). */
async function send({ name, data, base, now }: Parameters<WritesAround['send']>[0]): Promise<WriteAnswer | null> {
  // Whoever changes something in a tile has looked at it; a change that waited for the network was made earlier.
  const looked = now && tellsNews(around().board(), name);
  const params = [...(base === undefined ? [] : [`base=${base === null ? '' : encodeURIComponent(base)}`]), ...(looked ? ['looked=1'] : [])];
  try {
    const res = await hubFetchWatched(`${dataPath(name)}${params.length > 0 ? `?${params.join('&')}` : ''}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.ok) {
      const { updatedAt, by } = (await res.json()) as PutDataResponse;
      return { as: 'stored', entry: { data, updatedAt, by: by ?? null } };
    }
    if (res.status === 409) {
      const body = (await res.json().catch(() => null)) as (TileHolds & { error?: { code: string; message: string } }) | null;
      if (body?.error?.code === 'changed') return { as: 'changed', error: new ChangedError(body.error.message, { data: body.data, updatedAt: body.updatedAt, by: body.by ?? null }) };
    }
    const error = await errorFrom(res);
    return { as: 'refused', error: error.code === 'read_only' ? new HubError(t('This tile is read-only here: its owner no longer lets you change it.'), error.code, error.status, true) : error };
  } catch (error) {
    if (error instanceof UnreachableError) return null;
    throw error;
  }
}

/** The hub did not take what is in a tile, for another reason than newer data. */
function refused(name: string, error: unknown, waited: boolean): void {
  // The tile that shows the error may be gone.
  if (waited) changeLost(name, error);
  if (!(error instanceof HubError)) return;
  // Refused while the frame still thought it could edit: the access changed, so the board is asked for again.
  if (parseWidgetRef(name) && (error.code === 'read_only' || error.status === 404)) void around().refresh();
  if (error.status === 401) signedOut();
}

/** A write of a frame that is gone by now was refused: the person is told outside the tile. */
export function changeLost(key: string, error: unknown): void {
  if (error instanceof ReplacedError) return;
  const title = titles.get(key) ?? key;
  const changed = error instanceof ChangedError;
  const unshared = parseWidgetRef(key) !== null && error instanceof HubError && error.status === 404;
  around().say(() =>
    changed
      ? t('Your last changes in “{title}” were not saved: somebody else changed it meanwhile, and the tile was closed. Look at it again.', { title })
      : t('Your last changes in “{title}” were not saved. {reason}', { title, reason: unshared ? t('The tile is no longer shared with you.') : errorSentence(error) }),
  );
}

/** One of a tile's named queries: of the person's own from the manifest of the board they look at, of one someone shares from its published one. */
export function query(key: string, name: string, params: QueryParam[]): Promise<QueryAnswer> {
  const ref = parseWidgetRef(key);
  const url = ref
    ? `/api/shared/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}/queries/${encodeURIComponent(name)}`
    : `/api/queries/${encodeURIComponent(key)}/${encodeURIComponent(name)}${around().view() === 'published' ? '?view=published' : ''}`;
  return askQuery(url, params);
}

/**
 * Calls `fn(true)` each time the account's workspace is connected again after it was not, `fn(false)` each time it goes
 * away. Null for a tile someone shares: this page knows nothing of its workspace.
 */
export function whenWorkspaceBack(key: string, fn: (online: boolean) => void): (() => void) | null {
  if (parseWidgetRef(key)) return null;
  const { board, subscribe } = around();
  const there = () => board()?.workspace?.online ?? null;
  let online = there();
  return subscribe(() => {
    const was = online;
    online = there();
    if (online === true && was === false) fn(true);
    else if (online === false && was === true) fn(false);
  });
}

type Said = { data: unknown; updatedAt: string; by?: TileWriter | null };
hear<Said & { name: string }>('data', ({ name, data, updatedAt, by }) => apply(name, { data, updatedAt, by: by ?? null }));
hear<Said & { ref: string }>('shared-data', ({ ref, data, updatedAt, by }) => apply(ref, { data, updatedAt, by: by ?? null }));
// Something was shared, or is no longer: a tile that is shared again starts from what the hub says then.
hear('shared', () => {
  for (const key of [...entries.keys()]) if (key.startsWith('@')) entries.delete(key);
});
whenFirstUp(readAgain);
whenMissed(readAgain);

/** Whether a change of a tile still waits for the hub, which would be lost with the page. */
export const changesWait = (): boolean => waitingTiles.get().length > 0;

/** Resolves once every change is with the hub; the moments between let board.update try again on newer data. */
async function changesSent(): Promise<void> {
  if (!changesWait()) return;
  // That can take as long as the network is away, so the page says what it waits for.
  around().say(() => t('Your last changes still wait for the network. This goes on by itself as soon as they are saved.'), 'info');
  while (changesWait()) await new Promise((resolve) => window.setTimeout(resolve, 100));
}
// Signing out, or going on with another account, lets the changes go first: afterwards they could be sent for nobody.
whenLeaving(changesSent, { switching: true });

/** A change that still waits is never sent for whoever signs in next. */
let lost = false;
whenSignedOut(() => {
  lost = writes.wait;
  writes.dropAll();
  turn++;
  entries.clear();
  inflight.clear();
});
onceForgotten(() => {
  if (lost) around().say(() => t('Your last changes in a tile were not saved: this browser was signed out before they could be sent.'));
});
