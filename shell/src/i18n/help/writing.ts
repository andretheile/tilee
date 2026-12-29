// What a language's text of the help (en.ts, de.ts) is made from and what it is: what it may say of this server, and the
// text itself, each part twice as Markdown. The pages that show it are the help's (help/).

import type { HelpGroupId, HelpPartId } from './parts.ts';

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
  registration: 'invite' | 'open' | 'closed' | null;
  /** A person can connect a workspace on their own computer (WORKSPACE_MODE byo or hybrid). */
  ownComputer: boolean | null;
  /** A person can ask the server for a workspace it runs (WORKSPACE_MODE hybrid). */
  managedOnRequest: boolean | null;
  /** Passkeys are on. */
  passkeys: boolean | null;
  /** A person can connect a mailbox for the assistant to read in the workspace (MAILBOXES). */
  mailboxes: boolean | null;
  /** The server has an open model of its own, which whoever runs it lets all accounts use, or some (MODEL_URL). */
  serverAi: boolean | null;
  /** The server turns speech into words (SPEECH_URL), so that a chat has a microphone. */
  voice: boolean | null;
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
  /** A tile can be shared with somebody on another Tilee server, and one from there taken (SERVERS). */
  otherServers: boolean | null;
  /** The server gives out what happens on it, for a monitoring program (EVENTS_TOKEN_FILE). */
  events: boolean | null;
}

/** The clips of the documentation's pages: short films of the page, in English and without sound (shell/src/clips/, made by `pnpm films`). */
export type HelpClipName = 'file' | 'start';

/** A clip on a part's page. */
export interface HelpClip {
  name: HelpClipName;
  /** What it shows, for those who do not play it and for those who cannot see it; it stands under the clip. */
  about: string;
}

/** One part as a language writes it: a heading, both texts in Markdown, and the parts it points to. */
interface HelpPart {
  title: string;
  /** The part in the short help: a few lines, what most people need of it. */
  short: string;
  /** Its own page: everything about it, under headings (`# … {#address}`) where it is long. */
  body: string;
  /** Clips on its page, each after the section with that address. */
  clips?: Readonly<Record<string, HelpClip>>;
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
