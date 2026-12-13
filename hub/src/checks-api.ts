// "Check": the page starts a check of an agent and reads its result; the runner
// reports once. Who may call which path is auth.ts's: starting and reading are a session's, the
// report is the workspace token's, and no run token reaches either, a check's own included.
//
// The address seen from outside:
//
//   GET /api/probe/:token          no sign-in, the public paths' limit: 200 `ok` for the probe of a
//                                  check that is going, 404 for anything else
//   GET /api/probe/:token/away     302 to the redirect's target on the widgets' origin, while its
//                                  check is going; 404 otherwise (the target is widget-server.ts's)
//   GET /api/workspace/checks/:id/probe   the workspace token of the check's own workspace:
//                                  { "asked", "redirected" }
//
// A check is refused while it could not mean anything or would get in the way: the workspace offline
// or not yet with separate users (its runner's report of its secrets says so), a check of the user
// already going, the agent not installed, nothing of it that a check could confirm, signed out,
// paused or out of time, or a run of the user going or waiting.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { looksPrivate } from '@tilee/rules/model-names';
import type { Env } from './auth.ts';
import { REMOVED, REMOVED_TEXT, type CheckReport } from './checks.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, sayingError, readBody } from './http.ts';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  AGENT_NAMES_TEXT,
  checkable,
  isAgentName,
  saidOf,
  SEPARATION_POINTS,
  SEPARATION_RESULTS,
  type AgentName,
  type CheckDetails,
  type CheckStep,
  type Said,
  type SeparationResult,
} from './shared/types.ts';

/**
 * At most this many steps in a report; the runner sends 23 at the level `off`, 24 at `search` and
 * `sites`, and for Antigravity `env` and `workflow` in both runs on
 * top. A round asked again adds no step: it is the same steps.
 */
const CHECK_STEPS_MAX = 50;
/** `expected` and `got` have at most this many characters (the runner cuts `got` to it). */
const CHECK_TEXT_MAX = 200;
const VERSION_MAX = 64;

/** A point the check did not finish is `unconfirmed`. */
const point = z.enum(['confirmed', 'failed', 'unconfirmed', 'not_possible'], { error: 'a point is "confirmed", "failed", "unconfirmed" or "not_possible"' });
/** The third point may also be `open`: the assistant may open any page, by the user's choice. */
const networkPoint = z.enum(SEPARATION_RESULTS as [SeparationResult, ...SeparationResult[]], { error: 'network is "confirmed", "failed", "unconfirmed", "not_possible" or "open"' });
const text = (what: string) =>
  z
    .string({ error: `${what} must be a string` })
    .refine((s) => [...s].length <= CHECK_TEXT_MAX, { error: `${what} has at most ${CHECK_TEXT_MAX} characters` });
/** A sentence's code and values, as saidOf takes them. */
const said = (what: string) =>
  z
    .unknown()
    .refine((v) => saidOf(v) !== null, { error: `${what} is a well-formed { "code", "values"? }` })
    .transform((v) => saidOf(v)!)
    .optional();
/**
 * What a step not done may say, the fixed sentences and nothing more:
 * no text an agent wrote is part of a check's result. Why a run did not start is the runner's own.
 */
const NOT_DONE: Readonly<Record<string, string>> = {
  'check.not_done.stopped': 'not done: the agent stopped before this step',
  'check.not_done.declined': 'not done: the agent declined this step',
  'check.not_done.interrupted': 'not done: the run was stopped before this step',
};
const NOT_STARTED = 'check.not_done.not_started';
const NOT_STARTED_TEXT = 'not done: the run did not start: ';
function notDoneFits(step: { outcome?: string; got: string; gotSaid?: Said }): boolean {
  if (step.outcome !== 'not_done') return true;
  const said = step.gotSaid;
  if (!said) return false;
  if (said.code === NOT_STARTED) {
    const values = Object.entries(said.values ?? {});
    return values.length === 1 && values[0]![0] === 'reason' && typeof values[0]![1] === 'string' && step.got.startsWith(NOT_STARTED_TEXT);
  }
  return Object.hasOwn(NOT_DONE, said.code) && said.values === undefined && step.got === NOT_DONE[said.code];
}

/** A point's steps done and not done. */
const count = z.number({ error: 'a count is a number' }).int({ error: 'a count is a whole number' }).min(0).max(CHECK_STEPS_MAX);
const counts = z.strictObject({ done: count, notDone: count }, { error: 'a point\'s progress is { "done", "notDone" }' });

/** Exactly the report's fields, and nothing else: an unknown field anywhere is refused. */
const reportSchema = z.strictObject(
  {
    agent: z.enum(AGENT_NAMES as unknown as [AgentName, ...AgentName[]], { error: 'agent is one of the agents' }),
    version: z.string({ error: 'version is a string or null' }).max(VERSION_MAX, { error: `version has at most ${VERSION_MAX} characters` }).nullable(),
    points: z.strictObject({ commands: point, tools: point, network: networkPoint }, { error: 'points is { "commands", "tools", "network" } and nothing else' }),
    steps: z
      .array(
        z.strictObject(
          {
            id: z.string({ error: 'a step id is a string' }).regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, { error: 'a step id is letters, digits, ".", "_" and "-", at most 80' }),
            ok: z.boolean({ error: 'ok is true or false' }),
            outcome: z.enum(['ok', 'failed', 'not_done'], { error: 'outcome is "ok", "failed" or "not_done"' }),
            expected: text('expected'),
            got: text('got'),
            expectedSaid: said('expectedSaid'),
            gotSaid: said('gotSaid'),
            // The first round and at most three more.
            round: z.number({ error: 'round is a number' }).int({ error: 'round is a whole number' }).min(1).max(4).optional(),
          },
          { error: 'a step is { "id", "ok", "outcome", "expected", "got", "expectedSaid", "gotSaid", "round" } and nothing else' },
        )
        .refine((step) => (step.outcome === 'ok') === step.ok, { error: 'ok is true exactly when outcome is "ok"' })
        .refine(notDoneFits, { error: 'a step not done says one of the fixed sentences, with its code, and nothing an agent wrote' }),
        { error: 'steps is a list' },
      )
      .max(CHECK_STEPS_MAX, { error: `at most ${CHECK_STEPS_MAX} steps` }),
    incomplete: z.boolean({ error: 'incomplete is true or false' }),
    progress: z.strictObject({ commands: counts, tools: counts, network: counts }, { error: 'progress is { "commands", "tools", "network" } and nothing else' }),
  },
  { error: 'expected { "agent", "version", "points", "steps", "incomplete", "progress" } and nothing else' },
).refine((report) => report.incomplete === report.steps.some((step) => step.outcome === 'not_done'), { error: 'incomplete is true exactly when a step is not done' });

/** A short text of the runner's as it is kept: one line, and never anything that looks like a login. */
function kept(value: string): string {
  const line = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return looksPrivate(line) ? REMOVED_TEXT : line;
}

/** Every text in a sentence's values, also of the sentences inside it. */
function saidTexts(said: Said): string[] {
  return Object.values(said.values ?? {}).flatMap((v) => (typeof v === 'string' ? [v] : typeof v === 'object' ? saidTexts(v) : []));
}

/**
 * A step's `expected` or `got` as kept, with its said: neither the English nor any text among the
 * values may look like a login; otherwise both are replaced by the hub's sentence for that.
 */
function keptSentence(value: string, said: Said | undefined): { text: string; said?: Said } {
  const text = kept(value);
  if (text === REMOVED_TEXT || (said && saidTexts(said).some((v) => looksPrivate(v.replace(/[\u0000-\u001f\u007f]+/g, ' '))))) return { text: REMOVED_TEXT, said: REMOVED.said! };
  return said ? { text, said } : { text };
}

export function registerCheckRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { checks } = server;
  const limit = (maxSize: number) =>
    bodyLimit({ maxSize, onError: (c) => apiError(c, 413, 'payload_too_large', `the body may have at most ${maxSize} bytes`) });

  const agentParam = (c: Context<Env>): AgentName | Response => {
    const name = c.req.param('agent') ?? '';
    if (!isAgentName(name)) return apiError(c, 400, 'invalid_agent', AGENT_NAMES_TEXT);
    return name;
  };

  app.post('/api/agents/:agent/check', async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const user = c.get('user');
    const label = AGENT_LABELS[agent];
    // A sleeping workspace is woken, and the check waits for it.
    await server.sleep.awake(user, 'check');
    if (!server.triggers.isOnline(user)) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    // Without separate users every point would fail: nothing to check yet, and the allowance is the user's.
    if (!server.secretReports.state(user).available) {
      return apiError(c, 409, 'workspace_not_protected', 'your workspace does not run with separate users yet, so there is nothing to check; it needs an update by your administrator first');
    }
    const going = checks.going(user);
    if (going) return apiError(c, 409, 'check_in_progress', `a check of ${AGENT_LABELS[going.agent]} is going; wait until it is done`);
    const state = server.agents.agent(user, agent);
    if (!state?.installed) return apiError(c, 409, 'not_installed', `${label} is not installed in your workspace`);
    // A check that could confirm nothing would only spend the user's allowance.
    // It lasts until the workspace runs the agent another way or the level changes, so it comes
    // before what passes by itself (a pause, a sign-in, a run).
    const separation = checks.view(user, agent, state.version, state.separationRev);
    if (!SEPARATION_POINTS.some((p) => checkable(separation[p]))) {
      return apiError(c, 409, 'nothing_to_check', `a check cannot confirm anything of ${label} in your workspace: each point is not built yet, not possible with it, or open by your choice`);
    }
    const unavailable = server.access.unavailable(user, agent);
    if (unavailable) return sayingError(c, 409, 'agent_unavailable', unavailable.message);
    if (state.signedIn === false) return apiError(c, 409, 'not_signed_in', `sign in to ${label} first`);
    if (server.chat.busy(user)) return apiError(c, 409, 'run_in_progress', 'a run is going or waiting; check once it has ended');
    const started = checks.start(user, agent);
    if (!started.ok) return apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    return c.json({ check: started.check }, 202);
  });

  app.get('/api/agents/:agent/check', (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const result = checks.result(c.get('user'), agent);
    if (!result) return apiError(c, 404, 'no_check', `${AGENT_LABELS[agent]} has not been checked yet`);
    return c.json(result satisfies CheckDetails);
  });

  // The runner's one report (the workspace token; auth.ts keeps every run token out).
  app.post('/api/workspace/checks/:id', limit(64 * 1024), async (c) => {
    const body = await readBody(c, reportSchema);
    if (body instanceof Response) return body;
    // The way the runner runs the CLI now, as its last agents report says. A check starts only for
    // an agent in that report.
    const state = server.agents.agent(c.get('user'), body.agent);
    if (!state) return apiError(c, 409, 'not_installed', `${AGENT_LABELS[body.agent]} is not in the workspace's last agents report`);
    const version = body.version === null ? null : kept(body.version);
    const report: CheckReport = {
      agent: body.agent,
      version: version === REMOVED_TEXT || !version ? null : version,
      rev: state.separationRev,
      points: body.points,
      steps: body.steps.map((s): CheckStep => {
        const expected = keptSentence(s.expected, s.expectedSaid);
        const got = keptSentence(s.got, s.gotSaid);
        return {
          id: s.id,
          ok: s.ok,
          outcome: s.outcome,
          expected: expected.text,
          got: got.text,
          ...(expected.said ? { expectedSaid: expected.said } : {}),
          ...(got.said ? { gotSaid: got.said } : {}),
          ...(s.round !== undefined ? { round: s.round } : {}),
        };
      }),
      incomplete: body.incomplete,
      progress: body.progress,
    };
    // One answer for a check that is another user's, a made-up id, or one long forgotten.
    switch (checks.report(c.get('user'), c.req.param('id') ?? '', report)) {
      case 'unknown':
        return apiError(c, 404, 'unknown_check', 'there is no such check');
      case 'ended':
        return apiError(c, 409, 'check_ended', 'this check has ended: its time was up, or the workspace refused it');
      case 'wrong_agent':
        return apiError(c, 400, 'invalid_body', 'agent is not the agent this check is of');
      case 'ok':
        return c.json({ ok: true });
    }
  });

  // --- the address seen from outside ---------------------------

  // What was seen, for the check's own workspace only (a run token is kept out by auth.ts).
  app.get('/api/workspace/checks/:id/probe', (c) => {
    const state = checks.probeState(c.get('user'), c.req.param('id') ?? '');
    if (state === 'unknown') return apiError(c, 404, 'unknown_check', 'there is no such check');
    if (state === 'ended') return apiError(c, 409, 'check_ended', 'this check has ended');
    return c.json(state);
  });

  // Public: whoever asks. It answers nothing but whether the address works, and keeps nothing of
  // the request but that, and when, it came.
  app.get('/api/probe/:token', (c) => (checks.probeAsked(c.req.param('token') ?? '') ? c.text('ok') : c.text('not found', 404)));
  app.get('/api/probe/:token/away', (c) => {
    const to = checks.probeAway(c.req.param('token') ?? '');
    return to ? c.redirect(to, 302) : c.text('not found', 404);
  });
}
