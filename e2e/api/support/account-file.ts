// What a server keeps of one account, in the file of its own (`users/<number>/data.sqlite`), beside the
// server that may have it open: for what no route answers, and for what has to be there without anybody
// who does it, such as something from long ago or of an agent that is gone. The file's form is kept from
// version to version (docs/architecture/08-concepts.md), so it is no inside.

import { randomInt } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { ChatMessage, Conversation } from './types.ts';

/** A run of an agent as it is kept, as far as tests ask for it. */
export interface KeptRun {
  id: string;
  conversation: Conversation;
  origin: 'chat' | 'routine';
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped';
  agent: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  /** The message it answers. */
  message: string | null;
  session: string;
  startsSession: boolean;
  takenAt: string;
  raw: boolean;
  under: object;
  told: number;
  /** The hash of the token its processes have. */
  token?: string;
  sentBy?: string;
  [more: string]: unknown;
}

let made = 0;

/** A message of the assistant, unless `parts` says otherwise. */
export const aMessage = (text: string, parts: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m_test${++made}`,
  conversation: 'assistant',
  role: 'agent',
  text,
  at: new Date().toISOString(),
  run: null,
  ...parts,
});

/** A run of the assistant that ended well, unless `parts` says otherwise. */
export const aRun = (id: string, parts: Partial<KeptRun> = {}): KeptRun => {
  const at = parts.takenAt ?? new Date().toISOString();
  return {
    id,
    conversation: 'assistant',
    origin: 'chat',
    status: 'done',
    agent: 'claude',
    startedAt: at,
    endedAt: at,
    error: null,
    message: null,
    session: 'cv_test',
    startsSession: false,
    takenAt: at,
    raw: false,
    under: {},
    told: 0,
    ...parts,
  };
};

export class AccountFile {
  readonly path: string;

  /** `id` is the account's number. */
  constructor(dataDir: string, id: string) {
    this.path = path.join(dataDir, 'users', id, 'data.sqlite');
  }

  #open<T>(work: (db: DatabaseSync) => T, readOnly: boolean): T {
    const db = new DatabaseSync(this.path, { readOnly });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      return work(db);
    } finally {
      db.close();
    }
  }

  /** What is read there with this SQL. */
  rows<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.#open((db) => db.prepare(sql).all(...values).map((row) => ({ ...row })), true) as T[];
  }

  /** Every row of every table, by table. */
  everyRow(): Record<string, unknown[]> {
    return this.#open((db) => {
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
      return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
    }, true);
  }

  /** Reads the file, and keeps what it saw of it until the function it gives is called. */
  hold(): () => void {
    const db = new DatabaseSync(this.path, { readOnly: true });
    db.exec('BEGIN');
    db.prepare('SELECT COUNT(*) FROM tiles').get();
    return () => db.close();
  }

  /** The number of whoever is kept as the last writer of a tile, or null. */
  writerOf(tile: string): string | null {
    return this.rows<{ by_id: string | null }>('SELECT by_id FROM tiles WHERE tile = ?', tile)[0]?.by_id ?? null;
  }

  // --- the chat ------------------------------------------------------------------------------

  /** Every message of the account, or of one conversation, the oldest first. */
  messages(conversation?: Conversation): ChatMessage[] {
    return this.rows<{ message: string }>('SELECT message FROM messages WHERE conversation = ?1 OR ?1 IS NULL ORDER BY seq', conversation ?? null).map(({ message }) => JSON.parse(message) as ChatMessage);
  }

  /** The runs with these ids, or all, in the order they were asked for. */
  runs(ids?: readonly string[]): KeptRun[] {
    return this.rows<{ run: string }>('SELECT run FROM runs WHERE ?1 IS NULL OR id IN (SELECT value FROM json_each(?1)) ORDER BY seq', ids ? JSON.stringify(ids) : null).map(({ run }) => JSON.parse(run) as KeptRun);
  }

  /** Puts a run there, or in the place of the one with its id, and messages behind what was said; `key` is what the sender named one. */
  keep(run: KeptRun | null, ...messages: (ChatMessage & { key?: string })[]): void {
    this.#open((db) => {
      if (run)
        db.prepare(
          `INSERT INTO runs (id, conversation, status, routine, ended_at, run) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET status = excluded.status, ended_at = excluded.ended_at, run = excluded.run`,
        ).run(run.id, run.conversation, run.status, (run.routine as { id: string } | undefined)?.id ?? null, run.endedAt === null ? null : Date.parse(run.endedAt), JSON.stringify(run));
      for (const { key, ...message } of messages)
        db.prepare('INSERT INTO messages (id, conversation, role, notice, run, key, message) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          message.id,
          message.conversation,
          message.role,
          message.notice ?? null,
          message.run,
          key ?? null,
          JSON.stringify(message),
        );
    }, false);
  }

  /** Takes every run that ended away, as in an account whose chat came from an archive. */
  forgetRuns(): void {
    this.#open((db) => db.exec('DELETE FROM runs WHERE ended_at IS NOT NULL'), false);
  }

  // --- the records: routines, requests, rules and other small things -------------------------------

  /** The records of one kind (`routine`, `job`, `tile-chat`), in the order they were made. */
  records<T = any>(kind: string): T[] {
    return this.rows<{ record: string }>('SELECT record FROM records WHERE kind = ? ORDER BY seq', kind).map(({ record }) => JSON.parse(record) as T);
  }

  record<T = any>(kind: string, id: string): T | undefined {
    const found = this.rows<{ record: string }>('SELECT record FROM records WHERE kind = ? AND id = ?', kind, id)[0];
    return found && (JSON.parse(found.record) as T);
  }

  /**
   * Puts a record there, or in the place of the one with its id. The server sees it when it next asks for
   * the account's records. `due` is when the server looks at it by itself, which it hears when it starts.
   */
  putRecord(kind: string, id: string, record: object, due: string | null = null): void {
    this.#changeRecords((db) =>
      db
        .prepare('INSERT INTO records (kind, id, due, record) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET due = excluded.due, record = excluded.record')
        .run(kind, id, due === null ? null : Date.parse(due), JSON.stringify(record)),
    );
  }

  /** Changes parts of a record; `due` as for `putRecord`, or as it was. */
  patchRecord(kind: string, id: string, changes: object, due?: string | null): void {
    const record = this.record<object>(kind, id);
    if (!record) throw new Error(`there is no ${kind} ${id}`);
    this.#changeRecords((db) => {
      db.prepare('UPDATE records SET record = ? WHERE kind = ? AND id = ?').run(JSON.stringify({ ...record, ...changes }), kind, id);
      if (due !== undefined) db.prepare('UPDATE records SET due = ? WHERE kind = ? AND id = ?').run(due === null ? null : Date.parse(due), kind, id);
    });
  }

  removeRecord(kind: string, id: string): void {
    this.#changeRecords((db) => db.prepare('DELETE FROM records WHERE kind = ? AND id = ?').run(kind, id));
  }

  #changeRecords(change: (db: DatabaseSync) => unknown): void {
    this.#open((db) => {
      db.exec('BEGIN IMMEDIATE');
      change(db);
      // By a new number the server knows that it has to read them again.
      db.prepare('UPDATE records_version SET version = ?').run(randomInt(1, 2 ** 48 - 1));
      db.exec('COMMIT');
    }, false);
  }

  // --- copies of the notes that the account shows to others --------------------------------------

  /** Each with the entry it is of, the hash of its words, and the words. */
  shownNotes(): { entry: string; sha: string; words: string }[] {
    return this.rows('SELECT entry, sha, words FROM shown ORDER BY entry, sha');
  }

  /** Takes every copy of an entry away. */
  removeShownNote(entry: string): void {
    this.#open((db) => db.prepare('DELETE FROM shown WHERE entry = ?').run(entry), false);
  }

  /** Puts a copy of an entry of the assistant's notes there, whether or not the hash is that of the words. */
  putShownNote(page: string, entry: string, sha: string, words: string): void {
    this.#open((db) => db.prepare('INSERT INTO shown (entry, sha, notes_set, page, words) VALUES (?, ?, NULL, ?, ?)').run(entry, sha, page, words), false);
  }
}
