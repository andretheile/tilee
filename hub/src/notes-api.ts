// What the person's assistants know: their notes, read and corrected by the person on their board, and
// the person's own words on how an assistant should be.
//
// For the person (a session only, never a token, a run, a connector or an app):
//   POST /api/notes/list          { set }: the pages of one set of notes, their links, and what only the
//                                 person can decide about them; `set` is the key of the tile or folder
//                                 whose chat it belongs to, null the board's
//   POST /api/notes/page          { set, path }: one page
//   POST /api/notes/change        { set, change }: another text, something deleted, or an answer to a
//                                 suggestion of the assistant's
//   POST /api/notes/tile          puts the tile that shows all this on the board; it holds nothing of it
//   GET  /api/notes/wishes        how each assistant should be, in the person's words
//   PUT  /api/notes/wish          { set, text }: another one; an empty text takes it away
//   GET  /api/notes/shown         { shown, known }: whom the person shows notes to, and whom else they know
//   POST /api/notes/show          { set, path, sha, person, facts, beside? }: `person` sees exactly these
//                                 facts of the page, in the words of the file whose hash is `sha`; with
//                                 `beside` these too, and what they see of it already stays in its words,
//                                 but for the page's title, kind and first words with `head`
//   POST /api/notes/unshow        { person, entry }: they see that fact or page no more; null is everything
// For the runner (the workspace token):
//   POST /api/workspace/notes-answers/:id   { outline }, { page, was?, now? }, { pages } or { error, page? }
//
// - The notes are files of the workspace (runner/src/notes.ts). The hub asks for them when the person
//   looks, passes the answer on and keeps nothing: no text and no file name goes into its database, a
//   log or an address, which is why a page is named in the body.
// - `mayRead` is the one place that decides whose notes somebody sees here. Every answer passes it.
// - What somebody else may see is a copy of single notes, kept and decided in entry-shares.ts. It is made
//   here: when the person presses for it, of the words they had before them, and when they change such a
//   note themselves. Nothing that an assistant writes, and nothing a run may call, makes one. After each
//   run the workspace is asked whether what is shown is still there; what it changed waits for the person.
// - A note's mark names the run that wrote it by its first characters. Whose conversation that was is
//   looked up here, among the account's own runs only, so that the page can open the answer.
// - A wish is the person's text, and only their session writes it. An assistant gets it before its
//   prompt, quoted (chat.ts, wishLine).

import type { DatabaseSync } from 'node:sqlite';
import { PERSON_ADDRESS_MAX, TILE_ADDRESS_MAX } from '@tilee/rules/addresses';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { idOf } from './account-ids.ts';
import { authEnded, type Env } from './auth.ts';
import { MESSAGES_SHOWN } from './chat.ts';
import { workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { isHubNativeBoard } from './hub-board.ts';
import { ENTRIES_PER_PERSON, PEOPLE_PER_OWNER } from './entry-shares.ts';
import { apiError, bodyMax, readBody, workspaceOffline } from './http.ts';
import { RateLimiter } from './limiter.ts';
import {
  folderByKey, hasPinnedWidget, WIDGET_NAME_PATTERN, WISH_MAX,
  type AssistantWish, type AssistantWishesResponse, type MemoryTileResponse, type NotePageResponse, type NotePageShown, type NoteReader, type NoteReadersResponse, type NoteRun, type NotesListResponse, type NotesOutline, type ShownNotesResponse,
} from './shared/types.ts';
import { RunnerAnswers } from './runner-answers.ts';
import type { DirectTrigger } from './triggers.ts';
import { tileIn } from '@tilee/rules/note-tiles';
import { CHECK_REASONS, FACT_ID, farIn, isNotePath, NOTE_LEFT, NOTE_LIMITS, NOTE_PATH_MAX, NOTE_REFUSALS, PAGE_ID, PAGE_KINDS, type PageEntries } from '@tilee/rules/note-pages';
import { codePoints, CONTROL_OR_BIDI } from '@tilee/rules/text';

const ANSWER_ID = /^[0-9a-f-]{36}$/;
const ANSWER_MAX_BYTES = 4 * 1024 * 1024;
const WAIT_MS = 20_000;
/** Wishes of one account: more than a board has assistants. */
export const WISHES_MAX = 200;

/** A set of notes: the key of the tile or folder whose chat it belongs to; null is the board's. */
type SetKey = string | null;

/**
 * Whether somebody gets a set of notes as it is in its workspace: its owner alone. Of what others are
 * shown they get a copy, which entry-shares.ts decides about; nobody but the owner gets anything here.
 */
function mayRead(reader: { user: string }, entry: { owner: string; set: SetKey }): boolean {
  return reader.user === entry.owner;
}

/** At most `max` characters, counted as the notes' own rules cut them: one outside the BMP, such as an emoji, is one. */
const line = (max: number) => z.string().refine((text) => text.length <= max || (text.length <= 2 * max && codePoints(text) <= max), { error: 'too long' });
const count = z.number().int().min(0).max(1_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const pathSchema = z.string().refine(isNotePath, { error: 'not a file of the notes' });
const linkSchema = { to: line(160), page: line(NOTE_PATH_MAX).nullable(), why: line(NOTE_LIMITS.why), needs: z.boolean() };
const entrySchema = {
  path: line(NOTE_PATH_MAX),
  page: z.boolean(),
  id: line(40).nullable(),
  title: line(NOTE_PATH_MAX),
  kind: z.enum(PAGE_KINDS),
  about: line(NOTE_LIMITS.about),
  others: count,
  newest: day,
};
const checkedSchema = z.strictObject({
  path: line(NOTE_PATH_MAX),
  title: line(NOTE_PATH_MAX),
  kind: z.enum(PAGE_KINDS),
  sha,
  fact: z.strictObject({ id: line(40).nullable(), text: line(NOTE_LIMITS.fileBytes), date: day, source: line(400).nullable() }).nullable(),
});
const checksSchema = z.strictObject({
  items: z.array(z.strictObject({ why: z.enum(CHECK_REASONS), id: line(40).nullable(), notes: z.array(checkedSchema).min(1).max(2), says: line(NOTE_LIMITS.says) })).max(NOTE_LIMITS.checks),
  more: count,
  noOffer: z.boolean(),
});
const outlineSchema = z.strictObject({
  entries: z.array(z.strictObject({ ...entrySchema, facts: count, links: z.array(z.strictObject({ fact: line(40).nullable(), ...linkSchema })).max(100), tiles: z.array(z.strictObject({ tile: line(TILE_ADDRESS_MAX), facts: count })).max(100).optional() })).max(NOTE_LIMITS.files),
  left: z.array(z.strictObject({ path: line(2000), why: z.enum(NOTE_LEFT) })).max(1000),
  more: count,
  sets: z.array(z.strictObject({ key: z.string().regex(WIDGET_NAME_PATTERN), files: count })).max(1000).nullable(),
  check: checksSchema.optional(),
});
const factSchema = z.strictObject({
  id: line(40).nullable(),
  date: day,
  text: line(NOTE_LIMITS.fileBytes),
  links: z.array(z.strictObject({ ...linkSchema, title: line(NOTE_PATH_MAX).nullable() })).max(NOTE_LIMITS.links),
  source: line(400).nullable(),
  run: line(64).nullable(),
  other: z.boolean(),
  confirmed: z.literal(true).optional(),
  sha,
});
const pageSchema = z.strictObject({
  ...entrySchema,
  sha,
  text: line(NOTE_LIMITS.fileBytes),
  parts: z.array(z.union([z.strictObject({ fact: factSchema }), z.strictObject({ text: line(NOTE_LIMITS.fileBytes) })])).max(NOTE_LIMITS.fileBytes),
  from: z.array(z.strictObject({ page: line(NOTE_PATH_MAX), title: line(NOTE_PATH_MAX), why: line(NOTE_LIMITS.why), needs: z.boolean() })).max(NOTE_LIMITS.files * NOTE_LIMITS.links),
});
/** Pages as somebody else could be shown them. */
const entriesSchema = z
  .array(
    z.strictObject({
      path: line(NOTE_PATH_MAX),
      sha,
      id: z.string().regex(PAGE_ID),
      head: z.strictObject({ title: line(NOTE_PATH_MAX), kind: z.enum(PAGE_KINDS), about: line(NOTE_LIMITS.about) }),
      facts: z.array(
        z.strictObject({
          id: z.string().regex(FACT_ID),
          page: z.string().regex(PAGE_ID),
          date: day,
          text: line(NOTE_LIMITS.fileBytes),
          links: z.array(z.strictObject({ to: z.string().regex(PAGE_ID), why: line(NOTE_LIMITS.why), needs: z.boolean() })).max(NOTE_LIMITS.links),
          linksSha: sha,
        }),
      ),
    }),
  )
  .max(NOTE_LIMITS.files);
const errorSchema = z.strictObject({ code: z.enum(NOTE_REFUSALS), message: line(200) });
const outlineAnswer = z.strictObject({ outline: outlineSchema });
const pageAnswer = z.strictObject({ page: pageSchema.nullable() });
const changedAnswer = z.strictObject({ page: pageSchema.nullable(), was: entriesSchema.optional(), now: entriesSchema.optional() });
const entriesAnswer = z.strictObject({ pages: entriesSchema });
const refusedAnswer = z.strictObject({ error: errorSchema, page: pageSchema.optional() });

const setSchema = z.string({ error: 'set is the key of a tile or folder, or null for the board' }).regex(WIDGET_NAME_PATTERN, { error: 'set is the key of a tile or folder, or null for the board' }).nullable();
const listBody = z.strictObject({ set: setSchema }, { error: 'expected { "set" }' });
const pageBody = z.strictObject({ set: setSchema, path: pathSchema }, { error: 'expected { "set", "path" }' });
const factRef = z.strictObject({ id: line(40).nullable(), sha });
const changeBody = z.strictObject(
  {
    set: setSchema,
    change: z.discriminatedUnion('do', [
      z.strictObject({ do: z.literal('change'), path: pathSchema, fact: factRef, text: z.string().min(1).max(4 * NOTE_LIMITS.fact) }),
      z.strictObject({ do: z.literal('drop'), path: pathSchema, fact: factRef }),
      z.strictObject({ do: z.literal('text'), path: pathSchema, sha: sha.nullable(), text: line(NOTE_LIMITS.fileBytes) }),
      z.strictObject({ do: z.literal('delete'), path: z.string().min(1).max(2000), sha: sha.nullable() }),
      z.strictObject({ do: z.literal('clear') }),
      z.strictObject({ do: z.literal('confirm'), path: pathSchema, fact: factRef }),
      z.strictObject({ do: z.literal('keep'), id: z.string().regex(/^c-[a-z0-9]{4,32}$/), kept: z.boolean() }),
      z.strictObject({ do: z.literal('no-offer') }),
      z.strictObject({ do: z.literal('still'), path: pathSchema, fact: factRef, stamp: z.string().regex(/^[0-9a-f]{8}$/).nullable() }),
      z.strictObject({ do: z.literal('ids'), path: pathSchema, sha }),
      z.strictObject({ do: z.literal('link'), path: pathSchema, text: z.string().min(1).max(4 * NOTE_LIMITS.fact), to: z.string().refine((to) => farIn(to) !== null, { error: 'not a page of somebody else' }), why: line(NOTE_LIMITS.why) }),
    ]),
  },
  { error: 'expected { "set", "change" }' },
);
const wishBody = z.strictObject(
  { set: setSchema, text: z.string({ error: 'text is required' }).max(4 * WISH_MAX, { error: `at most ${WISH_MAX} characters` }) },
  { error: 'expected { "set", "text" }' },
);

const handleSchema = z.string().min(1).max(PERSON_ADDRESS_MAX);
const showBody = z.strictObject(
  { set: setSchema, path: pathSchema, sha, person: handleSchema, facts: z.array(z.string().regex(FACT_ID)).max(1000), beside: z.strictObject({ head: z.boolean() }).optional() },
  { error: 'expected { "set", "path", "sha", "person", "facts" }' },
).refine(({ facts, beside }) => facts.length > 0 || beside?.head === true, { error: 'nothing to show' });
const unshowBody = z.strictObject({ person: handleSchema, entry: z.union([z.string().regex(PAGE_ID), z.string().regex(FACT_ID)]).nullable() }, { error: 'expected { "person", "entry" }' });

const HIDDEN = new RegExp(CONTROL_OR_BIDI.source, 'g');

/** A wish as it is kept: its lines, without what is not seen. */
export function wishText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(HIDDEN, ' ').trimEnd());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** What the hub says to each refusal of the runner's; `changed` brings the page as it is now. */
const REFUSED = {
  working: [409, 'notes_working', 'your assistant is working; try again when it has answered'],
  changed: [409, 'notes_changed', 'this note is another one now'],
  gone: [404, 'notes_gone', 'this note is no longer there'],
  invalid: [400, 'notes_invalid', 'this cannot be written into the notes'],
  limit: [413, 'notes_full', 'this is more than the notes can hold'],
  kept: [409, 'notes_kept', 'some of it could not be deleted'],
  unavailable: [502, 'notes_unavailable', 'the notes cannot be read now'],
} as const satisfies Record<(typeof NOTE_REFUSALS)[number], readonly [number, string, string]>;

/** The person's wishes, the questions to the runner on their way, and how often one may ask. */
export class NotesHub {
  readonly answers = new RunnerAnswers();
  readonly limit: RateLimiter;
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(options: { db: DatabaseSync; now?: () => number }) {
    this.#db = options.db;
    this.#now = options.now ?? Date.now;
    // A person who goes through what is to be checked asks up to four times for each answer: the page as
    // it was, the change, and what is shown of it again.
    this.limit = new RateLimiter(240, 60_000, options.now);
  }

  wishes(user: string): AssistantWish[] {
    const rows = this.#db.prepare('SELECT notes_set, text, updated_at FROM assistant_wishes WHERE user_id = ? ORDER BY notes_set').all(user) as { notes_set: string; text: string; updated_at: string }[];
    return rows.map((row) => ({ set: row.notes_set || null, text: row.text, at: row.updated_at }));
  }

  wish(user: string, set: SetKey): string | null {
    const row = this.#db.prepare('SELECT text FROM assistant_wishes WHERE user_id = ? AND notes_set = ?').get(user, set ?? '') as { text: string } | undefined;
    return row?.text ?? null;
  }

  /** Keeps a wish as `wishText` made it, an empty one taking it away; false when the account has as many as it can have. */
  setWish(user: string, set: SetKey, text: string): boolean {
    if (!text) {
      this.#db.prepare('DELETE FROM assistant_wishes WHERE user_id = ? AND notes_set = ?').run(user, set ?? '');
      return true;
    }
    if (this.wish(user, set) === null && this.wishes(user).length >= WISHES_MAX) return false;
    this.#db
      .prepare('INSERT INTO assistant_wishes (user_id, notes_set, text, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, notes_set) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at')
      .run(user, set ?? '', text, new Date(this.#now()).toISOString());
    return true;
  }

  /**
   * The runs that wrote the notes of a page, by the characters their marks have, among the account's
   * own, each with its answer while the chat still shows it. One that is gone, or that two runs could
   * be, is left out.
   */
  runs(user: string, marks: readonly string[]): Record<string, NoteRun> {
    const wanted = [...new Set(marks.filter((mark) => /^[A-Za-z0-9_-]{8}$/.test(mark)))];
    if (wanted.length === 0) return {};
    const rows = this.#db
      .prepare(
        `SELECT substr(r.id, 5, 8) AS mark, r.conversation, r.created_at, r.origin, r.routine_title,
                (SELECT m.id FROM (SELECT id, seq, run, role FROM chat_messages WHERE user_id = r.user_id AND conversation = r.conversation ORDER BY seq DESC LIMIT ?) m
                  WHERE m.run = r.id AND m.role = 'agent' ORDER BY m.seq DESC LIMIT 1) AS message
           FROM chat_runs r WHERE r.user_id = ? AND substr(r.id, 5, 8) IN (SELECT value FROM json_each(?))`,
      )
      .all(MESSAGES_SHOWN, user, JSON.stringify(wanted)) as { mark: string; conversation: string; created_at: string; origin: string; routine_title: string | null; message: string | null }[];
    const found = new Map<string, NoteRun | null>();
    for (const row of rows) {
      const run = { conversation: row.conversation as NoteRun['conversation'], message: row.message, at: row.created_at, routine: row.origin === 'routine' ? (row.routine_title ?? '') : null };
      found.set(row.mark, found.has(row.mark) ? null : run);
    }
    return Object.fromEntries([...found].filter((entry): entry is [string, NoteRun] => entry[1] !== null));
  }
}

/** Why the runner said nothing: it is not connected, it is from before these questions, or it took too long. */
type Unanswered = 'offline' | 'before' | 'timeout';
const isUnanswered = (answer: unknown): answer is Unanswered => answer === 'offline' || answer === 'before' || answer === 'timeout';

/** Those entries of a set as the workspace has them now, where it is awake and says it; null for no proper answer. */
async function entriesNow(server: ServerParts, owner: string, set: SetKey, entries: string[]): Promise<PageEntries[] | null> {
  if (!server.triggers.knows(owner, 'notes-entries')) return null;
  const answer = entriesAnswer.safeParse(await server.notes.answers.ask(owner, (id) => server.triggers.push(owner, { type: 'notes-entries', id, set, entries }), WAIT_MS));
  return answer.success ? answer.data.pages : null;
}

/**
 * Looks whether what `owner` shows to others is still in their notes, and takes away what is not: after
 * each run, and when their workspace is back. It never wakes one; without an answer everything stays.
 */
export async function checkShown(server: ServerParts, owner: string): Promise<void> {
  for (const set of await server.entryShares.sets(owner)) {
    const asked = await server.entryShares.entriesOf(owner, set);
    const pages = await entriesNow(server, owner, set, asked);
    if (pages && server.accounts.stands(owner)) await server.entryShares.check(owner, set, asked, pages);
  }
}

export function registerNotesRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  const small = bodyMax(16 * 1024, 'the body is too large');

  /** The person on their page, whose board has an assistant and who has not asked too often; else what is answered. */
  const refusedFor = (c: Context<Env>): Response | null => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, on the page, looks into what their assistants know');
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) return apiError(c, 404, 'no_notes', 'a board on the hub has no assistant, and no notes of one');
    if (server.notes.limit.take(user)) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(server.notes.limit.retryAfterMs(user) / 1000))));
    return apiError(c, 429, 'too_many_requests', 'asked often just now; try again in a minute');
  };

  /** Asks the runner of `owner`, whose workspace is woken for it; one from before these questions is not asked. */
  const ask = async (owner: string, trigger: (id: string) => DirectTrigger): Promise<unknown | Unanswered> => {
    await server.sleep.awake(owner, 'notes');
    if (!workspaceStatus(server, owner).online) return 'offline';
    if (!server.triggers.knows(owner, 'notes')) return 'before';
    return server.notes.answers.ask(owner, (id) => server.triggers.push(owner, trigger(id)), WAIT_MS);
  };

  const unanswered = (c: Context<Env>, answer: Unanswered) => {
    if (answer === 'offline') return workspaceOffline(c, 'your workspace is offline; start it to see what your assistant knows');
    if (answer === 'before') return apiError(c, 409, 'runner_before_notes', 'your workspace runs a version from before its notes could be shown; it needs an update');
    return apiError(c, 504, 'no_answer', 'the workspace did not answer in time');
  };

  /** A page as its owner gets it: with the runs its notes came from, with what others may change marked as theirs, and with who else sees any of it. */
  const pageFor = (reader: { user: string }, entry: { owner: string; set: SetKey }, page: NotePageShown | null, readers: NoteReader[] = []): NotePageResponse => {
    if (!page || !mayRead(reader, entry)) return { page: null, runs: {} };
    const shared = server.sharing.editedByOthers(entry.owner);
    const facts = page.parts.flatMap((part) => ('fact' in part ? [part.fact] : []));
    for (const fact of facts) if (shared.has(tileIn(fact.source)?.tile ?? '')) fact.other = true;
    return { page: { ...page, others: facts.filter((fact) => fact.other).length }, runs: server.notes.runs(entry.owner, facts.flatMap((fact) => (fact.run ? [fact.run] : []))), ...(readers.length > 0 && { readers }) };
  };

  /** Who else sees anything of the page at `path`, by what the workspace has of it now. */
  const readersOf = async (entry: { owner: string; set: SetKey }, path: string, pages?: readonly PageEntries[]): Promise<NoteReader[]> => {
    if (!(await server.entryShares.shows(entry.owner, entry.set))) return [];
    const now = pages ?? (await entriesNow(server, entry.owner, entry.set, await server.entryShares.entriesOf(entry.owner, entry.set)));
    const page = now?.find((one) => one.path === path);
    return page ? await server.entryShares.readers(entry.owner, entry.set, page) : [];
  };

  /** What the runner refused, in the hub's words; a page that changed meanwhile comes with it. */
  const refusal = (c: Context<Env>, entry: { owner: string; set: SetKey }, answer: unknown): Response => {
    const said = refusedAnswer.safeParse(answer);
    const [status, code, message] = REFUSED[said.success ? said.data.error.code : 'unavailable'];
    const now = said.success && said.data.page ? pageFor({ user: c.get('user') }, entry, said.data.page) : null;
    return now ? c.json({ error: { code, message }, ...now }, status) : apiError(c, status, code, message);
  };

  app.post('/api/notes/list', small, async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const body = await readBody(c, listBody);
    if (body instanceof Response) return body;
    const entry = { owner: c.get('user'), set: body.set };
    const answer = await ask(entry.owner, (id) => ({ type: 'notes-list', id, set: body.set, check: true, tiles: true, theirs: [...server.sharing.editedByOthers(entry.owner)] }));
    if (isUnanswered(answer)) return unanswered(c, answer);
    const outline = outlineAnswer.safeParse(answer);
    if (!outline.success) return refusal(c, entry, answer);
    const nothing: NotesOutline = { entries: [], left: [], more: 0, sets: null };
    if (!mayRead({ user: c.get('user') }, entry)) return c.json({ outline: nothing } satisfies NotesListResponse);
    const shown = await server.entryShares.entriesOf(entry.owner, entry.set);
    const pages = shown.length > 0 ? await entriesNow(server, entry.owner, entry.set, shown) : null;
    if (pages) await server.entryShares.check(entry.owner, entry.set, shown, pages);
    const older = pages ? await server.entryShares.older(entry.owner, entry.set, pages) : [];
    return c.json({ outline: { ...outline.data.outline, ...(older.length > 0 && { older }) } } satisfies NotesListResponse);
  });

  app.post('/api/notes/page', small, async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const body = await readBody(c, pageBody);
    if (body instanceof Response) return body;
    const entry = { owner: c.get('user'), set: body.set };
    const answer = await ask(entry.owner, (id) => ({ type: 'notes-page', id, set: body.set, path: body.path }));
    if (isUnanswered(answer)) return unanswered(c, answer);
    const page = pageAnswer.safeParse(answer);
    return page.success ? c.json(pageFor({ user: c.get('user') }, entry, page.data.page, await readersOf(entry, body.path))) : refusal(c, entry, answer);
  });

  // A page's text goes up whole, and JSON may write a character of it in six.
  app.post('/api/notes/change', bodyMax(6 * NOTE_LIMITS.fileBytes + 16 * 1024, 'the body is too large'), async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const body = await readBody(c, changeBody);
    if (body instanceof Response) return body;
    const entry = { owner: c.get('user'), set: body.set };
    const { change } = body;
    if ((change.do === 'ids' || change.do === 'link') && workspaceStatus(server, entry.owner).online && !server.triggers.knows(entry.owner, 'notes-entries')) return beforeShown(c);
    if (change.do === 'link') {
      // Only a page or a note that the person sees; every other one is answered alike.
      const far = farIn(change.to)!;
      if (!(await server.entryShares.sees(entry.owner, idOf(server.db, far.owner), far.entry))) return apiError(c, 404, 'notes_gone', 'nobody shows you this note');
    }
    // What of these notes others see: right before the change and right after it.
    const shown = await server.entryShares.entriesOf(entry.owner, entry.set);
    const answer = await ask(entry.owner, (id) => ({ type: 'notes-change', id, set: body.set, change, ...(shown.length > 0 && { shown }) }));
    if (isUnanswered(answer)) return unanswered(c, answer);
    const changed = changedAnswer.safeParse(answer);
    if (!changed.success) {
      // Some of it may have been done.
      void checkShown(server, entry.owner);
      return refusal(c, entry, answer);
    }
    const { page, was = [], now = [] } = changed.data;
    // Without the two (a workspace that went back to an older version) nothing is known to be there any more.
    if (shown.length > 0) await server.entryShares.follow(entry.owner, entry.set, shown, was, now);
    return c.json(pageFor({ user: c.get('user') }, entry, page, page ? await readersOf(entry, page.path, now) : []));
  });

  // --- what others see of them ----------------------------------------------------------------------

  const beforeShown = (c: Context<Env>) => apiError(c, 409, 'runner_before_shown', 'your workspace runs a version from before notes could be shown to others; it needs an update');

  app.get('/api/notes/shown', async (c) => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, on the page, sees whom they show notes to');
    const user = c.get('user');
    const shown = await server.entryShares.overview(user);
    const listed = new Set(shown.map((person) => person.handle));
    return c.json({ shown, known: server.sharing.known(user).filter((person) => !listed.has(person.handle)) } satisfies ShownNotesResponse);
  });

  app.post('/api/notes/show', bodyMax(64 * 1024, 'the body is too large'), async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const body = await readBody(c, showBody);
    if (body instanceof Response) return body;
    const { set, path } = body;
    const owner = c.get('user');
    if (!server.accounts.person(owner)) return apiError(c, 409, 'people_only', 'only a person shows their notes to somebody, not a page account');
    const person = server.handleMisses.named(body.person);
    if (person.id === owner) return apiError(c, 400, 'own_notes', 'you always see your own notes');
    const blocked = server.handleMisses.tooMany(c, [person], (id) => server.sharing.knows(owner, id) || server.entryShares.knows(owner, id));
    if (blocked) return blocked;
    // A page account is nobody here, as everywhere a person is named.
    if (!server.accounts.person(person.id)) return server.handleMisses.unknown(c, person.handle);
    await server.sleep.awake(owner, 'notes');
    if (workspaceStatus(server, owner).online && !server.triggers.knows(owner, 'notes-entries')) return beforeShown(c);
    const answer = await ask(owner, (id) => ({ type: 'notes-entries', id, set, path }));
    if (isUnanswered(answer)) return unanswered(c, answer);
    const found = entriesAnswer.safeParse(answer);
    if (!found.success) return refusal(c, { owner, set }, answer);
    const page = found.data.pages.find((one) => one.path === path);
    // Another word of the page than those the person had before them: they look again.
    const changed = () => apiError(c, 409, 'notes_changed', REFUSED.changed[2]);
    if (!page) return apiError(c, ...REFUSED.gone);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (page.sha !== body.sha) return changed();
    switch (await server.entryShares.show(owner, person.id, set, page, body.facts, body.beside ?? null)) {
      case 'changed':
        return changed();
      case 'never':
        return apiError(c, 409, 'not_wanted', 'this person does not want to be shown notes by you');
      case 'too_many_people':
        return apiError(c, 409, 'too_many_readers', `you can show notes to at most ${PEOPLE_PER_OWNER} people`);
      case 'too_many_entries':
        return apiError(c, 409, 'too_many_shown', `you can show one person at most ${ENTRIES_PER_PERSON} notes`);
      case 'too_long':
        return apiError(c, 409, 'note_too_long', `a note that is shown has at most ${NOTE_LIMITS.fact} characters`);
      case 'ok':
        return c.json({ readers: await server.entryShares.readers(owner, set, page) } satisfies NoteReadersResponse);
    }
  });

  // Ending it needs no workspace, and answers the same whoever the handle is.
  app.post('/api/notes/unshow', small, async (c) => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, on the page, ends what they show');
    const body = await readBody(c, unshowBody);
    if (body instanceof Response) return body;
    await server.entryShares.stop(c.get('user'), server.handleMisses.named(body.person).id, body.entry);
    return c.json({ ok: true });
  });

  // The tile that shows what the assistant knows, onto the person's board: the runner writes it, and its
  // answer comes as the `trigger` event of the id given here. Nothing of the notes is in it.
  app.post('/api/notes/tile', small, async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const user = c.get('user');
    await server.sleep.awake(user, 'notes');
    if (!workspaceStatus(server, user).online) return workspaceOffline(c, 'your workspace is offline; start it to put this tile on your board');
    if (!server.triggers.knows(user, 'memory')) return apiError(c, 409, 'runner_before_memory', 'your workspace runs a version from before this tile; it needs an update');
    const { widgets } = await ctx.boards.load(user, 'draft');
    const there = Object.keys(widgets).find((name) => widgets[name]!.manifest.kind === 'memory');
    if (there !== undefined) return apiError(c, 409, 'memory_there', `your board has this tile already: "${there}"`);
    const trigger = server.triggers.send(user, { type: 'memory-tile', avoid: await ctx.store.widgetsWithData(user) });
    return trigger ? c.json({ trigger: trigger.id } satisfies MemoryTileResponse, 202) : workspaceOffline(c);
  });

  app.get('/api/notes/wishes', (c) => refusedFor(c) ?? c.json({ wishes: server.notes.wishes(c.get('user')) } satisfies AssistantWishesResponse));

  app.put('/api/notes/wish', small, async (c) => {
    const refused = refusedFor(c);
    if (refused) return refused;
    const body = await readBody(c, wishBody);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const text = wishText(body.text);
    if ([...text].length > WISH_MAX) return apiError(c, 400, 'invalid_body', `at most ${WISH_MAX} characters`);
    if (text && body.set !== null && !(await hasAssistant(server, user, body.set))) return apiError(c, 404, 'unknown_widget', `there is no tile or folder "${body.set}" on your board`);
    if (!server.notes.setWish(user, body.set, text)) return apiError(c, 409, 'too_many_wishes', `at most ${WISHES_MAX} assistants can have words of their own`);
    return c.json({ wishes: server.notes.wishes(user) } satisfies AssistantWishesResponse);
  });

  app.post('/api/workspace/notes-answers/:id', bodyMax(ANSWER_MAX_BYTES, `an answer has at most ${ANSWER_MAX_BYTES} bytes`, 'too_large'), async (c) => {
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', 'only the workspace runner answers here');
    const id = c.req.param('id') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_body', 'an answer is JSON');
    }
    if (!ANSWER_ID.test(id) || !server.notes.answers.answer(c.get('user'), id, body)) return apiError(c, 404, 'unknown_answer', 'no question with this id is waiting for an answer');
    return c.json({ ok: true });
  });
}

/** Whether a tile or a folder of the board, or a tile chat that is open, has this key. */
async function hasAssistant(server: ServerParts, user: string, key: string): Promise<boolean> {
  if (server.tileChats.get(user, key)) return true;
  const pinned = (await server.snapshots.get(user, 'draft'))?.snapshot.board.pinned ?? [];
  return folderByKey(pinned, key) !== null || hasPinnedWidget(pinned, key);
}
