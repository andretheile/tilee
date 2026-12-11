// Finding widgets by meaning: the hub's side of the embedding service.
//
// EmbedClient talks to the service at EMBED_URL. EmbedIndex keeps the vectors of every widget of
// every account's published snapshot in `widget_vectors`: a widget is embedded again when its
// prepared text (embed-text.ts) or the model changes, and its vectors are deleted when it leaves
// the snapshot and, by the table's foreign key, with the account. The work is queued and sent one
// request at a time, never during an upload: an upload only marks its account and deletes the
// vectors of widgets that left. When the service does not answer, the hub tries again after 5
// seconds, then twice as long each time, at most every 10 minutes. searchWidgets answers
// `POST /api/widgets/search` over the asker's own widgets only.
//
// The library's entries and the gallery's starters have vectors of
// their own, in `library_vectors`, kept apart from the widgets': an entry one, a starter one per
// language. They are offered to every account, so they are compared for every asker; a widget's
// vectors only ever for its owner. A round of the queue looks at them after the accounts.
//
// Nothing of a widget's text or of a request is logged, and no vector leaves the hub.

import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { documentText, PREPARATION_VERSION, type PreparedWidget } from './embed-text.ts';
import { referenceDocuments } from './embed-reference.ts';
import type { LoadedSnapshot, SnapshotStore } from './snapshots.ts';
import type { SearchResult, SearchTask, VectorRows } from './worker.ts';
import { BusyError, TaskError, type HubWorkers } from './workers.ts';
import type { WidgetSnapshot } from './workspace.ts';
import { ENTRY_ID_PATTERN } from './shared/types.ts';

export const EMBED_DIM = 768;
/** How long a search waits for the service before it answers by words. */
export const SEARCH_WAIT_MS = 2500;
/** How long the hub waits for the vectors of one widget, and for the health check. */
const DOCUMENT_WAIT_MS = 120_000;
const HEALTH_WAIT_MS = 5000;
/** Retries when the service does not answer: 5 s at first, doubling, at most every 10 minutes. */
export const RETRY_FIRST_MS = 5000;
export const RETRY_MAX_MS = 10 * 60 * 1000;
/** Texts per request to the service: one, so that a search waits at most for one part. */
const TEXTS_PER_REQUEST = 1;

/**
 * The rule for a match: a widget's score is the cosine of the request and its
 * best part; it is a match when the score is at least `floor` and at least `margin` above the rest,
 * which is the median of the request's scores against the fixed reference set of
 * embed-reference.ts. Both numbers are measured.
 */
interface MatchRule {
  floor: number;
  margin: number;
}
/** EmbeddingGemma 2 (and any model but the hash backend). */
export const MODEL_RULE: MatchRule = { floor: 0.7, margin: 0.09 };
/**
 * The hash backend (EMBED_BACKEND=hash) is a model of its own and has a rule of its own, which only
 * lets tests and development see the plumbing work: texts that share most of their words match.
 */
export const HASH_RULE: MatchRule = { floor: 0.25, margin: 0.1 };
export const MAX_MATCHES = 3;

export function ruleFor(model: string): MatchRule {
  return model === 'hash' ? HASH_RULE : MODEL_RULE;
}

interface EmbedAnswer {
  model: string;
  vectors: Float32Array[];
  truncated: boolean[];
}

class EmbedError extends Error {
  /** `unreachable`, `timeout`, or the service's own code (`loading`, `busy`, `too_large` …). */
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0) {
    super(`the embedding service answered ${code}`);
    this.code = code;
    this.status = status;
  }
}

/** The service at EMBED_URL. Every call has a time limit and never throws anything but EmbedError. */
export class EmbedClient {
  readonly #url: string;
  readonly #fetch: typeof fetch;

  constructor(url: string, fetchFn: typeof fetch = fetch) {
    this.#url = url.replace(/\/+$/, '');
    this.#fetch = fetchFn;
  }

  /** The model the service runs, or null while it loads or does not answer. */
  async health(): Promise<string | null> {
    try {
      const res = await this.#fetch(`${this.#url}/healthz`, { signal: AbortSignal.timeout(HEALTH_WAIT_MS) });
      if (res.status !== 200) {
        await res.body?.cancel();
        return null;
      }
      const body = (await res.json()) as { ok?: unknown; model?: unknown; dim?: unknown };
      return body.ok === true && typeof body.model === 'string' && body.model && body.dim === EMBED_DIM ? body.model : null;
    } catch {
      return null;
    }
  }

  async embed(task: 'query' | 'document', texts: string[], waitMs: number): Promise<EmbedAnswer> {
    let res: Response;
    try {
      res = await this.#fetch(`${this.#url}/v1/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ task, texts }),
        signal: AbortSignal.timeout(waitMs),
      });
    } catch (error) {
      throw new EmbedError((error as Error)?.name === 'TimeoutError' ? 'timeout' : 'unreachable');
    }
    let body: { model?: unknown; dim?: unknown; vectors?: unknown; truncated?: unknown; error?: { code?: unknown } };
    try {
      body = (await res.json()) as typeof body;
    } catch (error) {
      throw new EmbedError((error as Error)?.name === 'TimeoutError' ? 'timeout' : 'invalid_answer', res.status);
    }
    if (res.status !== 200) throw new EmbedError(typeof body?.error?.code === 'string' ? body.error.code : `status_${res.status}`, res.status);
    const vectors = Array.isArray(body.vectors) ? body.vectors : [];
    if (typeof body.model !== 'string' || !body.model || body.dim !== EMBED_DIM || vectors.length !== texts.length) throw new EmbedError('invalid_answer', 200);
    const out: Float32Array[] = [];
    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length !== EMBED_DIM || !vector.every((x) => typeof x === 'number' && Number.isFinite(x))) {
        throw new EmbedError('invalid_answer', 200);
      }
      out.push(normalized(Float32Array.from(vector as number[])));
    }
    const truncated = Array.isArray(body.truncated) ? texts.map((_, i) => (body.truncated as unknown[])[i] === true) : texts.map(() => false);
    return { model: body.model, vectors: out, truncated };
  }
}

/** The vector with length 1 (the service sends them so; this keeps a stored one exact). */
function normalized(v: Float32Array): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] = v[i]! / norm;
  return v;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** 768 32-bit floats, little-endian. */
function vectorBlob(v: Float32Array): Uint8Array {
  const out = new Uint8Array(v.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < v.length; i++) view.setFloat32(i * 4, v[i]!, true);
  return out;
}

export function blobVector(blob: Uint8Array): Float32Array | null {
  if (blob.byteLength !== EMBED_DIM * 4) return null;
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = new Float32Array(EMBED_DIM);
  for (let i = 0; i < EMBED_DIM; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** What `model` a vector is stored under: the service's model and the preparation's version. */
function indexModel(serviceModel: string): string {
  return `${serviceModel}+${PREPARATION_VERSION}`;
}

/** One vector's place of the library: an entry (`lang` '') or a starter in one language, with a key that changes with its text. */
export interface LibrarySlot {
  id: string;
  lang: string;
  key: string;
}

/** What the index embeds of the library: the entries and starters that are visible. */
export interface LibrarySource {
  slots(): LibrarySlot[];
  /** The text of a slot: title and description, and the page (index.html). Null when it is gone. */
  text(id: string, lang: string): { title: string; description: string; html: string | null } | null;
}

interface EmbedIndexOptions {
  db: DatabaseSync;
  snapshots: Pick<SnapshotStore, 'get'>;
  client: EmbedClient;
  /** Every account, for the backfill at start. */
  users: () => string[];
  now?: () => number;
  /** Only counts and codes, never a text. */
  log?: (line: string) => void;
  /** Timers: 0 starts none, and tests drive the index with tick() (default on). */
  timers?: boolean;
  /** The library's entries and starters; none without it. */
  library?: LibrarySource;
  /** Where a widget's text is prepared and a search compared, beside the main loop. */
  workers: HubWorkers;
}

/** The vectors of the library's entries and starters of one model, in one buffer the workers share. */
interface LibraryMatrix {
  model: string;
  /** The entry or starter of each group. */
  ids: string[];
  rows: VectorRows;
}

/** Rows of `library_vectors` read at a time when the matrix is made, so that the main loop answers others in between. */
const MATRIX_CHUNK = 256;
const LITTLE_ENDIAN = os.endianness() === 'LE';

/** A vector as stored (768 32-bit floats, little-endian) into `out` at row `row`; false when it is not one. */
function copyVector(blob: Uint8Array, out: Float32Array, row: number): boolean {
  if (blob.byteLength !== EMBED_DIM * 4) return false;
  if (LITTLE_ENDIAN) {
    new Uint8Array(out.buffer, out.byteOffset + row * EMBED_DIM * 4, EMBED_DIM * 4).set(blob);
  } else {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    for (let i = 0; i < EMBED_DIM; i++) out[row * EMBED_DIM + i] = view.getFloat32(i * 4, true);
  }
  return true;
}

const NO_ROWS: VectorRows = { vectors: new Float32Array(0), group: new Int32Array(0), groups: 0 };

/** The index of every account's published widgets, and the queue that keeps it current. */
export class EmbedIndex {
  readonly #db: DatabaseSync;
  readonly #snapshots: Pick<SnapshotStore, 'get'>;
  readonly #client: EmbedClient;
  readonly #users: () => string[];
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #timers: boolean;
  /** The model the service last answered with, else null; kept while the service is away, so that another model after a restart is noticed. */
  #model: string | null = null;
  /** Whether the service answered the last round. */
  #ready = false;
  /** The reference set's vectors for the current model (embed-reference.ts), in one buffer the workers share. */
  #reference: Float32Array | null = null;
  /** The library's vectors of the current model, for the searches (compared in a worker); null until a round made it. */
  #matrix: LibraryMatrix | null = null;
  /** The library's vectors changed since the matrix was made: a search goes by words until the round made it again. */
  #matrixStale = true;
  /**
   * A widget or a slot of the library whose text the preparation could not finish within its time,
   * by what its text depends on: counted as one the service refused, and not prepared
   * again until it changes.
   */
  readonly #unpreparable = new Map<string, string>();
  readonly #workers: HubWorkers;
  /**
   * Accounts whose published widgets must be compared with their vectors, in the order marked, each
   * with how often it was marked: a mark that arrives while its account is worked on stays.
   */
  readonly #dirty = new Map<string, number>();
  /** What each widget's files gave when they were last prepared, so that unchanged ones are not prepared again. */
  readonly #prepared = new Map<string, { key: string; hash: string; parts: number }>();
  /** A widget the service refused (400, 413), by its prepared text's hash: not tried again until it changes. */
  readonly #refused = new Map<string, string>();
  readonly #library: LibrarySource | null;
  /** What each slot of the library gave when it was last prepared: its key and the hash of its text. */
  readonly #libraryPrepared = new Map<string, { key: string; hash: string }>();
  /** The slots that have a vector of the current model (or that the service refused), with the key it was made for. */
  readonly #libraryCurrent = new Map<string, string>();
  #retryMs = RETRY_FIRST_MS;
  #timer: NodeJS.Timeout | null = null;
  #working = false;
  #closed = false;

  constructor(options: EmbedIndexOptions) {
    this.#db = options.db;
    this.#snapshots = options.snapshots;
    this.#client = options.client;
    this.#users = options.users;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? ((line) => console.error(line));
    this.#timers = options.timers !== false;
    this.#library = options.library ?? null;
    this.#workers = options.workers;
    // At start every account is looked at: widgets without a vector of the current model and
    // preparation are queued, in the background.
    for (const user of this.#users()) this.#mark(user);
    this.#schedule(0);
  }

  #mark(user: string): void {
    this.#dirty.set(user, (this.#dirty.get(user) ?? 0) + 1);
  }

  /** The model of the service while it is ready, else null. */
  get model(): string | null {
    return this.#ready ? this.#model : null;
  }

  /** How many accounts wait to be embedded (tests, and `hub admin load`). */
  get pending(): number {
    return this.#dirty.size;
  }

  /** Whether a round works now (`hub admin load`). */
  get working(): boolean {
    return this.#working;
  }

  /**
   * A published snapshot arrived. Deletes the vectors of widgets that left it at once,
   * and marks the account; embedding follows in the background. Never throws, never waits.
   */
  published(user: string, current: LoadedSnapshot): void {
    try {
      const keep = new Set(Object.keys(current.snapshot.widgets));
      for (const { widget } of this.#db.prepare('SELECT DISTINCT widget FROM widget_vectors WHERE user_id = ?').all(user) as { widget: string }[]) {
        if (!keep.has(widget)) this.#db.prepare('DELETE FROM widget_vectors WHERE user_id = ? AND widget = ?').run(user, widget);
      }
      for (const memory of [this.#refused, this.#prepared, this.#unpreparable]) {
        for (const key of memory.keys()) {
          if (key.startsWith(`${user}/`) && !keep.has(key.slice(user.length + 1))) memory.delete(key);
        }
      }
    } catch (error) {
      this.#log(`embed.delete-failed ${user} ${(error as Error).name}`);
    }
    this.#mark(user);
    // At once, also when only the look every 10 minutes is waiting; a round that is going takes it.
    if (!this.#working) this.#schedule(0);
  }

  /** The library changed (an entry offered, withdrawn, removed; a starter hidden): embedding follows in the background. */
  libraryChanged(): void {
    if (!this.#working) this.#schedule(0);
  }

  /**
   * An entry is gone: what the index keeps of it in memory goes at once,
   * as its vector went with it in the database. A round would drop it too; a withdrawal should not wait.
   */
  forgetEntry(id: string): void {
    for (const memory of [this.#libraryPrepared, this.#libraryCurrent]) for (const slot of [...memory.keys()]) if (slot.startsWith(`${id}\n`)) memory.delete(slot);
    for (const memory of [this.#refused, this.#unpreparable]) for (const key of [...memory.keys()]) if (key.startsWith(`library/${id}\n`)) memory.delete(key);
  }

  /**
   * What the index keeps in memory of a deleted account's widgets goes; its
   * vectors went with its row.
   */
  forget(user: string): void {
    this.#dirty.delete(user);
    for (const memory of [this.#refused, this.#prepared, this.#unpreparable]) for (const key of [...memory.keys()]) if (key.startsWith(`${user}/`)) memory.delete(key);
  }

  /** How many slots of the library the index keeps something of in memory (tests). */
  libraryKept(): number {
    const refused = [...this.#refused.keys(), ...this.#unpreparable.keys()].filter((k) => k.startsWith('library/')).length;
    return this.#libraryPrepared.size + this.#libraryCurrent.size + refused;
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule(ms: number): void {
    if (this.#closed || !this.#timers) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.tick();
    }, ms);
    this.#timer.unref();
  }

  /**
   * One round of work: learns the model, embeds the reference set, then the widgets of the marked
   * accounts, one request at a time. Resolves when there is nothing more to do or the service did
   * not answer (then it is tried again later). Tests call it directly.
   */
  async tick(): Promise<void> {
    if (this.#working || this.#closed) return;
    this.#working = true;
    let failed = false;
    try {
      // Every round asks which model runs: a service that was replaced runs another one perhaps.
      const model = await this.#client.health();
      if (!model) throw new EmbedError('loading');
      this.#useModel(model);
      this.#ready = true;
      if (!this.#reference) await this.#embedReference();
      while (this.#dirty.size > 0 && !this.#closed) {
        const [user, marks] = this.#dirty.entries().next().value as [string, number];
        await this.#reconcile(user);
        // Marked again meanwhile: it stays, and is looked at again.
        if (this.#dirty.get(user) === marks) this.#dirty.delete(user);
      }
      if (this.#library && !this.#closed) await this.#reconcileLibrary();
      this.#retryMs = RETRY_FIRST_MS;
    } catch (error) {
      failed = true;
      // The hub is closing: the workers refused what was on its way.
      if (this.#closed) return;
      const code = error instanceof EmbedError ? error.code : error instanceof BusyError ? `busy_${error.reason}` : (error as Error).name;
      this.#log(`embed.retry in ${Math.round(this.#retryMs / 1000)} s: ${code}`);
      if (error instanceof EmbedError && (error.code === 'unreachable' || error.code === 'loading')) {
        // Searches answer by words until it is back; its model is asked again then.
        this.#ready = false;
      }
    } finally {
      this.#working = false;
    }
    if (failed) {
      this.#schedule(this.#retryMs);
      this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MAX_MS);
    } else {
      // More to do at once, or a look at the service every 10 minutes.
      this.#schedule(this.#dirty.size > 0 ? 0 : RETRY_MAX_MS);
    }
  }

  /** A model answered that is not the one known: everything is embedded again, by that model. */
  #useModel(model: string): void {
    if (this.#model === model) return;
    const known = this.#model !== null;
    this.#model = model;
    this.#reference = null;
    this.#matrix = null;
    this.#matrixStale = true;
    this.#libraryCurrent.clear();
    if (known) for (const user of this.#users()) this.#mark(user);
  }

  async #embedReference(): Promise<void> {
    const texts = referenceDocuments();
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 16) {
      const answer = await this.#client.embed('document', texts.slice(i, i + 16), DOCUMENT_WAIT_MS);
      if (answer.model !== this.#model) {
        this.#useModel(answer.model);
        throw new EmbedError('model_changed');
      }
      vectors.push(...answer.vectors);
    }
    const packed = new Float32Array(new SharedArrayBuffer(vectors.length * EMBED_DIM * 4));
    vectors.forEach((v, i) => packed.set(v, i * EMBED_DIM));
    this.#reference = packed;
  }

  /**
   * A widget's or a slot's text for the index, prepared in a worker. Null when the
   * preparation could not finish within its time or failed on this text: then it counts as a text
   * the service refused, until `key` changes. Waiting too long for a worker fails the round, which is
   * tried again later.
   */
  async #prepare(memoryKey: string, key: string, name: string, manifest: { title?: unknown; description?: unknown }, html: string | null): Promise<PreparedWidget | null> {
    try {
      return await this.#workers.run<PreparedWidget>('prepare', { name, title: manifest.title, description: manifest.description, html });
    } catch (error) {
      if (error instanceof TaskError || (error instanceof BusyError && (error.reason === 'time' || error.reason === 'ended'))) {
        this.#unpreparable.set(memoryKey, key);
        this.#log(`embed.unpreparable ${memoryKey.startsWith('library/') ? 'library' : memoryKey.slice(0, memoryKey.indexOf('/'))} ${error instanceof BusyError ? error.reason : 'failed'}`);
        return null;
      }
      throw error;
    }
  }

  /** Compares an account's published widgets with their vectors, and embeds what changed. */
  async #reconcile(user: string): Promise<void> {
    const model = this.#model;
    if (!model) throw new EmbedError('loading');
    const target = indexModel(model);
    // A snapshot that could not be read now (the workers too busy) is not one without widgets: the round is tried again.
    const loaded = await this.#snapshots.get(user, 'published').catch((error: unknown) => {
      if (error instanceof BusyError) throw error;
      return null;
    });
    const widgets = loaded?.snapshot.widgets ?? {};
    const stored = new Map<string, { hash: string; model: string; parts: number }>();
    for (const row of this.#db.prepare('SELECT widget, text_hash, model, COUNT(*) AS parts FROM widget_vectors WHERE user_id = ? GROUP BY widget, text_hash, model').all(user) as {
      widget: string;
      text_hash: string;
      model: string;
      parts: number;
    }[]) {
      stored.set(row.widget, { hash: row.text_hash, model: row.model, parts: row.parts });
    }
    for (const widget of stored.keys()) {
      if (!(widget in widgets)) this.#db.prepare('DELETE FROM widget_vectors WHERE user_id = ? AND widget = ?').run(user, widget);
    }
    for (const [name, widget] of Object.entries(widgets)) {
      if (this.#closed) return;
      const have = stored.get(name);
      // A widget whose files did not change since they were prepared is not prepared again.
      const known = this.#prepared.get(`${user}/${name}`);
      const key = preparedKey(widget);
      if (known?.key === key && have?.hash === known.hash && have.model === target && have.parts === known.parts) continue;
      if (this.#unpreparable.get(`${user}/${name}`) === key) continue;
      // Preparing up to 1 MB of a page takes a while: a worker does it.
      const prepared = await this.#prepare(`${user}/${name}`, key, name, widget.manifest, loaded?.html.get(name) ?? null);
      if (!prepared) continue;
      this.#unpreparable.delete(`${user}/${name}`);
      this.#prepared.set(`${user}/${name}`, { key, hash: prepared.hash, parts: prepared.parts.length });
      if (have && have.hash === prepared.hash && have.model === target && have.parts === prepared.parts.length) continue;
      if (this.#refused.get(`${user}/${name}`) === prepared.hash) continue;
      const vectors: Float32Array[] = [];
      const texts = prepared.parts.map((part) => documentText(prepared.title, part));
      try {
        for (let i = 0; i < texts.length; i += TEXTS_PER_REQUEST) {
          const answer = await this.#client.embed('document', texts.slice(i, i + TEXTS_PER_REQUEST), DOCUMENT_WAIT_MS);
          if (answer.model !== model) {
            this.#useModel(answer.model);
            throw new EmbedError('model_changed');
          }
          vectors.push(...answer.vectors);
        }
      } catch (error) {
        // A text the service refuses is not sent again until it changes; anything else is tried again.
        if (error instanceof EmbedError && (error.status === 400 || error.status === 413)) {
          this.#refused.set(`${user}/${name}`, prepared.hash);
          // The account and the code only: a widget's name can say what it is about too.
          this.#log(`embed.refused ${user} ${error.code}`);
          continue;
        }
        throw error;
      }
      // The snapshot may have changed while the service worked: store only what is still current.
      const now = await this.#snapshots.get(user, 'published').catch((error: unknown) => {
        if (error instanceof BusyError) throw error;
        return null;
      });
      const still = now?.snapshot.widgets[name];
      if (!still || preparedKey(still) !== key) {
        this.#mark(user);
        continue;
      }
      this.#store(user, name, prepared.hash, target, vectors);
    }
  }

  #store(user: string, widget: string, hash: string, model: string, vectors: Float32Array[]): void {
    const at = new Date(this.#now()).toISOString();
    try {
      this.#db.exec('BEGIN IMMEDIATE');
      try {
        this.#db.prepare('DELETE FROM widget_vectors WHERE user_id = ? AND widget = ?').run(user, widget);
        const insert = this.#db.prepare('INSERT INTO widget_vectors (user_id, widget, part, text_hash, model, vector, embedded_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
        vectors.forEach((v, part) => insert.run(user, widget, part, hash, model, vectorBlob(v), at));
        this.#db.exec('COMMIT');
      } catch (error) {
        this.#db.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      // The account was deleted meanwhile (the foreign key refuses), or the database is busy: the
      // next upload or start looks again.
      this.#log(`embed.store-failed ${user} ${(error as Error).name}`);
    }
  }

  /**
   * Compares the library's visible slots with their vectors: deletes the
   * vectors of what is gone (withdrawn, removed, hidden), embeds what has none of the current model.
   */
  async #reconcileLibrary(): Promise<void> {
    const model = this.#model;
    const source = this.#library;
    if (!model || !source) return;
    const target = indexModel(model);
    const slots = source.slots();
    const wanted = new Set(slots.map((s) => slotKey(s.id, s.lang)));
    const stored = new Map<string, { hash: string; model: string }>();
    for (const row of this.#db.prepare('SELECT entry_id, lang, text_hash, model FROM library_vectors').all() as { entry_id: string; lang: string; text_hash: string; model: string }[]) {
      const slot = slotKey(row.entry_id, row.lang);
      if (!wanted.has(slot)) {
        this.#db.prepare('DELETE FROM library_vectors WHERE entry_id = ? AND lang = ?').run(row.entry_id, row.lang);
        this.#matrixStale = true;
      } else stored.set(slot, { hash: row.text_hash, model: row.model });
    }
    // What the index keeps in memory of a slot that is gone, goes too.
    for (const memory of [this.#libraryCurrent, this.#libraryPrepared]) for (const slot of [...memory.keys()]) if (!wanted.has(slot)) memory.delete(slot);
    for (const memory of [this.#refused, this.#unpreparable]) {
      for (const key of [...memory.keys()]) if (key.startsWith('library/') && !wanted.has(key.slice('library/'.length))) memory.delete(key);
    }
    for (const { id, lang, key } of slots) {
      if (this.#closed) return;
      const slot = slotKey(id, lang);
      if (this.#unpreparable.get(`library/${slot}`) === key) {
        this.#libraryCurrent.set(slot, key);
        continue;
      }
      // What a slot's text gives is prepared again only when its key (its version) changed.
      let known = this.#libraryPrepared.get(slot);
      let prepared: PreparedWidget | null = null;
      if (known?.key !== key) {
        const text = source.text(id, lang);
        if (!text) continue;
        prepared = await this.#prepare(`library/${slot}`, key, id, { title: text.title, description: text.description }, text.html);
        if (!prepared) {
          this.#libraryCurrent.set(slot, key);
          continue;
        }
        known = { key, hash: prepared.hash };
        this.#libraryPrepared.set(slot, known);
      }
      const have = stored.get(slot);
      if ((have && have.hash === known.hash && have.model === target) || this.#refused.get(`library/${slot}`) === known.hash) {
        this.#libraryCurrent.set(slot, key);
        continue;
      }
      this.#libraryCurrent.delete(slot);
      if (!prepared) {
        const text = source.text(id, lang);
        if (!text) continue;
        prepared = await this.#prepare(`library/${slot}`, key, id, { title: text.title, description: text.description }, text.html);
        if (!prepared) {
          this.#libraryCurrent.set(slot, key);
          continue;
        }
      }
      let vector: Float32Array;
      try {
        const answer = await this.#client.embed('document', [documentText(prepared.title, prepared.parts[0] ?? '')], DOCUMENT_WAIT_MS);
        if (answer.model !== model) {
          this.#useModel(answer.model);
          throw new EmbedError('model_changed');
        }
        vector = answer.vectors[0]!;
      } catch (error) {
        if (error instanceof EmbedError && (error.status === 400 || error.status === 413)) {
          this.#refused.set(`library/${slot}`, prepared.hash);
          this.#libraryCurrent.set(slot, key);
          this.#log(`embed.refused library ${error.code}`);
          continue;
        }
        throw error;
      }
      // Still there, with the same text? (An offer or a withdrawal may have come meanwhile.)
      if (!source.slots().some((s) => s.id === id && s.lang === lang && s.key === key)) continue;
      try {
        this.#db
          .prepare(
            `INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at, entry_ref) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (entry_id, lang) DO UPDATE SET text_hash = excluded.text_hash, model = excluded.model, vector = excluded.vector, embedded_at = excluded.embedded_at, entry_ref = excluded.entry_ref`,
          )
          // A person's entry's vector is linked to the entry, and goes with it and with its account;
          // a starter's and a gallery idea's are nobody's.
          .run(id, lang, prepared.hash, target, vectorBlob(vector), new Date(this.#now()).toISOString(), ENTRY_ID_PATTERN.test(id) ? id : null);
        this.#matrixStale = true;
        this.#libraryCurrent.set(slot, key);
      } catch (error) {
        this.#log(`embed.store-failed library ${(error as Error).name}`);
      }
    }
    if (this.#closed) return;
    if (this.#matrixStale || this.#matrix?.model !== target) await this.#loadMatrix(target);
  }

  /**
   * The library's vectors of `model` into one buffer the workers share, read in pieces
   * so that the main loop answers others in between; a search compares a request with all of them
   * in a worker, and the main loop reads none of them for it.
   */
  async #loadMatrix(model: string): Promise<void> {
    this.#matrixStale = false;
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM library_vectors WHERE model = ?').get(model) as { n: number }).n;
    let capacity = Math.max(1, count);
    let vectors = new Float32Array(new SharedArrayBuffer(capacity * EMBED_DIM * 4));
    let group = new Int32Array(new SharedArrayBuffer(capacity * 4));
    const ids: string[] = [];
    const index = new Map<string, number>();
    let rows = 0;
    let after: [string, string] = ['', ''];
    const next = this.#db.prepare(
      'SELECT entry_id, lang, vector FROM library_vectors WHERE model = ? AND (entry_id > ? OR (entry_id = ? AND lang > ?)) ORDER BY entry_id, lang LIMIT ?',
    );
    for (;;) {
      const chunk = next.all(model, after[0], after[0], after[1], MATRIX_CHUNK) as { entry_id: string; lang: string; vector: Uint8Array }[];
      for (const row of chunk) {
        if (rows === capacity) {
          // Stored meanwhile: the buffer grows.
          capacity *= 2;
          const more = new Float32Array(new SharedArrayBuffer(capacity * EMBED_DIM * 4));
          more.set(vectors);
          vectors = more;
          const moreGroup = new Int32Array(new SharedArrayBuffer(capacity * 4));
          moreGroup.set(group);
          group = moreGroup;
        }
        if (!copyVector(row.vector, vectors, rows)) continue;
        let g = index.get(row.entry_id);
        if (g === undefined) {
          g = ids.length;
          ids.push(row.entry_id);
          index.set(row.entry_id, g);
        }
        group[rows++] = g;
      }
      if (chunk.length < MATRIX_CHUNK || this.#closed) break;
      const last = chunk[chunk.length - 1]!;
      after = [last.entry_id, last.lang];
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.#matrix = { model, ids, rows: { vectors: vectors.subarray(0, rows * EMBED_DIM), group: group.subarray(0, rows), groups: ids.length } };
  }

  /**
   * Whether every visible slot of the library has a vector of the current model (until then a
   * search is answered by words). A slot that has none asks for a round.
   */
  libraryReady(): boolean {
    if (!this.#library) return true;
    const model = this.#model;
    const ready =
      model !== null &&
      !this.#matrixStale &&
      this.#matrix?.model === indexModel(model) &&
      this.#library.slots().every((s) => this.#libraryCurrent.get(slotKey(s.id, s.lang)) === s.key);
    if (!ready && !this.#working) this.#schedule(0);
    return ready;
  }

  /** Whether the service refused this widget's text, or its preparation could not finish (it then counts as indexed for a search). */
  refusedNow(user: string, widget: string): boolean {
    return this.#refused.has(`${user}/${widget}`) || this.#unpreparable.has(`${user}/${widget}`);
  }

  /** The asker's own vectors of `model`, read for one search: at most 200 widgets of up to 4 parts. */
  #ownRows(user: string, model: string): { names: string[]; rows: VectorRows } {
    const found = this.#db.prepare('SELECT widget, vector FROM widget_vectors WHERE user_id = ? AND model = ?').all(user, model) as unknown as { widget: string; vector: Uint8Array }[];
    const vectors = new Float32Array(found.length * EMBED_DIM);
    const group = new Int32Array(found.length);
    const names: string[] = [];
    const index = new Map<string, number>();
    let rows = 0;
    for (const row of found) {
      if (!copyVector(row.vector, vectors, rows)) continue;
      let g = index.get(row.widget);
      if (g === undefined) {
        g = names.length;
        names.push(row.widget);
        index.set(row.widget, g);
      }
      group[rows++] = g;
    }
    return { names, rows: { vectors: vectors.subarray(0, rows * EMBED_DIM), group: group.subarray(0, rows), groups: names.length } };
  }

  /**
   * Compares a search request with the asker's own vectors (when `withOwn`) and with the library's,
   * by the rule for a match (MatchRule), in a worker: every own widget's score (of its best part),
   * the entries and starters that match (of their better language), and the rest the rule measures
   * against. Null before the reference set is embedded. Rejects with BusyError when the workers have
   * too many searches waiting.
   */
  async compare(user: string, query: Float32Array, withOwn: boolean, rule: MatchRule): Promise<{ own: Map<string, number>; library: Map<string, number>; rest: number } | null> {
    const model = this.#model;
    const reference = this.#reference;
    if (!model || !reference) return null;
    const target = indexModel(model);
    const own = withOwn ? this.#ownRows(user, target) : { names: [] as string[], rows: NO_ROWS };
    const matrix = this.#matrix?.model === target ? this.#matrix : null;
    const task: SearchTask = { query, own: own.rows, library: matrix?.rows ?? NO_ROWS, reference, floor: rule.floor, margin: rule.margin };
    // The own vectors were read for this search alone: they move to the worker rather than being copied.
    const result = await this.#workers.run<SearchResult>('search', task, withOwn ? [own.rows.vectors.buffer as ArrayBuffer, own.rows.group.buffer as ArrayBuffer] : []);
    const ownScores = new Map<string, number>();
    own.names.forEach((name, g) => {
      const score = result.own[g]!;
      if (score !== -Infinity) ownScores.set(name, score);
    });
    const library = new Map<string, number>();
    for (const [g, score] of result.library) {
      const id = matrix?.ids[g];
      if (id !== undefined) library.set(id, score);
    }
    return { own: ownScores, library, rest: result.rest };
  }

  /** Embeds a search request, within SEARCH_WAIT_MS; null when the service is not there in time. */
  async embedQuery(q: string, waitMs = SEARCH_WAIT_MS): Promise<{ vector: Float32Array; model: string } | null> {
    if (!this.#ready || !this.#model || !this.#reference) return null;
    try {
      const answer = await this.#client.embed('query', [q], waitMs);
      if (answer.model !== this.#model) {
        // The service was replaced: its vectors cannot be compared with the stored ones.
        this.#useModel(answer.model);
        this.#schedule(0);
        return null;
      }
      return { vector: answer.vectors[0]!, model: answer.model };
    } catch {
      return null;
    }
  }
}

/** What a widget's prepared text depends on: its page (by its revision), its title and its description. */
function preparedKey(widget: WidgetSnapshot): string {
  return `${PREPARATION_VERSION}\u0000${widget.revision}\u0000${widget.manifest.title}\u0000${widget.manifest.description ?? ''}\u0000${widget.manifest.kind ?? ''}`;
}

function slotKey(id: string, lang: string): string {
  return `${id}\n${lang}`;
}

/** The median of a list of numbers. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
