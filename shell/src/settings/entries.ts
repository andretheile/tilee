// The entries of the settings window as its list shows them, and the parts that stand in some of them: their headings,
// icons, leads and search words, and the search. Their names and addresses are in settings-place.ts, who is offered
// which in offered.ts. The window (SettingsWindow.tsx) lists them.

import type { ReactNode } from 'react';
import { account } from '../entry/index.ts';
import { fold } from '../rules/fold.ts';
import { t } from '../i18n/index.ts';
import { hasBoards } from '../parts/has-boards.ts';
import { kept } from '../server/index.ts';
import { entryName, settingsPlace, type SettingsEntry, type SettingsSpot } from '../words/settings-place.ts';
import {
  AgentIcon,
  ArrangeIcon,
  ClockIcon,
  DatabaseIcon,
  DownloadIcon,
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
  TrashIcon,
  UserIcon,
  UsersIcon,
} from '../parts/icons.tsx';
import type { Here } from './offered.ts';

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

interface SpotText {
  icon: (props: { size?: number }) => ReactNode;
  /** What stands behind the title's "?"; none where the title says it all. The search looks in it too. */
  lead?: (here: Here) => string;
  /** A few more words the search finds it by, in the page's language. */
  words?: () => string;
}

const TEXTS: Record<SettingsSpot, SpotText> = {
  look: {
    icon: PaletteIcon,
    words: () => t('theme design style appearance dark light mode night colour color background wallpaper picture photo image font text letters bigger size corners spacing slow animations wall mode tablet kiosk screen#search'),
  },
  // The board's saved versions, and the tiles one of them removed.
  history: {
    icon: HistoryIcon,
    lead: () => t('Every saved version of your board. Restoring adds a new version; tile data stays as it is.'),
    words: () => t('undo restore back version backup older earlier recover deleted removed tile changes#search'),
  },
  agents: {
    icon: AgentIcon,
    lead: () => t("You sign in with your own account on the vendor's own site: this board never sees your password."),
    words: () => t('AI agent login sign in connect disconnect account subscription plan usage limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode pause sleep workspace#search'),
  },
  models: {
    icon: LevelsIcon,
    words: () => t('AI model thinking level effort speed faster smarter cost price usage tokens#search'),
  },
  internet: {
    icon: GlobeIcon,
    words: () => t('web sites online search the web#search'),
  },
  workspace: {
    icon: PlugIcon,
    lead: () => t('The private place where your AI builds your tiles and where their small scripts and your routines run: on this server, or on your own computer.'),
    words: () => t('container computer server cloud hosted pairing#search'),
  },
  routines: {
    icon: ClockIcon,
    // The time zone the routines' times are in, once the routines are known.
    lead: () => {
      const lead = t('Prompts your assistant runs by itself on a schedule. Their answers appear in the assistant’s conversation.');
      const zone = kept('GET /api/routines').get().value?.timezone;
      return zone ? `${lead} ${t('Times are in {zone}.', { zone: zone.replace(/_/g, ' ') })}` : lead;
    },
    words: () => t('schedule daily every day repeat automatic prompt reminder remind alarm#search'),
  },
  // The board that arranges itself each morning: a routine of the person's, marked to arrange it.
  arrange: {
    icon: ArrangeIcon,
    lead: () => t('A routine of yours that sends you a message about the day each morning and puts your tiles in the order of what matters today.'),
    words: () => t('morning day summary order arrange routine automatic sort#search'),
  },
  // What the assistant keeps to, whoever wrote it.
  rules: { icon: TermsIcon },
  // Rules in plain words that the hub checks by itself, without AI (rules/fits.ts).
  fits: {
    icon: FitsIcon,
    lead: (here) => t('Rules you told your assistant, such as “every match has four cars”. {app} checks them by itself, without AI, and says in Today when something does not fit.', { app: here.board?.appName ?? '' }),
    words: () => t('rule rules check watch warn conflict missing clash plan plans#search'),
  },
  // The tiles' instructions for the assistant (playbooks), each followed or switched off.
  playbooks: {
    icon: TermsIcon,
    lead: () => t('Tiles can carry instructions that your assistant follows when it works with them. Here are all of them; each one can be switched off.'),
    words: () => t('playbook instructions rules follow switch off#search'),
  },
  // The channels through which the hub reaches the person outside the board.
  channels: {
    icon: SendIcon,
    lead: () => t('Besides the board, your assistant can reach you here. Only this is ever sent: the answers to what you write from there, the results of the routines you choose in the routines panel, questions from people you share tiles with, and what the assistant sends on purpose, where you allow it below.'),
    words: () => t('Telegram mail email messages push alerts reminder remind phone device#search'),
  },
  secrets: {
    icon: KeyIcon,
    lead: () => `${t('Keys and passwords that your tiles’ scripts need. A script gets only the ones its tile names.')} ${t('The value is encrypted on this page. The server passes it on and cannot read it, and nobody can see it here again.')}`,
    words: () => t('key secret token password API credentials#search'),
  },
  // Where the server offers it: the mailbox the assistant reads in the workspace.
  mailbox: {
    icon: MailIcon,
    lead: () =>
      `${t('Your mail, for your assistant and its routines to read. Only read: nothing is sent, moved or deleted.')} ${t('Your assistant reads it in its chat and in routines, while its internet is “{off}” or “{search}” ({place}).', { off: t('Off#internet level'), search: t('Search#internet level'), place: settingsPlace('internet') })} ${t('For your calendar, put the Calendar tile from the gallery on your board.')}`,
    words: () => t('mail email inbox IMAP Gmail Outlook calendar#search'),
  },
  database: {
    icon: DatabaseIcon,
    lead: () => `${t('What is kept for you over time, for tiles to ask questions of. Scripts and your AI fill it; tiles only read it, through the queries they declare.')} ${t('The number of rows is the database’s own estimate.')}`,
    words: () => t('tables SQL storage space queries#search'),
  },
  // Projects kept in the workspace: repositories and packages from PyPI.
  projects: {
    icon: FileIcon,
    lead: () => t('A project is a program from a repository or as packages from PyPI, such as your own sync or someone’s open-source tool, that tiles can use. Each runs as a user of its own and reaches only the hosts listed here. Nothing is added or changed without your yes here; at most {n} projects.', { n: String(kept('GET /api/projects').get().value?.slots ?? 4) }),
    words: () => t('repository packages PyPI Python settings Einstellungen#search'),
  },
  // Sources that publish into the account from outside.
  sources: {
    icon: PushIcon,
    lead: () => t('A project of your own, such as a website with its own build, can publish tiles and sites into this account. Each source gets a key that can do that and nothing else: it reads nothing, and it replaces only what it published itself.'),
    words: () => t('repository sites push deploy#search'),
  },
  // A computer of the person's at home that runs the scripts of the tiles they allow there.
  connectors: {
    icon: PlugIcon,
    lead: () => t('A connector is a small program on a computer in your home, such as a Raspberry Pi, that runs the scripts of the tiles you allow there. Only it reaches your home network, a smart plug for example, and it runs nothing of a tile before you allow that tile on your board.'),
    words: () => t('home network smart home plug Raspberry Pi local device#search'),
  },
  page: {
    icon: PageIcon,
    lead: () => t('Your board as other people may see it, at an address of its own.'),
    words: () => t('profile public website address link share search engines Explore#search'),
  },
  'page-accounts': {
    icon: FlagIcon,
    lead: () => t('An account for a thing rather than a person, such as a project, with its own board and page. Nobody signs in to it: the people who manage it switch into it.'),
    words: () => t('project switch managers#search'),
  },
  lists: {
    icon: UsersIcon,
    words: () => t('people groups audience share family friends contacts#search'),
  },
  // Each answer to a tile that knows its people, to change at any time.
  people: {
    icon: UsersIcon,
    lead: () => t('A tile that is shared with you by name, and whose owner let it know its people, asks you once whether it may show your name. Here are your answers, and the marks you set there. What a tile kept in its data while it showed your name stays there after a no.'),
    words: () => t('privacy shown name question ask stop#search'),
  },
  // The AI models of the server: on which computers, paid ones, and who may use which.
  'server-ai': {
    icon: PlugIcon,
    lead: () => t('AI models that this server has for the people here, who then need no subscription of their own: on computers of yours, or paid ones with your key. You say who may use which. One on a computer answers one question after another.'),
    words: () => t('admin model open computer graphics card GPU Mac Ollama OpenRouter key paid price limit#search'),
  },
  // Every account on the hub, with deleting one.
  accounts: {
    icon: UsersIcon,
    lead: (here) => t('Only administrators see this list and its e-mail addresses. Invitations and their notes are in {place}.', { place: settingsPlace('new-accounts', here) }),
    words: () => t('admin users people members delete mail address handle workspace terms#search'),
  },
  // How new accounts come: registration, the places, and invitations.
  'new-accounts': {
    icon: InviteIcon,
    lead: () =>
      hasBoards
        ? t('Who can make an account here, the places left, and links for people you invite. Each link makes one account.')
        : t('Who can make an account here, and links for people you invite. Each link makes one account.'),
    words: () => t('admin invite invitation link registration sign up places#search'),
  },
  // Where the server has the gallery's App: what people propose for everyone.
  proposals: {
    icon: GalleryIcon,
    lead: () => t('Tiles and looks that people of this server propose for the gallery shared with everyone. Look at each before you send it: it is proposed publicly there, named as proposed by its person’s handle.'),
    words: () => t('admin GitHub gallery pull request#search'),
  },
  // The person and what the page is for them, then taking one's tiles along, and leaving.
  account: { icon: UserIcon },
  name: {
    icon: UserIcon,
    lead: () => (hasBoards ? t('What other people see with what you share. Your handle stays as it is.') : t('Your handle stays as it is.')),
    words: () => t('rename called display name#search'),
  },
  // Found by its name in the other language too: whoever has the wrong one looks for that.
  language: {
    icon: GlobeIcon,
    words: () => t('Sprache Deutsch German English Englisch translate translation#search'),
  },
  timezone: {
    icon: ClockIcon,
    words: () => t('clock time summer time place region#search'),
  },
  'sign-out': {
    icon: SignOutIcon,
    lead: () =>
      hasBoards
        ? t('Signs you out in this browser. Your board and your routines go on, and your other devices stay signed in.')
        : t('Signs you out in this browser. Your other devices stay signed in.'),
    words: () => t('log out logout log off sign off leave switch account#search'),
  },
  download: {
    icon: DownloadIcon,
    words: () => t('export zip backup data copy#search'),
  },
  'delete-account': {
    icon: TrashIcon,
    words: () => t('leave delete close account privacy#search'),
  },
  'signing-in': {
    icon: LockIcon,
    words: () => t('login log in security#search'),
  },
  address: {
    icon: MailIcon,
    lead: (here) => t('Add one to sign in with it, and to set a new password yourself if you ever forget yours. Other people on {app} never see it.', { app: here.board?.appName ?? '' }),
    words: () => t('mail email password change forgotten code login#search'),
  },
  password: {
    icon: KeyIcon,
    lead: () =>
      account.get().value?.noPassword
        ? t('Your account has no password so far. With one you can sign in without the other service too. Your passkeys and sign-ins stay.')
        : t('A new password signs you out everywhere but here. Your passkeys and your sign-ins with other services stay. They go only when you set a new password after “Forgot your password?” on the sign-in page.'),
    words: () => t('change new password security#search'),
  },
  // Passkeys beside the password, where the server has them on.
  passkeys: {
    icon: LockIcon,
    lead: () => t('A passkey signs you in with your device: your fingerprint, your face or its PIN, and no password to type. Your password stays and works as before. A password set after “Forgot your password?” removes every passkey and every sign-in with another service.'),
    words: () => t('password sign in login device fingerprint face security#search'),
  },
  // Sign-ins through other services, where the server offers them or the account has one.
  'sign-ins': {
    icon: LinkIcon,
    lead: () =>
      account.get().value?.noPassword
        ? t('You sign in here with an account you have at another service. That service learns that you signed in here, and when; this server keeps only which service it is and the id it gives you.')
        : t('Sign in with an account you have at another service instead of typing your password. That service learns that you signed in here, and when; this server keeps only which service it is and the id it gives you. Your password stays and works as before. A password set after “Forgot your password?” removes every sign-in with another service and every passkey.'),
    words: () => t('password sign in service account login security#search'),
  },
  // Server mode, where the administrator let them in (MCP): AI apps of the person's own, such as
  // Claude or ChatGPT, that reach the board through MCP after a sign-in here.
  apps: {
    icon: PhoneIcon,
    lead: () => t('AI apps of yours, such as Claude or ChatGPT, that you let use your board with your assistant’s rights. Each one keeps its access until you remove it here.'),
    words: () => t('MCP Claude ChatGPT Gemini AI app phone access OAuth#search'),
  },
};

const HEADINGS: Record<SettingsEntry, SettingsHeading> = {
  look: 'board',
  history: 'board',
  agents: 'agent',
  routines: 'agent',
  rules: 'agent',
  channels: 'agent',
  secrets: 'data',
  mailbox: 'data',
  database: 'data',
  page: 'sharing',
  lists: 'sharing',
  account: 'account',
  'signing-in': 'account',
  projects: 'advanced',
  sources: 'advanced',
  connectors: 'advanced',
  apps: 'advanced',
  'page-accounts': 'advanced',
  'server-ai': 'admin',
  accounts: 'admin',
  'new-accounts': 'admin',
  proposals: 'admin',
};

export const HEADING_ORDER: readonly SettingsHeading[] = ['board', 'agent', 'data', 'sharing', 'account', 'advanced', 'admin'];

export const entryHeading = (entry: SettingsEntry): SettingsHeading => HEADINGS[entry];

export const spotIcon = (spot: SettingsSpot): SpotText['icon'] => TEXTS[spot].icon;

export const spotLead = (spot: SettingsSpot, here: Here): string | undefined => TEXTS[spot].lead?.(here);

/** How many of the words `spot` has in its name, its lead or its search words. */
function wordsFound(spot: SettingsSpot, words: readonly string[], here: Here): number {
  const text = TEXTS[spot];
  const haystack = fold([entryName(spot, here), text.lead?.(here) ?? '', text.words?.() ?? ''].join(' '));
  return words.filter((word) => haystack.includes(word)).length;
}

/**
 * Those of `offered` a search finds, in their order: those with every word; where none has
 * them all ("how do I change the font"), those with the most of its longer words.
 */
export function matching(offered: readonly SettingsSpot[], words: readonly string[], here: Here): SettingsSpot[] {
  const every = offered.filter((spot) => wordsFound(spot, words, here) === words.length);
  if (every.length > 0) return every;
  const longer = words.filter((word) => word.length > 3);
  const counts = offered.map((spot) => wordsFound(spot, longer, here));
  const most = Math.max(0, ...counts);
  return most === 0 ? [] : offered.filter((_, i) => counts[i] === most);
}
