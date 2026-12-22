// Tile chats: a chat with the assistant for one tile, or for a folder and its tiles, beside the
// board's assistant. Each is a conversation of the assistant's mode (`assistant:<key>`, the tile's
// name or the folder's key) with its
// own messages and agent session (chat.ts); its assistant runs wait in the one queue of the
// account's assistant runs. This file keeps the rows of table tile_chats: the title, an id that is
// new for every opening (so that work begun for one opening is never taken for the next), and the
// topic it has in the paired Telegram chat when the server's bot has topics on (channels.ts makes
// the topics, and marks one as removed when its tile chat is), and the agent session that was told
// which tile it is about. At most TILE_CHATS_MAX per account.
//
// A tile chat stays when its tile or folder leaves the board (the tile may come back from the
// history); a tile or folder of the same name that comes back continues it.

import { CONTROL_OR_INVISIBLE } from '@tilee/rules/text';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { notSuspended } from './accounts.ts';
import { TILE_CHAT_TITLE_MAX, TILE_CHATS_MAX, WIDGET_NAME_PATTERN } from './shared/types.ts';

/** A row of tile_chats. */
export interface TileChatRow {
  widget: string;
  /** New for every opening of the tile's chat. */
  id: string;
  title: string;
  createdAt: string;
  /** Its topic in the paired Telegram chat, once one was made. */
  threadId: number | null;
  /** No new try to make its topic before this time (ms). */
  topicAfter: number;
  /** The agent session whose first run that started was told which tile it is about. */
  introducedSession: string | null;
}

interface StoredRow {
  widget: string;
  id: string;
  title: string;
  created_at: string;
  telegram_thread_id: number | null;
  topic_after: number;
  introduced_session: string | null;
}

const INVISIBLE_RUNS = new RegExp(`${CONTROL_OR_INVISIBLE.source}+`, 'g');

const COLUMNS = 'widget, id, title, created_at, telegram_thread_id, topic_after, introduced_session';

function rowOf(r: StoredRow): TileChatRow {
  return { widget: r.widget, id: r.id, title: r.title, createdAt: r.created_at, threadId: r.telegram_thread_id, topicAfter: r.topic_after, introducedSession: r.introduced_session };
}

/** A tile chat's title: one line without control characters, at most TILE_CHAT_TITLE_MAX characters; `fallback` when nothing is left. */
export function cleanTileChatTitle(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(INVISIBLE_RUNS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = [...cleaned].slice(0, TILE_CHAT_TITLE_MAX).join('').trim();
  return text || fallback;
}

/** The name a removed tile chat's Telegram topic gets: its title and a word that says it was removed, in the person's language. */
export function removedTopicName(title: string, language: string | null): string {
  return [...(language === 'de' ? `${title} (entfernt)` : `${title} (removed)`)].slice(0, 128).join('');
}

const isThread = (value: number | null): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export class TileChatStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #changed: (user: string) => void;

  constructor(options: { db: DatabaseSync; now?: () => number; changed?: (user: string) => void }) {
    this.#db = options.db;
    this.#now = options.now ?? Date.now;
    this.#changed = options.changed ?? (() => {});
  }

  /** The account's tile chats, oldest first; two of the same millisecond in the order they were opened. */
  list(user: string): TileChatRow[] {
    return (this.#db.prepare(`SELECT ${COLUMNS} FROM tile_chats WHERE user_id = ? ORDER BY created_at, rowid`).all(user) as unknown as StoredRow[]).map(rowOf);
  }

  get(user: string, widget: string): TileChatRow | null {
    if (!WIDGET_NAME_PATTERN.test(widget)) return null;
    const row = this.#db.prepare(`SELECT ${COLUMNS} FROM tile_chats WHERE user_id = ? AND widget = ?`).get(user, widget) as StoredRow | undefined;
    return row ? rowOf(row) : null;
  }

  /** The tile chat whose topic this is, looked up only among the account's own. */
  byThread(user: string, threadId: number): TileChatRow | null {
    if (!isThread(threadId)) return null;
    const row = this.#db.prepare(`SELECT ${COLUMNS} FROM tile_chats WHERE user_id = ? AND telegram_thread_id = ?`).get(user, threadId) as StoredRow | undefined;
    return row ? rowOf(row) : null;
  }

  /**
   * Opens the tile's chat, or finds it open: a second request for the same tile, however quick,
   * finds the first one's row. `too_many` at TILE_CHATS_MAX.
   */
  open(user: string, widget: string, title: string): { ok: true; created: boolean; chat: TileChatRow } | { ok: false; reason: 'invalid_widget' | 'too_many' } {
    if (!WIDGET_NAME_PATTERN.test(widget)) return { ok: false, reason: 'invalid_widget' };
    const existing = this.get(user, widget);
    if (existing) return { ok: true, created: false, chat: existing };
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM tile_chats WHERE user_id = ?').get(user) as { n: number }).n;
    if (count >= TILE_CHATS_MAX) return { ok: false, reason: 'too_many' };
    const chat: TileChatRow = {
      widget,
      id: `tc_${randomBytes(9).toString('base64url')}`,
      title: cleanTileChatTitle(title, widget),
      createdAt: new Date(this.#now()).toISOString(),
      threadId: null,
      topicAfter: 0,
      introducedSession: null,
    };
    const added = this.#db
      .prepare('INSERT OR IGNORE INTO tile_chats (user_id, widget, id, title, created_at, telegram_thread_id, topic_after) VALUES (?, ?, ?, ?, ?, NULL, 0)')
      .run(user, widget, chat.id, chat.title, chat.createdAt).changes;
    if (added === 0) {
      const other = this.get(user, widget);
      if (other) return { ok: true, created: false, chat: other };
    }
    this.#changed(user);
    return { ok: true, created: true, chat };
  }

  /** Takes the row away; what was in it, or null when there was none. */
  remove(user: string, widget: string): TileChatRow | null {
    const existing = this.get(user, widget);
    if (!existing) return null;
    this.#db.prepare('DELETE FROM tile_chats WHERE user_id = ? AND id = ?').run(user, existing.id);
    this.#changed(user);
    return existing;
  }

  /** Keeps the topic made for this opening of the chat; false when the chat was removed or opened anew meanwhile, or has one. */
  setThread(user: string, id: string, threadId: number): boolean {
    if (!isThread(threadId)) return false;
    const changed = this.#db.prepare('UPDATE tile_chats SET telegram_thread_id = ? WHERE user_id = ? AND id = ? AND telegram_thread_id IS NULL').run(threadId, user, id).changes;
    if (changed > 0) this.#changed(user);
    return changed > 0;
  }

  /** The topic is gone (deleted in Telegram): the chat gets a new one when topics are on. */
  forgetThread(user: string, threadId: number): void {
    const changed = this.#db.prepare('UPDATE tile_chats SET telegram_thread_id = NULL, topic_after = 0 WHERE user_id = ? AND telegram_thread_id = ?').run(user, threadId).changes;
    if (changed > 0) this.#changed(user);
  }

  /** The run that started in `session` was told which tile the chat is about. */
  introduced(user: string, widget: string, session: string): void {
    this.#db.prepare('UPDATE tile_chats SET introduced_session = ? WHERE user_id = ? AND widget = ?').run(session, user, widget);
  }

  /** A failed try to make its topic: none again before `after`. */
  waitForTopic(user: string, id: string, after: number): void {
    this.#db.prepare('UPDATE tile_chats SET topic_after = ? WHERE user_id = ? AND id = ?').run(after, user, id);
  }

  /** The chat the topics were in is no longer the account's: no tile chat keeps one. */
  forgetThreads(user: string): void {
    const changed = this.#db.prepare('UPDATE tile_chats SET telegram_thread_id = NULL, topic_after = 0 WHERE user_id = ? AND telegram_thread_id IS NOT NULL').run(user).changes;
    if (changed > 0) this.#changed(user);
  }

  /**
   * Tile chats of paired accounts that have no topic and may try for one now. A suspended account's
   * are left out here, so that they never stand in the way of the others'.
   */
  waitingForTopics(now: number, limit: number): (TileChatRow & { user: string; chatId: string })[] {
    const rows = this.#db
      .prepare(
        `SELECT t.user_id, l.chat_id, t.widget, t.id, t.title, t.created_at, t.telegram_thread_id, t.topic_after, t.introduced_session
           FROM tile_chats t JOIN channel_links l ON l.user_id = t.user_id AND l.channel = 'telegram' AND l.chat_id IS NOT NULL
           JOIN users u ON u.id = t.user_id
          WHERE t.telegram_thread_id IS NULL AND t.topic_after <= ? AND ${notSuspended('u')}
          ORDER BY t.created_at LIMIT ?`,
      )
      .all(now, limit) as unknown as (StoredRow & { user_id: string; chat_id: string })[];
    return rows.map((r) => ({ ...rowOf(r), user: r.user_id, chatId: r.chat_id }));
  }
}
