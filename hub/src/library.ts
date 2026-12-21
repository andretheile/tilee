// The widget library and the gallery's starters: what the
// hub keeps of them and how it shows them.
//
// - The starters come with the hub, from gallery/starters/ (gallery/render.mjs reads and renders
//   them). They are read once at start; one that does not read is left out with a line in the log.
//   An administrator hides one (library_starters.hidden_at), which holds across updates.
// - An entry is what a person offered, with every version: the consent they saw, who offered it and
//   when, and the project of packages it goes with, a copy of their record when they offered it.
//   Only the newest version keeps its files; an older one keeps its record. A withdrawn entry
//   is deleted with its versions and its vectors; one an administrator removed stays, with
//   `removed_at`, until it is restored or withdrawn.
// - A prepared copy is what the runner uploaded from `offers/<widget>/` of the latest commit.
//
// Every entry and starter that is visible is offered to every account of this server, and to nobody
// without an account: the routes check who asks, this store answers what is there.

import type { DatabaseSync } from 'node:sqlite';
import { takenHash } from '@tilee/rules/taken';
import { playbookSha } from '@tilee/rules/playbook';
import { notSuspended } from './accounts.ts';
import { randomBytes } from 'node:crypto';
import {
  listStarters,
  loadIdeas,
  loadStarter,
  renderTolerant,
  starterExample,
  takeStarter,
  IDEAS_FILE,
  STARTERS_DIR,
  type Language,
  type Starter,
} from '../../gallery/render.mjs';
import { contactsOf, runnerProblemsOf, type JudgedCopy, type RunnerProblem } from './library-check.ts';
import { cardTextIn, type IdeaRecord, type ProjectRecord } from './galleries.ts';
import { galleryProjectPart } from './gallery-project.ts';
import { entryProjectView } from './projects.ts';
import type { GallerySetting } from './gallery-settings.ts';
import type { ServerParts } from './context.ts';
import {
  ENTRY_FILE_PATTERN,
  GALLERY_IDEA_ID_PATTERN,
  isLibraryId,
  PLAYBOOK_FILE,
  PRODUCT_GALLERY,
  STARTER_ID_PATTERN,
  type EntryProjectPart,
  type GalleryIdea,
  type LibraryEntry,
  type LibraryEntryFull,
  type LibraryFile,
} from './shared/types.ts';

const STARTER_PREFIX = 'st_';
const LANGS: readonly Language[] = ['en', 'de'];

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

function newEntryId(): string {
  return `le_${randomBytes(9).toString('base64url')}`;
}

// --- the starters --------------------------------------------------------------------------------

/**
 * A starter as the hub keeps it: what a take writes, the same for every taker (its page holds both
 * languages, which the hub fills in the viewer's when it serves it), and its words in each language.
 */
export interface LoadedStarter {
  name: string;
  id: string;
  version: number;
  tags: string[];
  hasScript: boolean;
  contacts: string[];
  /** The files a take writes: the page with its strings block, widget.json with en/de, the scripts. */
  files: LibraryFile[];
  /** Its words in a language, and its size with that language's example. */
  text: Record<Language, { title: string; description: string; size: number }>;
  starter: Starter;
}

interface GalleryOptions {
  dir?: string;
  ideasFile?: string;
  appName: string;
  log?: (line: string) => void;
}

/** The gallery of the product: its starters and its ideas, read once. */
export class Gallery {
  readonly #starters = new Map<string, LoadedStarter>();
  readonly #ideas: Record<Language, GalleryIdea[]> = { en: [], de: [] };
  readonly appName: string;

  constructor(options: GalleryOptions) {
    this.appName = options.appName;
    const log = options.log ?? ((line: string) => console.error(line));
    const dir = options.dir ?? STARTERS_DIR;
    for (const name of listStarters({ dir })) {
      try {
        const starter = loadStarter(name, { dir });
        const files = takeStarter(name, { starter, appName: this.appName }).files.map((f) => ({ path: f.path, content: f.content }));
        const taken = files.reduce((n, f) => n + bytes(f.content), 0);
        const text = {} as LoadedStarter['text'];
        for (const lang of LANGS) {
          text[lang] = {
            title: starter.manifest[lang].title,
            description: starter.manifest[lang].description,
            size: taken + bytes(JSON.stringify(starter.examples[lang])),
          };
        }
        this.#starters.set(name, {
          name,
          id: `${STARTER_PREFIX}${name}`,
          version: starter.manifest.version,
          tags: [...starter.manifest.tags],
          hasScript: starter.scripts.length > 0,
          contacts: contactsOf(starter.scripts.map((script) => script.text)),
          files,
          text,
          starter,
        });
      } catch (error) {
        log(`gallery.starter-skipped ${name}: ${(error as Error).message.slice(0, 300)}`);
      }
    }
    try {
      const file = options.ideasFile ?? IDEAS_FILE;
      for (const lang of LANGS) this.#ideas[lang] = loadIdeas({ file, lang }).map((i) => ({ id: i.id, title: i.title, text: i.text, ask: i.ask, needs: i.needs }));
    } catch (error) {
      log(`gallery.ideas-skipped: ${(error as Error).message.slice(0, 300)}`);
    }
  }

  names(): string[] {
    return [...this.#starters.keys()].sort();
  }

  /** A starter by its id `st_<name>`, or by its name. */
  get(idOrName: string): LoadedStarter | null {
    const name = idOrName.startsWith(STARTER_PREFIX) ? idOrName.slice(STARTER_PREFIX.length) : idOrName;
    // A Map, not an object: "constructor" or "__proto__" finds nothing.
    return this.#starters.get(name) ?? null;
  }

  ideas(lang: Language): GalleryIdea[] {
    return this.#ideas[lang].map((idea) => ({ ...idea }));
  }

  /** The example of a language, its dates made real for today in `timeZone`. */
  example(starter: LoadedStarter, lang: Language, timeZone: string | null): unknown {
    return starterExample(starter.name, lang, { starter: starter.starter, ...(timeZone ? { timeZone } : {}) });
  }

  /** What a take writes, the same for every taker: its files, never data (a taken tile starts empty). */
  take(starter: LoadedStarter): { files: LibraryFile[] } {
    return { files: starter.files.map((f) => ({ ...f })) };
  }
}

/** A starter's page in a language, as the hub serves the page a take writes (its strings block filled). */
export function starterPageIn(starter: LoadedStarter, lang: Language): string {
  return renderTolerant(starter.files.find((f) => f.path === 'index.html')?.content ?? '', lang).html;
}

/** Today's dates need a real zone: an unknown one is UTC. */
export function zoneOrNull(zone: string | null): string | null {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

// --- the store -------------------------------------------------------------------------------------

/** An entry with its newest version, as stored. */
export interface EntryRecord {
  id: string;
  user: string;
  /** The display name of the account that offered it, now. */
  ownerName: string;
  widget: string;
  version: number;
  createdAt: string;
  removedAt: string | null;
  taken: number;
  title: string;
  description: string;
  files: LibraryFile[];
  exampleText: string;
  contacts: string[];
  wantsSecrets: string[];
  hasScript: boolean;
  size: number;
  shown: string;
  consent: string;
  offeredBy: string;
  offeredAt: string;
  /** The project of packages this version goes with, as the hub copied it at the offer; null for none. */
  project: EntryProjectPart | null;
  /** Its files hold instructions for the assistant (playbook.md), which no take writes. */
  hasPlaybook: boolean;
}

interface EntryRow {
  id: string;
  user_id: string;
  owner_name: string | null;
  widget: string;
  version: number;
  created_at: string;
  removed_at: string | null;
  taken: number;
  title: string;
  description: string;
  files: string;
  example: string;
  contacts: string;
  wants_secrets: string;
  has_script: number;
  size: number;
  shown: string;
  consent: string;
  offered_by: string;
  offered_at: string;
  project: string | null;
  /** Not a column: whether its files hold playbook.md (HAS_PLAYBOOK). */
  has_playbook: number;
}

/** Whether a version's files hold instructions for the assistant, read in SQL so that a list needs no files. */
const HAS_PLAYBOOK = `EXISTS (SELECT 1 FROM json_each(v.files) WHERE json_extract(value, '$.path') = '${PLAYBOOK_FILE}') AS has_playbook`;
const ENTRY_COLUMNS = `e.id, e.user_id, u.name AS owner_name, e.widget, e.version, e.created_at, e.removed_at, e.taken,
  v.title, v.description, v.contacts, v.wants_secrets, v.has_script, v.size, v.shown, v.consent, v.offered_by, v.offered_at, v.project, ${HAS_PLAYBOOK}`;
const ENTRY_FROM = 'FROM library_entries e JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version JOIN users u ON u.id = e.user_id';
/** One entry with its files. */
const ENTRY_SELECT = `SELECT ${ENTRY_COLUMNS}, v.files, v.example ${ENTRY_FROM}`;
/** Many entries, without their files: what a list and a search show. */
const ENTRY_LIST = `SELECT ${ENTRY_COLUMNS}, '[]' AS files, 'null' AS example ${ENTRY_FROM}`;

function jsonList<T>(raw: string, check: (value: unknown) => value is T): T[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(check) : [];
  } catch {
    return [];
  }
}

const isFile = (v: unknown): v is LibraryFile => !!v && typeof v === 'object' && typeof (v as LibraryFile).path === 'string' && typeof (v as LibraryFile).content === 'string';
const isText = (v: unknown): v is string => typeof v === 'string';

/** The project part as stored; null for none, and for one that does not read (never stored so). */
function projectOf(raw: string | null): EntryProjectPart | null {
  if (raw === null) return null;
  try {
    const p = JSON.parse(raw) as Partial<EntryProjectPart>;
    if (typeof p.name !== 'string' || typeof p.package !== 'string' || typeof p.lock !== 'string' || typeof p.lockSha256 !== 'string' || typeof p.purpose !== 'string' || !Array.isArray(p.hosts)) return null;
    return { name: p.name, package: p.package, lock: p.lock, lockSha256: p.lockSha256, hosts: p.hosts.filter(isText), purpose: p.purpose };
  } catch {
    return null;
  }
}

function recordOf(row: EntryRow): EntryRecord {
  return {
    id: row.id,
    user: row.user_id,
    ownerName: row.owner_name ?? row.user_id,
    widget: row.widget,
    version: row.version,
    createdAt: row.created_at,
    removedAt: row.removed_at,
    taken: row.taken,
    title: row.title,
    description: row.description,
    files: jsonList(row.files, isFile),
    exampleText: row.example,
    contacts: jsonList(row.contacts, isText),
    wantsSecrets: jsonList(row.wants_secrets, isText),
    hasScript: row.has_script === 1,
    size: row.size,
    shown: row.shown,
    consent: row.consent,
    offeredBy: row.offered_by,
    offeredAt: row.offered_at,
    project: projectOf(row.project),
    hasPlaybook: row.has_playbook === 1,
  };
}

/** A prepared copy, as the runner uploaded it. */
interface PreparedRecord {
  widget: string;
  commit: string;
  files: LibraryFile[];
  problems: RunnerProblem[];
  hash: string;
  uploadedAt: string;
}

interface LibraryStoreOptions {
  db: DatabaseSync;
  gallery: Gallery;
  now?: () => number;
}

export class LibraryStore {
  readonly #db: DatabaseSync;
  readonly gallery: Gallery;
  readonly #now: () => number;

  constructor(options: LibraryStoreOptions) {
    this.#db = options.db;
    this.gallery = options.gallery;
    this.#now = options.now ?? Date.now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // --- entries ---------------------------------------------------------------------------------

  /** Every entry nobody removed, newest offer first, without its files (`entry` has them). */
  entries(): EntryRecord[] {
    // A suspended account's entries are not listed.
    return (this.#db.prepare(`${ENTRY_LIST} WHERE e.removed_at IS NULL AND ${notSuspended('u')} ORDER BY v.offered_at DESC, e.id`).all() as unknown as EntryRow[]).map(recordOf);
  }

  /** Those of `ids` that are entries nobody removed, newest offer first, without their files (a search's matches by meaning). */
  entriesOf(ids: readonly string[]): EntryRecord[] {
    if (ids.length === 0) return [];
    return (
      this.#db.prepare(`${ENTRY_LIST} WHERE e.removed_at IS NULL AND ${notSuspended('u')} AND e.id IN (SELECT value FROM json_each(?)) ORDER BY v.offered_at DESC, e.id`).all(JSON.stringify(ids)) as unknown as EntryRow[]
    ).map(recordOf);
  }

  /** Of every entry nobody removed: its id, its version and the hash shown of that version (the index's slots). */
  entryKeys(): { id: string; version: number; shown: string }[] {
    return this.#db
      .prepare('SELECT e.id, e.version, v.shown FROM library_entries e JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version WHERE e.removed_at IS NULL ORDER BY v.offered_at DESC, e.id')
      .all() as { id: string; version: number; shown: string }[];
  }

  /** Every entry, the removed ones too (the administrator's list), without files. */
  allEntries(): EntryRecord[] {
    return (this.#db.prepare(`${ENTRY_LIST} ORDER BY v.offered_at DESC, e.id`).all() as unknown as EntryRow[]).map(recordOf);
  }

  /** One entry, also a removed one; null for an id that is none. */
  entry(id: string): EntryRecord | null {
    if (!isLibraryId(id) || STARTER_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare(`${ENTRY_SELECT} WHERE e.id = ?`).get(id) as EntryRow | undefined;
    return row ? recordOf(row) : null;
  }

  /** An entry everyone may see: offered, and not removed. */
  visibleEntry(id: string): EntryRecord | null {
    const entry = this.entry(id);
    if (!entry || entry.removedAt !== null) return null;
    // Nor one of a suspended account.
    const owner = this.#db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${notSuspended('u')}`).get(entry.user);
    return owner ? entry : null;
  }

  /** Of `ids`, the entries everyone may see, with their version now: what a tile taken from one is held against. */
  visibleVersions(ids: readonly string[]): Map<string, number> {
    const rows = this.#db
      .prepare(`SELECT e.id, e.version FROM library_entries e JOIN users u ON u.id = e.user_id WHERE e.removed_at IS NULL AND ${notSuspended('u')} AND e.id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(ids)) as { id: string; version: number }[];
    return new Map(rows.map((r) => [r.id, r.version]));
  }

  /** The owner's entry of a widget, removed or not. */
  entryOf(user: string, widget: string): EntryRecord | null {
    const row = this.#db.prepare(`${ENTRY_SELECT} WHERE e.user_id = ? AND e.widget = ?`).get(user, widget) as EntryRow | undefined;
    return row ? recordOf(row) : null;
  }

  countEntries(user: string): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM library_entries WHERE user_id = ?').get(user) as { n: number }).n;
  }

  /**
   * Offers the account made in the last `sinceMs` (at most 10 an hour), counted in
   * a log that a withdrawal does not touch.
   */
  offersSince(user: string, sinceMs: number): number {
    return this.#logged(user, 'offer', sinceMs);
  }

  /** Takes the account sent in the last `sinceMs` (at most 60 an hour). */
  takesSince(user: string, sinceMs: number): number {
    return this.#logged(user, 'take', sinceMs);
  }

  /** A take was sent to the account's workspace. */
  noteTake(user: string): void {
    this.#log(user, 'take');
  }

  #logged(user: string, kind: 'offer' | 'take', sinceMs: number): number {
    const since = new Date(this.#now() - sinceMs).toISOString();
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM library_log WHERE user_id = ? AND kind = ? AND at > ?').get(user, kind, since) as { n: number }).n;
  }

  /** One line of the log, and the lines older than a day go (the limits look back an hour). */
  #log(user: string, kind: 'offer' | 'take'): void {
    this.#db.prepare('INSERT INTO library_log (user_id, kind, at) VALUES (?, ?, ?)').run(user, kind, this.#iso());
    this.#db.prepare('DELETE FROM library_log WHERE at < ?').run(new Date(this.#now() - 24 * 60 * 60 * 1000).toISOString());
  }

  /**
   * At the hub's start: the vectors of what is no longer there (an entry withdrawn or
   * removed while the index was away, a starter hidden or gone) are deleted. Returns how many went.
   */
  clearLeftovers(): number {
    const starters = JSON.stringify(this.visibleStarters().map((st) => st.id));
    return (
      this.#db
        .prepare(
          `DELETE FROM library_vectors WHERE
             (entry_id LIKE 'st\\_%' ESCAPE '\\' AND entry_id NOT IN (SELECT value FROM json_each(?)))
             OR (entry_id NOT LIKE 'st\\_%' ESCAPE '\\' AND entry_id NOT LIKE 'gi\\_%' ESCAPE '\\' AND entry_ref NOT IN (SELECT id FROM library_entries WHERE removed_at IS NULL))`,
        )
        .run(starters).changes as number
    );
  }

  /**
   * Makes the entry of a judged copy, or the next version of the owner's entry of that widget:
   * the files exactly as judged, the consent's version, who offered it (the person, also
   * when they act for a page account) and when. The files of the version before are dropped.
   */
  offer(user: string, widget: string, copy: JudgedCopy, consent: string, actor: string): EntryRecord {
    const at = this.#iso();
    const example = copy.files.find((f) => f.path === 'example.json')?.content ?? 'null';
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.#db.prepare('SELECT id, version FROM library_entries WHERE user_id = ? AND widget = ?').get(user, widget) as { id: string; version: number } | undefined;
      const id = existing?.id ?? newEntryId();
      const version = (existing?.version ?? 0) + 1;
      if (existing) {
        this.#db.prepare("UPDATE library_versions SET files = '[]', example = 'null' WHERE entry_id = ?").run(id);
        this.#db.prepare('UPDATE library_entries SET version = ? WHERE id = ?').run(version, id);
      } else {
        this.#db.prepare('INSERT INTO library_entries (id, user_id, widget, version, created_at, removed_at, taken) VALUES (?, ?, ?, ?, ?, NULL, 0)').run(id, user, widget, version, at);
      }
      this.#db
        .prepare(
          `INSERT INTO library_versions (entry_id, version, title, description, files, example, contacts, wants_secrets, has_script, size, shown, consent, offered_by, offered_at, project)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          version,
          copy.title,
          copy.description,
          JSON.stringify(copy.files),
          example,
          JSON.stringify(copy.contacts),
          JSON.stringify(copy.wantsSecrets),
          copy.hasScript ? 1 : 0,
          copy.size,
          copy.shown,
          consent,
          actor,
          at,
          copy.project ? JSON.stringify(copy.project) : null,
        );
      // A new version is embedded again.
      this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ?').run(id);
      // Counted where a withdrawal does not delete it.
      this.#log(user, 'offer');
      this.#db.exec('COMMIT');
      return this.entry(id)!;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * The owner withdraws an entry: it is gone with its versions and vectors, and its proposals to the
   * gallery that were never sent. False when it is not the owner's.
   */
  withdraw(user: string, id: string): boolean {
    const entry = this.entry(id);
    if (!entry || entry.user !== user) return false;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM library_entries WHERE id = ? AND user_id = ?').run(id, user);
      this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ?').run(id);
      this.#db.prepare("DELETE FROM gallery_proposals WHERE entry_id = ? AND state IN ('waiting', 'declined', 'refused')").run(id);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return true;
  }

  /**
   * When an account is deleted, its entries are withdrawn: its deletion calls this (deletions.ts),
   * and the foreign keys would delete the rows with the account in any case. Returns the ids withdrawn.
   */
  withdrawAll(user: string): string[] {
    const ids = (this.#db.prepare('SELECT id FROM library_entries WHERE user_id = ?').all(user) as { id: string }[]).map((r) => r.id);
    for (const id of ids) this.withdraw(user, id);
    this.#db.prepare('DELETE FROM library_prepared WHERE user_id = ?').run(user);
    return ids;
  }

  /** An administrator removes an entry or hides a starter. False when there is none. */
  remove(id: string): boolean {
    if (STARTER_ID_PATTERN.test(id)) {
      if (!this.gallery.get(id)) return false;
      this.#db
        .prepare('INSERT INTO library_starters (name, hidden_at, taken) VALUES (?, ?, 0) ON CONFLICT (name) DO UPDATE SET hidden_at = COALESCE(hidden_at, excluded.hidden_at)')
        .run(id.slice(STARTER_PREFIX.length), this.#iso());
    } else {
      const entry = this.entry(id);
      if (!entry) return false;
      this.#db.prepare('UPDATE library_entries SET removed_at = COALESCE(removed_at, ?) WHERE id = ?').run(this.#iso(), id);
    }
    this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ?').run(id);
    return true;
  }

  /** An administrator brings back what they removed or hid. False when there is none. */
  restore(id: string): boolean {
    if (STARTER_ID_PATTERN.test(id)) {
      if (!this.gallery.get(id)) return false;
      this.#db.prepare('UPDATE library_starters SET hidden_at = NULL WHERE name = ?').run(id.slice(STARTER_PREFIX.length));
      return true;
    }
    if (!this.entry(id)) return false;
    this.#db.prepare('UPDATE library_entries SET removed_at = NULL WHERE id = ?').run(id);
    return true;
  }

  // --- starters' state -------------------------------------------------------------------------

  #starterRow(name: string): { hidden_at: string | null; taken: number } | undefined {
    return this.#db.prepare('SELECT hidden_at, taken FROM library_starters WHERE name = ?').get(name) as { hidden_at: string | null; taken: number } | undefined;
  }

  starterHidden(name: string): boolean {
    return (this.#starterRow(name)?.hidden_at ?? null) !== null;
  }

  starterTaken(name: string): number {
    return this.#starterRow(name)?.taken ?? 0;
  }

  /** The starters nobody hid, by name. */
  visibleStarters(): LoadedStarter[] {
    const hidden = new Set((this.#db.prepare('SELECT name FROM library_starters WHERE hidden_at IS NOT NULL').all() as { name: string }[]).map((r) => r.name));
    return this.gallery.names().filter((name) => !hidden.has(name)).map((name) => this.gallery.get(name)!);
  }

  visibleStarter(id: string): LoadedStarter | null {
    const starter = this.gallery.get(id);
    return starter && !this.starterHidden(starter.name) ? starter : null;
  }

  /** Someone other than the owner took it (the entry's `taken`); a starter is nobody's. */
  noteTaken(id: string, taker: string): void {
    if (STARTER_ID_PATTERN.test(id)) {
      this.#db
        .prepare('INSERT INTO library_starters (name, hidden_at, taken) VALUES (?, NULL, 1) ON CONFLICT (name) DO UPDATE SET taken = taken + 1')
        .run(id.slice(STARTER_PREFIX.length));
      return;
    }
    this.#db.prepare('UPDATE library_entries SET taken = taken + 1 WHERE id = ? AND user_id <> ?').run(id, taker);
  }

  // --- prepared copies -----------------------------------------------------------------

  listPrepared(user: string): { widget: string; hash: string }[] {
    return this.#db.prepare('SELECT widget, hash FROM library_prepared WHERE user_id = ? ORDER BY widget').all(user) as { widget: string; hash: string }[];
  }

  /** The account's prepared copies uploaded since `since` (ISO), with when: what the notices tell as ready. */
  preparedSince(user: string, since: string): { widget: string; hash: string; uploadedAt: string }[] {
    return this.#db
      .prepare('SELECT widget, hash, uploaded_at AS uploadedAt FROM library_prepared WHERE user_id = ? AND uploaded_at >= ? ORDER BY uploaded_at DESC')
      .all(user, since) as { widget: string; hash: string; uploadedAt: string }[];
  }

  countPrepared(user: string): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM library_prepared WHERE user_id = ?').get(user) as { n: number }).n;
  }

  prepared(user: string, widget: string): PreparedRecord | null {
    const row = this.#db.prepare('SELECT widget, commit_sha, files, problems, hash, uploaded_at FROM library_prepared WHERE user_id = ? AND widget = ?').get(user, widget) as
      | { widget: string; commit_sha: string; files: string; problems: string; hash: string; uploaded_at: string }
      | undefined;
    if (!row) return null;
    let problems: RunnerProblem[] = [];
    try {
      problems = runnerProblemsOf(JSON.parse(row.problems));
    } catch {
      problems = [];
    }
    return { widget: row.widget, commit: row.commit_sha, files: jsonList(row.files, isFile), problems, hash: row.hash, uploadedAt: row.uploaded_at };
  }

  /** Replaces the account's prepared copy of a widget. The caller checked names, sizes and the count. */
  putPrepared(user: string, widget: string, copy: { commit: string; files: readonly LibraryFile[]; problems: readonly RunnerProblem[]; hash: string }): boolean {
    const before = this.prepared(user, widget);
    this.#db
      .prepare(
        `INSERT INTO library_prepared (user_id, widget, commit_sha, files, problems, hash, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, widget) DO UPDATE SET commit_sha = excluded.commit_sha, files = excluded.files, problems = excluded.problems, hash = excluded.hash, uploaded_at = excluded.uploaded_at`,
      )
      .run(user, widget, copy.commit, JSON.stringify(copy.files), JSON.stringify(copy.problems), copy.hash, this.#iso());
    return !before || before.hash !== copy.hash || JSON.stringify(before.files) !== JSON.stringify(copy.files);
  }

  deletePrepared(user: string, widget: string): boolean {
    return this.#db.prepare('DELETE FROM library_prepared WHERE user_id = ? AND widget = ?').run(user, widget).changes > 0;
  }
}

// --- how an entry is shown ---------------------------------------------------------------------

/** What the library shows of a person's entry, for `asker`. */
export function entryView(entry: EntryRecord, asker: string): LibraryEntry {
  return {
    id: entry.id,
    version: entry.version,
    title: entry.title,
    description: entry.description,
    tags: [],
    by: { name: entry.ownerName },
    size: entry.size,
    hasScript: entry.hasScript,
    contacts: [...entry.contacts],
    wantsSecrets: [...entry.wantsSecrets],
    taken: entry.taken,
    mine: entry.user === asker,
    starter: false,
    widget: entry.widget,
    offeredAt: entry.offeredAt,
    ...(entry.project ? { project: entryProjectView(entry.project) } : {}),
    ...(entry.hasPlaybook ? { playbook: true as const } : {}),
  };
}

/** What the library shows of a starter, in a language. */
export function starterView(starter: LoadedStarter, lang: Language, taken: number, appName: string): LibraryEntry {
  const text = starter.text[lang];
  return {
    id: starter.id,
    version: starter.version,
    title: text.title,
    description: text.description,
    tags: [...starter.tags],
    by: { name: appName },
    size: text.size,
    hasScript: starter.hasScript,
    contacts: [...starter.contacts],
    wantsSecrets: [],
    taken,
    mine: false,
    starter: true,
    widget: starter.name,
    offeredAt: null,
  };
}

/**
 * What the library shows of an idea of a gallery, in a language: its
 * card's texts (the English when the card has none in that language), and the gallery it comes from.
 * `by` is the name its maker typed to be credited by, or empty.
 */
/** A gallery's project as a take sets it up: its part, with its purpose in the asker's language. */
export function galleryProjectOf(project: ProjectRecord, lang: Language) {
  return galleryProjectPart(project.name, project.card, project.package, project.lock, project.lockSha256, lang);
}

/** An idea of a gallery as a card shows it, with the gallery's project it names (`project`, which the caller found), as an entry's is shown. */
export function ideaView(idea: IdeaRecord, lang: Language, taken: number, setting: GallerySetting | null, project: ProjectRecord | null = null): LibraryEntry {
  const card = idea.card;
  const text = card ? cardTextIn(card, lang) : { title: idea.name, description: '' };
  return {
    id: idea.id,
    version: idea.version,
    title: text.title,
    description: text.description,
    tags: card ? [...card.tags] : [],
    by: { name: card?.credit ?? '' },
    size: idea.size,
    hasScript: idea.hasScript,
    contacts: [...idea.contacts],
    wantsSecrets: [...idea.wantsSecrets],
    taken,
    mine: false,
    starter: false,
    widget: idea.name,
    offeredAt: null,
    gallery: { id: idea.gallery, host: setting?.host ?? null },
    ...(project ? { project: entryProjectView(galleryProjectOf(project, lang)) } : {}),
    ...(idea.hasPlaybook ? { playbook: true as const } : {}),
  };
}

/**
 * Who an idea's copy says it is by (widget.json's `from.by`): the name its maker typed, else the
 * gallery: the product's own by APP_NAME, another by its host.
 */
export function ideaBy(idea: IdeaRecord, setting: GallerySetting | null, appName: string): string {
  return (idea.card?.credit ?? setting?.host ?? appName).slice(0, 120);
}

/** The gallery's name for a project's take (the project's `offered by`): the product's own by APP_NAME, another by its host. */
export function galleryName(setting: GallerySetting | null, appName: string): string {
  return (setting?.host ?? appName).slice(0, 120);
}

/** Someone took an entry, a starter or an idea of a gallery: counted where each is counted (the entry's `taken`). */
export function noteTaken(server: Pick<ServerParts, 'library' | 'galleries'>, id: string, taker: string): void {
  const idea = GALLERY_IDEA_ID_PATTERN.exec(id);
  if (idea) server.galleries.store.noteTaken(idea[1]!, idea[2]!);
  else server.library.noteTaken(id, taker);
}

/**
 * The instructions for the assistant a take or an update of an idea delivers, with their SHA-256: only
 * an idea of the product's gallery's, which its maintainers reviewed; null for every other source.
 */
export function ideaPlaybook(idea: IdeaRecord | null): { text: string; sha256: string } | null {
  if (!idea || idea.gallery !== PRODUCT_GALLERY) return null;
  const file = idea.files.find((f) => f.path === PLAYBOOK_FILE);
  return file ? { text: file.content, sha256: playbookSha(file.content) } : null;
}

/**
 * An idea's files as a take or an update writes them: its widget.json with the words of its card
 * (idea.json's `en` and `de`, the languages it has) as `en` and `de`, beside what the idea's own
 * widget.json says there, so that its title follows the page's language as a starter's does.
 */
export function ideaFiles(idea: IdeaRecord): LibraryFile[] {
  const card = idea.card;
  return idea.files.map((file) => {
    if (file.path !== 'widget.json' || !card) return file;
    let raw: unknown;
    try {
      raw = JSON.parse(file.content);
    } catch {
      return file;
    }
    if (!isObject(raw)) return file;
    const out: Record<string, unknown> = { ...raw };
    for (const [lang, text] of [['en', card.en], ['de', card.de]] as const) {
      if (!text) continue;
      const own = isObject(raw[lang]) ? raw[lang] : {};
      out[lang] = { ...own, title: text.title, ...(text.description.trim() ? { description: text.description } : {}) };
    }
    return { path: file.path, content: `${JSON.stringify(out, null, 2)}\n` };
  });
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The files of an entry that a take writes into the tile's folder: all but the example, which is for
 * the gallery's preview only, and the instructions for the assistant, which never go there (ideaPlaybook).
 */
export function takenFiles(files: readonly LibraryFile[]): LibraryFile[] {
  return files.filter((f) => f.path !== 'example.json' && f.path !== PLAYBOOK_FILE && ENTRY_FILE_PATTERN.test(f.path));
}

/** An entry with its files and example (`GET /api/library/:id`), and the hash of the files a take writes, which the take names. */
export function entryFull(view: LibraryEntry, files: readonly LibraryFile[], example: unknown): LibraryEntryFull {
  return { ...view, files: files.map((f) => ({ path: f.path, content: f.content })), example, hash: takenHash(files) };
}

/** example.json as stored, parsed; null when it is not JSON (an entry never has such, the check refuses it). */
export function parsedExample(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Where a copy comes from, as `from` of its widget.json says it: the entry, its version, who offered it. */
export interface CopyFrom {
  entry: string;
  version: number;
  by: string;
  project?: number;
}

/**
 * The widget.json a taker gets: the offered one with `from` set to this entry,
 * its version and the name of who offered it, and `hash`, the hash of the files taken (takenHash),
 * which withRecord gives it. Null when it is no JSON object (never for an entry).
 */
export function widgetJsonWithFrom(text: string, from: CopyFrom & { hash?: string }): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key !== 'from') Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  out.from = {
    entry: from.entry,
    version: from.version,
    by: from.by.slice(0, 120),
    ...(from.project !== undefined ? { project: from.project } : {}),
    ...(from.hash !== undefined ? { hash: from.hash } : {}),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * The files a take or an update writes, with the record of their source in widget.json: `from` and
 * the hash of these files (which leaves `from` out). Null when widget.json is missing or no JSON object.
 */
export function withRecord(files: readonly LibraryFile[], from: CopyFrom): LibraryFile[] | null {
  const taken = takenFiles(files);
  const widgetJson = taken.find((f) => f.path === 'widget.json');
  const manifest = widgetJson ? widgetJsonWithFrom(widgetJson.content, { ...from, hash: takenHash(taken) }) : null;
  if (manifest === null) return null;
  return taken.map((f) => (f.path === 'widget.json' ? { path: f.path, content: manifest } : f));
}
