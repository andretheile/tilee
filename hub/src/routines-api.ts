// Routines, server mode only: listed, created, changed and deleted with a
// session, the workspace token or a run token; run now with a session only (auth.ts). Every route
// acts for c.get('user'); a routine id from the request only narrows a lookup keyed by that user.
//
// What an agent makes or changes is a proposal. A routine created with a token is stored with
// `approved` false; a token that changes its title,
// prompt, schedule, quiet flag or widget sets `approved` back to false and empties `writes` (the
// title is part of what the agent is told, so a new one is a new routine as much as a new prompt).
// A level of internet of its own other than `off`, from a token, is a proposal too.
// A token can never set `approved` or `writes`, nor switch on a routine that is not approved; it may
// always switch one off or delete it, and switch on one that is approved. Only a session allows a
// routine (`approved: true`), and only an approved routine runs. What the user allowed last stays
// with the routine while a change waits (`lastAllowed`), for the page to show what changed.
//
// Whether a routine's widget may start it (`onEvent`) and how often a day
// (`maxEventRuns`) is the user's; a builder asks with `wantsOnEvent`, as for `wantsWrites`. The
// runner's POST /api/workspace/routines/run is how a widget's refresh script or job asks.
//
// Whether a routine arranges the board (`arranges`) is the user's alone, like `writes`: a token that
// sends it, true or false, is refused. Marking one takes the mark off the user's other routines. The
// same holds for whether one goes through the assistants' notes (`tidies`).
//
// An app the person let in (mcp-api.ts) proposes as an assistant's run does: what it makes waits for
// the user, its `proposedRun` is APP_PROPOSED, and it asks for nothing more than an assistant may.

import { ASCII_CONTROL } from '@tilee/rules/text';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Records } from './account-records.ts';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import {
  DAILY_LIMIT,
  EVERY_MAX_MINUTES,
  EVERY_MIN_MINUTES,
  normalizeSchedule,
  ROUTINE_PROMPT_MAX,
  ROUTINE_TITLE_MAX,
  ROUTINES_MAX,
  type RoutineFields,
} from './routines.ts';
import {
  APP_PROPOSED,
  CHANNEL_NAMES,
  cleanEventNote,
  EVENT_DAILY_SHARE,
  EVENT_GAP_MINUTES,
  EVENT_KEY_MAX,
  EVENT_NOTE_MAX,
  EVENT_RUNS_DEFAULT,
  EVENT_RUNS_MAX,
  eventKeyUnshown,
  INTERNET_LEVELS,
  ROUTINE_DAY_MAX,
  ROUTINE_TIMES_MAX,
  WEEKDAYS,
  WIDGET_NAME_PATTERN,
  type ChannelName,
  type Routine,
  type RoutineEventResponse,
  type RoutineSchedule,
  type RoutinesResponse,
} from './shared/types.ts';
import { TIME_PATTERN } from '@tilee/rules/wall-clock';

const noControl = (s: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);

const title = z
  .string({ error: 'title is required' })
  .trim()
  .min(1, { error: 'title must not be empty' })
  .refine((s) => [...s].length <= ROUTINE_TITLE_MAX, { error: `title may have at most ${ROUTINE_TITLE_MAX} characters` })
  .refine((s) => !ASCII_CONTROL.test(s), { error: 'title may not contain control characters' });

const prompt = z
  .string({ error: 'prompt is required' })
  .trim()
  .min(1, { error: 'prompt must not be empty' })
  .refine((s) => [...s].length <= ROUTINE_PROMPT_MAX, { error: `prompt may have at most ${ROUTINE_PROMPT_MAX.toLocaleString('en')} characters` })
  .refine(noControl, { error: 'prompt may not contain control characters' });

const schedule = z.discriminatedUnion(
  'kind',
  [
    z.object({
      kind: z.literal('every'),
      minutes: z
        .number({ error: 'minutes must be a number' })
        .int({ error: 'minutes must be a whole number' })
        .min(EVERY_MIN_MINUTES, { error: `minutes must be at least ${EVERY_MIN_MINUTES}` })
        .max(EVERY_MAX_MINUTES, { error: `minutes may be at most ${EVERY_MAX_MINUTES} (a week)` }),
    }),
    z.object({
      kind: z.literal('daily'),
      times: z
        .array(z.string({ error: 'a time is HH:MM' }).regex(TIME_PATTERN, { error: 'a time is HH:MM, from 00:00 to 23:59' }), { error: 'times must be a list of HH:MM' })
        .min(1, { error: 'times must name at least one time' })
        .max(ROUTINE_TIMES_MAX, { error: `times may name at most ${ROUTINE_TIMES_MAX} times` }),
      days: z
        .array(z.enum(WEEKDAYS, { error: `days are ${WEEKDAYS.join(', ')}` }), { error: 'days must be a list' })
        .min(1, { error: 'days must name at least one day; leave it out for every day' })
        .max(7)
        .optional(),
    }),
    z.object({
      kind: z.literal('monthly'),
      day: z
        .number({ error: 'day must be a number' })
        .int({ error: 'day must be a whole number' })
        .min(1, { error: 'day is a day of the month, from 1' })
        .max(ROUTINE_DAY_MAX, { error: `day may be at most ${ROUTINE_DAY_MAX}, which every month has` }),
      time: z.string({ error: 'a time is HH:MM' }).regex(TIME_PATTERN, { error: 'a time is HH:MM, from 00:00 to 23:59' }),
    }),
  ],
  { error: 'schedule is { "kind": "every", "minutes" }, { "kind": "daily", "times": ["HH:MM", ...], "days" } or { "kind": "monthly", "day", "time": "HH:MM" }' },
);

const widgetName = z.string({ error: 'a widget name' }).regex(WIDGET_NAME_PATTERN, { error: 'must be a widget name of yours' });
const widgetNames = z.array(widgetName, { error: 'must be a list of widget names' }).max(50, { error: 'at most 50 widgets' });

const channels = z.array(z.enum(CHANNEL_NAMES, { error: 'a channel is "telegram", "mail" or "device"' }), { error: 'must be a list of channels' }).max(CHANNEL_NAMES.length);

const createSchema = z.object({
  title,
  prompt,
  schedule,
  enabled: z.boolean({ error: 'enabled must be true or false' }).optional(),
  quiet: z.boolean({ error: 'quiet must be true or false' }).optional(),
  // The widget the routine keeps current.
  widget: widgetName.nullable().optional(),
  writes: widgetNames.optional(),
  wantsWrites: widgetNames.optional(),
  // Only the user, with a session.
  approved: z.boolean({ error: 'approved must be true or false' }).optional(),
  // Its own level of internet; null follows the user's level for routines.
  internet: z.enum(INTERNET_LEVELS, { error: 'internet is "off", "search", "sites" or "open", or null for your level for routines' }).nullable().optional(),
  // Whether its widget's refresh script or job may ask for a run (the user's),
  // a builder's question for it, and the user's limit of such runs a day.
  onEvent: z.boolean({ error: 'onEvent must be true or false' }).optional(),
  wantsOnEvent: z.boolean({ error: 'wantsOnEvent must be true or false' }).optional(),
  maxEventRuns: z
    .number({ error: 'maxEventRuns must be a number' })
    .int({ error: 'maxEventRuns must be a whole number' })
    .min(1, { error: 'maxEventRuns must be at least 1; switch onEvent off instead' })
    .max(EVENT_RUNS_MAX, { error: `maxEventRuns may be at most ${EVENT_RUNS_MAX}` })
    .optional(),
  // The channels its result is told on (the user's), and a builder's question for them.
  tell: channels.optional(),
  wantsTell: channels.optional(),
  // It arranges the board each morning (arranged.ts): the user's alone, at most one routine.
  arranges: z.boolean({ error: 'arranges must be true or false' }).optional(),
  // It goes through the assistants' notes: the user's alone too, at most one routine, of no tile.
  tidies: z.boolean({ error: 'tidies must be true or false' }).optional(),
});

const patchSchema = createSchema.partial();

/**
 * An archive's routines are held to what this API
 * accepts, with these very schemas, so that an import never stores a routine the API would refuse.
 */
export const routineSchemas = { title, prompt, schedule, widgetNames, channels, maxEventRuns: createSchema.shape.maxEventRuns.unwrap() } as const;

/**
 * What a widget's refresh script or job asks for, as the runner passes it on.
 * The runner writes `widget` and `by` itself, from the script or job it found running; `key` and
 * `note` are the script's. A key is refused, never changed, when it has a letter that is not shown
 * (two keys must never become one); a note is cleaned to one line (cleanEventNote) and then counted.
 */
const eventSchema = z
  .object({
    widget: widgetName,
    by: z.enum(['refresh', 'job'], { error: 'by is "refresh" or "job"' }),
    key: z
      .string({ error: 'key must be text' })
      .trim()
      .min(1, { error: 'key must not be empty; leave it out for none' })
      .refine((s) => [...s].length <= EVENT_KEY_MAX, { error: `key may have at most ${EVENT_KEY_MAX} characters` })
      .refine((s) => !eventKeyUnshown(s), { error: 'key may not contain control, format or invisible characters' })
      .optional(),
    note: z
      .string({ error: 'note must be text' })
      .max(4096, { error: `note is one line of at most ${EVENT_NOTE_MAX} characters` })
      .transform((s) => cleanEventNote(s))
      .refine((s) => s === null || [...s].length <= EVENT_NOTE_MAX, { error: `note is one line of at most ${EVENT_NOTE_MAX} characters` })
      .optional(),
  })
  .strict();

export function registerRoutineRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { routines } = server;
  const limit = bodyMax(32 * 1024, 'the body may have at most 32 KB');
  const unknown = (c: Context) => apiError(c, 404, 'unknown_routine', 'there is no such routine');
  const ownOf = (c: Context<Env>) => server.accountRecords.of(c.get('user'));

  /**
   * The notes of a routine's last runs are a script's text; only the person reads them, never a
   * token, in any answer that carries a routine (the list, a create, a change): nothing an agent does
   * needs them.
   */
  const shown = (c: Context<Env>, routine: Routine): Routine =>
    c.get('auth') === 'session' ? routine : { ...routine, recentRuns: routine.recentRuns.map((run) => ({ ...run, note: null })) };

  app.get('/api/routines', async (c) => {
    const answer = routines.list(await ownOf(c));
    return c.json({ ...answer, routines: answer.routines.map((r) => shown(c, r)) } satisfies RoutinesResponse);
  });

  /** `arranges` from a token: refused, whatever its value (the user marks the routine in the routines panel). */
  const arrangesNeedsUser = (c: Context) =>
    apiError(c, 403, 'arranges_needs_user', 'only the user lets a routine arrange the board, in the routines panel');

  /** `tidies` from a token: the same. */
  const tidiesNeedsUser = (c: Context) =>
    apiError(c, 403, 'tidies_needs_user', "only the user lets a routine go through the assistants' notes, on the board");

  const needsUser = (c: Context, what: string) =>
    apiError(c, 403, 'approval_needs_user', `only the user ${what}, in the routines panel; a routine an agent makes or changes waits for that`);

  /**
   * The run a token's change belongs to, for the card under its answer: the run of a run token, or
   * for the workspace token the run going at the moment (a builder run first).
   */
  const proposingRun = (c: Context<Env>): string | null => {
    // An app the person let in names no run: its proposal is marked as an app's (APP_PROPOSED).
    if (c.get('auth') === 'mcp') return APP_PROPOSED;
    const run = c.get('run');
    if (run) return run.id;
    return server.chat.currentRun(c.get('user'));
  };

  /**
   * Whether a token's request asks as the assistant does, which may not ask the user for more: an
   * assistant's or a routine's run, or an app the person let in (it has the assistant's rights at
   * most). A builder's run and the workspace token ask as the builder.
   */
  const asksAsAssistant = (c: Context<Env>): boolean => {
    if (c.get('auth') === 'mcp') return true;
    const run = c.get('run');
    return run !== undefined && run.mode !== 'builder';
  };

  /**
   * The widget fields of a create or change, checked for who asks: a widget
   * must be the user's and in the draft, and have no other routine; only the user (a session) may
   * let a routine write a shared widget; a token's names are requests, added to the open ones.
   */
  const widgetFields = async (
    c: Context<Env>,
    own: Records,
    body: { widget?: string | null; writes?: string[]; wantsWrites?: string[] },
    current: Routine | null,
  ): Promise<Partial<RoutineFields> | Response> => {
    const user = c.get('user');
    const session = c.get('auth') === 'session';
    const out: Partial<RoutineFields> = {};
    const draft = new Set((await ctx.boards.load(user, 'draft')).widgetDirs);
    const known = (name: string) => draft.has(name) || (current?.widget === name) || current?.writes.includes(name) || current?.wantsWrites.includes(name);
    const unknownWidget = (name: string) => apiError(c, 404, 'unknown_widget', `there is no widget "${name}" in the workspace (widgets/${name}/)`);
    if (body.widget !== undefined) {
      if (body.widget !== null) {
        if (!draft.has(body.widget)) return unknownWidget(body.widget);
        const owner = routines.forWidget(own, body.widget);
        if (owner && owner.id !== current?.id) {
          return apiError(c, 409, 'widget_has_routine', `"${body.widget}" is kept current by the routine "${owner.title}" already; a widget has one routine of its own`);
        }
      }
      out.widget = body.widget;
    }
    if (body.writes !== undefined) {
      if (!session) {
        return apiError(c, 403, 'writes_need_user', 'only the user lets a routine write a shared widget; ask with "wantsWrites" and the user answers in the routines panel');
      }
      for (const name of body.writes) if (!known(name)) return unknownWidget(name);
      out.writes = body.writes;
    }
    if (body.wantsWrites !== undefined) {
      for (const name of body.wantsWrites) if (!known(name)) return unknownWidget(name);
      // The user's answer replaces the open requests; an agent's request adds to them.
      out.wantsWrites = session ? body.wantsWrites : [...(current?.wantsWrites ?? []), ...body.wantsWrites];
    }
    return out;
  };

  /**
   * Who may set what of a routine's being started by its widget, for a
   * routine that will keep `widget` current. A session sets `onEvent` and `maxEventRuns`, and answers
   * the question with `wantsOnEvent` (false declines it). A builder's run asks with `wantsOnEvent:
   * true`, as for `wantsWrites`, and so may the workspace token, which is a builder's where bin/board
   * reaches the hub without a runner; an assistant's or a routine's run asks for nothing of it. Any
   * token may switch it off, which only takes away.
   */
  const eventFields = (
    c: Context<Env>,
    body: { onEvent?: boolean; wantsOnEvent?: boolean; maxEventRuns?: number },
    widget: string | null,
  ): Partial<RoutineFields> | Response => {
    const session = c.get('auth') === 'session';
    const out: Partial<RoutineFields> = {};
    if ((body.onEvent === true || body.wantsOnEvent === true) && widget === null) {
      return apiError(c, 400, 'on_event_needs_widget', 'only a routine that keeps a widget current ("widget") can be started by that widget');
    }
    if (session) {
      if (body.onEvent !== undefined) out.onEvent = body.onEvent;
      if (body.wantsOnEvent !== undefined) out.wantsOnEvent = body.wantsOnEvent;
      if (body.maxEventRuns !== undefined) out.maxEventRuns = body.maxEventRuns;
      return out;
    }
    if (body.maxEventRuns !== undefined) return apiError(c, 403, 'max_event_runs_need_user', 'only the user sets how often a widget may start its routine, in the routines panel');
    if (body.onEvent === true) {
      return apiError(c, 403, 'on_event_needs_user', 'only the user lets a widget start its routine; ask with "wantsOnEvent": true and the user answers in the routines panel');
    }
    if (body.wantsOnEvent === true) {
      if (asksAsAssistant(c)) return apiError(c, 403, 'on_event_needs_builder', "only the builder asks for a widget to start its routine; an assistant's or a routine's run does not");
      out.wantsOnEvent = true;
    }
    if (body.wantsOnEvent === false) out.wantsOnEvent = false;
    if (body.onEvent === false) {
      out.onEvent = false;
      out.wantsOnEvent = false;
    }
    return out;
  };

  /**
   * Which channels a routine's result is told on is the user's, like `onEvent`. A session sets
   * `tell` and answers a question with `wantsTell` (its list replaces the open one). A builder's
   * run, and the workspace token, ask with `wantsTell`, which is added to the open question; an
   * assistant's or a routine's run asks for nothing of it. Any token may take a channel away
   * (`tell` with fewer of them), never add one.
   */
  const tellFields = (c: Context<Env>, body: { tell?: ChannelName[]; wantsTell?: ChannelName[] }, current: Routine | null): Partial<RoutineFields> | Response => {
    const out: Partial<RoutineFields> = {};
    if (c.get('auth') === 'session') {
      if (body.tell !== undefined) out.tell = body.tell;
      if (body.wantsTell !== undefined) out.wantsTell = body.wantsTell;
      return out;
    }
    const now = current?.tell ?? [];
    if (body.tell !== undefined) {
      if (body.tell.some((name) => !now.includes(name))) {
        return apiError(c, 403, 'tell_needs_user', 'only the user lets a routine tell its result outside the board; ask with "wantsTell" and the user answers in the routines panel');
      }
      out.tell = body.tell;
    }
    if (body.wantsTell !== undefined && body.wantsTell.length > 0) {
      if (asksAsAssistant(c)) return apiError(c, 403, 'tell_needs_builder', "only the builder asks for a routine to tell its result outside the board; an assistant's or a routine's run does not");
      out.wantsTell = [...new Set([...(current?.wantsTell ?? []), ...body.wantsTell])];
    } else if (body.wantsTell !== undefined) {
      out.wantsTell = [];
    }
    return out;
  };

  app.post('/api/routines', limit, async (c) => {
    const body = await readBody(c, createSchema);
    if (body instanceof Response) return body;
    const session = c.get('auth') === 'session';
    if (!session && body.approved !== undefined) return needsUser(c, 'allows a routine');
    if (!session && body.arranges !== undefined) return arrangesNeedsUser(c);
    if (!session && body.tidies !== undefined) return tidiesNeedsUser(c);
    const own = await ownOf(c);
    const extra = await widgetFields(c, own, body, null);
    if (extra instanceof Response) return extra;
    const events = eventFields(c, body, extra.widget ?? null);
    if (events instanceof Response) return events;
    const told = tellFields(c, body, null);
    if (told instanceof Response) return told;
    const fields: RoutineFields = {
      title: body.title,
      prompt: body.prompt,
      schedule: body.schedule as RoutineSchedule,
      enabled: body.enabled ?? true,
      // Quiet unless asked otherwise: a routine speaks when it has something to say.
      quiet: body.quiet ?? true,
      widget: extra.widget ?? null,
      writes: extra.writes ?? [],
      wantsWrites: extra.wantsWrites ?? [],
      // The user's own routine is allowed from the start; an agent's is a proposal.
      approved: session ? (body.approved ?? true) : false,
      proposedRun: session ? null : proposingRun(c),
      internet: body.internet ?? null,
      onEvent: events.onEvent ?? false,
      wantsOnEvent: events.wantsOnEvent ?? false,
      maxEventRuns: events.maxEventRuns ?? EVENT_RUNS_DEFAULT,
      tell: told.tell ?? [],
      wantsTell: told.wantsTell ?? [],
      arranges: body.arranges ?? false,
      tidies: body.tidies ?? false,
    };
    const routine = routines.create(own, fields);
    await own.saved();
    if (!routine) return apiError(c, 409, 'too_many_routines', `you can have at most ${ROUTINES_MAX} routines`);
    return c.json(shown(c, routine) satisfies Routine, 201);
  });

  app.patch('/api/routines/:id', limit, async (c) => {
    const body = await readBody(c, patchSchema);
    if (body instanceof Response) return body;
    const patch: Partial<RoutineFields> = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.prompt !== undefined) patch.prompt = body.prompt;
    if (body.schedule !== undefined) patch.schedule = body.schedule as RoutineSchedule;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.quiet !== undefined) patch.quiet = body.quiet;
    if (body.internet !== undefined) patch.internet = body.internet;
    const id = c.req.param('id') ?? '';
    const own = await ownOf(c);
    const current = routines.get(own, id);
    if (!current) return unknown(c);
    const session = c.get('auth') === 'session';
    if (!session && body.approved !== undefined) return needsUser(c, 'allows a routine');
    if (!session && body.arranges !== undefined) return arrangesNeedsUser(c);
    if (!session && body.tidies !== undefined) return tidiesNeedsUser(c);
    const extra = await widgetFields(c, own, body, current);
    if (extra instanceof Response) return extra;
    const events = eventFields(c, body, extra.widget !== undefined ? extra.widget : current.widget);
    if (events instanceof Response) return events;
    Object.assign(patch, events);
    const told = tellFields(c, body, current);
    if (told instanceof Response) return told;
    Object.assign(patch, told);
    if (session) {
      if (body.approved !== undefined) patch.approved = body.approved;
      if (body.arranges !== undefined) patch.arranges = body.arranges;
      if (body.tidies !== undefined) patch.tidies = body.tidies;
    } else {
      // Anything about what it does, when, how loudly or for which widget is a new proposal: it
      // waits for the user, and writes nothing shared.
      const changesWhat =
        (patch.title !== undefined && patch.title !== current.title) ||
        (patch.prompt !== undefined && patch.prompt !== current.prompt) ||
        (patch.schedule !== undefined && JSON.stringify(normalizeSchedule(patch.schedule)) !== JSON.stringify(normalizeSchedule(current.schedule))) ||
        (patch.quiet !== undefined && patch.quiet !== current.quiet) ||
        (extra.widget !== undefined && extra.widget !== current.widget) ||
        // More internet, or the user's level, which may be more; `off` only takes away.
        (patch.internet !== undefined && patch.internet !== current.internet && patch.internet !== 'off');
      if (changesWhat) {
        patch.approved = false;
        patch.writes = [];
        patch.proposedRun = proposingRun(c);
        // The user let its widget start the routine as it was. For what it is
        // now, a builder's change asks them again; an assistant's, which may not ask, switches it off.
        if (current.onEvent && patch.onEvent !== false) {
          patch.onEvent = false;
          patch.wantsOnEvent = !asksAsAssistant(c);
        }
        // The same for where its result is told, which the user allowed for what it was.
        const telling = patch.tell ?? current.tell;
        if (telling.length > 0) {
          patch.wantsTell = !asksAsAssistant(c) ? [...new Set([...telling, ...(patch.wantsTell ?? current.wantsTell)])] : [];
          patch.tell = [];
        }
      }
      const approved = patch.approved ?? current.approved;
      if (patch.enabled === true && !approved) return needsUser(c, 'switches on a routine it has not allowed yet');
      // A run that switches on a routine its widget may start does not bring
      // that back with it: the person's switching off is not undone by a run. A builder's run asks
      // the person again; an assistant's or a routine's run, which may not ask, takes it away.
      if (patch.enabled === true && !current.enabled && current.onEvent && patch.onEvent !== false) {
        patch.onEvent = false;
        patch.wantsOnEvent = !asksAsAssistant(c);
      }
    }
    const routine = routines.update(own, id, { ...extra, ...patch });
    await own.saved();
    return routine ? c.json(shown(c, routine) satisfies Routine) : unknown(c);
  });

  app.delete('/api/routines/:id', async (c) => {
    const own = await ownOf(c);
    const deleted = routines.delete(own, c.req.param('id') ?? '');
    await own.saved();
    return deleted ? c.json({ ok: true }) : unknown(c);
  });

  app.post('/api/routines/:id/run', async (c) => {
    const result = await routines.runNow(await ownOf(c), c.req.param('id') ?? '');
    if (result.ok) return c.json({ run: result.run }, 202);
    switch (result.reason) {
      case 'not_found':
        return unknown(c);
      case 'not_approved':
        return apiError(c, 409, 'not_approved', 'this routine waits for you to allow it in the routines panel; it does not run before that');
      case 'offline':
        return workspaceOffline(c);
      case 'busy':
        return apiError(c, 409, 'routine_running', 'a routine run is still going; wait until it ends');
      case 'limit':
        return apiError(c, 429, 'daily_limit', `${DAILY_LIMIT} routine runs today already; routines wait for tomorrow`);
      case 'no_active_agent':
        return apiError(c, 409, 'no_active_agent', 'connect an agent and choose it for the chat first');
      case 'not_signed_in':
        return apiError(c, 409, 'not_signed_in', 'sign in to your agent again first');
      case 'unavailable':
        return apiError(c, 409, 'agent_unavailable', result.message ?? 'your agent is paused, or the time you chose for it is up');
      case 'took_over':
        return apiError(c, 409, 'agent_took_over', 'another agent took over the chat by itself when yours was signed out; choose the agent for routines in Settings, Your AI, first');
    }
  });

  // A widget's refresh script or job asks for a run of its widget's routine.
  // The runner's alone: a path under /api/workspace/ is the workspace token's (accessFor), and
  // runTokenMay names it for no run, so a run's token is refused before this. The runner writes
  // `widget` and `by` from the script or job it found running behind the request on its socket
  // (runner/src/board-socket.ts), never from what the script sent, so that no script can name another
  // widget. Nothing is queued: a request that cannot start a run now is answered with why, and when
  // it may be asked again where that is known.
  app.post('/api/workspace/routines/run', limit, async (c) => {
    if (c.get('auth') !== 'token') return apiError(c, 403, 'token_not_allowed', "only the workspace's runner asks for a run of a widget's routine, for the refresh script or job it runs");
    const body = await readBody(c, eventSchema);
    if (body instanceof Response) return body;
    const own = await ownOf(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const result = await routines.askedByWidget(own, { widget: body.widget, by: body.by, key: body.key ?? null, note: body.note ?? null });
    if (result.ok) {
      const answer: RoutineEventResponse = { started: true, run: result.run.id, eventRunsToday: result.routine.eventRunsToday, maxEventRuns: result.routine.maxEventRuns };
      return c.json(answer, 202);
    }
    // No answer names a routine, a title or what the person chose; a refusal of a routine
    // the widget may start says which limit and when, and of a run in the way only that there is one.
    const nothing = 'nothing was started or queued';
    const timed = (status: 409 | 429, code: string, message: string, opensAt: string, extra: Record<string, string> = {}) =>
      c.json({ error: { code, message: `${message}; ${nothing}; ask again from ${opensAt}`, ...extra, opensAt } }, status);
    switch (result.reason) {
      case 'done': {
        const answer: RoutineEventResponse = { started: false, done: true, at: result.at, run: result.run };
        return c.json(answer, 200);
      }
      case 'not_allowed':
        return apiError(c, 403, 'not_allowed', `this widget's routine is not one that its script may start (the user decides that in the routines panel); ${nothing}`);
      case 'busy':
        return timed(409, 'routine_running', 'a routine run is going or waits, or a routine waits for its turn', result.opensAt);
      case 'not_now':
        return timed(409, 'not_now', 'no routine can start in this workspace now', result.opensAt);
      case 'limit': {
        const message =
          result.limit === 'daily_limit'
            ? `${DAILY_LIMIT} routine runs today already, the account's limit for a day`
            : result.limit === 'daily_event_limit'
              ? `${EVENT_DAILY_SHARE} runs that widgets asked for today already, half of the account's limit for a day`
              : result.limit === 'max_event_runs'
                ? "this widget's routine ran as many times today as its widget may start it (maxEventRuns, which the user sets)"
                : `this widget's routine ran at its widget's request less than ${EVENT_GAP_MINUTES} minutes ago`;
        return timed(429, 'event_limit', message, result.opensAt, { limit: result.limit });
      }
    }
  });
}
