// A stand-in for Telegram's Bot API, started by the tests themselves on 127.0.0.1: getMe, getUpdates
// (a long poll that holds until an update comes or its timeout ends), sendMessage, getFile and the
// file download, a press on a button under a message (callback_query, answerCallbackQuery, and
// editMessageText with "not modified" for the same again), and sendPhoto and sendDocument as multipart uploads (what a request of that form
// carries is kept, the file's bytes too); topics of a private chat when the bot has them on
// (createForumTopic, editForumTopic and deleteForumTopic; closeForumTopic refused, as Telegram offers it
// for forum groups only; a message into a topic, one the person deleted), with the
// token in the path as Telegram has it. No test ever reaches Telegram. It can be made hostile: slow, a huge answer, garbage, the same updates again
// whatever the offset, 429 with retry_after, any other refusal, a description that carries the URL
// with the token, and a file larger than it declares.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A token of the right shape that belongs to no bot, put together here so that no scanner takes the file for one. */
export const STAND_IN_TOKEN = ['123456789', 'TEST_ONLY_not_a_real_bot_token_0123456789'].join(':');
export const STAND_IN_BOT = 'tilee_test_bot';

export interface SentMessage {
  chat_id: string;
  message_id: number;
  /** As it stands in the chat now: an edit changes it, and its buttons. */
  text: string;
  /** Its buttons, row by row, as they stand now. */
  buttons: { text: string; callback_data: string }[][];
  /** Everything the hub sent with it: no parse_mode is ever expected. */
  body: Record<string, unknown>;
}

/** A file sent to a chat (sendPhoto, sendDocument), as the multipart body carried it. */
export interface SentFile {
  method: string;
  chat_id: string;
  field: string;
  name: string;
  type: string;
  bytes: Buffer;
  /** The topic it went into, if any. */
  message_thread_id?: number;
}

/** A topic of a private chat, as the stand-in keeps it. */
export interface Topic {
  chat_id: string;
  name: string;
  deleted: boolean;
}

export interface Seen {
  method: string;
  at: number;
  body: Record<string, unknown>;
  /** The hostile answer it got, if any. */
  hostile?: string;
}

type Hostile =
  | { kind: 'slow'; ms: number }
  | { kind: 'huge' }
  | { kind: 'garbage' }
  | { kind: 'refuse'; status: number; retryAfter?: number; description?: string }
  | { kind: 'hang' };

/** The buttons under a message, each within what Telegram takes: 1 to 64 bytes of data. */
function buttonsOf(body: Record<string, unknown>): SentMessage['buttons'] {
  const rows = (body.reply_markup as { inline_keyboard?: SentMessage['buttons'] } | undefined)?.inline_keyboard ?? [];
  for (const button of rows.flat()) if (!button.text || !button.callback_data || Buffer.byteLength(button.callback_data) > 64) throw new Error('BUTTON_DATA_INVALID');
  return rows;
}

export class TelegramStandIn {
  readonly #server: http.Server;
  readonly #updates: Record<string, unknown>[] = [];
  readonly #files = new Map<string, { bytes: Buffer; declared: number }>();
  readonly #waiting = new Set<() => void>();
  #nextUpdate = 1000;
  #nextMessage = 1;
  #nextThread = 500;
  /** The topics made, by their id. */
  readonly topics = new Map<number, Topic>();
  /** Whether getMe says the bot has topics on. */
  topicsOn = false;
  /** Every request, by method, in order. */
  readonly seen: Seen[] = [];
  readonly sent: SentMessage[] = [];
  readonly files: SentFile[] = [];
  /** Hostile answers for a method ("*" for all), used up one by one; `times` Infinity until cleared. */
  readonly #hostile: { method: string; what: Hostile; times: number }[] = [];
  /** Updates below the offset are not forgotten, but sent again (a repeating Telegram). */
  repeat = false;
  token = STAND_IN_TOKEN;

  private constructor(server: http.Server) {
    this.#server = server;
  }

  static async start(): Promise<TelegramStandIn> {
    let standIn: TelegramStandIn;
    const server = http.createServer((req, res) => void standIn.#answer(req, res));
    standIn = new TelegramStandIn(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return standIn;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    for (const wake of this.#waiting) wake();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  /** A hostile answer for the next `times` requests of `method`. */
  hostile(method: string, what: Hostile, times = 1): void {
    this.#hostile.push({ method, what, times });
  }

  calm(): void {
    this.#hostile.length = 0;
  }

  /**
   * A message a person writes to the bot from a chat (private unless `type` says otherwise), its fields
   * in the order Telegram writes them: a chat's `id`, its names, then `type`.
   */
  message(chatId: number, fields: Record<string, unknown> = {}, type = 'private'): number {
    const id = this.#nextUpdate++;
    this.#updates.push({
      update_id: id,
      message: { message_id: this.#nextMessage++, date: Math.floor(Date.now() / 1000), from: { id: chatId, is_bot: false, first_name: 'Ann' }, chat: type === 'private' ? { id: chatId, first_name: 'Ann', username: 'ann_example', type } : { id: chatId, title: 'A group', type }, ...fields },
    });
    for (const wake of this.#waiting) wake();
    return id;
  }

  text(chatId: number, text: string, type = 'private'): number {
    return this.message(chatId, { text }, type);
  }

  /** A message written in a topic of the chat. */
  topicText(chatId: number, thread: number, text: string): number {
    return this.message(chatId, { text, message_thread_id: thread, is_topic_message: true });
  }

  /** What Telegram says of a message into `thread` of `chatId`: null when it may go there. */
  #threadRefusal(chatId: unknown, thread: unknown): string | null {
    if (thread === undefined) return null;
    const topic = this.topics.get(Number(thread));
    if (!this.topicsOn || !topic || topic.deleted || topic.chat_id !== String(chatId)) return 'Bad Request: message thread not found';
    return null;
  }

  /** A press on the button `label` of a message, by the person of `chatId`; `data` instead for what a client of their own sends. */
  press(chatId: number, message: Pick<SentMessage, 'message_id' | 'buttons'>, label: string, data?: string): string {
    const button = message.buttons.flat().find((one) => one.text === label);
    if (!button && data === undefined) throw new Error(`the message has no button "${label}": ${JSON.stringify(message.buttons)}`);
    const id = String(900000 + this.#nextUpdate);
    const person = { id: chatId, is_bot: false, first_name: 'Ann' };
    this.raw({ callback_query: { id, from: person, message: { message_id: message.message_id, date: 0, chat: { id: chatId, first_name: 'Ann', type: 'private' } }, chat_instance: '1', data: data ?? button!.callback_data } });
    return id;
  }

  /** What was said on the screen after a press (`id`), once it was: '' for nothing but that it was taken. */
  async saidAfter(id: string): Promise<string> {
    const answer = await this.waitFor(() => this.seen.find((s) => s.method === 'answerCallbackQuery' && s.body.callback_query_id === id));
    return String(answer.body.text ?? '');
  }

  /** An update as it is, for shapes the hub must survive. */
  raw(update: Record<string, unknown>): void {
    this.#updates.push({ update_id: this.#nextUpdate++, ...update });
    for (const wake of this.#waiting) wake();
  }

  /** A file the bot can fetch; `declared` is the size getFile says (a lie when it differs). */
  file(id: string, bytes: Buffer, declared = bytes.length): void {
    this.#files.set(id, { bytes, declared });
  }

  /** The files sent to a chat. */
  filesTo(chatId: number): SentFile[] {
    return this.files.filter((f) => f.chat_id === String(chatId));
  }

  /** The messages sent to a chat. */
  to(chatId: number): SentMessage[] {
    return this.sent.filter((m) => m.chat_id === String(chatId));
  }

  count(method: string): number {
    return this.seen.filter((s) => s.method === method).length;
  }

  /** Resolves when `test` holds of what was sent, or rejects after `ms`. */
  async waitFor<T>(test: () => T | undefined | false, ms = 5000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const value = test();
      if (value) return value;
      if (Date.now() > end) throw new Error('the stand-in did not see it in time');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  #take(method: string): Hostile | null {
    const at = this.#hostile.findIndex((h) => h.method === method || h.method === '*');
    if (at === -1) return null;
    const entry = this.#hostile[at]!;
    entry.times -= 1;
    if (entry.times <= 0) this.#hostile.splice(at, 1);
    return entry.what;
  }

  async #answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = req.url ?? '/';
    const json = (status: number, body: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(url);
    if (file) {
      this.seen.push({ method: 'download', at: Date.now(), body: { path: file[2] } });
      if (file[1] !== this.token) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const stored = this.#files.get(file[2]!);
      if (!stored) return json(404, { ok: false, error_code: 404, description: 'Not Found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(stored.bytes);
      return;
    }
    const call = /^\/bot([^/]+)\/(\w+)$/.exec(url);
    if (!call) return json(404, { ok: false, error_code: 404, description: 'Not Found' });
    const method = call[2]!;
    let body: Record<string, unknown> = {};
    let upload: SentFile | null = null;
    const type = String(req.headers['content-type'] ?? '');
    if (type.startsWith('multipart/form-data')) {
      // As Telegram reads an upload: the fields, and the file under the method's own field.
      try {
        const form = await new Request('http://stand-in/', { method: 'POST', headers: { 'content-type': type }, body: Buffer.concat(chunks) }).formData();
        for (const [key, value] of form.entries()) {
          if (typeof value === 'string') body[key] = value;
          else upload = { method: '', chat_id: '', field: key, name: value.name, type: value.type, bytes: Buffer.from(await value.arrayBuffer()) };
        }
      } catch {
        return json(400, { ok: false, error_code: 400, description: 'Bad Request: invalid multipart' });
      }
    } else {
      try {
        body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
      } catch {
        return json(400, { ok: false, error_code: 400, description: 'Bad Request: invalid JSON' });
      }
    }
    // Telegram takes the number of a chat as a number and as text.
    if (typeof body.chat_id === 'number') body.chat_id = String(body.chat_id);
    const seen: Seen = { method, at: Date.now(), body };
    this.seen.push(seen);
    if (call[1] !== this.token) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    const hostile = this.#take(method);
    if (hostile) seen.hostile = hostile.kind;
    if (hostile?.kind === 'hang') return; // no answer at all; the hub's timeout ends it
    if (hostile?.kind === 'slow') await new Promise((resolve) => setTimeout(resolve, hostile.ms));
    if (hostile?.kind === 'garbage') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('<html>not json');
      return;
    }
    if (hostile?.kind === 'huge') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const piece = Buffer.alloc(1024 * 1024, 0x20);
      for (let i = 0; i < 20 && !res.destroyed; i++) await new Promise<void>((resolve) => res.write(piece, () => resolve()));
      res.end('{"ok":true,"result":[]}');
      return;
    }
    if (hostile?.kind === 'refuse') {
      return json(hostile.status, {
        ok: false,
        error_code: hostile.status,
        description: hostile.description ?? `Error ${hostile.status}`,
        ...(hostile.retryAfter ? { parameters: { retry_after: hostile.retryAfter } } : {}),
      });
    }
    switch (method) {
      case 'getMe':
        return json(200, { ok: true, result: { id: 123456789, is_bot: true, first_name: 'Tilee', username: STAND_IN_BOT, has_topics_enabled: this.topicsOn } });
      case 'getUpdates': {
        const offset = typeof body.offset === 'number' ? body.offset : 0;
        if (!this.repeat) for (let i = this.#updates.length - 1; i >= 0; i--) if ((this.#updates[i]!.update_id as number) < offset) this.#updates.splice(i, 1);
        const pending = () => (this.repeat ? this.#updates : this.#updates.filter((u) => (u.update_id as number) >= offset)).slice(0, Number(body.limit ?? 100));
        if (pending().length === 0) {
          const timeout = Math.min(Number(body.timeout ?? 0), 60) * 1000;
          await new Promise<void>((resolve) => {
            const wake = () => {
              clearTimeout(timer);
              this.#waiting.delete(wake);
              req.socket.off('close', wake);
              resolve();
            };
            const timer = setTimeout(wake, timeout);
            this.#waiting.add(wake);
            req.socket.once('close', wake);
          });
        }
        return json(200, { ok: true, result: pending() });
      }
      case 'sendMessage': {
        const refused = this.#threadRefusal(body.chat_id, body.message_thread_id);
        if (refused) return json(400, { ok: false, error_code: 400, description: refused });
        const message = this.#nextMessage++;
        this.sent.push({ chat_id: String(body.chat_id), message_id: message, text: String(body.text), buttons: buttonsOf(body), body });
        return json(200, { ok: true, result: { message_id: message, chat: { id: body.chat_id }, text: body.text } });
      }
      case 'answerCallbackQuery':
        return json(200, { ok: true, result: true });
      case 'editMessageText': {
        const message = this.sent.find((m) => m.chat_id === String(body.chat_id) && m.message_id === body.message_id);
        if (!message) return json(400, { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' });
        const buttons = buttonsOf(body);
        if (message.text === body.text && JSON.stringify(message.buttons) === JSON.stringify(buttons)) {
          return json(400, { ok: false, error_code: 400, description: 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message' });
        }
        Object.assign(message, { text: String(body.text), buttons });
        return json(200, { ok: true, result: true });
      }
      case 'sendPhoto':
      case 'sendDocument': {
        const field = method === 'sendPhoto' ? 'photo' : 'document';
        if (!upload || upload.field !== field) return json(400, { ok: false, error_code: 400, description: `Bad Request: there is no ${field} in the request` });
        const refused = this.#threadRefusal(body.chat_id, body.message_thread_id);
        if (refused) return json(400, { ok: false, error_code: 400, description: refused });
        this.files.push({ ...upload, method, chat_id: String(body.chat_id), ...(body.message_thread_id !== undefined ? { message_thread_id: Number(body.message_thread_id) } : {}) });
        return json(200, { ok: true, result: { message_id: this.#nextMessage++, chat: { id: body.chat_id } } });
      }
      case 'createForumTopic': {
        if (!this.topicsOn) return json(400, { ok: false, error_code: 400, description: 'Bad Request: the chat is not a forum' });
        const name = String(body.name ?? '');
        if (name.length < 1 || name.length > 128) return json(400, { ok: false, error_code: 400, description: 'Bad Request: TOPIC_NAME_INVALID' });
        const id = this.#nextThread++;
        this.topics.set(id, { chat_id: String(body.chat_id), name, deleted: false });
        return json(200, { ok: true, result: { message_thread_id: id, name, icon_color: 7322096 } });
      }
      case 'closeForumTopic':
        // Every chat here is a private one, and Telegram closes topics of forum groups only.
        return json(400, { ok: false, error_code: 400, description: 'Bad Request: the chat is not a forum' });
      case 'editForumTopic': {
        const topic = this.topics.get(Number(body.message_thread_id));
        if (!topic || topic.deleted || topic.chat_id !== String(body.chat_id)) return json(400, { ok: false, error_code: 400, description: 'Bad Request: message thread not found' });
        const name = String(body.name ?? '');
        if (name.length < 1 || name.length > 128) return json(400, { ok: false, error_code: 400, description: 'Bad Request: TOPIC_NAME_INVALID' });
        if (name === topic.name) return json(400, { ok: false, error_code: 400, description: 'Bad Request: TOPIC_NOT_MODIFIED' });
        topic.name = name;
        return json(200, { ok: true, result: true });
      }
      case 'deleteForumTopic': {
        const topic = this.topics.get(Number(body.message_thread_id));
        if (!topic || topic.deleted || topic.chat_id !== String(body.chat_id)) return json(400, { ok: false, error_code: 400, description: 'Bad Request: message thread not found' });
        topic.deleted = true;
        return json(200, { ok: true, result: true });
      }
      case 'getFile': {
        const stored = this.#files.get(String(body.file_id));
        if (!stored) return json(400, { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' });
        return json(200, { ok: true, result: { file_id: body.file_id, file_size: stored.declared, file_path: String(body.file_id) } });
      }
      default:
        return json(404, { ok: false, error_code: 404, description: 'Not Found: method not found' });
    }
  }
}
