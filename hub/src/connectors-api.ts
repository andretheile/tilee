// Connectors, over HTTP (connectors.ts keeps them). Three sides:
//
// The person (a session of their own account, never one that acts for a page account):
//   GET    /api/connectors                                 the connectors, their tiles and secrets
//   POST   /api/connectors                 { name, password }   a new one and its token, shown once
//   POST   /api/connectors/:id/token       { password }         a new token; the old one ends at once
//   DELETE /api/connectors/:id             { password }         removes it, with its yes
//   GET    /api/connectors/:id/tiles/:widget                    what the person says yes to
//   POST   /api/connectors/:id/tiles/:widget/approval { digest, reaches }   the yes
//   DELETE /api/connectors/:id/tiles/:widget/approval          the yes taken back
//   PUT    /api/connectors/:id/secrets/:name                     a value, encrypted for the connector's key
//   DELETE /api/connectors/:id/secrets/:name
//
// The workspace's runner (its token), for the tiles whose published widget.json names `runsAt`:
//   GET    /api/workspace/tile-runs                              what the hub has: digest by tile
//   PUT    /api/workspace/tile-runs/:widget                      the tile's files at the latest commit
//   DELETE /api/workspace/tile-runs/:widget
//
// The connector (its token; auth.ts connectorMay):
//   GET    /api/connector/triggers, POST /api/connector/triggers/:id/result
//   GET    /api/connector/tiles, GET /api/connector/tiles/:widget/files?digest=
//   PUT    /api/connector/secrets, GET and PUT /api/connector/refresh-status
//   and the data of the tiles it runs (api.ts, connectorMayData).
//
// A tile runs at a connector only while the published widget.json names it, the person said yes to
// exactly the files the workspace sent last (their digest), and the tile is among the first
// MAX_CONNECTOR_TILES that name it. The connector learns of every change by the `tiles` trigger and
// asks again. A tile that names `runsAt` never runs in the workspace (the runner leaves it out), and
// its refresh goes to the connector or nowhere.

import { noticesChanged, refreshProblemsChanged } from './notice-events.ts';
import type { Context, Hono } from 'hono';
import { authEnded, type Env } from './auth.ts';
import { checkActorPassword } from './account-api.ts';
import { checkEncryptedCode } from './agents-api.ts';
import { CONNECTOR_ID_PATTERN, homeAddressProblem, MAX_CONNECTOR_TILES, MAX_CONNECTORS, type ConnectorRow } from './connectors.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { forgetLinesOfFailedRefreshes } from './now-api.ts';
import { RateLimiter } from './limiter.ts';
import { problemOf, say, sentences, type Sentence } from './said.ts';
import { declaredSecrets, reportSchema, SECRET_BODY_MAX, SECRET_LIMIT, wantedOf } from './secrets-api.ts';
import {
  CONNECTOR_NAME_PATTERN,
  MAX_SECRETS,
  manifestTitle,
  secretNameProblem,
  WIDGET_NAME_PATTERN,
  type ConnectorInfo,
  type ConnectorsResponse,
  type ConnectorTokenResponse,
  type Problem,
  type TileRunInfo,
  type TileRunReason,
  type TileRunResponse,
  type TileRunState,
  type WidgetManifest,
} from './shared/types.ts';
import { connectionOf, sseHead, sseResponse } from './sse.ts';
import { checkTileRunUpload, DIGEST_PATTERN, runManifestOf, textOf, TILE_RUN_BODY_MAX_BYTES } from './tile-runs.ts';
import { refreshStatuses, refreshStatusSchema, triggerResultSchema } from './workspace-api.ts';

/** New connectors and new tokens, together, a day for one account. */
const CONNECTOR_TOKENS_PER_DAY = 10;
const TRIGGER_ID = /^[0-9a-f-]{36}$/;
/** A connector's reports of its scripts' runs, a minute, as for a workspace. */
const REFRESH_REPORTS_PER_MINUTE = 30;

/**
 * The published widgets that name `runsAt`, by name, with their manifests. None for an account whose
 * board lives on the hub: it has no workspace that sends a tile's files, and nothing runs for it.
 */
export async function markedTiles(server: ServerParts, user: string): Promise<Map<string, WidgetManifest>> {
  if (server.accounts.user(user)?.workspaceMode === 'hub') return new Map();
  const published = (await server.snapshots.get(user, 'published'))?.snapshot.widgets ?? {};
  const out = new Map<string, WidgetManifest>();
  for (const [name, widget] of Object.entries(published)) if (widget.manifest.runsAt) out.set(name, widget.manifest);
  return out;
}

interface TileStand {
  widget: string;
  manifest: WidgetManifest;
  connector: string;
  row: ConnectorRow | null;
  state: TileRunState;
  /** Why, with the state `refused`. */
  reason: Sentence | null;
}

/**
 * Where each tile that names `runsAt` stands, by name. A page account has no connector by design
 * (its people act for it; a connector is a person's own): its tiles are `refused`, and say so.
 */
async function tileStands(server: ServerParts, user: string): Promise<Map<string, TileStand>> {
  const marked = await markedTiles(server, user);
  const out = new Map<string, TileStand>();
  const page = server.accounts.user(user)?.kind === 'page';
  for (const [widget, manifest] of marked) {
    const connector = manifest.runsAt!.connector;
    if (page) {
      out.set(widget, { widget, manifest, connector, row: null, state: 'refused', reason: say('problem.connector_page_account') });
      continue;
    }
    const others = [...marked].filter(([, m]) => m.runsAt!.connector === connector && !m.runsAt!.refused).map(([name]) => name);
    const stand = server.connectors.tileState(user, widget, manifest, others);
    if (stand) out.set(widget, { widget, manifest, ...stand, reason: stand.state === 'refused' ? refusalOf(manifest, connector) : null });
  }
  return out;
}

/** Why a tile of a person's account is `refused`: what its widget.json declares, or the limit of tiles. */
function refusalOf(manifest: WidgetManifest, connector: string): Sentence {
  const runsAt = manifest.runsAt!;
  if (!runsAt.refused) return say('problem.connector_too_many', { connector, n: MAX_CONNECTOR_TILES });
  const codes = (runsAt.refusedFor ?? []).filter((code): code is RunsAtCode => RUNS_AT_CODES.has(code as RunsAtCode));
  // A board published before the codes were kept: the check says what.
  return codes.length ? sentences(...codes.map((code) => say(code))) : say('problem.connector_refused');
}

type RunsAtCode = 'problem.runs_at_database' | 'problem.runs_at_files' | 'problem.runs_at_project' | 'problem.runs_at_connect' | 'problem.runs_at_jobs' | 'problem.runs_at_reaches';
const RUNS_AT_CODES = new Set<RunsAtCode>(['problem.runs_at_database', 'problem.runs_at_files', 'problem.runs_at_project', 'problem.runs_at_connect', 'problem.runs_at_jobs', 'problem.runs_at_reaches']);

/** A reason as the page gets it. */
function reasonOf(stand: TileStand): { reason: TileRunReason } | Record<string, never> {
  if (!stand.reason) return {};
  return { reason: { message: stand.reason.text, ...(stand.reason.said ? { messageSaid: stand.reason.said } : {}) } };
}

/** `WidgetInfo.runsAt` for each tile that names `runsAt`: the owner's own board. */
export async function tileRunInfos(server: ServerParts, user: string): Promise<Map<string, TileRunInfo>> {
  const out = new Map<string, TileRunInfo>();
  for (const stand of (await tileStands(server, user)).values()) {
    out.set(stand.widget, { connector: stand.connector, connectorId: stand.row?.id ?? null, online: stand.row ? server.connectorTriggers.isOnline(stand.row.id) : false, state: stand.state, ...reasonOf(stand) });
  }
  return out;
}

/**
 * What the board and the check say of the tiles that run at a connector: why one runs nowhere, or
 * that its connector is not connected. A `refused` tile's own problem is its widget.json's; here only
 * the limit of tiles.
 */
export async function connectorProblems(server: ServerParts, user: string): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const stand of (await tileStands(server, user)).values()) {
    const file = `widgets/${stand.widget}/widget.json`;
    const connector = stand.connector;
    switch (stand.state) {
      case 'no_connector':
        problems.push(problemOf('error', file, say('problem.connector_missing', { connector })));
        break;
      case 'refused':
        // What the widget.json declares is a problem of its own already; the limit and a page account are not.
        if (stand.reason && (!stand.manifest.runsAt?.refused || stand.row === null)) problems.push(problemOf('error', file, stand.reason));
        break;
      case 'no_files':
        problems.push(problemOf('warning', file, say('problem.connector_no_files', { connector })));
        break;
      case 'waits':
        problems.push(problemOf('warning', file, say('problem.connector_waits', { connector })));
        break;
      case 'changed':
        problems.push(problemOf('warning', file, say('problem.connector_changed', { connector })));
        break;
      case 'approved':
        if (!server.connectorTriggers.isOnline(stand.row!.id)) problems.push(problemOf('warning', file, say('problem.connector_offline', { connector })));
        break;
    }
  }
  return problems;
}

/** Whether the connector may read and write the data of `widget` now: it runs there with the person's yes. */
export async function connectorMayData(server: ServerParts, user: string, connectorId: string, widget: string): Promise<boolean> {
  const stand = (await tileStands(server, user)).get(widget);
  return stand?.state === 'approved' && stand.row?.id === connectorId;
}

/**
 * A refresh of a tile that names `runsAt`, from the page, the builder or the workspace: to its
 * connector, or refused, never to the workspace. Null for a tile that runs in the workspace.
 */
export async function refreshAtConnector(c: Context<Env>, ctx: HubContext, user: string, widget: string): Promise<Response | null> {
  const server = ctx.server;
  if (!server) return null;
  const stand = (await tileStands(server, user)).get(widget);
  if (!stand) {
    // Named in the draft only: it runs nowhere until the commit that names it is published.
    const draft = await ctx.boards.load(user, 'draft');
    if (draft.widgets[widget]?.manifest.runsAt) return apiError(c, 409, 'connector_not_published', `widgets/${widget}/widget.json names a connector in "runsAt" that is not committed yet: commit it, and the tile runs there once the user says yes to it`);
    return null;
  }
  const name = stand.connector;
  switch (stand.state) {
    case 'no_connector':
      return apiError(c, 409, 'connector_missing', `"${widget}" runs at the connector "${name}", which this account does not have: the user makes it in Settings, Connectors`);
    case 'refused':
      return apiError(c, 409, 'connector_refused', `"${widget}" cannot run at the connector "${name}": ${stand.reason?.text ?? 'bin/board check says why'}`);
    case 'no_files':
    case 'waits':
    case 'changed':
      return apiError(c, 409, 'connector_waits', `"${widget}" runs at the connector "${name}", and nothing of it runs there until the user says yes to its current files on the board`);
    case 'approved':
      break;
  }
  const id = stand.row!.id;
  const trigger = server.connectorTriggers.send(id, { type: 'refresh', widget });
  if (!trigger) return apiError(c, 409, 'connector_offline', `"${widget}" runs at the connector "${name}", which is not connected; it runs nowhere else`);
  const settled = c.req.query('wait') === '1' ? server.connectorTriggers.settled(id, trigger.id) : null;
  if (!settled) return c.json({ trigger: trigger.id }, 202);
  const { outcome, timedOut } = await settled;
  if (timedOut) return apiError(c, 504, 'refresh_timeout', `the connector "${name}" did not answer within the time limit; look at bin/board check and the tile`);
  return c.json({ trigger: trigger.id, ok: outcome.ok, message: outcome.message });
}

export function registerConnectorRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { bus, config } = ctx;
  const tokensMade = new RateLimiter(CONNECTOR_TOKENS_PER_DAY, 24 * 60 * 60_000, Date.now, 10_000);
  const refreshReports = new RateLimiter(REFRESH_REPORTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const changed = (user: string) => {
    bus.publish(user, { event: 'connectors', data: {} });
    // A connector made, ended or removed, a yes given or taken back, a tile's files sent: whether a tile that must run at home waits for a yes.
    noticesChanged(bus, user);
  };
  /** The connector asks for its tiles again; nothing waits for its answer. */
  const tellTiles = (row: ConnectorRow | null) => {
    if (row && server.connectorTriggers.isOnline(row.id)) server.connectorTriggers.send(row.id, { type: 'tiles' });
  };

  const optionalJson = async (c: Context): Promise<Record<string, unknown>> => {
    try {
      const parsed = JSON.parse((await c.req.text()) || '{}') as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  /** The signed-in person's own account, or the answer that refuses the request. */
  const ownAccount = (c: Context<Env>): string | Response => {
    const user = server.accounts.user(c.get('user'));
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    if (c.get('actor') !== user.id || user.kind !== 'person') return apiError(c, 403, 'connector_not_for_page_account', 'connectors are for your own account only: stop acting for the page account first');
    return user.id;
  };
  /** An account whose board lives on the hub has no scripts, so nothing for a connector to run. */
  const hubBoard = (user: string) => server.accounts.user(user)?.workspaceMode === 'hub';
  const connectorOf = (c: Context<Env>, user: string): ConnectorRow | Response => {
    const id = c.req.param('id') ?? '';
    const row = CONNECTOR_ID_PATTERN.test(id) ? server.connectors.get(user, id) : null;
    return row ?? apiError(c, 404, 'unknown_connector', 'you have no connector with this id');
  };
  const tokenAnswer = (c: Context, row: { id: string; name: string; createdAt: string }, token: string) =>
    c.json({ id: row.id, name: row.name, token, hubUrl: config.publicOrigin, createdAt: row.createdAt } satisfies ConnectorTokenResponse, 201);
  const tooManyTokens = (c: Context, user: string) => {
    c.header('Retry-After', String(Math.max(1, Math.ceil(tokensMade.retryAfterMs(user) / 1000))));
    return apiError(c, 429, 'too_many_connector_tokens', `at most ${CONNECTOR_TOKENS_PER_DAY} connector tokens a day are made for one account; try again tomorrow`);
  };

  // --- the person's side --------------------------------------------------------------------

  app.get('/api/connectors', async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const stands = await tileStands(server, user);
    const draft = await ctx.boards.load(user, 'draft');
    const lang = server.accounts.language(user) ?? 'en';
    const connectors: ConnectorInfo[] = server.connectors.list(user).map((row) => {
      const held = server.connectors.secrets(row.id);
      const declared = declaredSecrets(draft, row.name);
      return {
        id: row.id,
        name: row.name,
        createdAt: row.createdAt,
        hasToken: row.hasToken,
        firstUsedAt: row.firstUsedAt,
        online: server.connectorTriggers.isOnline(row.id),
        since: server.connectors.since(row.id),
        lastSeen: server.connectorTriggers.isOnline(row.id) ? new Date().toISOString() : row.lastSeen,
        tiles: [...stands.values()].filter((s) => s.connector === row.name).map((s) => ({ widget: s.widget, title: manifestTitle(s.manifest, lang), state: s.state, ...reasonOf(s) })),
        secrets: held.map(({ name, updatedAt }) => ({ name, updatedAt, usedBy: declared.get(name) ?? [] })),
        wanted: wantedOf(declared, new Set(held.map((s) => s.name))),
        publicKey: server.connectors.publicKey(row.id),
      };
    });
    return c.json({ connectors, max: MAX_CONNECTORS, maxTiles: MAX_CONNECTOR_TILES, unavailable: hubBoard(user) ? 'hub_board' : null } satisfies ConnectorsResponse);
  });

  app.post('/api/connectors', bodyMax(16 * 1024, 'the body may have at most 16 KB'), async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    if (hubBoard(user)) return apiError(c, 409, 'hub_board', 'your board lives on the hub, which runs no scripts, so a connector has nothing to run: it needs a workspace');
    const body = await optionalJson(c);
    const name = body.name;
    if (typeof name !== 'string' || !CONNECTOR_NAME_PATTERN.test(name)) return apiError(c, 400, 'invalid_name', 'a connector\'s name is lower-case letters, digits and -, starting with a letter, at most 40 characters, such as "home"');
    const refused = await checkActorPassword(c, ctx, body.password, 'connectors');
    if (refused) return refused;
    if (!tokensMade.take(user)) return tooManyTokens(c, user);
    const made = server.connectors.create(user, name);
    if (made === 'limit') return apiError(c, 409, 'connector_limit', `an account has at most ${MAX_CONNECTORS} connector${MAX_CONNECTORS === 1 ? '' : 's'}`);
    if (made === 'taken') return apiError(c, 409, 'name_taken', `you have a connector named "${name}" already`);
    changed(user);
    return tokenAnswer(c, { id: made.id, name, createdAt: made.createdAt }, made.token);
  });

  app.post('/api/connectors/:id/token', bodyMax(16 * 1024, 'the body may have at most 16 KB'), async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const refused = await checkActorPassword(c, ctx, (await optionalJson(c)).password, 'connectors');
    if (refused) return refused;
    if (!tokensMade.take(user)) return tooManyTokens(c, user);
    const token = server.connectors.newToken(user, row.id);
    if (!token) return apiError(c, 404, 'unknown_connector', 'you have no connector with this id');
    // The box connected with the earlier token goes at once.
    server.connectorTriggers.disconnect(row.id);
    changed(user);
    return tokenAnswer(c, row, token);
  });

  app.delete('/api/connectors/:id', bodyMax(16 * 1024, 'the body may have at most 16 KB'), async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const refused = await checkActorPassword(c, ctx, (await optionalJson(c)).password, 'connectors');
    if (refused) return refused;
    server.connectors.remove(user, row.id);
    server.connectorTriggers.disconnect(row.id);
    changed(user);
    bus.publish(user, { event: 'board', data: {} });
    return c.json({ ok: true });
  });

  /** The tile `:widget` that names the connector, or the 404. */
  const tileOf = async (c: Context<Env>, user: string, row: ConnectorRow): Promise<TileStand | Response> => {
    const widget = c.req.param('widget') ?? '';
    const stand = WIDGET_NAME_PATTERN.test(widget) ? (await tileStands(server, user)).get(widget) : undefined;
    if (!stand || stand.connector !== row.name) return apiError(c, 404, 'unknown_tile', `no published tile "${widget.slice(0, 40)}" names the connector "${row.name}" in its runsAt`);
    return stand;
  };

  app.get('/api/connectors/:id/tiles/:widget', async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const stand = await tileOf(c, user, row);
    if (stand instanceof Response) return stand;
    const run = server.connectors.tileRun(user, stand.widget);
    const files = run && run.connector === row.name ? server.connectors.readFiles(user, run.digest) : null;
    const yes = server.connectors.approval(row.id, stand.widget);
    // The script and the places of the files shown, whose digest the yes names: the connector reads
    // their widget.json, which need not be the published one. Before the files are here, nothing can
    // be allowed, and the published one says what is coming.
    const shown = files ? runManifestOf(files, row.name) : stand.manifest;
    const refresh = shown?.refresh;
    const body: TileRunResponse = {
      widget: stand.widget,
      title: manifestTitle(stand.manifest, server.accounts.language(user) ?? 'en'),
      state: stand.state,
      ...reasonOf(stand),
      digest: files ? run!.digest : null,
      commit: files ? run!.commit : null,
      files: (files ?? []).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => ({ path: f.path, bytes: f.bytes.length, exec: f.exec, text: textOf(f.bytes) })),
      refresh: refresh ? { command: refresh.command, every: refresh.every, secrets: refresh.secrets ?? [] } : null,
      reaches: shown?.runsAt?.reaches ?? [],
      approved: yes ? { digest: yes.digest, reaches: yes.reaches, at: yes.at } : null,
    };
    return c.json(body);
  });

  app.post('/api/connectors/:id/tiles/:widget/approval', bodyMax(16 * 1024, 'the body may have at most 16 KB'), async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const stand = await tileOf(c, user, row);
    if (stand instanceof Response) return stand;
    if (stand.state === 'refused') return apiError(c, 409, 'connector_refused', `"${stand.widget}" cannot run at a connector: ${stand.reason?.text ?? "the board's problems say why"}`);
    const run = server.connectors.tileRun(user, stand.widget);
    if (!run || run.connector !== row.name) return apiError(c, 409, 'no_files', `the workspace has not sent the files of "${stand.widget}" yet`);
    const body = await optionalJson(c);
    if (typeof body.digest !== 'string' || !DIGEST_PATTERN.test(body.digest)) return apiError(c, 400, 'invalid_body', 'expected { "digest": "<the files\' digest>", "reaches": { "<place>": "<address>" } }');
    if (body.digest !== run.digest) return apiError(c, 409, 'digest_changed', 'the tile\'s files changed since you looked at them: look at them again');
    // The places of these files' own widget.json, as the card showed them (GET above).
    const files = server.connectors.readFiles(user, run.digest);
    const manifest = files ? runManifestOf(files, row.name) : null;
    if (!manifest) return apiError(c, 409, 'connector_refused', `the files of "${stand.widget}" the workspace sent hold no widget.json whose refresh script runs at "${row.name}"`);
    const declared = (manifest.runsAt?.reaches ?? []).map((r) => r.name);
    const given = body.reaches ?? {};
    if (!given || typeof given !== 'object' || Array.isArray(given)) return apiError(c, 400, 'invalid_reaches', 'reaches is { "<place>": "<address>" } with one address for each place the tile names');
    const entries = Object.entries(given as Record<string, unknown>);
    const extra = entries.find(([name]) => !declared.includes(name));
    if (extra) return apiError(c, 400, 'invalid_reaches', `the tile names no place "${extra[0].slice(0, 24)}"`);
    const missing = declared.find((name) => !(name in (given as object)));
    if (missing) return apiError(c, 400, 'invalid_reaches', `give the address of the place "${missing}"`);
    const reaches: Record<string, string> = {};
    for (const [name, value] of entries) {
      const problem = homeAddressProblem(value);
      if (problem) return c.json({ error: { code: 'invalid_home_address', message: `${name}: ${problem}`, place: name } }, 400);
      reaches[name] = (value as string).trim().toLowerCase();
    }
    server.connectors.approve(user, row.id, stand.widget, run.digest, reaches, c.get('actor') || user);
    tellTiles(row);
    changed(user);
    bus.publish(user, { event: 'board', data: {} });
    return c.json({ ok: true, state: 'approved' satisfies TileRunState });
  });

  app.delete('/api/connectors/:id/tiles/:widget/approval', async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    if (server.connectors.withdraw(user, row.id, widget)) {
      tellTiles(row);
      changed(user);
      bus.publish(user, { event: 'board', data: {} });
    }
    return c.json({ ok: true });
  });

  /** `:name`, checked. */
  const secretName = (c: Context): string | Response => {
    const name = c.req.param('name') ?? '';
    const problem = secretNameProblem(name);
    return problem ? apiError(c, 400, 'invalid_name', problem.replace(/^A /, 'a ').replace(/\.$/, '')) : name;
  };
  const connectorOffline = (c: Context, row: ConnectorRow) => apiError(c, 409, 'connector_offline', `the connector "${row.name}" is not connected; start it and try again`);

  app.put('/api/connectors/:id/secrets/:name', bodyMax(SECRET_BODY_MAX, SECRET_LIMIT.message, SECRET_LIMIT.tooLarge), async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const name = secretName(c);
    if (typeof name !== 'string') return name;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const check = checkEncryptedCode(raw, SECRET_LIMIT);
    if (!check.ok) return apiError(c, check.status, check.code, check.message);
    if (!server.connectors.publicKey(row.id)) return connectorOffline(c, row);
    const names = server.connectors.secrets(row.id);
    if (!names.some((s) => s.name === name) && names.length >= MAX_SECRETS) return apiError(c, 409, 'too_many_secrets', `a connector keeps at most ${MAX_SECRETS} secrets; delete one first`);
    // Relayed once, kept nowhere: the trigger record holds the name only.
    const trigger = server.connectorTriggers.send(row.id, { type: 'secret-set', name, ...check.code });
    if (!trigger) return connectorOffline(c, row);
    return c.json({ trigger: trigger.id }, 202);
  });

  app.delete('/api/connectors/:id/secrets/:name', async (c) => {
    const user = ownAccount(c);
    if (typeof user !== 'string') return user;
    const row = connectorOf(c, user);
    if (row instanceof Response) return row;
    const name = secretName(c);
    if (typeof name !== 'string') return name;
    const trigger = server.connectorTriggers.send(row.id, { type: 'secret-delete', name });
    if (!trigger) return connectorOffline(c, row);
    return c.json({ trigger: trigger.id }, 202);
  });

  // --- the workspace's side -----------------------------------------------------------------

  app.get('/api/workspace/tile-runs', (c) => c.json({ tiles: server.connectors.tileRuns(c.get('user')) }));

  app.put('/api/workspace/tile-runs/:widget', bodyMax(TILE_RUN_BODY_MAX_BYTES, 'a tile\'s files for a connector have at most 5 MB'), async (c) => {
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    const user = c.get('user');
    const manifest = (await markedTiles(server, user)).get(widget);
    if (!manifest) return apiError(c, 409, 'not_marked', `the published widgets/${widget}/widget.json names no "runsAt": upload the published view first`);
    const release = server.runnerUploads.arrive(user, TILE_RUN_BODY_MAX_BYTES);
    if (!release) {
      c.header('Retry-After', '10');
      return apiError(c, 503, 'busy', 'the hub takes in as many uploads as it can at once; send it again in a moment');
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    } finally {
      release();
    }
    const checked = checkTileRunUpload(widget, raw);
    if (!checked.ok) return apiError(c, checked.code === 'too_large' ? 413 : 400, checked.code, checked.message);
    // Kept in base64 within JSON: what it takes on disk, at most.
    const stored = Math.ceil((checked.bytes * 4) / 3) + 64 * checked.files.length + 64;
    const full = await server.runnerUploads.refusal(user, { kind: 'tile-runs' }, server.connectors.tileRunBytes(user) + stored);
    if (full) return apiError(c, 413, 'workspace_uploads_full', full);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const connector = manifest.runsAt!.connector;
    if (server.connectors.setTileRun(user, widget, connector, checked.files, checked.digest, checked.commit, checked.bytes)) {
      tellTiles(server.connectors.byName(user, connector));
      changed(user);
      bus.publish(user, { event: 'board', data: {} });
    }
    return c.json({ ok: true, digest: checked.digest });
  });

  app.delete('/api/workspace/tile-runs/:widget', (c) => {
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    const user = c.get('user');
    const run = server.connectors.tileRun(user, widget);
    if (run && server.connectors.dropTileRun(user, widget)) {
      tellTiles(server.connectors.byName(user, run.connector));
      changed(user);
    }
    return c.json({ ok: true });
  });

  // --- the connector's side -----------------------------------------------------------------

  /** The connector of the request (auth.ts set it). */
  const self = (c: Context<Env>) => c.get('connector')!;

  app.get('/api/connector/triggers', (c) => {
    // HEAD would hold a connection nobody reads, and keep the connector "online" for good.
    if (c.req.method === 'HEAD') return sseHead();
    const { id } = self(c);
    const tokenHash = c.get('tokenHash') ?? '';
    return sseResponse({
      signal: c.req.raw.signal,
      cut: connectionOf(c),
      open: ctx.openStreams,
      subscribe: (send, close) => {
        const disconnect = server.connectorTriggers.connect(id, { send: (trigger) => send({ event: 'trigger', data: trigger }), close: () => close() });
        // A token replaced, ended by a new password or its connector removed, or its account
        // suspended: the stream ends within TOKEN_CHECK_MS.
        const check = setInterval(() => {
          if (!server.connectors.holds(id, tokenHash)) close();
        }, server.tokenCheckMs);
        check.unref();
        return () => {
          clearInterval(check);
          disconnect();
        };
      },
    });
  });

  app.post('/api/connector/triggers/:id/result', bodyMax(64 * 1024, 'the body may have at most 64 KB'), async (c) => {
    const id = c.req.param('id') ?? '';
    const body = await readBody(c, triggerResultSchema);
    if (body instanceof Response) return body;
    if (!TRIGGER_ID.test(id) || !server.connectorTriggers.answer(self(c).id, id, body.ok, body.message, body.message.length < 2000 ? body.messageSaid : null)) {
      return apiError(c, 404, 'unknown_trigger', 'no trigger with this id is waiting for an answer (it may have timed out)');
    }
    return c.json({ ok: true });
  });

  /** The tiles this connector runs now: the person said yes to their current files. */
  const runsHere = async (c: Context<Env>): Promise<TileStand[]> => [...(await tileStands(server, c.get('user'))).values()].filter((s) => s.state === 'approved' && s.row?.id === self(c).id);

  app.get('/api/connector/tiles', async (c) => {
    const { id } = self(c);
    const tiles = (await runsHere(c)).map((s) => {
      const yes = server.connectors.approval(id, s.widget)!;
      return { widget: s.widget, digest: yes.digest, reaches: yes.reaches };
    });
    return c.json({ tiles });
  });

  app.get('/api/connector/tiles/:widget/files', async (c) => {
    const widget = c.req.param('widget') ?? '';
    const digest = c.req.query('digest') ?? '';
    const stand = (await runsHere(c)).find((s) => s.widget === widget);
    const yes = stand ? server.connectors.approval(self(c).id, widget) : null;
    if (!yes || yes.digest !== digest) return apiError(c, 404, 'unknown_files', 'this connector runs no such files: ask GET /api/connector/tiles again');
    const files = server.connectors.readFiles(c.get('user'), digest);
    if (!files) return apiError(c, 404, 'unknown_files', 'this connector runs no such files: ask GET /api/connector/tiles again');
    return c.json({ widget, digest, files: files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') })) });
  });

  app.put('/api/connector/secrets', bodyMax(64 * 1024, 'the report may have at most 64 KB'), async (c) => {
    const body = await readBody(c, reportSchema);
    if (body instanceof Response) return body;
    // Its secrets are nothing of the notices.
    if (server.connectors.report(self(c).id, body.secrets, body.publicKey)) bus.publish(c.get('user'), { event: 'connectors', data: {} });
    return c.json({ ok: true });
  });

  app.get('/api/connector/refresh-status', async (c) => {
    const here = new Set((await runsHere(c)).map((s) => s.widget));
    const all = server.records.refreshStatus(c.get('user'));
    return c.json({ widgets: Object.fromEntries(Object.entries(all).filter(([name]) => here.has(name))), timezone: server.routines.timezone(c.get('user')), language: server.accounts.language(c.get('user')) ?? 'en' });
  });

  app.put('/api/connector/refresh-status', bodyMax(1024 * 1024, 'the report may have at most 1 MB'), async (c) => {
    if (!refreshReports.take(self(c).id)) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(refreshReports.retryAfterMs(self(c).id) / 1000))));
      return apiError(c, 429, 'too_many_requests', 'too many refresh status reports from this connector; try again in a moment');
    }
    const body = await readBody(c, refreshStatusSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const here = new Set((await runsHere(c)).map((s) => s.widget));
    const statuses = refreshStatuses(body.widgets, (name) => here.has(name));
    const before = server.records.refreshStatus(user);
    const updated = server.records.mergeRefreshStatus(user, statuses);
    if (Object.keys(updated).length > 0) bus.publish(user, { event: 'refresh', data: { widgets: updated } });
    await forgetLinesOfFailedRefreshes(ctx, user, updated);
    // Only a tile whose refresh turns into a problem, or out of one, changes the notices.
    if (refreshProblemsChanged(before, updated)) noticesChanged(bus, user);
    // The account's time zone, in which the refresh windows are, and its language (BOARD_LANGUAGE).
    return c.json({ ok: true, timezone: server.routines.timezone(user), language: server.accounts.language(user) ?? 'en' });
  });
}
