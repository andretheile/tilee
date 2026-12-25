// Agents and the guided sign-in.
//
// The runner reports its agents and the steps of a sign-in with its workspace token
// (/api/workspace/...). Everything else needs a session (auth.ts): only the signed-in user can
// choose an agent, start or cancel a sign-in, or pass on a code, and only for their own workspace.
// A workspace token is refused on these paths, so an agent in the workspace can never start a
// sign-in of its own.
//
// The encrypted code is checked for size and shape with fixed error messages that never repeat
// any of it, then passed to LoginHub.sendCode, which writes it to the runner's stream and keeps
// nothing.
//
// How long an agent is available: "Stay signed in", pause and resume are the user's, with a session; a
// token cannot use them (auth.ts). Each change is stored first and then sent to the runner as a trigger,
// so that it holds also while the workspace is offline: the runner reads GET /api/workspace/agent-access
// when it connects. The time starts when the hub learns that the agent is signed in, at the end of a
// guided sign-in (hub.ts) or with the runner's report below.

import { oneLine } from '@tilee/rules/text';
import type { Records } from './account-records.ts';
import { noticesChanged } from './notice-events.ts';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { activeAgent, agentReport, agentReportSchema, chooseAgent, chooseIfOnly, chosenAgent, cleanAgentState, keepAgentReport, reportedAgent, type AgentReport } from './agents.ts';
import { authEnded, type Env } from './auth.ts';
import { isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import { LOGIN_ID_PATTERN } from './logins.ts';
import { allChoices, checkInternet, checkSetting, INTERNET_DEFAULTS, internetSettings, MODEL_DEFAULTS, runSettings, setInternet, setRunSettings } from './models.ts';
import {
  AGENT_NAMES,
  AGENT_NAMES_TEXT,
  AGENT_SERVICES,
  isAgentName,
  saidOf,
  RUN_KINDS,
  type AgentInfo,
  type AgentName,
  type AgentsResponse,
  PAUSE_MAX_HOURS,
  STAY_SIGNED_IN,
  type StaySignedIn,
  type EncryptedCode,
  type LoginStep,
  type InternetSettings,
  type ModelsResponse,
  type PublicJwk,
  type RunKind,
  type RunSetting,
} from './shared/types.ts';
import { isPlainObject } from './validate.ts';

/** A userCode is at most 20 characters; an encrypted code at most 2 KB. */
const USER_CODE_MAX = 20;
export const ENCRYPTED_CODE_MAX_BYTES = 2048;
/** The whole request that carries the encrypted code: the code, the page's key and the iv. */
const CODE_BODY_MAX = 4096;
const LOGIN_URL_MAX = 2048;
const DONE_MESSAGE_MAX = 500;

const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

/** The runner's one-time key: kty, crv, x and y, and nothing else (no private part). */
export const publicKeySchema = z
  .strictObject(
    {
      kty: z.literal('EC', { error: 'publicKey.kty must be "EC"' }),
      crv: z.literal('P-256', { error: 'publicKey.crv must be "P-256"' }),
      x: z.string().regex(COORDINATE, { error: 'publicKey.x must be a P-256 coordinate' }),
      y: z.string().regex(COORDINATE, { error: 'publicKey.y must be a P-256 coordinate' }),
    },
    { error: 'publicKey must be a P-256 public key as a JWK, with kty, crv, x and y only' },
  )
  .transform((jwk): PublicJwk => ({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }));

function httpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname);
  } catch {
    return false;
  }
}

const loginStepSchema = z.discriminatedUnion(
  'step',
  [
    z.object({
      step: z.literal('link'),
      url: z
        .string({ error: 'url is required' })
        .max(LOGIN_URL_MAX, { error: `url may have at most ${LOGIN_URL_MAX} characters` })
        .refine(httpsUrl, { error: 'url must be an https address' }),
      userCode: z
        .string({ error: 'userCode must be a string or null' })
        .min(1, { error: 'userCode must not be empty' })
        .max(USER_CODE_MAX, { error: `userCode may have at most ${USER_CODE_MAX} characters` })
        .regex(/^[\x21-\x7e]+$/, { error: 'userCode may only have printable characters' })
        .nullable()
        .optional()
        .transform((code) => code ?? null),
    }),
    z.object({ step: z.literal('need-code'), publicKey: publicKeySchema }),
    z.object({
      step: z.literal('done'),
      ok: z.boolean({ error: 'ok must be true or false' }),
      message: z
        .string()
        .optional()
        .transform((m) => oneLine(m ?? '', DONE_MESSAGE_MAX)),
      // The message's code; one that is not a code is left out.
      messageSaid: z.unknown().optional().transform((v) => saidOf(v)),
    }),
  ],
  { error: 'step must be "link", "need-code" or "done"' },
);

const activeSchema = z.object({ agent: z.string({ error: 'agent is required' }).max(40) });

const staySchema = z.strictObject({
  staySignedIn: z.union(
    STAY_SIGNED_IN.map((choice) => z.literal(choice)) as unknown as [z.ZodLiteral<StaySignedIn>, z.ZodLiteral<StaySignedIn>, ...z.ZodLiteral<StaySignedIn>[]],
    { error: `staySignedIn is ${STAY_SIGNED_IN.map((c) => JSON.stringify(c)).join(', ')}` },
  ),
});

const pauseSchema = z.strictObject({
  hours: z
    .number({ error: 'hours is a number of hours, or null for "until resumed"' })
    .positive({ error: 'hours must be more than 0' })
    .max(PAUSE_MAX_HOURS, { error: `a pause has an end at most ${PAUSE_MAX_HOURS / 24} days ahead; use null for "until resumed"` })
    .nullable(),
});

type CodeCheck = { ok: true; code: EncryptedCode } | { ok: false; status: 400 | 413; code: string; message: string };

/** How large an encrypted text may be, and what a larger one is answered with. */
export interface CodeLimit {
  maxBytes: number;
  /** The error code of the 413, and of a malformed body. */
  tooLarge: string;
  invalid: string;
  /** What the 413 says; fixed, never the input. */
  message: string;
}

/** The pasted code of a sign-in or a connection. */
const PASTED_CODE_LIMIT: CodeLimit = {
  maxBytes: ENCRYPTED_CODE_MAX_BYTES,
  tooLarge: 'code_too_large',
  invalid: 'invalid_code',
  message: `the encrypted code may have at most ${ENCRYPTED_CODE_MAX_BYTES} bytes`,
};

/**
 * Size and shape of an encrypted code or secret value. Only the three fields are relayed, and the page's
 * key only as kty, crv, x and y. The messages are fixed: none repeats the input.
 */
export function checkEncryptedCode(raw: unknown, limit: CodeLimit = PASTED_CODE_LIMIT): CodeCheck {
  const bad = (message: string): CodeCheck => ({ ok: false, status: 400, code: limit.invalid, message });
  if (!isPlainObject(raw)) return bad('expected { "ephemeralKey", "iv", "ciphertext" }');
  const extra = Object.keys(raw).filter((key) => !['ephemeralKey', 'iv', 'ciphertext'].includes(key));
  if (extra.length > 0) return bad('expected only "ephemeralKey", "iv" and "ciphertext"');
  const { ephemeralKey, iv, ciphertext } = raw;
  if (!isPlainObject(ephemeralKey)) return bad('ephemeralKey must be a P-256 public key as a JWK');
  if ('d' in ephemeralKey) return bad('ephemeralKey must be a public key');
  const keyFields = Object.keys(ephemeralKey).filter((key) => !['kty', 'crv', 'x', 'y', 'ext', 'key_ops'].includes(key));
  if (
    keyFields.length > 0 ||
    ephemeralKey.kty !== 'EC' ||
    ephemeralKey.crv !== 'P-256' ||
    typeof ephemeralKey.x !== 'string' ||
    typeof ephemeralKey.y !== 'string' ||
    !COORDINATE.test(ephemeralKey.x) ||
    !COORDINATE.test(ephemeralKey.y)
  ) {
    return bad('ephemeralKey must be a P-256 public key as a JWK');
  }
  if (typeof iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(iv)) return bad('iv must be 12 bytes as base64url');
  if (typeof ciphertext !== 'string' || !B64URL.test(ciphertext) || ciphertext.length % 4 === 1) {
    return bad('ciphertext must be base64url');
  }
  const bytes = Math.floor((ciphertext.length * 3) / 4);
  if (bytes > limit.maxBytes) return { ok: false, status: 413, code: limit.tooLarge, message: limit.message };
  if (bytes <= 16) return bad('ciphertext is too short to hold anything and its tag');
  return { ok: true, code: { ephemeralKey: { kty: 'EC', crv: 'P-256', x: ephemeralKey.x, y: ephemeralKey.y }, iv, ciphertext } };
}

export function registerAgentRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { bus } = ctx;

  /** `:agent`, validated. */
  const agentParam = (c: Context<Env>): AgentName | Response => {
    const name = c.req.param('agent') ?? '';
    if (!isAgentName(name)) return apiError(c, 400, 'invalid_agent', AGENT_NAMES_TEXT);
    return name;
  };
  const unknownLogin = (c: Context) => apiError(c, 404, 'unknown_login', 'there is no such sign-in');
  const loginEnded = (c: Context) => apiError(c, 409, 'login_ended', 'this sign-in has ended');
  const loginParam = (c: Context<Env>): string => {
    const id = c.req.param('login') ?? '';
    return LOGIN_ID_PATTERN.test(id) ? id : '';
  };

  // --- the runner's side -------------------------------------------------------------------

  app.put('/api/workspace/agents', bodyMax(64 * 1024), async (c) => {
    const body = await readBody(c, agentReportSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const agents: AgentReport = {};
    for (const [name, state] of Object.entries(body.agents)) {
      if (isAgentName(name)) agents[name] = cleanAgentState(state, name);
    }
    const own = await server.accountRecords.of(user);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const before = agentReport(own);
    // The choices of model follow the lists in the report.
    const listsChanged = AGENT_NAMES.some((name) => JSON.stringify(before[name]?.models ?? []) !== JSON.stringify(agents[name]?.models ?? []));
    let changed = keepAgentReport(own, agents, Date.now());
    // A report that says an agent is signed in, while nothing counts for it, is a sign-in over the
    // server's shell, or one the runner saw and started the time for itself: the hub's time starts now
    // and replaces the runner's. While a time counts, it is not restarted. A report that says signed
    // out, after one that said signed in or while a time counted, ends the time, and the runner hears
    // the choice with no end, so that none of this sign-in is left anywhere.
    for (const [name, state] of Object.entries(agents) as [AgentName, NonNullable<AgentReport[AgentName]>][]) {
      if (state.signedIn === true && !server.access.isCounting(own, name)) {
        server.triggers.send(user, { type: 'access-set', agent: name, ...server.access.startCounting(own, name) });
        changed = true;
      } else if (state.signedIn === false && (server.access.stopCounting(own, name) || before[name]?.signedIn === true)) {
        server.triggers.send(user, { type: 'access-set', agent: name, ...server.access.runnerView(own, name) });
        // A sign-out ends the agent's sessions for the chat: the next sign-in starts fresh conversations.
        if (activeAgent(own) === name) await Promise.all(server.chat.conversations(own).map((conversation) => server.chat.newConversation(user, conversation)));
        changed = true;
      }
    }
    // The only signed-in agent answers the chat, set as soon as the hub knows.
    const chosen = chooseIfOnly(own, { before });
    if (chosen) {
      changed = true;
      if (chosen.takeover && chosen.from) await server.chat.agentTookOver(user, chosen.from, chosen.to);
    }
    if (changed) {
      bus.publish(user, { event: 'agents', data: {} });
      // A sign-in that ends soon, or ended, is a notice.
      noticesChanged(bus, user);
    }
    if (listsChanged) bus.publish(user, { event: 'models', data: {} });
    // Whether an account's AI was ever connected, for the administrators' list.
    if (Object.values(agents).some((state) => state?.installed && state.signedIn === true)) server.onboarding.agentReported(user);
    await own.saved();
    return c.json({ ok: true });
  });

  app.post('/api/workspace/logins/:login/steps', bodyMax(16 * 1024), async (c) => {
    const body = await readBody(c, loginStepSchema);
    if (body instanceof Response) return body;
    const id = loginParam(c);
    const own = await server.accountRecords.of(c.get('user'));
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const result = id ? server.logins.step(own, id, body as LoginStep) : 'unknown';
    await own.saved();
    if (result === 'unknown') return unknownLogin(c);
    if (result === 'ended') return loginEnded(c);
    if (result === 'host_not_allowed') {
      return apiError(c, 403, 'link_host_not_allowed', "the link is not the vendor's sign-in page (its host, its path or where it returns to); the sign-in has ended");
    }
    return c.json({ ok: true });
  });

  // --- the user's side ---------------------------------------------------------------------

  /** What the runner acts on, for every agent. The workspace token only (auth.ts). */
  app.get('/api/workspace/agent-access', async (c) => c.json(server.access.forRunner(await server.accountRecords.of(c.get('user')))));

  app.get('/api/agents', async (c) => {
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    const agents: Partial<Record<AgentName, AgentInfo>> = {};
    for (const [name, state] of Object.entries(agentReport(own)) as [AgentName, AgentInfo][]) {
      agents[name] = {
        ...state,
        access: server.access.get(own, name),
        separation: server.checks.view(own, name, state.version, state.separationRev),
      };
    }
    const body: AgentsResponse = {
      // Only a workspace with separate users can be checked.
      separateUsers: isProtected(server, own),
      agents,
      active: chosenAgent(own)?.agent ?? null,
      activeChosenBy: chosenAgent(own)?.by ?? null,
      workspace: workspaceStatus(server, user),
      login: server.logins.current(user),
      loginEnded: server.logins.ended(user),
    };
    return c.json(body);
  });

  app.put('/api/agents/active', bodyMax(1024), async (c) => {
    const body = await readBody(c, activeSchema);
    if (body instanceof Response) return body;
    if (!isAgentName(body.agent)) return apiError(c, 400, 'invalid_agent', AGENT_NAMES_TEXT);
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    const state = reportedAgent(own, body.agent);
    if (!state?.installed) {
      return apiError(c, 404, 'unknown_agent', `${AGENT_SERVICES[body.agent]} is not installed in your workspace`);
    }
    if (state.signedIn === false) {
      return apiError(c, 409, 'not_signed_in', `sign in to ${AGENT_SERVICES[body.agent]} first`);
    }
    // The user's own choice, also of the agent that took over: it clears a takeover.
    chooseAgent(own, body.agent, 'user');
    await own.saved();
    bus.publish(user, { event: 'agents', data: {} });
    return c.json({ active: body.agent });
  });

  // --- the model and thinking level per kind of run -------------------

  const modelsBody = (own: Records): ModelsResponse => ({
    settings: runSettings(own),
    defaults: MODEL_DEFAULTS,
    choices: allChoices(agentReport(own)),
    internet: internetSettings(own),
    internetDefaults: INTERNET_DEFAULTS,
  });

  app.get('/api/agents/models', async (c) => c.json(modelsBody(await server.accountRecords.of(c.get('user')))));

  // The model and thinking level of an agent's kinds of run, and how much internet assistant and routine
  // runs have, which belongs to no agent. Only a session gets here (auth.ts): no token changes how much
  // internet a run has, or the list of sites.
  app.put('/api/agents/models', bodyMax(16 * 1024), async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    if (!isPlainObject(raw)) return apiError(c, 400, 'invalid_body', 'expected { "agent", "builder", "assistant", "routine" } or { "internet" }');
    let internet: Partial<InternetSettings> | null = null;
    if (raw.internet !== undefined) {
      const check = checkInternet(raw.internet);
      if (!check.ok) return apiError(c, 400, check.code, check.message);
      internet = check.patch;
    }
    const agent = raw.agent;
    const kinds: Partial<Record<RunKind, RunSetting>> = {};
    const models = Object.keys(raw).some((key) => key !== 'internet');
    if (models || internet === null) {
      if (!isAgentName(agent)) return apiError(c, 400, 'invalid_agent', AGENT_NAMES_TEXT);
      const extra = Object.keys(raw).filter((key) => key !== 'agent' && key !== 'internet' && !(RUN_KINDS as readonly string[]).includes(key));
      if (extra.length > 0) return apiError(c, 400, 'invalid_body', `${extra[0]} is not a kind of run: builder, assistant or routine`);
      for (const kind of RUN_KINDS) {
        if (raw[kind] === undefined) continue;
        const check = checkSetting(agent, kind, raw[kind]);
        if (!check.ok) return apiError(c, 400, check.code, check.message);
        kinds[kind] = check.setting;
      }
    }
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    if (isAgentName(agent) && Object.keys(kinds).length > 0) setRunSettings(own, agent, kinds);
    if (internet) {
      const before = internetSettings(own).assistant;
      setInternet(own, internet);
      // "Check"'s third point is about the assistant's level: a new one counts as unchecked.
      if (internetSettings(own).assistant !== before) bus.publish(user, { event: 'agents', data: {} });
    }
    await own.saved();
    bus.publish(user, { event: 'models', data: {} });
    return c.json({ settings: runSettings(own), internet: internetSettings(own) });
  });

  // --- how long an agent is available --------------------------------

  /** The answer of the three paths: the agent's access as it is now; the page also hears `agents`. */
  const accessAnswer = async (c: Context<Env>, own: Records, agent: AgentName) => {
    await own.saved();
    bus.publish(own.account, { event: 'agents', data: {} });
    return c.json({ access: server.access.get(own, agent) });
  };

  app.put('/api/agents/:agent/access', bodyMax(1024), async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const body = await readBody(c, staySchema, 'invalid_access');
    if (body instanceof Response) return body;
    const user = c.get('user');
    // From now while the agent is signed in, and for later sign-ins. The runner hears the choice in
    // either case, so that a sign-in it sees while the hub cannot be reached gets this limit too.
    const own = await server.accountRecords.of(user);
    const state = reportedAgent(own, agent);
    server.triggers.send(user, { type: 'access-set', agent, ...server.access.setStay(own, agent, body.staySignedIn, state?.installed ? state.signedIn : false) });
    return accessAnswer(c, own, agent);
  });

  app.post('/api/agents/:agent/pause', bodyMax(1024), async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const body = await readBody(c, pauseSchema, 'invalid_pause');
    if (body instanceof Response) return body;
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    // The runner stops a run of that agent itself; the hub sends no separate stop.
    server.triggers.send(user, { type: 'pause', agent, until: server.access.pause(own, agent, body.hours) });
    return accessAnswer(c, own, agent);
  });

  app.post('/api/agents/:agent/resume', async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    server.access.resume(own, agent);
    server.triggers.send(user, { type: 'resume', agent });
    // Waiting messages could not have been sent meanwhile; nothing to start.
    return accessAnswer(c, own, agent);
  });

  app.post('/api/agents/:agent/logout', async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    // A sleeping workspace is woken, and the sign-out waits for it.
    await server.sleep.awake(c.get('user'), 'sign-out');
    const trigger = server.triggers.send(c.get('user'), { type: 'logout', agent });
    if (!trigger) return workspaceOffline(c);
    return c.json({ trigger: trigger.id }, 202);
  });

  app.post('/api/agents/:agent/login', async (c) => {
    const agent = agentParam(c);
    if (typeof agent !== 'string') return agent;
    const user = c.get('user');
    const state = reportedAgent(await server.accountRecords.of(user), agent);
    if (state && !state.installed) {
      return apiError(c, 409, 'not_installed', `${AGENT_SERVICES[agent]} is not installed in your workspace`);
    }
    // A sleeping workspace is woken, and the sign-in waits for it.
    await server.sleep.awake(user, 'sign-in');
    const result = server.logins.start(user, agent);
    if (result.ok) return c.json({ login: result.login }, 202);
    switch (result.reason) {
      case 'offline':
        return workspaceOffline(c);
      case 'in_progress':
        return apiError(c, 409, 'login_in_progress', 'a sign-in is already running; finish or cancel it first');
      case 'limited':
        return apiError(c, 429, 'too_many_logins', 'too many sign-ins started; try again in 10 minutes');
    }
  });

  app.post(
    '/api/agents/logins/:login/code',
    bodyMax(CODE_BODY_MAX, `the encrypted code may have at most ${ENCRYPTED_CODE_MAX_BYTES} bytes`, 'code_too_large'),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const check = checkEncryptedCode(raw);
      if (!check.ok) return apiError(c, check.status, check.code, check.message);
      const id = loginParam(c);
      const result = id ? server.logins.sendCode(c.get('user'), id, check.code) : ({ ok: false, reason: 'unknown' } as const);
      if (result.ok) return c.json({ trigger: result.trigger }, 202);
      switch (result.reason) {
        case 'unknown':
          return unknownLogin(c);
        case 'ended':
          return loginEnded(c);
        case 'not_waiting':
          return apiError(c, 409, 'not_waiting_for_code', 'this sign-in is not waiting for a code right now');
        case 'offline':
          return workspaceOffline(c);
      }
    },
  );

  app.post('/api/agents/logins/:login/cancel', (c) => {
    const id = loginParam(c);
    const result = id ? server.logins.cancel(c.get('user'), id) : ({ ok: false, reason: 'unknown' } as const);
    if (result.ok) return c.json({ trigger: result.trigger }, 202);
    // Cancelling one that already ended is fine; one that is not the user's does not exist.
    return result.reason === 'ended' ? c.json({ ok: true }) : unknownLogin(c);
  });
}
