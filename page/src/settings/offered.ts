// Which entries of the settings there are for whom. It is apart from what the window shows of them (entries.ts), which loads
// later: the chat asks it for the pages it leads to.

import { identities, useAccount } from '../entry/index.ts';
import { useSigninOptions, type BoardResponse, type Me, type SigninOptions } from '../server/index.ts';
import { hasBoards } from '../parts/has-boards.ts';
import { offersOwnWorkspace, partsOf, type SettingsEntry, type SettingsSpot } from '../words/settings-place.ts';

/** What decides which entries there are, and what some of them say: null where it is not known yet. */
export interface Here {
  board: BoardResponse | null;
  me: Me | null;
  /** What the server offers, known here as soon as it is known to whom. */
  options: SigninOptions | null;
}

export function useHereWith(board: BoardResponse | null): Here {
  const me = useAccount();
  const options = useSigninOptions();
  return { board, me, options: me && options };
}

/** The entries in the list's order, heading by heading. */
const ENTRY_ORDER: readonly SettingsEntry[] = [
  'look',
  'history',
  'agents',
  'routines',
  'rules',
  'channels',
  'secrets',
  'mailbox',
  'database',
  'page',
  'lists',
  'account',
  'signing-in',
  'projects',
  'sources',
  'connectors',
  'apps',
  'page-accounts',
  'server-ai',
  'accounts',
  'new-accounts',
  'proposals',
];

/** All that there is to set where the plain chat is all there is: the person's account, and the server for who runs it. */
const WITHOUT_BOARDS: ReadonlySet<SettingsSpot> = new Set<SettingsSpot>([
  ...(['account', 'name', 'language', 'timezone', 'sign-out', 'delete-account'] as const),
  ...(['signing-in', 'address', 'password', 'passkeys', 'sign-ins'] as const),
  ...(['server-ai', 'accounts', 'new-accounts'] as const),
]);

/** Whether this session is offered `spot`. An entry that only holds parts is there with any of them. */
export function isOffered(spot: SettingsSpot, here: Here): boolean {
  if (!hasBoards && !WITHOUT_BOARDS.has(spot)) return false;
  const { board, me, options } = here;
  const server = board?.mode === 'server';
  const admin = me?.admin === true;
  /** The person's own account; not one of a page, which they act for. */
  const own = !me?.actor;
  // The workspace is a container.
  const contained = me?.workspaceMode === 'provisioned' || me?.workspaceMode === 'byo';
  /** Without a workspace there is no AI whose model could be chosen, or that could arrange a board. */
  const withAi = me?.workspaceMode !== 'hub';
  switch (spot) {
    case 'look':
    case 'history':
    case 'agents':
    case 'routines':
    case 'channels':
    case 'secrets':
    case 'database':
    case 'sources':
    case 'page-accounts':
    case 'lists':
    case 'account':
    case 'language':
    case 'timezone':
      return true;
    case 'models':
    case 'internet':
    case 'arrange':
      return withAi;
    case 'fits':
    // A board on the hub has no assistant, and so no instructions for one.
    case 'playbooks':
    case 'people':
    // The download is for every account, deleting for the person's own.
    case 'download':
      return server;
    // Where the server offers it, for an account whose workspace is a container; the person's own, not
    // while acting for a page account, whose workspace every manager's assistant reads.
    case 'mailbox':
      return options?.mailboxes === true && contained && own;
    // Only for an account whose workspace is a container.
    case 'projects':
      return contained;
    // A person's own account, on a server that offers it.
    case 'workspace':
      return offersOwnWorkspace(here);
    // A person's own account on a server; never while acting for a page account.
    case 'connectors':
      return server && own;
    case 'page':
      return board?.pages === true;
    // Administrators only.
    case 'new-accounts':
      return admin;
    // Not while acting for a page account: that session is no administrator's for the hub.
    case 'server-ai':
    case 'accounts':
      return admin && own;
    case 'proposals':
      return admin && board?.galleryProposals === true;
    // A session to end, and somebody's: none on a board without accounts.
    case 'name':
    case 'sign-out':
      return server && me !== null;
    case 'delete-account':
    case 'password':
      return server && me !== null && own;
    // Where mail is set up, or the account has an address already.
    case 'address':
      return options?.codes === true || Boolean(me?.address);
    // The person's own, where the server has passkeys on; not while acting for a page account.
    case 'passkeys':
      return options?.passkeys === true && own;
    // The person's own, where the server offers sign-ins through other services or the account has
    // one; not while acting for a page account.
    case 'sign-ins':
      return ((options?.providers?.length ?? 0) > 0 || (identities.get().value?.identities.length ?? 0) > 0) && own;
    // The person's own, where the server lets apps in; not while acting for a page account.
    case 'apps':
      return options?.apps === true && own;
    case 'rules':
    case 'signing-in':
      return partsOf(spot).some((part) => isOffered(part, here));
  }
}

/** The entries this session is offered, in the list's order. */
export const offeredEntries = (here: Here): SettingsEntry[] => ENTRY_ORDER.filter((entry) => isOffered(entry, here));
