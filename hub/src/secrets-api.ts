// Secrets. The value of a secret never reaches the
// hub in a form it can read: the page encrypts it for the runner's key, and the hub checks the size
// and shape of what arrives, writes it once to the runner's trigger stream and keeps nothing of it.
// What the hub keeps is the runner's report, names and times only (secret-reports.ts).
//
//   PUT    /api/workspace/secrets    the runner's report (workspace token only)
//   GET    /api/workspace/secrets    names and wanted names (workspace token, a builder's run token)
//   GET    /api/secrets              the list for the page (session)
//   PUT    /api/secrets/:name        sets a value (session): the `secret-set` trigger
//   DELETE /api/secrets/:name        deletes one (session): the `secret-delete` trigger
//
// Only a session sets or deletes a secret (auth.ts: these paths are a session's, and a run token's
// list does not name them), so nothing an agent runs can plant a value or remove one. A workspace
// that does not run with separate users gets no secrets at all. No answer, log line or event here
// carries any part of a value or of the encrypted bytes: the error messages are fixed.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Records } from './account-records.ts';
import { checkEncryptedCode, publicKeySchema, type CodeLimit } from './agents-api.ts';
import { authEnded, type Env } from './auth.ts';
import { isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import { secretNames } from './secret-reports.ts';
import {
  isSecretName,
  MAX_SECRETS,
  SECRET_VALUE_MAX_BYTES,
  secretNameProblem,
  type SecretsResponse,
  type WantedSecret,
  type WorkspaceSecretsResponse,
} from './shared/types.ts';
import type { WorkspaceSnapshot } from './workspace.ts';

/** The encrypted value of a secret has at most 8 KB plus the 16-byte tag. */
export const SECRET_CIPHERTEXT_MAX_BYTES = SECRET_VALUE_MAX_BYTES + 16;

export const SECRET_LIMIT: CodeLimit = {
  maxBytes: SECRET_CIPHERTEXT_MAX_BYTES,
  tooLarge: 'secret_too_large',
  invalid: 'invalid_secret',
  message: `a secret's value may have at most ${SECRET_VALUE_MAX_BYTES / 1024} KB`,
};

/** The whole request: the value in base64url, the page's key and the iv. */
export const SECRET_BODY_MAX = 16 * 1024;

const isoTime = z.iso.datetime({ offset: true, error: 'updatedAt must be an ISO 8601 date and time with a time zone' });

/**
 * The runner's report: names and times, its key, and whether it runs with separate users. Strict at
 * every level, so that nothing else (a value, by mistake) can ever be kept.
 */
export const reportSchema = z.strictObject(
  {
    secrets: z
      .array(
        z.strictObject(
          {
            name: z.string({ error: 'name must be a secret name' }).refine(isSecretName, { error: 'name must be a secret name: 2 to 64 capital letters, digits and underscores, starting with a letter, and not one of the reserved names' }),
            updatedAt: isoTime,
          },
          { error: 'each secret is { "name", "updatedAt" } and nothing else' },
        ),
        { error: 'secrets must be a list of { "name", "updatedAt" }' },
      )
      .max(MAX_SECRETS, { error: `at most ${MAX_SECRETS} secrets` })
      .refine((list) => new Set(list.map((s) => s.name)).size === list.length, { error: 'each name at most once' }),
    publicKey: publicKeySchema,
    protected: z.boolean({ error: 'protected must be true or false' }).optional(),
  },
  { error: 'expected { "secrets": [{ "name", "updatedAt" }], "publicKey", "protected" } and nothing else' },
);

/**
 * The secrets the draft's widgets declare, each with the widgets that declare it, by name: those of
 * the widgets that run in the workspace, or with `connector` those of the widgets that run there.
 */
export function declaredSecrets(draft: WorkspaceSnapshot, connector: string | null = null): Map<string, string[]> {
  const usedBy = new Map<string, string[]>();
  for (const widget of Object.keys(draft.widgets).sort()) {
    const manifest = draft.widgets[widget]?.manifest;
    if ((manifest?.runsAt?.connector ?? null) !== connector) continue;
    for (const name of [...(manifest?.refresh?.secrets ?? []), ...(manifest?.connect?.secrets ?? [])]) {
      const widgets = usedBy.get(name) ?? [];
      if (!widgets.includes(widget)) widgets.push(widget);
      usedBy.set(name, widgets);
    }
  }
  return usedBy;
}

export function wantedOf(declared: Map<string, string[]>, set: ReadonlySet<string>): WantedSecret[] {
  return [...declared]
    .filter(([name]) => !set.has(name))
    .map(([name, widgets]) => ({ name, widgets }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Whether the user's workspace may be given secrets now, and the 409 when not. Also the rule for a
 * connect script (connect-api.ts), which exists to store secrets.
 */
export function secretsRefusal(c: Context, server: ServerParts, own: Records): Response | null {
  const state = server.secretReports.state(own);
  if (state.available) return null;
  if (state.reason === 'not_reported' && !server.triggers.isOnline(own.account)) return workspaceOffline(c);
  return apiError(
    c,
    409,
    'workspace_not_protected',
    'your workspace does not run with separate users yet, so it cannot keep secrets; it needs an update by your administrator first',
  );
}

export function registerSecretRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { bus, boards } = ctx;

  /**
   * `:name`, checked; the 400 says what a name may be. It repeats the name only when it has the
   * shape of one (a reserved name), never anything else sent in the path.
   */
  const nameParam = (c: Context<Env>): string | Response => {
    const name = c.req.param('name') ?? '';
    const problem = secretNameProblem(name);
    if (problem) return apiError(c, 400, 'invalid_name', problem.replace(/^A /, 'a ').replace(/\.$/, ''));
    return name;
  };

  // --- the runner's side -------------------------------------------------------------------

  app.put(
    '/api/workspace/secrets',
    bodyMax(64 * 1024, 'the report may have at most 64 KB'),
    async (c) => {
      const body = await readBody(c, reportSchema);
      if (body instanceof Response) return body;
      const user = c.get('user');
      const stored = body.protected === true;
      const own = await server.accountRecords.of(user);
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      const separateBefore = isProtected(server, own);
      if (server.secretReports.report(own, body.secrets, body.publicKey, stored)) {
        bus.publish(user, { event: 'secrets', data: {} });
      }
      // Whether the workspace runs with separate users is part of GET /api/agents (`separateUsers`):
      // a report that changes it, either way, renews what the page shows there,
      // in an agents panel that is open too. The page follows `agents` for everything of that answer.
      if (server.secretReports.untold(own, separateBefore)) bus.publish(user, { event: 'agents', data: {} });
      // `stored` false: the workspace does not run with separate users, and nothing was kept.
      await own.saved();
      return c.json({ ok: true, stored });
    },
  );

  // The builder learns what exists and what its widgets still want; never a value.
  app.get('/api/workspace/secrets', async (c) => {
    const user = c.get('user');
    const state = server.secretReports.state(await server.accountRecords.of(user));
    const names = state.available ? state.secrets.map((s) => s.name) : [];
    const draft = await boards.load(user, 'draft');
    const declared = declaredSecrets(draft);
    const body: WorkspaceSecretsResponse = {
      available: state.available,
      secrets: names.map((name) => ({ name })),
      wanted: wantedOf(declared, new Set(names)),
      connectors: server.connectors.list(user).map((connector) => {
        const held = server.connectors.secrets(connector.id).map((s) => s.name);
        return { name: connector.name, secrets: held.map((name) => ({ name })), wanted: wantedOf(declaredSecrets(draft, connector.name), new Set(held)) };
      }),
    };
    return c.json(body);
  });

  // --- the user's side ---------------------------------------------------------------------

  app.get('/api/secrets', async (c) => {
    const user = c.get('user');
    const state = server.secretReports.state(await server.accountRecords.of(user));
    const declared = declaredSecrets(await boards.load(user, 'draft'));
    const workspace = workspaceStatus(server, user);
    const body: SecretsResponse = state.available
      ? {
          available: true,
          reason: null,
          secrets: state.secrets.map(({ name, updatedAt }) => ({ name, updatedAt, usedBy: declared.get(name) ?? [] })),
          wanted: wantedOf(declared, new Set(state.secrets.map((s) => s.name))),
          // The key of the runner that is connected now, and no other.
          publicKey: workspace.online ? state.publicKey : null,
          workspace,
        }
      : { available: false, reason: state.reason, secrets: [], wanted: wantedOf(declared, new Set()), publicKey: null, workspace };
    return c.json(body);
  });

  app.put(
    '/api/secrets/:name',
    bodyMax(SECRET_BODY_MAX, SECRET_LIMIT.message, SECRET_LIMIT.tooLarge),
    async (c) => {
      const name = nameParam(c);
      if (typeof name !== 'string') return name;
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const check = checkEncryptedCode(raw, SECRET_LIMIT);
      if (!check.ok) return apiError(c, check.status, check.code, check.message);
      const user = c.get('user');
      // A sleeping workspace is woken, and the value waits for it.
      await server.sleep.awake(user, 'secret');
      const own = await server.accountRecords.of(user);
      const refusal = secretsRefusal(c, server, own);
      if (refusal) return refusal;
      const names = secretNames(own) ?? [];
      if (!names.some((s) => s.name === name) && names.length >= MAX_SECRETS) {
        return apiError(c, 409, 'too_many_secrets', `your workspace keeps at most ${MAX_SECRETS} secrets; delete one first`);
      }
      // Relayed once, kept nowhere: the trigger record holds the name only (triggers.ts).
      const trigger = server.triggers.send(user, { type: 'secret-set', name, ...check.code });
      if (!trigger) return workspaceOffline(c);
      return c.json({ trigger: trigger.id }, 202);
    },
  );

  app.delete('/api/secrets/:name', async (c) => {
    const name = nameParam(c);
    if (typeof name !== 'string') return name;
    const user = c.get('user');
    await server.sleep.awake(user, 'secret');
    const refusal = secretsRefusal(c, server, await server.accountRecords.of(user));
    if (refusal) return refusal;
    const trigger = server.triggers.send(user, { type: 'secret-delete', name });
    if (!trigger) return workspaceOffline(c);
    return c.json({ trigger: trigger.id }, 202);
  });
}
