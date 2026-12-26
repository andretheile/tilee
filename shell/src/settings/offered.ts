// Which entries of the settings there are for whom. It is apart from what the window shows of them (entries.ts), which loads
// later: the chat asks it for the pages it leads to.

import { account, identities } from '../entry/index.ts';
import { kept, knownSigninOptions, type BoardResponse, type Me, type SigninOptions } from '../server/index.ts';
import { offersOwnWorkspace, type SettingsEntry, type ShownEntry } from '../settings-place.ts';

/** What decides which entries there are, and what some of them say: null where it is not known yet. */
export interface Here {
  board: BoardResponse | null;
  me: Me | null;
  /** What the server offers, known here as soon as it is known to whom. */
  options: SigninOptions | null;
}

export const hereWith = (board: BoardResponse | null, me: Me | null, options: SigninOptions | null): Here => ({ board, me, options: me && options });
export const hereNow = (board: BoardResponse | null): Here => hereWith(board, account.get().value, knownSigninOptions());

/** The entries in the list's order, heading by heading. */
const ENTRY_ORDER: readonly SettingsEntry[] = [
  'look',
  'arrange',
  'history',
  'agents',
  'workspace',
  'agent',
  'routines',
  'fits',
  'channels',
  'playbooks',
  'secrets',
  'mailbox',
  'database',
  'your-page',
  'page',
  'lists',
  'people',
  'language',
  'address',
  'timezone',
  'passkeys',
  'sign-ins',
  'account',
  'sign-out',
  'projects',
  'sources',
  'connectors',
  'apps',
  'page-accounts',
  'accounts',
  'new-accounts',
  'proposals',
];

/**
 * The entries this session is offered, in the list's order. `asked`, the one the address names, is there
 * with nothing in it yet too, and so is every one a search looks for (`searching`).
 */
export function offeredEntries(here: Here, asked: ShownEntry | null = null, searching = false): SettingsEntry[] {
  const { board, me, options } = here;
  const server = board?.mode === 'server';
  const page = board?.pages === true;
  const admin = me?.admin === true;
  /** The person's own account; not one of a page, which they act for. */
  const own = !me?.actor;
  // The workspace is a container.
  const contained = me?.workspaceMode === 'provisioned' || me?.workspaceMode === 'byo';
  const shown: Record<SettingsEntry, boolean> = {
    look: true,
    arrange: true,
    history: true,
    agents: true,
    agent: true,
    routines: true,
    fits: server,
    channels: true,
    // A board on the hub has no assistant, and so no instructions for one.
    playbooks: server,
    secrets: true,
    // Where the server offers it, for an account whose workspace is a container; the person's own, not
    // while acting for a page account, whose workspace every manager's assistant reads.
    mailbox: options?.mailboxes === true && contained && own,
    database: true,
    // Only for an account whose workspace is a container.
    projects: contained,
    sources: true,
    // A person's own account, on a server that offers it.
    workspace: offersOwnWorkspace(here),
    // A person's own account on a server; never while acting for a page account.
    connectors: server && own,
    'your-page': page,
    page,
    'page-accounts': true,
    lists: true,
    // Once a tile asked, or a person was told not to ask again.
    people: server && ((kept('GET /api/me/people').get().value?.answers.length ?? 0) > 0 || (kept('GET /api/me/ask-stops').get().value?.stops.length ?? 0) > 0),
    // Administrators only.
    'new-accounts': admin,
    // Not while acting for a page account: that session is no administrator's for the hub.
    accounts: admin && own,
    proposals: admin && board?.galleryProposals === true,
    language: true,
    // Where mail is set up, or the account has an address already.
    address: options?.codes === true || Boolean(me?.address),
    timezone: true,
    // The person's own, where the server has passkeys on; not while acting for a page account.
    passkeys: options?.passkeys === true && own,
    // The person's own, where the server offers sign-ins through other services or the account has
    // one; not while acting for a page account.
    'sign-ins': ((options?.providers?.length ?? 0) > 0 || (identities.get().value?.identities.length ?? 0) > 0) && own,
    // The person's own, where the server lets apps in; not while acting for a page account.
    apps: options?.apps === true && own,
    // The download for every account, deleting for the person's own.
    account: server,
    // A session to end: none on a board without accounts.
    'sign-out': server && me !== null,
  };
  return ENTRY_ORDER.filter((entry) => shown[entry] || (entry === 'people' && (asked === 'people' || searching) && server));
}
