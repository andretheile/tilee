// The settings window's entries by name and address, and the one way the page names where something
// is: "Settings, Secrets". Every sentence that sends a person to an entry builds its place with
// `settingsPlace`, so that it names the entry exactly as the window's list does. Nothing here needs
// the browser, so that the help's texts can use it where they are checked outside one.

import { t } from '../i18n/index.ts';
import { AGENT_SERVICES } from '../shared/index.ts';

export type SettingsEntry =
  | 'look'
  | 'arrange'
  | 'history'
  | 'agents'
  | 'agent'
  | 'routines'
  | 'fits'
  | 'channels'
  | 'playbooks'
  | 'secrets'
  | 'mailbox'
  | 'database'
  | 'projects'
  | 'sources'
  | 'workspace'
  | 'connectors'
  | 'your-page'
  | 'page'
  | 'page-accounts'
  | 'lists'
  | 'people'
  | 'server-ai'
  | 'accounts'
  | 'new-accounts'
  | 'proposals'
  | 'language'
  | 'address'
  | 'timezone'
  | 'passkeys'
  | 'sign-ins'
  | 'apps'
  | 'account'
  | 'sign-out';

/** The two entries that lead out of the window, to a page of their own. */
export type LeavingEntry = 'your-page' | 'lists';

/** An entry the window shows on its right. */
export type ShownEntry = Exclude<SettingsEntry, LeavingEntry>;

/** What a name depends on: the board, and the account as the hub says it (`GET /api/me`). */
export interface NameState {
  board: { mode: string } | null;
  me: { actor?: unknown } | null;
}

/** Whether the settings offer the account itself (its deletion): a person's own session on a server. */
export const offersAccountSettings = ({ board, me }: NameState): boolean => board?.mode === 'server' && me !== null && !me.actor;

/** Whether the settings offer a workspace of one's own: the server's mode, and the person's own account. */
export function offersOwnWorkspace({ me, options }: { me: { actor?: unknown; workspaceMode?: string } | null; options: { workspaceMode?: string } | null }): boolean {
  const offered = options?.workspaceMode === 'byo' || options?.workspaceMode === 'hybrid';
  return offered && me?.workspaceMode !== undefined && !me.actor;
}

/** Each entry's name in the list, and the title over it on the right. */
const NAMES: Record<SettingsEntry, (state: NameState | null) => string> = {
  look: () => t('Look'),
  arrange: () => t('Arrange each morning'),
  history: () => t('Board history'),
  agents: () => t('Your AI'),
  agent: () => t('Models and internet'),
  routines: () => t('Routines'),
  fits: () => t('What must fit'),
  channels: () => t('Notifications'),
  playbooks: () => t('Instructions for the assistant'),
  secrets: () => t('Keys and passwords'),
  mailbox: () => t('Mailbox'),
  database: () => t('Database'),
  projects: () => t('Projects'),
  sources: () => t('Publishing'),
  workspace: () => t('Where your AI runs'),
  connectors: () => t('Connectors'),
  'your-page': (state) => (state?.me?.actor ? t('Its page') : t('Your page')),
  page: () => t('Page settings'),
  'page-accounts': () => t('Page accounts'),
  lists: () => t('Your lists'),
  people: () => t('Your name in tiles'),
  'server-ai': () => AGENT_SERVICES.server,
  accounts: () => t('Accounts'),
  'new-accounts': () => t('New accounts'),
  proposals: () => t('Proposed for everyone'),
  language: () => t('Language'),
  address: () => t('E-mail address'),
  timezone: () => t('Time zone'),
  passkeys: () => t('Passkeys'),
  'sign-ins': () => t('Sign-ins'),
  apps: () => t('Apps with access'),
  account: (state) => (state === null || offersAccountSettings(state) ? t('Download and delete') : t('Download your tiles')),
  'sign-out': () => t('Sign out'),
};

/** The address of each entry the window shows: `/settings/<this>`. */
const SLUGS: Record<ShownEntry, string> = {
  look: 'look',
  arrange: 'arrange-each-morning',
  history: 'board-history',
  agents: 'agent-sign-in',
  agent: 'models-and-internet',
  routines: 'routines',
  fits: 'what-must-fit',
  channels: 'messages',
  playbooks: 'instructions-for-the-assistant',
  secrets: 'secrets',
  mailbox: 'mailbox',
  database: 'database',
  projects: 'projects',
  sources: 'publishing',
  workspace: 'workspace',
  connectors: 'connectors',
  page: 'page-settings',
  'page-accounts': 'page-accounts',
  people: 'your-name-in-tiles',
  'server-ai': 'server-ai',
  accounts: 'accounts',
  'new-accounts': 'new-accounts',
  proposals: 'proposed-for-everyone',
  language: 'language',
  address: 'e-mail-address',
  timezone: 'time-zone',
  passkeys: 'passkeys',
  'sign-ins': 'sign-ins',
  apps: 'apps-with-access',
  account: 'account',
  'sign-out': 'sign-out',
};

export function isLeaving(entry: SettingsEntry): entry is LeavingEntry {
  return entry === 'your-page' || entry === 'lists';
}

export function entryName(entry: SettingsEntry, state: NameState | null = null): string {
  return NAMES[entry](state);
}

/** A part of an entry to show first: the internet levels of Models and internet, or a project's card under Projects. */
export type SettingsFocus = 'internet' | 'leave-workspace' | { project: string } | null;

/** Where an entry is, in the page's words: "Settings, Secrets". The one way the page says it. */
export function settingsPlace(entry: SettingsEntry, state: NameState | null = null): string {
  return t('Settings, {entry}', { entry: entryName(entry, state) });
}

/** The window's address, at an entry or (null) at none in particular. */
export function settingsPath(entry: ShownEntry | null): string {
  return entry ? `/settings/${SLUGS[entry]}` : '/settings';
}

const SETTINGS_ROUTE = /^\/settings(?:\/([a-z-]+))?\/?$/;

/** What an address asks of the window: closed (null), open at no entry, or open at one. */
export function settingsOfPath(path: string): { entry: ShownEntry | null } | null {
  const found = SETTINGS_ROUTE.exec(path);
  if (!found) return null;
  const slug = found[1];
  const entry = slug ? ((Object.keys(SLUGS) as ShownEntry[]).find((each) => SLUGS[each] === slug) ?? null) : null;
  return { entry };
}
