// The help: its parts in their order, what of the server each part's text
// depends on, and what the page may know of the server without a session. The texts are each
// language's own, as Markdown (i18n/help/en.ts and de.ts); the page renders them (components/Help.tsx).

import type { Registration, SigninOptions } from './shared/index.ts';
import { fold, searchWords } from './fold.ts';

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

type HelpGroupId = (typeof HELP_GROUPS)[number]['id'];
export type HelpPartId = (typeof HELP_GROUPS)[number]['parts'][number];

/** Every part, in the page's order. */
export const HELP_PARTS: readonly HelpPartId[] = HELP_GROUPS.flatMap((group): readonly HelpPartId[] => group.parts);

const isHelpPart = (id: string): id is HelpPartId => (HELP_PARTS as readonly string[]).includes(id);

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
  voice: null,
  pages: null,
  privacy: null,
  imprint: null,
  terms: null,
  galleryProposals: null,
  apps: null,
  otherServers: null,
  events: null,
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
    voice: options.voice === true,
    pages: options.pages === true,
    privacy: options.privacy,
    imprint: options.imprint,
    terms: options.terms === true,
    galleryProposals: options.galleryProposals === true,
    apps: options.apps === true,
    otherServers: options.otherServers === true,
    events: options.events === true,
  };
}

/** Which facts each part's text depends on; the browser test runs each on servers with and without them. */
export const HELP_DEPENDS: Record<HelpPartId, readonly (keyof HelpFacts)[]> = {
  tiles: [],
  gallery: ['galleryProposals'],
  arranging: [],
  folders: [],
  agent: ['ownComputer', 'managedOnRequest', 'mailboxes'],
  chats: ['voice'],
  now: ['mail', 'telegram', 'devices'],
  notices: ['devices'],
  sharing: ['pages', 'otherServers'],
  look: [],
  wall: [],
  account: ['mail', 'telegram', 'devices', 'passkeys', 'registration', 'ownComputer', 'terms', 'apps', 'otherServers'],
  'own-computer': ['ownComputer', 'managedOnRequest'],
  keyboard: [],
  'who-reads-what': ['mail', 'telegram', 'devices', 'voice', 'ownComputer', 'otherServers', 'events'],
  'more-help': ['mail', 'registration', 'privacy', 'imprint'],
};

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

/** A piece of a part's page under a heading of its own; what stands before the first heading has none. */
export interface HelpSection {
  /** Its address on the page (`/help/tiles#files`). */
  id: string | null;
  title: string | null;
  body: string;
}

const HEADING = /^# (.+) \{#([a-z-]+)\}$/;

/** A part's page in its sections. */
export function sections(body: string): HelpSection[] {
  const found: HelpSection[] = [{ id: null, title: null, body: '' }];
  for (const block of body.split('\n\n')) {
    const heading = HEADING.exec(block);
    const last = found.at(-1)!;
    if (heading) found.push({ id: heading[2]!, title: heading[1]!, body: '' });
    else last.body = last.body ? `${last.body}\n\n${block}` : block;
  }
  return found.filter((section) => section.body !== '');
}

/** A section as the search reads it: its words without Markdown's marks, and each text folded for comparing. */
export interface HelpPlace {
  part: HelpPartId;
  id: string | null;
  topic: string;
  title: string | null;
  text: string;
  /** The first section of its page, which a search for the part's name finds. */
  first: boolean;
  folded: { topic: string; title: string; text: string };
}

/** Every section of every part's page, in the page's order. */
export function helpPlaces(text: HelpText): HelpPlace[] {
  return HELP_PARTS.flatMap((part) => {
    const topic = text.parts[part].title;
    return sections(text.parts[part].body).map(({ id, title, body }, index) => {
      const words = body
        .replace(/^- /gm, '')
        .replace(/\*\*|`/g, '')
        .replace(/\\([\\`*_[\]<>#|~])/g, '$1')
        .replace(/\s+/g, ' ');
      return { part, id, topic, title, text: words, first: index === 0, folded: { topic: fold(topic), title: fold(title ?? ''), text: fold(words) } };
    });
  });
}

/** What a search found: a section, and the piece of its text around the first word found there (`match` empty when only its name has it). */
export interface HelpFound {
  place: HelpPlace;
  before: string;
  match: string;
  after: string;
}

/** The most a search shows. */
const MOST_FOUND = 8;

/**
 * The sections a search finds, the best first: those with every word, one in a part's name or a
 * heading before one in the text; where none has them all ("how do I change the font"), those with
 * the most of its longer words, as in the settings.
 */
export function searchHelp(places: readonly HelpPlace[], query: string): HelpFound[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const worth = ({ first, folded }: HelpPlace, word: string) =>
    (first && folded.topic.includes(word) ? 8 : 0) + (folded.title.includes(word) ? 4 : 0) + (folded.text.includes(word) ? 1 : 0);
  // The part's name counts for a word of several ("delete account"), but never makes every section of its page a hit.
  const has = (place: HelpPlace, word: string) => worth(place, word) > 0 || place.folded.topic.includes(word);
  const own = places.filter((place) => words.some((word) => worth(place, word) > 0));
  let hits = own.filter((place) => words.every((word) => has(place, word)));
  if (hits.length === 0) {
    const longer = words.filter((word) => word.length > 3);
    const counts = own.map((place) => longer.filter((word) => has(place, word)).length);
    const most = Math.max(0, ...counts);
    hits = most === 0 ? [] : own.filter((_, index) => counts[index] === most);
  }
  const score = (place: HelpPlace) => words.reduce((sum, word) => sum + worth(place, word), 0);
  return hits
    .map((place) => ({ place, score: score(place) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST_FOUND)
    .map(({ place }) => ({ place, ...excerpt(place.text, words) }));
}

/** The piece of `text` around the first of `words` in it, cut between words. */
function excerpt(text: string, words: readonly string[]): { before: string; match: string; after: string } {
  // Where each folded letter stands in the text: folding drops marks and hyphens and doubles "ß".
  let folded = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const letters = fold(text[i]!);
    folded += letters;
    for (let n = 0; n < letters.length; n++) at.push(i);
  }
  const [hit] = words
    .map((word) => ({ from: folded.indexOf(word), length: word.length }))
    .filter(({ from }) => from >= 0)
    .sort((a, b) => a.from - b.from);
  const from = hit ? at[hit.from]! : 0;
  const to = hit ? at[hit.from + hit.length - 1]! + 1 : 0;
  const start = from <= 40 ? 0 : Math.min(from, text.indexOf(' ', from - 40) + 1);
  const end = text.length <= to + 80 ? text.length : Math.max(to, text.lastIndexOf(' ', to + 80));
  return { before: `${start > 0 ? '…\u00a0' : ''}${text.slice(start, from)}`, match: text.slice(from, to), after: `${text.slice(to, end)}${end < text.length ? '\u00a0…' : ''}` };
}
