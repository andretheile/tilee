// Tile chats: a chat with the assistant for one tile, or for a folder and its tiles, beside the
// board's assistant. Each is a conversation of the assistant's mode (`assistant:<key>`, the tile's
// name or the folder's key) with its
// own messages and agent session (chat.ts); its assistant runs wait in the one queue of the
// account's assistant runs. Kept of it here, among the account's records: the title, an id that is
// new for every opening (so that work begun for one opening is never taken for the next), the
// topic it has in the paired Telegram chat when the server's bot has topics on (channels.ts makes
// the topics, and marks one as removed when its tile chat is), and the agent session that was told
// which tile it is about. At most TILE_CHATS_MAX per account.
//
// A tile chat stays when its tile or folder leaves the board (the tile may come back from the
// history); a tile or folder of the same name that comes back continues it.

import { CONTROL_OR_INVISIBLE } from '@tilee/rules/text';
import { randomBytes } from 'node:crypto';
import type { Kind, Records } from './account-records.ts';
import { TILE_CHAT_TITLE_MAX, TILE_CHATS_MAX, WIDGET_NAME_PATTERN } from './shared/types.ts';

/** A tile chat as it is kept. */
export interface TileChatRecord {
  /** The tile's name, or the folder's key. */
  widget: string;
  /** New for every opening of the tile's chat. */
  id: string;
  title: string;
  createdAt: string;
  /** Its topic in the paired Telegram chat, once one was made. */
  threadId: number | null;
  /** While it lacks one: when to try to make its topic; null where the account has no chat to make it in. */
  topicFrom: string | null;
  /** The agent session whose first run that started was told which tile it is about. */
  introducedSession: string | null;
}

export const TILE_CHAT: Kind<TileChatRecord> = { name: 'tile-chat', id: (chat) => chat.widget, due: (chat) => (chat.threadId === null ? chat.topicFrom : null) };

const INVISIBLE_RUNS = new RegExp(`${CONTROL_OR_INVISIBLE.source}+`, 'g');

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

export class TileChatStore {
  readonly #now: () => number;
  readonly #changed: (user: string) => void;

  constructor(options: { now?: () => number; changed?: (user: string) => void } = {}) {
    this.#now = options.now ?? Date.now;
    this.#changed = options.changed ?? (() => {});
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  #put(own: Records, chat: TileChatRecord): void {
    own.put(TILE_CHAT, chat);
    this.#changed(own.account);
  }

  /** The account's tile chats, oldest first. */
  list(own: Records): readonly TileChatRecord[] {
    return own.all(TILE_CHAT);
  }

  get(own: Records, widget: string): TileChatRecord | null {
    return own.get(TILE_CHAT, widget) ?? null;
  }

  /** The tile chat whose topic this is, looked up only among the account's own. */
  byThread(own: Records, threadId: number): TileChatRecord | null {
    return own.all(TILE_CHAT).find((chat) => chat.threadId === threadId) ?? null;
  }

  /** Opens the tile's chat, or finds it open. `too_many` at TILE_CHATS_MAX. */
  open(own: Records, widget: string, title: string): { ok: true; created: boolean; chat: TileChatRecord } | { ok: false; reason: 'invalid_widget' | 'too_many' } {
    if (!WIDGET_NAME_PATTERN.test(widget)) return { ok: false, reason: 'invalid_widget' };
    const existing = this.get(own, widget);
    if (existing) return { ok: true, created: false, chat: existing };
    if (this.list(own).length >= TILE_CHATS_MAX) return { ok: false, reason: 'too_many' };
    const chat = newTileChat(widget, title, this.#iso());
    this.#put(own, chat);
    return { ok: true, created: true, chat };
  }

  /** Takes the tile's chat away; what was kept of it, or null when there was none. */
  remove(own: Records, widget: string): TileChatRecord | null {
    const chat = this.get(own, widget);
    if (chat) {
      own.delete(TILE_CHAT, widget);
      this.#changed(own.account);
    }
    return chat;
  }

  /** Keeps the topic made for this opening of the chat; false when the chat was removed or opened anew meanwhile, or has one. */
  setThread(own: Records, { widget, id }: TileChatRecord, threadId: number): boolean {
    const chat = this.get(own, widget);
    if (chat?.id !== id || chat.threadId !== null) return false;
    this.#put(own, { ...chat, threadId });
    return true;
  }

  /** The topic is gone (deleted in Telegram): the chat gets a new one when topics are on. */
  forgetThread(own: Records, threadId: number): void {
    const chat = this.byThread(own, threadId);
    if (chat) this.#put(own, { ...chat, threadId: null, topicFrom: this.#iso() });
  }

  /** The run that started in `session` was told which tile the chat is about. */
  introduced(own: Records, widget: string, session: string): void {
    const chat = this.get(own, widget);
    if (chat) own.put(TILE_CHAT, { ...chat, introducedSession: session });
  }

  /** No try to make the topic of this chat before `from`; null for none at all, until a chat is paired. */
  waitForTopic(own: Records, widget: string, from: number | null): void {
    const chat = this.get(own, widget);
    if (chat) own.put(TILE_CHAT, { ...chat, topicFrom: from === null ? null : this.#iso(from) });
  }

  /** Another Telegram chat is paired, or none any more: no tile chat has its topic there, and each gets one where `paired`. */
  topicsAnew(own: Records, paired: boolean): void {
    for (const chat of this.list(own)) own.put(TILE_CHAT, { ...chat, threadId: null, topicFrom: paired ? this.#iso() : null });
    if (this.list(own).length > 0) this.#changed(own.account);
  }
}

/** A tile's chat as it is opened, to be tried for a topic at once. */
export function newTileChat(widget: string, title: string, createdAt: string): TileChatRecord {
  return { widget, id: `tc_${randomBytes(9).toString('base64url')}`, title: cleanTileChatTitle(title, widget), createdAt, threadId: null, topicFrom: createdAt, introducedSession: null };
}
