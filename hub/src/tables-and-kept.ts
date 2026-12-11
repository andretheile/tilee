// The tables an assistant may write and the kept originals, on the hub's paths.
//
// For the person (a session only, never a token):
//   GET    /api/db/assistant-grants                    the tables, the questions, and whether the workspace has confirmed the list
//   POST   /api/db/assistant-grants/:table/approve     { privileges, oid, digest }: yes to exactly what was shown, else 409 question_changed
//   POST   /api/db/assistant-grants/:table/decline     no to the question; what was allowed stays
//   DELETE /api/db/assistant-grants/:table              takes back every right on it
//   GET    /api/kept?offset=&limit=                    a page of the kept originals (also without a database)
//   POST   /api/kept/remove                            { refs: ["<widget>/<name>", ...] }, 1 to 200 at once
//   POST   /api/kept/verify                            { refs? }: the checksums computed again, in the background
// For a builder's run (its run token) and the person:
//   POST   /api/db/assistant-grants                    { table, privileges }: asks; the workspace says what the table is
// For every run token: GET /api/db/assistant-grants.
// For the runner (the workspace token):
//   PUT    /api/workspace/assistant-grants             { version, results }: what holds of the list of that version
//   POST   /api/workspace/assistant-answers/:id        { table } or { error }: what a table is
//   POST   /api/workspace/kept-answers/:id             a page of the list, or what a removal did, or { error }
//
// Everything a runner sends is checked for its shape and size before it is kept or shown; nothing of it
// decides anything on the hub beyond what is said of that runner's own workspace.

import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { AssistantGrantStore, ASSISTANT_TABLE_PATTERN, type HeldReport } from './assistant-grants.ts';
import type { Env } from './auth.ts';
import { isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { ASSISTANT_DB_PRIVILEGES, KEPT_NAME_PATTERN, KEPT_REF_PATTERN, WIDGET_NAME_PATTERN, type AssistantTableFacts, type KeptFileInfo, type KeptResponse } from './shared/types.ts';
import type { DirectTrigger, TriggerHub } from './triggers.ts';

const ANSWER_ID = /^[0-9a-f-]{36}$/;
const ANSWER_MAX_BYTES = 256 * 1024;
const FACTS_WAIT_MS = 10_000;
const KEPT_WAIT_MS = 20_000;
const CONFIRM_WAIT_MS = 5_000;
/** At most this many waits for a confirmation per account at once. */
const CONFIRM_WAITS = 8;
const REASONS = ['invalid', 'gone', 'changed', 'not_a_table', 'has_rule', 'has_children', 'cascade', 'no_database', 'database_starting', 'over_allowance', 'failed'] as const;

const text = (max: number) => z.string().max(max);
const name = z.string().regex(ASSISTANT_TABLE_PATTERN);
const oid = z.number().int().min(1).max(4294967295);
const factsSchema = z.strictObject({
  table: name,
  exists: z.boolean(),
  oid: oid.optional(),
  kind: text(40).optional(),
  rows: z.number().int().min(-1).max(Number.MAX_SAFE_INTEGER).optional(),
  columns: z.array(z.strictObject({ name: text(128), type: text(64) })).max(200).optional(),
  rules: z.number().int().min(0).max(1_000_000).optional(),
  children: z.array(text(128)).max(20).optional(),
  cascades: z.array(z.strictObject({ from: text(128), on: z.enum(['delete', 'update']), action: z.enum(['cascade', 'set null', 'set default']) })).max(20).optional(),
  shape: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
const answerErrorSchema = z.strictObject({ error: z.strictObject({ code: text(40), message: text(400) }) });
const reportSchema = z.strictObject({
  version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  results: z
    .array(
      z.strictObject({
        table: name,
        oid: z.number().int().min(0).max(4294967295),
        held: z.boolean(),
        reason: z.enum(REASONS).optional(),
        detail: text(300).optional(),
        now: factsSchema.optional(),
      }),
    )
    .max(200),
});
const keptFile = z.strictObject({
  widget: z.string().regex(WIDGET_NAME_PATTERN),
  name: z.string().regex(KEPT_NAME_PATTERN),
  bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  keptAt: text(40),
  status: z.enum(['unchecked', 'ok', 'changed', 'missing']),
  checkedAt: text(40).optional(),
});
const keptPageSchema = z.strictObject({
  files: z.array(keptFile).max(200),
  total: z.number().int().min(0).max(1_000_000),
  bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  unrecorded: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  verifying: z.boolean(),
  lastCheck: z.strictObject({ at: text(40), checked: z.number().int().min(0), changed: z.number().int().min(0), missing: z.number().int().min(0) }).optional(),
});
const keptRemovedSchema = z.strictObject({
  removed: z.array(z.string().regex(KEPT_REF_PATTERN)).max(200),
  failed: z.array(z.strictObject({ ref: z.string().max(400), message: text(200) })).max(200),
});

/** Questions to the runner that it answers on a path of its own; what it answered, or why there is nothing. */
class Answers {
  readonly #pending = new Map<string, { user: string; resolve: (answer: unknown) => void }>();

  ask(user: string, send: (id: string) => boolean, ms: number): Promise<unknown | 'offline' | 'timeout'> {
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve('timeout');
      }, ms);
      timer.unref?.();
      this.#pending.set(id, {
        user,
        resolve: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      if (!send(id)) {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve('offline');
      }
    });
  }

  answer(user: string, id: string, body: unknown): boolean {
    const pending = this.#pending.get(id);
    if (!pending || pending.user !== user) return false;
    this.#pending.delete(id);
    pending.resolve(body);
    return true;
  }
}

/** The hub's state for the assistant's tables and the kept originals: the store, the questions on their way, the limits. */
export class TablesAndKeptHub {
  readonly store: AssistantGrantStore;
  readonly answers = new Answers();
  readonly #triggers: TriggerHub;
  readonly #publish: (user: string, event: 'assistant-grants' | 'kept') => void;
  readonly #confirmations = new Map<string, Array<() => void>>();
  readonly limits: { asks: RateLimiter; looks: RateLimiter; removals: RateLimiter; checks: RateLimiter };

  constructor(opts: { store: AssistantGrantStore; triggers: TriggerHub; publish: (user: string, event: 'assistant-grants' | 'kept') => void; now?: () => number }) {
    this.store = opts.store;
    this.#triggers = opts.triggers;
    this.#publish = opts.publish;
    this.limits = {
      asks: new RateLimiter(60, 3_600_000, opts.now),
      looks: new RateLimiter(60, 60_000, opts.now),
      removals: new RateLimiter(30, 60_000, opts.now),
      checks: new RateLimiter(10, 3_600_000, opts.now),
    };
  }

  /**
   * At a connection of the runner: the list, the empty one too, for every account that ever had one.
   * An account that never had a table allowed has nothing that could hold: a start of its database
   * holds nothing, and its runner has been sent nothing.
   */
  connected(user: string): void {
    if (this.store.hasList(user)) this.sendList(user);
  }

  /** The list goes to the runner: after every change, and at a connection (`connected`). */
  sendList(user: string): boolean {
    const { version, grants } = this.store.allowed(user);
    return this.#triggers.push(user, { type: 'db-assistant-grants', id: randomUUID(), version, grants } satisfies DirectTrigger);
  }

  /** The runner's report; a change it brings (a table asked about again) goes out at once. */
  report(user: string, version: number, results: readonly HeldReport[]): boolean {
    const seen = (v: ReturnType<AssistantGrantStore['view']>) => JSON.stringify({ ...v, confirmedAt: null });
    const before = seen(this.store.view(user));
    const { taken, resend } = this.store.report(user, version, results);
    if (!taken) return false;
    if (resend) this.sendList(user);
    // A report after every script that changes nothing the page shows is not told to it.
    if (seen(this.store.view(user)) !== before) this.#publish(user, 'assistant-grants');
    const waiting = this.#confirmations.get(user);
    if (waiting && this.store.versions(user).confirmed === this.store.versions(user).version) {
      for (const done of [...waiting]) done();
    }
    return true;
  }

  /**
   * Waits a moment for the workspace to confirm the current list; whether it did. At most a few
   * waits per account at once, each gone when its time is up.
   */
  async confirmed(user: string, ms = CONFIRM_WAIT_MS): Promise<boolean> {
    const v = this.store.versions(user);
    if (v.confirmed === v.version) return true;
    const list = this.#confirmations.get(user) ?? [];
    if (list.length >= CONFIRM_WAITS) return false;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        const now = this.#confirmations.get(user) ?? [];
        const at = now.indexOf(done);
        if (at >= 0) now.splice(at, 1);
        if (now.length === 0) this.#confirmations.delete(user);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      list.push(done);
      this.#confirmations.set(user, list);
    });
    const after = this.store.versions(user);
    return after.confirmed === after.version;
  }

  /** Waits for a confirmation held now for `user` (tests). */
  waiting(user: string): number {
    return this.#confirmations.get(user)?.length ?? 0;
  }

  /** What the workspace says of one table, or why it says nothing. */
  async facts(user: string, table: string): Promise<AssistantTableFacts | { error: { code: string; message: string } } | 'offline' | 'timeout'> {
    const answer = await this.answers.ask(user, (id) => this.#triggers.push(user, { type: 'db-assistant-table', id, table } satisfies DirectTrigger), FACTS_WAIT_MS);
    if (answer === 'offline' || answer === 'timeout') return answer;
    const fact = factsSchema.safeParse((answer as { table?: unknown })?.table);
    if (fact.success) return fact.data as AssistantTableFacts;
    const error = answerErrorSchema.safeParse(answer);
    return error.success ? error.data : { error: { code: 'bad_answer', message: 'the workspace answered in a way the board does not take' } };
  }

  publish(user: string, event: 'assistant-grants' | 'kept'): void {
    this.#publish(user, event);
  }
}

const approveSchema = z.strictObject(
  { privileges: z.array(z.enum(ASSISTANT_DB_PRIVILEGES)).min(1).max(3), oid, digest: z.string().regex(/^[0-9a-f]{64}$/) },
  { error: 'expected { "privileges": [...], "oid", "digest" }: what the question showed' },
);
const askSchema = z.strictObject(
  {
    table: z.string({ error: 'table is required' }).regex(ASSISTANT_TABLE_PATTERN, { error: 'a table name is letters, digits and underscores, at most 63, not starting with a digit' }),
    privileges: z.array(z.enum(ASSISTANT_DB_PRIVILEGES, { error: 'a right is insert, update or delete' })).min(1, { error: 'name at least one right: insert, update or delete' }).max(3),
  },
  { error: 'expected { "table", "privileges": ["insert"|"update"|"delete"] }' },
);
const removeSchema = z.strictObject({ refs: z.array(z.string().regex(KEPT_REF_PATTERN)).min(1).max(200) }, { error: 'expected { "refs": ["<widget>/<name>", ...] }, 1 to 200 kept files' });
const verifySchema = z.strictObject({ refs: z.array(z.string().regex(KEPT_REF_PATTERN)).max(5000).optional() }, { error: 'expected { "refs"? }' });

export function registerTablesAndKeptRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = (): ServerParts => ctx.server!;
  const tablesAndKept = () => server().tablesAndKept;
  const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body is too large') });
  const answerLimit = bodyLimit({ maxSize: ANSWER_MAX_BYTES, onError: (c) => apiError(c, 413, 'too_large', `an answer has at most ${ANSWER_MAX_BYTES} bytes`) });
  const sessionOnly = (c: Context<Env>, what: string): Response | null => (c.get('auth') === 'session' ? null : apiError(c, 403, 'token_not_allowed', `only the person, on the page, ${what}`));
  const runnerOnly = (c: Context<Env>): Response | null => (c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', 'only the workspace runner answers here'));
  const tableParam = (c: Context<Env>): string | Response => {
    const table = c.req.param('table') ?? '';
    return ASSISTANT_TABLE_PATTERN.test(table) ? table : apiError(c, 400, 'invalid_table', 'not a table name');
  };
  const tooOften = (c: Context<Env>, limiter: RateLimiter, key: string) => {
    if (limiter.take(key)) return null;
    c.header('Retry-After', String(Math.ceil(limiter.retryAfterMs(key) / 1000)));
    return apiError(c, 429, 'too_many_requests', 'asked often just now; try again in a minute');
  };

  // --- tables an assistant may write ------------------------------------------------

  app.get('/api/db/assistant-grants', (c) => {
    if (c.get('auth') === 'token') return apiError(c, 403, 'token_not_allowed', 'a run or the person reads this, not the workspace token');
    return c.json(tablesAndKept().store.view(c.get('user')));
  });

  app.post('/api/db/assistant-grants', small, async (c) => {
    const auth = c.get('auth');
    if (auth === 'token' || (auth === 'run' && c.get('run')?.mode !== 'builder')) {
      return apiError(c, 403, 'token_not_allowed', "only a builder's run, or the person, asks for a table to be opened to the assistant");
    }
    const body = await readBody(c, askSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const limited = tooOften(c, tablesAndKept().limits.asks, user);
    if (limited) return limited;
    if (!isProtected(server(), user)) return apiError(c, 409, 'not_protected', 'this workspace does not run with separate users, so its assistant has no database role of its own');
    const facts = await tablesAndKept().facts(user, body.table);
    if (facts === 'offline') return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; it is asked what the table is before the person is');
    if (facts === 'timeout') return apiError(c, 504, 'no_answer', 'the workspace did not say what the table is; try again');
    if ('error' in facts) {
      const none = facts.error.code === 'no_database' || facts.error.code === 'database_starting';
      return apiError(c, 409, none ? 'no_database' : 'unavailable', none ? `there is no database yet in this workspace (${facts.error.message}); make the table first, then ask` : facts.error.message);
    }
    if (!facts.exists || facts.oid === undefined) return apiError(c, 409, 'no_such_table', `there is no table ${body.table} in the workspace's database; make it first, then ask`);
    const res = tablesAndKept().store.request(user, body.table, body.privileges, { ...facts, oid: facts.oid });
    // A runner whose image does not report the table's columns cannot be asked: 409, as the workspace's other refusals.
    if (!res.ok) return apiError(c, res.code === 'unavailable' ? 409 : 400, res.code, res.message);
    tablesAndKept().publish(user, 'assistant-grants');
    return c.json({ grant: res.grant, alreadyAllowed: res.alreadyAllowed }, res.alreadyAllowed ? 200 : 202);
  });

  app.post('/api/db/assistant-grants/:table/approve', small, async (c) => {
    const refused = sessionOnly(c, 'allows the assistant to write a table');
    if (refused) return refused;
    const table = tableParam(c);
    if (table instanceof Response) return table;
    const body = await readBody(c, approveSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const res = tablesAndKept().store.approve(user, table, body);
    if (!res.ok) {
      if (res.code === 'no_question') return apiError(c, 404, 'no_question', `nothing is asked for table "${table}"`);
      return c.json({ error: { code: 'question_changed', message: 'the question changed while it was shown; look at it again before you answer' }, grant: res.grant }, 409);
    }
    tablesAndKept().publish(user, 'assistant-grants');
    await server().sleep.awake(user, 'database');
    const sent = tablesAndKept().sendList(user);
    const synced = sent && (await tablesAndKept().confirmed(user));
    return c.json({ grant: tablesAndKept().store.get(user, table), synced, ...tablesAndKept().store.versions(user) });
  });

  app.post('/api/db/assistant-grants/:table/decline', (c) => {
    const refused = sessionOnly(c, 'answers a question about a table');
    if (refused) return refused;
    const table = tableParam(c);
    if (table instanceof Response) return table;
    const user = c.get('user');
    const res = tablesAndKept().store.decline(user, table);
    if (!res.changed) return apiError(c, 404, 'no_question', `nothing is asked for table "${table}"`);
    tablesAndKept().publish(user, 'assistant-grants');
    return c.json({ ok: true, remaining: res.remaining });
  });

  app.delete('/api/db/assistant-grants/:table', async (c) => {
    const refused = sessionOnly(c, 'takes a right of the assistant back');
    if (refused) return refused;
    const table = tableParam(c);
    if (table instanceof Response) return table;
    const user = c.get('user');
    if (!tablesAndKept().store.revoke(user, table)) return apiError(c, 404, 'not_found', `the assistant has nothing on table "${table}"`);
    tablesAndKept().publish(user, 'assistant-grants');
    await server().sleep.awake(user, 'database');
    const sent = tablesAndKept().sendList(user);
    const synced = sent && (await tablesAndKept().confirmed(user));
    return c.json({ ok: true, synced, ...tablesAndKept().store.versions(user) });
  });

  app.put('/api/workspace/assistant-grants', answerLimit, async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const body = await readBody(c, reportSchema);
    if (body instanceof Response) return body;
    const taken = tablesAndKept().report(c.get('user'), body.version, body.results as HeldReport[]);
    return c.json({ ok: true, taken });
  });

  app.post('/api/workspace/assistant-answers/:id', answerLimit, async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const id = c.req.param('id') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_body', 'an answer is JSON');
    }
    if (!ANSWER_ID.test(id) || !tablesAndKept().answers.answer(c.get('user'), id, body)) return apiError(c, 404, 'unknown_answer', 'no question with this id is waiting for an answer');
    return c.json({ ok: true });
  });

  // --- kept originals ---------------------------------------------------------------

  const keptEmpty = (reason: KeptResponse['reason']): KeptResponse => ({ available: false, reason, files: [], total: 0, bytes: 0, unrecorded: 0, verifying: false, lastCheck: null });
  /** The question to the runner, after the workspace was woken (a look wakes it, as the database's does). */
  const askKept = async (user: string, trigger: (id: string) => DirectTrigger): Promise<unknown | 'offline' | 'timeout'> => {
    await server().sleep.awake(user, 'database');
    if (!workspaceStatus(server(), user).online) return 'offline';
    return tablesAndKept().answers.ask(user, (id) => server().triggers.push(user, trigger(id)), KEPT_WAIT_MS);
  };

  app.get('/api/kept', async (c) => {
    const refused = sessionOnly(c, 'looks at the kept originals here (a script uses bin/board file kept)');
    if (refused) return refused;
    const user = c.get('user');
    const offset = Number(c.req.query('offset') ?? 0);
    const limit = Number(c.req.query('limit') ?? 50);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) return apiError(c, 400, 'invalid_page', 'offset is a whole number, limit 1 to 200');
    const limited = tooOften(c, tablesAndKept().limits.looks, user);
    if (limited) return limited;
    if (!isProtected(server(), user)) return c.json(keptEmpty('not_protected'));
    const answer = await askKept(user, (id) => ({ type: 'kept-list', id, offset, limit }));
    if (answer === 'offline') return c.json(keptEmpty('workspace_offline'));
    if (answer === 'timeout') return c.json(keptEmpty('unavailable'));
    const page = keptPageSchema.safeParse(answer);
    if (!page.success) {
      const error = answerErrorSchema.safeParse(answer);
      return c.json(keptEmpty(error.success && error.data.error.code === 'no_file_space' ? 'no_file_space' : 'unavailable'));
    }
    const p = page.data;
    return c.json({ available: true, reason: null, files: p.files as KeptFileInfo[], total: p.total, bytes: p.bytes, unrecorded: p.unrecorded, verifying: p.verifying, lastCheck: p.lastCheck ?? null } satisfies KeptResponse);
  });

  app.post('/api/kept/remove', small, async (c) => {
    const refused = sessionOnly(c, 'removes a kept original');
    if (refused) return refused;
    const body = await readBody(c, removeSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const limited = tooOften(c, tablesAndKept().limits.removals, user);
    if (limited) return limited;
    if (!isProtected(server(), user)) return apiError(c, 409, 'not_protected', 'this workspace does not run with separate users');
    const answer = await askKept(user, (id) => ({ type: 'kept-remove', id, refs: body.refs }));
    if (answer === 'offline') return apiError(c, 409, 'workspace_offline', 'your workspace is offline; start it to remove kept originals');
    if (answer === 'timeout') return apiError(c, 504, 'no_answer', 'the workspace did not answer in time');
    const done = keptRemovedSchema.safeParse(answer);
    if (!done.success) {
      const error = answerErrorSchema.safeParse(answer);
      return apiError(c, 409, 'not_removed', error.success ? error.data.error.message : 'the workspace answered in a way the board does not take');
    }
    tablesAndKept().publish(user, 'kept');
    return c.json(done.data);
  });

  app.post('/api/kept/verify', small, async (c) => {
    const refused = sessionOnly(c, 'asks for the checksums to be computed again');
    if (refused) return refused;
    const body = await readBody(c, verifySchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const limited = tooOften(c, tablesAndKept().limits.checks, user);
    if (limited) return limited;
    await server().sleep.awake(user, 'database');
    const trigger = server().triggers.send(user, { type: 'kept-verify', ...(body.refs ? { refs: body.refs } : {}) });
    if (!trigger) return apiError(c, 409, 'workspace_offline', 'your workspace is offline; start it to check the kept originals');
    const settled = await server().triggers.settled(user, trigger.id);
    if (!settled || settled.timedOut) return apiError(c, 504, 'no_answer', 'the workspace did not answer in time');
    if (!settled.outcome.ok) return apiError(c, 409, 'not_started', settled.outcome.message || 'the check did not start');
    return c.json({ ok: true }, 202);
  });

  app.post('/api/workspace/kept-answers/:id', answerLimit, async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const id = c.req.param('id') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_body', 'an answer is JSON');
    }
    if (!ANSWER_ID.test(id) || !tablesAndKept().answers.answer(c.get('user'), id, body)) return apiError(c, 404, 'unknown_answer', 'no question with this id is waiting for an answer');
    return c.json({ ok: true });
  });
}
