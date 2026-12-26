// The entries of the settings window as its list shows them: their headings, icons, leads and
// search words, who is offered which, and the search. Their names and addresses are in
// settings-place.ts. The window (SettingsWindow.tsx) lists them.

import type { ComponentType, ReactNode } from 'react';
import { account, identities } from '../entry/index.ts';
import { fold } from '../fold.ts';
import { t } from '../i18n/index.ts';
import { offers } from '../parts/offers.ts';
import { kept, knownSigninOptions, type Me, type SigninOptions, type BoardResponse } from '../server/index.ts';
import { entryName, offersAccountSettings, offersOwnWorkspace, settingsPlace, type SettingsEntry, type SettingsFocus, type ShownEntry } from '../settings-place.ts';
import {
  AgentIcon,
  ArrangeIcon,
  ClockIcon,
  DatabaseIcon,
  FileIcon,
  FitsIcon,
  FlagIcon,
  GalleryIcon,
  GlobeIcon,
  HistoryIcon,
  InviteIcon,
  KeyIcon,
  LevelsIcon,
  LinkIcon,
  LockIcon,
  MailIcon,
  PageIcon,
  PaletteIcon,
  PhoneIcon,
  PlugIcon,
  PushIcon,
  SendIcon,
  SignOutIcon,
  TermsIcon,
  UserIcon,
  UsersIcon,
} from '../components/icons.tsx';

/** An entry whose content is another area's: the page puts it here (page/). */
export interface SettingsSection {
  entry: ShownEntry;
  Content: ComponentType<{
    /** What of the entry to show first. */
    focus: SettingsFocus;
    /** Goes on to another entry. */
    onOpen: (entry: ShownEntry) => void;
    /** The title over the content, in place of the entry's own; null for that one. */
    onTitle: (title: string | null) => void;
    /** Closes the settings, over the First steps card. */
    onFirstSteps: () => void;
  }>;
}

export const settingsSections = offers<SettingsSection>();

/** What decides which entries there are, and what some of them say: null where it is not known yet. */
export interface Here {
  board: BoardResponse | null;
  me: Me | null;
  /** What the server offers, known here as soon as it is known to whom. */
  options: SigninOptions | null;
}

export const hereWith = (board: BoardResponse | null, me: Me | null, options: SigninOptions | null): Here => ({ board, me, options: me && options });
export const hereNow = (board: BoardResponse | null): Here => hereWith(board, account.get().value, knownSigninOptions());

/**
 * `advanced`: what few boards need, folded in the list. `admin`: an administrator's entries, about the
 * server and its accounts rather than the person's own board.
 */
export type SettingsHeading = 'board' | 'agent' | 'data' | 'sharing' | 'account' | 'advanced' | 'admin';

export const HEADING_NAMES: Record<SettingsHeading, () => string> = {
  board: () => t('Board'),
  agent: () => t('AI'),
  data: () => t('Data'),
  sharing: () => t('Sharing'),
  account: () => t('Account'),
  advanced: () => t('Advanced'),
  admin: () => t('Admin'),
};

interface EntryText {
  heading: SettingsHeading;
  icon: (props: { size?: number }) => ReactNode;
  /** What stands behind the title's "?"; none where the title says it all. The search looks in it too. */
  lead?: (here: Here) => string;
  /** A few more words the search finds it by, in the page's language. */
  words: () => string;
}

const ENTRY_TEXT: Record<SettingsEntry, EntryText> = {
  look: {
    heading: 'board',
    icon: PaletteIcon,
    words: () => t('theme design style appearance dark light mode night colour color background wallpaper picture photo image font text letters bigger size corners spacing slow animations#search'),
  },
  // The board that arranges itself each morning: a routine of the person's, marked to arrange it.
  arrange: {
    heading: 'board',
    icon: ArrangeIcon,
    lead: () => t('A routine of yours that sends you a message about the day each morning and puts your tiles in the order of what matters today.'),
    words: () => t('morning day summary order arrange routine automatic sort#search'),
  },
  // The board's saved versions, and the tiles one of them removed.
  history: {
    heading: 'board',
    icon: HistoryIcon,
    lead: () => t('Every saved version of your board. Restoring adds a new version; tile data stays as it is.'),
    words: () => t('undo restore back version backup older earlier recover deleted removed tile changes#search'),
  },
  agents: {
    heading: 'agent',
    icon: AgentIcon,
    lead: () => t("You sign in with your own account on the vendor's own site: this board never sees your password."),
    words: () => t('AI agent login sign in connect disconnect account subscription plan usage limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode pause sleep workspace#search'),
  },
  agent: {
    heading: 'agent',
    icon: LevelsIcon,
    words: () => t('AI model thinking level effort speed faster smarter cost price usage tokens web sites online#search'),
  },
  routines: {
    heading: 'agent',
    icon: ClockIcon,
    // The time zone the routines' times are in, once the routines are known.
    lead: () => {
      const lead = t('Prompts your assistant runs by itself on a schedule. Their answers appear in the assistant’s conversation.');
      const zone = kept('GET /api/routines').get().value?.timezone;
      return zone ? `${lead} ${t('Times are in {zone}.', { zone: zone.replace(/_/g, ' ') })}` : lead;
    },
    words: () => t('schedule daily every day repeat automatic prompt reminder remind alarm#search'),
  },
  // Rules in plain words that the hub checks by itself, without AI (rules/fits.ts).
  fits: {
    heading: 'agent',
    icon: FitsIcon,
    lead: (here) => t('Rules you told your assistant, such as “every match has four cars”. {app} checks them by itself, without AI, and says in Today when something does not fit.', { app: here.board?.appName ?? '' }),
    words: () => t('rule rules check watch warn conflict missing clash plan plans#search'),
  },
  // The channels through which the hub reaches the person outside the board.
  channels: {
    heading: 'agent',
    icon: SendIcon,
    lead: () => t('Besides the board, your assistant can reach you here. Only this is ever sent: the answers to what you write from there, the results of the routines you choose in the routines panel, questions from people you share tiles with, and what the assistant sends on purpose, where you allow it below.'),
    words: () => t('Telegram mail email messages push alerts reminder remind phone device#search'),
  },
  // The tiles' instructions for the assistant (playbooks), each followed or switched off.
  playbooks: {
    heading: 'agent',
    icon: TermsIcon,
    lead: () => t('Tiles can carry instructions that your assistant follows when it works with them. Here are all of them; each one can be switched off.'),
    words: () => t('playbook instructions rules follow switch off#search'),
  },
  secrets: {
    heading: 'data',
    icon: KeyIcon,
    lead: () => `${t('Keys and passwords that your tiles’ scripts need. A script gets only the ones its tile names.')} ${t('The value is encrypted on this page. The server passes it on and cannot read it, and nobody can see it here again.')}`,
    words: () => t('key secret token password API credentials#search'),
  },
  // Where the server offers it: the mailbox the assistant reads in the workspace.
  mailbox: {
    heading: 'data',
    icon: MailIcon,
    lead: () =>
      `${t('Your mail, for your assistant and its routines to read. Only read: nothing is sent, moved or deleted.')} ${t('Your assistant reads it in its chat and in routines, while its internet is “{off}” or “{search}” ({place}).', { off: t('Off#internet level'), search: t('Search#internet level'), place: settingsPlace('agent') })} ${t('For your calendar, put the Calendar tile from the gallery on your board.')}`,
    words: () => t('mail email inbox IMAP Gmail Outlook calendar#search'),
  },
  database: {
    heading: 'data',
    icon: DatabaseIcon,
    lead: () => `${t('What is kept for you over time, for tiles to ask questions of. Scripts and your AI fill it; tiles only read it, through the queries they declare.')} ${t('The number of rows is the database’s own estimate.')}`,
    words: () => t('tables SQL storage space queries#search'),
  },
  // Projects kept in the workspace: repositories and packages from PyPI.
  projects: {
    heading: 'advanced',
    icon: FileIcon,
    lead: () => t('A project is a program from a repository or as packages from PyPI, such as your own sync or someone’s open-source tool, that tiles can use. Each runs as a user of its own and reaches only the hosts listed here. Nothing is added or changed without your yes here; at most {n} projects.', { n: String(kept('GET /api/projects').get().value?.slots ?? 4) }),
    words: () => t('repository packages PyPI Python settings Einstellungen#search'),
  },
  // Sources that publish into the account from outside.
  sources: {
    heading: 'advanced',
    icon: PushIcon,
    lead: () => t('A project of your own, such as a website with its own build, can publish tiles and sites into this account. Each source gets a key that can do that and nothing else: it reads nothing, and it replaces only what it published itself.'),
    words: () => t('repository sites push deploy#search'),
  },
  workspace: {
    heading: 'agent',
    icon: PlugIcon,
    lead: () => t('The private place where your AI builds your tiles and where their small scripts and your routines run: on this server, or on your own computer.'),
    words: () => t('container computer server cloud hosted pairing#search'),
  },
  // A computer of the person's at home that runs the scripts of the tiles they allow there.
  connectors: {
    heading: 'advanced',
    icon: PlugIcon,
    lead: () => t('A connector is a small program on a computer in your home, such as a Raspberry Pi, that runs the scripts of the tiles you allow there. Only it reaches your home network, a smart plug for example, and it runs nothing of a tile before you allow that tile on your board.'),
    words: () => t('home network smart home plug Raspberry Pi local device#search'),
  },
  'your-page': {
    heading: 'sharing',
    icon: PageIcon,
    words: () => t('profile public website open#search'),
  },
  page: {
    heading: 'sharing',
    icon: PageIcon,
    lead: () => t('Your board as other people may see it, at an address of its own.'),
    words: () => t('profile public website address link share search engines Explore#search'),
  },
  'page-accounts': {
    heading: 'advanced',
    icon: FlagIcon,
    lead: () => t('An account for a thing rather than a person, such as a project, with its own board and page. Nobody signs in to it: the people who manage it switch into it.'),
    words: () => t('project switch managers#search'),
  },
  lists: {
    heading: 'sharing',
    icon: UsersIcon,
    words: () => t('people groups audience share family friends contacts#search'),
  },
  // Each answer to a tile that knows its people, to change at any time.
  people: {
    heading: 'sharing',
    icon: UsersIcon,
    lead: () => t('A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.'),
    words: () => t('privacy shown name question ask stop#search'),
  },
  // Every account on the hub, with deleting one.
  accounts: {
    heading: 'admin',
    icon: UsersIcon,
    lead: (here) => t('Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.', { place: settingsPlace('new-accounts', here) }),
    words: () => t('admin users people members delete mail address handle workspace terms#search'),
  },
  // How new accounts come: registration, the places, and invitations.
  'new-accounts': {
    heading: 'admin',
    icon: InviteIcon,
    lead: () => t('Who can make an account here, the places left, and links for people you invite. Each link makes one account.'),
    words: () => t('admin invite invitation link registration sign up places#search'),
  },
  // Where the server has the gallery's App: what people propose for everyone.
  proposals: {
    heading: 'admin',
    icon: GalleryIcon,
    lead: () => t('Tiles and looks that people of this server propose for the gallery shared with everyone. Look at each before you send it: it is proposed publicly there, named as proposed by its person’s handle.'),
    words: () => t('admin GitHub gallery pull request#search'),
  },
  // Found by its name in the other language too: whoever has the wrong one looks for that.
  language: {
    heading: 'account',
    icon: GlobeIcon,
    words: () => t('Sprache Deutsch German English Englisch translate translation#search'),
  },
  address: {
    heading: 'account',
    icon: MailIcon,
    lead: (here) => t('Add one to sign in with it, and to set a new password yourself if you ever forget yours. Other people on {app} never see it.', { app: here.board?.appName ?? '' }),
    words: () => t('mail email password change forgotten code login#search'),
  },
  timezone: {
    heading: 'account',
    icon: ClockIcon,
    words: () => t('clock time summer time place region#search'),
  },
  // Passkeys beside the password, where the server has them on.
  passkeys: {
    heading: 'account',
    icon: LockIcon,
    lead: () => t('A passkey signs you in with your device: your fingerprint, your face or its PIN, and no password to type. Your password stays and works as before; a new password removes every passkey and every sign-in with another service.'),
    words: () => t('password sign in login device fingerprint face security#search'),
  },
  // Sign-ins through other services, where the server offers them or the account has one.
  'sign-ins': {
    heading: 'account',
    icon: LinkIcon,
    lead: () =>
      account.get().value?.noPassword
        ? t('You sign in to your board with an account you have at another service. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you.')
        : t('Sign in with an account you have at another service instead of typing your password. That service learns that you signed in here, and when; this board keeps only which service it is and the id it gives you. Your password stays and works as before; a new password removes every sign-in with another service and every passkey.'),
    words: () => t('password sign in service account login security#search'),
  },
  // Server mode, where the administrator let them in (MCP): AI apps of the person's own, such as
  // Claude or ChatGPT, that reach the board through MCP after a sign-in here.
  apps: {
    heading: 'advanced',
    icon: PhoneIcon,
    lead: () => t('AI apps of yours, such as Claude or ChatGPT, that you let use your board with your assistant’s rights. Each one keeps its access until you remove it here.'),
    words: () => t('MCP Claude ChatGPT Gemini AI app phone access OAuth#search'),
  },
  // First what a person takes along, then leaving. The download is every account's, deleting the
  // person's own only, so its name says which.
  account: {
    heading: 'account',
    icon: UserIcon,
    lead: (here) => (offersAccountSettings(here) ? t('Your account on this server: taking your tiles along, and deleting it.') : t('The code of this account’s tiles, to take along.')),
    words: () => t('export zip backup data copy leave delete close account privacy#search'),
  },
  'sign-out': {
    heading: 'account',
    icon: SignOutIcon,
    lead: () => t('Signs you out in this browser. Your board and your routines go on, and your other devices stay signed in.'),
    words: () => t('log out logout log off sign off leave switch account#search'),
  },
};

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

export const HEADING_ORDER: readonly SettingsHeading[] = ['board', 'agent', 'data', 'sharing', 'account', 'advanced', 'admin'];

export function entryHeading(entry: SettingsEntry): SettingsHeading {
  return ENTRY_TEXT[entry].heading;
}

export function entryIcon(entry: SettingsEntry): EntryText['icon'] {
  return ENTRY_TEXT[entry].icon;
}

export function entryLead(entry: ShownEntry, here: Here): string | undefined {
  return ENTRY_TEXT[entry].lead?.(here);
}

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

/** How many of the words `entry` has in its name, its lead or its search words. */
function wordsFound(entry: SettingsEntry, words: readonly string[], here: Here): number {
  const text = ENTRY_TEXT[entry];
  const haystack = fold([entryName(entry, here), text.lead?.(here) ?? '', text.words()].join(' '));
  return words.filter((word) => haystack.includes(word)).length;
}

/**
 * The entries of `offered` a search finds, in their order: those with every word; where none has
 * them all ("how do I change the font"), those with the most of its longer words.
 */
export function matchingEntries(offered: readonly SettingsEntry[], words: readonly string[], here: Here): SettingsEntry[] {
  if (words.length === 0) return [...offered];
  const every = offered.filter((entry) => wordsFound(entry, words, here) === words.length);
  if (every.length > 0) return every;
  const longer = words.filter((word) => word.length > 3);
  const counts = offered.map((entry) => wordsFound(entry, longer, here));
  const most = Math.max(0, ...counts);
  return most === 0 ? [] : offered.filter((_, i) => counts[i] === most);
}
