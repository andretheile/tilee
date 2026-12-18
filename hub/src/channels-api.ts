// Settings, Messages outside the board, and bin/board tell.
//
//   GET    /api/channels                  session: what the account switched on, per channel the server has
//   POST   /api/channels/telegram/pairing session: a new code, shown in this answer once (201); 404 without a bot
//   PATCH  /api/channels/telegram         session: { "assistant": bool }; 409 not_paired
//   DELETE /api/channels/telegram         session: unpair; the chat's number is forgotten
//   PATCH  /api/channels/mail             session: { "on"?: bool, "assistant"?: bool }; 404 without mail, 409 no_address
//   POST   /api/channels/device           session: { "endpoint", "keys": { "p256dh", "auth" } }, the browser's push
//                                         subscription on this device: 201 { device, channels }; 400
//                                         not_push_service (an address the hub does not post to) or
//                                         bad_keys, 409 too_many_devices. The label comes from the request's
//                                         User-Agent; the endpoint and keys never come back.
//   PATCH  /api/channels/device           session: { "assistant"?: bool, "waits"?: bool }; 409 no_device
//   DELETE /api/channels/device/:id       session: the device takes nothing more; 404 unknown_device
//   The device routes exist only while the server has notifications on devices on (devicePushOn).
//   POST   /api/workspace/runs/:run/tell  an assistant's run token, its own run: { "text" } to the channels the
//                                         person switched on for it; 200 { told }, 409 no_channel, 429 tell_limit
//
// Who: /api/channels/* is a session's alone (auth.ts, accessFor: neither a workspace token nor a run token
// reaches it), so a code is shown to a signed-in person only and nothing a workspace runs can pair, unpair
// or switch a channel on. The tell path is in runTokenMay for an assistant's run only; the route refuses
// anything else again, and the runner's socket passes it for an assistant's or a routine's run alone.

import type { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { deviceLabel } from './devices.ts';
import { ENDPOINT_MAX } from './web-push.ts';
import { CHANNEL_LIMITS, TELL_FILES_MAX, type ChannelsResponse, type DeviceAllowedResponse, type TelegramPairingResponse, type TellResponse } from './shared/types.ts';

const telegramSchema = z.object({ assistant: z.boolean({ error: 'assistant must be true or false' }) }).strict();
const mailSchema = z.object({ on: z.boolean({ error: 'on must be true or false' }).optional(), assistant: z.boolean({ error: 'assistant must be true or false' }).optional() }).strict();
const deviceSchema = z
  .object({
    endpoint: z.string({ error: 'endpoint is required' }).min(1).max(ENDPOINT_MAX, { error: `endpoint may have at most ${ENDPOINT_MAX} characters` }),
    keys: z.object({ p256dh: z.string({ error: 'keys.p256dh is required' }).max(200), auth: z.string({ error: 'keys.auth is required' }).max(100) }).strict(),
  })
  .strict();
const deviceSwitchSchema = z
  .object({ assistant: z.boolean({ error: 'assistant must be true or false' }).optional(), waits: z.boolean({ error: 'waits must be true or false' }).optional() })
  .strict();
const FILE_REF = /^file:([0-9a-f]{24})$/;
const tellSchema = z
  .object({
    text: z
      .string({ error: 'text is required' })
      .trim()
      .min(1, { error: 'text must not be empty' })
      .refine((s) => [...s].length <= CHANNEL_LIMITS.tellTextMax, { error: `text may have at most ${CHANNEL_LIMITS.tellTextMax} characters` }),
    // Up to 4 file:<id> references owned by the account.
    files: z
      .array(z.string().regex(FILE_REF, { error: 'each file must be a file:<id> reference from bin/board file give' }))
      .max(TELL_FILES_MAX, { error: `at most ${TELL_FILES_MAX} files per tell` })
      .optional(),
  })
  .strict();

export function registerChannelRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { channels } = server;

  app.get('/api/channels', (c) => c.json(channels.state(c.get('user')) satisfies ChannelsResponse));

  app.post('/api/channels/telegram/pairing', (c) => {
    const made = channels.pair(c.get('user'));
    if (!made) return apiError(c, 404, 'channel_not_set_up', 'this server has no Telegram bot; its administrator sets one up');
    return c.json(made satisfies TelegramPairingResponse, 201);
  });

  app.patch('/api/channels/telegram', bodyMax(1024), async (c) => {
    const body = await readBody(c, telegramSchema);
    if (body instanceof Response) return body;
    if (!channels.telegramSetUp) return apiError(c, 404, 'channel_not_set_up', 'this server has no Telegram bot');
    if (!channels.setTelegram(c.get('user'), body.assistant)) return apiError(c, 409, 'not_paired', 'pair a chat with the bot first');
    return c.json(channels.state(c.get('user')) satisfies ChannelsResponse);
  });

  app.delete('/api/channels/telegram', (c) => {
    if (!channels.telegramSetUp) return apiError(c, 404, 'channel_not_set_up', 'this server has no Telegram bot');
    channels.unpair(c.get('user'));
    return c.json(channels.state(c.get('user')) satisfies ChannelsResponse);
  });

  app.patch('/api/channels/mail', bodyMax(1024), async (c) => {
    const body = await readBody(c, mailSchema);
    if (body instanceof Response) return body;
    const result = channels.setMail(c.get('user'), body);
    if (result === 'no_mail') return apiError(c, 404, 'channel_not_set_up', 'this server sends no mail');
    if (result === 'no_address') return apiError(c, 409, 'no_address', 'confirm an e-mail address for your account first, in Settings, E-mail address');
    return c.json(channels.state(c.get('user')) satisfies ChannelsResponse);
  });

  const devices = server.devices;
  if (devices) {
    app.post('/api/channels/device', bodyMax(4096), async (c) => {
      const body = await readBody(c, deviceSchema);
      if (body instanceof Response) return body;
      const user = c.get('user');
      const allowed = devices.allow(user, body.endpoint, body.keys, deviceLabel(c.req.header('user-agent')));
      if (!allowed.ok) {
        if (allowed.code === 'too_many') return apiError(c, 409, 'too_many_devices', `at most ${channels.state(user).device?.max ?? 10} devices; remove one first`);
        return apiError(c, 400, allowed.code, allowed.detail);
      }
      return c.json({ device: allowed.device, channels: channels.state(user) } satisfies DeviceAllowedResponse, 201);
    });

    app.patch('/api/channels/device', bodyMax(1024), async (c) => {
      const body = await readBody(c, deviceSwitchSchema);
      if (body instanceof Response) return body;
      if (!channels.setDevice(c.get('user'), body)) return apiError(c, 409, 'no_device', 'allow notifications on a device first');
      return c.json(channels.state(c.get('user')) satisfies ChannelsResponse);
    });

    app.delete('/api/channels/device/:id', (c) => {
      if (!devices.remove(c.get('user'), c.req.param('id'))) return apiError(c, 404, 'unknown_device', 'there is no such device of yours');
      return c.json(channels.state(c.get('user')) satisfies ChannelsResponse);
    });
  }

  app.post('/api/workspace/runs/:run/tell', bodyMax(64 * 1024), async (c) => {
    const run = c.get('run');
    // An assistant's run sends on purpose; a builder's run, a script and a job cannot.
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', "bin/board tell is for an assistant's run, with its run token");
    if (run.mode !== 'assistant') return apiError(c, 403, 'tell_not_for_builder', "a builder's run cannot send anything outside the board");
    if (c.req.param('run') !== run.id) return apiError(c, 404, 'unknown_run', 'there is no such run');
    const body = await readBody(c, tellSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const fileIds: string[] = [];
    for (const ref of body.files ?? []) {
      const id = FILE_REF.exec(ref)?.[1];
      const stored = id ? server.givenFiles.get(user, id) : null;
      if (!stored || stored.kind !== 'chat' || stored.expired) {
        return apiError(c, 404, 'unknown_file', `there is no active given file "${ref}" for this account`);
      }
      if (!fileIds.includes(stored.id)) fileIds.push(stored.id);
    }
    const result = channels.tell(user, run.id, body.text, fileIds);
    if (result === 'no_channel') {
      return apiError(c, 409, 'no_channel', 'the user has switched on no channel for what the assistant tells; nothing was sent, so say it in your answer');
    }
    if (result === 'tell_limit') return apiError(c, 429, 'tell_limit', `a run may tell at most ${CHANNEL_LIMITS.tellsPerRun} times; nothing more was sent`);
    return c.json(result satisfies TellResponse);
  });
}
