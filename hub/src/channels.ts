// Channels: the ways the hub reaches a person outside the board, and through
// which they write back. They belong to the hub, never to a workspace: nothing that runs in a
// workspace holds what a channel needs to send.
//
// - Telegram: one bot for the server (telegram.ts). An account pairs with it by sending the
//   bot a code that Settings showed it, good for 10 minutes and one use; the hub keeps the chat's
//   number and nothing else of Telegram. A chat it does not know gets one fixed sentence, within a
//   budget for the whole server, and nothing of it is kept but, for 10 minutes and in memory only,
//   how many wrong codes it sent, under a keyed hash of its number. Only private chats: a group or a
//   channel is answered not at all.
// - Mail: an account with a confirmed address switches it on; it goes through the mail
//   queue (mail.ts) and its limits. Nothing comes in by mail.
// - Device: notifications on the person's own devices (web push, devices.ts), where the person
//   allowed them on a device; a title and the first line, nothing comes back. Its row in
//   channel_links is there while the account has a device, and holds the switch for `bin/board tell`.
// - What comes in is a message to a conversation of the assistant's mode, through the same function
//   as one typed on the board (chat-api.ts, submitMessage): the same limits, queue and waking. Where a
//   chat is mapped to a conversation is one function, `conversationFor`: the board's assistant,
//   except a message written in the topic of a tile chat, which goes to that tile chat. The builder
//   is reached on the board only.
// - Topics: when the server's bot has topics on (getMe's has_topics_enabled, asked when the loop
//   starts and every botEveryMs, and kept in telegram_offset for every process), each tile chat of a
//   paired account gets a topic of its own in the paired chat, made by the loop (`start()`);
//   General stays the board's assistant's. A removed tile chat's topic is renamed as removed,
//   never closed (Telegram closes topics of forum groups only) or deleted: what the person wrote
//   there stays theirs. A topic the person deleted is made anew.
// - What goes out is only: the answer to a message that came in through that channel; a
//   routine's result when the routine's `tell` names the channel (the person's to set); what an
//   assistant's run sends with `bin/board tell`, for the channels the person switched on for it; and
//   questions from the people of a tile (asks.ts), unless the person switched those off here. Cut
//   at 4,000 characters, at most 40 a day per account and channel; beyond that the board says that
//   it was not sent, and why, in the conversation it came from. These texts are Markdown, read by
//   markdown-text.ts when they go out: to Telegram as the text a person reads with its formatting as
//   message entities (never a parse mode), by mail as that text alone. The hub's own sentences to a
//   chat go out as they are. A tile chat's text goes into its topic; without one (topics off, or not
//   made yet) into the chat with the tile chat's title on a line of its own in front, plain text.
// - A question goes to the paired chat with a button per answer, and a question an assistant prepared for
//   the person, where its answer or its routine's result goes to Telegram, with a button that sends it
//   (ask-telegram.ts). A press (`callback_query`) counts for the account the chat is paired with at that
//   moment, whatever its data says, and is handled here at once: it is no message, wakes no workspace and
//   starts no run. The words of a question are made when it is sent, and none are kept in the outbox.
// - The hub's one process sends and polls, from `start()` (hub.ts); the offset is moved on only by a
//   compare-and-set in the same transaction that takes the update, so no update is taken twice.

import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { handleOf } from './account-ids.ts';
import type { Records } from './account-records.ts';
import type { AccountStore } from './accounts.ts';
import { askPress, pressSaid, type AskMessage, type AskPress } from './ask-telegram.ts';
import type { EndedRun } from './chat.ts';
import { transaction } from './sqlite-db.ts';
import { removedTopicName, TILE_CHAT, type TileChatRecord } from './tile-chats.ts';
import { CHAT_TEXT_MAX } from './chat.ts';
import { submitMessage } from './chat-api.ts';
import type { TelegramSettings } from './config.ts';
import type { ServerParts } from './context.ts';
import { extractFileRefs } from './given-files.ts';
import { FailureLimiter, RateLimiter } from './limiter.ts';
import type { MailHub } from './mail.ts';
import { tilePath } from './devices.ts';
import { markdownAsPlainText } from './markdown-text.ts';
import { repeat, type Repeated } from './repeat.ts';
import { say, type HubCode, type Sentence } from './said.ts';
import { localDate } from '@tilee/rules/wall-clock';
import { cleanUploadName, UPLOAD_NAME_MAX, type UploadInfo } from './uploads.ts';
import { uploadRefusal } from './uploads-api.ts';
import { delay, isTopicGone, markdownMessage, plainMessage, TELEGRAM_TIMES, TelegramApi, TelegramError, UPDATES_MAX_BYTES, waitAfter, type TelegramTimes } from './telegram.ts';
import {
  TELL_FILES_MAX,
  CHANNEL_LIMITS,
  CHANNEL_NAMES,
  DEVICES_MAX,
  tileConversation,
  tileOfConversation,
  type ChannelName,
  type ChannelsResponse,
  type Conversation,
  type Language,
  type TelegramPairingResponse,
  type TellResponse,
} from './shared/types.ts';

/** The letters of a pairing code: no 0, O, 1 or I, so that it is read and typed without doubt. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** 12 letters, 60 bits. */
const CODE_LENGTH = 12;
const PAIRING_MS = CHANNEL_LIMITS.pairingMinutes * 60_000;
/** Wrong codes: 5 per chat and 5,000 for all chats together, in 10 minutes; beyond either, a code is not even compared. */
const TRIES_PER_CHAT = 5;
const TRIES_IN_ALL = 5000;
/** The fixed sentence to chats the hub does not know: at most 30 a minute for the whole server. */
const STRANGER_ANSWERS_PER_MINUTE = 30;
/** A message that reached the hub this long after it was written is not passed on (the server was away). */
export const LATE_MS = 15 * 60_000;
/** Messages of one account that may wait in the inbox; one beyond is answered as a full queue. */
const INBOX_PER_ACCOUNT = 10;
/** When a send that failed is tried again, counted from when it was queued; and when it is given up. */
const SEND_TRIES = [0, 10_000, 60_000, 5 * 60_000];
const SEND_DROP_MS = 60 * 60_000;
/** A message that finds the workspace offline (not asleep) waits this long for its runner, as after a restart of the hub, then is refused. */
const OFFLINE_WAIT_MS = 2 * 60_000;
/** The time a file of the bot has to arrive. */
const DOWNLOAD_MS = 2 * 60_000;
/** After a topic could not be made, the next try; and how many are made in one look. */
const TOPIC_RETRY_MS = 10 * 60_000;
const TOPICS_PER_LOOK = 20;
/** Presses on the buttons of questions, per account and minute. */
const PRESSES_PER_MINUTE = 60;

/** What an account switched on for a channel (a row of channel_links). */
interface ChannelLink {
  channel: ChannelName;
  /** Telegram's chat number; null for mail. */
  chatId: string | null;
  assistant: boolean;
  /** Questions from people about a tile go there. */
  asks: boolean;
  since: string;
}

/**
 * The one place where a chat is mapped to a conversation: the tile chat whose topic a message was
 * written in, else the board's assistant. The builder is reached on the board only.
 */
function conversationFor(topic: TileChatRecord | null): Conversation {
  return topic ? tileConversation(topic.widget) : 'assistant';
}

/** The commands of the chat that change a setting: on the board only, never from a channel. */
const BOARD_ONLY_COMMANDS = new Set(['/model', '/effort', '/web']);

/** What the bot says, in the account's language. `{app}` is APP_NAME, `{handle}` the account's handle. */
const BOT_TEXT: Record<Language, Record<string, string>> = {
  en: {
    paired:
      'This chat is now paired with {handle} on {app}. What you write here goes to the assistant of {handle}, as if typed on that board, and its answers come back here. It all passes through Telegram’s servers. If this is not your account, send /unpair. To end it later, send /unpair, or unpair in Settings, Notifications.',
    start: 'This chat is paired with {handle} on {app}. Write to your assistant here. If this is not your account, send /unpair.',
    occupied:
      'This chat is paired with {handle} on {app}, so that code was not used. If this is not your account, send /unpair; then this chat can be paired with yours. Otherwise unpair it first on the board of {handle}, in Settings, Notifications.',
    unpaired: 'This chat is no longer paired with {handle} on {app}: nothing more goes from here to that board, and nothing comes back here.',
    tries: 'That looks like a code, but this chat has sent too many codes in the last 10 minutes, so it was not looked at and not passed on. Try again later.',
    late: 'Not passed on: your message from {time} UTC reached {app} only now, too late to act on. Send it again if it still matters.',
    unsupported: 'Only text, pictures and files reach your assistant from here.',
    board_only: '{command} changes a setting, and settings are changed on the board only.',
    too_long: 'Not passed on: a message may have at most {max} characters.',
    refused: 'Not passed on to your assistant: {reason}',
    rest: '[…] The rest is on the board.',
    unknown_topic: 'This topic belongs to none of your tile chats (one that was removed says so in its name), so nothing written here is passed on. Write in General to reach your board’s assistant.',
  },
  de: {
    paired:
      'Dieser Chat ist jetzt mit {handle} auf {app} verbunden. Was du hier schreibst, geht an den Assistenten von {handle}, als wäre es auf diesem Board getippt, und seine Antworten kommen hierher zurück. Alles läuft über die Server von Telegram. Wenn das nicht dein Konto ist, schick /unpair. Beenden kannst du es später mit /unpair oder unter Einstellungen, Benachrichtigungen.',
    start: 'Dieser Chat ist mit {handle} auf {app} verbunden. Schreib hier deinem Assistenten. Wenn das nicht dein Konto ist, schick /unpair.',
    occupied:
      'Dieser Chat ist mit {handle} auf {app} verbunden, deshalb wurde der Code nicht verwendet. Wenn das nicht dein Konto ist, schick /unpair; dann kann dieser Chat mit deinem verbunden werden. Sonst trenne ihn zuerst auf dem Board von {handle}, unter Einstellungen, Benachrichtigungen.',
    unpaired: 'Dieser Chat ist nicht mehr mit {handle} auf {app} verbunden: von hier geht nichts mehr an dieses Board, und nichts kommt mehr hierher.',
    tries: 'Das sieht aus wie ein Code, aber dieser Chat hat in den letzten 10 Minuten zu viele Codes geschickt, deshalb wurde er nicht angesehen und nicht weitergegeben. Versuch es später noch einmal.',
    late: 'Nicht weitergegeben: deine Nachricht von {time} UTC ist erst jetzt bei {app} angekommen, zu spät, um sie auszuführen. Schick sie noch einmal, wenn sie noch wichtig ist.',
    unsupported: 'Von hier erreichen deinen Assistenten nur Text, Bilder und Dateien.',
    board_only: '{command} ändert eine Einstellung, und Einstellungen änderst du nur auf dem Board.',
    too_long: 'Nicht weitergegeben: eine Nachricht hat höchstens {max} Zeichen.',
    refused: 'Nicht an deinen Assistenten weitergegeben: {reason}',
    rest: '[…] Der Rest steht auf dem Board.',
    unknown_topic: 'Dieses Thema gehört zu keinem deiner Kachel-Chats (bei einem entfernten steht das in seinem Namen), deshalb wird hier Geschriebenes nicht weitergegeben. Schreib in „Allgemein“, um den Assistenten deines Boards zu erreichen.',
  },
};

/** Why a message from a chat was not passed on, by the code of the refusal. */
const REASONS: Record<Language, Record<string, string>> = {
  en: {
    workspace_offline: 'your workspace is not running. Start it on the board, then send it again.',
    no_active_agent: 'no agent is chosen for the chat yet. Choose one on the board.',
    not_signed_in: 'the agent has to be signed in again, on the board.',
    agent_unavailable: 'the agent is paused, or its time is up; the board says more.',
    queue_full: 'several messages are waiting already. Send this one when your assistant has caught up.',
    command_with_attachments: 'a command takes no files. Send the file in a message of its own.',
    no_files: 'files cannot reach your workspace now; the board says why when you attach one there.',
    too_large: 'the file is larger than {max} MB.',
    uploads_full: 'too many files wait for your workspace already.',
    file_failed: 'the file could not be fetched from Telegram. Send it again.',
    other: 'it could not be passed on now. Try again later, or write on the board.',
  },
  de: {
    workspace_offline: 'dein Arbeitsbereich läuft nicht. Starte ihn auf dem Board und schick die Nachricht dann noch einmal.',
    no_active_agent: 'für den Chat ist noch kein Agent gewählt. Wähle einen auf dem Board.',
    not_signed_in: 'der Agent muss auf dem Board neu angemeldet werden.',
    agent_unavailable: 'der Agent ist pausiert, oder seine Zeit ist um; mehr steht auf dem Board.',
    queue_full: 'es warten schon mehrere Nachrichten. Schick diese, wenn dein Assistent aufgeholt hat.',
    command_with_attachments: 'ein Befehl nimmt keine Dateien. Schick die Datei in einer eigenen Nachricht.',
    no_files: 'Dateien können deinen Arbeitsbereich gerade nicht erreichen; warum, sagt das Board, wenn du dort eine anhängst.',
    too_large: 'die Datei ist größer als {max} MB.',
    uploads_full: 'es warten schon zu viele Dateien auf deinen Arbeitsbereich.',
    file_failed: 'die Datei konnte nicht von Telegram geholt werden. Schick sie noch einmal.',
    other: 'sie konnte gerade nicht weitergegeben werden. Versuch es später noch einmal oder schreib auf dem Board.',
  },
};

/** The one sentence a chat the hub does not know gets, in both languages, whatever it sent. */
function strangerText(app: string): string {
  return (
    `${app}: this bot answers only people who paired it with their account, in Settings, Notifications.\n` +
    `${app}: Dieser Bot antwortet nur Menschen, die ihn unter Einstellungen, Benachrichtigungen, mit ihrem Konto verbunden haben.`
  );
}

/** The one sentence to a chat whose message was too large to take, in both languages. */
export function tooLargeText(app: string): string {
  return (
    `${app}: this message was too large to take, so it was passed over. Send it again in smaller parts.\n` +
    `${app}: Diese Nachricht war zu groß, um sie anzunehmen, deshalb wurde sie übergangen. Schick sie in kleineren Teilen noch einmal.`
  );
}

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** `text` cut to at most `max` UTF-16 units, never inside a surrogate pair. */
function cutUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  // A high surrogate at the end would be half of a pair.
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
  return text.slice(0, end);
}

/**
 * A text for a channel: at most 4,000 characters, counted as Telegram counts them (UTF-16
 * units), a longer one cut, never inside a pair, with a line that says the rest is on the board.
 */
export function cutForChannel(text: string, language: Language): string {
  if (text.length <= CHANNEL_LIMITS.textMax) return text;
  const line = BOT_TEXT[language].rest!;
  return `${cutUnits(text, CHANNEL_LIMITS.textMax - line.length - 2).trimEnd()}\n\n${line}`;
}

/** The type of a file by its first bytes (never the name or the type Telegram gives): a few known ones, text, or octet-stream. */
export function typeByBytes(bytes: Buffer): string {
  const head = (n: number) => bytes.subarray(0, n).toString('latin1');
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (head(4) === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head(6) === 'GIF87a' || head(6) === 'GIF89a') return 'image/gif';
  if (head(5) === '%PDF-') return 'application/pdf';
  if (head(4) === 'PK\u0003\u0004') return 'application/zip';
  const sample = bytes.subarray(0, 64 * 1024);
  if (sample.length > 0 && !sample.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample.length < bytes.length ? sample.subarray(0, sample.length - 4) : sample);
      return 'text/plain';
    } catch {
      // Not text.
    }
  }
  return 'application/octet-stream';
}

/**
 * A file's name as Telegram gives it, as a label: a lone half of a surrogate pair is taken
 * out, it is cut at UPLOAD_NAME_MAX characters, never inside a pair, and cleaned as an uploaded
 * file's name is; null when nothing is left, and then the hub names the file itself. It never throws, so no
 * message is dropped because of its name.
 */
export function safeName(raw: string): string | null {
  const whole = [...raw.slice(0, 4 * UPLOAD_NAME_MAX)].filter((ch) => !/^[\uD800-\uDFFF]$/.test(ch));
  try {
    return cleanUploadName(encodeURIComponent(whole.slice(0, UPLOAD_NAME_MAX).join('')));
  } catch {
    return null;
  }
}

/** The file a message of the bot carries, as Telegram describes it: only its id and the size it declares are used. */
interface InFile {
  id: string;
  size: number | null;
  /** The name Telegram gives, cleaned; a label, never trusted. */
  name: string | null;
  kind: string;
}

/** What waits in telegram_inbox for a paired chat's message. */
interface InPayload {
  text: string;
  file: InFile | null;
  /** When Telegram says it was written, in seconds. */
  date: number;
  unsupported: boolean;
  /** The topic of the chat it was written in; none in General, and without topics. */
  thread?: number;
}

interface InboxRow {
  update_id: number;
  user_id: string;
  chat_id: string;
  message: string;
  received_at: number;
}

interface OutboxRow {
  id: number;
  user_id: string;
  chat_id: string;
  body: string;
  queued_at: number;
  tries: number;
  due_at: number;
  sending: number;
  /**
   * 1 for an assistant's text (an answer, a run's failure, a routine's result, a tell) and its files:
   * the board is told when it does not go, and a text is Markdown. 0 for the hub's own sentences,
   * which go out as they are.
   */
  notify: number;
  /** The given file this row sends (null for a text). */
  file: string | null;
  /** The text row this file belongs to; it goes first. */
  follows: number | null;
  /** The tile chat (its widget) the row is of: its topic, or its title, is looked up when it is sent. */
  tile: string | null;
  /** A reply of the hub's into the topic a message came from. */
  thread_id: number | null;
  /** The question this row sends, whose words and buttons are made when it goes (asks.ts, inTelegram). */
  ask: string | null;
}

/** Where a row goes besides its chat: a tile chat's, or a topic a reply is for. */
interface RowPlace {
  tile?: string | null;
  thread?: number | null;
  ask?: string;
}

const isThread = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Telegram's service messages about topics: nothing a person wrote. */
function isTopicService(message: Record<string, unknown>): boolean {
  return ['forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened', 'general_forum_topic_hidden', 'general_forum_topic_unhidden'].some(
    (field) => message[field] !== undefined,
  );
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether Telegram takes a picture as a photo: a still PNG, JPEG or WebP of at
 * most 10 MB, its width and height together at most 10,000 and neither more than 20 times the other.
 * Any other picture (a GIF, an animation, one beyond those) goes as a document, as other files do.
 */
export function photoFits(file: { picture: boolean; type: string; size: number; width: number | null; height: number | null; frames: number | null }): boolean {
  if (!file.picture || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || (file.frames ?? 1) > 1) return false;
  if (file.size > 10 * 1024 * 1024 || !file.width || !file.height) return false;
  return file.width + file.height <= 10_000 && Math.max(file.width, file.height) <= 20 * Math.min(file.width, file.height);
}

/** The file of a message: a document, a photo (its largest size that fits), a video, an audio, a voice or an animation. */
function fileOf(message: Record<string, unknown>, maxBytes: number): InFile | null {
  const described = (value: unknown, kind: string): InFile | null => {
    if (!isObject(value) || typeof value.file_id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(value.file_id)) return null;
    const size = typeof value.file_size === 'number' && Number.isSafeInteger(value.file_size) && value.file_size >= 0 ? value.file_size : null;
    return { id: value.file_id, size, name: typeof value.file_name === 'string' ? safeName(value.file_name) : null, kind };
  };
  if (Array.isArray(message.photo)) {
    const sizes = message.photo.map((p) => described(p, 'photo')).filter((p): p is InFile => p !== null);
    const fitting = sizes.filter((p) => p.size !== null && p.size <= maxBytes);
    return fitting.at(-1) ?? sizes.at(-1) ?? null;
  }
  for (const kind of ['document', 'video', 'audio', 'voice', 'animation']) if (message[kind] !== undefined) return described(message[kind], kind);
  return null;
}

interface ChannelHubOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  /** The hub's secret: the keys of the codes' hashes and of the chats' limits come from it. */
  secret: Buffer;
  appName: string;
  telegram: TelegramSettings | null;
  mail: MailHub | null;
  /** The rest of the hub: the chat, the uploads, the routines' time zones. */
  server: () => ServerParts;
  /** Tells the account's open pages that its channels changed (the `channels` event). */
  publish: (user: string) => void;
  log: (line: string) => void;
  now?: () => number;
  times?: Partial<TelegramTimes>;
  /** OFFLINE_WAIT_MS unless the tests shorten it. */
  offlineWaitMs?: number;
  fetch?: typeof fetch;
}

export class ChannelHub {
  readonly #db: DatabaseSync;
  readonly #options: ChannelHubOptions;
  readonly #now: () => number;
  readonly #times: TelegramTimes;
  readonly #api: TelegramApi | null;
  readonly #offlineWaitMs: number;
  readonly #codeKey: Buffer;
  readonly #chatKey: Buffer;
  readonly #triesPerChat: FailureLimiter;
  readonly #triesInAll: FailureLimiter;
  readonly #strangerAnswers: RateLimiter;
  /** The bot's user name, once Telegram said it. */
  #bot: string | null = null;
  /** While the loop runs (start()): its controller. */
  #running: AbortController | null = null;
  #polling: Promise<void> | null = null;
  /**
   * What goes out, in three lanes that do not wait for each other: the texts, the files (one at a time,
   * taking turns by account), and the topics of tile chats. Nothing goes while the loop does not run.
   */
  readonly #texts: Repeated;
  readonly #files: Repeated;
  readonly #topics: Repeated;
  /** When this process last asked the bot (getMe), by Date.now(). */
  #askedBot = 0;
  /** When each account's last file went (in memory: a restart only begins the turns anew). */
  readonly #fileTurns = new Map<string, number>();
  /** The look at every lane and at the inbox, while the loop runs. */
  #looks: Repeated | null = null;
  #outboxNext: NodeJS.Timeout | null = null;
  readonly #draining = new Set<string>();
  readonly #presses: RateLimiter;
  /** Per account, the press being handled and those after it, in turn: the last one pressed is the answer. */
  readonly #pressing = new Map<string, Promise<void>>();
  /** One download from Telegram at a time, so that at most one file is held in memory. */
  #downloads: Promise<unknown> = Promise.resolve();
  #closed = false;

  /** A deleted account's turn for files is forgotten; its rows went with it. */
  forget(user: string): void {
    this.#fileTurns.delete(user);
  }

  constructor(options: ChannelHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#times = { ...TELEGRAM_TIMES, ...options.times };
    this.#offlineWaitMs = options.offlineWaitMs ?? OFFLINE_WAIT_MS;
    this.#api = options.telegram ? new TelegramApi({ tokenFile: options.telegram.tokenFile, apiUrl: options.telegram.apiUrl, fetch: options.fetch }) : null;
    this.#codeKey = createHmac('sha256', options.secret).update('telegram pairing codes v1').digest();
    this.#chatKey = createHmac('sha256', options.secret).update('telegram chat limits v1').digest();
    // In memory only, bounded: a chat's count goes after its 10 minutes, and when 10,000 chats are
    // counted at once, a new one's code is not compared (refused, never forgotten: limiter.ts).
    this.#triesPerChat = new FailureLimiter(TRIES_PER_CHAT, PAIRING_MS, this.#now, 10_000, 'refuse');
    this.#triesInAll = new FailureLimiter(TRIES_IN_ALL, PAIRING_MS, this.#now, 1, 'refuse');
    this.#strangerAnswers = new RateLimiter(STRANGER_ANSWERS_PER_MINUTE, 60_000, this.#now, 1);
    this.#presses = new RateLimiter(PRESSES_PER_MINUTE, 60_000, this.#now, 10_000);
    const lane = (name: string, work: () => Promise<void>) => repeat({ name: `telegram.${name}`, everyMs: 0, work, log: options.log });
    this.#texts = lane('outbox', () => this.#pumpTexts());
    this.#files = lane('files', () => this.#pumpFiles());
    this.#topics = lane('topics', () => this.#pumpTopics());
  }

  /** Whether the server has a bot. */
  get telegramSetUp(): boolean {
    return this.#api !== null;
  }

  /** Whether the server's bot has topics on, as it said the last time it was asked (by whichever process). */
  topicsOn(): boolean {
    if (!this.#api) return false;
    return (this.#db.prepare('SELECT topics FROM telegram_offset WHERE id = 1').get() as { topics: number } | undefined)?.topics === 1;
  }

  /** A link that opens a topic in the person's chat with the bot (it opens only for them); null without one. */
  topicLink(threadId: number | null): string | null {
    if (!this.#bot || !isThread(threadId) || !this.topicsOn()) return null;
    return `https://t.me/${this.#bot}/${threadId}`;
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  #language(user: string): Language {
    return this.#options.accounts.language(user) ?? 'en';
  }

  #link(user: string, channel: ChannelName): ChannelLink | null {
    const row = this.#db.prepare('SELECT channel, chat_id, assistant, asks, since FROM channel_links WHERE user_id = ? AND channel = ?').get(user, channel) as
      | { channel: ChannelName; chat_id: string | null; assistant: number; asks: number; since: string }
      | undefined;
    return row ? { channel: row.channel, chatId: row.chat_id, assistant: row.assistant === 1, asks: row.asks !== 0, since: row.since } : null;
  }

  /** The account's day, in its time zone, for the count of 40 messages a day. */
  #day(user: string): string {
    return localDate(this.#now(), this.#options.server().routines.timezone(user));
  }

  #sentToday(user: string, channel: ChannelName): number {
    const row = this.#db.prepare('SELECT day, sent FROM channel_days WHERE user_id = ? AND channel = ?').get(user, channel) as { day: string; sent: number } | undefined;
    return row && row.day === this.#day(user) ? row.sent : 0;
  }

  /** Counts one message out; false when the day's 40 are used up. */
  #takeDay(user: string, channel: ChannelName): boolean {
    const day = this.#day(user);
    const sent = this.#sentToday(user, channel);
    if (sent >= CHANNEL_LIMITS.perDay) return false;
    this.#db
      .prepare('INSERT INTO channel_days (user_id, channel, day, sent) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, channel) DO UPDATE SET day = excluded.day, sent = excluded.sent')
      .run(user, channel, day, sent + 1);
    return true;
  }

  // --- Settings, Notifications ---------------------------------------------------

  state(user: string): ChannelsResponse {
    const telegram = this.#link(user, 'telegram');
    const mail = this.#link(user, 'mail');
    const pairing = this.#db.prepare('SELECT expires_at FROM channel_pairings WHERE user_id = ? AND expires_at > ?').get(user, this.#now()) as { expires_at: number } | undefined;
    const devices = this.#options.server().devices;
    return {
      telegram: this.#api
        ? {
            bot: this.#bot,
            paired: telegram?.chatId != null,
            since: telegram?.since ?? null,
            assistant: telegram?.assistant ?? false,
            asks: telegram?.asks ?? true,
            pairingUntil: pairing ? this.#iso(pairing.expires_at) : null,
            sentToday: this.#sentToday(user, 'telegram'),
            topics: this.topicsOn(),
          }
        : null,
      mail: this.#options.mail
        ? { address: this.#options.accounts.address(user)?.display ?? null, on: mail !== null, assistant: mail?.assistant ?? false, sentToday: this.#sentToday(user, 'mail') }
        : null,
      device: devices
        ? {
            key: devices.key,
            devices: devices.list(user),
            assistant: this.#link(user, 'device')?.assistant ?? false,
            waits: this.#deviceWaits(user),
            asks: this.#link(user, 'device')?.asks ?? true,
            sentToday: this.#sentToday(user, 'device'),
            max: DEVICES_MAX,
          }
        : null,
      perDay: CHANNEL_LIMITS.perDay,
    };
  }

  #codeHash(code: string): Buffer {
    return createHmac('sha256', this.#codeKey).update(code).digest();
  }

  /**
   * A new code for the account, replacing one it had: shown in this answer once, kept only
   * as a keyed hash, good for 10 minutes and one use. Null without a bot.
   */
  pair(user: string): TelegramPairingResponse | null {
    if (!this.#api) return null;
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    const expires = this.#now() + PAIRING_MS;
    this.#db
      .prepare('INSERT INTO channel_pairings (user_id, code_hash, expires_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at')
      .run(user, this.#codeHash(code), expires);
    this.#options.log(`telegram.pairing @${user}`);
    const shown = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
    return { code: shown, expiresAt: this.#iso(expires), bot: this.#bot, link: this.#bot ? `https://t.me/${this.#bot}?start=${code}` : null };
  }

  /** Unpairing forgets the chat's number, an open code, the tile chats' topics in it, and what waited from or for that chat. */
  async unpair(user: string): Promise<void> {
    const had = this.#link(user, 'telegram')?.chatId != null;
    transaction(this.#db, () => {
      this.#db.prepare("DELETE FROM channel_links WHERE user_id = ? AND channel = 'telegram'").run(user);
      this.#db.prepare('DELETE FROM channel_pairings WHERE user_id = ?').run(user);
      this.#db.prepare('DELETE FROM telegram_inbox WHERE user_id = ?').run(user);
      this.#db.prepare('DELETE FROM telegram_outbox WHERE user_id = ?').run(user);
      this.#forgetTopicEnds(user);
    });
    this.#options.log(`telegram.unpaired @${user}`);
    if (had) this.#left(user, 'unpaired');
    this.#options.publish(user);
    await this.#topicsAnew(user, false);
  }

  /** The account's chat is no longer the one its tile chats' topics are in: no topic of it is marked later. */
  #forgetTopicEnds(user: string): void {
    this.#db.prepare('DELETE FROM telegram_topic_ends WHERE user_id = ?').run(user);
  }

  /**
   * The account's tile chats have their topics in the chat it has now (`paired`), or none: no topic id of
   * the chat before is kept. Should the same chat be paired again, its old topics stay there as they are
   * (no longer any tile chat's), and the tile chats get new ones.
   */
  async #topicsAnew(user: string, paired: boolean): Promise<void> {
    try {
      const { accountRecords, tileChats } = this.#options.server();
      const own = await accountRecords.of(user);
      tileChats.topicsAnew(own, paired);
      await own.saved();
    } catch (error) {
      if (!this.#closed) this.#options.log(`telegram.topics-not-forgotten @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    }
  }

  /** Whether the account has a chat paired with the server's bot. */
  paired(user: string): boolean {
    return this.#api !== null && this.#link(user, 'telegram')?.chatId != null;
  }

  /** Whether a tile's lines can reach the account's phone: its Telegram is paired, or it has a device. */
  phoneReachable(user: string): boolean {
    return this.paired(user) || (this.#options.server().devices?.has(user) ?? false);
  }

  /**
   * A tile's line to every phone channel of the account (line-tells.ts): to its chat as the plain text
   * the hub framed (`telegram`; null when Telegram would make a link of something in it), and to its
   * devices as a notification with the tile's title and the line. Each counts toward its channel's day
   * of 40; never told on the board when it does not go. False when it went nowhere.
   */
  tellLine(user: string, line: { telegram: string | null; title: string; text: string; widget: string }): boolean {
    if (this.#options.accounts.suspended(user)) return false;
    let went = false;
    const link = this.#link(user, 'telegram');
    if (line.telegram !== null && this.#api && link?.chatId && this.#queueTelegram(user, link.chatId, line.telegram, false) !== null) went = true;
    const devices = this.#options.server().devices;
    if (devices?.has(user) && this.#takeDay(user, 'device')) {
      devices.queue(user, { kind: 'line', title: line.title, widget: null, text: line.text, navigate: tilePath(line.widget), notify: false });
      went = true;
    }
    return went;
  }

  /**
   * A question about a tile, to the paired chat of somebody who was asked, unless they switched that off;
   * counted toward the day, and gone without a word when the day's 40 are used up: it is in their bell too.
   */
  tellAsk(user: string, ask: string): boolean {
    return this.#link(user, 'telegram')?.asks === true && this.#queueAsk(user, ask);
  }

  #queueAsk(user: string, ask: string): boolean {
    const chatId = this.#link(user, 'telegram')?.chatId;
    if (!this.#api || !chatId || this.#options.accounts.suspended(user)) return false;
    return this.#queueTelegram(user, chatId, '', false, null, { ask }) !== null;
  }

  /** Whether the account's devices are told when something starts to wait (channel_links.waits). */
  #deviceWaits(user: string): boolean {
    const row = this.#db.prepare("SELECT waits FROM channel_links WHERE user_id = ? AND channel = 'device'").get(user) as { waits: number } | undefined;
    return row ? row.waits !== 0 : true;
  }

  /**
   * The device channel's switches: whether `bin/board tell` goes to the account's devices too, whether
   * they are told when something starts to wait, and when that is a question from somebody. False when
   * the account has no device. Switched on, what waits now is old news (1, device-waits.ts); off, what was
   * seen is forgotten.
   */
  setDevice(user: string, patch: { assistant?: boolean; waits?: boolean; asks?: boolean }): boolean {
    const link = this.#link(user, 'device');
    if (!link) return false;
    if (patch.assistant !== undefined) this.#db.prepare("UPDATE channel_links SET assistant = ? WHERE user_id = ? AND channel = 'device'").run(patch.assistant ? 1 : 0, user);
    if (patch.waits !== undefined && patch.waits !== this.#deviceWaits(user)) {
      this.#db.prepare("UPDATE channel_links SET waits = ? WHERE user_id = ? AND channel = 'device'").run(patch.waits ? 1 : 0, user);
      const waits = this.#options.server().deviceWaits;
      if (patch.waits) waits?.changed(user);
      else waits?.forget(user, 'waits');
    }
    if (patch.asks !== undefined && patch.asks !== link.asks) {
      this.#db.prepare("UPDATE channel_links SET asks = ? WHERE user_id = ? AND channel = 'device'").run(patch.asks ? 1 : 0, user);
      const waits = this.#options.server().deviceWaits;
      if (patch.asks) waits?.changed(user);
      else waits?.forget(user, 'asks');
    }
    this.#options.publish(user);
    return true;
  }

  /** One notification that something waits, to the account's devices, counted toward their day (device-waits.ts). */
  tellWaits(user: string, message: { title: string | null; widget: string | null; text: string; navigate: string }): boolean {
    const devices = this.#options.server().devices;
    if (!devices || this.#options.accounts.suspended(user) || !devices.has(user)) return false;
    if (!this.#takeDay(user, 'device')) return false;
    return devices.queue(user, { kind: 'waits', ...message, notify: false }) > 0;
  }

  /** The account has no device any more: its tiles' lines go to the phone no more unless Telegram is paired. */
  devicesGone(user: string): void {
    if (!this.phoneReachable(user)) this.#options.server().lineTells.forget(user);
  }

  /** Whether `bin/board tell`, and whether questions from people, go to Telegram too; false when the account has no chat. */
  setTelegram(user: string, patch: { assistant?: boolean; asks?: boolean }): boolean {
    const link = this.#link(user, 'telegram');
    if (!link?.chatId) return false;
    this.#db
      .prepare("UPDATE channel_links SET assistant = ?, asks = ? WHERE user_id = ? AND channel = 'telegram'")
      .run((patch.assistant ?? link.assistant) ? 1 : 0, (patch.asks ?? link.asks) ? 1 : 0, user);
    this.#options.publish(user);
    return true;
  }

  /** Mail switched on or off, and whether `bin/board tell` goes there; on needs mail and a confirmed address. */
  setMail(user: string, patch: { on?: boolean; assistant?: boolean }): 'ok' | 'no_mail' | 'no_address' {
    if (!this.#options.mail) return 'no_mail';
    const current = this.#link(user, 'mail');
    const on = patch.on ?? current !== null;
    if (!on) {
      this.#db.prepare("DELETE FROM channel_links WHERE user_id = ? AND channel = 'mail'").run(user);
    } else {
      if (!this.#options.accounts.address(user)) return 'no_address';
      const assistant = patch.assistant ?? current?.assistant ?? false;
      this.#db
        .prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES (?, 'mail', NULL, ?, ?) ON CONFLICT (user_id, channel) DO UPDATE SET assistant = excluded.assistant")
        .run(user, assistant ? 1 : 0, this.#iso());
    }
    this.#options.publish(user);
    return 'ok';
  }

  // --- The loop (started by the hub, hub.ts) --------------------------------------------------

  /** Starts polling and sending until `signal` aborts or stop(); nothing without a bot. */
  start(signal?: AbortSignal): void {
    if (!this.#api || this.#closed || this.#running) return;
    const controller = new AbortController();
    signal?.addEventListener('abort', () => controller.abort(), { once: true });
    this.#running = controller;
    // A send that was going when the last holder ended may have reached Telegram: not sent again.
    try {
      for (const row of this.#db.prepare('SELECT * FROM telegram_outbox WHERE sending = 1').all() as unknown as OutboxRow[]) {
        this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
        this.#options.log(`telegram.send-unknown @${row.user_id}: the hub ended while sending; not sent again`);
        if (row.file !== null) this.#fileNotSent(row, 'file_perhaps');
        else {
          // Its files go with it: whether the text arrived is not known.
          this.#db.prepare('DELETE FROM telegram_outbox WHERE follows = ?').run(row.id);
          if (row.notify === 1) this.#notSent(row.user_id, 'telegram', 'perhaps', null, row.tile);
        }
      }
    } catch (error) {
      this.#options.log(`telegram.outbox-failed: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    }
    this.#polling = this.#poll(controller.signal);
    this.#looks = repeat({ name: 'telegram.drain', everyMs: this.#times.outboxEveryMs, work: () => this.#look(), log: this.#options.log });
    void this.#looks.now();
  }

  #look(): void {
    void this.#texts.now();
    void this.#files.now();
    // Tile chats opened by another process, or before the bot's topics were switched on, get theirs.
    void this.#topics.now();
    // What waits for a runner is looked at again: it goes on, or is refused once it waited long enough.
    for (const { user_id } of this.#db.prepare('SELECT DISTINCT user_id FROM telegram_inbox').all() as { user_id: string }[]) this.#drain(user_id);
  }

  /** Stops the loop; resolves once its poll has ended. */
  async stop(): Promise<void> {
    const running = this.#running;
    this.#running = null;
    running?.abort();
    this.#looks?.close();
    if (this.#outboxNext) clearTimeout(this.#outboxNext);
    this.#outboxNext = null;
    await this.#polling;
    this.#polling = null;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const lane of [this.#texts, this.#files, this.#topics]) lane.close();
    await this.stop();
  }

  /**
   * The bot's name and whether its topics are on, asked at the start and every botEveryMs; then the
   * long poll, with a wait after every failure and after an empty answer that came at once.
   */
  async #poll(signal: AbortSignal): Promise<void> {
    const api = this.#api!;
    let failures = 0;
    let lastFailure = '';
    // After an answer that was too large, one update at a time until one is taken.
    let single = false;
    while (!signal.aborted && !this.#closed) {
      const began = Date.now();
      try {
        if (this.#bot === null || Date.now() - this.#askedBot >= this.#times.botEveryMs) {
          const me = await api.call<{ username?: unknown; has_topics_enabled?: unknown }>('getMe', {}, { timeoutMs: this.#times.requestMs, signal });
          if (!isObject(me) || typeof me.username !== 'string' || !/^[A-Za-z0-9_]{3,64}$/.test(me.username)) throw new TelegramError('invalid', { detail: 'getMe' });
          this.#askedBot = Date.now();
          const topics = me.has_topics_enabled === true;
          if (this.#bot === null) this.#options.log(`telegram.ready @${me.username}${topics ? ' (topics on)' : ''}`);
          this.#bot = me.username;
          if (topics !== this.topicsOn()) {
            this.#db.prepare('UPDATE telegram_offset SET topics = ? WHERE id = 1').run(topics ? 1 : 0);
            this.#options.log(`telegram.topics ${topics ? 'on' : 'off'}`);
            if (topics) void this.#topics.now();
          }
        }
        const offset = this.#offset();
        const updates = await api.call<unknown>(
          'getUpdates',
          { offset, timeout: this.#times.pollSeconds, limit: single ? 1 : 100, allowed_updates: ['message', 'callback_query'] },
          { timeoutMs: this.#times.pollSeconds * 1000 + this.#times.requestMs, maxBytes: UPDATES_MAX_BYTES, signal },
        );
        if (!Array.isArray(updates)) throw new TelegramError('invalid', { detail: 'getUpdates' });
        if (failures > 0) this.#options.log('telegram.polling again');
        failures = 0;
        lastFailure = '';
        if (signal.aborted || this.#closed) break;
        single = false;
        const took = this.take(updates, offset);
        if (took === 0 && Date.now() - began < this.#times.emptyMinMs) await delay(this.#times.emptyMinMs - (Date.now() - began), signal);
      } catch (error) {
        if (signal.aborted || this.#closed) break;
        if (error instanceof TelegramError && error.kind === 'too_large' && error.status === 200) {
          if (!single) {
            // Too large together: asked again one update at a time, at once.
            single = true;
            this.#options.log('telegram.answer-too-large: asking for one update at a time');
            continue;
          }
          // One update alone is too large: passed over, said in the log and to its chat, and the loop goes on.
          if (this.#passOver(error.head)) continue;
        }
        failures += 1;
        const wait = waitAfter(error, failures, this.#times);
        // One line when a failure is not the one before, and at every tenth in a row; never a URL: TelegramError's short form.
        const what = error instanceof TelegramError ? error.short : 'error';
        if (what !== lastFailure || failures % 10 === 0) {
          this.#options.log(`telegram.poll-failed ${what} (${failures} in a row); next try in ${Math.round(wait / 1000)} s`);
        }
        lastFailure = what;
        await delay(wait, signal);
      }
    }
  }

  /**
   * A single update too large to take, named by the beginning of the answer (its update_id,
   * and its chat when that came before the cut). The offset moves past it by the same compare-and-set,
   * the log has a line, and a private chat gets one fixed sentence. False when the beginning names no
   * update (the loop then waits as after any failure).
   */
  #passOver(head: Buffer | null): boolean {
    const text = head?.toString('latin1') ?? '';
    const id = /^\s*\{\s*"ok"\s*:\s*true\s*,\s*"result"\s*:\s*\[\s*\{\s*"update_id"\s*:\s*(\d{1,15})\b/.exec(text)?.[1];
    if (id === undefined) return false;
    const update = Number(id);
    const offset = this.#offset();
    if (update < offset) return false;
    if (this.#db.prepare('UPDATE telegram_offset SET next = ? WHERE id = 1 AND next = ?').run(update + 1, offset).changes !== 1) return true;
    this.#options.log(`telegram.update-too-large ${update}: passed over`);
    // The first chat object, whatever the order of its fields (Telegram writes id, the names, then type); it
    // holds no object of its own, and a brace or a quotation mark inside a name is inside a JSON string.
    const fields = /"chat"\s*:\s*\{((?:[^{}"]|"(?:[^"\\]|\\.)*")*)\}/.exec(text)?.[1] ?? '';
    const chat = /"type"\s*:\s*"private"/.test(fields) ? /(?:^|,)\s*"id"\s*:\s*(-?\d{1,20})\s*(?:,|$)/.exec(fields)?.[1] : undefined;
    if (chat !== undefined && Number.isSafeInteger(Number(chat)) && this.#strangerAnswers.take('all')) this.#direct(chat, tooLargeText(this.#options.appName));
    return true;
  }

  #offset(): number {
    return (this.#db.prepare('SELECT next FROM telegram_offset WHERE id = 1').get() as { next: number } | undefined)?.next ?? 0;
  }

  /**
   * What getUpdates gave (from `offset` on), taken in one transaction: it moves the offset past the
   * last update only if the offset is still `offset` there, and keeps what each update is (a pairing,
   * a paired chat's message for the inbox, an answer to queue). An update older than the offset, or
   * one given twice (Telegram sent it again), is passed over. One write for a whole answer of up to
   * 100 updates, whatever they are, so that a flood of strangers costs the hub little. Returns how
   * many were taken.
   */
  take(updates: readonly unknown[], offset: number): number {
    const seen = new Set<number>();
    const fresh = updates
      .filter((u): u is Record<string, unknown> & { update_id: number } => isObject(u) && Number.isSafeInteger(u.update_id) && (u.update_id as number) >= offset)
      .sort((a, b) => a.update_id - b.update_id)
      .filter((u) => !seen.has(u.update_id) && seen.add(u.update_id) !== undefined);
    const last = fresh.at(-1);
    if (!last) return 0;
    const after: (() => void)[] = [];
    const moved = transaction(this.#db, () => {
      if (this.#db.prepare('UPDATE telegram_offset SET next = ? WHERE id = 1 AND next = ?').run(last.update_id + 1, offset).changes !== 1) return false;
      for (const update of fresh) {
        try {
          this.#decide(update, after);
        } catch (error) {
          // One update the hub cannot take does not hold up the others: it is passed over, and said so.
          this.#options.log(`telegram.update-skipped ${update.update_id}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
        }
      }
      return true;
    });
    if (!moved) {
      // Another process moved the offset on: what it took is its own; this one reads the offset again.
      this.#options.log('telegram.offset-moved: another holder took these updates');
      return 0;
    }
    for (const step of after) step();
    return fresh.length;
  }

  /** What an update is, inside take()'s transaction; what must happen after it goes into `after`. */
  #decide(update: Record<string, unknown>, after: (() => void)[]): void {
    if (update.callback_query !== undefined) return this.#decidePress(update.callback_query, after);
    const message = update.message;
    if (!isObject(message) || !isObject(message.chat)) return;
    // Only private chats; a group or a channel is answered not at all, and nothing of it is kept.
    if (message.chat.type !== 'private') return;
    if (isObject(message.from) && message.from.is_bot === true) return;
    const id = message.chat.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) return;
    const chatId = String(id);
    const text = typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : '';
    const linked = this.#db.prepare("SELECT user_id FROM channel_links WHERE channel = 'telegram' AND chat_id = ?").get(chatId) as { user_id: string } | undefined;
    if (!linked) {
      this.#stranger(chatId, text, after);
      return;
    }
    // A paired chat stays its account's. A code of another account is refused in words; the
    // account's own code pairs it again. A code that is no open one goes on as a message (and counts).
    const user = linked.user_id;
    // A chat can always leave. Only the chat itself sends it (its number is Telegram's), and it only takes away.
    // So also from a suspended account.
    if (/^\/unpair(?:@[A-Za-z0-9_]{1,64})?$/i.test(text.trim())) {
      this.#unpairFromChat(user, chatId, after);
      return;
    }
    // Otherwise a suspended account's channels are silent: nothing of the
    // chat is taken, and nothing is answered.
    if (this.#options.accounts.suspended(user)) return;
    const file = fileOf(message, this.#options.server().uploads.maxBytes);
    const known = typeof message.text === 'string' || file !== null;
    // That a topic was made, renamed, closed or opened again: nothing a person wrote, and nothing is
    // counted or answered for it.
    if (!known && isTopicService(message)) return;
    // The topic it was written in, so that the hub's own replies go back there too.
    const thread = message.is_topic_message === true && isThread(message.message_thread_id) ? message.message_thread_id : null;
    const code = this.#codeIn(text);
    if (code !== null) {
      const matched = this.#matchCode(chatId, code, user, after);
      if (matched === 'paired' || matched === 'other') return;
      // The tries are used up; the chat is told so rather than left without an answer.
      if (matched === 'limited') {
        this.#reply(user, chatId, BOT_TEXT[this.#language(user)].tries!, thread);
        return;
      }
    }
    const waiting = (this.#db.prepare('SELECT COUNT(*) AS n FROM telegram_inbox WHERE user_id = ?').get(user) as { n: number }).n;
    if (waiting >= INBOX_PER_ACCOUNT) {
      this.#reply(user, chatId, this.#refusalText(user, 'queue_full'), thread);
      return;
    }
    const payload: InPayload = {
      // At most one character more than a message may have, so that the length is still refused.
      text: [...text].slice(0, CHAT_TEXT_MAX + 1).join(''),
      file,
      date: typeof message.date === 'number' && Number.isFinite(message.date) ? message.date : Math.floor(this.#now() / 1000),
      unsupported: !known,
      ...(thread !== null ? { thread } : {}),
    };
    this.#db.prepare('INSERT INTO telegram_inbox (update_id, user_id, chat_id, message, received_at) VALUES (?, ?, ?, ?, ?)').run(update.update_id as number, user, chatId, JSON.stringify(payload), this.#now());
    after.push(() => this.#drain(user));
  }

  /**
   * A press on a button under one of the hub's messages: only from the person whose private chat it is, and
   * only while that chat is paired. It is handled after the transaction, one of the account's after another;
   * one that is lost with a hub that ends just then left the message as it was, to be pressed again.
   */
  #decidePress(query: unknown, after: (() => void)[]): void {
    if (!isObject(query) || typeof query.id !== 'string' || !/^[\w-]{1,64}$/.test(query.id) || !isObject(query.from) || !isObject(query.message) || !isObject(query.message.chat)) return;
    const { chat, message_id: message } = query.message;
    if ((chat as Record<string, unknown>).type !== 'private' || query.from.is_bot === true) return;
    const id = (chat as Record<string, unknown>).id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || query.from.id !== id || !isThread(message)) return;
    const press = askPress(query.data);
    const linked = this.#db.prepare("SELECT user_id FROM channel_links WHERE channel = 'telegram' AND chat_id = ?").get(String(id)) as { user_id: string } | undefined;
    if (!press || !linked || this.#options.accounts.suspended(linked.user_id)) return;
    const user = linked.user_id;
    const button = { query: query.id, chatId: String(id), message };
    after.push(() => {
      const next = (this.#pressing.get(user) ?? Promise.resolve()).then(() => this.#pressed(user, press, button)).catch((error: unknown) => {
        if (!this.#closed) this.#options.log(`telegram.press-failed @${user}: ${error instanceof TelegramError ? error.short : ((error as NodeJS.ErrnoException).code ?? (error as Error).name)}`);
      });
      this.#pressing.set(user, next);
      void next.then(() => {
        if (this.#pressing.get(user) === next) this.#pressing.delete(user);
      });
    });
  }

  /** What a press does is asks.ts's to decide; here it is told on the screen, and the message says how it stands. */
  async #pressed(user: string, press: AskPress, button: { query: string; chatId: string; message: number }): Promise<void> {
    const signal = this.#running?.signal;
    if (!this.#api || !signal || this.#closed) return;
    const options = { timeoutMs: this.#times.requestMs, signal };
    const say = (text: string) => this.#api!.call('answerCallbackQuery', { callback_query_id: button.query, ...(text ? { text } : {}) }, options);
    if (!this.#presses.take(user)) return void (await say(pressSaid('fast', this.#language(user))));
    const still = () => this.#link(user, 'telegram')?.chatId === button.chatId && !this.#options.accounts.suspended(user);
    const { said, message } = await this.#options.server().asks.pressed(user, press, still);
    if (signal.aborted || this.#closed) return;
    // The word on the screen first; should it not go, the message still says what counts.
    const told = say(said).catch(() => {});
    if (message) await this.#editAsk(button.chatId, button.message, message, options);
    await told;
  }

  async #editAsk(chatId: string, message: number, words: AskMessage, options: { timeoutMs: number; signal: AbortSignal }): Promise<void> {
    try {
      await this.#api!.call('editMessageText', { ...plainMessage(chatId, words.text), message_id: message, reply_markup: { inline_keyboard: words.buttons } }, options);
    } catch (error) {
      // The same answer pressed twice: the message says it already.
      if (!(error instanceof TelegramError && error.kind === 'refused' && /not modified/i.test(error.detail))) throw error;
    }
  }

  /**
   * A code in a message: only a message that is exactly a code's form, alone or after
   * /start: its 12 letters, or the three groups of 4 with their dashes, in either case. Anything else,
   * an ordinary word among them, is no try.
   */
  #codeIn(text: string): string | null {
    const match = /^(?:\/start(?:@[A-Za-z0-9_]{1,64})?\s+)?([A-Za-z0-9]{12}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4})$/.exec(text.trim());
    if (!match) return null;
    const bare = match[1]!.replace(/-/g, '').toUpperCase();
    return bare.length === CODE_LENGTH && [...bare].every((ch) => CODE_ALPHABET.includes(ch)) ? bare : null;
  }

  /**
   * A chat the hub does not know: a code pairs it (#matchCode); everything else gets the
   * fixed sentence, within the budget for the whole server, and leaves nothing behind.
   */
  #stranger(chatId: string, text: string, after: (() => void)[]): void {
    const code = this.#codeIn(text);
    if (code !== null && this.#matchCode(chatId, code, null, after) === 'paired') return;
    if (this.#strangerAnswers.take('all')) after.push(() => this.#direct(chatId, strangerText(this.#options.appName)));
  }

  /**
   * Compares a code, in constant time, with every open code that has not expired, unless this chat
   * or all chats together sent too many wrong ones in the last 10 minutes (`limited`: not compared). A
   * wrong one counts (`none`). The right one pairs a chat that has no account (`paired`), and pairs the
   * account's own chat again; a chat paired with another account is refused in words that name that
   * account and where to unpair, and stays as it is (`other`).
   */
  #matchCode(chatId: string, code: string, linkedUser: string | null, after: (() => void)[]): 'paired' | 'other' | 'none' | 'limited' {
    const chatKey = createHmac('sha256', this.#chatKey).update(chatId).digest('base64url');
    if (this.#triesPerChat.blocked(chatKey) || this.#triesInAll.blocked('all')) return 'limited';
    this.#db.prepare('DELETE FROM channel_pairings WHERE expires_at <= ?').run(this.#now());
    const hash = this.#codeHash(code);
    let match: string | null = null;
    for (const row of this.#db.prepare('SELECT user_id, code_hash FROM channel_pairings').all() as { user_id: string; code_hash: Uint8Array }[]) {
      const stored = Buffer.from(row.code_hash);
      if (stored.length === hash.length && timingSafeEqual(stored, hash)) match = row.user_id;
    }
    if (match === null) {
      this.#triesPerChat.fail(chatKey);
      this.#triesInAll.fail('all');
      return 'none';
    }
    if (linkedUser !== null && match !== linkedUser) {
      // The code stays open for its account; this chat is not moved.
      const words = BOT_TEXT[this.#language(linkedUser)];
      this.#queueTelegram(linkedUser, chatId, fill(words.occupied!, { handle: this.#name(linkedUser), app: this.#options.appName }), false);
      after.push(() => this.#options.log(`telegram.pairing-refused @${match}: the chat is paired with another account`));
      return 'other';
    }
    this.#paired(match, chatId, after);
    return 'paired';
  }

  /**
   * The code was right: the chat is the account's now (it had none, or was this account's already). An
   * account has one chat: one it had before leaves it, and its board says so.
   */
  #paired(user: string, chatId: string, after: (() => void)[]): void {
    const previous = this.#link(user, 'telegram');
    // A chat with another account never gets here (#matchCode); should one, it leaves that account with a notice too.
    const before = this.#db.prepare("SELECT user_id FROM channel_links WHERE channel = 'telegram' AND chat_id = ? AND user_id != ?").get(chatId, user) as { user_id: string } | undefined;
    this.#db.prepare('DELETE FROM channel_pairings WHERE user_id = ?').run(user);
    this.#db.prepare("DELETE FROM channel_links WHERE channel = 'telegram' AND (chat_id = ? OR user_id = ?)").run(chatId, user);
    this.#db.prepare('DELETE FROM telegram_outbox WHERE chat_id = ? OR user_id = ?').run(chatId, user);
    this.#db
      .prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, asks, since) VALUES (?, 'telegram', ?, ?, ?, ?)")
      .run(user, chatId, previous?.assistant ? 1 : 0, previous?.asks === false ? 0 : 1, this.#iso());
    this.#queueTelegram(user, chatId, fill(BOT_TEXT[this.#language(user)].paired!, { handle: this.#name(user), app: this.#options.appName }), false);
    const replaced = previous?.chatId != null && previous.chatId !== chatId;
    // Topics belong to the chat they were made in: the account's chat before keeps its own, and this one gets new ones.
    const moved = previous?.chatId !== chatId;
    if (moved) this.#forgetTopicEnds(user);
    if (before) this.#forgetTopicEnds(before.user_id);
    if (replaced) this.#left(user, 'replaced');
    if (before) this.#left(before.user_id, 'replaced');
    after.push(() => {
      this.#options.log(`telegram.paired @${user}${replaced ? ' (in place of its chat before)' : ''}`);
      this.#options.publish(user);
      if (before) this.#options.publish(before.user_id);
      if (before) void this.#topicsAnew(before.user_id, false);
      void (moved ? this.#topicsAnew(user, true) : Promise.resolve()).then(() => this.#topics.now());
    });
  }

  /**
   * `/unpair` from a chat unpairs it from the account that holds it, as unpairing in Settings
   * does (the chat's number, what waited from or for it), and that account's board says so. The chat
   * is told, straight and not through the outbox, since nothing of it is kept any more.
   */
  #unpairFromChat(user: string, chatId: string, after: (() => void)[]): void {
    this.#db.prepare("DELETE FROM channel_links WHERE user_id = ? AND channel = 'telegram' AND chat_id = ?").run(user, chatId);
    this.#db.prepare('DELETE FROM telegram_inbox WHERE user_id = ? AND chat_id = ?').run(user, chatId);
    this.#db.prepare('DELETE FROM telegram_outbox WHERE user_id = ? AND chat_id = ?').run(user, chatId);
    this.#forgetTopicEnds(user);
    this.#left(user, 'unpaired_by_chat');
    const text = fill(BOT_TEXT[this.#language(user)].unpaired!, { handle: this.#name(user), app: this.#options.appName });
    after.push(() => {
      this.#options.log(`telegram.unpaired @${user}: by the chat itself`);
      void this.#topicsAnew(user, false);
      this.#options.publish(user);
      this.#direct(chatId, text);
    });
  }

  /** Whenever a chat leaves an account, by whatever way, that account's board says so, and its tiles' lines go to the phone no more. */
  #left(user: string, how: 'replaced' | 'unpaired' | 'unpaired_by_chat'): void {
    if (!this.phoneReachable(user)) this.#options.server().lineTells.forget(user);
    this.#options.server().chat.channelNotice(user, 'telegram', say(`channel.telegram.${how}`));
  }

  /** A message straight to a chat the hub does not know, outside the outbox: nothing of it is stored. */
  #direct(chatId: string, text: string): void {
    const signal = this.#running?.signal;
    if (!this.#api || !signal) return;
    this.#api.call('sendMessage', plainMessage(chatId, text), { timeoutMs: this.#times.requestMs, signal }).catch(() => {});
  }

  // --- What comes in ------------------------------------------------------------------

  /** Takes the account's waiting messages one after another, oldest first. */
  #drain(user: string): void {
    if (this.#draining.has(user) || this.#closed || !this.#running) return;
    this.#draining.add(user);
    void (async () => {
      try {
        for (;;) {
          if (this.#closed || !this.#running) break;
          const row = this.#db.prepare('SELECT * FROM telegram_inbox WHERE user_id = ? ORDER BY update_id LIMIT 1').get(user) as InboxRow | undefined;
          if (!row) break;
          try {
            // The workspace is offline: the message waits for its runner (runnerBack, or the next look).
            if ((await this.#handle(row)) === 'wait') break;
          } catch (error) {
            if (this.#closed) break;
            this.#options.log(`telegram.message-failed @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
            this.#forgetIn(row);
            this.#reply(user, row.chat_id, this.#refusalText(user, 'other'), this.#threadOf(row));
          }
        }
      } catch (error) {
        // Nothing that goes wrong here ends the hub (the database away, a row it cannot read):
        // it is logged, and the next look takes the account's messages again.
        if (!this.#closed) this.#options.log(`telegram.drain-failed @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      } finally {
        this.#draining.delete(user);
      }
    })();
  }

  /** A runner connected: what waited for it goes on (hub.ts, onPresence). */
  runnerBack(user: string): void {
    this.#drain(user);
  }

  #forgetIn(row: InboxRow): void {
    this.#db.prepare('DELETE FROM telegram_inbox WHERE update_id = ?').run(row.update_id);
  }

  /** The topic a waiting message was written in, or null. */
  #threadOf(row: InboxRow): number | null {
    try {
      const thread = (JSON.parse(row.message) as InPayload).thread;
      return isThread(thread) ? thread : null;
    } catch {
      return null;
    }
  }

  /** The hub's own short reply to a paired chat, into the topic the message came from: counted, never told on the board when it does not go. */
  #reply(user: string, chatId: string, text: string, thread: number | null = null): void {
    this.#queueTelegram(user, chatId, text, false, null, { thread });
  }

  /** The account as its person's chat is told of it: `@anna`. */
  #name(user: string): string {
    return `@${handleOf(this.#db, user)}`;
  }

  #refusalText(user: string, code: string, values: Record<string, string | number> = {}): string {
    const language = this.#language(user);
    const reason = REASONS[language][code] ?? REASONS[language].other!;
    return fill(BOT_TEXT[language].refused!, { reason: fill(reason, values) });
  }

  /**
   * One message of a paired chat, as if typed on the board. It is stored and run once: its key is the
   * update's, so a restart in the middle finds it done (the chat's own `byKey`), and its inbox row
   * goes only after that. While the hub closes, the row stays for the next one.
   */
  async #handle(row: InboxRow): Promise<void | 'wait'> {
    const server = this.#options.server();
    const user = row.user_id;
    const language = this.#language(user);
    const words = BOT_TEXT[language];
    const done = () => this.#forgetIn(row);
    const key = `telegram_${row.update_id}`;
    if (await server.chat.byKey(user, key)) return done();
    const link = this.#link(user, 'telegram');
    // Unpaired, or paired with another chat, since it came: nothing of it goes on.
    if (!link || link.chatId !== row.chat_id) return done();
    const payload = JSON.parse(row.message) as InPayload;
    const thread = isThread(payload.thread) ? payload.thread : null;
    const reply = (text: string) => this.#reply(user, row.chat_id, text, thread);
    if (row.received_at - payload.date * 1000 > LATE_MS) {
      const time = new Date(payload.date * 1000).toISOString().slice(11, 16);
      reply(fill(words.late!, { time, app: this.#options.appName }));
      return done();
    }
    if (payload.unsupported) {
      reply(words.unsupported!);
      return done();
    }
    const text = payload.text.trim();
    const command = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase();
    if (command === 'start') {
      reply(fill(words.start!, { handle: this.#name(user), app: this.#options.appName }));
      return done();
    }
    if (command && BOARD_ONLY_COMMANDS.has(`/${command}`)) {
      reply(fill(words.board_only!, { command: `/${command}` }));
      return done();
    }
    // A topic is the tile chat it was made for, looked up among the account's own tile chats only.
    const own = await server.accountRecords.of(user);
    const topic = thread !== null ? server.tileChats.byThread(own, thread) : null;
    if (thread !== null && !topic) {
      reply(words.unknown_topic!);
      return done();
    }
    if (!text && !payload.file) return done();
    if ([...text].length > CHAT_TEXT_MAX) {
      reply(fill(words.too_long!, { max: CHAT_TEXT_MAX }));
      return done();
    }
    // A runner that is not connected and not asleep (the hub or the workspace has just restarted) is waited for a while.
    if (!server.triggers.isOnline(user) && !server.sleep.sleeps(user) && this.#now() - row.received_at < this.#offlineWaitMs) return 'wait';
    const attachments: UploadInfo[] = [];
    if (payload.file) {
      if (server.chat.isCommand(text)) {
        reply(this.#refusalText(user, 'command_with_attachments'));
        return done();
      }
      // As on the board, but a workspace that is offline and not asleep is told at once, before anything is fetched.
      const refusal = uploadRefusal(server, own);
      if (refusal) {
        reply(this.#refusalText(user, refusal === 'workspace_offline' ? 'workspace_offline' : 'no_files'));
        return done();
      }
      const fetched = await this.#fetchFile(own, payload.file);
      if (this.#closed) {
        if (fetched.ok) server.uploads.delete(own, fetched.upload.id);
        return;
      }
      if (!fetched.ok) {
        reply(this.#refusalText(user, fetched.reason, { max: Math.round(server.uploads.maxBytes / (1024 * 1024)) }));
        return done();
      }
      attachments.push(fetched.upload);
    }
    const submitted = await submitMessage(server, user, { conversation: conversationFor(topic), text, attachments, key, channel: 'telegram' });
    done();
    if (!submitted.ok) {
      for (const upload of attachments) server.uploads.delete(own, upload.id);
      reply(this.#refusalText(user, submitted.code));
      return;
    }
    // A command of the hub's (help, new, stop) was answered at once: the answer goes back as well, as
    // one of the hub's own sentences, so its Markdown is read into plain text here.
    if (submitted.body.run === null && 'notice' in submitted.body) reply(cutForChannel(markdownAsPlainText(submitted.body.notice.text), language));
  }

  /** A file of the bot's, fetched (one at a time) with its size checked before and while it is read, and kept as an upload as a file attached on the board is. */
  async #fetchFile(own: Records, file: InFile): Promise<{ ok: true; upload: UploadInfo } | { ok: false; reason: 'too_large' | 'uploads_full' | 'file_failed' }> {
    const uploads = this.#options.server().uploads;
    const max = uploads.maxBytes;
    if (file.size !== null && file.size > max) return { ok: false, reason: 'too_large' };
    const turn = this.#downloads.then(async () => {
      const signal = this.#running?.signal;
      const api = this.#api!;
      const info = await api.call<{ file_path?: unknown; file_size?: unknown }>('getFile', { file_id: file.id }, { timeoutMs: this.#times.requestMs, signal });
      if (!isObject(info) || typeof info.file_path !== 'string') throw new TelegramError('invalid', { detail: 'getFile' });
      if (typeof info.file_size === 'number' && info.file_size > max) throw new TelegramError('too_large');
      return api.download(info.file_path, { maxBytes: max, timeoutMs: DOWNLOAD_MS, signal });
    });
    this.#downloads = turn.catch(() => {});
    let bytes: Buffer;
    try {
      bytes = await turn;
    } catch (error) {
      if (error instanceof TelegramError && error.kind === 'too_large') return { ok: false, reason: 'too_large' };
      this.#options.log(`telegram.file-failed @${own.account}: ${error instanceof TelegramError ? error.short : 'error'}`);
      return { ok: false, reason: 'file_failed' };
    }
    const type = typeByBytes(bytes);
    const extension = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf', 'application/zip': '.zip', 'text/plain': '.txt' }[type] ?? '';
    const name = file.name ?? `telegram-${file.kind}-${new Date(this.#now()).toISOString().slice(0, 10)}${extension}`;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    });
    const received = await uploads.receive(own, name, type, body, bytes.length);
    if (received.ok) return { ok: true, upload: received.upload };
    return { ok: false, reason: received.reason === 'too_large' ? 'too_large' : received.reason === 'uploads_full' ? 'uploads_full' : 'file_failed' };
  }

  // --- What goes out -----------------------------------------------------------

  /**
   * A run ended. The answer to a message that came through a channel goes back there (or, when it left
   * no answer, the sentence of its failure); a routine's result goes to the channels its `tell` names.
   */
  runEnded(own: Records, run: EndedRun): void {
    const user = own.account;
    const tile = this.#tileOf(own, run.conversation);
    // A tile chat removed with its runs: nothing of it goes out.
    if (tile === undefined) return;
    if (run.via) {
      const text = run.answer ?? run.failure;
      // The files the answer names go with it, in the channel's own way.
      if (text) this.#deliver(user, run.via, text, null, run.id, run.answer ? this.#chatFiles(user, run.answer) : [], tile);
    }
    const routine = run.routine ? this.#options.server().routines.get(own, run.routine.id) : null;
    if (run.answer) {
      for (const channel of routine?.tell ?? []) this.#deliver(user, channel, run.answer, routine!.title, run.id, [], tile, routine!.widget);
    }
    // What the run prepared for the person to ask goes after it, to be sent off from there.
    const there = run.via === 'telegram' || routine?.tell.includes('telegram');
    if (there) for (const ask of this.#options.server().asks.preparedBy(user, run.id)) this.#queueAsk(user, ask);
  }

  /** The tile chat of a conversation: null for the board's assistant, undefined for a tile chat that is gone. */
  #tileOf(own: Records, conversation: Conversation): TileChatRecord | null | undefined {
    const widget = tileOfConversation(conversation);
    if (widget === null) return null;
    return this.#options.server().tileChats.get(own, widget) ?? undefined;
  }

  /**
   * `bin/board tell` from an assistant's run: to every channel the person switched on
   * for it, at most 5 times a run. Null when there is none; the board shows each text that went, as a
   * notice `told` with the files it carried under it, and each that did not,
   * with why. On Telegram each file is a message of its own after the text, counted toward the day's
   * 40; by mail the files are named, with where they are on the board.
   */
  tell(own: Records, run: string, text: string, fileIds: readonly string[] = []): TellResponse | 'no_channel' | 'tell_limit' {
    const user = own.account;
    const channels = CHANNEL_NAMES.filter((channel) => {
      const link = this.#link(user, channel);
      if (link?.assistant !== true) return false;
      if (channel === 'telegram') return this.#api !== null && link.chatId !== null;
      if (channel === 'device') return this.#options.server().devices?.has(user) === true;
      return this.#options.mail !== null;
    });
    if (channels.length === 0) return 'no_channel';
    const { chat } = this.#options.server();
    if (chat.toldBy(user, run) >= CHANNEL_LIMITS.tellsPerRun) return 'tell_limit';
    // It goes as from the conversation of its run: a tile chat's into its topic, or with its title.
    const conversation = chat.runConversation(user, run) ?? 'assistant';
    const tile = this.#tileOf(own, conversation) ?? null;
    // The told notice names its files as an answer does, so that the board shows them under it.
    const suffix = fileIds.length > 0 ? `\n\n${fileIds.map((id) => `file:${id}`).join(' ')}` : '';
    return {
      told: channels.map((channel) => {
        const outcome = this.#deliver(user, channel, text, null, run, fileIds, tile);
        if (outcome.queued) {
          chat.told(user, run, channel, cutForChannel(text, this.#language(user)) + suffix, tile ? tileConversation(tile.widget) : 'assistant');
          return { channel, sent: true, ...(outcome.filesNotSent.length > 0 ? { filesNotSent: outcome.filesNotSent.map((id) => ({ ref: `file:${id}`, reason: 'daily_limit' as const })) } : {}) };
        }
        return { channel, sent: false, reason: outcome.why === 'off' ? 'not_available' : outcome.why };
      }),
    };
  }

  /** A text (and the given files of a tell) to one channel of the account, or why not; a limit or a channel that cannot send is told on the board. */
  #deliver(
    user: string,
    channel: ChannelName,
    text: string,
    about: string | null,
    run: string | null,
    fileIds: readonly string[] = [],
    tile: TileChatRecord | null = null,
    routineWidget: string | null = null,
  ): { queued: true; filesNotSent: string[] } | { queued: false; why: 'daily_limit' | 'not_available' | 'no_address' | 'off' } {
    const language = this.#language(user);
    const conversation: Conversation = tile ? tileConversation(tile.widget) : 'assistant';
    const link = this.#link(user, channel);
    // Nothing goes out for a suspended account, nor any of its files.
    if (!link || this.#options.accounts.suspended(user)) return { queued: false, why: 'off' };
    text = this.#namedRefs(user, text);
    let why: 'daily_limit' | 'not_available' | 'no_address' | 'off' | null = null;
    const filesNotSent: string[] = [];
    if (channel === 'telegram') {
      if (!this.#api || !link.chatId) return { queued: false, why: 'off' };
      const body = cutForChannel(about ? `${about}\n\n${text}` : text, language);
      const place = { tile: tile?.widget ?? null };
      const textRow = this.#queueTelegram(user, link.chatId, body, true, null, place);
      if (textRow === null) why = 'daily_limit';
      else {
        // Each file is a message of its own after the text, and counts as one.
        for (const id of fileIds) {
          if (this.#queueTelegram(user, link.chatId, '', true, { file: id, follows: textRow }, place) !== null) continue;
          filesNotSent.push(id);
          this.#fileNotSent({ user_id: user, file: id, tile: place.tile }, 'file_daily_limit', run);
        }
      }
    } else if (channel === 'device') {
      // A title and the first line, to every device of the account: the routine's tile or the tile
      // chat's tile by its name, else the routine's name, else the board's.
      const devices = this.#options.server().devices;
      const widget = routineWidget ?? tile?.widget ?? null;
      if (!devices) why = 'not_available';
      else if (!devices.has(user)) return { queued: false, why: 'off' };
      else if (!this.#takeDay(user, 'device')) why = 'daily_limit';
      else
        devices.queue(user, {
          kind: about !== null ? 'routine' : 'tell',
          title: about ?? tile?.title ?? null,
          widget,
          text: markdownAsPlainText(text),
          navigate: widget !== null ? tilePath(widget) : '/',
          conversation,
          notify: true,
        });
    } else {
      const mail = this.#options.mail;
      const address = this.#options.accounts.address(user);
      if (!mail) return { queued: false, why: 'off' };
      if (!address) why = 'no_address';
      else if (!mail.available('told')) why = 'not_available';
      else if (!this.#takeDay(user, 'mail')) why = 'daily_limit';
      else mail.queueTold(address, language, about ?? tile?.title ?? null, cutForChannel(this.#withFileNames(user, markdownAsPlainText(text), fileIds, language), language));
    }
    if (why !== null) {
      this.#notSent(user, channel, why, run, tile?.widget ?? null);
      return { queued: false, why };
    }
    return { queued: true, filesNotSent };
  }

  /** The account's own files of the chat, not expired, that a text names (at most 4, as a tell's). */
  #chatFiles(user: string, text: string): string[] {
    const files = this.#options.server().givenFiles;
    return extractFileRefs(text)
      .filter((id) => {
        const file = files.get(user, id);
        return file !== null && file.kind === 'chat' && !file.expired;
      })
      .slice(0, TELL_FILES_MAX);
  }

  /** In a channel's text, a reference to one of the account's files reads as the file's name. */
  #namedRefs(user: string, text: string): string {
    const files = this.#options.server().givenFiles;
    return text.replace(/\bfile:([0-9a-f]{24})\b/g, (whole, id: string) => {
      const name = files.get(user, id)?.name;
      return name ? `[${name}]` : whole;
    });
  }

  /**
   * By mail, a file is not attached but named, with where the person finds it, so that a mail
   * carries nothing a workspace made but text.
   */
  #withFileNames(user: string, text: string, fileIds: readonly string[], language: Language): string {
    if (fileIds.length === 0) return text;
    const files = this.#options.server().givenFiles;
    const names = fileIds.map((id) => files.get(user, id)?.name).filter((n): n is string => Boolean(n));
    if (names.length === 0) return text;
    const where =
      language === 'de'
        ? `Dateien dazu, auf deinem Board im Chat des Assistenten unter dieser Nachricht: ${names.join(', ')}`
        : `Files with it, on your board in the assistant's chat under this message: ${names.join(', ')}`;
    return `${text}\n\n${where}`;
  }

  /** The board says that a message was not sent, and why, in the conversation the message came from. */
  #notSent(
    user: string,
    channel: ChannelName,
    why: 'daily_limit' | 'not_available' | 'no_address' | 'refused' | 'gave_up' | 'perhaps',
    run: string | null = null,
    tile: string | null = null,
  ): void {
    void this.#onBoard(user, channel, say(`channel.${channel}.${why}` as HubCode, { n: CHANNEL_LIMITS.perDay }), run, tile);
  }

  /** The board says which file of a message did not go to Telegram, and why, in the conversation the message came from. */
  #fileNotSent(
    row: { user_id: string; file: string | null; tile: string | null },
    why: 'file_daily_limit' | 'file_refused' | 'file_gave_up' | 'file_perhaps' | 'file_gone',
    run: string | null = null,
    reason = '',
  ): void {
    const name = (row.file && this.#options.server().givenFiles.get(row.user_id, row.file)?.name) || 'file';
    void this.#onBoard(row.user_id, 'telegram', say(`channel.telegram.${why}` as HubCode, { name, n: CHANNEL_LIMITS.perDay, reason: reason || 'no reason given' }), run, row.tile);
  }

  /** A notice in the chat of the tile `tile` while it has one, else in the board's assistant's. */
  async #onBoard(user: string, channel: ChannelName, sentence: Sentence, run: string | null, tile: string | null): Promise<void> {
    const { accountRecords, tileChats, chat } = this.#options.server();
    try {
      const there = tile !== null && tileChats.get(await accountRecords.of(user), tile) !== null;
      chat.channelNotice(user, channel, sentence, run, there ? tileConversation(tile) : 'assistant');
    } catch (error) {
      if (!this.#closed) this.#options.log(`channels.notice-failed @${user}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    }
  }

  /**
   * Into the outbox, counted toward the day's 40: a text, or one given file that follows
   * a text. The row's id, or null when the day's 40 are used up; `notify`: an assistant's text, which
   * is Markdown and of which the board is told if it cannot be sent (OutboxRow.notify). `place`: the
   * tile chat it is of, or the topic a reply goes into.
   */
  #queueTelegram(user: string, chatId: string, text: string, notify: boolean, file: { file: string; follows: number } | null = null, place: RowPlace = {}): number | null {
    if (!this.#takeDay(user, 'telegram')) return null;
    const now = this.#now();
    const id = Number(
      this.#db
        .prepare('INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, file, follows, tile, thread_id, ask) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(user, chatId, text, now, now, notify ? 1 : 0, file?.file ?? null, file?.follows ?? null, place.tile ?? null, isThread(place.thread) ? place.thread : null, place.ask ?? null).lastInsertRowid,
    );
    queueMicrotask(() => void (file ? this.#files : this.#texts).now());
    return id;
  }

  /**
   * Sends what is due, one message after another, while this process holds the duty. A message
   * Telegram may have got is never sent again (`sending` is set before the request): after an answer
   * that it did not take one is tried again (a 429 after its retry_after, a network failure before
   * it arrived after 10 s, 1 and 5 minutes), one it refused or that may have arrived is given up, and
   * one not sent within an hour is dropped; the board is told of each but the hub's own replies.
   */
  async #pumpTexts(): Promise<void> {
    const running = this.#running;
    if (!running || !this.#api || this.#closed) return;
    try {
      await this.#pumpRows(running);
    } finally {
      this.#scheduleOutbox();
    }
  }

  async #pumpRows(running: AbortController): Promise<void> {
    const api = this.#api!;
    for (;;) {
      if (this.#running !== running || this.#closed) return;
      this.#dropOld();
      const row = this.#db.prepare('SELECT * FROM telegram_outbox WHERE sending = 0 AND due_at <= ? AND file IS NULL ORDER BY id LIMIT 1').get(this.#now()) as OutboxRow | undefined;
      if (!row) break;
      // Claimed by a compare-and-set: a row another process claimed meanwhile is its own.
      if (this.#db.prepare('UPDATE telegram_outbox SET sending = 1 WHERE id = ? AND sending = 0').run(row.id).changes !== 1) continue;
      if (this.#dropSuspended(row)) continue;
      const place = await this.#placeOf(row);
      if (place === null) continue;
      const options = { timeoutMs: this.#times.requestMs, signal: running.signal };
      const ask = row.ask === null ? null : await this.#askOf(row, row.ask);
      if (row.ask !== null && ask === null) {
        // Answered, settled or taken back since it was queued: nothing is said.
        this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
        continue;
      }
      /** The row into a topic, or (null) into the chat itself, with the tile chat's title in front there. */
      const send = async (thread: number | null): Promise<void> => {
        const heading = thread === null ? place.heading : null;
        const message = ask
          ? { ...plainMessage(row.chat_id, ask.text), reply_markup: { inline_keyboard: ask.buttons } }
          : row.notify === 1
            ? markdownMessage(row.chat_id, row.body, { threadId: thread, heading })
            : plainMessage(row.chat_id, heading ? `${heading}\n${row.body}` : row.body, thread);
        try {
          await api.call('sendMessage', message, options);
        } catch (error) {
          // A topic that is gone is no refusal of the message: handled by the caller, never
          // sent again here without its topic.
          if (isTopicGone(error)) throw error;
          // Telegram refused the request itself (400) of a message with entities, so it did not arrive:
          // the same text once more at once without them, rather than nothing, into the same place.
          // Every other failure, and a refusal of that second send, is handled below as for any message.
          if (!('entities' in message) || !(error instanceof TelegramError) || error.kind !== 'refused' || error.status !== 400) throw error;
          this.#options.log(`telegram.entities-refused @${row.user_id}: ${error.short}`);
          await api.call('sendMessage', plainMessage(row.chat_id, String(message.text), thread), options);
        }
      };
      try {
        try {
          await send(place.thread);
        } catch (error) {
          if (place.thread === null || !(isTopicGone(error))) throw error;
          // The topic is not there any more (the person deleted it; it is made anew): this one goes into
          // the chat itself, once, with the tile chat's title.
          await this.#topicFailed(row, place.thread);
          await send(null);
        }
        this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
      } catch (error) {
        // Stopped in the middle (the hub ends, or the duty went): it may have arrived, so its row says so for the next holder.
        if (running.signal.aborted || this.#closed) return;
        this.#sendFailed(row, error instanceof TelegramError ? error : new TelegramError('network', { mayHaveArrived: true }));
      }
      // A text that went (or was given up) lets its files go.
      void this.#files.now();
    }
  }

  /** A question's words and buttons as they are now; null when it cannot be read, too: it is in the person's bell. */
  async #askOf(row: OutboxRow, ask: string): Promise<AskMessage | null> {
    try {
      return await this.#options.server().asks.inTelegram(row.user_id, ask);
    } catch (error) {
      if (!this.#closed) this.#options.log(`telegram.ask-failed @${row.user_id}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      return null;
    }
  }

  /** Rows not sent within an hour are dropped and told; a text's files go with it. */
  #dropOld(): void {
    for (const old of this.#db.prepare('SELECT * FROM telegram_outbox WHERE sending = 0 AND queued_at <= ? ORDER BY id').all(this.#now() - SEND_DROP_MS) as unknown as OutboxRow[]) {
      if (this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ? AND sending = 0').run(old.id).changes !== 1) continue;
      this.#options.log(`telegram.dropped @${old.user_id}: not sent within an hour`);
      if (old.file !== null) {
        if (old.notify === 1) this.#fileNotSent(old, 'file_gave_up');
        continue;
      }
      this.#db.prepare('DELETE FROM telegram_outbox WHERE follows = ?').run(old.id);
      if (old.notify === 1) this.#notSent(old.user_id, 'telegram', 'gave_up', null, old.tile);
    }
  }

  /**
   * The files, in a lane of their own beside the texts, so that a large file
   * never holds up anyone's text: one upload at a time for the whole server, the account whose last
   * file went longest ago first, and a file only after its text has left the outbox (sent; a text
   * not sent takes its files with it). A picture goes as a photo where Telegram takes it as one, else
   * as a document. A file that fails is told on the board by its name; it is never sent again, and
   * its text is never sent again for it.
   */
  async #pumpFiles(): Promise<void> {
    const running = this.#running;
    if (!running || !this.#api || this.#closed) return;
    try {
      for (;;) {
        if (this.#running !== running || this.#closed) return;
        this.#dropOld();
        const due = this.#db
          .prepare(
            `SELECT * FROM telegram_outbox f WHERE f.sending = 0 AND f.file IS NOT NULL AND f.due_at <= ?
               AND NOT EXISTS (SELECT 1 FROM telegram_outbox t WHERE t.id = f.follows) ORDER BY f.id`,
          )
          .all(this.#now()) as unknown as OutboxRow[];
        if (due.length === 0) break;
        // Turns by account: the one served longest ago (or never) first, its oldest file.
        const row = due.reduce((best, r) => ((this.#fileTurns.get(r.user_id) ?? 0) < (this.#fileTurns.get(best.user_id) ?? 0) ? r : best));
        if (this.#db.prepare('UPDATE telegram_outbox SET sending = 1 WHERE id = ? AND sending = 0').run(row.id).changes !== 1) continue;
        this.#fileTurns.set(row.user_id, this.#now());
        await this.#sendFile(row, running);
        if (this.#fileTurns.size > 10_000) this.#fileTurns.clear();
      }
    } finally {
      this.#scheduleOutbox();
    }
  }

  /**
   * What an account queued before it was suspended does not go out either, a text with its files
   * and a file on its own; nobody is told (its board is shown to nobody), and nothing is kept to send after an `unsuspend`.
   */
  #dropSuspended(row: OutboxRow): boolean {
    if (!this.#options.accounts.suspended(row.user_id)) return false;
    this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ? OR follows = ?').run(row.id, row.id);
    this.#options.log(`telegram.dropped @${row.user_id}: the account is suspended`);
    return true;
  }

  async #sendFile(row: OutboxRow, running: AbortController): Promise<void> {
    const api = this.#api!;
    if (this.#dropSuspended(row)) return;
    const place = await this.#placeOf(row);
    if (place === null) return;
    const loaded = await this.#options.server().givenFiles.read(row.user_id, row.file!);
    if (!loaded) {
      this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
      if (row.notify === 1) this.#fileNotSent(row, 'file_gone');
      return;
    }
    const { file, bytes } = loaded;
    const send = async (thread: number | null): Promise<void> => {
      const options = { timeoutMs: Math.max(this.#times.requestMs, DOWNLOAD_MS), signal: running.signal, threadId: thread };
      const asDocument = () => api.sendFile('sendDocument', 'document', row.chat_id, file.name, file.type, bytes, null, options);
      if (!photoFits(file)) return void (await asDocument());
      try {
        await api.sendFile('sendPhoto', 'photo', row.chat_id, file.name, file.type, bytes, null, options);
      } catch (error) {
        // Telegram would not make a photo of it (its own measure of a picture): it goes as a document.
        // A topic that is gone is not that.
        if (!(error instanceof TelegramError && error.kind === 'refused' && error.status === 400) || isTopicGone(error)) throw error;
        await asDocument();
      }
    };
    try {
      try {
        await send(place.thread);
      } catch (error) {
        if (place.thread === null || !(isTopicGone(error))) throw error;
        await this.#topicFailed(row, place.thread);
        await send(null);
      }
      this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
    } catch (error) {
      if (running.signal.aborted || this.#closed) return;
      this.#sendFailed(row, error instanceof TelegramError ? error : new TelegramError('network', { mayHaveArrived: true }));
    }
  }

  #sendFailed(row: OutboxRow, error: TelegramError): void {
    const now = this.#now();
    const tell = (why: 'refused' | 'gave_up' | 'perhaps') => {
      this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ?').run(row.id);
      this.#options.log(`telegram.not-sent @${row.user_id}: ${error.short}`);
      if (row.file !== null) {
        // Only this file; its text went (it is no longer in the outbox), and goes never again.
        if (row.notify === 1) this.#fileNotSent(row, `file_${why}`, null, error.status ? `${error.status}${error.detail ? `, ${error.detail}` : ''}` : error.detail);
        return;
      }
      // A text not sent takes its files with it; the notice says the message stays on the board.
      this.#db.prepare('DELETE FROM telegram_outbox WHERE follows = ?').run(row.id);
      if (row.notify === 1) this.#notSent(row.user_id, 'telegram', why, null, row.tile);
    };
    if (error.kind === 'refused' && error.status === 429) {
      const wait = Math.min((error.retryAfter ?? 5) * 1000, SEND_DROP_MS);
      this.#db.prepare('UPDATE telegram_outbox SET sending = 0, due_at = ? WHERE id = ?').run(now + wait, row.id);
      return;
    }
    if (error.kind === 'refused' && (error.status ?? 0) < 500) return tell('refused');
    if (error.mayHaveArrived) return tell('perhaps');
    const tries = row.tries + 1;
    if (tries >= SEND_TRIES.length) return tell('gave_up');
    this.#db.prepare('UPDATE telegram_outbox SET sending = 0, tries = ?, due_at = ? WHERE id = ?').run(tries, row.queued_at + SEND_TRIES[tries]!, row.id);
  }

  /**
   * Where a row goes, looked up as it is sent: a tile chat's row into its topic while the bot's
   * topics are on and it has one, else into the chat with its title as a heading; a reply into the
   * topic it answers. Null (and the row gone, with its files) for a tile chat that was removed.
   */
  async #placeOf(row: OutboxRow): Promise<{ thread: number | null; heading: string | null } | null> {
    if (row.tile === null) return { thread: isThread(row.thread_id) && this.topicsOn() ? row.thread_id : null, heading: null };
    const { accountRecords, tileChats } = this.#options.server();
    const tile = tileChats.get(await accountRecords.of(row.user_id), row.tile);
    if (!tile) {
      this.#db.prepare('DELETE FROM telegram_outbox WHERE id = ? OR follows = ?').run(row.id, row.id);
      return null;
    }
    const thread = this.topicsOn() && isThread(tile.threadId) ? tile.threadId : null;
    return { thread, heading: tile.title };
  }

  /** A topic a row could not go into is gone: it is forgotten, and its tile chat gets a new one. */
  async #topicFailed(row: OutboxRow, thread: number): Promise<void> {
    this.#options.log(`telegram.topic-gone @${row.user_id}: sent into the chat itself`);
    const { accountRecords, tileChats } = this.#options.server();
    if (row.tile !== null) tileChats.forgetThread(await accountRecords.of(row.user_id), thread);
  }

  /** A tile chat was opened: its topic is made by the process that holds the duty, now if it is this one. */
  tileChatOpened(): void {
    queueMicrotask(() => void this.#topics.now());
  }

  /**
   * A tile chat was removed: what waits to go out for it goes too, and its topic, if it has one, is
   * marked as removed: renamed to its title and a word for that, in the person's language. Telegram
   * closes topics of forum groups only, and a deleted topic would take the person's messages with it,
   * so it stays in their chat; they may delete it there themselves.
   */
  tileChatRemoved(user: string, chat: TileChatRecord): void {
    this.#db.prepare('DELETE FROM telegram_outbox WHERE user_id = ? AND (tile = ? OR follows IN (SELECT id FROM telegram_outbox WHERE user_id = ? AND tile = ?))').run(user, chat.widget, user, chat.widget);
    this.#markRemoved(user, chat);
  }

  #markRemoved(user: string, chat: TileChatRecord): void {
    const link = this.#link(user, 'telegram');
    if (!isThread(chat.threadId) || !link?.chatId || !this.#api) return;
    const name = removedTopicName(chat.title, this.#language(user));
    const now = this.#now();
    this.#db.prepare('INSERT INTO telegram_topic_ends (user_id, chat_id, thread_id, name, queued_at, due_at) VALUES (?, ?, ?, ?, ?, ?)').run(user, link.chatId, chat.threadId, name, now, now);
    queueMicrotask(() => void this.#topics.now());
  }

  /**
   * While this process holds the duty: marks the topics of removed tile chats as removed, and, while
   * the bot's topics are on, makes the topics that tile chats of paired accounts lack. One look at a
   * time, so that two quick openings of the same tile make one topic. A topic made for a tile chat
   * that was removed or opened anew meanwhile holds nothing, and is deleted again.
   *
   * createForumTopic is not idempotent: when its answer is lost (a timeout after Telegram made the
   * topic), the next try makes a second one, and the first stays empty in the person's chat.
   */
  async #pumpTopics(): Promise<void> {
    const running = this.#running;
    if (!running || !this.#api || this.#closed) return;
    const api = this.#api;
    const options = { timeoutMs: this.#times.requestMs, signal: running.signal };
    for (const end of this.#db.prepare('SELECT * FROM telegram_topic_ends WHERE due_at <= ? ORDER BY id LIMIT ?').all(this.#now(), TOPICS_PER_LOOK) as {
      id: number;
      user_id: string;
      chat_id: string;
      thread_id: number;
      name: string | null;
      queued_at: number;
    }[]) {
      if (this.#running !== running || this.#closed) return;
      try {
        if (end.name === null) await api.call('deleteForumTopic', { chat_id: end.chat_id, message_thread_id: end.thread_id }, options);
        else await api.call('editForumTopic', { chat_id: end.chat_id, message_thread_id: end.thread_id, name: end.name }, options);
        this.#db.prepare('DELETE FROM telegram_topic_ends WHERE id = ?').run(end.id);
      } catch (error) {
        if (running.signal.aborted || this.#closed) return;
        const short = error instanceof TelegramError ? error.short : 'error';
        const later = error instanceof TelegramError && error.kind === 'refused' && error.status === 429 ? (error.retryAfter ?? 5) * 1000 : TOPIC_RETRY_MS;
        // Refused (gone, say, or not for this chat), or not done within the hour: left as it is, and said in the log.
        if ((error instanceof TelegramError && error.kind === 'refused' && error.status !== 429 && (error.status ?? 0) < 500) || this.#now() - end.queued_at > SEND_DROP_MS) {
          this.#db.prepare('DELETE FROM telegram_topic_ends WHERE id = ?').run(end.id);
          this.#options.log(`telegram.topic-not-${end.name === null ? 'deleted' : 'renamed'} @${end.user_id}: ${short}`);
        } else this.#db.prepare('UPDATE telegram_topic_ends SET due_at = ? WHERE id = ?').run(this.#now() + later, end.id);
      }
    }
    if (!this.topicsOn()) return;
    const { accountRecords, tileChats } = this.#options.server();
    let made = 0;
    for (const { account: user, id: widget } of await accountRecords.due(TILE_CHAT, this.#now())) {
      if (this.#running !== running || this.#closed || made === TOPICS_PER_LOOK) return;
      if (this.#options.accounts.suspended(user)) continue;
      const own = await accountRecords.of(user);
      const chat = tileChats.get(own, widget);
      const chatId = this.#link(user, 'telegram')?.chatId ?? null;
      if (!chat || chat.threadId !== null) continue;
      if (chatId === null) {
        tileChats.waitForTopic(own, widget, null);
        continue;
      }
      made += 1;
      try {
        const topic = await api.call<{ message_thread_id?: unknown }>('createForumTopic', { chat_id: chatId, name: [...chat.title].slice(0, 128).join('') }, options);
        const thread = isObject(topic) && isThread(topic.message_thread_id) ? topic.message_thread_id : null;
        if (thread === null) throw new TelegramError('invalid', { detail: 'createForumTopic' });
        // Still the same opening of the tile chat, in the same chat: it is its topic. Otherwise it is deleted again.
        if (this.#link(user, 'telegram')?.chatId === chatId && tileChats.setThread(own, chat, thread)) {
          this.#options.log(`telegram.topic-made @${user}`);
        } else {
          const now = this.#now();
          this.#db.prepare('INSERT INTO telegram_topic_ends (user_id, chat_id, thread_id, name, queued_at, due_at) VALUES (?, ?, ?, NULL, ?, ?)').run(user, chatId, thread, now, now);
        }
      } catch (error) {
        if (running.signal.aborted || this.#closed) return;
        const wait = error instanceof TelegramError && error.kind === 'refused' && error.status === 429 ? (error.retryAfter ?? 5) * 1000 : TOPIC_RETRY_MS;
        tileChats.waitForTopic(own, widget, this.#now() + wait);
        this.#options.log(`telegram.topic-failed @${user}: ${error instanceof TelegramError ? error.short : 'error'}`);
      }
    }
  }

  /** The next look at the outbox: when its next row falls due (the timer every few seconds is there besides). */
  #scheduleOutbox(): void {
    if (this.#outboxNext) clearTimeout(this.#outboxNext);
    this.#outboxNext = null;
    if (!this.#running || this.#closed) return;
    let next: { at: number | null };
    try {
      next = this.#db.prepare('SELECT MIN(due_at) AS at FROM telegram_outbox WHERE sending = 0').get() as { at: number | null };
    } catch {
      return; // the timer every few seconds looks again
    }
    if (next.at === null) return;
    this.#outboxNext = setTimeout(() => {
      void this.#texts.now();
      void this.#files.now();
    }, Math.max(0, next.at - this.#now()));
    this.#outboxNext.unref();
  }
}
