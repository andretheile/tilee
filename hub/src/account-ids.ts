// An account's id, and the way from a name to it. Inside the hub an account is its id, everywhere: in
// every table, folder, right, event and signed address. It is a lasting number (rules/addresses.ts),
// drawn when the account is made; it says nothing of whose it is, never changes and never comes again,
// so whoever has a handle after somebody else gets nothing of theirs.
//
// People, the files in a workspace, agents and the machines that run workspaces know an account by its
// handle, and a tile by its address, `@anna/budget`. So a handle or an address becomes an id where it
// comes in, and an id becomes a handle where it goes out, with the functions here. An address that is
// kept (a board, the notes, a rule of what must fit) stays the text it is and is read when it is used.
//
// Other Tilee servers are told both (docs/between-servers.md): what is shared with somebody there belongs
// to their number, whatever they are called later.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ACCOUNT_NUMBER_PATTERN } from '@tilee/rules/addresses';
import { LOCAL_USER } from './config.ts';
import { isFarOwner, parseWidgetRef, widgetRef, type AccountUser } from './shared/types.ts';

/**
 * The id of nobody: what a handle stands for that no account has, so that whatever is looked up for it
 * finds nothing, just as for an account that shares nothing.
 */
export const NOBODY = '0';

/** Whether `value` is the id of an account that can be: safe as a folder's name and in an address. */
export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && (value === LOCAL_USER || ACCOUNT_NUMBER_PATTERN.test(value));
}

/** The least of the numbers of 15 digits, and how many there are. */
const LEAST = 100_000_000_000_000n;
const NUMBERS = 900_000_000_000_000n;

/** A new account's id, drawn at random. */
export function newAccountId(): string {
  return String(LEAST + (randomBytes(8).readBigUInt64BE() % NUMBERS));
}

/** The id of the account with this handle, or NOBODY. */
export function idOf(db: DatabaseSync, handle: string): string {
  return (db.prepare('SELECT id FROM users WHERE handle = ?').get(handle) as { id: string } | undefined)?.id ?? NOBODY;
}

/** The handle of the account with this id, also while it is being deleted; the id itself once it is gone. */
export function handleOf(db: DatabaseSync, id: string): string {
  const row = db.prepare('SELECT handle FROM users WHERE id = ?1 UNION ALL SELECT handle FROM account_deletions WHERE user_id = ?1').get(id) as { handle: string } | undefined;
  return row?.handle ?? id;
}

/** An account as the stores hand it on: its id for whatever is looked up of it, its handle and name for whoever is told of it. */
export interface KnownAccount extends AccountUser {
  id: string;
}

/** What people are told of an account. */
export const toldOf = ({ handle, name }: AccountUser): AccountUser => ({ handle, name });

/** A line for the log with the accounts it names, `@` and an id, by their handles. */
export function withHandles(db: DatabaseSync, line: string): string {
  try {
    return line.replace(/@([1-9][0-9]{14})(?![0-9])/g, (_, id: string) => `@${handleOf(db, id)}`);
  } catch {
    // The database closed under a hub that is ending: the line as it is.
    return line;
  }
}

/** The address of a tile, `@anna/budget`, from its owner's id. */
export function refOf(db: DatabaseSync, owner: string, widget: string): string {
  return widgetRef(handleOf(db, owner), widget);
}

/**
 * The tile an address names, with its owner's id; null for an own tile's bare name. The owner is NOBODY
 * for a handle that no account has, and for every one in local mode, which has no accounts (no `db`).
 * Somebody on another server has no id here and stays their full address (isFarOwner).
 */
export function tileIn(db: DatabaseSync | undefined, ref: string): { owner: string; name: string } | null {
  const tile = parseWidgetRef(ref);
  if (!tile || (db && isFarOwner(tile.owner))) return tile;
  return { owner: db ? idOf(db, tile.owner) : NOBODY, name: tile.name };
}
