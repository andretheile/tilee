// The help: its parts in their order, what of the server each part's text
// depends on, and what the page may know of the server without a session. The texts are each
// language's own, as Markdown (i18n/help/en.ts and de.ts); the page renders them (components/Help.tsx).

import type { Registration, SigninOptions } from '@tilee/hub/shared';

/**
 * The parts in their groups, in the page's order. A part's id is its address: `/help#agent` in the
 * short help, `/help/agent` for its own page with everything about it (`/hilfe` alike). It is the same
 * in both languages, and never changed when its heading or its group is.
 */
export const HELP_GROUPS = [
  { id: 'board', parts: ['tiles', 'gallery', 'arranging', 'folders', 'look', 'wall'] },
  { id: 'day', parts: ['chats', 'now', 'notices', 'agent', 'own-computer'] },
  { id: 'others', parts: ['sharing', 'who-reads-what'] },
  { id: 'account', parts: ['account', 'keyboard', 'more-help'] },
] as const;

export type HelpGroupId = (typeof HELP_GROUPS)[number]['id'];
export type HelpPartId = (typeof HELP_GROUPS)[number]['parts'][number];

/** Every part, in the page's order. */
export const HELP_PARTS: readonly HelpPartId[] = HELP_GROUPS.flatMap((group): readonly HelpPartId[] => group.parts);

export const isHelpPart = (id: string): id is HelpPartId => (HELP_PARTS as readonly string[]).includes(id);

const HELP_ADDRESS = /^(\/(?:help|hilfe))(?:\/([^/]+))?\/?$/;

/**
 * What an address of the help shows: the page of one part, or the short help (`part` null), which an
 * address below it that names no part shows too. `base` is `/help` or `/hilfe`, which the help's own
 * links keep. Null for an address that is not the help's.
 */
export function helpAddress(pathname: string): { base: string; part: HelpPartId | null } | null {
  const found = HELP_ADDRESS.exec(pathname);
  if (!found) return null;
  const part = found[2] ?? '';
  return { base: found[1]!, part: isHelpPart(part) ? part : null };
}

/**
 * What the help may say of this server, from the answer every page without a session may
 * ask for (`GET /api/signin/options`). Each is null when the page could not ask: the text then says
 * "if your server offers it".
 */
export interface HelpFacts {
  /** The server's name (APP_NAME). */
  app: string | null;
  /** Mail is set up: codes, a new password by mail, an address, messages by mail. */
  mail: boolean | null;
  /** The server has a Telegram bot. */
  telegram: boolean | null;
  /** The server offers notifications on a person's devices. */
  devices: boolean | null;
  /** Who can open an account: anyone with an address, by invitation, or nobody now. */
  registration: Registration | null;
  /** A person can connect a workspace on their own computer (WORKSPACE_MODE byo or hybrid). */
  ownComputer: boolean | null;
  /** A person can ask the server for a workspace it runs (WORKSPACE_MODE hybrid). */
  managedOnRequest: boolean | null;
  /** Passkeys are on. */
  passkeys: boolean | null;
  /** A person can connect a mailbox for the assistant to read in the workspace (MAILBOXES). */
  mailboxes: boolean | null;
  /** Accounts can have a page (PAGES). */
  pages: boolean | null;
  /** The server has a privacy notice. */
  privacy: boolean | null;
  /** The server has an imprint, which says who runs it. */
  imprint: boolean | null;
  /** The server has terms of use, accepted when an account is made. */
  terms: boolean | null;
  /** The server proposes tiles to the product's gallery through its App, after an administrator looked. */
  galleryProposals: boolean | null;
  /** A person can let an AI app of their own use their board through MCP (MCP). */
  apps: boolean | null;
}

/** What the page knows when it could not ask. */
export const UNKNOWN_FACTS: HelpFacts = {
  app: null,
  mail: null,
  telegram: null,
  devices: null,
  registration: null,
  ownComputer: null,
  managedOnRequest: null,
  passkeys: null,
  mailboxes: null,
  pages: null,
  privacy: null,
  imprint: null,
  terms: null,
  galleryProposals: null,
  apps: null,
};

/** The facts of the sign-in options; all unknown without an answer. */
export function helpFacts(options: SigninOptions | null): HelpFacts {
  if (!options) return UNKNOWN_FACTS;
  // Open registration needs mail: without it, nobody can open an account by themselves.
  const registration: Registration = options.registration === 'open' && !options.codes ? 'invite' : options.registration;
  return {
    app: options.appName || null,
    mail: options.codes,
    telegram: options.telegram === true,
    devices: options.devices === true,
    registration,
    ownComputer: options.workspaceMode === 'byo' || options.workspaceMode === 'hybrid',
    managedOnRequest: options.workspaceMode === 'hybrid',
    passkeys: options.passkeys === true,
    mailboxes: options.mailboxes === true,
    pages: options.pages === true,
    privacy: options.privacy,
    imprint: options.imprint,
    terms: options.terms === true,
    galleryProposals: options.galleryProposals === true,
    apps: options.apps === true,
  };
}

/** Which facts each part's text depends on; the browser test runs each on servers with and without them. */
export const HELP_DEPENDS: Record<HelpPartId, readonly (keyof HelpFacts)[]> = {
  tiles: [],
  gallery: ['galleryProposals'],
  arranging: [],
  folders: [],
  agent: ['ownComputer', 'mailboxes'],
  chats: [],
  now: ['mail', 'telegram', 'devices'],
  notices: ['devices'],
  sharing: ['pages'],
  look: [],
  wall: [],
  account: ['mail', 'telegram', 'devices', 'passkeys', 'registration', 'ownComputer', 'terms', 'apps'],
  'own-computer': ['ownComputer', 'managedOnRequest'],
  keyboard: [],
  'who-reads-what': ['mail', 'telegram', 'devices', 'ownComputer'],
  'more-help': ['mail', 'registration', 'privacy', 'imprint'],
};

/** One part as a language writes it: a heading, both texts in Markdown, and the parts it points to. */
interface HelpPart {
  title: string;
  /** The part in the short help: a few lines, what most people need of it. */
  short: string;
  /** Its own page: everything about it, under headings (`# …`) where it is long. */
  body: string;
  /** Other parts that say more, linked at the end of its page. */
  see?: readonly HelpPartId[];
}

/** The help in one language. */
export interface HelpText {
  /** The sentence under the page's heading. */
  lead: string;
  /** The headings of the groups. */
  groups: Record<HelpGroupId, string>;
  parts: Record<HelpPartId, HelpPart>;
}

export type HelpWriter = (facts: HelpFacts) => HelpText;

/** A text that is not Markdown (a label, the server's name), with what Markdown would read escaped. */
export function plain(text: string): string {
  return text.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`);
}

/** A label of the page as the help names it: in bold, as the person sees it on the page. */
export function label(text: string): string {
  return `**${plain(text)}**`;
}

/** Of three texts, the one for a fact that is true, unknown (null) or false. */
export function by<T>(fact: boolean | null, yes: T, unknown: T, no: T): T {
  return fact === true ? yes : fact === null ? unknown : no;
}
