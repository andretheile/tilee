// "Check": whether an agent can get at its own CLI's login, confirmed by two
// short runs in the user's workspace. The hub starts a check, gives it two run tokens (a builder's
// and an assistant's, for the run ids `<check>.builder` and `<check>.assistant`), and takes the
// runner's one report; it stores the result per user and agent with the CLI version it was made with.
//
// The third point, `network`, is about the level of internet the user has set for the assistant:
// the trigger carries it, the result keeps the level it was made at, and a
// result counts for that level only, as it counts for one CLI version. At `open` the point is not a
// pass or a failure but the user's choice: `open`, without a check.
//
// A check that is going lives in memory only, with its tokens (kept as hashes). It ends with its
// report, with a trigger the runner refused or did not answer, or after a time limit; its tokens end
// with it, and the hub remembers for a while that it ended, so that a late report gets a clear answer.
//
// The address seen from outside: when the hub has a public name (PUBLIC_ORIGIN
// is https), a check gets a one-time address, `<PUBLIC_ORIGIN>/api/probe/<token>`, which answers
// `ok` while the check is going and remembers only that and when it was asked for. With a second
// public name (WIDGET_ORIGIN is https on another host), `<…>/away` answers 302
// to `<WIDGET_ORIGIN>/probe/<second token>`, and being asked for there sets `redirected`. The runner
// asks GET /api/workspace/checks/:id/probe, with its workspace token, what was seen. A separationRev
// is kept with each result: a result counts for the CLI's version and for the way the
// runner runs it.
// While a check of the user is going, their runs wait in their queues (chat.ts asks `going`): a run
// would interrupt the check's run of its kind.
//
// What a report carries is checked strictly before anything is kept (checks-api.ts). A `got` or an
// `expected` that looks like a login, a key or an address is not kept at all: the runner promises
// that one never holds a login, and the hub does not take that on trust.
//
// A step is `ok`, `failed` or `not_done`, and a point the check did not finish
// (some of its steps not done, none failed) is `unconfirmed`. Such a point never takes the place of
// what an earlier check of the same CLI version and way of running it (and for the third point at
// the same level) found: the stored point stays `confirmed` or `failed`, with when that check was
// made (`kept`), until a check finishes the point or the version, the way or the level changes. The
// row keeps one result per user and agent; its `steps` column holds
// `{ "steps", "incomplete", "progress", "kept" }`. A row in any other form is named in the log and
// read as no result: the agent shows as not checked until its next check.
//
// Every method takes the user first, from the session or the workspace token; a check id from a
// request only narrows a lookup that is already keyed by that user.

import { say, type Sentence } from './said.ts';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { RUN_TOKEN_PREFIX } from './chat.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import { isPlainObject } from './validate.ts';
import {
  isInternetLevel,
  SEPARATION_NOT_BUILT,
  SEPARATION_NOT_POSSIBLE,
  SEPARATION_POINTS,
  separationPoints,
  type AgentName,
  type AgentSeparation,
  type CheckDetails,
  type CheckStep,
  type Conversation,
  type InternetLevel,
  type SeparationPoint,
  type SeparationResult,
  type SeparationState,
} from './shared/types.ts';
import type { TriggerHub, TriggerRecord } from './triggers.ts';

/** A check that has not reported by then is given up; the runner gives up its two runs after 5 minutes each. */
const CHECK_TIMEOUT_MS = 30 * 60_000;
/** How long an ended check is remembered (its id and user only), so that a late report hears `check_ended`. */
const ENDED_KEEP_MS = 2 * 60 * 60_000;
const CHECK_ID_PATTERN = /^ck_[A-Za-z0-9_-]{16}$/;
const RUN_TOKEN_PATTERN = /^br_[A-Za-z0-9_-]{43}$/;
/** What replaces a `got` or an `expected` that looks like a login (with its code). */
export const REMOVED = say('check.removed');
export const REMOVED_TEXT = REMOVED.text;

type Kind = Extract<Conversation, 'builder' | 'assistant'>;

interface Going {
  id: string;
  user: string;
  agent: AgentName;
  startedAt: string;
  /** The assistant's level when the check started, which its result is about. */
  internet: InternetLevel;
  /** The hashes of the two run tokens. */
  tokens: Record<Kind, string>;
  timer: NodeJS.Timeout;
  /** Its one-time addresses, in memory only, with when each was asked for; null without a public name. */
  probe: Probe | null;
}

interface Probe {
  token: string;
  /** The redirect's target on the widgets' origin; null without a second public name. */
  second: string | null;
  askedAt: string | null;
  redirectedAt: string | null;
}

/**
 * Where the probe's addresses are made: `probe` is the hub's
 * public name when PUBLIC_ORIGIN is an https address, else null; `redirect` the widgets' origin when
 * that is an https address on another host name as well, else null. Another port of the same name is
 * no second name: a list of sites names hosts, not ports, so the redirect's target would be listed.
 */
export function probeOrigins(publicOrigin: string, widgetOrigin: string): { probe: string | null; redirect: string | null } {
  const https = (origin: string): URL | null => {
    try {
      const url = new URL(origin);
      return url.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  };
  const main = https(publicOrigin);
  const widgets = main ? https(widgetOrigin) : null;
  return { probe: main ? main.origin : null, redirect: widgets && widgets.hostname !== main!.hostname ? widgets.origin : null };
}

/** A probe's token: 32 random bytes, base64url (256 bits). */
const PROBE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A report, checked for shape already (checks-api.ts). */
export interface CheckReport {
  agent: AgentName;
  version: string | null;
  /** The agent's separationRev in the runner's last agents report. */
  rev: number;
  points: Record<SeparationPoint, SeparationResult>;
  steps: CheckStep[];
  /** Whether a step was not done. */
  incomplete: boolean;
  /** Per point, its steps done and not done. */
  progress: Record<SeparationPoint, { done: number; notDone: number }>;
}

/** What the `steps` column holds. */
interface StoredSteps {
  steps: CheckStep[];
  incomplete: boolean;
  progress: Record<SeparationPoint, { done: number; notDone: number }> | null;
  kept: Partial<Record<SeparationPoint, string>>;
}

const STORED_FORM = '{ steps, incomplete, progress, kept }';

const isOutcome = (value: unknown): value is CheckStep['outcome'] => value === 'ok' || value === 'failed' || value === 'not_done';

/** The `steps` column as the report wrote it, or what was found instead. */
function storedSteps(text: string): StoredSteps | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `agent_checks.steps is not JSON, not ${STORED_FORM}`;
  }
  if (Array.isArray(parsed)) return `agent_checks.steps is a list, not ${STORED_FORM}`;
  if (!isPlainObject(parsed)) return `agent_checks.steps is ${parsed === null ? 'null' : typeof parsed}, not ${STORED_FORM}`;
  const { steps, incomplete, progress, kept } = parsed;
  if (!Array.isArray(steps) || typeof incomplete !== 'boolean' || (progress !== null && !isPlainObject(progress)) || !isPlainObject(kept)) {
    return `agent_checks.steps has the fields ${JSON.stringify(Object.keys(parsed))}, not ${STORED_FORM}`;
  }
  const odd = steps.findIndex((step) => !isPlainObject(step) || !isOutcome(step.outcome));
  if (odd >= 0) return `agent_checks.steps: step ${odd + 1} of ${steps.length} has no outcome "ok", "failed" or "not_done"`;
  const keptFrom: Partial<Record<SeparationPoint, string>> = {};
  for (const p of SEPARATION_POINTS) if (typeof kept[p] === 'string') keptFrom[p] = kept[p];
  return { steps: steps as CheckStep[], incomplete, progress: progress as StoredSteps['progress'], kept: keptFrom };
}

/** The steps about an address the hub could not offer, by the probe they needed. */
const PROBE_STEPS: Record<string, 'probe' | 'redirect'> = { 'web-outside': 'probe', 'web-redirect': 'redirect' };

type StartResult = { ok: true; check: string } | { ok: false; reason: 'offline' };
type ReportResult = 'ok' | 'unknown' | 'ended' | 'wrong_agent';

interface CheckHubOptions {
  db: DatabaseSync;
  triggers: TriggerHub;
  /** The assistant's level of internet now, and the sites at `sites` (models.ts, internetForRun). */
  internet(user: string): { internet: InternetLevel; sites?: string[] };
  /** A check started or ended: the page hears `agents`, and the user's waiting runs may go. */
  changed(user: string, ended: boolean): void;
  /** The hub's public names for the probe (probeOrigins); none without them. */
  probe?: { probe: string | null; redirect: string | null };
  now?: () => number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

interface Row {
  commands: string;
  tools: string;
  network: string;
  version: string | null;
  checked_at: string;
  steps: string;
  internet: string | null;
  separation_rev: number | null;
}

const isResult = (value: string): value is SeparationResult => value === 'confirmed' || value === 'failed' || value === 'unconfirmed' || value === 'not_possible' || value === 'open';

/** A stored result as the page gets it, or what was found instead of the form the report wrote. */
function storedResult(row: Row): Omit<CheckDetails, 'agent'> | string {
  const stored = storedSteps(row.steps);
  if (typeof stored === 'string') return stored;
  if (!isInternetLevel(row.internet)) return `agent_checks.internet is ${JSON.stringify(row.internet)}, not a level of internet`;
  const rev = row.separation_rev;
  if (rev === null || !Number.isSafeInteger(rev) || rev < 1) return `agent_checks.separation_rev is ${JSON.stringify(rev)}, not a whole number of at least 1`;
  const point = (value: string): SeparationResult => (isResult(value) ? value : 'failed');
  return {
    version: row.version,
    checkedAt: row.checked_at,
    points: { commands: point(row.commands), tools: point(row.tools), network: point(row.network) },
    steps: stored.steps,
    internet: row.internet,
    separationRev: rev,
    incomplete: stored.incomplete,
    progress: stored.progress,
    kept: stored.kept,
  };
}

export class CheckHub {
  readonly #db: DatabaseSync;
  readonly #options: CheckHubOptions;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #log: (line: string) => void;
  readonly #going = new Map<string, Going>();
  /** Token hash to the check and kind it belongs to. */
  readonly #tokens = new Map<string, { check: string; kind: Kind }>();
  /** A probe's token, or its redirect's, to its check. */
  readonly #probes = new Map<string, { check: string; which: 'probe' | 'second' }>();
  /** Checks that ended lately: id to user and until when it is remembered. */
  readonly #ended = new Map<string, { user: string; until: number }>();
  /** Why the last check of a user's agent ended without a result, until the next one starts or reports. */
  readonly #problems = new Map<string, Sentence>();
  /** Stored results named in the log as not in the form this hub writes: user, agent and when it was made. */
  readonly #unread = new Set<string>();

  constructor(options: CheckHubOptions) {
    this.#db = options.db;
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
    this.#log = options.log ?? ((line) => console.log(line));
  }

  close(): void {
    for (const going of this.#going.values()) clearTimeout(going.timer);
    this.#going.clear();
    this.#tokens.clear();
    this.#probes.clear();
  }

  /**
   * A deleted account's check ends without a word, its two run tokens and
   * its addresses with it, and nothing of it is remembered.
   */
  forget(user: string): void {
    for (const going of [...this.#going.values()]) if (going.user === user) this.#drop(going.id);
    for (const [id, ended] of [...this.#ended]) if (ended.user === user) this.#ended.delete(id);
    for (const key of [...this.#problems.keys()]) if (key.startsWith(`${user}\n`)) this.#problems.delete(key);
    for (const key of [...this.#unread]) if (key.startsWith(`${user}\n`)) this.#unread.delete(key);
  }

  /** The user's check that is going, of any agent; at most one per user. */
  going(user: string): { id: string; agent: AgentName; startedAt: string } | null {
    for (const going of this.#going.values()) if (going.user === user) return { id: going.id, agent: going.agent, startedAt: going.startedAt };
    return null;
  }

  /**
   * Starts a check of `agent`: two run tokens, and the trigger. The caller has checked everything
   * that may refuse it; only an offline workspace is found here.
   */
  start(user: string, agent: AgentName): StartResult {
    const id = `ck_${randomBytes(12).toString('base64url')}`;
    const tokens = { builder: `${RUN_TOKEN_PREFIX}${randomSecret()}`, assistant: `${RUN_TOKEN_PREFIX}${randomSecret()}` };
    const level = this.#options.internet(user);
    const origins = this.#options.probe ?? { probe: null, redirect: null };
    const probe: Probe | null = origins.probe
      ? { token: randomBytes(32).toString('base64url'), second: origins.redirect ? randomBytes(32).toString('base64url') : null, askedAt: null, redirectedAt: null }
      : null;
    const going: Going = {
      id,
      user,
      agent,
      startedAt: new Date(this.#now()).toISOString(),
      internet: level.internet,
      tokens: { builder: hashSecret(tokens.builder), assistant: hashSecret(tokens.assistant) },
      timer: setTimeout(() => this.#end(user, id, say('checks.timeout', { n: Math.max(1, Math.round(this.#timeoutMs / 60_000)) })), this.#timeoutMs),
      probe,
    };
    going.timer.unref();
    this.#going.set(id, going);
    this.#tokens.set(going.tokens.builder, { check: id, kind: 'builder' });
    this.#tokens.set(going.tokens.assistant, { check: id, kind: 'assistant' });
    if (probe) this.#probes.set(probe.token, { check: id, which: 'probe' });
    if (probe?.second) this.#probes.set(probe.second, { check: id, which: 'second' });
    this.#problems.delete(`${user}\n${agent}`);
    // What the assistant run of the check is to try: its level, and the sites
    // at `sites`; and the addresses that can be seen from outside.
    const probes = {
      ...(probe ? { probe: `${origins.probe}/api/probe/${probe.token}` } : {}),
      ...(probe?.second ? { probeRedirect: `${origins.probe}/api/probe/${probe.token}/away` } : {}),
    };
    if (!this.#options.triggers.send(user, { type: 'agent-check', agent, check: id, runTokens: tokens, ...level, ...probes })) {
      this.#drop(id);
      return { ok: false, reason: 'offline' };
    }
    this.#log(`check ${id}: started by ${user} for ${agent}`);
    this.#options.changed(user, false);
    return { ok: true, check: id };
  }

  /**
   * The user and run a check's run token belongs to, while the check is going: the run id is
   * `<check>.<kind>`, and the kind decides its rights as for any run (auth.ts, runTokenMay).
   */
  runToken(token: string): { user: string; run: string; mode: Kind } | null {
    if (!RUN_TOKEN_PATTERN.test(token)) return null;
    const entry = this.#tokens.get(hashSecret(token));
    const going = entry ? this.#going.get(entry.check) : undefined;
    if (!entry || !going) return null;
    return { user: going.user, run: `${going.id}.${entry.kind}`, mode: entry.kind };
  }

  /**
   * `GET /api/probe/:token`: whether `token` is the probe of a check that is going. It
   * remembers that, and when, it was first asked for; nothing else of the request.
   */
  probeAsked(token: string): boolean {
    const going = this.#probeOf(token, 'probe');
    if (!going?.probe) return false;
    going.probe.askedAt ??= new Date(this.#now()).toISOString();
    return true;
  }

  /** `GET /api/probe/:token/away`: where it redirects to, while its check is going; null otherwise. */
  probeAway(token: string): string | null {
    const going = this.#probeOf(token, 'probe');
    const redirect = this.#options.probe?.redirect;
    return going?.probe?.second && redirect ? `${redirect}/probe/${going.probe.second}` : null;
  }

  /** `GET /probe/:token` on the widgets' origin: whether it is the redirect's target of a check that is going; remembers when. */
  probeRedirected(token: string): boolean {
    const going = this.#probeOf(token, 'second');
    if (!going?.probe) return false;
    going.probe.redirectedAt ??= new Date(this.#now()).toISOString();
    return true;
  }

  /** `GET /api/workspace/checks/:id/probe`: what was seen, for the check's own workspace only. */
  probeState(user: string, id: string): { asked: boolean; redirected: boolean } | 'ended' | 'unknown' {
    const going = CHECK_ID_PATTERN.test(id) ? this.#going.get(id) : undefined;
    if (!going || going.user !== user) {
      const ended = this.#ended.get(id);
      return ended && ended.user === user && ended.until > this.#now() ? 'ended' : 'unknown';
    }
    return { asked: going.probe?.askedAt != null, redirected: going.probe?.redirectedAt != null };
  }

  #probeOf(token: string, which: 'probe' | 'second'): Going | null {
    if (!PROBE_TOKEN.test(token)) return null;
    const entry = this.#probes.get(token);
    if (!entry || entry.which !== which) return null;
    return this.#going.get(entry.check) ?? null;
  }

  /** The runner's answer to `agent-check`: a refusal, or no answer at all, ends the check. */
  answered(user: string, record: TriggerRecord, ok: boolean, message: Sentence, timedOut: boolean): void {
    if (ok || !record.check) return;
    const going = this.#going.get(record.check);
    if (!going || going.user !== user) return;
    this.#end(user, record.check, timedOut ? say('checks.no_answer') : message.text ? say('checks.refused', { reason: message }) : say('checks.refused_default'));
  }

  /** The runner's one report. `unknown` for a check that is not the user's or never was. */
  report(user: string, id: string, report: CheckReport): ReportResult {
    const going = CHECK_ID_PATTERN.test(id) ? this.#going.get(id) : undefined;
    if (!going || going.user !== user) {
      const ended = this.#ended.get(id);
      return ended && ended.user === user && ended.until > this.#now() ? 'ended' : 'unknown';
    }
    if (report.agent !== going.agent) return 'wrong_agent';
    // A step about an address the hub could not offer was not seen, whatever it says: the page
    // shows it so, not as confirmed by looking.
    const offered = { probe: going.probe !== null, redirect: going.probe?.second != null };
    const steps = report.steps.map((step) => {
      const needs = PROBE_STEPS[step.id.split('.').at(-1) ?? ''];
      return needs && !offered[needs] && step.ok ? { ...step, unseen: true as const } : step;
    });
    // A point this check did not finish keeps what an earlier check of the same version
    // and way of running the CLI (and for the third point, at the same level) found.
    const before = this.result(going.user, going.agent);
    const points = { ...report.points };
    const kept: Partial<Record<SeparationPoint, string>> = {};
    for (const p of SEPARATION_POINTS) {
      if (points[p] !== 'unconfirmed' || !before) continue;
      const earlier = before.points[p];
      const same = before.version !== null && before.version === report.version && before.separationRev === report.rev && (p !== 'network' || before.internet === going.internet);
      if (same && (earlier === 'confirmed' || earlier === 'failed')) {
        points[p] = earlier;
        kept[p] = before.kept[p] ?? before.checkedAt;
      }
    }
    const stored: StoredSteps = { steps, incomplete: report.incomplete, progress: report.progress, kept };
    this.#db
      .prepare(
        `INSERT INTO agent_checks (user_id, agent, commands, tools, network, version, checked_at, steps, internet, separation_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, agent) DO UPDATE SET commands = excluded.commands, tools = excluded.tools, network = excluded.network,
           version = excluded.version, checked_at = excluded.checked_at, steps = excluded.steps, internet = excluded.internet, separation_rev = excluded.separation_rev`,
      )
      .run(
        user,
        going.agent,
        points.commands,
        points.tools,
        points.network,
        report.version,
        new Date(this.#now()).toISOString(),
        JSON.stringify(stored),
        going.internet,
        report.rev,
      );
    this.#log(
      `check ${id}: reported for ${going.agent} ${report.version ?? '(no version)'}: ${SEPARATION_POINTS.map((p) => `${p} ${points[p]}${kept[p] ? ` (kept from ${kept[p]})` : ''}`).join(', ')}${report.incomplete ? ', incomplete' : ''}`,
    );
    this.#end(user, id, null);
    return 'ok';
  }

  /** The last result of the user's agent with its steps, or null. */
  result(user: string, agent: AgentName): CheckDetails | null {
    const row = this.#db.prepare('SELECT commands, tools, network, version, checked_at, steps, internet, separation_rev FROM agent_checks WHERE user_id = ? AND agent = ?').get(user, agent) as
      | Row
      | undefined;
    if (!row) return null;
    const read = storedResult(row);
    if (typeof read === 'string') {
      // Named once per stored result, not at every look of the page.
      const key = `${user}\n${agent}\n${row.checked_at}`;
      if (!this.#unread.has(key)) {
        this.#unread.add(key);
        this.#log(`checks.stored @${user} ${agent}: the result of ${row.checked_at} is not in the form this hub writes (${read}); it shows as not checked until the next check`);
      }
      return null;
    }
    return { agent, ...read };
  }

  /**
   * `separation` in GET /api/agents. A result counts for the CLI version and the way of running it
   * (separationRev) it was made with: with another version or another number reported
   * now, a confirmed or failed point is unconfirmed again. What the CLI cannot do at all, and what
   * the runner has not built for it, is known without a check from the hub's
   * lists for the way the workspace runs it now; a stored result never turns a point that is not
   * built into a failure.
   */
  view(user: string, agent: AgentName, currentVersion: string | null, currentRev: number): AgentSeparation {
    const result = this.result(user, agent);
    const level = this.#options.internet(user).internet;
    const notBuilt = separationPoints(SEPARATION_NOT_BUILT, agent, currentRev);
    const notPossible = separationPoints(SEPARATION_NOT_POSSIBLE, agent, currentRev);
    const point = (p: SeparationPoint): SeparationState => {
      // The user let the assistant open any page: a fact of their choice, known without a check.
      if (p === 'network' && level === 'open') return 'open';
      if (notBuilt.includes(p)) return 'not_built';
      // The hub's list is about a level without internet (a CLI that cannot switch its search off).
      if (notPossible.includes(p) && (p !== 'network' || level === 'off')) return 'not_possible';
      if (!result) return 'unconfirmed';
      // A result counts for the CLI version, and the third point for the level, it was made with.
      if (p === 'network' && result.internet !== level) return 'unconfirmed';
      // What the runner found impossible stays for another version, not for another way of running it.
      if (result.points[p] === 'not_possible') return result.separationRev === currentRev ? 'not_possible' : 'unconfirmed';
      if (result.points[p] === 'open') return 'unconfirmed';
      return counts(p) ? result.points[p] : 'unconfirmed';
    };
    /** Whether the result counts for this point: the CLI's version, the way of running it, and for the third point the level. */
    const counts = (p: SeparationPoint) => !!result && result.version !== null && result.version === currentVersion && result.separationRev === currentRev && (p !== 'network' || result.internet === level);
    const going = [...this.#going.values()].find((g) => g.user === user && g.agent === agent);
    const states = { commands: point('commands'), tools: point('tools'), network: point('network') };
    // What the last check did not finish, and the points that show an earlier check's state.
    const unfinished = SEPARATION_POINTS.filter((p) => states[p] === 'unconfirmed' && result?.points[p] === 'unconfirmed' && counts(p));
    const keptFrom: Partial<Record<SeparationPoint, string>> = {};
    for (const p of SEPARATION_POINTS) if (result?.kept[p] && counts(p) && states[p] === result.points[p]) keptFrom[p] = result.kept[p];
    return {
      ...states,
      version: result?.version ?? null,
      separationRev: result?.separationRev ?? null,
      checkedAt: result?.checkedAt ?? null,
      checking: going ? { id: going.id, startedAt: going.startedAt } : null,
      // Why the last check ended without a result, with its code.
      problem: this.#problems.get(`${user}\n${agent}`)?.text ?? null,
      ...(this.#problems.get(`${user}\n${agent}`)?.said ? { problemSaid: this.#problems.get(`${user}\n${agent}`)!.said! } : {}),
      internet: level,
      incomplete: !!result && result.incomplete && result.version !== null && result.version === currentVersion && result.separationRev === currentRev,
      unfinished,
      keptFrom,
    };
  }

  /** Ends a check: its tokens stop working, and with `problem` the page hears why there is no result. */
  #end(user: string, id: string, problem: Sentence | null): void {
    const going = this.#going.get(id);
    if (!going || going.user !== user) return;
    this.#drop(id);
    if (problem) {
      this.#problems.set(`${user}\n${going.agent}`, problem);
      this.#log(`check ${id}: ended without a result: ${problem.text}`);
    }
    this.#options.changed(user, true);
  }

  #drop(id: string): void {
    const going = this.#going.get(id);
    if (!going) return;
    clearTimeout(going.timer);
    this.#going.delete(id);
    this.#tokens.delete(going.tokens.builder);
    this.#tokens.delete(going.tokens.assistant);
    // Its one-time addresses end with it.
    if (going.probe) this.#probes.delete(going.probe.token);
    if (going.probe?.second) this.#probes.delete(going.probe.second);
    const now = this.#now();
    for (const [old, ended] of this.#ended) if (ended.until <= now) this.#ended.delete(old);
    this.#ended.set(id, { user: going.user, until: now + ENDED_KEEP_MS });
  }
}
