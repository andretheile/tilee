// The background picture, server mode only: uploaded, removed and listed with a session (auth.ts gives
// these paths no token). The bytes are checked by assets.ts; the picture is served from the widget
// origin only (widget-server.ts), at an address only the owner's shell gets.

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { BACKGROUND_MAX_BYTES, checkImage } from './assets.ts';
import { AccountGone } from './account-stands.ts';
import { authEnded, type Env } from './auth.ts';
import { assetUrl, type HubContext, type ServerParts } from './context.ts';
import { apiError } from './http.ts';
import type { AssetsResponse } from './shared/types.ts';

export function registerAssetRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const changed = (user: string) => ctx.bus.publish(user, { event: 'assets', data: {} });

  app.get('/api/assets', async (c) => {
    const user = c.get('user');
    const info = await server.assets.info(user, 'background');
    const body: AssetsResponse = {
      background: info ? { url: assetUrl(server, ctx.config, user, 'background', info.version), updatedAt: info.updatedAt, bytes: info.bytes } : null,
    };
    return c.json(body);
  });

  app.put(
    '/api/assets/background',
    bodyLimit({
      maxSize: BACKGROUND_MAX_BYTES,
      onError: (c) => apiError(c, 413, 'image_too_large', `the picture may have at most ${BACKGROUND_MAX_BYTES / 1024 / 1024} MB`),
    }),
    async (c) => {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) return apiError(c, 400, 'invalid_image', 'send the picture as the body');
      // By its own bytes only; the name and the declared type say nothing.
      const check = checkImage(bytes);
      if (!check.ok) return apiError(c, check.code === 'unsupported_image' ? 415 : check.code === 'image_too_large' ? 413 : 400, check.code, check.message);
      const user = c.get('user');
      // The body took its time; the session may have ended meanwhile, or its account been deleted (the
      // store checks that too).
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      let info;
      try {
        info = await server.assets.put(user, 'background', bytes, check.type);
      } catch (error) {
        if (error instanceof AccountGone) return authEnded(ctx, c);
        throw error;
      }
      changed(user);
      return c.json({ updatedAt: info.updatedAt });
    },
  );

  app.delete('/api/assets/background', async (c) => {
    const user = c.get('user');
    if (await server.assets.remove(user, 'background')) changed(user);
    return c.json({ ok: true });
  });
}
