// Files attached to a chat message, on the hub's paths.
//
//   GET    /api/chat/uploads              session: whether files can be attached now, and the limits
//   POST   /api/chat/uploads              session: the body is the file; its name, percent-encoded
//                                         UTF-8, in X-Upload-Name, its type in Content-Type.
//                                         201 { id, name, size, type }; 409 not_protected,
//                                         no_file_space, over_allowance, workspace_offline,
//                                         uploads_full; 413 too_large; 400 invalid_name
//   GET    /api/workspace/uploads/:id     the user's own workspace token: the file, with its name
//                                         (X-Upload-Name, percent-encoded) and type (X-Upload-Type)
//   DELETE /api/workspace/uploads/:id     the same: the runner has it, and the hub's copy goes
//
// Who: auth.ts lets only a session reach /api/chat/* (a workspace token and a run token get 403
// token_not_allowed) and only a workspace token /api/workspace/uploads/* (no run token's list names
// it); every lookup is keyed by the request's own user. A file is never served to a browser again.
// Nothing of a file or its name goes into a log.

import type { Context, Hono } from 'hono';
import type { Env } from './auth.ts';
import { isProtected, type HubContext, type ServerParts } from './context.ts';
import { apiError } from './http.ts';
import type { UploadResponse, UploadsResponse } from './shared/types.ts';
import { cleanUploadName, cleanUploadType, UPLOAD_MAX_BYTES, UPLOADS_PER_MESSAGE, UPLOADS_WAITING_MAX_BYTES } from './uploads.ts';

/** Why files cannot be attached now, or null. */
export function uploadRefusal(server: ServerParts, user: string): UploadsResponse['reason'] {
  if (!isProtected(server, user)) return 'not_protected';
  const usage = server.usage.get(user);
  if (!usage) return 'no_file_space';
  if (usage.over) return 'over_allowance';
  // A workspace that sleeps is woken for what is sent with the file; the file waits at the hub meanwhile.
  if (!server.triggers.isOnline(user) && !server.sleep.sleeps(user)) return 'workspace_offline';
  return null;
}

/** The answer for a refusal, with a sentence the page can show. */
export function refuseUpload(c: Context, reason: NonNullable<UploadsResponse['reason']>): Response {
  switch (reason) {
    case 'not_protected':
      return apiError(c, 409, 'not_protected', 'files can be attached once your workspace runs with separate users; it needs an update by your administrator first');
    case 'no_file_space':
      return apiError(c, 409, 'no_file_space', 'your workspace has no file space yet, so files cannot be attached; its runner needs an update');
    case 'over_allowance':
      return apiError(c, 409, 'over_allowance', 'your workspace is over its allowance for files and the database; make room before you attach files');
    case 'workspace_offline':
      return apiError(c, 409, 'workspace_offline', 'your workspace is offline; files can be attached once it is running again');
  }
}

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

export function registerUploadRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { uploads } = server;

  app.get('/api/chat/uploads', (c) => {
    const user = c.get('user');
    const reason = uploadRefusal(server, user);
    const body: UploadsResponse = {
      available: reason === null,
      reason,
      maxFileBytes: UPLOAD_MAX_BYTES,
      maxFiles: UPLOADS_PER_MESSAGE,
      waitingBytes: uploads.waitingBytes(user),
      maxWaitingBytes: UPLOADS_WAITING_MAX_BYTES,
    };
    return c.json(body);
  });

  app.post('/api/chat/uploads', async (c) => {
    const user = c.get('user');
    const reason = uploadRefusal(server, user);
    if (reason) return refuseUpload(c, reason);
    // An upload wakes a sleeping workspace; the message that carries it waits for the runner.
    server.sleep.wakeIfAsleep(user, 'upload');
    const name = cleanUploadName(c.req.header('x-upload-name'));
    if (!name) return apiError(c, 400, 'invalid_name', 'send the file\'s name, percent-encoded, in X-Upload-Name (at most 255 characters)');
    const type = cleanUploadType(c.req.header('content-type'));
    const length = c.req.header('content-length');
    const declared = length !== undefined && /^\d+$/.test(length) ? Number(length) : null;
    const received = await uploads.receive(user, name, type, c.req.raw.body, declared);
    if (received.ok) return c.json(received.upload satisfies UploadResponse, 201);
    switch (received.reason) {
      case 'too_large':
        return apiError(c, 413, 'too_large', `a file may have at most ${mb(UPLOAD_MAX_BYTES)}`);
      case 'uploads_full':
        return apiError(c, 409, 'uploads_full', `at most ${mb(UPLOADS_WAITING_MAX_BYTES)} of files may wait for your workspace at a time; send what is attached first, or remove some`);
      case 'aborted':
        return apiError(c, 400, 'upload_incomplete', 'the file did not arrive whole; attach it again');
    }
  });

  // --- the runner's side --------------------------------------------------------------------

  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', 'only the workspace runner fetches the files attached to a message');
  const unknown = (c: Context) => apiError(c, 404, 'unknown_upload', 'there is no such file waiting for this workspace');

  app.get('/api/workspace/uploads/:id', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    const opened = uploads.open(c.get('user'), c.req.param('id') ?? '');
    if (!opened) return unknown(c);
    const { info, stream } = opened;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream.on('data', (chunk) => controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk)));
        stream.on('end', () => controller.close());
        stream.on('error', (error) => controller.error(error));
      },
      cancel() {
        stream.destroy();
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(info.size),
        'Content-Disposition': 'attachment',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Upload-Name': encodeURIComponent(info.name),
        'X-Upload-Type': info.type,
      },
    });
  });

  app.delete('/api/workspace/uploads/:id', (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    return uploads.delete(c.get('user'), c.req.param('id') ?? '') ? c.json({ ok: true }) : unknown(c);
  });
}
