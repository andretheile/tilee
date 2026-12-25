// Jobs on the hub's paths.
//
//   GET  /api/jobs                               session: every declared job with its definition
//                                                 (command, secrets, limit, question) and digest, its
//                                                 run, the builder's requests, and whether jobs can run
//   POST /api/widgets/:widget/jobs/:job/start    session, { "digest" } of what the page showed (may be
//                                                 left out) and { "input" }, the answer to the job's
//                                                 question: 202 { id }; 400 invalid_input; 409
//                                                 job_changed, job_running, workspace_offline,
//                                                 not_protected, over_allowance
//   POST /api/jobs/:id/stop                      session
//   POST /api/jobs/:id/put-away                  session: the result of an ended run leaves its tile
//                                                 on every page of the account: { run }; 404
//                                                 unknown_job, 409 not_ended; a second time the same
//   POST /api/jobs/requests/:id/start            session, { "input" }: the user starts what the builder
//                                                 asked for, with their answer
//   POST /api/jobs/requests/:id/decline          session: "Not now"
//   POST /api/workspace/jobs/requests            a builder's run token: { widget, job, input? }, the
//                                                 answer it proposes; starts nothing
//   POST /api/workspace/jobs/:id/events          the runner: progress, and the end
//
// The jobs a widget declares are read from the draft snapshot: the working folder, from which the
// runner starts them. A job is started only while the widget declares it there, in a workspace that
// runs with separate users, is connected, is not over its allowance, and runs no other job.
//
// What is started is what the user was shown. The page sends the
// digest of the definition it showed, and a request starts the definition it was made with; when the
// draft declares something else by then, nothing starts (409 job_changed), and the page shows the job
// again. The job-start trigger carries the digest, which the runner checks against the manifest it
// reads.
//
// The answer to a job's question is checked here against the question of the draft, with today in
// UTC and a day of slack either way (the hub does not know the person's zone), so that a wrong one
// is refused before the workspace is woken. The runner checks it again against its own widget.json,
// which is the authority: the draft is what the runner last uploaded, and the hub cannot see a
// change the runner has not uploaded yet (the digest catches that one).

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import { JOB_REQUEST, jobDefinition, jobDigest, type JobEvent } from './jobs.ts';
import { RUN_ID_PATTERN } from './chat.ts';
import { jobLimitMs } from './validate.ts';
import { ASK_TODAY_SLACK_DAYS, checkAnswer, utcDay, type JobAsk } from '@tilee/rules/job-ask';
import { JOB_NAME_PATTERN, saidOf, WIDGET_NAME_PATTERN, type JobsResponse, type WidgetJob } from './shared/types.ts';
import { usageOf } from './usage.ts';

/** An answer to a job's question: a choice's value or a day, at most 64 characters (job-ask.ts). */
const inputSchema = z.string({ error: 'input is the answer to the job\'s question, as text' }).min(1, { error: 'input is the answer to the job\'s question' }).max(64, { error: 'input is at most 64 characters' });

const requestSchema = z.strictObject(
  {
    widget: z.string({ error: 'widget is a widget name' }).regex(WIDGET_NAME_PATTERN, { error: 'widget is a widget name' }),
    job: z.string({ error: 'job is the name of one of its jobs' }).regex(JOB_NAME_PATTERN, { error: 'job is the name of one of its jobs' }),
    input: inputSchema.optional(),
  },
  { error: 'expected { "widget", "job", "input" } and nothing else' },
);

const startSchema = z.strictObject(
  {
    digest: z.string({ error: 'digest is the SHA-256 of the job\'s definition, as GET /api/jobs gave it' }).regex(/^[0-9a-f]{64}$/, { error: 'digest is 64 lower-case hex digits' }).optional(),
    input: inputSchema.optional(),
  },
  { error: 'expected { "digest", "input" } or nothing' },
);

const requestStartSchema = z.strictObject({ input: inputSchema.optional() }, { error: 'expected { "input" } or nothing' });

const eventSchema = z.union(
  [
    z.strictObject({
      done: z.literal(true),
      ok: z.boolean({ error: 'ok is true or false' }),
      message: z.string().max(4000).optional(),
      // The code of the runner's sentence; one that is not a code is left out.
      messageSaid: z.unknown().optional().transform((v) => saidOf(v)),
      // The runner did not start it, the job there is not the one shown.
      code: z.literal('job_changed', { error: 'code is "job_changed"' }).optional(),
    }),
    z.strictObject({ stopped: z.literal(true), message: z.string().max(4000).optional(), messageSaid: z.unknown().optional().transform((v) => saidOf(v)) }),
    z
      .strictObject({
        progress: z.number({ error: 'progress is a number from 0 to 1' }).min(0).max(1).optional(),
        note: z.string({ error: 'note is a short text' }).max(4000).optional(),
      })
      .refine((event) => event.progress !== undefined || event.note !== undefined, { error: 'progress or note' }),
  ],
  { error: 'an event is { "progress", "note" }, { "done": true, "ok", "message" } or { "stopped": true }' },
);

/** Why `input` does not answer the job's question, for a developer or an agent; null when it does. */
function inputProblem(ask: JobAsk | undefined, input: string | null, now: number): string | null {
  const why = checkAnswer(ask, input ?? undefined, utcDay(now), ASK_TODAY_SLACK_DAYS);
  if (!why || !ask) return why === 'not_asked' ? 'this job asks nothing, so it takes no input' : null;
  const answers = ask.type === 'choice' ? `one of ${ask.choices.map((c) => c.value).join(', ')}` : 'a day YYYY-MM-DD';
  switch (why) {
    case 'missing':
      return `this job asks "${ask.label}": the input is ${answers}`;
    case 'too_early':
      return `"${input}" is before the first day this job's question takes`;
    case 'too_late':
      return `"${input}" is after the last day this job's question takes`;
    default:
      return `"${input}" is not an answer to "${ask.label}": the input is ${answers}`;
  }
}

/** Reads an optional JSON body with `schema`; an empty body is {}. */
async function optionalBody<T>(c: Context<Env>, schema: z.ZodType<T>, expected: string): Promise<T | Response> {
  const text = await c.req.text();
  if (!text.trim()) return schema.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return apiError(c, 400, 'invalid_json', 'the body must be JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return apiError(c, 400, 'invalid_body', parsed.error.issues[0]?.message ?? expected);
  return parsed.data;
}

/**
 * After a snapshot upload: a builder's request whose job is not
 * declared as it was asked for any more ends at once, and the page hears of it; the page also loads
 * the jobs again, so that the tile's list shows what each job runs now.
 */
export async function afterUploadJobs(ctx: HubContext, user: string): Promise<void> {
  if (!ctx.server) return;
  const [own, draft] = await Promise.all([ctx.server.accountRecords.of(user), ctx.boards.load(user, 'draft')]);
  const digests = new Map<string, string | null>();
  for (const [widget, info] of Object.entries(draft.widgets)) {
    for (const [job, spec] of Object.entries(info.manifest.jobs ?? {})) digests.set(`${widget}\n${job}`, jobDigest(jobDefinition(spec, info.manifest.project)));
  }
  ctx.server.jobs.endStaleRequests(own, (widget, job) => digests.get(`${widget}\n${job}`) ?? null);
  ctx.server.jobs.definitionsSeen(user, digests);
}

export function registerJobRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { jobs } = server;
  const ownOf = (c: Context<Env>) => server.accountRecords.of(c.get('user'));
  const small = bodyMax(16 * 1024, 'the body is too large');

  /** The jobs the user's widgets declare, from the draft: the working folder the runner starts them from. */
  const declared = async (user: string): Promise<{ widget: string; job: string; spec: WidgetJob; project?: string }[]> => {
    const draft = await ctx.boards.load(user, 'draft');
    const out: { widget: string; job: string; spec: WidgetJob; project?: string }[] = [];
    for (const [widget, info] of Object.entries(draft.widgets)) {
      for (const [job, spec] of Object.entries(info.manifest.jobs ?? {})) out.push({ widget, job, spec, ...(info.manifest.project ? { project: info.manifest.project } : {}) });
    }
    return out;
  };

  /** A declared job with the project of its widget, which is part of its definition. */
  const declaredJob = async (user: string, widget: string, job: string): Promise<{ spec: WidgetJob; project?: string } | null> =>
    (await declared(user)).find((d) => d.widget === widget && d.job === job) ?? null;

  /** The digest of each job the draft declares now, for the requests that wait. */
  const currentDigests = async (user: string): Promise<(widget: string, job: string) => string | null> => {
    const digests = new Map((await declared(user)).map((d) => [`${d.widget}\n${d.job}`, jobDigest(jobDefinition(d.spec, d.project))]));
    return (widget, job) => digests.get(`${widget}\n${job}`) ?? null;
  };

  app.get('/api/jobs', async (c) => {
    const user = c.get('user');
    const [own, list, current] = await Promise.all([ownOf(c), declared(user), currentDigests(user)]);
    jobs.endStaleRequests(own, current);
    const titles = new Map(list.map((d) => [`${d.widget}\n${d.job}`, d.spec.title]));
    const running = jobs.running(own);
    const body: JobsResponse = {
      available: isProtected(server, own),
      reason: isProtected(server, own) ? null : 'not_protected',
      jobs: list.map(({ widget, job, spec, project }) => {
        const definition = jobDefinition(spec, project);
        return { widget, job, title: spec.title, limit: spec.limit, command: definition.command, secrets: definition.secrets, ...(spec.ask ? { ask: spec.ask } : {}), digest: jobDigest(definition) ?? '', run: jobs.last(own, widget, job) };
      }),
      running: running?.id ?? null,
      requests: jobs.requests(own, (widget, job) => titles.get(`${widget}\n${job}`) ?? job),
      workspace: workspaceStatus(server, user),
      over: usageOf(own)?.over ?? false,
    };
    return c.json(body);
  });

  /**
   * Starts a declared job, or says why not; the same checks for the tile and for a builder's request.
   * `shown` is the digest of the definition the user was shown, when known: when the draft declares
   * something else by now, nothing starts (409 job_changed). `input` is the person's answer to the
   * job's question (null: none), checked before anything is woken (400 invalid_input).
   */
  const start = async (c: Context<Env>, widget: string, job: string, shown: string | null, input: string | null): Promise<Response | { id: string }> => {
    const user = c.get('user');
    if (!WIDGET_NAME_PATTERN.test(widget) || !JOB_NAME_PATTERN.test(job)) return apiError(c, 404, 'unknown_job', 'there is no such job');
    const found = await declaredJob(user, widget, job);
    if (!found) return apiError(c, 404, 'unknown_job', `widgets/${widget}/widget.json declares no job "${job}"`);
    const spec = found.spec;
    const digest = jobDigest(jobDefinition(spec, found.project));
    const limitMs = jobLimitMs(spec.limit);
    if (limitMs === null || digest === null) return apiError(c, 404, 'unknown_job', 'this job has no valid limit');
    if (shown !== null && shown !== digest) {
      return apiError(c, 409, 'job_changed', 'this job was changed after it was shown: its command, secrets, limit or question are not the ones you saw; look at it again');
    }
    const wrong = inputProblem(spec.ask, input, jobs.nowMs());
    if (wrong) return apiError(c, 400, 'invalid_input', wrong);
    const own = await ownOf(c);
    if (!isProtected(server, own)) return apiError(c, 409, 'not_protected', 'jobs need a workspace that runs with separate users; it needs an update first');
    if (usageOf(own)?.over) return apiError(c, 409, 'over_allowance', 'the workspace is over its allowance for files and the database: make room first');
    // A sleeping workspace is woken, and the start waits for it.
    await server.sleep.awake(user, 'job');
    const started = jobs.start(own, widget, job, limitMs, digest, input);
    if (!started.ok) {
      return started.reason === 'job_running'
        ? apiError(c, 409, 'job_running', 'a job is running in this workspace; one runs at a time')
        : workspaceOffline(c);
    }
    await own.saved();
    return { id: started.run.id };
  };

  app.post('/api/widgets/:widget/jobs/:job/start', small, async (c) => {
    // The digest of what the page showed (a start without a body, from a tool, has none) and the answer.
    const body = await optionalBody(c, startSchema, 'expected { "digest", "input" } or nothing');
    if (body instanceof Response) return body;
    const started = await start(c, c.req.param('widget') ?? '', c.req.param('job') ?? '', body.digest ?? null, body.input ?? null);
    if (started instanceof Response) return started;
    return c.json(started, 202);
  });

  app.post('/api/jobs/:id/stop', async (c) => {
    const own = await ownOf(c);
    const stopped = jobs.stop(own, c.req.param('id'));
    if (!stopped.ok) {
      return stopped.reason === 'not_running' ? apiError(c, 409, 'not_running', 'this job is not running') : apiError(c, 404, 'unknown_job', 'there is no such job');
    }
    await own.saved();
    return c.json({ run: stopped.run });
  });

  app.post('/api/jobs/:id/put-away', async (c) => {
    const own = await ownOf(c);
    const away = jobs.putAway(own, c.req.param('id'));
    if (!away.ok) {
      return away.reason === 'not_ended' ? apiError(c, 409, 'not_ended', 'this job is still running; its result can be put away once it has ended') : apiError(c, 404, 'unknown_job', 'there is no such job');
    }
    await own.saved();
    return c.json({ run: away.run });
  });

  // --- a builder's request, which the user answers --------------------------------------------

  app.post('/api/jobs/requests/:id/start', small, async (c) => {
    const user = c.get('user');
    const id = c.req.param('id') ?? '';
    // The person's answer, which may be the one the builder proposed or another.
    const body = await optionalBody(c, requestStartSchema, 'expected { "input" } or nothing');
    if (body instanceof Response) return body;
    // A request that waited 24 hours, or whose job changed since, has ended.
    const [own, current] = await Promise.all([ownOf(c), currentDigests(user)]);
    jobs.endStaleRequests(own, current);
    const request = own.get(JOB_REQUEST, id);
    if (!request) return apiError(c, 404, 'unknown_request', 'there is no such request');
    if (request.state === 'expired') return apiError(c, 409, 'request_expired', 'this request waited more than 24 hours and has ended; ask the builder again if you still want it');
    if (request.state === 'changed') return apiError(c, 409, 'job_changed', 'this job was changed after the builder asked for it, so the request has ended; look at the job on its tile');
    if (request.state !== 'waiting') return apiError(c, 409, 'answered', 'this request was answered already');
    const started = await start(c, request.widget, request.job, request.digest, body.input ?? null);
    if (started instanceof Response) return started;
    jobs.answer(own, id, 'started');
    await own.saved();
    return c.json(started, 202);
  });

  app.post('/api/jobs/requests/:id/decline', async (c) => {
    const own = await ownOf(c);
    const id = c.req.param('id');
    if (!own.get(JOB_REQUEST, id)) return apiError(c, 404, 'unknown_request', 'there is no such request');
    jobs.answer(own, id, 'declined');
    await own.saved();
    return c.json({ ok: true });
  });

  // A builder asks (`bin/board job start <widget> <job>`): only a builder's run token, which may ask
  // and nothing more; the user confirms on the page. auth.ts lets no other token's run here.
  app.post('/api/workspace/jobs/requests', small, async (c) => {
    const run = c.get('run');
    // A check's builder token (run `<check>.builder`) is no builder run of the chat.
    if (c.get('auth') !== 'run' || !run || run.mode !== 'builder' || !RUN_ID_PATTERN.test(run.id)) {
      return apiError(c, 403, 'builder_only', 'only a builder run asks for a job, with its own run token; the user starts it on the page');
    }
    const body = await readBody(c, requestSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const [own, found] = await Promise.all([ownOf(c), declaredJob(user, body.widget, body.job)]);
    const definition = found ? jobDefinition(found.spec, found.project) : null;
    const digest = definition ? jobDigest(definition) : null;
    if (!definition || !digest) {
      return apiError(c, 404, 'unknown_job', `widgets/${body.widget}/widget.json declares no job "${body.job}"; add it to "jobs" first`);
    }
    // A proposed answer is checked as a start's is; without one, the page picks the question's default.
    const wrong = body.input !== undefined ? inputProblem(found!.spec.ask, body.input, jobs.nowMs()) : null;
    if (wrong) return apiError(c, 400, 'invalid_input', wrong);
    if (!c.get('stillAuthorized')()) return apiError(c, 401, 'invalid_token', 'the run token is not valid: its run has ended');
    // The request keeps what the user will be shown.
    const asked = jobs.request(own, run.id, body.widget, body.job, definition, digest, body.input ?? null);
    if (!asked.ok) return apiError(c, 429, 'too_many_requests', 'this run asked for enough jobs');
    await own.saved();
    return c.json({ request: asked.request, message: 'Asked. The user starts it on the page, under your answer; nothing runs before that.' }, asked.created ? 201 : 200);
  });

  // --- the runner's reports ---------------------------------------------------------------------

  app.post('/api/workspace/jobs/:id/events', small, async (c) => {
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', 'only the workspace runner reports a job');
    const body = await readBody(c, eventSchema);
    if (body instanceof Response) return body;
    const own = await ownOf(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    switch (jobs.event(own, c.req.param('id'), body as JobEvent)) {
      case 'ok':
        await own.saved();
        return c.json({ ok: true });
      case 'ended':
        return apiError(c, 409, 'job_ended', 'this job has ended; stop it if it still runs');
      case 'too_fast':
        return apiError(c, 429, 'too_fast', 'progress at most once a second');
      default:
        return apiError(c, 404, 'unknown_job', 'there is no such job of this workspace');
    }
  });
}
