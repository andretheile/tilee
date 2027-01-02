// The entries of the settings window as its list shows them, and the parts that stand in some of them: their headings,
// leads and search words, and the search. Their names and addresses are in settings-place.ts, who is offered
// which in offered.ts. The window (SettingsWindow.tsx) lists them.

import { account } from '../entry/index.ts';
import { fold } from '../rules/fold.ts';
import { t } from '../i18n/index.ts';
import { hasBoards } from '../parts/has-boards.ts';
import { kept } from '../server/index.ts';
import { entryName, peopleLead, settingsPlace, type SettingsEntry, type SettingsSpot } from '../words/settings-place.ts';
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
  /** What stands behind the title's "?"; none where the title says it all. The search looks in it too. */
  lead?: (here: Here) => string;
  /** A few more words the search finds it by, in the page's language. */
  words?: () => string;
}

const TEXTS: Record<SettingsSpot, SpotText> = {
  look: {
    words: () => t('theme design style appearance dark light mode night colour color background wallpaper picture photo image font text letters bigger size corners spacing slow animations wall mode tablet kiosk screen#search'),
  },
  // The board's saved versions, and the tiles one of them removed.
  history: {
    lead: () => t('Every saved version of your board. Restoring one doesn’t change tile data.'),
    words: () => t('undo restore back version backup older earlier recover deleted removed tile changes#search'),
  },
  agents: {
    lead: () => t('You sign in on the provider’s website. Only the provider sees your password.'),
    words: () => t('AI agent login sign in connect disconnect account subscription plan usage limit Claude Anthropic ChatGPT OpenAI Codex Gemini Google Antigravity GitHub Copilot Grok OpenCode pause sleep workspace#search'),
  },
  models: {
    words: () => t('AI model thinking level effort speed faster smarter cost price usage tokens#search'),
  },
  internet: {
    words: () => t('web sites online search the web#search'),
  },
  workspace: {
    lead: () => t('This is where your AI works and your tiles’ scripts run. It can be this server or your own computer.'),
    words: () => t('container computer server cloud hosted pairing#search'),
  },
  routines: {
    // The time zone the routines' times are in, once the routines are known.
    lead: () => {
      const lead = t('Tasks your assistant does on a schedule. The answers appear in your chat with it.');
      const zone = kept('GET /api/routines').get().value?.timezone;
      return zone ? `${lead} ${t('Times are in {zone}.', { zone: zone.replace(/_/g, ' ') })}` : lead;
    },
    words: () => t('schedule daily every day repeat automatic prompt reminder remind alarm#search'),
  },
  // The board that arranges itself each morning: a routine of the person's, marked to arrange it.
  arrange: {
    lead: () => t('Sends you a message about the day every morning and orders your tiles to match.'),
    words: () => t('morning day summary order arrange routine automatic sort#search'),
  },
  // What the assistant keeps to, whoever wrote it.
  rules: {},
  // Rules in plain words that the hub checks by itself, without AI (rules/fits.ts).
  fits: {
    lead: (here) => t('Rules for your day, such as “every match has four cars”. {app} checks them without AI and tells you in Today when something doesn’t fit.', { app: here.board?.appName ?? '' }),
    words: () => t('rule rules check watch warn conflict missing clash plan plans#search'),
  },
  // The tiles' instructions for the assistant (playbooks), each followed or switched off.
  playbooks: {
    lead: () => t('Some tiles come with instructions for your assistant. You can switch them off here.'),
    words: () => t('playbook instructions rules follow switch off#search'),
  },
  // The channels through which the hub reaches the person outside the board.
  channels: {
    lead: () => t('How your assistant reaches you outside the board. Choose here what it sends you.'),
    words: () => t('Telegram mail email messages push alerts reminder remind phone device#search'),
  },
  secrets: {
    lead: () => `${t('Keys and passwords for your tiles. Each tile only gets its own.')} ${t('This is encrypted in your browser. Even the server can’t read it, and nobody can look at it here again.')}`,
    words: () => t('key secret token password API credentials#search'),
  },
  // Where the server offers it: the mailbox the assistant reads in the workspace.
  mailbox: {
    lead: () =>
      `${t('Your assistant and its routines can read your mail, but not send or delete it.')} ${t('Your assistant only reads it while its internet is set to “{off}” or “{search}” ({place}).', { off: t('Off#internet level'), search: t('Search#internet level'), place: settingsPlace('internet') })} ${t('For your calendar, use the Calendar tile from the gallery.')}`,
    words: () => t('mail email inbox IMAP Gmail Outlook calendar#search'),
  },
  database: {
    lead: () => `${t('Data collected for your tiles. Scripts and your AI fill it.')} ${t('The number of rows is an estimate.')}`,
    words: () => t('tables SQL storage space queries#search'),
  },
  // Projects kept in the workspace: repositories and packages from PyPI.
  projects: {
    lead: () => t('Programs your tiles can use, from a repository or PyPI. Each one only reaches the hosts you allow here. You can have up to {n}.', { n: String(kept('GET /api/projects').get().value?.slots ?? 4) }),
    words: () => t('repository packages PyPI Python settings Einstellungen#search'),
  },
  // Sources that publish into the account from outside.
  sources: {
    lead: () => t('A project of yours can publish tiles and sites into this account. Its key can’t read anything.'),
    words: () => t('repository sites push deploy#search'),
  },
  // A computer of the person's at home that runs the scripts of the tiles they allow there.
  connectors: {
    lead: () => t('A small program on a computer in your home, such as a Raspberry Pi. It lets tiles control devices on your home network. You allow each tile separately.'),
    words: () => t('home network smart home plug Raspberry Pi local device#search'),
  },
  page: {
    lead: () => t('A page of your own with tiles you show to others.'),
    words: () => t('profile public website address link share search engines Explore#search'),
  },
  'page-accounts': {
    lead: () => t('An account for something shared, such as a project, with its own board and page. The people who manage it switch into it.'),
    words: () => t('project switch managers#search'),
  },
  lists: {
    words: () => t('people groups audience share family friends contacts#search'),
  },
  // Each answer to a tile that knows its people, to change at any time.
  people: {
    lead: peopleLead,
    words: () => t('privacy shown name question ask stop#search'),
  },
  // The AI models of the server: on which computers, paid ones, and who may use which.
  'server-ai': {
    lead: () => t('With these models, people here don’t need a subscription of their own. They run on your computers, or you pay for them. You choose who can use which.'),
    words: () => t('admin model open computer graphics card GPU Mac Ollama OpenRouter key paid price limit#search'),
  },
  // Every account on the hub, with deleting one.
  accounts: {
    lead: (here) => t('Only admins see this list. Invitations are in {place}.', { place: settingsPlace('new-accounts', here) }),
    words: () => t('admin users people members delete mail address username handle workspace terms#search'),
  },
  // How new accounts come: registration, the places, and invitations.
  'new-accounts': {
    lead: () =>
      hasBoards
        ? t('Decide who can create an account here. Each invitation makes one account.')
        : t('Decide who may create an account here. Each invitation makes one account.'),
    words: () => t('admin invite invitation link registration sign up places#search'),
  },
  // Where the server has the gallery's App: what people propose for everyone.
  proposals: {
    lead: () => t('Tiles and looks that people here suggest for the public gallery. Check them before you send them, because the username is shown.'),
    words: () => t('admin GitHub gallery pull request#search'),
  },
  // The person and what the page is for them, then taking one's tiles along, and leaving.
  account: {},
  name: {
    lead: () => (hasBoards ? t('Other people see this name when you share something.') : t('This doesn’t change your username.')),
    words: () => t('rename called display name#search'),
  },
  // Found by its name in the other language too: whoever has the wrong one looks for that.
  language: {
    words: () => t('Sprache Deutsch German English Englisch translate translation#search'),
  },
  timezone: {
    words: () => t('clock time summer time place region#search'),
  },
  'sign-out': {
    lead: () =>
      hasBoards
        ? t('Only in this browser. Your board and your routines keep running.')
        : t('Only in this browser. Other devices stay signed in.'),
    words: () => t('log out logout log off sign off leave switch account#search'),
  },
  download: {
    words: () => t('export zip backup data copy#search'),
  },
  'delete-account': {
    words: () => t('leave delete close account privacy#search'),
  },
  'signing-in': {
    words: () => t('login log in security#search'),
  },
  address: {
    lead: (here) => t('People on {app} never see it. You can sign in with it and replace a forgotten password.', { app: here.board?.appName ?? '' }),
    words: () => t('mail email password change forgotten code login#search'),
  },
  password: {
    lead: () =>
      account.get().value?.noPassword
        ? t('Lets you sign in without the other service too.')
        : t('A new password signs you out on all other devices.'),
    words: () => t('change new password security#search'),
  },
  // Passkeys beside the password, where the server has them on.
  passkeys: {
    lead: () => t('Sign in with your device’s fingerprint, face or PIN. Your password stays.'),
    words: () => t('password sign in login device fingerprint face security#search'),
  },
  // Sign-ins through other services, where the server offers them or the account has one.
  'sign-ins': {
    lead: () =>
      account.get().value?.noPassword
        ? t('You sign in with your account at another service. That service learns when you sign in here.')
        : t('Sign in with your account at another service instead of typing your password. That service learns when you do.'),
    words: () => t('password sign in service account login security#search'),
  },
  // Server mode, where the administrator let them in (MCP): AI apps of the person's own, such as
  // Claude or ChatGPT, that reach the board through MCP after a sign-in here.
  apps: {
    lead: () => t('Let AI apps such as Claude or ChatGPT use your board. They can do what your assistant can.'),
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
