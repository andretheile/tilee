// A stand-in for a person's open board (shell/src/page/session.ts), through the path a browser takes:
// it signs in with the handle and the password (POST /api/session), and at load asks what the board
// asks (the board, then the event stream, the account, the assets, the shares, the agents, the
// connections, the jobs and the onboarding), then for every tile its document from the second
// listener and its data, and the query tile's query. It asks for its notices when it opens and, after
// each `notices` event, after a random wait of up to NOTICES_SPREAD_MS, one request at a time, as the
// bell does. Each page comes from an address of its own, which the trusted proxy (the command) puts
// into X-Forwarded-For.
//
// While a stage is active, it does what a person does at the board, at the rate it is given:
// reads and writes a tile's data, visits the tile its neighbour shares with it (the list of shared
// tiles, the tile's document and data, a write to it), asks the query tile, searches its tiles by
// words (no embedding service: the hub then searches by words), and, where its account's runner is
// connected, sends the assistant a message and waits on its event stream for the run's end.
//
// With `reopen`, its event stream is opened again after it ended, as the browser does (events.mjs).
// With `trackRuns`, it keeps per run what its stream carried: the text, when each piece arrived, and
// how often the run's end came; and when its stream opened again it asks for the chat, as the page
// does, so that a run that ended while the stream was away counts as ended (`resynced`).

import { Hub, HubError } from '../lib/hub.mjs';
import { QUERY_NAME, QUERY_TILE } from './board.mjs';
import { EventStream } from './events.mjs';
import { failureOf } from './stats.mjs';

const ENDED = new Set(['done', 'failed', 'cancelled']);
/** How long a page waits for the end of a run. */
const RUN_WAIT_MS = 120_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SEARCH_WORDS = ['birthday', 'list', 'money', 'week', 'reading', 'chores', 'contract', 'habit'];
/** The page's wait after a `notices` event: random, up to this long (`within` in shell/src/server/kept.ts). */
const NOTICES_SPREAD_MS = 3000;

export class StandInPage {
  /**
   * @param {{ origin: string, account: { handle: string, tiles: string[], sharedWithMe?: { owner: string, widget: string } }, password: string, address: string, recorder: import('./stats.mjs').Recorder, chat: boolean, reopen?: boolean, trackRuns?: boolean }} options
   */
  constructor(options) {
    this.options = options;
    this.hub = new Hub(options.origin, { headers: { 'x-forwarded-for': options.address } });
    this.events = new EventStream(this.hub, { reopen: options.reopen ?? false, onReopen: options.trackRuns ? () => void this.#resync() : null });
    /** run id → { text, pieces: [at, length of the text so far][], ends, status, endedAt, resynced }, with `trackRuns`. */
    this.runs = new Map();
    if (options.trackRuns) this.hub.listeners.add((event, data) => this.#track(event, data));
    this.recorder = options.recorder;
    this.board = null;
    this.writes = 0;
    this.chatsOpen = 0;
    this.closed = false;
    /** The notices: a request going, whether an event came while it went, and the wait after an event. */
    this.noticesGoing = null;
    this.noticesAgain = false;
    this.noticesSoon = null;
    this.noticesListener = (event) => {
      if (event !== 'notices' || this.noticesSoon) return;
      this.noticesSoon = setTimeout(() => {
        this.noticesSoon = null;
        void this.notices();
      }, Math.random() * NOTICES_SPREAD_MS);
    };
  }

  #run(id) {
    let run = this.runs.get(id);
    if (!run) {
      run = { text: '', pieces: [], ends: 0, status: null, endedAt: null, resynced: false };
      this.runs.set(id, run);
    }
    return run;
  }

  /** After the stream opened again: every run it waits for that is neither the current one nor waiting has ended. */
  async #resync() {
    const chat = await this.call('page.chat-get', 'GET', '/api/chat?conversation=assistant');
    if (!chat) return;
    for (const [id, run] of this.runs) {
      if (run.ends > 0 || chat.run?.id === id || chat.queued > 0) continue;
      const said = chat.messages.filter((m) => m.run === id);
      run.status = said.some((m) => m.role === 'agent') ? 'done' : 'ended';
      run.ends = 1;
      run.resynced = true;
      run.endedAt ??= performance.now();
    }
  }

  #track(event, data) {
    if (event !== 'chat' || !data) return;
    if (typeof data.run === 'string' && data.event?.type === 'text') {
      const run = this.#run(data.run);
      run.text += data.event.text;
      run.pieces.push([performance.now(), run.text.length]);
    } else if (data.run && typeof data.run === 'object' && data.run.id) {
      const run = this.#run(data.run.id);
      run.status = data.run.status;
      if (ENDED.has(data.run.status)) {
        run.ends += 1;
        run.endedAt ??= performance.now();
      }
    }
  }

  /** GET /api/notices; an event while one goes asks once more after it. */
  async notices() {
    if (this.closed) return;
    if (this.noticesGoing) {
      this.noticesAgain = true;
      return;
    }
    this.noticesGoing = this.call('page.notices', 'GET', '/api/notices');
    try {
      await this.noticesGoing;
    } finally {
      this.noticesGoing = null;
    }
    if (this.noticesAgain) {
      this.noticesAgain = false;
      await this.notices();
    }
  }

  /** A request of the page's, timed under `kind`; the answer's body, or undefined after a failure. */
  call(kind, method, route, body) {
    return this.recorder.time(kind, async () => (await this.hub.call(method, route, body)).body);
  }

  /** Signs in, as the sign-in form does; a `busy` hub is asked again after a second, as the page does. */
  async signIn() {
    for (let attempt = 0; attempt < 30; attempt++) {
      const started = performance.now();
      try {
        await this.hub.call('POST', '/api/session', { login: this.options.account.handle, password: this.options.password });
        this.recorder.record('page.sign-in', performance.now() - started);
        return true;
      } catch (error) {
        this.recorder.record('page.sign-in', performance.now() - started, failureOf(error));
        if (!(error instanceof HubError) || error.code !== 'busy') return false;
        await sleep(1000);
      }
    }
    return false;
  }

  /** What the board loads: the board, the event stream, the account and the rest, every tile's document and data. */
  async load() {
    this.board = await this.call('page.board', 'GET', '/api/board');
    if (!this.board) return false;
    await this.recorder.time('page.events-open', () => this.events.open());
    this.hub.listeners.add(this.noticesListener);
    await Promise.all([
      this.notices(),
      ...['/api/assets', '/api/me', '/api/shares', '/api/agents', '/api/connectors', '/api/connects', '/api/jobs', '/api/onboarding', '/api/signin/options'].map((route) =>
        this.call('page.load-other', 'GET', route),
      ),
    ]);
    const placed = new Set(this.board.board.pinned.map((p) => p.widget));
    await Promise.all(
      Object.entries(this.board.widgets)
        .filter(([name]) => placed.has(name))
        .map(async ([name, widget]) => {
          await this.recorder.time('page.tile-doc', () => this.hub.text(widget.url));
          if (name === QUERY_TILE) await this.query();
          else await this.call('page.data-get', 'GET', `/api/data/${name}`);
        }),
    );
    return true;
  }

  /** The tiles with data of this board. */
  #dataTiles() {
    return this.options.account.tiles;
  }

  #pick(list) {
    return list[Math.floor(Math.random() * list.length)];
  }

  async readData() {
    await this.call('page.data-get', 'GET', `/api/data/${this.#pick(this.#dataTiles())}`);
  }

  /** A write as a tile makes it: the data it read, with one change. */
  async writeData() {
    const name = this.#pick(this.#dataTiles());
    const entry = await this.call('page.data-get', 'GET', `/api/data/${name}`);
    if (!entry) return;
    const data = entry.data && typeof entry.data === 'object' ? { ...entry.data, seen: ++this.writes } : { seen: ++this.writes };
    await this.call('page.data-put', 'PUT', `/api/data/${name}`, data);
  }

  /** The tile the neighbour shares: the list of shared tiles, the tile's document, its data, and one write. */
  async visitShared() {
    const shared = this.options.account.sharedWithMe;
    if (!shared) return;
    const list = await this.call('page.shared-list', 'GET', '/api/shared');
    const tile = list?.widgets?.find((w) => w.owner?.handle === shared.owner && w.name === shared.widget);
    if (tile?.url) await this.recorder.time('page.tile-doc', () => this.hub.text(tile.url));
    const route = `/api/shared/${shared.owner}/${shared.widget}/data`;
    const entry = await this.call('page.shared-data', 'GET', route);
    if (entry) await this.call('page.shared-data', 'PUT', route, entry.data && typeof entry.data === 'object' ? { ...entry.data, visited: ++this.writes } : { visited: ++this.writes });
  }

  async query() {
    if (!this.options.account.query) return this.readData();
    await this.call('page.query', 'POST', `/api/queries/${QUERY_TILE}/${QUERY_NAME}`, { params: [7] });
  }

  async search() {
    await this.call('page.search', 'POST', '/api/widgets/search', { q: this.#pick(SEARCH_WORDS) });
  }

  /** A message to the assistant; the id of the run the hub accepted it for, or undefined. */
  async sendChat(text = 'What is on my shopping list?') {
    const answer = await this.call('page.chat-send', 'POST', '/api/chat/messages', { text, conversation: 'assistant' });
    return answer?.run?.id;
  }

  /**
   * A message to the assistant; the run's time from the message to its end, seen on the event stream or, where
   * the end came while the stream was away, once it opened again.
   */
  async chat() {
    if (!this.options.chat) return;
    this.chatsOpen += 1;
    const started = performance.now();
    const ends = new Map();
    const listener = (event, data) => {
      if (event === 'chat' && data?.run && typeof data.run === 'object' && ENDED.has(data.run.status)) ends.set(data.run.id, data.run.status);
    };
    this.hub.listeners.add(listener);
    try {
      const run = await this.sendChat();
      if (!run) return;
      const tracked = this.options.trackRuns ? this.#run(run) : null;
      const status = () => ends.get(run) ?? (tracked && tracked.ends > 0 ? tracked.status : null);
      while (!status() && performance.now() - started < RUN_WAIT_MS) await sleep(20);
      this.recorder.record('chat.run', performance.now() - started, status() === 'done' ? null : `0 run-${status() ?? 'timeout'}`);
    } finally {
      this.hub.listeners.delete(listener);
      this.chatsOpen -= 1;
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.noticesSoon);
    this.hub.listeners.delete(this.noticesListener);
    this.events.close();
  }
}
