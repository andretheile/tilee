// The chats of tiles: a tile of the person's, or a folder, can have a conversation of its own with the assistant. Which
// there are, the hub says; one that went, here or in another tab, takes everything of it from the page.

import { t } from '../i18n/index.ts';
import { ask, type Conversation, type TileChat } from '../server/index.ts';
import { CONVERSATIONS } from '../shared/index.ts';
import { forgetOthers, loadOnce, viewOf, tileChats, tileChatsNow } from './conversations.ts';
import * as input from './input.ts';
import { reports } from './reports.ts';
import { dropOthers } from './sending.ts';
import { askToOpen, choose, couldNotOpen, onlyThese, shown } from './shown.ts';

/** At most this many tile chats per account. */
export const TILE_CHATS_MAX = 32;

/** The chat of a tile, or of a folder by its key. */
export const tileChatOf = (key: string): TileChat | undefined => tileChatsNow().find((one) => one.widget === key);

/** Opens the chat of a tile (or finds the one that is open) and shows it. The hub's refusal is thrown. */
export async function openTileChat(key: string, title?: string): Promise<TileChat> {
  const { tileChat } = await ask('POST /api/chat/tiles', { body: { widget: key, ...(title ? { title } : {}) } });
  await tileChats.load();
  await loadOnce(tileChat.conversation);
  choose(tileChat.conversation);
  return tileChat;
}

/** Removes a tile chat: its messages, its runs and its session with the AI end on the hub, whose refusal is thrown. */
export async function removeTileChat(key: string): Promise<void> {
  try {
    await ask('DELETE /api/chat/tiles/{tile}', { tile: key });
  } finally {
    await tileChats.load();
  }
}

/** Opens the chat about a tile, or about a folder by its key. Where it cannot be opened, the chat says why. */
export async function chatAbout(key: string, title: string): Promise<void> {
  const known = tileChatOf(key);
  try {
    if (known) choose(known.conversation);
    else await openTileChat(key, title);
  } catch (error) {
    // Said under the assistant's chats, where the list of tile chats is.
    choose('assistant');
    couldNotOpen(error);
  }
  askToOpen();
}

/** Whether there can be a chat about it: the account has a most of them. */
export const canChatAbout = (key: string, chats: readonly TileChat[] = tileChatsNow()): boolean => chats.length < TILE_CHATS_MAX || chats.some((one) => one.widget === key);

/**
 * Opens the chat about a tile (for one in a folder the folder's, `chat`) with `files` attached and a request in its input
 * for the person to send. Where the account has no room for one more tile chat, the assistant's; there and in a folder's
 * chat the request names the tile.
 */
export async function takeFiles(tile: string, chat: { key: string; title: string }, files: readonly File[]): Promise<void> {
  if (canChatAbout(chat.key)) await chatAbout(chat.key, chat.title);
  else {
    choose('assistant');
    askToOpen();
  }
  const { tab } = shown.get();
  const about = tileChatsNow().find((one) => one.conversation === tab)?.widget;
  input.giveFiles(tab, files, about === tile ? t('Take this into the tile.') : t('Take this into the tile {name}.', { name: tile }));
}

/** Those of before, to tell a new one. */
let known: ReadonlySet<Conversation> = new Set();

tileChats.subscribe(() => {
  const { value } = tileChats.get();
  const before = known;
  const now = value?.tileChats.map((one) => one.conversation) ?? [];
  known = new Set(now);
  if (value === null) return;
  const there = new Set<Conversation>([...CONVERSATIONS, ...now]);
  onlyThese(there);
  forgetOthers(there);
  dropOthers(there);
  input.forgetOthers(there);
  reports.set(Object.fromEntries(Object.entries(reports.get()).filter(([conversation]) => there.has(conversation))));
  // The chat was opened on this page: a tile chat that is new here is loaded as the others were.
  if (viewOf('assistant')) for (const conversation of now) if (!before.has(conversation)) void loadOnce(conversation);
});
