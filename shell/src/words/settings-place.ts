// The settings window's entries by name and address, what stands in them, and the one way the page names where something
// is: "Settings, Your AI". Every sentence that sends a person somewhere in the settings builds its place with
// `settingsPlace`, so that it names the entry exactly as the window's list does. Nothing here needs
// the browser, so that the help's texts can use it where they are checked outside one.

import { t } from '../i18n/index.ts';
import { AGENT_SERVICES } from '../shared/index.ts';

/** What the window lists. */
export type SettingsEntry =
  | 'look'
  | 'history'
  | 'agents'
  | 'routines'
  | 'rules'
  | 'channels'
  | 'secrets'
  | 'mailbox'
  | 'database'
  | 'page'
  | 'lists'
  | 'account'
  | 'signing-in'
  | 'projects'
  | 'sources'
  | 'connectors'
  | 'apps'
  | 'page-accounts'
  | 'server-ai'
  | 'accounts'
  | 'new-accounts'
  | 'proposals';

/** What stands in an entry beside other things: each has a name, an address and search words of its own, and a place in its entry. */
const WITHIN = {
  models: 'agents',
  internet: 'agents',
  workspace: 'agents',
  arrange: 'routines',
  fits: 'rules',
  playbooks: 'rules',
  people: 'lists',
  name: 'account',
  language: 'account',
  timezone: 'account',
  download: 'account',
  'sign-out': 'account',
  'delete-account': 'account',
  address: 'signing-in',
  password: 'signing-in',
  passkeys: 'signing-in',
  'sign-ins': 'signing-in',
} as const satisfies Record<string, SettingsEntry>;

export type SettingsPart = keyof typeof WITHIN;

/** Wherever the settings can be opened: at an entry, or at a part of one. */
export type SettingsSpot = SettingsEntry | SettingsPart;

/** The entry that leads out of the window, to a page of its own. */
export type LeavingEntry = 'lists';

/** An entry the window shows on its right. */
export type ShownEntry = Exclude<SettingsEntry, LeavingEntry>;

export const isPart = (spot: SettingsSpot): spot is SettingsPart => spot in WITHIN;

/** The entry where `spot` is: itself, or the one it is a part of. */
export const entryOf = (spot: SettingsSpot): SettingsEntry => (isPart(spot) ? WITHIN[spot] : spot);

/** The parts of an entry, in the order in which they stand in it; none for an entry of one thing. */
export const partsOf = (entry: SettingsEntry): SettingsPart[] => (Object.keys(WITHIN) as SettingsPart[]).filter((part) => WITHIN[part] === entry);

/** What a name depends on: the account as the hub says it (`GET /api/me`), with `actor` while the person acts for a page account. */
export interface NameState {
  me: { actor?: unknown } | null;
}

/** Whether the settings offer a workspace of one's own: the server's mode, and the person's own account. */
export function offersOwnWorkspace({ me, options }: { me: { actor?: unknown; workspaceMode?: string } | null; options: { workspaceMode?: string } | null }): boolean {
  const offered = options?.workspaceMode === 'byo' || options?.workspaceMode === 'hybrid';
  return offered && me?.workspaceMode !== undefined && !me.actor;
}

/** Each entry's name in the list and over it on the right, and each part's over it there. */
const NAMES: Record<SettingsSpot, (state: NameState | null) => string> = {
  look: () => t('Look'),
  history: () => t('Board history'),
  agents: () => t('Your AI'),
  models: () => t('Models'),
  internet: () => t('Internet'),
  workspace: () => t('Where your AI runs'),
  routines: () => t('Routines'),
  arrange: () => t('Arrange each morning'),
  rules: () => t('Rules and instructions'),
  fits: () => t('What must fit'),
  playbooks: () => t('Instructions for the assistant'),
  channels: () => t('Notifications'),
  secrets: () => t('Keys and passwords'),
  mailbox: () => t('Mailbox'),
  database: () => t('Database'),
  projects: () => t('Projects'),
  sources: () => t('Publishing'),
  connectors: () => t('Connectors'),
  page: (state) => (state?.me?.actor ? t('Its page') : t('Your page')),
  'page-accounts': () => t('Page accounts'),
  lists: () => t('Your lists'),
  people: () => t('Your name in tiles'),
  'server-ai': () => AGENT_SERVICES.server,
  accounts: () => t('Accounts'),
  'new-accounts': () => t('New accounts'),
  proposals: () => t('Proposed for everyone'),
  account: () => t('Your account'),
  name: () => t('Name'),
  language: () => t('Language'),
  timezone: () => t('Time zone'),
  'sign-out': () => t('Sign out'),
  download: () => t('Download your tiles'),
  'delete-account': () => t('Delete your account'),
  'signing-in': () => t('Signing in'),
  address: () => t('E-mail address'),
  password: () => t('Password'),
  passkeys: () => t('Passkeys'),
  'sign-ins': () => t('Sign-ins'),
  apps: () => t('Apps with access'),
};

/** The address of each: `/settings/<this>`. One that was given out once stays. */
const SLUGS: Record<SettingsSpot, string> = {
  look: 'look',
  history: 'board-history',
  agents: 'agent-sign-in',
  models: 'models-and-internet',
  internet: 'internet',
  workspace: 'workspace',
  routines: 'routines',
  arrange: 'arrange-each-morning',
  rules: 'rules-and-instructions',
  fits: 'what-must-fit',
  playbooks: 'instructions-for-the-assistant',
  channels: 'messages',
  secrets: 'secrets',
  mailbox: 'mailbox',
  database: 'database',
  projects: 'projects',
  sources: 'publishing',
  connectors: 'connectors',
  page: 'page-settings',
  'page-accounts': 'page-accounts',
  lists: 'your-lists',
  people: 'your-name-in-tiles',
  'server-ai': 'server-ai',
  accounts: 'accounts',
  'new-accounts': 'new-accounts',
  proposals: 'proposed-for-everyone',
  account: 'account',
  name: 'your-name',
  language: 'language',
  timezone: 'time-zone',
  'sign-out': 'sign-out',
  download: 'download-your-tiles',
  'delete-account': 'delete-your-account',
  'signing-in': 'signing-in',
  address: 'e-mail-address',
  password: 'password',
  passkeys: 'passkeys',
  'sign-ins': 'sign-ins',
  apps: 'apps-with-access',
};

export const isLeaving = (entry: SettingsEntry): entry is LeavingEntry => entry === 'lists';

export function entryName(spot: SettingsSpot, state: NameState | null = null): string {
  return NAMES[spot](state);
}

/** What "Your name in tiles" is, said in the settings and where its answers are. */
export const peopleLead = (): string =>
  t('A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.');

/** What of an entry to show first, beside what its address says: a project's card under Projects, or the step that gives up a workspace of one's own. */
export type SettingsFocus = 'leave-workspace' | { project: string } | null;

/** Where something is, in the page's words: "Settings, Look", or "Settings, Signing in, Passkeys" for a part. The one way the page says it. */
export function settingsPlace(spot: SettingsSpot, state: NameState | null = null): string {
  const entry = entryName(entryOf(spot), state);
  return t('Settings, {entry}', { entry: isPart(spot) ? `${entry}, ${entryName(spot, state)}` : entry });
}

/** Where `spot` shows: the window's address at it, or that of the page an entry leads to; null for the window at nothing in particular. */
export function settingsPath(spot: SettingsSpot | null): string {
  if (spot === null) return '/settings';
  if (spot === 'lists') return '/lists';
  return spot === 'people' ? `/lists#${SLUGS.people}` : `/settings/${SLUGS[spot]}`;
}

const SETTINGS_ROUTE = /^\/settings(?:\/([a-z-]+))?\/?$/;

/** What an address asks of the window: closed (null), open at nothing in particular, or open at an entry or a part of one. */
export function settingsOfPath(path: string): { at: SettingsSpot | null } | null {
  const found = SETTINGS_ROUTE.exec(path);
  return found && { at: (Object.keys(SLUGS) as SettingsSpot[]).find((spot) => SLUGS[spot] === found[1]) ?? null };
}
