// A hub driven over HTTP the way the page drives it (shell/src/client.ts): signed in with a handle
// and a password (POST /api/session), the session cookie on every request, and an Origin equal to
// the hub's own on every request that changes something (the hub refuses a signed-in change
// without it). One event stream (GET /api/events) is held open while the benchmark runs: it
// carries the run's status, its progress and the answers of triggers, as it does for the page,
// and it keeps a sleeping workspace awake as an open page does.

/** An answer of the hub that was not 2xx, with its error code. */
export class HubError extends Error {
  constructor(status, code, message) {
    super(`${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The least time between two requests that make the workspace commit (Hub.paced). */
export const PACE_MS = 5000;

export class Hub {
  /**
   * @param {string} url the hub's address, as the page is opened at, e.g. http://localhost:4400
   * @param {{ headers?: Record<string, string> }} options headers sent with every request, such as
   *   the X-Forwarded-For a proxy adds (the load benchmark gives each stand-in page its own address)
   */
  constructor(url, { headers = {} } = {}) {
    const parsed = new URL(url);
    this.origin = parsed.origin;
    this.extraHeaders = headers;
    /** name → value of the cookies the hub set; only the session's is expected. */
    this.cookies = new Map();
    /** Listeners of the event stream: (event, data) => void. */
    this.listeners = new Set();
    this.stream = null;
  }

  #keepCookies(res) {
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attributes] = line.split(';');
      const at = pair.indexOf('=');
      if (at < 1) continue;
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '';
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  #headers(method, body) {
    const headers = { ...this.extraHeaders, accept: 'application/json' };
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (!['GET', 'HEAD'].includes(method)) headers.origin = this.origin;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return headers;
  }

  /** A request; the parsed JSON answer, or HubError. `raw` sends the body as it is (a tile's data). */
  async call(method, path, body, { raw = false, timeoutMs = 60_000 } = {}) {
    const res = await fetch(`${this.origin}${path}`, {
      method,
      headers: this.#headers(method, body),
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    this.#keepCookies(res);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: a proxy's page, say.
    }
    if (!res.ok) {
      const error = json?.error;
      throw new HubError(res.status, error?.code ?? 'error', error?.message ?? text.slice(0, 200));
    }
    // The hub's own time (to the second), for what is compared with times the hub wrote.
    return { status: res.status, body: json, date: res.headers.get('date') };
  }

  async get(path) {
    return (await this.call('GET', path)).body;
  }

  /** A page of the widget origin, as text (a tile's document, at the address the board gave). */
  async text(url) {
    const res = await fetch(url, { headers: this.extraHeaders, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new HubError(res.status, 'error', `${url.split('?')[0]} answered ${res.status}`);
    return res.text();
  }

  /** Signs in as the page's sign-in form does. The password is sent once and kept nowhere. */
  async signIn(login, password) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.call('POST', '/api/session', { login, password });
        break;
      } catch (error) {
        // `busy`: other passwords are being checked; the hub asks to come back in a second.
        if (!(error instanceof HubError) || error.code !== 'busy' || attempt >= 10) throw error;
        await sleep(1000);
      }
    }
    if (this.cookies.size === 0) throw new Error('the hub signed in but set no cookie');
    return this.get('/api/me');
  }

  async signOut() {
    try {
      await this.call('DELETE', '/api/session');
    } catch {
      // Gone already.
    }
  }

  /** Opens the event stream; resolves once the hub answered it. */
  async openEvents() {
    const controller = new AbortController();
    const res = await fetch(`${this.origin}/api/events`, { headers: { ...this.#headers('GET'), accept: 'text/event-stream' }, signal: controller.signal });
    if (!res.ok || !res.body) throw new HubError(res.status, 'events', 'the event stream did not open');
    this.stream = controller;
    // When the board last changed at the hub: a snapshot, a widget or the history arrived.
    this.listeners.add((event) => {
      if (event === 'board' || event === 'widget' || event === 'history') this.lastBoardEventAt = Date.now();
    });
    void this.#read(res.body).catch(() => {});
  }

  async #read(body) {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = 'message';
        const data = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length === 0) continue;
        let parsed;
        try {
          parsed = JSON.parse(data.join('\n'));
        } catch {
          continue;
        }
        for (const listener of [...this.listeners]) listener(event, parsed);
      }
    }
  }

  closeEvents() {
    this.stream?.abort();
    this.stream = null;
  }

  /**
   * Waits for the first event for which `pick(event, data)` returns something other than undefined,
   * and resolves with that; rejects after `ms`. Start waiting before the request that causes it.
   */
  waitFor(pick, ms, what) {
    let listener;
    let timer;
    const promise = new Promise((resolve, reject) => {
      listener = (event, data) => {
        const value = pick(event, data);
        if (value !== undefined) resolve(value);
      };
      this.listeners.add(listener);
      timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s: ${what}`)), ms);
    });
    return promise.finally(() => {
      this.listeners.delete(listener);
      clearTimeout(timer);
    });
  }

  /**
   * Sends a request whose answer is a trigger for the workspace (`{ trigger }`, 202), and waits for
   * the runner's outcome on the event stream. A board on the hub answers at once, without one.
   */
  async triggered(method, path, body, what, ms = 90_000) {
    const outcomes = new Map();
    const collect = (event, data) => {
      if (event === 'trigger' && data?.id) outcomes.set(data.id, data);
    };
    this.listeners.add(collect);
    try {
      const answer = (await this.call(method, path, body)).body;
      const id = answer?.trigger;
      if (!id) return answer?.outcome ?? { ok: true, ...answer };
      const outcome = outcomes.get(id) ?? (await this.waitFor((event, data) => (event === 'trigger' && data?.id === id ? data : undefined), ms, what));
      if (!outcome.ok) throw new Error(`${what}: ${outcome.message}`);
      return outcome;
    } finally {
      this.listeners.delete(collect);
    }
  }

  /**
   * Runs `action`, a request that makes the workspace commit, no sooner than PACE_MS after the last
   * one ended. The hub takes 30 snapshot uploads a minute from a workspace and every commit costs
   * two (the draft and the published board); a faster pace makes the runner wait and retry, and
   * what the hub shows lags behind the workspace.
   */
  async paced(action) {
    const wait = (this.lastCommitAt ?? 0) + PACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await action();
    } finally {
      this.lastCommitAt = Date.now();
    }
  }

  /** Waits until the history's head is one `ok` accepts; resolves with it. */
  async untilHead(ok, ms, what) {
    const until = Date.now() + ms;
    for (;;) {
      const head = (await this.get('/api/history')).head;
      if (ok(head)) return head;
      if (Date.now() > until) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}`);
      await sleep(500);
    }
  }

  /** Waits until a view of the board is one `ok` accepts; resolves with it. */
  async untilBoard(view, ok, what, ms = 90_000) {
    const until = Date.now() + ms;
    for (;;) {
      const board = await this.get(`/api/board${view === 'published' ? '?view=published' : ''}`);
      if (ok(board)) return board;
      if (Date.now() > until) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what} on the board`);
      await sleep(500);
    }
  }

  /**
   * Waits until the board has been quiet for `quietMs`: no new snapshot, widget or history from the
   * workspace, and the same history head. A builder's commit arrives after its run's end.
   */
  async quiet({ quietMs = 3000, maxMs = 60_000 } = {}) {
    const from = Date.now();
    let head = (await this.get('/api/history')).head;
    let headSince = Date.now();
    while (Date.now() - from < maxMs) {
      await sleep(500);
      const next = (await this.get('/api/history')).head;
      if (next !== head) {
        head = next;
        headSince = Date.now();
      }
      const last = Math.max(this.lastBoardEventAt ?? 0, headSince, from);
      if (Date.now() - last >= quietMs) return head;
    }
    return head;
  }

  /** The board's history head once it has not moved for a while (a commit's snapshot and history arrive after the trigger's answer). */
  async settledHead({ quietMs = 1500, maxMs = 20_000 } = {}) {
    const until = Date.now() + maxMs;
    let head = (await this.get('/api/history')).head;
    let since = Date.now();
    while (Date.now() < until) {
      await sleep(300);
      const next = (await this.get('/api/history')).head;
      if (next !== head) {
        head = next;
        since = Date.now();
      } else if (Date.now() - since >= quietMs) break;
    }
    return head;
  }
}
