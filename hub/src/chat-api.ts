// Chat: the user's messages and runs in its conversations (the board's assistant, the builder and
// the tile chats) with a session, the tile chats opened and removed, the runner's run events with
// its workspace token, and the assistant's build suggestion with its run token. Every route acts for c.get('user'); a run id from the request only narrows a
// lookup that is already keyed by that user, and a run token only reaches its own run.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Records } from './account-records.ts';
import { activeAgent, readyAgent } from './agents.ts';
import type { Env } from './auth.ts';
import { BUILDER_OFF_MESSAGE } from './builder-switch.ts';
import { CHAT_TEXT_MAX, NEXT_STEPS_MAX, nextStepProblem, QUEUE_MAX, SUGGESTION_MAX } from './chat.ts';
import { withStanding } from './contents-api.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, sayingError, readBody, bodyMax } from './http.ts';
import type { Sentence } from './said.ts';
import { checkRunEvents, EVENTS_BODY_MAX, EVENTS_INLINE_BYTES, type RunEventsCheck } from './run-events.ts';
import { refuseUpload, uploadRefusal } from './uploads-api.ts';
import { UPLOADS_PER_MESSAGE, validPreview } from './uploads.ts';
import { transferOf } from './workers.ts';
import { cleanTileChatTitle, type TileChatRecord } from './tile-chats.ts';
import {
  folderByKey,
  folderName,
  folderOf,
  AGENT_SERVICES,
  conversationMode,
  DEFAULT_CONVERSATION,
  isConversation,
  TILE_CHAT_TITLE_MAX,
  TILE_CHATS_MAX,
  manifestTitle,
  tileConversation,
  tileOfConversation,
  WIDGET_NAME_PATTERN,
  type ChannelName,
  type ChatAttachment,
  type ChatCommandResponse,
  type ChatResponse,
  type Conversation,
  type PostMessageResponse,
  type TileChat,
  type TileChatsResponse,
} from './shared/types.ts';

const CONVERSATION_IS = 'conversation is "assistant", "builder" or "assistant:<widget>" of a tile chat';
const conversation = z.string({ error: CONVERSATION_IS }).refine(isConversation, { error: CONVERSATION_IS }).optional();
const openTileChatSchema = z.strictObject({
  widget: z.string({ error: 'widget is required' }).regex(WIDGET_NAME_PATTERN, { error: 'widget is not the name of a widget of yours' }),
  title: z
    .string()
    .trim()
    .min(1, { error: 'title must not be empty' })
    .refine((s) => [...s].length <= TILE_CHAT_TITLE_MAX, { error: `title may have at most ${TILE_CHAT_TITLE_MAX} characters` })
    .optional(),
});

const messageSchema = z.object({
  text: z.string({ error: 'text is required' }),
  conversation,
  // The ids of files uploaded for this message, and the previews the page made of its pictures.
  attachments: z
    .array(z.string({ error: 'an attachment is the id of an upload' }), { error: 'attachments is a list of upload ids' })
    .optional(),
  previews: z.record(z.string(), z.unknown(), { error: 'previews is an object of upload id to data URL' }).optional(),
  // Sent again with the same key after a lost answer, a message is stored and run once.
  key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, { error: 'key is 8 to 64 letters, digits, "-" and "_"' }).optional(),
});
const newConversationSchema = z.object({ conversation });
const nextSchema = z.object({
  texts: z
    .array(z.string({ error: 'each suggestion is a text' }), { error: 'texts is a list of suggestions' })
    .min(1, { error: 'texts needs at least one suggestion' })
    .max(NEXT_STEPS_MAX, { error: `at most ${NEXT_STEPS_MAX} suggestions` }),
});
const suggestionSchema = z.object({
  request: z
    .string({ error: 'request is required' })
    .trim()
    .min(1, { error: 'request must not be empty' })
    .refine((s) => [...s].length <= SUGGESTION_MAX, { error: `request may have at most ${SUGGESTION_MAX} characters` }),
});

/** Reads an optional JSON body: none, or an empty one, is `{}`. */
async function optionalBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | Response> {
  const text = await c.req.text();
  if (!text.trim()) return schema.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return apiError(c, 400, 'invalid_json', 'the body must be JSON');
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
  return apiError(c, 400, 'invalid_body', `${where}${issue?.message ?? 'invalid body'}`);
}

/** What became of a message (submitMessage): stored, and a run queued or a command answered; or refused, with why. */
type Submitted =
  | { ok: true; status: 200 | 202; body: PostMessageResponse | ChatCommandResponse }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429; code: string; message: string; said?: Sentence };

/** Whether a conversation is one the user has: the board's assistant, the builder, or a tile chat of theirs. */
function hasConversation(server: ServerParts, own: Records, chat: Conversation): boolean {
  const tile = tileOfConversation(chat);
  return tile === null || server.tileChats.get(own, tile) !== null;
}

const NO_TILE_CHAT = 'there is no tile chat of yours for this tile; open one first';

/**
 * A message to a conversation, after its text and files were checked: a command of the hub's is
 * answered (it starts no run), a sleeping workspace is woken and the message waits for it, and it is
 * refused while nothing could run it or its queue is full; otherwise it is stored and its run queued.
 * The board's route and a channel (as if typed on the board) both come
 * here, so that what holds for one holds for the other. `channel` marks where it came from;
 * `person` is who signed in (the account's own person unless they act for the page account `user`);
 * `app` is the name of the app it came through (apps with access, mcp-tools.ts). `wakeMs` is how long
 * a caller that must answer in time waits for a wake (otherwise the wake's own time): when the workspace
 * is still waking then, the message is refused as `workspace_waking` and nothing is stored, so that
 * nothing is posted later behind the caller's back.
 */
export async function submitMessage(
  server: ServerParts,
  user: string,
  input: { conversation: Conversation; text: string; attachments: ChatAttachment[]; key: string | null; channel?: ChannelName; person?: string; app?: string; wakeMs?: number },
): Promise<Submitted> {
  const { conversation: chat, text, attachments, key } = input;
  const channel = input.channel ?? null;
  const person = input.person ?? user;
  const own = await server.accountRecords.of(user);
  // A person whose builder an administrator switched off: before a command of the hub's or a wake.
  if (chat === 'builder' && !server.accounts.hasBuilder(person)) return { ok: false, status: 403, code: 'builder_off', message: BUILDER_OFF_MESSAGE };
  if (!hasConversation(server, own, chat)) return { ok: false, status: 404, code: 'unknown_tile_chat', message: NO_TILE_CHAT };
  // The hub's own commands start no run, so they work while the workspace is offline.
  if (attachments.length === 0) {
    const command = await server.chat.command(own, chat, text, activeAgent(own), key, channel);
    if (command) return { ok: true, status: 200, body: command };
  } else if (server.chat.isCommand(text)) {
    return { ok: false, status: 400, code: 'command_with_attachments', message: 'a command of the board takes no files; send the files in a message of their own' };
  }
  // A sleeping workspace is woken, and the message waits for it. Only a caller that names how long
  // it may wait (an app's message) passes that on: the board and the channels wake as they always did.
  const awoke = input.wakeMs === undefined ? await server.sleep.awake(user, 'chat') : await server.sleep.awake(user, 'chat', input.wakeMs);
  if (!awoke && input.wakeMs !== undefined && ['waking', 'falling_asleep'].includes(server.sleep.state(user))) {
    return { ok: false, status: 409, code: 'workspace_waking', message: 'the workspace is waking up; try again in a moment' };
  }
  // The same message sent again while it waited (the page lost its answer) was taken by
  // the copy that went first; this one gets its answer, as after a restart.
  const taken = key ? await server.chat.byKey(user, key) : null;
  if (taken) return { ok: true, status: taken.run === null ? 200 : 202, body: taken };
  // A tile chat removed while the message waited (in another tab, say) takes nothing more.
  if (!hasConversation(server, own, chat)) return { ok: false, status: 404, code: 'unknown_tile_chat', message: NO_TILE_CHAT };
  if (!server.triggers.isOnline(user)) {
    return { ok: false, status: 409, code: 'workspace_offline', message: 'the workspace is not connected; start it and try again' };
  }
  const ready = readyAgent(own);
  if (!ready.ok && ready.reason === 'no_active_agent') {
    return { ok: false, status: 409, code: 'no_active_agent', message: 'connect an agent and choose it for the chat first' };
  }
  // Paused, or the time the user chose is up, also once the runner has signed it out for that:
  // nothing that needs the model starts. Before not_signed_in, which stays
  // for an agent that was never signed in or that the user signed out.
  const unavailable = ready.agent ? server.access.unavailable(own, ready.agent) : null;
  if (unavailable) return { ok: false, status: 409, code: 'agent_unavailable', message: unavailable.message.text, said: unavailable.message };
  if (!ready.ok) return { ok: false, status: 409, code: 'not_signed_in', message: `sign in to ${AGENT_SERVICES[ready.agent ?? 'claude']} again first` };
  // One queue per mode: the board's assistant and every tile chat share the assistant's.
  if (server.chat.queuedInMode(user, conversationMode(chat)) >= QUEUE_MAX) {
    return { ok: false, status: 429, code: 'queue_full', message: `${QUEUE_MAX} messages are already waiting; send this one when the agent has caught up` };
  }
  const posted = await server.chat.post(own, chat, text, ready.agent, { key, attachments, channel, sentBy: person, app: input.app ?? null });
  // The files wait for the runner now, a day at most (uploads.ts).
  if (attachments.length > 0) server.uploads.name(own, attachments.map((a) => a.id), posted.message.id);
  await own.saved();
  return { ok: true, status: 202, body: posted };
}

function tileChatOf(server: ServerParts, row: TileChatRecord): TileChat {
  return {
    conversation: tileConversation(row.widget),
    widget: row.widget,
    title: row.title,
    telegramLink: server.channels.topicLink(row.threadId),
  };
}

/**
 * Removes a tile chat and everything of it: what is kept of it, its runs (the waiting ones cancelled, the running
 * one stopped), its messages and the files they carried, its agent session, what waits to go out for
 * it to a channel; its Telegram topic is marked as removed, never closed or deleted. False when there was none.
 */
async function removeTileChat(server: ServerParts, user: string, widget: string): Promise<boolean> {
  const own = await server.accountRecords.of(user);
  const removed = server.tileChats.remove(own, widget);
  if (!removed) return false;
  const files = server.chat.endTileChat(user, widget);
  server.channels.tileChatRemoved(user, removed);
  for (const id of await files) server.uploads.delete(own, id);
  await own.saved();
  return true;
}

export function registerChatRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const unknownRun = (c: Context) => apiError(c, 404, 'unknown_run', 'there is no such run');
  const ended = (c: Context) => apiError(c, 409, 'run_ended', 'this run is already over');

  app.get('/api/chat/tiles', async (c) => {
    const own = await server.accountRecords.of(c.get('user'));
    return c.json({ tileChats: server.tileChats.list(own).map((row) => tileChatOf(server, row)) } satisfies TileChatsResponse);
  });

  // Opens a tile's chat or a folder's (or finds it open): a widget of the user's own board or the key
  // of one of its folders, with the title the page shows for it, else the one its snapshot has. A
  // tile in a folder talks in its folder's chat: asked for, that one opens.
  app.post('/api/chat/tiles', bodyMax(4 * 1024), async (c) => {
    const body = await readBody(c, openTileChatSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const draft = await server.snapshots.get(user, 'draft');
    const pinned = draft?.snapshot.board.pinned ?? [];
    const folder = folderByKey(pinned, body.widget) ?? folderOf(pinned, body.widget);
    const widget = draft?.snapshot.widgets[body.widget];
    if (!folder && !widget) return apiError(c, 404, 'unknown_widget', `there is no tile or folder "${body.widget}" on your board`);
    const key = folder ? folder.folder : body.widget;
    // Named as the page names it, in the account's language, where the page gave no title.
    const lang = server.accounts.language(user) ?? 'en';
    const titleOf = (w: string) => {
      const manifest = draft?.snapshot.widgets[w]?.manifest;
      return manifest && manifestTitle(manifest, lang);
    };
    const named = folder ? folderName(folder, titleOf) : (titleOf(body.widget) ?? body.widget);
    const title = cleanTileChatTitle((folder && folder.folder !== body.widget ? undefined : body.title) ?? named, key);
    const own = await server.accountRecords.of(user);
    const opened = server.tileChats.open(own, key, title);
    await own.saved();
    if (!opened.ok) {
      return opened.reason === 'too_many'
        ? apiError(c, 409, 'too_many_tile_chats', `at most ${TILE_CHATS_MAX} tile chats per account; remove one first`)
        : apiError(c, 400, 'invalid_body', 'widget is not the name of a widget of yours');
    }
    // Its topic in Telegram comes from the process that sends to Telegram (channels.ts).
    if (opened.created) server.channels.tileChatOpened();
    return c.json({ tileChat: tileChatOf(server, opened.chat) }, opened.created ? 201 : 200);
  });

  app.delete('/api/chat/tiles/:widget', async (c) => {
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget) || !(await removeTileChat(server, c.get('user'), widget))) return apiError(c, 404, 'unknown_tile_chat', NO_TILE_CHAT);
    return c.json({ ok: true });
  });

  app.get('/api/chat', async (c) => {
    const asked = c.req.query('conversation') || DEFAULT_CONVERSATION;
    if (!isConversation(asked)) return apiError(c, 400, 'invalid_conversation', CONVERSATION_IS);
    const user = c.get('user');
    if (!hasConversation(server, await server.accountRecords.of(user), asked)) return apiError(c, 404, 'unknown_tile_chat', NO_TILE_CHAT);
    const sessionHash = c.get('session');
    const state = await server.chat.state(user, asked);
    const messages = (await withStanding(ctx, user, state.messages)).map((message) => {
      if (message.role !== 'agent' && message.notice !== 'told') return message;
      const files = server.givenFiles.resolveRefsForChat(user, message.text, sessionHash, server.sealer, ctx.config.widgetOrigin);
      return files.length > 0 ? { ...message, files } : message;
    });
    return c.json({ ...state, messages } satisfies ChatResponse);
  });

  // The text, and the previews of up to 5 pictures of 64 KB each.
  app.post('/api/chat/messages', bodyMax(512 * 1024), async (c) => {
    const body = await readBody(c, messageSchema);
    if (body instanceof Response) return body;
    const chat: Conversation = (body.conversation as Conversation | undefined) ?? DEFAULT_CONVERSATION;
    const text = body.text.trim();
    const ids = body.attachments ?? [];
    // A message with files only is a message.
    if (!text && ids.length === 0) return apiError(c, 400, 'empty_message', 'write something first');
    if ([...text].length > CHAT_TEXT_MAX) {
      return apiError(c, 400, 'message_too_long', `a message may have at most ${CHAT_TEXT_MAX.toLocaleString('en')} characters`);
    }
    if (ids.length > UPLOADS_PER_MESSAGE) return apiError(c, 400, 'too_many_attachments', `a message may carry at most ${UPLOADS_PER_MESSAGE} files`);
    if (new Set(ids).size !== ids.length) return apiError(c, 400, 'invalid_body', 'a file is attached to a message once');
    const user = c.get('user');
    const key = body.key ?? null;
    // Already here: the page did not get the answer (the hub restarted). The same answer again.
    const earlier = key ? await server.chat.byKey(user, key) : null;
    if (earlier) return c.json(earlier, earlier.run === null ? 200 : 202);
    // The files: the user's own, uploaded for a message and not yet named by one; a preview only for
    // a picture, and only what the page makes of it (uploads.ts, validPreview).
    let attachments: ChatAttachment[] = [];
    if (ids.length > 0) {
      const own = await server.accountRecords.of(user);
      const refusal = uploadRefusal(server, own);
      if (refusal && refusal !== 'workspace_offline') return refuseUpload(c, refusal);
      const found = server.uploads.unnamed(own, ids);
      if (!found) return apiError(c, 400, 'unknown_upload', 'a file of this message is not waiting at the hub any more (it may have waited more than an hour); attach it again');
      const previews = body.previews ?? {};
      for (const id of Object.keys(previews)) if (!ids.includes(id)) return apiError(c, 400, 'invalid_preview', 'a preview is for a file of this message');
      attachments = [];
      for (const upload of found) {
        const preview = previews[upload.id];
        if (preview !== undefined && (!upload.type.startsWith('image/') || !validPreview(preview))) {
          return apiError(c, 400, 'invalid_preview', 'a preview is a PNG, JPEG or WebP data URL of at most 64 KB, of a picture');
        }
        attachments.push({ ...upload, ...(preview !== undefined ? { preview: preview as string } : {}) });
      }
    }
    const submitted = await submitMessage(server, user, { conversation: chat, text, attachments, key, person: c.get('actor') || user });
    if (submitted.ok) return c.json(submitted.body, submitted.status);
    return submitted.said ? sayingError(c, submitted.status, submitted.code, submitted.said) : apiError(c, submitted.status, submitted.code, submitted.message);
  });

  app.post('/api/chat/runs/:id/cancel', async (c) => {
    const result = await server.chat.cancel(c.get('user'), c.req.param('id') ?? '');
    if (!result.ok) return result.reason === 'not_found' ? unknownRun(c) : ended(c);
    return c.json({ run: result.run, stopping: result.stopping }, result.stopping ? 202 : 200);
  });

  app.post('/api/chat/new', bodyMax(1024), async (c) => {
    const body = await optionalBody(c, newConversationSchema);
    if (body instanceof Response) return body;
    const chat: Conversation = (body.conversation as Conversation | undefined) ?? DEFAULT_CONVERSATION;
    if (chat === 'builder' && !server.accounts.hasBuilder(c.get('actor') || c.get('user'))) return apiError(c, 403, 'builder_off', BUILDER_OFF_MESSAGE);
    if (!hasConversation(server, await server.accountRecords.of(c.get('user')), chat)) return apiError(c, 404, 'unknown_tile_chat', NO_TILE_CHAT);
    return c.json({ message: await server.chat.newConversation(c.get('user'), chat) });
  });

  // --- the runner's side -------------------------------------------------------------------

  app.post('/api/workspace/runs/:run/events', bodyMax(EVENTS_BODY_MAX), async (c) => {
    // The runner's own path: a run token is refused before this (auth.ts).
    const body = new Uint8Array(await c.req.arrayBuffer());
    const user = c.get('user');
    const run = c.req.param('run') ?? '';
    // The batches of a run go on in the order their bodies came, while a
    // large one is read and checked in a worker (run-events.ts), with the answers the route gave when
    // it did this on the main loop.
    const turn = server.chat.turn(user, run);
    try {
      const checked = body.byteLength <= EVENTS_INLINE_BYTES ? checkRunEvents(body) : await ctx.workers.run<RunEventsCheck>('events', { body }, transferOf(body));
      if (!checked.ok) return apiError(c, checked.status, checked.code, checked.message);
      await turn.ready;
      const result = await ctx.bus.sliced(user, () => server.chat.events(user, run, checked.events));
      if (result === 'not_found') return unknownRun(c);
      if (result === 'ended') return ended(c);
      // Answered once the open streams have them; they are handed on in slices (events.ts).
      await ctx.bus.settled(user);
      return c.json({ ok: true });
    } finally {
      turn.done();
    }
  });

  // --- the next steps under an answer (`bin/board suggest`), any run's --------------------

  app.post('/api/workspace/runs/:run/next', bodyMax(4 * 1024), async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', 'suggestions come from a run, with its run token');
    // A run token reaches its own run only.
    if (c.req.param('run') !== run.id) return unknownRun(c);
    const body = await readBody(c, nextSchema);
    if (body instanceof Response) return body;
    for (const text of body.texts) {
      const problem = nextStepProblem(text);
      if (problem) return apiError(c, 400, 'invalid_suggestion', problem);
    }
    if (new Set(body.texts).size !== body.texts.length) return apiError(c, 400, 'invalid_suggestion', 'each suggestion once');
    const answer = server.chat.suggestNext(c.get('user'), run.id, body.texts);
    if (answer.result === 'ended') return ended(c);
    // Nobody can press a button there: said, and nothing is kept.
    if (answer.result === 'channel') return c.json({ shown: false, reason: 'channel', channel: answer.channel });
    // A routine's report may also go where there are none.
    const also = run.routine ? (server.routines.get(await server.accountRecords.of(c.get('user')), run.routine)?.tell ?? []) : [];
    return c.json({ shown: true, ...(also.length > 0 ? { also } : {}) });
  });

  // --- the assistant's side ------------------------------------------

  app.post('/api/workspace/runs/:run/suggestion', bodyMax(16 * 1024), async (c) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) {
      return apiError(c, 403, 'run_token_required', 'a build suggestion comes from an assistant run, with its run token');
    }
    // A run token reaches its own run only.
    if (c.req.param('run') !== run.id) return unknownRun(c);
    // The person the run is for has no builder to hand anything to.
    const person = server.chat.runPerson(c.get('user'), run.id);
    if (person !== null && !server.accounts.hasBuilder(person)) {
      return apiError(c, 403, 'builder_off', 'this person has no builder: say what you would change instead, and never offer a hand-over');
    }
    const body = await readBody(c, suggestionSchema);
    if (body instanceof Response) return body;
    const result = server.chat.suggest(c.get('user'), run.id, body.request);
    if (result === 'not_found') return unknownRun(c);
    if (result === 'ended') return ended(c);
    return c.json({ ok: true });
  });
}
