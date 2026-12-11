// Connecting a service, the routes; the flow is in connects.ts.
//
//   POST /api/widgets/:widget/connect          the user starts a widget's connect script (session)
//   GET  /api/connects                          the connection in progress, for a reloaded page (session)
//   POST /api/connects/:connect/code            the pasted value, encrypted for the runner (session)
//   POST /api/connects/:connect/cancel          stops it (session)
//   POST /api/workspace/connects/:connect/steps the runner's steps (workspace token only)
//
// Only a session starts a connect script (auth.ts: a workspace token and a run token are refused
// on these paths), so it runs when the user presses the button and never in a run. It exists to
// store secrets, so it follows their rule too: no connect script for a workspace that cannot keep
// secrets (secretsRefusal).

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { checkEncryptedCode, ENCRYPTED_CODE_MAX_BYTES, publicKeySchema } from './agents-api.ts';
import type { Env } from './auth.ts';
import { CONNECT_ID_PATTERN, CONNECT_URL_MAX } from './connects.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody } from './http.ts';
import { secretsRefusal } from './secrets-api.ts';
import { saidOf, WIDGET_NAME_PATTERN, type ConnectStep, type ConnectsResponse } from './shared/types.ts';

const NOTE_MAX = 300;
const LABEL_MAX = 120;
const DONE_MESSAGE_MAX = 500;
const CODE_BODY_MAX = 4096;

/** One line of text for the page: control characters become spaces, cut to `max`; empty is null. */
const line = (max: number) =>
  z
    .string()
    .nullable()
    .optional()
    .transform((text) => {
      const clean = [...(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');
      return clean || null;
    });

const connectStepSchema = z.discriminatedUnion(
  'step',
  [
    // The link is checked in connects.ts, so that a bad one also ends the connection.
    z.object({ step: z.literal('link'), url: z.string({ error: 'url is required' }).max(CONNECT_URL_MAX, { error: `url may have at most ${CONNECT_URL_MAX} characters` }), note: line(NOTE_MAX) }),
    z.object({ step: z.literal('need-code'), publicKey: publicKeySchema, label: line(LABEL_MAX) }),
    z.object({
      step: z.literal('done'),
      ok: z.boolean({ error: 'ok must be true or false' }),
      message: z
        .string()
        .optional()
        .transform((m) => [...(m ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, DONE_MESSAGE_MAX).join('')),
      // The message's code; one that is not a code is left out.
      messageSaid: z.unknown().optional().transform((v) => saidOf(v)),
    }),
  ],
  { error: 'step must be "link", "need-code" or "done"' },
);

export function registerConnectRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { boards } = ctx;

  const offline = (c: Context) => apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');
  const unknownConnect = (c: Context) => apiError(c, 404, 'unknown_connect', 'there is no such connection');
  const connectEnded = (c: Context) => apiError(c, 409, 'connect_ended', 'this connection has ended');
  const connectParam = (c: Context<Env>): string => {
    const id = c.req.param('connect') ?? '';
    return CONNECT_ID_PATTERN.test(id) ? id : '';
  };

  app.post('/api/widgets/:widget/connect', async (c) => {
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    }
    const user = c.get('user');
    // The runner reads the script from the working folder, which is what the draft shows.
    const manifest = (await boards.load(user, 'draft')).widgets[widget]?.manifest;
    if (!manifest) return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
    if (!manifest.connect) return apiError(c, 409, 'no_connect_script', `widgets/${widget}/widget.json has no connect script`);
    // A sleeping workspace is woken, and the connection waits for it.
    await server.sleep.awake(user, 'connect');
    const refusal = secretsRefusal(c, server, user);
    if (refusal) return refusal;
    const result = server.connects.start(user, widget);
    if (result.ok) return c.json({ connect: result.connect }, 202);
    switch (result.reason) {
      case 'offline':
        return offline(c);
      case 'in_progress':
        return apiError(c, 409, 'connect_in_progress', 'a connection is already running; finish or cancel it first');
      case 'limited':
        return apiError(c, 429, 'too_many_connects', 'too many connections started; try again in 10 minutes');
    }
  });

  app.get('/api/connects', (c) => c.json({ connect: server.connects.current(c.get('user')) } satisfies ConnectsResponse));

  app.post(
    '/api/connects/:connect/code',
    bodyLimit({ maxSize: CODE_BODY_MAX, onError: (c) => apiError(c, 413, 'code_too_large', `the encrypted text may have at most ${ENCRYPTED_CODE_MAX_BYTES} bytes`) }),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const check = checkEncryptedCode(raw);
      if (!check.ok) return apiError(c, check.status, check.code, check.message);
      const id = connectParam(c);
      const result = id ? server.connects.sendCode(c.get('user'), id, check.code) : ({ ok: false, reason: 'unknown' } as const);
      if (result.ok) return c.json({ trigger: result.trigger }, 202);
      switch (result.reason) {
        case 'unknown':
          return unknownConnect(c);
        case 'ended':
          return connectEnded(c);
        case 'not_waiting':
          return apiError(c, 409, 'not_waiting_for_code', 'this connection is not waiting for anything to be pasted right now');
        case 'offline':
          return offline(c);
      }
    },
  );

  app.post('/api/connects/:connect/cancel', (c) => {
    const id = connectParam(c);
    const result = id ? server.connects.cancel(c.get('user'), id) : ({ ok: false, reason: 'unknown' } as const);
    if (result.ok) return c.json({ trigger: result.trigger }, 202);
    // Cancelling one that already ended is fine; one that is not the user's does not exist.
    return result.reason === 'ended' ? c.json({ ok: true }) : unknownConnect(c);
  });

  app.post(
    '/api/workspace/connects/:connect/steps',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'a step may have at most 16 KB') }),
    async (c) => {
      const body = await readBody(c, connectStepSchema, 'invalid_step');
      if (body instanceof Response) return body;
      const id = connectParam(c);
      const result = id ? server.connects.step(c.get('user'), id, body as ConnectStep) : 'unknown';
      if (result === 'unknown') return unknownConnect(c);
      if (result === 'ended') return connectEnded(c);
      if (result === 'link_not_allowed') {
        return apiError(c, 403, 'link_not_allowed', 'a connect link must be an https address without a user name or password; the connection has ended');
      }
      return c.json({ ok: true });
    },
  );
}
