// The runner's upload of a workspace's sites, on paths of their own
// beside the snapshot, as a library entry's prepared copy has: the draft and the latest commit, each
// site whole or not at all. Only the workspace token reaches them.
//
//   GET    /api/workspace/sites               { "draft": { "<name>": "<hash>" }, "published": { … } }
//   PUT    /api/workspace/sites/:view/:name   the site's files (sites.ts says the body's form)
//   DELETE /api/workspace/sites/:view/:name   the folder is gone, or no longer a site
//
// A site that breaks the rules of a site (site-rules.ts) is refused whole with the reason; the
// runner checks the same before it sends and says why with the draft's problems, as for a snapshot.
// An account's sites are taken at most 30 times an hour in all: every `PUT` counts, counted before
// its body is read, and one beyond is 429 `too_many_uploads` with `Retry-After`.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError } from './http.ts';
import { pageChanged } from './shares.ts';
import { BOARD_VIEWS, type BoardView } from './shared/types.ts';
import { SITE_UPLOADS_PER_HOUR } from './site-server.ts';
import { SITE_MAX_BYTES, SITE_NAME_PATTERN, SITES_MAX } from '@tilee/rules/sites';
import { parseSiteUpload, SITE_HEADER_MAX_BYTES } from './sites.ts';
import { RUNNER_ARRIVING_RETRY_MS } from './runner-uploads.ts';

/** The body of an upload: at most 16 MB of files and the line that names them. */
const SITE_BODY_MAX_BYTES = SITE_MAX_BYTES + SITE_HEADER_MAX_BYTES + 1;

export function registerSiteRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const store = server.sites.store;

  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', "this path is the runner's own upload, with the workspace token");
  const target = (c: Context<Env>): { view: BoardView; name: string } | Response => {
    const view = c.req.param('view') as BoardView;
    const name = c.req.param('name') ?? '';
    if (!BOARD_VIEWS.includes(view)) return apiError(c, 404, 'unknown_view', 'the view is "draft" or "published"');
    if (!SITE_NAME_PATTERN.test(name)) return apiError(c, 400, 'invalid_site_name', 'a site name is lowercase letters, digits and hyphens, at most 40 characters');
    return { view, name };
  };
  /** The tiles of this view show the site's new state; a published one changes what its page shows. */
  const changed = (user: string, view: BoardView): void => {
    ctx.bus.publish(user, { event: 'board', data: { view } });
    if (view === 'published') pageChanged(ctx, user);
  };

  app.get('/api/workspace/sites', async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    return c.json(await store.list(c.get('user')));
  });

  app.put(
    '/api/workspace/sites/:view/:name',
    bodyLimit({ maxSize: SITE_BODY_MAX_BYTES, onError: (c) => apiError(c, 413, 'site_too_large', 'a site has at most 16 MB') }),
    async (c) => {
      const refused = runnerOnly(c);
      if (refused) return refused;
      const where = target(c);
      if (where instanceof Response) return where;
      const user = c.get('user');
      // Before the body is read: a refused upload costs the hub nothing more.
      if (!server.sites.uploads.take(user)) {
        const seconds = Math.max(1, Math.ceil(server.sites.uploads.retryAfterMs(user) / 1000));
        c.header('Retry-After', String(seconds));
        return apiError(c, 429, 'too_many_uploads', `an account's sites are taken at most ${SITE_UPLOADS_PER_HOUR} times an hour; try again in ${Math.ceil(seconds / 60)} minutes`);
      }
      // At most 2 of the account's uploads on their way at once, within
      // the hub's room for them; and what the account's uploads keep, within UPLOADS_LIMIT_MB.
      const declared = Number(c.req.header('content-length'));
      const release = server.runnerUploads.arrive(user, Number.isInteger(declared) && declared >= 0 ? Math.min(declared, SITE_BODY_MAX_BYTES) : SITE_BODY_MAX_BYTES);
      if (!release) {
        c.header('Retry-After', String(Math.ceil(RUNNER_ARRIVING_RETRY_MS / 1000)));
        return apiError(c, 503, 'busy', 'the hub takes in as many uploads as it can at once; send it again in a moment');
      }
      let parsed: ReturnType<typeof parseSiteUpload>;
      try {
        parsed = parseSiteUpload(new Uint8Array(await c.req.arrayBuffer()));
      } finally {
        release();
      }
      if (!parsed.ok) return apiError(c, parsed.status, parsed.code, parsed.message);
      const bytes = parsed.upload.files.reduce((sum, f) => sum + f.bytes.byteLength, 0) + Buffer.byteLength(parsed.upload.manifestText);
      const full = await server.runnerUploads.refusal(user, { kind: 'site', view: where.view, name: where.name }, bytes);
      if (full) return apiError(c, 413, 'workspace_uploads_full', full);
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      const stored = await store.put(user, where.view, where.name, parsed.upload, parsed.manifest);
      if (stored === 'too_many') return apiError(c, 409, 'too_many_sites', `an account has at most ${SITES_MAX} sites`);
      changed(user, where.view);
      return c.json({ ok: true, version: stored.version });
    },
  );

  app.delete('/api/workspace/sites/:view/:name', async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const where = target(c);
    if (where instanceof Response) return where;
    const user = c.get('user');
    if (await store.delete(user, where.view, where.name)) changed(user, where.view);
    return c.json({ ok: true });
  });
}
