// A stand-in for a workspace's runner (runner/src/runner.ts), idle as a real one is between runs:
// with its workspace token it holds the trigger stream (GET /api/workspace/triggers) and, at every
// connect, sends what the real runner sends then (its resyncAll and its start): the draft and the
// published board, the lists of tile runs, sites and offers, the history, the refresh status, its
// agents (one signed in), the names of its secrets with their key, its projects, its database's
// usage, and it reads its refresh status, its projects and its agents' access. It connects again
// after the stream ended, as the real one does after a second.
//
// It answers every trigger: a chat run (`agent-run`) is played from a recorded stream of a real
// agent CLI (runner/test/fixtures/streams/claude-session.jsonl) through the runner's own parser,
// its events spread over `runMs` and delivered at most every 300 ms as the runner delivers them
// (a failed delivery tried again as its outbox does), then its end; a tile's query gets canned rows; the person's tables for the assistant get the
// empty report; everything else is answered yes. It runs no agent, no container and no database.
//
// It keeps what the stress scenarios check against: per run, how many `agent-run` triggers it got
// for it, the text it played, and when each delivery with text was answered (with the length of
// the text so far, to find the moment a page's stream showed it). A run it plays ends with the
// runner: after stop() (its container stopped or restarted) nothing more of it is sent.

import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './hub-process.mjs';
import { queryRows } from './board.mjs';
import { failureOf } from './stats.mjs';
import { HubError } from '../lib/hub.mjs';

const FIXTURE = path.join(REPO, 'runner', 'test', 'fixtures', 'streams', 'claude-session.jsonl');
/** The runner delivers a run's events at most this often (runner/src/runner.ts, eventIntervalMs). */
const EVENT_INTERVAL_MS = 300;
const RECONNECT_MS = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A run's events as the runner makes them of the recorded stream, and its end. */
export async function recordedRun() {
  const { claude } = await import(path.join(REPO, 'runner', 'src', 'agents', 'claude.ts'));
  const parser = claude.parser('/workspace');
  const events = [];
  for (const line of fs.readFileSync(FIXTURE, 'utf8').split('\n')) if (line.trim()) events.push(...parser.feed(line));
  const result = parser.result({ code: 0, signal: null, stderr: '' });
  return { events, end: { type: 'end', ok: result.ok, text: result.text, error: result.error, commit: null } };
}

/** Text events next to each other in one delivery are one, as the runner merges them. */
function merged(batch) {
  const out = [];
  for (const event of batch) {
    const last = out.at(-1);
    if (event.type === 'text' && last?.type === 'text') out[out.length - 1] = { type: 'text', text: last.text + event.text };
    else out.push(event);
  }
  return out;
}

export class StandInRunner {
  /**
   * @param {{ origin: string, account: { handle: string, token: string, files: object, commit: string, history: object }, address: string, recorder: import('./stats.mjs').Recorder, run: { events: object[], end: object }, runMs: number }} options
   */
  constructor(options) {
    this.options = options;
    this.headers = { authorization: `Bearer ${options.account.token}`, 'x-forwarded-for': options.address };
    this.secretKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' });
    this.stopped = false;
    this.controller = null;
    this.connected = false;
    this.connects = 0;
    this.runs = new Set();
    this.loop = null;
    /** When its trigger stream last opened (performance.now()). */
    this.connectedAt = null;
    /** run id → { triggers, text, delivered: [at, length of the text so far][], ended, triggeredAt, endedAt } (times of performance.now()) */
    this.played = new Map();
    /** Counts the starts of the runner's process: a run of an earlier one is not played on. */
    this.generation = 0;
  }

  #played(run) {
    let entry = this.played.get(run);
    if (!entry) {
      entry = { triggers: 0, text: '', delivered: [], ended: false, triggeredAt: null, endedAt: null };
      this.played.set(run, entry);
    }
    return entry;
  }

  /**
   * One request with the workspace token, timed under `kind`; the parsed answer, or undefined after a
   * failure (with `rethrow`, the failure is thrown after it is recorded).
   */
  async call(kind, method, route, body, { rethrow = false } = {}) {
    let failure = null;
    const answer = await this.options.recorder.time(kind, async () => {
      try {
        return await this.#request(method, route, body);
      } catch (error) {
        failure = error;
        throw error;
      }
    });
    if (failure && rethrow) throw failure;
    return answer;
  }

  async #request(method, route, body) {
    const res = await fetch(`${this.options.origin}${route}`, {
      method,
      headers: { ...this.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON.
    }
    if (!res.ok) throw new HubError(res.status, json?.error?.code ?? 'error', json?.error?.message ?? '');
    return json ?? {};
  }

  /** Holds the trigger stream until stop(), connecting again after it ends. Resolves at the first connect. */
  start() {
    let first;
    const opened = new Promise((resolve) => (first = resolve));
    this.loop = (async () => {
      while (!this.stopped) {
        await this.#hold(first);
        if (!this.stopped) await sleep(RECONNECT_MS);
      }
    })();
    return opened;
  }

  async #hold(onOpen) {
    const controller = new AbortController();
    this.controller = controller;
    const started = performance.now();
    let res;
    try {
      res = await fetch(`${this.options.origin}/api/workspace/triggers`, { headers: { ...this.headers, accept: 'text/event-stream' }, signal: controller.signal });
    } catch (error) {
      if (!this.stopped) this.options.recorder.record('runner.stream-open', performance.now() - started, failureOf(error));
      onOpen();
      return;
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      let code = 'error';
      try {
        code = JSON.parse(text).error.code;
      } catch {
        // Not JSON.
      }
      this.options.recorder.record('runner.stream-open', performance.now() - started, `${res.status} ${code}`);
      onOpen();
      return;
    }
    this.options.recorder.record('runner.stream-open', performance.now() - started);
    this.connected = true;
    this.connects += 1;
    this.connectedAt = performance.now();
    void this.#atConnect().finally(onOpen);
    try {
      await this.#read(res.body);
    } catch {
      // Ended from either side.
    } finally {
      this.connected = false;
    }
  }

  /** What the real runner sends at every connect, in its order (runner/src/runner.ts, resyncAll and KINDS). */
  async #atConnect() {
    const { files, commit, history } = this.options.account;
    await this.call('runner.snapshot', 'PUT', '/api/workspace/snapshot/draft', { commit, files });
    await this.call('runner.snapshot', 'PUT', '/api/workspace/snapshot/published', { commit, files });
    await this.call('runner.report', 'GET', '/api/workspace/tile-runs');
    await this.call('runner.report', 'GET', '/api/workspace/sites');
    await this.call('runner.report', 'GET', '/api/workspace/offers');
    await this.call('runner.history', 'PUT', '/api/workspace/history', history);
    await this.call('runner.report', 'PUT', '/api/workspace/refresh-status', { widgets: {} });
    await this.call('runner.report', 'PUT', '/api/workspace/agents', {
      agents: { claude: { installed: true, version: '2.1.327', signedIn: true, method: 'subscription', expiresAt: null, detail: '', internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] } },
    });
    await this.call('runner.report', 'PUT', '/api/workspace/secrets', { secrets: [], publicKey: { kty: 'EC', crv: 'P-256', x: this.secretKey.x, y: this.secretKey.y }, protected: true });
    await this.call('runner.report', 'PUT', '/api/workspace/projects/state', { projects: [] });
    await this.call('runner.report', 'GET', '/api/workspace/refresh-status');
    await this.call('runner.report', 'GET', '/api/workspace/projects');
    await this.call('runner.report', 'GET', '/api/workspace/agent-access');
    await this.call('runner.report', 'PUT', '/api/workspace/usage', { files: 2_000_000, database: 8_000_000, limit: 1_073_741_824, over: false });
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
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '');
        }
        if (event !== 'trigger' || !data) continue;
        let trigger;
        try {
          trigger = JSON.parse(data);
        } catch {
          continue;
        }
        void this.#answer(trigger);
      }
    }
  }

  async #answer(trigger) {
    const id = encodeURIComponent(trigger.id);
    switch (trigger.type) {
      case 'db-query':
        await this.call('runner.query-answer', 'POST', `/api/workspace/db-answers/${id}`, queryRows(Number(trigger.params?.[0] ?? 7) || 7));
        return;
      case 'db-info':
        await this.call('runner.query-answer', 'POST', `/api/workspace/db-answers/${id}`, { tables: [{ name: 'readings', columns: [{ name: 'day', type: 'date' }, { name: 'value', type: 'int4' }], rows: 7, bytes: 8192 }], bytes: 8_000_000 });
        return;
      case 'db-assistant-grants':
        await this.call('runner.report', 'PUT', '/api/workspace/assistant-grants', { version: trigger.version, results: [] });
        return;
      // Answered on paths of their own that this stand-in has nothing for, or nowhere.
      case 'db-assistant-table':
      case 'kept-list':
      case 'kept-remove':
      case 'job-start':
      case 'job-stop':
      case 'publish':
      case 'export':
      case 'project-apply':
      case 'project-remove':
        return;
      case 'agent-run': {
        const record = this.#played(trigger.run ?? '');
        record.triggers += 1;
        record.triggeredAt ??= performance.now();
        await this.call('runner.trigger-answer', 'POST', `/api/workspace/triggers/${id}/result`, { ok: true, message: '' });
        void this.#play(trigger);
        return;
      }
      default:
        await this.call('runner.trigger-answer', 'POST', `/api/workspace/triggers/${id}/result`, { ok: true, message: '' });
    }
  }

  /** A chat run: its events at the pace of `runMs`, delivered at most every 300 ms, then its end. */
  async #play(trigger) {
    const run = encodeURIComponent(trigger.run ?? '');
    const record = this.#played(trigger.run ?? '');
    const generation = this.generation;
    const gone = () => this.stopped || this.generation !== generation;
    this.runs.add(run);
    try {
      const { events, end } = this.options.run;
      const all = [...(trigger.internet ? [{ type: 'start', internet: { asked: trigger.internet, given: trigger.internet } }] : []), ...events];
      const gap = this.options.runMs / Math.max(1, all.length);
      let batch = [];
      let lastSent = performance.now();
      for (const event of all) {
        await sleep(gap);
        if (gone()) return;
        batch.push(event);
        if (performance.now() - lastSent >= EVENT_INTERVAL_MS) {
          await this.#deliver(run, merged(batch), record, gone);
          batch = [];
          lastSent = performance.now();
        }
      }
      if (gone()) return;
      await this.#deliver(run, [...merged(batch), end], record, gone);
      record.ended = true;
      record.endedAt = performance.now();
    } finally {
      this.runs.delete(run);
    }
  }

  /**
   * One delivery of a run's events, tried again as the runner's outbox does (runner/src/outbox.ts):
   * after a failure the hub may get over (no answer, 5xx, 429), from 1 s on, doubling to 30 s, for at
   * most ten minutes; a refusal (another 4xx) drops it. Every try is recorded.
   */
  async #deliver(run, events, record, gone) {
    const firstTry = performance.now();
    const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
    for (let delay = 1000; ; delay = Math.min(delay * 2, 30_000)) {
      let failure = null;
      const sent = performance.now();
      try {
        await this.call('runner.run-events', 'POST', `/api/workspace/runs/${run}/events`, { events }, { rethrow: true });
        if (text) {
          record.text += text;
          record.delivered.push([sent, record.text.length]);
        }
        return;
      } catch (error) {
        failure = error;
      }
      const refused = failure instanceof HubError && failure.status >= 400 && failure.status < 500 && failure.status !== 429;
      if (refused || gone() || performance.now() - firstTry > 10 * 60_000) return;
      await sleep(delay);
    }
  }

  /** Its connection drops (the network, not the process): the trigger stream ends and is opened again after a second; its runs go on. */
  dropStream() {
    this.controller?.abort();
  }

  /** The workspace stops: the stream ends and nothing more is sent. */
  async stop() {
    this.stopped = true;
    this.generation += 1;
    this.controller?.abort();
    await this.loop;
  }

  /** Its container stops (it falls asleep): the stream ends, and it does not connect again until wake(). */
  async sleep() {
    await this.stop();
  }

  /** Its container starts again: it connects, and sends at its start what it always sends. */
  wake() {
    this.stopped = false;
    return this.start();
  }
}
