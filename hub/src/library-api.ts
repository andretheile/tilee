// The library and the gallery on the hub: the paths of
// the library, the gallery's ideas, the runner's upload of prepared copies,
// the builder's check of a copy and its offer cards.
//
// Who may do what, decided here and in auth.ts:
// - a session of an account of this server (also one that acts for a page account, which then
//   offers, takes and withdraws under its own name): every path of the library and the ideas;
// - the run token of a builder run: the two reading paths, the search, the check of a copy and its
//   run's offer cards (runTokenMay); never an offer, a take or a withdrawal;
// - the workspace token: only the runner's own upload of prepared copies;
// - an assistant's or a routine's run token, and the provisioner's: nothing (403 token_not_allowed);
// - no session: 401, and nothing of the library is on any page, public link or shared view.
//
// What an answer shows of an entry is what its owner offered to every account of the server; what
// it shows of a prepared copy is its owner's alone.
//
// An idea of the product's gallery that brings instructions for the assistant (playbook.md) delivers
// them into a workspace only with the person's yes on the page: the take (or the update) names the
// SHA-256 of the text the dialog showed, or says no, and the runner writes exactly that text as
// `playbooks/<widget>.md` in the take's own commit. The server's own library, any other gallery and a
// board on the hub deliver the tile without them (library.ts, ideaPlaybook). The hub keeps the record
// of what came with each tile and of the person's word (playbooks.ts).
//
// An entry that goes with a project of packages, and an idea of a gallery that names a project of its
// gallery, is taken only into a workspace with separate users,
// with the person's yes given to the lock the page showed. The hub first makes the project as their
// own yes to a request of theirs (projects.ts, takeRequest), waits for the runner's word, and only
// then sends the take, naming the project; a take that fails after the project was made takes the
// project away again, and a project whose take no longer waits is taken away when it is done. A preview's address is sealed for one signed-in
// viewer and their session (widget-server.ts checks both again on every request).

import { coverWarnings } from './cover-check.ts';
import { noticesChanged } from './notice-events.ts';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { libraryMatches, SEARCH_MAX_LENGTH, SEARCHES_PER_MINUTE, type Findable, type LibraryFinder } from './embed-api.ts';
import type { LibrarySource } from './embed.ts';
import { apiError, readBody } from './http.ts';
import { answerHub, tooManyHubEdits } from './edit-api.ts';
import { isHubNativeBoard, takeIntoHubBoard } from './hub-board.ts';
import { isProtected } from './context.ts';
import { entryProjectView, projectYes } from './projects.ts';
import { say } from './said.ts';
import { takeFilesProblem, takeHasScript } from '@tilee/rules/board-rules';
import { orderedProblems, readCopy, runnerProblemsOf, scanKey, type JudgedCopy, type ProjectLookup, type ReadCopy } from './library-check.ts';
import { BusyError, transferOf, type HubWorkers } from './workers.ts';
import type { HistoryAnswer } from './history.ts';
import { RateLimiter } from './limiter.ts';
import {
  entryFull,
  entryView,
  galleryName,
  galleryProjectOf,
  ideaBy,
  ideaPlaybook,
  ideaView,
  noteTaken,
  parsedExample,
  starterView,
  takenFiles,
  withRecord,
  zoneOrNull,
  type CopyFrom,
  type EntryRecord,
  type LoadedStarter,
} from './library.ts';
import { cardTextIn, type IdeaRecord, type ProjectRecord } from './galleries.ts';
import type { PlaybookDelivery } from './playbooks.ts';
import { changesOf, recordOf, starterHash, takenTiles, type TakenRecord } from './tile-updates.ts';
import { tileFacts, type TileFacts } from '@tilee/rules/taken';
import { contributionFiles, creditProblem, ideaInputOf, ideaPath, IDEA_NAME_PATTERN, GALLERY_LIMITS } from './gallery-idea.ts';
import { projectFolderFiles, projectPath, purposeProblem } from './gallery-project.ts';
import { PROPOSAL_LIMITS, projectInputOf, proposalHash, type StoredProject } from './gallery-proposals.ts';
import { lockSha256 } from './projects.ts';
import { packageKey, packageLock } from '@tilee/rules/project-request';
import { createHash, randomUUID } from 'node:crypto';
import { noteTake } from './people.ts';
import { dataChanged } from './shares.ts';
import {
  ENTRY_FILE_PATTERN,
  ENTRY_ID_PATTERN,
  GALLERY_IDEA_ID_PATTERN,
  GALLERY_PROJECT_PURPOSE_MAX,
  GALLERY_PROPOSAL_CONSENT_TEXT,
  GALLERY_PROPOSAL_CONSENT_VERSION,
  galleryConsentFor,
  PRODUCT_GALLERY,
  isLibraryId,
  LIBRARY_CONSENT_TEXT,
  LIBRARY_CONSENT_VERSION,
  LIBRARY_LIMITS,
  PLAYBOOK_FILE,
  STARTER_ID_PATTERN,
  WIDGET_NAME_PATTERN,
  type ContributionProject,
  type ContributionResponse,
  type ContributionStanding,
  type CopyChanges,
  type CopyStanding,
  type EntryProjectPart,
  type LibraryEntry,
  type LibraryEntryFull,
  type LibraryFile,
  type LibraryProblem,
  type OfferCard,
  type OwnEntryState,
  type PreparedOffer,
  type TakeChangedResponse,
  type TakeResponse,
  type TileUpdate,
  type TileUpdatePlaybook,
  type TriggerOutcome,
} from './shared/types.ts';
import type { Language } from '../../gallery/render.mjs';

const HOUR_MS = 60 * 60 * 1000;
/**
 * How long a take waits for the packages of its project to be installed: a minute's wait of a take
 * would not do for some hundred megabytes of wheels. The page waits a little longer.
 */
const PROJECT_TAKE_WAIT_MS = 20 * 60_000;

/** The kinds of preview document: an entry, a starter, an owner's prepared copy, an idea of a gallery, a proposal to the gallery. */
type PreviewKind = 'e' | 's' | 'p' | 'g' | 'q';
export const PREVIEW_PURPOSE = 'library-preview';

/** The address of a preview document, sealed for one viewer and their session. */
export function previewUrl(server: ServerParts, widgetOrigin: string, viewer: string, session: string, kind: PreviewKind, id: string, version: string, lang: Language): string {
  return `${widgetOrigin}/l/${server.sealer.seal(PREVIEW_PURPOSE, { u: viewer, s: session, k: kind, i: id, v: version, l: lang })}/`;
}

/** The language the asker sees a starter and an idea in: `?lang=`, else the account's, else English. */
function langOf(c: Context<Env>, server: ServerParts): Language {
  const asked = c.req.query('lang');
  if (asked === 'en' || asked === 'de') return asked;
  return server.accounts.language(c.get('user')) ?? 'en';
}

function invalidName(c: Context): Response {
  return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
}

function unknownEntry(c: Context): Response {
  return apiError(c, 404, 'unknown_entry', 'there is no such entry in the library');
}

function tokenNotAllowed(c: Context, message: string): Response {
  return apiError(c, 403, 'token_not_allowed', message);
}

/**
 * What a take waits for: the entry or starter and the version that was taken, and
 * for a starter the language, nothing larger; its example is read when the answer comes.
 */
interface TakeWait {
  user: string;
  entry: string;
  version: number;
  lang: Language;
  /** The id the page waits for, when it is not this trigger's: a take that set up its project first. */
  alias?: string;
  /** The project this take made, which goes again when the take fails. */
  madeProject?: string;
  /** An update of a taken tile: it writes no example, and counts as no take of its source. */
  update?: true;
  /** What came of the instructions for the assistant of an idea of the product's gallery, recorded once it is done. */
  playbook?: PlaybookDelivery;
}

/**
 * Takes that wait for their runner's answer, by trigger id: one per account at a
 * time. The trigger hub settles every trigger, by an answer or after its time, so each is here for at
 * most that long.
 */
export class TakeWaits {
  readonly #waits = new Map<string, TakeWait>();
  /** Since when each waits, by trigger id (`hub admin busy` says so). */
  readonly #since = new Map<string, string>();
  #answered: ((user: string, outcome: TriggerOutcome, wait: TakeWait | null) => void) | null = null;
  /** A take began or ended to wait (the hub writes what `hub admin busy` reads, busy.ts). */
  readonly #changed: () => void;

  constructor(options: { changed?: () => void } = {}) {
    this.#changed = options.changed ?? (() => {});
  }

  add(trigger: string, wait: TakeWait): void {
    this.#waits.set(trigger, wait);
    this.#since.set(trigger, new Date().toISOString());
    // One per account, so never more than the accounts; a bound all the same.
    if (this.#waits.size > 10_000) {
      const oldest = this.#waits.keys().next().value as string;
      this.#waits.delete(oldest);
      this.#since.delete(oldest);
    }
    this.#changed();
  }

  /** Every take that waits for its answer: whose, of which entry, since when. */
  all(): Array<{ user: string; entry: string; since: string | null }> {
    return [...this.#waits].map(([trigger, w]) => ({ user: w.user, entry: w.entry, since: this.#since.get(trigger) ?? null }));
  }

  /** The takes of an account that wait for their answer (at most one). */
  waiting(user: string): TakeWait[] {
    return [...this.#waits.values()].filter((w) => w.user === user).map((w) => ({ ...w }));
  }

  /** A wait that ends without an answer of its own: a take whose project could not be set up, or that moved on to its trigger. */
  drop(trigger: string): void {
    this.#since.delete(trigger);
    if (this.#waits.delete(trigger)) this.#changed();
  }

  /** The routes say what an answer does (they have the hub's context). */
  onAnswered(fn: (user: string, outcome: TriggerOutcome, wait: TakeWait | null) => void): void {
    this.#answered = fn;
  }

  /** The runner answered a take, or it timed out (hub.ts, onOutcome). */
  answered(user: string, outcome: TriggerOutcome): void {
    const wait = this.#waits.get(outcome.id) ?? null;
    this.#since.delete(outcome.id);
    if (this.#waits.delete(outcome.id)) this.#changed();
    this.#answered?.(user, outcome, wait && wait.user === user ? wait : null);
  }
}

/**
 * The owner's stored data of a widget, as its JSON text, with its version (its `updatedAt`); null
 * when there is none. The worker reads the JSON: up to 1 MB of it.
 */
function ownerData(ctx: HubContext, user: string, widget: string): { json: string | null; version: string | null } {
  const stored = ctx.store.get(user, widget);
  return stored ? { json: stored.json, version: stored.updatedAt } : { json: null, version: null };
}

/** Entries of the gallery's list given their preview address between two turns of the main loop. */
const LISTING_SLICE = 200;

/** Judgments an account may have in a minute, over check, prepared and the offer together. */
const JUDGMENTS_PER_MINUTE = 20;
/** How many judgments the hub keeps, for the same copy and the same data. */
const JUDGMENTS_KEPT = 500;

/**
 * The scan of a copy's text (library-check.ts, scanCopy) at a price one account cannot
 * raise for the others: kept for the same copy and the same data of the same account, and at most
 * JUDGMENTS_PER_MINUTE new ones a minute per account.
 */
export class CopyJudge {
  readonly #limiter = new RateLimiter(JUDGMENTS_PER_MINUTE, 60_000, Date.now, 100_000);
  readonly #kept = new Map<string, LibraryProblem[]>();
  /** Scans on their way in a worker, by the same key: the same copy and data asked twice at once is scanned and counted once. */
  readonly #going = new Map<string, Promise<LibraryProblem[]>>();
  readonly #workers: HubWorkers;
  /** How many scans were made (tests). */
  count = 0;

  constructor(workers: HubWorkers) {
    this.#workers = workers;
  }

  /** The scans kept of a deleted account's copies go. */
  forget(user: string): void {
    for (const key of [...this.#kept.keys()]) if (key.startsWith(`${user}\0`)) this.#kept.delete(key);
  }

  /**
   * Counts one judgment of something else against the account's minute (the check of a gallery's
   * idea at a take); false when the account has had its judgments.
   */
  allowJudgment(user: string): boolean {
    if (!this.#limiter.allows(user)) return false;
    this.#limiter.take(user);
    return true;
  }

  /**
   * The faults in the text of `files`, or null when the account has had its judgments of this
   * minute. The scan runs in a worker; when the workers have too much of it
   * waiting, or it runs past its time, this rejects with BusyError (503 `busy`). A refusal for too
   * much waiting is not counted against the account.
   */
  async scan(user: string, files: readonly LibraryFile[], data: { json: string | null; version: string | null }): Promise<LibraryProblem[] | null> {
    const key = `${user}\u0000${scanKey(files, data.version)}`;
    const kept = this.#kept.get(key);
    if (kept) {
      this.#kept.delete(key);
      this.#kept.set(key, kept);
      return kept;
    }
    const going = this.#going.get(key);
    if (going) return going;
    if (!this.#limiter.allows(user)) return null;
    if (!this.#workers.canTake('judge')) throw new BusyError('judge', 'waiting');
    this.#limiter.take(user);
    this.count++;
    const task = this.#workers.run<LibraryProblem[]>('judge', { files: files.map((f) => ({ path: f.path, content: f.content })), data: data.json });
    this.#going.set(key, task);
    try {
      const found = await task;
      this.#kept.set(key, found);
      if (this.#kept.size > JUDGMENTS_KEPT) this.#kept.delete(this.#kept.keys().next().value as string);
      return found;
    } finally {
      this.#going.delete(key);
    }
  }
}

function tooManyJudgments(c: Context): Response {
  return apiError(c, 429, 'rate_limited', `at most ${JUDGMENTS_PER_MINUTE} judgments of a copy a minute; wait a little`);
}

/** What a person types for a contribution of their own entry. */
const cardTextSchema = z.object(
  {
    title: z.string().trim().min(1, { error: 'a title is required' }).max(GALLERY_LIMITS.title, { error: `a title has at most ${GALLERY_LIMITS.title} characters` }),
    description: z.string().trim().min(1, { error: 'a description is required' }).max(GALLERY_LIMITS.description, { error: `a description has at most ${GALLERY_LIMITS.description} characters` }),
  },
  { error: 'a card text is { "title", "description" }' },
);
const contributionSchema = z.object(
  {
    consent: z.string({ error: 'consent is required: the version of the consent text the person saw' }).max(40),
    name: z.string({ error: 'name is required' }).regex(IDEA_NAME_PATTERN, { error: "name is the idea's folder: lowercase letters, digits and hyphens, at most 40 characters" }),
    credit: z.string().max(200).nullable().optional(),
    version: z.number({ error: 'version is a whole number from 1' }).int().min(1).max(1_000_000),
    // The version of the entry the person saw.
    entryVersion: z.number({ error: 'entryVersion is the version of the entry the person saw' }).int().min(1).max(1_000_000),
    en: cardTextSchema,
    de: cardTextSchema.nullable().optional(),
    tags: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,29}$/, { error: 'a tag is lowercase letters, digits and hyphens' })).max(GALLERY_LIMITS.tags).optional(),
    // For a tile with a project: the digest of the project the consent named.
    project: z.string().regex(/^[0-9a-f]{64}$/, { error: 'project is the digest of the project the consent named' }).optional(),
    // For a tile whose project goes with it: what the project is for, judged as the gallery's check judges it.
    purpose: z
      .strictObject({ en: z.string().max(4 * GALLERY_PROJECT_PURPOSE_MAX).optional(), de: z.string().max(4 * GALLERY_PROJECT_PURPOSE_MAX).nullable().optional() }, { error: 'purpose is { "en", "de" }: what the project is for' })
      .optional(),
  },
  { error: 'expected { "consent", "name", "credit", "version", "en": { "title", "description" }, "de", "tags" }' },
);
/** What a person proposes: what they typed, and the hash of the files they saw. */
const proposalSchema = contributionSchema.extend({ hash: z.string({ error: 'hash is the files\' hash the contribution answered' }).regex(/^[0-9a-f]{64}$/, { error: 'hash is 64 hexadecimal digits' }) });
/** A tile's project against the product's gallery, before its folder is made. */
interface GalleryStanding {
  /** The person's record of it. */
  part: EntryProjectPart & { lock: string };
  /** The gallery's, when it has one of the name. */
  there: ProjectRecord | null;
  kind: ContributionProject['kind'];
}
/** Contributions an account may make in an hour: each is a judgment in a worker. */
const CONTRIBUTIONS_PER_HOUR = 20;

/** Tells every account with an open page that the library changed, and the index to look again. */
function libraryChanged(ctx: HubContext): void {
  for (const user of ctx.bus.users()) {
    ctx.bus.publish(user, { event: 'library', data: {} });
    // A newer version of a tile someone took is a notice of theirs.
    noticesChanged(ctx.bus, user);
  }
  ctx.server?.embed?.libraryChanged();
}

/**
 * What the searches find of the library for an asker: every visible entry and starter with their
 * words, or only those of some ids (a search by meaning, whose matches the worker named). A view gets
 * its preview's address only when it is answered: sealing one for every entry of the server
 * on every search would hold the main loop for every entry there is.
 */
export function libraryFinder(ctx: HubContext): LibraryFinder {
  const findable = (asker: string, lang: Language, entries: readonly EntryRecord[], starters: readonly LoadedStarter[], ideas: readonly IdeaRecord[]): Findable[] => {
    const server = ctx.server!;
    const found: Findable[] = [];
    for (const entry of entries) found.push({ view: entryView(entry, asker), words: [wordsOfText(entry.title, entry.description, [])] });
    for (const starter of starters) {
      const view = starterView(starter, lang, server.library.starterTaken(starter.name), ctx.config.appName);
      // A starter is found by the words of either language.
      found.push({ view, words: (['en', 'de'] as const).map((l) => wordsOfText(starter.text[l].title, starter.text[l].description, starter.tags)) });
    }
    // The ideas of the galleries the hub follows, by the words of each language their card has.
    const store = server.galleries.store;
    const taken = ideas.length > 0 ? store.takenCounts() : new Map<string, number>();
    for (const idea of ideas) {
      if (!idea.card) continue;
      const card = idea.card;
      const view = ideaView(idea, lang, taken.get(`${idea.gallery}/${idea.name}`) ?? 0, store.setting(idea.gallery), idea.project ? store.project(idea.gallery, idea.project) : null);
      found.push({ view, words: [card.en, ...(card.de ? [card.de] : [])].map((t) => wordsOfText(t.title, t.description, card.tags)) });
    }
    return found;
  };
  return {
    all(asker, lang) {
      const server = ctx.server;
      return server ? findable(asker, lang, server.library.entries(), server.library.visibleStarters(), server.galleries.store.visible()) : [];
    },
    some(asker, lang, ids) {
      const server = ctx.server;
      if (!server || ids.length === 0) return [];
      const wanted = new Set(ids);
      const ideas = ids.some((id) => GALLERY_IDEA_ID_PATTERN.test(id)) ? server.galleries.store.visible().filter((i) => wanted.has(i.id)) : [];
      return findable(asker, lang, server.library.entriesOf(ids.filter((id) => ENTRY_ID_PATTERN.test(id))), server.library.visibleStarters().filter((s) => wanted.has(s.id)), ideas);
    },
    preview(view, asker, lang, session) {
      const server = ctx.server;
      if (!server || !session) return view;
      const kind: PreviewKind = view.gallery ? 'g' : view.starter ? 's' : 'e';
      return { ...view, preview: previewUrl(server, ctx.config.widgetOrigin, asker, session, kind, kind === 's' ? view.widget : view.id, String(view.version), lang) };
    },
  };
}

function wordsOfText(title: string, description: string, tags: readonly string[]): { head: string; all: string } {
  const head = title.toLowerCase();
  return { head, all: `${head} ${description.toLowerCase()} ${tags.join(' ').toLowerCase()}` };
}

/** The library's slots for the embedding index. */
export function librarySource(server: () => ServerParts | null): LibrarySource {
  return {
    slots() {
      const parts = server();
      if (!parts) return [];
      const slots = parts.library.entryKeys().map((e) => ({ id: e.id, lang: '', key: `${e.version}:${e.shown}` }));
      for (const starter of parts.library.visibleStarters()) for (const lang of ['en', 'de'] as const) slots.push({ id: starter.id, lang, key: `${starter.version}` });
      // The ideas of the galleries, in each language their card has.
      slots.push(...parts.galleries.store.slots());
      return slots;
    },
    text(id, lang) {
      const parts = server();
      if (!parts) return null;
      if (GALLERY_IDEA_ID_PATTERN.test(id)) {
        const idea = parts.galleries.store.idea(id);
        if (!idea?.card || (lang !== 'en' && lang !== 'de')) return null;
        const text = cardTextIn(idea.card, lang);
        return { title: text.title, description: text.description, html: idea.files.find((f) => f.path === 'index.html')?.content ?? null };
      }
      if (STARTER_ID_PATTERN.test(id)) {
        const starter = parts.library.visibleStarter(id);
        if (!starter || (lang !== 'en' && lang !== 'de')) return null;
        const text = starter.text[lang];
        return { title: text.title, description: text.description, html: text.html };
      }
      const entry = parts.library.visibleEntry(id);
      if (!entry) return null;
      return { title: entry.title, description: entry.description, html: entry.files.find((f) => f.path === 'index.html')?.content ?? null };
    },
  };
}

const offerSchema = z.object(
  {
    widget: z.string({ error: 'widget is required' }).regex(WIDGET_NAME_PATTERN, { error: 'widget must be a widget name' }),
    consent: z.string({ error: 'consent is required: the version of the consent text the person saw' }).max(40),
    shown: z.string({ error: 'shown is required: the hash of the copy the dialog showed' }).regex(/^[0-9a-f]{64}$/, { error: 'shown is a SHA-256 in hex' }),
  },
  { error: 'expected { "widget", "consent", "shown" }' },
);

const takeSchema = z.object(
  {
    // The version the person saw; another one is 409 `changed`.
    version: z.number({ error: 'version is required: the version of the entry the person saw' }).int().min(1).max(1_000_000),
    as: z.string().regex(WIDGET_NAME_PATTERN, { error: 'as must be a widget name, or null' }).nullable().optional(),
    place: z.boolean({ error: 'place must be true or false' }).optional(),
    script: z.literal('seen', { error: 'script is "seen", once the page showed the script' }).optional(),
    // The yes to the project of packages the page showed: its `digest` (projectYes).
    project: z.string().regex(/^[0-9a-f]{64}$/, { error: 'project is the digest of the project the page showed' }).optional(),
    // The yes to the instructions for the assistant the page showed (their SHA-256), or no.
    playbook: z.string().regex(/^(?:[0-9a-f]{64}|no)$/, { error: 'playbook is the SHA-256 of the instructions shown, or "no"' }).optional(),
  },
  { error: 'expected { "version": <the version shown>, "as": "<name>" or null, "place": true, "script": "seen", "project": "<sha256 of the lock shown>", "playbook": "<sha256 of the instructions shown>" or "no" }' },
);

const updateSchema = z.object(
  {
    // The files' hash of the version the dialog showed, and of the tile as it showed it.
    hash: z.string({ error: 'hash is required: the hash of the version shown' }).regex(/^[0-9a-f]{64}$/, { error: 'hash is a SHA-256 in hex' }),
    base: z.string({ error: 'base is required: the hash of the tile as it was shown' }).regex(/^[0-9a-f]{64}$/, { error: 'base is a SHA-256 in hex' }),
    script: z.literal('seen', { error: 'script is "seen", once the page showed the script' }).optional(),
    project: z.string().regex(/^[0-9a-f]{64}$/, { error: 'project is the digest of the project the page showed' }).optional(),
    playbook: z.string().regex(/^(?:[0-9a-f]{64}|no)$/, { error: 'playbook is the SHA-256 of the instructions shown, or "no"' }).optional(),
    playbookBase: z.string().regex(/^[0-9a-f]{64}$/, { error: 'playbookBase is the SHA-256 of the instructions in force as shown, or null' }).nullable().optional(),
  },
  { error: 'expected { "hash", "base", "script": "seen", "project": "<digest of the project shown>", "playbook": "<sha256 of the instructions shown>" or "no", "playbookBase" }' },
);

/** A take that waits for its project's packages, by the id of the request that sets them up. */
interface ProjectTake {
  user: string;
  /** The id the page waits for. */
  take: string;
  entry: string;
  version: number;
  lang: Language;
  title: string;
  name: string;
  files: LibraryFile[];
  place: boolean;
  project: { name: string; lockSha256: string };
  timer: NodeJS.Timeout;
  /** An update of this tile, from the taken files of this hash, rather than a take; `added` when the project is new to the workspace. */
  update?: { widget: string; base: string; added: boolean };
  /** The instructions for the assistant the trigger carries, as a take's or an update's (PlaybookSend), and what is recorded once it is done. */
  playbook: PlaybookSend;
  delivery?: PlaybookDelivery;
}

/** What a take's or an update's trigger carries of the instructions for the assistant: nothing, the text to write, or (an update) the file to take out. */
type PlaybookSend = { playbook?: { text: string; sha256: string } } | { playbook: { text: string; sha256: string } | null; playbookBase: string | null };

/**
 * What an update does to the tile's instructions for the assistant: what the dialog shows (`view`),
 * the text whose yes or no it asks, whether the file goes without a question, and what is recorded
 * when nothing is asked.
 */
interface PlaybookPlan {
  view: TileUpdatePlaybook | null;
  asked: { entry: string; version: number; text: string; sha256: string } | null;
  removes: boolean;
  quiet: PlaybookDelivery | null;
}

const fileSchema = z.object({ path: z.string().max(200), content: z.string() }, { error: 'each file is { "path", "content" }' });

const checkSchema = z.object(
  {
    widget: z.string().regex(WIDGET_NAME_PATTERN, { error: 'widget must be a widget name' }),
    // A copy is at most five files; eight lets the hub name what is too many.
    files: z.array(fileSchema, { error: 'files is a list' }).max(8, { error: 'a copy has at most 8 files' }),
    problems: z.array(z.unknown()).max(200).optional(),
  },
  { error: 'expected { "widget", "files": [{ "path", "content" }], "problems" }' },
);

const uploadSchema = z.object(
  {
    commit: z.string({ error: 'commit is required' }).regex(/^[0-9a-f]{4,64}$/, { error: 'commit is a commit sha' }),
    files: z.array(fileSchema, { error: 'files is a list' }).max(8, { error: 'an offer has at most 8 files' }),
    problems: z.array(z.unknown()).max(200).optional(),
    hash: z.string({ error: 'hash is required' }).regex(/^[0-9a-f]{64}$/, { error: 'hash is a SHA-256 in hex' }),
  },
  { error: 'expected { "commit", "files", "problems", "hash" }' },
);

const cardsSchema = z.object(
  {
    offers: z
      .array(
        z.object({
          entry: z.string({ error: 'entry is an id of the library' }).max(60),
          sentence: z.string({ error: 'sentence is one sentence on how well it fits' }).max(4000),
        }),
        { error: 'offers is a list of { "entry", "sentence" }' },
      )
      .min(1, { error: 'offer at least one entry' })
      .max(LIBRARY_LIMITS.offerCards, { error: `at most ${LIBRARY_LIMITS.offerCards} entries` }),
  },
  { error: 'expected { "offers": [{ "entry", "sentence" }] }' },
);

const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${Math.round(maxSize / 1024)} KB`) });

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

export function registerLibraryRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  const library = server.library;
  const finder = libraryFinder(ctx);
  /** What the record of `user` says of a project, for a copy that names one. */
  const projectsOf = (user: string): ProjectLookup => (name) => server.projects.standing(user, name);

  /** A session's session hash: previews are made for it; null for a run token. */
  const sessionOf = (c: Context<Env>): string | null => (c.get('auth') === 'session' ? (c.get('session') ?? null) : null);

  /** An entry, a starter or an idea of a gallery that everyone may see, as shown to the asker. */
  const resolve = (id: string): { entry: EntryRecord; starter: null; idea: null } | { entry: null; starter: LoadedStarter; idea: null } | { entry: null; starter: null; idea: IdeaRecord } | null => {
    if (ENTRY_ID_PATTERN.test(id)) {
      const entry = library.visibleEntry(id);
      return entry ? { entry, starter: null, idea: null } : null;
    }
    if (STARTER_ID_PATTERN.test(id)) {
      const starter = library.visibleStarter(id);
      return starter ? { entry: null, starter, idea: null } : null;
    }
    if (GALLERY_IDEA_ID_PATTERN.test(id)) {
      const idea = server.galleries.store.idea(id);
      return idea?.card ? { entry: null, starter: null, idea } : null;
    }
    return null;
  };
  const galleries = server.galleries;

  /**
   * The person's own entries with their latest proposal to the gallery, on a hub with an account at
   * its host; a sent one is asked about at the gallery then, in the background.
   */
  const withProposals = <T extends LibraryEntry>(user: string, entries: T[]): T[] => {
    if (!server.proposals || !entries.some((e) => e.mine)) return entries;
    const proposals = server.proposals;
    const theirs = proposals.forUser(user);
    return entries.map((e) => (e.mine && !e.starter && !e.gallery ? { ...e, proposal: theirs.get(e.id) ?? null, proposalCard: proposals.card(e.id) } : e));
  };

  /**
   * The asker's tiles taken from each of the entries, by their record, from their working board:
   * "On your board" on the cards. A board on the hub is not updated, so nothing there is newer.
   */
  const withTaken = async <T extends LibraryEntry>(user: string, entries: T[]): Promise<T[]> => {
    if (entries.length === 0) return entries;
    const taken = takenTiles(server, (await ctx.boards.load(user, 'draft')).widgets, !isHubNativeBoard(server, user));
    if (taken.size === 0) return entries;
    return entries.map((e) => {
      const tiles = taken.get(e.id);
      return tiles ? { ...e, onBoard: tiles } : e;
    });
  };

  const full = (c: Context<Env>, id: string): LibraryEntryFull | null => {
    const found = resolve(id);
    if (!found) return null;
    const user = c.get('user');
    const lang = langOf(c, server);
    const session = sessionOf(c);
    if (found.entry) {
      const entry = found.entry;
      let view = entryView(entry, user);
      if (session) view = { ...view, preview: previewUrl(server, ctx.config.widgetOrigin, user, session, 'e', entry.id, String(entry.version), lang) };
      view = withProposals(user, [view])[0]!;
      return entryFull(view, takenFiles(entry.files), parsedExample(entry.exampleText));
    }
    if (found.idea) {
      const idea = found.idea;
      let view = ideaView(idea, lang, galleries.store.taken(idea.gallery, idea.name), galleries.store.setting(idea.gallery), idea.project ? galleries.store.project(idea.gallery, idea.project) : null);
      if (session) view = { ...view, preview: previewUrl(server, ctx.config.widgetOrigin, user, session, 'g', idea.id, String(idea.version), lang) };
      const entry = entryFull(view, takenFiles(idea.files), parsedExample(idea.files.find((f) => f.path === 'example.json')?.content ?? 'null'));
      // The instructions a take delivers with the person's yes, for the page to show; never to a run,
      // and not to a board on the hub, whose take delivers none.
      const playbook = session && !isHubNativeBoard(server, user) ? ideaPlaybook(idea) : null;
      return playbook ? { ...entry, instructions: playbook } : entry;
    }
    const starter = found.starter;
    let view = starterView(starter, lang, library.starterTaken(starter.name), ctx.config.appName);
    if (session) view = { ...view, preview: previewUrl(server, ctx.config.widgetOrigin, user, session, 's', starter.name, String(starter.version), lang) };
    const taken = library.gallery.take(starter, lang, zoneOrNull(server.accounts.timezone(user)));
    return entryFull(view, taken.files, taken.data);
  };

  /** The owner's prepared copy, read without looking into its text (cheap); null when nothing is prepared. */
  const readPrepared = (user: string, widget: string): { read: ReadCopy; commit: string; at: string } | null => {
    const record = library.prepared(user, widget);
    if (!record) return null;
    return { read: readCopy(record.files, record.problems, widget, projectsOf(user)), commit: record.commit, at: record.uploadedAt };
  };

  /** The owner's entry of a widget as the Share dialog shows it beside a copy whose hash is `shown` (null: none prepared). */
  const ownEntry = (user: string, widget: string, shown: string | null): OwnEntryState | null => {
    const entry = library.entryOf(user, widget);
    if (!entry) return null;
    return { id: entry.id, version: entry.version, offeredAt: entry.offeredAt, same: shown !== null && entry.shown === shown, removed: entry.removedAt !== null };
  };

  /**
   * A copy read and judged with the owner's data as it is now (kept, and counted); null when
   * the account has had its judgments. The scan runs in a worker.
   */
  const judged = async (user: string, widget: string, read: ReadCopy): Promise<JudgedCopy | null> => {
    const scanned = await server.judge.scan(user, read.files, ownerData(ctx, user, widget));
    return scanned ? { ...read, problems: orderedProblems([...read.problems, ...scanned]) } : null;
  };

  /** What the copy is told about its cover: warnings, which stop no offer. */
  const warningsOf = (copy: JudgedCopy) => coverWarnings(copy.files.find((f) => f.path === 'index.html')?.content ?? null, copy.manifest?.size);

  /** When the tile's own folder last changed, by the history the runner reported (read in a worker); null when it is not known. */
  const tileChangedAt = async (user: string, widget: string): Promise<string | null> => {
    const bytes = server.records.historyBytes(user);
    if (!bytes) return null;
    const answer = await ctx.workers.run<HistoryAnswer>('history', { read: bytes, question: { part: 'widget', widget } }, transferOf(bytes));
    return answer.part === 'widget' ? (answer.commits?.[0]?.at ?? null) : null;
  };

  /** What a copy changes against the entry's version now, as facts; null for none or the same copy. */
  const copyChanges = (entry: EntryRecord | null, copy: JudgedCopy): CopyChanges | null => {
    if (!entry || entry.shown === copy.shown) return null;
    const { touched: _touched, ...changes } = changesOf(tileFacts(entry.files), tileFacts(copy.files));
    return {
      since: entry.version,
      ...changes,
      card: entry.title !== copy.title || entry.description !== copy.description,
      example: entry.exampleText !== (copy.files.find((f) => f.path === 'example.json')?.content ?? ''),
      playbook: entry.files.find((f) => f.path === PLAYBOOK_FILE)?.content !== copy.files.find((f) => f.path === PLAYBOOK_FILE)?.content,
    };
  };

  const preparedView = async (c: Context<Env>, widget: string, copy: JudgedCopy, commit: string, at: string): Promise<PreparedOffer> => {
    const user = c.get('user');
    return {
      widget,
      commit,
      files: copy.files,
      example: copy.example,
      title: copy.title,
      description: copy.description,
      contacts: copy.contacts,
      wantsSecrets: copy.wantsSecrets,
      hasScript: copy.hasScript,
      shown: copy.shown,
      problems: copy.problems,
      warnings: warningsOf(copy),
      preview: previewUrl(server, ctx.config.widgetOrigin, user, sessionOf(c) ?? '', 'p', widget, copy.shown, langOf(c, server)),
      preparedAt: at,
      entry: ownEntry(user, widget, copy.shown),
      changes: copyChanges(library.entryOf(user, widget), copy),
      tileChangedAt: await tileChangedAt(user, widget),
      project: copy.project ? entryProjectView(copy.project) : null,
    };
  };

  // A workspace token may use none of these; a run token gets here only for what runTokenMay names.
  const noWorkspaceToken = async (c: Context<Env>, next: () => Promise<void>) => {
    if (c.get('auth') === 'token') return tokenNotAllowed(c, 'a workspace token may not use the library: only a person, and the builder in a run for reading, may');
    await next();
  };
  app.use('/api/library', noWorkspaceToken);
  app.use('/api/library/*', noWorkspaceToken);
  app.use('/api/gallery/*', noWorkspaceToken);

  // --- reading ---------------------------------------------------------------------------------

  app.get('/api/library', async (c) => {
    const user = c.get('user');
    const lang = langOf(c, server);
    const session = sessionOf(c) ?? undefined;
    const q = c.req.query('q');
    if (q === undefined) {
      // Every entry and starter with its preview's address. A preview is sealed for each, which takes
      // a while for many: in pieces, so that the main loop answers others in between.
      const found = finder.all(user, lang);
      const entries: LibraryEntry[] = [];
      for (let i = 0; i < found.length; i++) {
        if (i > 0 && i % LISTING_SLICE === 0) await new Promise((resolve) => setImmediate(resolve));
        entries.push(finder.preview(found[i]!.view, user, lang, session));
      }
      return c.json({ entries: await withTaken(user, withProposals(user, entries)) });
    }
    if (!q.trim() || q.length > SEARCH_MAX_LENGTH) return apiError(c, 400, 'invalid_query', `q is 1 to ${SEARCH_MAX_LENGTH} characters`);
    if (!server.searchLimiter.take(user)) return apiError(c, 429, 'rate_limited', `at most ${SEARCHES_PER_MINUTE} searches a minute; wait a little`);
    const matches = await libraryMatches(server, user, q, finder, lang, LIBRARY_LIMITS.searchEntries, (view) => finder.preview(view, user, lang, session));
    return c.json({ ...matches, entries: await withTaken(user, withProposals(user, matches.entries)) });
  });

  // Before /api/library/:id: the owner's prepared copy, a session's only.
  app.get('/api/library/prepared/:widget', async (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "a prepared copy is its owner's, on the page");
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const found = readPrepared(c.get('user'), widget);
    if (!found) {
      // What the dialog shows beside "nothing prepared": the entry of this widget, if there is one.
      return c.json({ error: { code: 'not_prepared', message: `nothing is prepared for "${widget}": the builder makes offers/${widget}/ with bin/board library prepare` }, entry: ownEntry(c.get('user'), widget, null), tileChangedAt: await tileChangedAt(c.get('user'), widget) }, 404);
    }
    const copy = await judged(c.get('user'), widget, found.read);
    if (!copy) return tooManyJudgments(c);
    return c.json(await preparedView(c, widget, copy, found.commit, found.at));
  });

  // Where a tile stands in this server's gallery, for the hint under a builder's answer: cheap, nothing judged.
  app.get('/api/library/standing/:widget', (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "where a tile stands in the gallery is its owner's, on the page");
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const user = c.get('user');
    const found = readPrepared(user, widget);
    return c.json({ entry: ownEntry(user, widget, found?.read.shown ?? null), preparedAt: found?.at ?? null } satisfies CopyStanding);
  });

  app.get('/api/library/:id', async (c) => {
    const id = c.req.param('id');
    const entry = isLibraryId(id) ? full(c, id) : null;
    return entry ? c.json((await withTaken(c.get('user'), [entry]))[0]) : unknownEntry(c);
  });

  app.get('/api/gallery/ideas', (c) => c.json({ ideas: library.gallery.ideas(langOf(c, server)) }));

  // --- the builder's check of a copy (`bin/board library prepare --check`) -------------

  app.post('/api/library/check', limit(2 * 1024 * 1024), async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || run?.mode !== 'builder') return tokenNotAllowed(c, 'the check of a prepared copy is for the builder, in a run (bin/board library prepare --check)');
    const body = await readBody(c, checkSchema);
    if (body instanceof Response) return body;
    const copy = await judged(c.get('user'), body.widget, readCopy(body.files, runnerProblemsOf(body.problems ?? []), body.widget, projectsOf(c.get('user'))));
    if (!copy) return tooManyJudgments(c);
    // What goes with it, from the record now, and what it changes against the version in this
    // server's gallery: what the builder tells the person.
    const entry = library.entryOf(c.get('user'), body.widget);
    const offered = entry && entry.removedAt === null ? { version: entry.version, changes: copyChanges(entry, copy) } : null;
    return c.json({ problems: copy.problems, warnings: warningsOf(copy), project: copy.project ? entryProjectView(copy.project) : null, offered });
  });

  // --- offering and withdrawing --------------------------------------------------

  app.post('/api/library', limit(8 * 1024), async (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "offering is the person's, on the page: an agent prepares an offer and never makes one");
    const user = c.get('user');
    const body = await readBody(c, offerSchema);
    if (body instanceof Response) return body;
    if (body.consent !== LIBRARY_CONSENT_VERSION) {
      return c.json({ error: { code: 'consent_outdated', message: 'the consent text has changed; show the current one' }, consent: { version: LIBRARY_CONSENT_VERSION, text: LIBRARY_CONSENT_TEXT } }, 409);
    }
    const found = readPrepared(user, body.widget);
    if (!found) return apiError(c, 404, 'not_prepared', `nothing is prepared for "${body.widget}"`);
    // The limits before anything is judged.
    const limits = (): Response | null => {
      const existing = library.entryOf(user, body.widget);
      if (existing?.removedAt) return apiError(c, 409, 'entry_removed', 'an administrator removed this entry; withdraw it before offering this widget again');
      if (!existing && library.countEntries(user) >= LIBRARY_LIMITS.entriesPerAccount) {
        return apiError(c, 409, 'too_many_entries', `an account has at most ${LIBRARY_LIMITS.entriesPerAccount} entries in the library`);
      }
      if (library.offersSince(user, HOUR_MS) >= LIBRARY_LIMITS.offersPerHour) {
        return apiError(c, 429, 'too_many_offers', `at most ${LIBRARY_LIMITS.offersPerHour} offers an hour`);
      }
      return null;
    };
    const before = limits();
    if (before) return before;
    const copy = await judged(user, body.widget, found.read);
    if (!copy) return tooManyJudgments(c);
    // The judgment ran beside the main loop: an offer of the same account that came
    // meanwhile counts, so the limits are looked at again before the entry is made.
    const after = limits();
    if (after) return after;
    if (copy.shown !== body.shown) {
      // The copy changed after the dialog showed it: the dialog shows the new one.
      return c.json({ error: { code: 'changed', message: 'the prepared copy changed since it was shown; look at it again' }, prepared: await preparedView(c, body.widget, copy, found.commit, found.at) }, 409);
    }
    if (copy.problems.length > 0) {
      return c.json({ error: { code: 'not_offerable', message: 'the copy has faults; the builder changes the copy, nobody can wave a fault through' }, problems: copy.problems }, 422);
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const entry = library.offer(user, body.widget, copy, body.consent, c.get('actor') || user);
    libraryChanged(ctx);
    return c.json(full(c, entry.id), 201);
  });

  app.delete('/api/library/:id', (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "withdrawing is the owner's, on the page");
    const id = c.req.param('id');
    // A starter is nobody's: 404 like an entry of someone else.
    if (!ENTRY_ID_PATTERN.test(id)) return unknownEntry(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (!library.withdraw(c.get('user'), id)) return unknownEntry(c);
    // What the index keeps of it goes with it.
    server.embed?.forgetEntry(id);
    libraryChanged(ctx);
    return c.json({ ok: true });
  });

  // --- taking ---------------------------------------------------------------------------

  /**
   * An idea of a gallery judged again at the moment of its take or update, after everything else that
   * can refuse it, against the account's judgments of a minute; its gallery's project first. Null
   * when it may be taken.
   */
  const judgeIdea = async (c: Context<Env>, user: string, idea: IdeaRecord, galleryProject: ProjectRecord | null): Promise<Response | null> => {
    if (!server.judge.allowJudgment(user)) return tooManyJudgments(c);
    // Its project first: the idea is judged with what the hub has of its gallery's projects then.
    const projectVerdict = galleryProject ? await galleries.recheckProject(galleryProject) : null;
    const verdict = await galleries.recheck(idea);
    if (projectVerdict && !projectVerdict.ok) {
      return c.json({ error: { code: 'entry_refused', message: 'the project of this idea does not pass its check now and is gone from the gallery with it; nothing was taken' }, problems: projectVerdict.problems }, 422);
    }
    if (!verdict?.ok) {
      return c.json({ error: { code: 'entry_refused', message: 'this idea does not pass its check now and is gone from the gallery; nothing was taken' }, problems: verdict?.problems ?? [] }, 422);
    }
    return null;
  };

  /** Where a copy of an idea comes from, as its widget.json says it: the idea, its version, who it is by, its gallery's project's version. */
  const ideaFrom = (idea: IdeaRecord, galleryProject: ProjectRecord | null): CopyFrom => ({
    entry: idea.id,
    version: idea.version,
    by: ideaBy(idea, galleries.store.setting(idea.gallery), ctx.config.appName),
    ...(galleryProject ? { project: galleryProject.version } : {}),
  });

  /** Accounts whose take of a gallery's idea is being judged now. */
  const ideaTakesJudged = new Set<string>();
  app.post('/api/library/:id/take', limit(4 * 1024), async (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "taking is the person's, on the page");
    const user = c.get('user');
    const id = c.req.param('id');
    const found = isLibraryId(id) ? resolve(id) : null;
    if (!found) return unknownEntry(c);
    const body = await readBody(c, takeSchema);
    if (body instanceof Response) return body;
    const lang = langOf(c, server);
    // The version the person saw, or nothing is taken; the current one comes with the answer.
    const current = found.entry ? found.entry.version : found.idea ? found.idea.version : found.starter.version;
    if (body.version !== current) {
      const changed: TakeChangedResponse = { error: { code: 'changed', message: `the entry is at version ${current} now; show it again before it is taken` }, entry: full(c, id) };
      return c.json(changed, 409);
    }
    let files: LibraryFile[];
    let title: string;
    let name: string;
    let version: number;
    let hasScript: boolean;
    let example: unknown = null;
    /** What comes of an idea's instructions for the assistant, by the person's word; none for every other source. */
    let delivery: PlaybookDelivery | undefined;
    /** An idea's project of its gallery, as the hub lists it now (an idea is shown only with it). */
    const galleryProject: ProjectRecord | null = found.idea?.project ? galleries.store.project(found.idea.gallery, found.idea.project) : null;
    if (found.idea?.project && !galleryProject) return unknownEntry(c);
    /** The project of packages it goes with: an entry's copy of its owner's record, or an idea's gallery's project, in the taker's language. */
    const project: EntryProjectPart | null = found.entry?.project ?? (galleryProject ? galleryProjectOf(galleryProject, lang) : null);
    // The yes names everything shown of the project: another one is a project that changed since.
    const projectChanged = (): Response => {
      const changed: TakeChangedResponse = { error: { code: 'changed', message: 'the project this tile sets up is not the one shown; show it again before it is taken' }, entry: full(c, id) };
      return c.json(changed, 409);
    };
    // A board that lives on the hub takes what it can show itself.
    const hub = isHubNativeBoard(server, user);
    const needsWorkspace = () => apiError(c, 409, 'needs_workspace', 'this tile includes a script and needs a workspace; First steps, in the account menu, shows how to get one');
    if (found.entry) {
      const entry = found.entry;
      // A board on the hub is told that a script needs a workspace before it is shown another's script.
      if (hub && (entry.hasScript || project)) return needsWorkspace();
      // Another person's script runs in the taker's workspace: the page shows it first.
      if (entry.hasScript && entry.user !== user && body.script !== 'seen') {
        return apiError(c, 409, 'script_not_seen', 'this entry brings a script by someone else; show it, and take it with "script": "seen"');
      }
      // Its project's packages and hosts are shown to anyone who takes it, its owner too, and the yes names the lock shown.
      if (project && body.project === undefined) {
        return apiError(c, 409, 'project_not_seen', 'this entry goes with a project of packages; show what will be installed and reached, and take it with "project": the digest of the project shown');
      }
      if (project && body.project !== projectYes(project)) return projectChanged();
      // A project and its jobs run as a user of their own, which only a workspace with separate users has.
      if (project && !isProtected(server, user)) {
        return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
      }
      const recorded = withRecord(entry.files, { entry: entry.id, version: entry.version, by: entry.ownerName });
      if (!recorded) return unknownEntry(c);
      files = recorded;
      title = entry.title;
      name = entry.widget;
      version = entry.version;
      hasScript = entry.hasScript;
      example = parsedExample(entry.exampleText);
    } else if (found.idea) {
      const idea = found.idea;
      // As an entry is taken, from someone outside this server.
      if (hub && (idea.hasScript || project)) return needsWorkspace();
      if (idea.hasScript && body.script !== 'seen') {
        return apiError(c, 409, 'script_not_seen', 'this idea brings a script by someone outside this server; show it, and take it with "script": "seen"');
      }
      // Its gallery's project, as an entry's: shown to whoever takes it, the yes naming the lock shown, only into a workspace with separate users.
      if (project && body.project === undefined) {
        return apiError(c, 409, 'project_not_seen', 'this idea goes with a project of packages of its gallery; show what will be installed and reached, and take it with "project": the digest of the project shown');
      }
      if (project && body.project !== projectYes(project)) return projectChanged();
      if (project && !isProtected(server, user)) {
        return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
      }
      // Its instructions for the assistant, of the product's gallery only, into a workspace only: the
      // yes names the text shown, or the person says no and they are kept off.
      const playbook = hub ? null : ideaPlaybook(idea);
      if (playbook && body.playbook === undefined) {
        return apiError(c, 409, 'playbook_not_seen', 'this idea brings instructions for the assistant; show them, and take it with "playbook": their SHA-256 for the person\'s yes, or "no"');
      }
      if (playbook && body.playbook !== 'no' && body.playbook !== playbook.sha256) {
        const changed: TakeChangedResponse = { error: { code: 'changed', message: 'the instructions for the assistant are not the ones shown; show them again before it is taken' }, entry: full(c, id) };
        return c.json(changed, 409);
      }
      if (playbook) delivery = { kind: 'shown', entry: idea.id, version: idea.version, text: playbook.text, sha256: playbook.sha256, yes: body.playbook !== 'no' };
      // Its check again comes last, right before the take is written or sent (checkIdea, below).
      const recorded = withRecord(idea.files, ideaFrom(idea, galleryProject));
      if (!recorded || !idea.card) return unknownEntry(c);
      files = recorded;
      title = cardTextIn(idea.card, lang).title;
      name = idea.name;
      version = idea.version;
      hasScript = idea.hasScript;
      example = parsedExample(idea.files.find((f) => f.path === 'example.json')?.content ?? 'null');
    } else {
      const starter = found.starter;
      const taken = library.gallery.take(starter, lang, zoneOrNull(server.accounts.timezone(user)));
      const recorded = withRecord(taken.files, { entry: starter.id, version: starter.version, by: ctx.config.appName, lang });
      if (!recorded) return unknownEntry(c);
      files = recorded;
      title = starter.text[lang].title;
      name = starter.name;
      version = starter.version;
      hasScript = starter.hasScript;
      example = taken.data;
    }
    const toWrite = takenFiles(files);
    let counted = false;
    /**
     * An idea of a gallery is judged again at the moment
     * of its take, after everything else that can refuse the take, against the account's judgments of
     * a minute. Null when it may be taken.
     */
    let checked = false;
    const checkIdea = async (): Promise<Response | null> => {
      if (!found.idea || checked) return null;
      checked = true;
      return judgeIdea(c, user, found.idea, galleryProject);
    };
    if (hub) {
      if (hasScript || project || takeHasScript(toWrite)) return needsWorkspace();
      // What a take into a board on the hub may bring is what a workspace may take (and no
      // script), with its sizes, judged before anything is written.
      const problem = takeFilesProblem(toWrite);
      if (problem) return apiError(c, 422, 'entry_refused', `this tile cannot be taken: ${problem}`);
      // On the hub too: one take at a time, and it counts toward the hour's 60 before the work.
      if (server.takes.waiting(user).length > 0 || !server.hubBoards.startTake(user)) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way; wait for its answer');
      try {
        if (library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
        const limited = tooManyHubEdits(c, ctx, user);
        if (limited) return limited;
        // One take at a time on the hub (startTake): an account has one such judgment going at most.
        const refused = await checkIdea();
        if (refused) return refused;
        if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
        library.noteTake(user);
        counted = true;
        const answer = await takeIntoHubBoard(ctx, user, { entry: id, name: body.as ?? name, files: toWrite, place: body.place ?? true, example, title, may: c.get('stillAuthorized') });
        const answered = answerHub(c, ctx, answer, answer.kind === 'done' && answer.outcome.widget ? { widget: answer.outcome.widget } : {});
        if (answered) return answered;
        // The board became a workspace's meanwhile: the take goes there, as below.
      } finally {
        server.hubBoards.endTake(user);
      }
    }
    // One take at a time, and at most 60 an hour.
    if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
    if (!counted && library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
    // A sleeping workspace is woken, and the take waits for it.
    await server.sleep.awake(user, 'take');
    if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
    if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    if (found.idea && !checked) {
      // One judgment of a take at a time per account, so that a burst of one account never fills the
      // workers' queue for everyone else.
      if (ideaTakesJudged.has(user)) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
      ideaTakesJudged.add(user);
      let refused: Response | null;
      try {
        refused = await checkIdea();
      } finally {
        ideaTakesJudged.delete(user);
      }
      if (refused) return refused;
      if (server.takes.waiting(user).length > 0) return apiError(c, 409, 'take_pending', 'a take of this account is still on its way to the workspace; wait for its answer');
      if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    // The text the person said yes to goes with the take; with their no, none does.
    const sent: PlaybookSend = delivery?.kind === 'shown' && delivery.yes ? { playbook: { text: delivery.text, sha256: delivery.sha256 } } : {};
    let projectThere = false;
    if (project && (found.entry || found.idea)) {
      // The project first: the person's own yes to a request of theirs, carried out at once; for an
      // idea, the gallery's project as the hub lists it, never anything of the tile's files.
      const origin = found.entry
        ? { entry: id, version, title, by: found.entry.ownerName.slice(0, 120), user: found.entry.user }
        : { entry: id, version, title, by: galleryName(galleries.store.setting(found.idea!.gallery), ctx.config.appName), user: null };
      const asked = server.projects.takeRequest(user, project, origin);
      if (!asked.ok) return apiError(c, asked.status, asked.code, asked.message);
      if (asked.kind === 'requested') {
        const take = randomUUID();
        const waiting: ProjectTake = {
          user,
          take,
          entry: id,
          version,
          lang,
          title,
          name: body.as ?? name,
          files: toWrite,
          place: body.place ?? true,
          project: { name: project.name, lockSha256: project.lockSha256 },
          playbook: sent,
          ...(delivery ? { delivery } : {}),
          timer: setTimeout(() => {
            // Nothing is taken; a project that is done later is taken away then (projects.ts, done).
            if (projectTakes.get(asked.id) !== waiting) return;
            projectTakes.delete(asked.id);
            server.takes.drop(take);
            failTake(waiting, say('library.take.project_timeout', { name: project.name, n: PROJECT_TAKE_WAIT_MS / 60_000 }));
          }, PROJECT_TAKE_WAIT_MS),
        };
        waiting.timer.unref();
        projectTakes.set(asked.id, waiting);
        server.takes.add(take, { user, entry: id, version, lang, ...(delivery ? { playbook: delivery } : {}) });
        if (!counted) library.noteTake(user);
        const answer: TakeResponse = { trigger: take, project: 'installing' };
        return c.json(answer, 202);
      }
      projectThere = true;
    }
    const trigger = server.triggers.send(user, {
      type: 'library-take',
      entry: id,
      version,
      title,
      name: body.as ?? name,
      // The names whose data the hub still keeps: a copy never gets someone's old data.
      avoid: ctx.store.widgetsWithData(user),
      files: toWrite,
      place: body.place ?? true,
      ...(project ? { project: { name: project.name, lockSha256: project.lockSha256 } } : {}),
      ...sent,
    });
    if (!trigger) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    server.takes.add(trigger.id, { user, entry: id, version, lang, ...(delivery ? { playbook: delivery } : {}) });
    if (!counted) library.noteTake(user);
    const answer: TakeResponse = { trigger: trigger.id, ...(projectThere ? { project: 'there' as const } : {}) };
    return c.json(answer, 202);
  });

  /** Takes that wait for their project's packages, by the id of the request that sets them up. */
  const projectTakes = new Map<string, ProjectTake>();

  /** A take that ended before its trigger was sent: the page hears it under the id it waits for. */
  const failTake = (waiting: ProjectTake, sentence: ReturnType<typeof say>) => {
    const outcome: TriggerOutcome = {
      id: waiting.take,
      type: waiting.update ? 'library-update' : 'library-take',
      ok: false,
      message: sentence.text,
      entry: waiting.entry,
      ...(waiting.update ? { widget: waiting.update.widget } : {}),
      ...(sentence.said ? { messageSaid: sentence.said } : {}),
    };
    ctx.bus.publish(waiting.user, { event: 'trigger', data: outcome });
  };

  server.projects.onDone((user, request, ok, message) => {
    const waiting = projectTakes.get(request);
    if (!waiting || waiting.user !== user) return { waited: false };
    projectTakes.delete(request);
    clearTimeout(waiting.timer);
    server.takes.drop(waiting.take);
    if (!ok) {
      failTake(waiting, say(waiting.update ? 'library.update.project_failed' : 'library.take.project_failed', { name: waiting.project.name, why: message ?? '' }));
      return { waited: true };
    }
    // The project is there: now the tile, naming it, so that the runner checks its own record for it.
    const update = waiting.update;
    const sent = update
      ? server.triggers.send(user, { type: 'library-update', widget: update.widget, entry: waiting.entry, version: waiting.version, base: update.base, files: waiting.files, project: waiting.project, ...waiting.playbook })
      : server.triggers.send(user, {
          type: 'library-take',
          entry: waiting.entry,
          version: waiting.version,
          title: waiting.title,
          name: waiting.name,
          avoid: ctx.store.widgetsWithData(user),
          files: waiting.files,
          place: waiting.place,
          project: waiting.project,
          ...(waiting.playbook.playbook ? { playbook: waiting.playbook.playbook } : {}),
        });
    if (!sent) {
      failTake(waiting, say(update ? 'library.update.project_offline' : 'library.take.project_offline', { name: waiting.project.name }));
      // Nobody waits for the project now: one the take made is taken away again.
      return { waited: false };
    }
    const made = !update || update.added ? { madeProject: waiting.project.name } : {};
    server.takes.add(sent.id, { user, entry: waiting.entry, version: waiting.version, lang: waiting.lang, alias: waiting.take, ...made, ...(update ? { update: true as const } : {}), ...(waiting.delivery ? { playbook: waiting.delivery } : {}) });
    return { waited: true };
  });

  // --- updating a taken tile -------------------------------------------------------------------

  /** The tile's record of its source and its title, from the owner's working board; null when it has none. */
  const tileRecord = async (user: string, widget: string): Promise<{ record: TakenRecord; title: string } | null> => {
    const manifest = (await ctx.boards.load(user, 'draft')).widgets[widget]?.manifest;
    const record = manifest ? recordOf(manifest) : null;
    return record && manifest ? { record, title: manifest.title } : null;
  };

  /** What an update to the newest version of a record's source writes, and what the dialog shows of it. */
  interface UpdateTarget {
    files: LibraryFile[];
    facts: TileFacts;
    /** The version it gets; null for a starter. */
    to: number | null;
    view: LibraryEntry;
    /** Its scripts are another's (an entry of someone else, an idea): the dialog shows those that come or change. */
    strangers: boolean;
    project: EntryProjectPart | null;
    idea: IdeaRecord | null;
    galleryProject: ProjectRecord | null;
    title: string;
  }

  /**
   * The newest version of the record's source, as everyone may see it now, with its files as an
   * update writes them; `gone` when the source is not there for the asker any more, `none` when it
   * has nothing newer.
   */
  const targetOf = (c: Context<Env>, user: string, record: TakenRecord): UpdateTarget | 'gone' | 'none' => {
    const found = resolve(record.id);
    if (!found) return 'gone';
    const lang = langOf(c, server);
    if (found.entry) {
      const entry = found.entry;
      if (entry.version <= record.version) return 'none';
      const files = withRecord(entry.files, { entry: entry.id, version: entry.version, by: entry.ownerName });
      if (!files) return 'gone';
      return { files, facts: tileFacts(files), to: entry.version, view: entryView(entry, user), strangers: entry.user !== user, project: entry.project, idea: null, galleryProject: null, title: entry.title };
    }
    if (found.idea) {
      const idea = found.idea;
      if (idea.version <= record.version) return 'none';
      const galleryProject = idea.project ? galleries.store.project(idea.gallery, idea.project) : null;
      if (idea.project && !galleryProject) return 'gone';
      const files = withRecord(idea.files, ideaFrom(idea, galleryProject));
      if (!files || !idea.card) return 'gone';
      const view = ideaView(idea, lang, galleries.store.taken(idea.gallery, idea.name), galleries.store.setting(idea.gallery), galleryProject);
      return { files, facts: tileFacts(files), to: idea.version, view, strangers: true, project: galleryProject ? galleryProjectOf(galleryProject, lang) : null, idea, galleryProject, title: cardTextIn(idea.card, lang).title };
    }
    const starter = found.starter;
    const tongue = record.lang ?? lang;
    if (starterHash(server, starter, tongue) === record.hash) return 'none';
    const taken = library.gallery.take(starter, tongue, zoneOrNull(server.accounts.timezone(user)));
    const files = withRecord(taken.files, { entry: starter.id, version: starter.version, by: ctx.config.appName, lang: tongue });
    if (!files) return 'gone';
    return { files, facts: tileFacts(files), to: null, view: starterView(starter, lang, library.starterTaken(starter.name), ctx.config.appName), strangers: false, project: null, idea: null, galleryProject: null, title: starter.text[tongue].title };
  };

  /** The tile, its record and the newest version of its source; or the answer that refuses the update. */
  const updatable = async (c: Context<Env>, user: string, widget: string): Promise<{ title: string; record: TakenRecord; target: UpdateTarget } | Response> => {
    // A board on the hub has no runner to write it: its tiles are taken anew.
    if (isHubNativeBoard(server, user)) return apiError(c, 409, 'needs_workspace', 'an update of a tile is made in a workspace; this board lives on the hub');
    const tile = await tileRecord(user, widget);
    if (!tile) return apiError(c, 404, 'no_source', 'this tile has no record of where it was taken from, so it cannot be updated');
    const target = targetOf(c, user, tile.record);
    if (target === 'gone') return apiError(c, 410, 'source_gone', 'what this tile was taken from is not in the gallery any more');
    if (target === 'none') return apiError(c, 409, 'nothing_newer', 'this tile has the newest version of what it was taken from');
    return { title: tile.title, record: tile.record, target };
  };

  /** What a project of the update does in the workspace: nothing, sets it up, or changes it; or the answer that refuses it. */
  const projectChange = (c: Context<Env>, user: string, part: EntryProjectPart | null): TileUpdate['project'] | Response => {
    if (!part) return null;
    const standing = server.projects.standing(user, part.name);
    if (standing.kind === 'packages' && standing.part.lockSha256 === part.lockSha256 && [...new Set(standing.part.hosts)].sort().join(' ') === [...new Set(part.hosts)].sort().join(' ')) return null;
    if (standing.kind === 'repository') return apiError(c, 409, 'project_in_the_way', `your workspace has a project named ${part.name} from a repository; this version of the tile sets up one of that name from packages`);
    if (!isProtected(server, user)) return apiError(c, 409, 'not_protected', 'this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first');
    return { change: standing.kind === 'none' ? 'added' : 'changed', view: entryProjectView(part) };
  };

  /**
   * What the update does to the tile's instructions for the assistant: only an idea of the product's
   * gallery delivers them, and only the gallery's own (with their record) are changed or taken out;
   * the builder's own for a tile of any other source stay as they are. Compared with the text in
   * force, or the one kept while they are off. While a switch of them is under way, the update waits.
   */
  const playbookPlan = async (c: Context<Env>, user: string, widget: string, target: UpdateTarget, projectChanges: boolean): Promise<PlaybookPlan | Response> => {
    const after = ideaPlaybook(target.idea);
    const record = server.playbooks.taken(user, widget);
    const none: PlaybookPlan = { view: null, asked: null, removes: false, quiet: null };
    if (!after && !record) return none;
    if (server.playbooks.switching(user, widget)) return apiError(c, 409, 'playbook_busy', 'a switch of this tile\'s instructions for the assistant is on its way to your workspace; wait for it');
    const file = (await server.snapshots.get(user, 'draft'))?.snapshot.playbooks[widget] ?? null;
    const off = server.playbooks.off(user, widget);
    const before = off ?? (file ? { text: file.text, sha256: file.sha256 } : null);
    const editedByBuilder = before !== null && before.sha256 !== record?.sha256;
    const change = after && !before ? 'added' : !after && before ? 'removed' : after && before && after.sha256 !== before.sha256 ? 'changed' : null;
    // The text stays, but the commands it names change with the project: asked again, while it is followed.
    const reask = change === null && after !== null && projectChanges && !off;
    const asked = change === 'added' || change === 'changed' || reask;
    const view: TileUpdatePlaybook | null =
      change !== null || reask ? { change, before: before?.text ?? null, after: after?.text ?? null, editedByBuilder, reask, asked, sha: after?.sha256 ?? null, base: file?.sha256 ?? null } : null;
    if (asked) return { view, asked: { entry: target.idea!.id, version: target.to!, text: after!.text, sha256: after!.sha256 }, removes: false, quiet: null };
    // The idea has none any more: the gallery's text goes with the update; one the builder changed stays as the person's own.
    if (change === 'removed') return { view, asked: null, removes: !editedByBuilder, quiet: { kind: 'removed', own: editedByBuilder } };
    // The same text with the new version; or a record whose file the builder took out, which goes.
    if (after && record) return { ...none, quiet: { kind: 'same', version: target.to! } };
    return record ? { ...none, quiet: { kind: 'removed', own: false } } : none;
  };

  /** The runner's facts of the tile as it is now; or the answer that says why there are none. */
  const tileNow = async (c: Context<Env>, user: string, widget: string, entry: string): Promise<TileFacts | Response> => {
    const offline = () => apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    await server.sleep.awake(user, 'take');
    const sent = server.triggers.send(user, { type: 'library-update-check', widget, entry });
    const settled = sent ? server.triggers.settled(user, sent.id) : null;
    if (!settled) return offline();
    const answer = await settled;
    if (answer.timedOut) return offline();
    if (!answer.outcome.ok || !answer.tile) {
      return c.json({ error: { code: 'refused', message: answer.outcome.message, ...(answer.outcome.messageSaid ? { messageSaid: answer.outcome.messageSaid } : {}) } }, 422);
    }
    return answer.tile;
  };

  // Before the yes: what the update changes, from the tile as it is now to the newest version.
  app.get('/api/library/updates/:widget', async (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "an update is the person's, on the page");
    const user = c.get('user');
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const found = await updatable(c, user, widget);
    if (found instanceof Response) return found;
    const { title, record, target } = found;
    const project = projectChange(c, user, target.project);
    if (project instanceof Response) return project;
    const playbook = await playbookPlan(c, user, widget, target, project !== null);
    if (playbook instanceof Response) return playbook;
    const now = await tileNow(c, user, widget, record.id);
    if (now instanceof Response) return now;
    const { touched, ...changes } = changesOf(now, target.facts);
    const answer: TileUpdate = {
      widget,
      title,
      kind: record.kind,
      from: record.kind === 'starter' ? null : record.version,
      to: target.to,
      source: target.view,
      ...changes,
      // Another's script is read before the yes, as at a take.
      scriptFiles: target.strangers ? target.files.filter((f) => touched.includes(f.path)) : [],
      project,
      edited: now.hash !== record.hash,
      hash: target.facts.hash,
      base: now.hash,
      playbook: playbook.view,
    };
    return c.json(answer);
  });

  // The yes: the update is judged as a take is, and the runner replaces the tile's taken files.
  app.post('/api/library/updates/:widget', limit(4 * 1024), async (c) => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "an update is the person's, on the page");
    const user = c.get('user');
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const body = await readBody(c, updateSchema);
    if (body instanceof Response) return body;
    const found = await updatable(c, user, widget);
    if (found instanceof Response) return found;
    const { record, target } = found;
    const lang = langOf(c, server);
    // Exactly the version the dialog showed, or nothing: it shows the newest one again.
    if (target.facts.hash !== body.hash) return apiError(c, 409, 'changed', 'what this tile was taken from changed since the update was shown; show it again');
    const shown = Object.keys(target.facts.scripts).length > 0 && target.strangers;
    if (shown && body.script !== 'seen') return apiError(c, 409, 'script_not_seen', 'this version brings a script by someone else; show it, and update with "script": "seen"');
    const project = projectChange(c, user, target.project);
    if (project instanceof Response) return project;
    if (project && body.project !== project.view.digest) return apiError(c, 409, 'changed', 'the project this version sets up is not the one shown; show the update again');
    // Its instructions for the assistant: the person's yes to the text shown, or no, which takes the
    // update and keeps them off; and the file in force as the dialog showed it.
    const plan = await playbookPlan(c, user, widget, target, project !== null);
    if (plan instanceof Response) return plan;
    if ((plan.asked && body.playbook === undefined) || (plan.view && body.playbookBase === undefined)) {
      return apiError(c, 409, 'playbook_not_seen', 'this update changes the instructions for the assistant; show them, and update with "playbook": their SHA-256 for the person\'s yes, or "no", and "playbookBase"');
    }
    if (plan.asked && body.playbook !== 'no' && body.playbook !== plan.asked.sha256) return apiError(c, 409, 'changed', 'the instructions for the assistant are not the ones shown; show the update again');
    const yes = body.playbook !== 'no';
    const delivery: PlaybookDelivery | null = plan.asked ? { kind: 'shown', ...plan.asked, yes } : plan.quiet;
    const sent: PlaybookSend =
      plan.asked || plan.removes ? { playbook: plan.asked && yes ? { text: plan.asked.text, sha256: plan.asked.sha256 } : null, playbookBase: body.playbookBase ?? null } : {};
    // A take's limits: one at a time, at most 60 an hour.
    const pending = () => apiError(c, 409, 'take_pending', 'a take or an update of this account is still on its way to the workspace; wait for its answer');
    if (server.takes.waiting(user).length > 0) return pending();
    if (library.takesSince(user, HOUR_MS) >= LIBRARY_LIMITS.takesPerHour) return apiError(c, 429, 'too_many_takes', `at most ${LIBRARY_LIMITS.takesPerHour} takes an hour`);
    await server.sleep.awake(user, 'take');
    if (server.takes.waiting(user).length > 0) return pending();
    if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    if (target.idea) {
      if (ideaTakesJudged.has(user)) return pending();
      ideaTakesJudged.add(user);
      let refused: Response | null;
      try {
        refused = await judgeIdea(c, user, target.idea, target.galleryProject);
      } finally {
        ideaTakesJudged.delete(user);
      }
      if (refused) return refused;
      if (server.takes.waiting(user).length > 0) return pending();
      if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const files = takenFiles(target.files);
    const version = target.to ?? record.version;
    const part = target.project;
    if (project && part) {
      // The project first, as at a take: the person's own yes, carried out at once; the tile follows.
      const origin = target.idea
        ? { entry: record.id, version, title: target.title, by: galleryName(galleries.store.setting(target.idea.gallery), ctx.config.appName), user: null }
        : { entry: record.id, version, title: target.title, by: target.view.by.name.slice(0, 120), user: library.entry(record.id)?.user ?? null };
      const asked = server.projects.takeRequest(user, part, origin, { update: project.change === 'changed' });
      if (!asked.ok) return apiError(c, asked.status, asked.code, asked.message);
      if (asked.kind === 'requested') {
        const take = randomUUID();
        const waiting: ProjectTake = {
          user,
          take,
          entry: record.id,
          version,
          lang,
          title: target.title,
          name: widget,
          files,
          place: false,
          project: { name: part.name, lockSha256: part.lockSha256 },
          update: { widget, base: body.base, added: project.change === 'added' },
          playbook: sent,
          ...(delivery ? { delivery } : {}),
          timer: setTimeout(() => {
            if (projectTakes.get(asked.id) !== waiting) return;
            projectTakes.delete(asked.id);
            server.takes.drop(take);
            failTake(waiting, say('library.update.project_timeout', { name: part.name, n: PROJECT_TAKE_WAIT_MS / 60_000 }));
          }, PROJECT_TAKE_WAIT_MS),
        };
        waiting.timer.unref();
        projectTakes.set(asked.id, waiting);
        server.takes.add(take, { user, entry: record.id, version, lang, update: true, ...(delivery ? { playbook: delivery } : {}) });
        library.noteTake(user);
        const answer: TakeResponse = { trigger: take, project: 'installing' };
        return c.json(answer, 202);
      }
    }
    const trigger = server.triggers.send(user, {
      type: 'library-update',
      widget,
      entry: record.id,
      version,
      base: body.base,
      files,
      ...(part ? { project: { name: part.name, lockSha256: part.lockSha256 } } : {}),
      ...sent,
    });
    if (!trigger) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    server.takes.add(trigger.id, { user, entry: record.id, version, lang, update: true, ...(delivery ? { playbook: delivery } : {}) });
    library.noteTake(user);
    const answer: TakeResponse = { trigger: trigger.id, ...(part ? { project: 'there' as const } : {}) };
    return c.json(answer, 202);
  });

  // --- sharing one's own entry with everyone -------------

  const contributionLimiter = new RateLimiter(CONTRIBUTIONS_PER_HOUR, 60 * 60_000, Date.now, 100_000);
  const proposals = server.proposals;
  /** The consent a person gives here: to propose through the hub's account at the gallery's host. */
  const consent = { version: GALLERY_PROPOSAL_CONSENT_VERSION, text: GALLERY_PROPOSAL_CONSENT_TEXT };

  /**
   * The idea's folder of the person's own entry, from what they typed, judged as a gallery's idea in
   * a worker: the folder, or the answer that refuses it. Counts against the hour's contributions.
   */
  /**
   * The project of packages the person's tile names, against what the hub has of the product's
   * gallery: `there` when the gallery has it at that lock with those hosts, else `new` or `changed`.
   * Null for a tile that names none; a refusal when the record has no such project of packages that
   * is ready, or it is not the one the entry was offered with.
   */
  const projectStanding = (user: string, entry: EntryRecord): GalleryStanding | null | { refused: string } => {
    if (!entry.project) return null;
    const standing = server.projects.standing(user, entry.project.name);
    if (standing.kind !== 'packages' || !standing.ready) return { refused: `this tile runs the project ${entry.project.name}, which is not a ready project of packages of your workspace now; only such a project can be shared with it` };
    const part = standing.part;
    // The folder is made of the record as the entry was offered with it, which the consent names; a record changed since is offered again first.
    if (part.lockSha256 !== entry.project.lockSha256 || part.package !== entry.project.package || part.purpose !== entry.project.purpose || [...new Set(part.hosts)].sort().join(' ') !== [...new Set(entry.project.hosts)].sort().join(' ')) {
      return { refused: `your workspace's project ${entry.project.name} changed since this tile was offered; offer the tile again, and share that version` };
    }
    const there = galleries.store.project(PRODUCT_GALLERY, part.name, false);
    const sameHosts = there !== null && [...new Set(there.card.hosts)].sort().join(' ') === [...new Set(part.hosts)].sort().join(' ');
    const kind: ContributionProject['kind'] = there && there.lockSha256 === lockSha256(part.lock) && sameHosts ? 'there' : there ? 'changed' : 'new';
    return { part, there, kind };
  };

  /**
   * The project as it goes with the tile: for `there` no files, else the folder projects/<name>/
   * made from the person's record as it is now (as an offer copies it; never from the tile's files),
   * at the gallery's version and one, with the purpose the person typed for it.
   */
  const proposedProject = (standing: GalleryStanding, purpose: { en: string; de: string | null }): ContributionProject => {
    const { part, there, kind } = standing;
    const lock = packageLock(part.lock);
    const packages = 'error' in lock ? [] : lock.packages;
    const main = packages.find((p) => packageKey(p.name) === packageKey(part.package));
    const base = { name: part.name, package: part.package, version: main?.version ?? '', packages: packages.length, hosts: [...part.hosts] };
    if (kind === 'there') return { ...base, kind, from: null, to: there!.version, files: [] };
    const to = (there?.version ?? 0) + 1;
    const files = projectFolderFiles({ version: to, package: main?.name ?? part.package, hosts: [...part.hosts], purpose }, part.lock);
    return { ...base, kind, from: there?.version ?? null, to, files };
  };

  /** The purpose typed for a project that goes along, as the gallery's check judges it; or the answer that refuses it. */
  const typedPurpose = (c: Context<Env>, typed: z.infer<typeof contributionSchema>['purpose']): { en: string; de: string | null } | Response => {
    const en = typed?.en?.trim() ?? '';
    const de = typed?.de?.trim() || null;
    if (!en) return apiError(c, 400, 'purpose_required', 'this tile\'s project goes with it: say in English what the project is for ("purpose": { "en" }), and in German when you can');
    for (const [field, text] of [['en', en], ['de', de]] as const) {
      const fault = text === null ? null : purposeProblem(text, field);
      if (fault) return c.json({ error: { code: 'invalid_purpose', message: fault }, field }, 400);
    }
    return { en, de };
  };

  const makeFolder = async (c: Context<Env>, schema: typeof contributionSchema | typeof proposalSchema): Promise<{ entry: EntryRecord; body: z.infer<typeof contributionSchema> & { hash?: string }; files: LibraryFile[]; project: ContributionProject | null; user: string } | Response> => {
    if (c.get('auth') !== 'session') return tokenNotAllowed(c, "sharing an entry with everyone is its owner's, on the page");
    const user = c.get('user');
    const id = c.req.param('id') ?? '';
    // Only from the person's own offer, which passed what an offer must pass.
    const entry = ENTRY_ID_PATTERN.test(id) ? library.entry(id) : null;
    if (!entry || entry.user !== user) return unknownEntry(c);
    if (entry.removedAt) return apiError(c, 409, 'entry_removed', 'an administrator removed this entry; it cannot be shared with everyone');
    const body = await readBody(c, schema);
    if (body instanceof Response) return body;
    // The consent's text for this tile names its project: the same version, its text with the project's sentence.
    const shownProject = entry.project ? entryProjectView(entry.project) : null;
    if (body.consent !== consent.version) {
      return c.json({ error: { code: 'consent_outdated', message: 'the consent text has changed; show the current one' }, consent: { version: consent.version, text: galleryConsentFor(consent.text, shownProject) } }, 409);
    }
    // The yes names the project as the consent named it.
    if (shownProject && body.project === undefined) {
      return apiError(c, 409, 'project_not_seen', 'this tile runs a project of packages; show the consent that names it, and send "project": the digest of the project shown');
    }
    if (shownProject && body.project !== shownProject.digest) {
      return c.json({ error: { code: 'changed', message: 'the project this tile runs is not the one the consent named; look at it again before it is shared' }, entry: { id: entry.id, version: entry.version } }, 409);
    }
    // The folder is made of the version the person saw, or not at all.
    if (body.entryVersion !== entry.version) {
      return c.json({ error: { code: 'changed', message: `the entry is at version ${entry.version} now; look at it again before it is shared` }, entry: { id: entry.id, version: entry.version } }, 409);
    }
    // The name as typed, or none; never a handle, an address or a link.
    const credit = (body.credit ?? '').trim() || null;
    const creditFault = credit === null ? null : creditProblem(credit);
    if (creditFault) return apiError(c, 400, 'invalid_credit', `${creditFault}`);
    if (!contributionLimiter.take(user)) return apiError(c, 429, 'rate_limited', `at most ${CONTRIBUTIONS_PER_HOUR} contributions an hour; wait a little`);
    // The entry's current version exactly as the library holds it, and idea.json from what the person typed.
    const read = readCopy(entry.files.filter((f) => f.path !== 'example.json'), [], entry.widget);
    const size = read.manifest?.size ?? { w: 4, h: 3 };
    const files = contributionFiles(entry.files, entry.exampleText, { name: body.name, version: body.version, credit, en: body.en, de: body.de ?? null, tags: body.tags ?? [] }, size);
    const standing = projectStanding(user, entry);
    if (standing && 'refused' in standing) return apiError(c, 409, 'not_shareable', standing.refused);
    // A purpose is judged, and written, only for a project that goes along.
    let purpose: { en: string; de: string | null } = { en: '', de: null };
    if (standing && standing.kind !== 'there') {
      const typed = typedPurpose(c, body.purpose);
      if (typed instanceof Response) return typed;
      purpose = typed;
    }
    const project = standing ? proposedProject(standing, purpose) : null;
    const input = ideaInputOf(body.name, files);
    if ('problems' in input) return c.json({ error: { code: 'not_shareable', message: 'the idea cannot be made as it is' }, problems: [], files }, 422);
    // The judgment of a gallery's idea, in a worker: a folder the gallery's check would fail is never
    // made; with the project's folder that goes with it, judged as a gallery's project.
    const verdict = await galleries.judgeFolder({ ...input.input, product: true, projects: project ? { [project.name]: 'ok' } : {} });
    const problems = [...verdict.problems];
    if (project && project.files.length > 0) {
      const projectInput = projectInputOf(project.name, project.files);
      if ('problems' in projectInput) return c.json({ error: { code: 'not_shareable', message: 'the project cannot be made as it is' }, problems, files, project }, 422);
      const judged = await galleries.judgeProjectFolder(projectInput.input);
      problems.push(...judged.problems.map((p) => ({ ...p, file: projectPath(project.name, p.file === '.' ? '' : p.file) })));
    }
    if (problems.length > 0) {
      return c.json({ error: { code: 'not_shareable', message: 'the idea would not pass the gallery\'s check as it is; the copy is changed and offered again, or the texts are changed' }, problems, files, project }, 422);
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    return { entry, body, files, project, user };
  };

  /** What a proposal keeps of the project: how it stood, and the files that go with it. */
  const storedProject = (project: ContributionProject | null, digest: string): StoredProject | null => {
    if (!project) return null;
    const there = project.kind === 'there' ? galleries.store.project(PRODUCT_GALLERY, project.name, false) : null;
    return { kind: project.kind, name: project.name, from: project.from, to: project.to, lockSha256: there?.lockSha256 ?? '', hosts: there ? [...there.card.hosts] : [], digest, files: project.files };
  };
  const hashedProject = (project: ContributionProject | null) => (project && project.files.length > 0 ? { name: project.name, files: project.files } : null);

  // --- proposing one's own entry to the gallery, on a hub with an account at its host -----------

  if (proposals) {
    // Before the folder is made: whether the tile's project goes with it, and the gallery's purpose of it.
    app.get('/api/library/:id/contribution', (c) => {
      if (c.get('auth') !== 'session') return tokenNotAllowed(c, "sharing an entry with everyone is its owner's, on the page");
      const user = c.get('user');
      const id = c.req.param('id');
      const entry = ENTRY_ID_PATTERN.test(id) ? library.entry(id) : null;
      if (!entry || entry.user !== user) return unknownEntry(c);
      const standing = projectStanding(user, entry);
      if (standing && 'refused' in standing) return apiError(c, 409, 'not_shareable', standing.refused);
      const answer: ContributionStanding = {
        project: standing ? { kind: standing.kind, name: standing.part.name, gallery: standing.there ? { en: standing.there.card.purpose.en, de: standing.there.card.purpose.de } : null } : null,
      };
      return c.json(answer);
    });

    app.post('/api/library/:id/contribution', limit(16 * 1024), async (c) => {
      const made = await makeFolder(c, contributionSchema);
      if (made instanceof Response) return made;
      const { body, files, project } = made;
      // The person proposes it next, naming what was made by its hash: nothing is recorded yet.
      return c.json({ name: body.name, files, project, hash: proposalHash(files, hashedProject(project)) } satisfies ContributionResponse, 201);
    });

    app.post('/api/library/:id/proposal', limit(16 * 1024), async (c) => {
      const made = await makeFolder(c, proposalSchema);
      if (made instanceof Response) return made;
      const { entry, body, files, project, user } = made;
      // Exactly the files the person saw, the project's with them, or nothing.
      const hash = proposalHash(files, hashedProject(project));
      if (body.hash !== hash) return apiError(c, 409, 'changed', 'the idea\'s files are not the ones you saw; make the folder again and look at it before you propose it');
      const title = JSON.parse(files.find((f) => f.path === 'idea.json')?.content ?? '{}')?.en?.title ?? body.en.title;
      const result = proposals.propose({ user, actor: c.get('actor') || user, entry: { id: entry.id, version: entry.version }, name: body.name, version: body.version, title: String(title), files, project: storedProject(project, entry.project ? projectYes(entry.project) : ''), hash, consent: body.consent });
      if (!result.ok) {
        if (result.code === 'sending') return apiError(c, 409, 'proposal_sending', 'the administrator is sending this entry\'s proposal right now; propose again once it is sent');
        if (result.code === 'name') return c.json({ error: { code: 'name_fixed', message: `the gallery took this entry as ${result.card!.name}; a new version keeps that name` }, card: result.card }, 409);
        if (result.code === 'version') return c.json({ error: { code: 'version', message: `a proposal of this entry is version ${result.card?.version ?? 1} of its idea now` }, card: result.card }, 409);
        if (result.code === 'account_full') return apiError(c, 429, 'too_many_proposals', `at most ${PROPOSAL_LIMITS.waitingPerAccount} proposals of an account wait at once; take one back, or wait until the administrator answers`);
        return apiError(c, 429, 'proposals_full', `at most ${PROPOSAL_LIMITS.waitingOnHub} proposals wait on this server at once; try again later`);
      }
      return c.json({ proposal: result.proposal }, 201);
    });

    // The person takes back what waits; once sent it is the gallery's.
    app.delete('/api/library/:id/proposal', (c) => {
      if (c.get('auth') !== 'session') return tokenNotAllowed(c, "a proposal is its owner's, on the page");
      const user = c.get('user');
      const id = c.req.param('id');
      const entry = ENTRY_ID_PATTERN.test(id) ? library.entry(id) : null;
      if (!entry || entry.user !== user) return unknownEntry(c);
      const gone = proposals.withdraw(user, entry.id);
      if (gone === 'none') return apiError(c, 404, 'no_proposal', 'this entry has no proposal that waits');
      if (gone === 'not_waiting') return apiError(c, 409, 'not_waiting', 'the administrator is sending it, or sent it: it can no longer be taken back here');
      return c.body(null, 204);
    });
  }

  server.takes.onAnswered((user, rawOutcome, wait) => {
    // The page waits under the id the take answered first, when it set up its project before.
    const outcome: TriggerOutcome = wait?.alias ? { ...rawOutcome, id: wait.alias } : rawOutcome;
    // A take that made its project and then did not write the tile takes the project away again.
    if (!outcome.ok && wait?.madeProject) server.projects.remove(user, wait.madeProject);
    // The hub's record of whose page the copy is, at once, in the same
    // turn as the take stops waiting, so that the switch never finds neither (originPending).
    if (outcome.ok && outcome.widget && wait && !wait.update) noteTake(ctx, user, outcome.widget, wait.entry);
    // What came of the tile's instructions for the assistant, recorded in the same turn: the person's no keeps them off.
    if (outcome.ok && outcome.widget && wait?.playbook && WIDGET_NAME_PATTERN.test(outcome.widget)) server.playbooks.delivered(user, outcome.widget, wait.playbook);
    void (async () => {
      try {
      // An update leaves the tile's data as it is: a source's example is never written over it.
      if (outcome.ok && outcome.widget && wait && !wait.update && WIDGET_NAME_PATTERN.test(outcome.widget)) {
        // The example becomes the copy's first data, only where nothing is stored yet. It is
        // read now: an entry's of the version taken, which is gone when its owner offered
        // another one meanwhile; a starter's in the taker's language and time zone.
        let example: unknown = null;
        if (STARTER_ID_PATTERN.test(wait.entry)) {
          const starter = library.gallery.get(wait.entry);
          if (starter && starter.version === wait.version) example = library.gallery.example(starter, wait.lang, zoneOrNull(server.accounts.timezone(user)));
        } else if (GALLERY_IDEA_ID_PATTERN.test(wait.entry)) {
          const idea = galleries.store.idea(wait.entry);
          if (idea && idea.version === wait.version) example = parsedExample(idea.files.find((f) => f.path === 'example.json')?.content ?? 'null');
        } else {
          const entry = library.entry(wait.entry);
          if (entry && entry.version === wait.version) example = parsedExample(entry.exampleText);
        }
        if (example !== null && example !== undefined) {
          try {
            const result = ctx.store.write(user, outcome.widget, JSON.stringify(example), { allowed: () => true, base: null });
            if (result.ok) await dataChanged(ctx, user, outcome.widget, example, result.updatedAt, null);
          } catch (error) {
            console.error(`library.take-data ${user}: ${(error as Error).name}`);
          }
        }
        noteTaken(server, wait.entry, user);
      }
      } catch (error) {
        // The hub is closing, or the account went meanwhile: the take is done, its count and data are not.
        console.error(`library.take-answer ${user}: ${(error as Error).name}`);
      }
      ctx.bus.publish(user, { event: 'trigger', data: outcome });
    })();
  });

  // --- the runner's upload of prepared copies -------------------------------------------

  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : tokenNotAllowed(c, "this path is the runner's own upload, with the workspace token");

  app.get('/api/workspace/offers', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    return c.json({ offers: library.listPrepared(c.get('user')) });
  });

  app.put('/api/workspace/offers/:widget', limit(2 * 1024 * 1024), async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const user = c.get('user');
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const body = await readBody(c, uploadSchema);
    if (body instanceof Response) return body;
    const seen = new Set<string>();
    let total = 0;
    for (const file of body.files) {
      if (!ENTRY_FILE_PATTERN.test(file.path) || seen.has(file.path)) {
        return apiError(c, 400, 'invalid_path', `"${file.path.slice(0, 80)}" may not be in an offer: allowed are index.html, widget.json, example.json, refresh.*, connect.*, job.* and playbook.md, each once`);
      }
      seen.add(file.path);
      const size = bytes(file.content);
      if (size > LIBRARY_LIMITS.fileBytes) return apiError(c, 413, 'too_large', `${file.path} is larger than 256 KB`);
      total += size;
    }
    if (total > LIBRARY_LIMITS.copyBytes) return apiError(c, 413, 'too_large', 'the files of an offer are at most 512 KB together');
    if (!library.prepared(user, widget) && library.countPrepared(user) >= LIBRARY_LIMITS.preparedPerAccount) {
      return apiError(c, 409, 'too_many_prepared', `the hub keeps at most ${LIBRARY_LIMITS.preparedPerAccount} prepared copies of an account`);
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const changed = library.putPrepared(user, widget, { commit: body.commit, files: body.files, problems: runnerProblemsOf(body.problems ?? []), hash: body.hash });
    if (changed) {
      ctx.bus.publish(user, { event: 'offers', data: { widget } });
      // A new copy is a notice: the person hears that it is ready.
      noticesChanged(ctx.bus, user);
    }
    return c.json({ ok: true });
  });

  app.delete('/api/workspace/offers/:widget', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    if (library.deletePrepared(c.get('user'), widget)) {
      ctx.bus.publish(c.get('user'), { event: 'offers', data: { widget } });
      noticesChanged(ctx.bus, c.get('user'));
    }
    return c.json({ ok: true });
  });

  // --- the builder's offer cards (`bin/board offer`) -----------------------------------

  app.post('/api/workspace/runs/:run/offers', limit(16 * 1024), async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || run?.mode !== 'builder') return tokenNotAllowed(c, 'offer cards come from a builder run, with its run token');
    // A run token reaches its own run only.
    if (c.req.param('run') !== run.id) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const body = await readBody(c, cardsSchema);
    if (body instanceof Response) return body;
    const cards: OfferCard[] = [];
    for (const offer of body.offers) {
      if (!isLibraryId(offer.entry) || !resolve(offer.entry)) return apiError(c, 404, 'unknown_entry', `there is no entry "${offer.entry.slice(0, 60)}" in the library`);
      if (cards.some((card) => card.entry === offer.entry)) return apiError(c, 400, 'invalid_body', `${offer.entry} is offered twice`);
      // Text, one line, cut at 300 characters: the page shows it as text, never as markup.
      const sentence = offer.sentence.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, LIBRARY_LIMITS.offerSentence);
      if (!sentence) return apiError(c, 400, 'invalid_body', 'each offer needs one sentence on how well it fits');
      cards.push({ entry: offer.entry, sentence });
    }
    const result = server.chat.offer(c.get('user'), run.id, cards);
    if (result === 'not_found') return apiError(c, 404, 'unknown_run', 'there is no such run');
    if (result === 'ended') return apiError(c, 409, 'run_ended', 'this run is already over');
    return c.json({ ok: true, offers: cards });
  });
}
