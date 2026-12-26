// Strangers who come to a server that is open to anybody, each from an address of their own, through the paths
// their browser takes, as a browser was seen to take them: the front page with its files, the three tiles to try
// on it, the gallery, and for some of them an account and its first board. A file of the build is asked for
// once per stranger and nothing stands between them and the hub, as if no cache were in front of it.
//
// A new account needs mail: the relay is the stand-in of the tests (e2e/api/support/smtp-stand-in.ts), which
// speaks the real protocol with TLS, and whose mails the strangers read.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { RELAY_PASSWORD, RELAY_USER, StandInRelay } from '../../e2e/api/support/smtp-stand-in.ts';
import { HubError } from '../lib/hub.mjs';
import { REPO } from '../load/hub-process.mjs';
import { failureOf } from '../load/stats.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PASSWORD = 'a password of ten and more';
/** The tiles that the front page offers to try (TO_TRY in shell/src/gallery/StartersToTry.tsx). */
const TO_TRY = ['st_shopping', 'st_owes', 'st_chores'];
/** How many tiles of the gallery are in sight before anybody scrolls. */
const IN_SIGHT = 8;
/** What a new board asks for beside itself (shell/src/server/kept.ts). */
const NEW_BOARD = ['connects', 'assets', 'shares', 'agents', 'jobs', 'onboarding', 'proposed', 'me', 'asks', 'notices', 'library?lang=en', 'signin/options', 'me/workspace'];

/** The files that the page loads for a stranger, and those that it loads once they make an account. */
function filesOfPage() {
  const folder = path.join(REPO, 'shell', 'dist', 'assets');
  if (!fs.existsSync(folder)) throw new Error('the page is not built: pnpm --filter @tilee/shell build');
  const all = fs.readdirSync(folder).filter((name) => /\.(js|css)$/.test(name));
  const those = (pattern) => all.filter((name) => pattern.test(name)).map((name) => `/assets/${name}`);
  return { stranger: those(/^(early|first|index|BoardApp|shared~.*BoardApp~SignedIn)-/), member: those(/^(SignedIn|shared~SignedIn~said-table)-/) };
}

/** Mail for a hub that is open to anybody: the relay, the settings that name it, and the code in the mail to an address. */
export async function openDoor(dir) {
  const relay = await StandInRelay.start();
  const file = (name, text) => {
    const at = path.join(dir, name);
    fs.writeFileSync(at, text, { mode: 0o600 });
    return at;
  };
  const env = {
    REGISTRATION: 'open',
    WORKSPACE_MODE: 'hybrid',
    MAIL_FROM: 'Tilee <no-reply@example.org>',
    SMTP_HOST: relay.host,
    SMTP_PORT: String(relay.port),
    SMTP_USER: RELAY_USER,
    SMTP_PASSWORD_FILE: file('smtp-password', RELAY_PASSWORD),
    EXTRA_CA_FILE: file('relay.pem', relay.certificate.cert),
    PRIVACY_FILE: file('privacy.md', 'What this server keeps of you.\n'),
  };
  return { relay, env, files: filesOfPage() };
}

/** Connections as a proxy in front of the hub keeps them. */
const agent = new http.Agent({ keepAlive: true, maxSockets: 512 });

export class Stranger {
  /** @param {{ origin: string, tiles: string, door: Awaited<ReturnType<typeof openDoor>>, recorder: import('../load/stats.mjs').Recorder, number: number }} options `tiles` is the address that tiles come from */
  constructor({ origin, tiles, door, recorder, number }) {
    Object.assign(this, { origin, tiles, door, recorder, number });
    // Out of 192 networks by turns, as people come from many (SHARES in crates/kit/src/limits.rs).
    this.address = `${20 + (number % 192)}.${Math.floor(number / 192) % 250}.7.9`;
    this.handle = `stranger${number}`;
    this.cookies = new Map();
    this.stream = null;
  }

  #ask(method, url, body) {
    const sent = body === undefined ? null : JSON.stringify(body);
    const headers = {
      'x-forwarded-for': this.address,
      'accept-encoding': 'zstd, br, gzip',
      ...(this.cookies.size > 0 ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
      ...(method === 'GET' ? {} : { origin: this.origin }),
      ...(sent === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(sent) }),
    };
    return new Promise((resolve, reject) => {
      const request = http.request(url, { method, agent, headers, signal: AbortSignal.timeout(30_000) }, resolve);
      request.on('error', reject);
      request.end(sent);
    });
  }

  /** One request, recorded as `kind`: its JSON, if it has any, or the refusal that it threw. */
  async #get(kind, url, { method = 'GET', body } = {}) {
    const began = performance.now();
    try {
      const answer = await this.#ask(method, url.startsWith('/') ? `${this.origin}${url}` : url, body);
      const parts = [];
      for await (const part of answer) parts.push(part);
      for (const line of answer.headers['set-cookie'] ?? []) {
        const [name, value] = line.split(';', 1)[0].split(/=(.*)/s);
        if (value) this.cookies.set(name, value);
        else this.cookies.delete(name);
      }
      const isJson = answer.headers['content-type']?.startsWith('application/json') && !answer.headers['content-encoding'];
      const json = isJson ? JSON.parse(Buffer.concat(parts).toString('utf8')) : null;
      if (answer.statusCode >= 400) {
        const refusal = new HubError(answer.statusCode, json?.error?.code ?? 'error', json?.error?.message ?? '');
        refusal.retryAfterS = answer.headers['retry-after'] === undefined ? null : Number(answer.headers['retry-after']);
        throw refusal;
      }
      this.recorder.record(kind, performance.now() - began);
      return json;
    } catch (error) {
      this.recorder.record(kind, performance.now() - began, failureOf(error));
      throw error;
    }
  }

  /** Opens the front page: its document, its files, and how many boards are left. */
  async arrive() {
    const began = performance.now();
    await this.#get('stranger.document', '/');
    await Promise.all(this.door.files.stranger.map((file) => this.#get('stranger.file', file)));
    await this.#get('stranger.options', '/api/signin/options');
    this.recorder.record('stranger.front-page', performance.now() - began);
  }

  async #tile(id) {
    await this.#get('stranger.tile', `${this.tiles}/gallery/s/${id.slice(3)}/1/?locale=en-US`);
  }

  /** Scrolls to the tiles on the front page. */
  async tryTiles() {
    await this.#get('stranger.gallery', '/api/visitors/gallery?lang=en');
    await Promise.all(TO_TRY.map((id) => this.#tile(id)));
  }

  /** Opens the gallery, of which `ids` are the starters. */
  async browse(ids) {
    await Promise.all(ids.slice(0, IN_SIGHT).map((id) => this.#tile(id)));
  }

  /** Asks for a code, as "Send me a code" does. */
  async askForCode() {
    await this.#get('newcomer.ask', '/api/codes', { method: 'POST', body: { purpose: 'signup', address: `${this.handle}@example.org`, language: 'en' } });
  }

  /** Waits for the mail and types its code. */
  async typeCode() {
    const [asked, address] = [performance.now(), `${this.handle}@example.org`];
    let mail;
    while (!(mail = this.door.relay.mails.findLast(({ to }) => to[0] === address))) {
      if (performance.now() - asked > 60_000) {
        this.recorder.record('newcomer.mail', performance.now() - asked, '0 no-mail');
        throw new Error('no mail came');
      }
      await sleep(20);
    }
    this.recorder.record('newcomer.mail', performance.now() - asked);
    await this.#get('newcomer.code', '/api/codes/current/verify', { method: 'POST', body: { code: /^\d{4} \d{4}/.exec(mail.subject)[0] } });
  }

  /** Presses "Create my board", and again after a moment as often as the server is busy; resolves with how often that was. */
  async makeAccount() {
    await this.#get('newcomer.handle', `/api/signup/handle?handle=${this.handle}`);
    for (let again = 0; ; again++) {
      try {
        await this.#get('newcomer.account', '/api/signup', { method: 'POST', body: { handle: this.handle, name: `Stranger ${this.number}`, password: PASSWORD, timezone: 'Europe/Berlin' } });
        return again;
      } catch (error) {
        if (error.code !== 'busy' || again >= 30) throw error;
        await sleep((error.retryAfterS ?? 1) * 1000);
      }
    }
  }

  /** Opens the new board, takes a tile and writes into it, and stays there. */
  async firstBoard() {
    const began = performance.now();
    await Promise.all(this.door.files.member.map((file) => this.#get('stranger.file', file)));
    await this.#get('newcomer.board', '/api/board?visit=1');
    await this.#listen();
    await Promise.all(NEW_BOARD.map((what) => this.#get('newcomer.load', `/api/${what}`)));
    this.recorder.record('newcomer.first-board', performance.now() - began);
    const { entry } = await this.#get('newcomer.load', '/api/library/st_shopping?lang=en');
    await this.#get('newcomer.take', '/api/library/st_shopping/take?lang=en', { method: 'POST', body: { version: entry.version } });
    const { board } = await this.#get('newcomer.board', '/api/board');
    const tile = board.pinned[0].widget;
    await this.#get('newcomer.write', `/api/data/${tile}`, { method: 'PUT', body: { items: [{ id: '1', text: 'Milk', done: false }] } });
  }

  /** Holds the event stream of an open board. */
  async #listen() {
    const answer = await this.recorder.time('newcomer.stream', () => this.#ask('GET', `${this.origin}/api/events`));
    answer?.on('error', () => {}).resume();
    this.stream = answer;
  }

  leave() {
    this.stream?.destroy();
  }
}
