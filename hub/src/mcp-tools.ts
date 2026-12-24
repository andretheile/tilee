// The tools of the MCP endpoint (mcp-api.ts): what an app the person let in may do with their board,
// as twelve tools, each with its title, its four hints for the vendor's own approval prompts (read
// only, destructive, idempotent, open world; every one set, none left to a default), the scope it
// needs, its input as a JSON Schema and the zod validator that mirrors it.
//
// How a tool reaches the board. Every read and write of a tile's data, of Today and of routines goes
// as an internal call through the shell's own app (`app.fetch(request, actEnv(act))`, mcp-act.ts),
// so that it passes every check a request from outside passes: the rights of mcp-rights.ts (at most
// an assistant's run, and the scope the person allowed), Rule R while one of the board's own runs is
// going, each route's own schema, limits, rights and events. Only three reads go around those paths,
// because no path a run uses has them: the board's own files (which tiles there are, their titles,
// kinds and whether they are on the board, and whether they hold data), a tile's page for its data
// notes, and the chat, which ask_assistant and get_assistant_reply reach through submitMessage and
// the chat's own report of a run.
//
// What a tool answers. A payload object, both as `structuredContent` and as text: between fresh
// markers when it holds anything from the board (mcp-text.ts), as plain JSON for the confirmation of
// a write. A refusal of the board (`{ error: { code, message } }`) becomes a result with `isError`,
// the text `<message> [<code>]` and the same in `structuredContent.error`; `held_by_run` (Rule R) says
// in a sentence that one of the board's own runs is going, or that a page account the person manages
// is working. While a run or a "Check" of a page account the person manages is going, every tool is
// refused so (`held_by_run`) before it starts, the reading ones and get_assistant_reply too. Arguments that do not fit the schema, or that are nested more than ARGS_DEPTH_MAX deep, are
// such a result too (`invalid_arguments`), never a protocol error. No payload is larger than
// RESULT_MAX_CHARS: lists are cut and say how many they left out (`left_out`), a tile's data too
// large to send gives its outline (`too_large`), and anything still too large is refused.
//
// Writes replace the whole value and need the `updated_at` just read as their base. Today holds at
// most NOW_MAX_ENTRIES entries; one for the same tile is replaced. A routine an app makes is a
// proposal the person allows on the board.
//
// Messages to the assistant (board:assistant) go to the board's assistant conversation alone, never
// a tile chat, marked with the app's name. Refused: a message that starts with `/` (the board's
// commands are the person's), any message while one of the account's runs is going or a "Check" (Rule R
// for messages: that run could be the one sending it, through the same vendor account), an account without a workspace of its own, and more than
// ASKS_PER_HOUR an hour. A key makes a message idempotent: the same key again, from the same grant,
// returns the run it started. A call is held at most MAX_WAIT_SECONDS in all, counted from its start:
// a sleeping workspace is waited for only within that time, and when it is still waking then, the
// message is refused (`workspace_waking`) and never posted later; the run's end is then waited for
// at most the seconds the call names and what is left of that time, and the run's status said.
// get_assistant_reply reads the same report later, only of runs whose message this grant sent. An app
// whose access ended while it waited gets no answer (`invalid_token`).
//
// Nothing is kept here: the limiter of messages is the endpoint's, passed in with every call.

import { randomBytes } from 'node:crypto';
import { tileReach } from '@tilee/rules/tile-kinds';
import type { Hono } from 'hono';
import { z } from 'zod';
import { handleOf } from './account-ids.ts';
import { MANAGED_RUN_HELD, managedRunGoing, type Env } from './auth.ts';
import { submitMessage } from './chat-api.ts';
import { RUN_ID_PATTERN } from './chat.ts';
import type { HubContext, ServerParts } from './context.ts';
import type { RateLimiter } from './limiter.ts';
import { actEnv, type McpAct } from './mcp-act.ts';
import { atPointer, boardData, cutAnswer, dataNotes, fitCount, jsonChars, outline, pageOf, POINTER_MAX, RESULT_MAX_CHARS } from './mcp-text.ts';
import { EVERY_MAX_MINUTES, EVERY_MIN_MINUTES, ROUTINE_PROMPT_MAX, ROUTINE_TITLE_MAX } from './routines.ts';
import {
  allPinnedWidgets,
  manifestTitle,
  NOW_MAX_ENTRIES,
  NOW_NOTE_MAX,
  NOW_REASON_MAX,
  parseWidgetRef,
  ROUTINE_TIMES_MAX,
  WEEKDAYS,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type AppScope,
  type Language,
  type WidgetManifest,
} from './shared/types.ts';

/** Messages to the assistant an account's apps may send in an hour. */
export const ASKS_PER_HOUR = 20;
/** The longest a tool call waits for a run of the assistant. */
export const MAX_WAIT_SECONDS = 55;
/** What a call waits when it names no time. */
const DEFAULT_WAIT_SECONDS = 45;
/** A message to the assistant: at most this many characters. */
const MESSAGE_MAX = 8000;
/** A tile's description in a list: at most this many characters. */
const DESCRIPTION_MAX = 200;
/** A routine's prompt in a list: at most this many characters. */
const ROUTINE_PROMPT_SHOWN = 1000;
/** A run's failure or build suggestion: at most this many characters. */
const NOTE_MAX = 2000;
/** A page of a part of a tile's data: at most this many items. */
const PAGE_MAX = 200;
/** A key of ask_assistant. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,40}$/;
/** Arguments nested deeper than this are refused: the validators recurse. */
export const ARGS_DEPTH_MAX = 100;
/** What a call is told when the app's access ended. */
const ACCESS_ENDED = 'this app\'s access has ended';

/** What a tool says when Rule R held its call for one of the board's own runs. */
export const HELD_BY_RUN =
  'One of your board\'s own agent runs is going right now; while it runs, a connected app may only do what that run may, so this was not done. Try again when it has finished.';

/** What a tool says while a run or a "Check" of a page account the person manages is going. */
export const PAUSED_BY_MANAGED_RUN =
  'A page account you manage is working right now (a run or a "Check"); while it works, your connected apps pause, so this was not done. Try again when it has finished.';

/** A tile: an own tile's name, or `@owner/name` of one another person shares. */
const TILE_PATTERN = new RegExp(`^(?:${WIDGET_NAME_PATTERN.source.slice(1, -1)}|${WIDGET_REF_PATTERN.source.slice(1, -1)})$`);
const HHMM = '^([01][0-9]|2[0-3]):([0-5][0-9])$';

/** What a tool call has: the board, the app's act, and the request it came with. */
export interface ToolEnv {
  ctx: HubContext;
  server: ServerParts;
  /** The shell's app, for the internal calls. */
  app: Hono<Env>;
  act: McpAct;
  /** The app's name as the person saw it when they let it in. */
  clientName: string;
  /** Aborted when the app's request goes away. */
  signal: AbortSignal;
  /** The endpoint's limit of messages to the assistant, per account. */
  asks: RateLimiter;
}

/** A tool's result as MCP has it. */
export interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: true;
}

/** The four hints, all set. */
interface Hints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  scope: AppScope;
  annotations: Hints;
  inputSchema: Readonly<Record<string, unknown>>;
  args: z.ZodType;
  run: (env: ToolEnv, args: never) => Promise<ToolResult>;
}

function define<S extends z.ZodType>(tool: Omit<Tool, 'args' | 'run'> & { args: S; run: (env: ToolEnv, args: z.infer<S>) => Promise<ToolResult> }): Tool {
  return tool as unknown as Tool;
}

const hints = (readOnlyHint: boolean, destructiveHint: boolean, idempotentHint: boolean, openWorldHint: boolean): Hints => ({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint });

// --- results --------------------------------------------------------------------------------------

/** A payload with something of the board in it: between markers. */
function marked(payload: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: boardData(payload) }], structuredContent: payload };
}

/** The confirmation of a write: plain JSON. */
function plain(payload: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
}

/** A refusal. */
export function refused(code: string, message: string): ToolResult {
  return { isError: true, content: [{ type: 'text', text: `${message} [${code}]` }], structuredContent: { error: { code, message } } };
}

// --- the internal calls ---------------------------------------------------------------------------

interface Answer {
  status: number;
  body: any;
}

/** A call of the board's own API as the app's act, as a request from outside would make it. */
async function hubCall(env: ToolEnv, method: string, path: string, body?: unknown): Promise<Answer> {
  const request = new Request(env.ctx.config.publicOrigin + path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const res = await env.app.fetch(request, actEnv(env.act));
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

/** The board's refusal as a tool's. */
function refusedBy(answer: Answer): ToolResult {
  const error = answer.body?.error;
  const code = typeof error?.code === 'string' ? error.code : 'board_error';
  if (code === 'held_by_run') return refused(code, error?.message === MANAGED_RUN_HELD ? PAUSED_BY_MANAGED_RUN : HELD_BY_RUN);
  return refused(code, typeof error?.message === 'string' ? error.message : `the board answered ${answer.status}`);
}

// --- tiles ----------------------------------------------------------------------------------------

/** A tile as an argument names it: one of the person's own, or one another person shares. */
type TileRef = { own: string } | { owner: string; name: string };

/** `@<the person>/name` is the person's own tile `name`. */
function tileOf({ server, act }: Pick<ToolEnv, 'server' | 'act'>, tile: string): TileRef {
  const ref = parseWidgetRef(tile);
  if (!ref) return { own: tile };
  return ref.owner === handleOf(server.db, act.user) ? { own: ref.name } : { owner: ref.owner, name: ref.name };
}

const tileName = (ref: TileRef): string => ('own' in ref ? ref.own : `@${ref.owner}/${ref.name}`);
const dataPath = (ref: TileRef): string => ('own' in ref ? `/api/data/${ref.own}` : `/api/shared/${ref.owner}/${ref.name}/data`);

const shorten = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

function describe(manifest: WidgetManifest, lang: Language): string {
  return shorten(manifest[lang]?.description ?? manifest.description ?? '', DESCRIPTION_MAX);
}

/** A share of the person's own tile, as /api/workspace/shares has it. */
interface ShareView {
  lists: string[];
  instance: boolean;
  public: boolean;
  page: boolean;
  edit: string[];
  push?: true;
}

function sharedOf(view: ShareView | undefined): Record<string, unknown> | null {
  if (!view) return null;
  return {
    lists: view.lists,
    everyone_on_server: view.instance,
    public_link: view.public,
    page: view.page,
    others_can_edit: view.edit.length > 0,
    written_by_push: view.push === true,
  };
}

/** Of a value too large to send: its size, its outline, and how to read parts of it. */
function tooLarge(value: unknown): Record<string, unknown> {
  return {
    chars: jsonChars(value),
    outline: outline(value),
    how: `read a part: pass pointer (RFC 6901, such as /items or /items/0), and offset and limit (at most ${PAGE_MAX}) for a list, an object's keys or a text`,
  };
}

// --- Today ----------------------------------------------------------------------------------------

interface NowItemView {
  widget: string;
  reason: string;
  until: string;
  by: string;
  at: string;
}

const entryOf = (e: NowItemView) => ({ tile: e.widget, reason: e.reason, until: e.until, placed_by: e.by, at: e.at });

// --- the assistant --------------------------------------------------------------------------------

/** What the stored key of a message of this grant starts with. */
const keyPrefix = (act: McpAct): string => `mcp-${act.grant.slice(-8)}-`;

/**
 * The report of a run of a message this grant sent, after waiting at most `ms` (and never more than
 * MAX_WAIT_SECONDS) for its end; nothing when the app's access ended meanwhile.
 */
async function replyOf(env: ToolEnv, run: string, ms: number): Promise<ToolResult> {
  const { server, act } = env;
  let report = await server.chat.runReport(act.user, run);
  if (!report || report.app === null || !report.key?.startsWith(keyPrefix(act))) return refused('unknown_run', 'there is no run of a message this app sent with this id');
  const ended = (status: string) => status === 'done' || status === 'failed' || status === 'cancelled';
  if (!ended(report.run.status) && ms > 0 && server.mcpWaits) {
    await server.mcpWaits.wait(act.user, run, Math.min(ms, MAX_WAIT_SECONDS * 1000), env.signal);
    report = (await server.chat.runReport(act.user, run)) ?? report;
  }
  if (!act.still()) return refused('invalid_token', ACCESS_ENDED);
  const { status } = report.run;
  if (!ended(status)) return marked({ run, status });
  return marked({
    run,
    status,
    ...(report.answer !== null ? { answer: cutAnswer(report.answer) } : {}),
    ...(report.failure !== null ? { failure: shorten(report.failure, NOTE_MAX) } : {}),
    ...(report.suggestion !== null ? { build_suggestion: shorten(report.suggestion, NOTE_MAX) } : {}),
  });
}

// --- the schemas ----------------------------------------------------------------------------------

const TILE_SCHEMA = { type: 'string', pattern: TILE_PATTERN.source, description: 'a tile of the person\'s own by its name, such as "todo", or one another person shares, as "@owner/name"' } as const;
const OWN_TILE_SCHEMA = { type: 'string', pattern: WIDGET_NAME_PATTERN.source } as const;
const tileArg = z.string().regex(TILE_PATTERN, { error: 'tile is a tile\'s name, such as "todo", or "@owner/name" for one another person shares' });
const ownTileArg = z.string().regex(WIDGET_NAME_PATTERN, { error: 'a tile of the person\'s own, by its name' });
const waitArg = z.number().int().min(0).max(MAX_WAIT_SECONDS).optional();
const WAIT_SCHEMA = { type: 'integer', minimum: 0, maximum: MAX_WAIT_SECONDS, description: `seconds to wait for the answer, at most ${MAX_WAIT_SECONDS} (default ${DEFAULT_WAIT_SECONDS})` } as const;
const DATE_TIME = { type: 'string', format: 'date-time' } as const;
const dateTimeArg = z.iso.datetime({ offset: true, error: 'a date and time with its offset, such as 2026-12-24T18:00:00+01:00' });
const NONE = { type: 'object', properties: {}, additionalProperties: false } as const;

// --- the tools ------------------------------------------------------------------------------------

export const TOOLS: readonly Tool[] = [
  define({
    name: 'list_tiles',
    title: 'List tiles',
    description:
      'The tiles of the person\'s board: their own (name, title, description, kind, whether it is on the board, whether it holds data, and with whom it is shared) and those other people share with them (as "@owner/name", with what they may do).',
    scope: 'board:read',
    annotations: hints(true, false, true, false),
    inputSchema: NONE,
    args: z.strictObject({}),
    async run(env) {
      const { ctx, server, act } = env;
      const lang = server.accounts.language(act.user) ?? 'en';
      const shares = await hubCall(env, 'GET', '/api/workspace/shares');
      if (shares.status !== 200) return refusedBy(shares);
      const others = await hubCall(env, 'GET', '/api/workspace/shared-with-me');
      if (others.status !== 200) return refusedBy(others);
      const snapshot = await ctx.boards.load(act.user, 'draft');
      const pinned = allPinnedWidgets(snapshot.board.pinned);
      const withData = new Set(await ctx.store.widgetsWithData(act.user));
      const place = (name: string) => {
        const at = pinned.indexOf(name);
        return at < 0 ? Number.MAX_SAFE_INTEGER : at;
      };
      // What the assistant knows is for the person alone: an app does not learn that it has a tile.
      const names = Object.keys(snapshot.widgets).filter((name) => tileReach(snapshot.widgets[name]!.manifest) !== 'owner').sort((a, b) => place(a) - place(b) || a.localeCompare(b));
      const tiles = names.map((name) => {
        const manifest = snapshot.widgets[name]!.manifest;
        return {
          tile: name,
          title: manifestTitle(manifest, lang),
          description: describe(manifest, lang),
          kind: manifest.kind ?? 'tile',
          on_board: pinned.includes(name),
          has_data: withData.has(name),
          shared: sharedOf((shares.body?.widgets as Record<string, ShareView> | undefined)?.[name]),
        };
      });
      const theirs = ((others.body?.widgets ?? []) as { ref: string; owner: { handle: string; name: string }; manifest: WidgetManifest; access: string }[]).map((w) => ({
        tile: w.ref,
        title: manifestTitle(w.manifest, lang),
        description: describe(w.manifest, lang),
        owner: { handle: w.owner.handle, name: w.owner.name },
        access: w.access,
      }));
      const all = [...tiles, ...theirs];
      const build = (kept: number) => ({ tiles: tiles.slice(0, Math.min(kept, tiles.length)), shared_with_me: theirs.slice(0, Math.max(0, kept - tiles.length)), left_out: all.length - kept });
      return marked(build(fitCount(all, (kept) => build(kept.length))));
    },
  }),

  define({
    name: 'read_tile_data',
    title: 'Read a tile\'s data',
    description:
      'A tile\'s data, with its title, description and notes on its data\'s shape, its updated_at (pass it as base when you write) and who changed it. Large data: read a part with pointer (RFC 6901), and offset and limit for a list.',
    scope: 'board:read',
    annotations: hints(true, false, true, false),
    inputSchema: {
      type: 'object',
      properties: {
        tile: TILE_SCHEMA,
        pointer: { type: 'string', maxLength: POINTER_MAX, description: 'a JSON Pointer (RFC 6901) to a part of the data, such as /items' },
        offset: { type: 'integer', minimum: 0, description: 'the first item, key or character of the part to return' },
        limit: { type: 'integer', minimum: 1, maximum: PAGE_MAX, description: 'at most this many items, keys or characters' },
      },
      required: ['tile'],
      additionalProperties: false,
    },
    args: z.strictObject({
      tile: tileArg,
      pointer: z.string().max(POINTER_MAX).optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(PAGE_MAX).optional(),
    }),
    async run(env, args) {
      const { ctx, server, act } = env;
      const ref = tileOf(env, args.tile);
      const read = await hubCall(env, 'GET', dataPath(ref));
      if (read.status !== 200) return refusedBy(read);
      const lang = server.accounts.language(act.user) ?? 'en';
      let about: { title: string; description: string; data_notes: string | null };
      if ('own' in ref) {
        const manifest = (await ctx.boards.load(act.user, 'draft')).widgets[ref.own]?.manifest;
        about = {
          title: manifest ? manifestTitle(manifest, lang) : ref.own,
          description: manifest ? describe(manifest, lang) : '',
          data_notes: dataNotes(await ctx.boards.html(act.user, ref.own, 'draft')),
        };
      } else {
        const others = await hubCall(env, 'GET', '/api/workspace/shared-with-me');
        const found = ((others.body?.widgets ?? []) as { ref: string; manifest: WidgetManifest }[]).find((w) => w.ref === tileName(ref));
        about = { title: found ? manifestTitle(found.manifest, lang) : ref.name, description: found ? describe(found.manifest, lang) : '', data_notes: null };
      }
      const by = read.body?.by as { id: string; name: string } | null | undefined;
      const head = { tile: tileName(ref), about, updated_at: (read.body?.updatedAt as string | null | undefined) ?? null, changed_by: by ? { handle: by.id, name: by.name } : null };
      let data: unknown = read.body?.data ?? null;
      let part: Record<string, unknown> | undefined;
      if (args.pointer !== undefined || args.offset !== undefined || args.limit !== undefined) {
        const at = atPointer(data, args.pointer ?? '');
        if (!at.ok) return refused('invalid_pointer', at.error);
        const offset = args.offset ?? 0;
        const page = pageOf(at.value, offset, args.limit);
        data = page.value;
        part = { pointer: args.pointer ?? '', offset, returned: page.returned, total: page.total };
      }
      const payload = { ...head, ...(part ? { part } : {}), data };
      if (jsonChars(payload) <= RESULT_MAX_CHARS) return marked(payload);
      return marked({ ...head, ...(part ? { part } : {}), too_large: tooLarge(data) });
    },
  }),

  define({
    name: 'write_tile_data',
    title: 'Replace a tile\'s data',
    description:
      'Replaces a tile\'s whole data. Read it first; keep its shape exactly and change only what the person asked for; pass the updated_at you read as base (null when the tile had no data). When someone changed it meanwhile, nothing is written and the current data comes back: apply the change to it and try again.',
    scope: 'board:write',
    annotations: hints(false, true, true, false),
    inputSchema: {
      type: 'object',
      properties: {
        tile: TILE_SCHEMA,
        data: { description: 'the tile\'s new data, whole: any JSON value of at most 1 MB' },
        base: { type: ['string', 'null'], maxLength: 40, description: 'the updated_at of the data this change is based on, or null when the tile had none' },
      },
      required: ['tile', 'data', 'base'],
      additionalProperties: false,
    },
    args: z.strictObject({ tile: tileArg, data: z.json(), base: z.string().max(40).nullable() }),
    async run(env, args) {
      const ref = tileOf(env, args.tile);
      const put = await hubCall(env, 'PUT', `${dataPath(ref)}?base=${encodeURIComponent(args.base ?? '')}`, args.data);
      if (put.status === 409 && put.body?.error?.code === 'changed') {
        const current = { updated_at: (put.body.updatedAt as string | null | undefined) ?? null, data: put.body.data ?? null };
        const payload = { error: 'changed', current };
        const result = marked(jsonChars(payload) <= RESULT_MAX_CHARS ? payload : { error: 'changed', current: { updated_at: current.updated_at, too_large: tooLarge(current.data) } });
        return { ...result, isError: true };
      }
      if (put.status !== 200) return refusedBy(put);
      return plain({ tile: tileName(ref), updated_at: put.body?.updatedAt ?? null });
    },
  }),

  define({
    name: 'read_today',
    title: 'Read Today',
    description:
      'The person\'s Today strip: the tiles placed in it (with a reason, until when, and who placed them), the assistant\'s note at the top, and the short lines the tiles say.',
    scope: 'board:read',
    annotations: hints(true, false, true, false),
    inputSchema: NONE,
    args: z.strictObject({}),
    async run(env) {
      const now = await hubCall(env, 'GET', '/api/now');
      if (now.status !== 200) return refusedBy(now);
      const entries = ((now.body?.entries ?? []) as NowItemView[]).map(entryOf);
      const note = now.body?.note as { text: string; until: string; by: string } | null | undefined;
      const lines = ((now.body?.lines ?? []) as { widget: string; text: string; from?: string; until: string; due?: string; owner?: string; dismissed?: true; script?: true }[]).map((l) => ({
        tile: l.widget,
        text: l.text,
        ...(l.from ? { from: l.from } : {}),
        until: l.until,
        ...(l.due ? { due: l.due } : {}),
        ...(l.owner ? { owner: l.owner } : {}),
        ...(l.dismissed ? { hidden: true } : {}),
        ...(l.script ? { by_script: true } : {}),
      }));
      const build = (kept: readonly unknown[], leftOut: number) => ({
        entries,
        note: note ? { text: note.text, until: note.until, by: note.by } : null,
        lines: kept,
        ...(leftOut > 0 ? { left_out: leftOut } : {}),
      });
      const kept = fitCount(lines, build);
      return marked(build(lines.slice(0, kept), lines.length - kept));
    },
  }),

  define({
    name: 'set_today_entry',
    title: 'Put a tile in Today',
    description: `Places a tile in the person's Today strip with a short reason, until a time. A tile already there is replaced; Today holds at most ${NOW_MAX_ENTRIES}. first puts it at the front.`,
    scope: 'board:write',
    annotations: hints(false, false, true, false),
    inputSchema: {
      type: 'object',
      properties: {
        tile: TILE_SCHEMA,
        reason: { type: 'string', maxLength: NOW_REASON_MAX, description: 'why it is in Today, in a few words' },
        until: { ...DATE_TIME, description: 'when it leaves Today: a date and time with its offset' },
        first: { type: 'boolean', description: 'put it at the front' },
      },
      required: ['tile', 'reason', 'until'],
      additionalProperties: false,
    },
    args: z.strictObject({ tile: tileArg, reason: z.string().max(NOW_REASON_MAX), until: dateTimeArg, first: z.boolean().optional() }),
    async run(env, args) {
      const tile = tileName(tileOf(env, args.tile));
      const now = await hubCall(env, 'GET', '/api/now');
      if (now.status !== 200) return refusedBy(now);
      const others = ((now.body?.entries ?? []) as NowItemView[]).filter((e) => e.widget !== tile).map((e) => ({ widget: e.widget, reason: e.reason, until: e.until }));
      if (others.length >= NOW_MAX_ENTRIES) return refused('today_full', `Today holds at most ${NOW_MAX_ENTRIES} tiles; remove one first (remove_today_entry)`);
      const entry = { widget: tile, reason: args.reason, until: args.until };
      const put = await hubCall(env, 'PUT', '/api/now', { entries: args.first ? [entry, ...others] : [...others, entry] });
      if (put.status !== 200) return refusedBy(put);
      return marked({ entries: ((put.body?.entries ?? []) as NowItemView[]).map(entryOf) });
    },
  }),

  define({
    name: 'remove_today_entry',
    title: 'Take a tile out of Today',
    description: 'Takes a tile out of the person\'s Today strip.',
    scope: 'board:write',
    annotations: hints(false, true, true, false),
    inputSchema: { type: 'object', properties: { tile: TILE_SCHEMA }, required: ['tile'], additionalProperties: false },
    args: z.strictObject({ tile: tileArg }),
    async run(env, args) {
      const tile = tileName(tileOf(env, args.tile));
      const removed = await hubCall(env, 'DELETE', `/api/now/${encodeURIComponent(tile)}`);
      if (removed.status !== 200) return refusedBy(removed);
      return marked({ entries: ((removed.body?.entries ?? []) as NowItemView[]).map(entryOf) });
    },
  }),

  define({
    name: 'set_today_note',
    title: 'Write the note in Today',
    description: `Writes the assistant's one-line note at the top of the person's Today strip (at most ${NOW_NOTE_MAX} characters of plain text), until a time; it replaces the note before.`,
    scope: 'board:write',
    annotations: hints(false, false, true, false),
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: NOW_NOTE_MAX, description: 'one line of plain text' },
        until: { ...DATE_TIME, description: 'when it goes: a date and time with its offset, at most 30 days ahead' },
      },
      required: ['text', 'until'],
      additionalProperties: false,
    },
    args: z.strictObject({ text: z.string().min(1).max(NOW_NOTE_MAX), until: dateTimeArg }),
    async run(env, args) {
      const put = await hubCall(env, 'PUT', '/api/now-note', { text: args.text, until: args.until });
      if (put.status !== 200) return refusedBy(put);
      const note = put.body?.note as { text: string; until: string; by: string };
      return plain({ note: { text: note.text, until: note.until, by: note.by } });
    },
  }),

  define({
    name: 'remove_today_note',
    title: 'Remove the note in Today',
    description: 'Removes the assistant\'s note at the top of the person\'s Today strip.',
    scope: 'board:write',
    annotations: hints(false, true, true, false),
    inputSchema: NONE,
    args: z.strictObject({}),
    async run(env) {
      const removed = await hubCall(env, 'DELETE', '/api/now-note');
      if (removed.status !== 200) return refusedBy(removed);
      return plain({ removed: true });
    },
  }),

  define({
    name: 'list_routines',
    title: 'List routines',
    description: 'The person\'s routines: what each asks the assistant, when it runs, whether it is on and allowed, its tile, its next and last run; and how many routine runs today has and may have.',
    scope: 'board:read',
    annotations: hints(true, false, true, false),
    inputSchema: NONE,
    args: z.strictObject({}),
    async run(env) {
      const list = await hubCall(env, 'GET', '/api/routines');
      if (list.status !== 200) return refusedBy(list);
      type RoutineView = {
        id: string;
        title: string;
        prompt: string;
        schedule: unknown;
        enabled: boolean;
        approved: boolean;
        widget: string | null;
        nextRun: string | null;
        lastRun: { at: string; ok: boolean | null; skipped?: string } | null;
      };
      const routines = ((list.body?.routines ?? []) as RoutineView[]).map((r) => ({
        id: r.id,
        title: r.title,
        prompt: shorten(r.prompt, ROUTINE_PROMPT_SHOWN),
        schedule: r.schedule,
        enabled: r.enabled,
        approved: r.approved,
        tile: r.widget,
        next_run: r.nextRun,
        last_run: r.lastRun ? { at: r.lastRun.at, ok: r.lastRun.ok, ...(r.lastRun.skipped ? { skipped: r.lastRun.skipped } : {}) } : null,
      }));
      const build = (kept: readonly unknown[], leftOut: number) => ({
        timezone: list.body?.timezone ?? 'UTC',
        runs_today: list.body?.runsToday ?? 0,
        daily_limit: list.body?.dailyLimit ?? 0,
        routines: kept,
        ...(leftOut > 0 ? { left_out: leftOut } : {}),
      });
      const kept = fitCount(routines, build);
      return marked(build(routines.slice(0, kept), routines.length - kept));
    },
  }),

  define({
    name: 'propose_routine',
    title: 'Propose a routine',
    description:
      'Proposes a routine: a prompt the person\'s own assistant runs on a schedule, daily at times (in the person\'s time zone) or every so many minutes. It runs only after the person allows it on the board. tile names the tile it keeps current; wants_write the shared tiles it asks to write.',
    scope: 'board:write',
    annotations: hints(false, false, false, false),
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: ROUTINE_TITLE_MAX },
        prompt: { type: 'string', minLength: 1, maxLength: ROUTINE_PROMPT_MAX, description: 'what the assistant is asked at every run' },
        schedule: {
          oneOf: [
            {
              type: 'object',
              properties: {
                kind: { const: 'daily' },
                times: { type: 'array', items: { type: 'string', pattern: HHMM }, minItems: 1, maxItems: ROUTINE_TIMES_MAX, description: 'times of the day as HH:MM' },
                days: { type: 'array', items: { enum: [...WEEKDAYS] }, minItems: 1, maxItems: 7, description: 'the days it runs; left out, every day' },
              },
              required: ['kind', 'times'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: { kind: { const: 'every' }, minutes: { type: 'integer', minimum: EVERY_MIN_MINUTES, maximum: EVERY_MAX_MINUTES } },
              required: ['kind', 'minutes'],
              additionalProperties: false,
            },
          ],
        },
        tile: { ...OWN_TILE_SCHEMA, description: 'the tile of the person\'s own it keeps current' },
        wants_write: { type: 'array', items: OWN_TILE_SCHEMA, maxItems: 50, description: 'shared tiles of the person\'s own it asks to write' },
        quiet: { type: 'boolean', description: 'an answer of nothing new stores no message (the default)' },
      },
      required: ['title', 'prompt', 'schedule'],
      additionalProperties: false,
    },
    args: z.strictObject({
      title: z.string().min(1).max(ROUTINE_TITLE_MAX),
      prompt: z.string().min(1).max(ROUTINE_PROMPT_MAX),
      schedule: z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('daily'),
          times: z.array(z.string().regex(new RegExp(HHMM))).min(1).max(ROUTINE_TIMES_MAX),
          days: z.array(z.enum(WEEKDAYS)).min(1).max(7).optional(),
        }),
        z.strictObject({ kind: z.literal('every'), minutes: z.number().int().min(EVERY_MIN_MINUTES).max(EVERY_MAX_MINUTES) }),
      ]),
      tile: ownTileArg.optional(),
      wants_write: z.array(ownTileArg).max(50).optional(),
      quiet: z.boolean().optional(),
    }),
    async run(env, args) {
      const made = await hubCall(env, 'POST', '/api/routines', {
        title: args.title,
        prompt: args.prompt,
        schedule: args.schedule,
        quiet: args.quiet,
        widget: args.tile,
        wantsWrites: args.wants_write,
      });
      if (made.status !== 201) return refusedBy(made);
      return plain({ id: made.body?.id, title: made.body?.title, waits_for_the_person: true });
    },
  }),

  define({
    name: 'ask_assistant',
    title: 'Ask the board\'s assistant',
    description:
      'Hands a request to the person\'s own assistant on their board, which can reach more of the board than these tools (files, its database, the web as the person set it). It takes seconds to minutes: this waits up to wait_seconds, and get_assistant_reply reads the answer later. A key makes a retry safe: the same key returns the same run.',
    scope: 'board:assistant',
    annotations: hints(false, true, false, true),
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 1, maxLength: MESSAGE_MAX, description: 'the request, in the person\'s words' },
        key: { type: 'string', pattern: KEY_PATTERN.source, description: '8 to 40 letters, digits, "-" and "_": the same key again returns the same run' },
        wait_seconds: WAIT_SCHEMA,
      },
      required: ['message'],
      additionalProperties: false,
    },
    args: z.strictObject({ message: z.string().min(1).max(MESSAGE_MAX), key: z.string().regex(KEY_PATTERN).optional(), wait_seconds: waitArg }),
    async run(env, args) {
      const { server, act } = env;
      const user = act.user;
      // The whole call, the wake and the wait for the answer together, is held at most MAX_WAIT_SECONDS.
      const deadline = Date.now() + MAX_WAIT_SECONDS * 1000;
      const left = () => Math.max(0, deadline - Date.now());
      const wait = (args.wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000;
      const text = args.message.trim();
      if (text === '') return refused('empty_message', 'the message is empty');
      if (text.startsWith('/')) return refused('commands_on_board_only', 'a message that starts with "/" is a command of the board, which the person gives on the board itself');
      const prefix = keyPrefix(act);
      // The same key again: the run it started, whatever goes on now.
      const taken = args.key ? await server.chat.byKey(user, prefix + args.key) : null;
      if (taken?.run) return replyOf(env, taken.run.id, Math.min(wait, left()));
      if (server.accounts.user(user)?.workspaceMode === 'hub') return refused('no_workspace', 'this board has no workspace of its own, so no assistant answers there; its data and Today still work');
      if (server.chat.runningRuns(user).length > 0 || server.checks.going(user)) {
        return refused('assistant_busy', 'one of the board\'s own runs is going right now; while it runs an app cannot message the assistant. Try again when it has finished');
      }
      if (!act.still()) return refused('invalid_token', ACCESS_ENDED);
      if (!env.asks.take(user)) return refused('too_many_messages', `apps may send the assistant at most ${ASKS_PER_HOUR} messages an hour; try again later`);
      const sent = await submitMessage(server, user, {
        conversation: 'assistant',
        text,
        attachments: [],
        key: prefix + (args.key ?? randomBytes(12).toString('base64url')),
        app: env.clientName,
        wakeMs: left(),
      });
      if (!sent.ok) return refused(sent.code, sent.message);
      if (!sent.body.run) return refused('not_sent', 'the board took this message as a command of its own; nothing went to the assistant');
      return replyOf(env, sent.body.run.id, Math.min(wait, left()));
    },
  }),

  define({
    name: 'get_assistant_reply',
    title: 'Get the assistant\'s answer',
    description: 'The status of a request ask_assistant handed to the board\'s assistant, and once it has ended its answer; waits up to wait_seconds for the end.',
    scope: 'board:assistant',
    annotations: hints(true, false, true, false),
    inputSchema: {
      type: 'object',
      properties: { run: { type: 'string', pattern: RUN_ID_PATTERN.source, description: 'the run ask_assistant returned' }, wait_seconds: WAIT_SCHEMA },
      required: ['run'],
      additionalProperties: false,
    },
    args: z.strictObject({ run: z.string().regex(RUN_ID_PATTERN), wait_seconds: waitArg }),
    async run(env, args) {
      return replyOf(env, args.run, (args.wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000);
    },
  }),
];

/** The tool of this name, or null. */
export function toolNamed(name: string): Tool | null {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

/** A tool as tools/list shows it. */
export function listing(tool: Tool): Record<string, unknown> {
  return { name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: { title: tool.title, ...tool.annotations } };
}

/** Whether `value` is nested more than `max` deep (an object or a list is one level), looked at without recursion. */
export function nestedDeeper(value: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length > 0) {
    const [at, depth] = stack.pop()!;
    if (at === null || typeof at !== 'object') continue;
    if (depth > max) return true;
    for (const item of Array.isArray(at) ? at : Object.values(at)) stack.push([item, depth + 1]);
  }
  return false;
}

/**
 * Runs a tool with the arguments an app sent: none while a page account the person manages is working
 * (Rule R), the arguments checked first, and never a payload over RESULT_MAX_CHARS.
 */
export async function callTool(tool: Tool, env: ToolEnv, raw: unknown): Promise<ToolResult> {
  if (managedRunGoing(env.server, env.act.user)) return refused('held_by_run', PAUSED_BY_MANAGED_RUN);
  if (nestedDeeper(raw, ARGS_DEPTH_MAX)) return refused('invalid_arguments', `the arguments are nested more than ${ARGS_DEPTH_MAX} deep`);
  const parsed = tool.args.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
    return refused('invalid_arguments', `${where}${issue?.message ?? 'the arguments do not fit the tool'}`);
  }
  const result = await tool.run(env, parsed.data as never);
  if (jsonChars(result.structuredContent) > RESULT_MAX_CHARS) return refused('result_too_large', 'the answer would be too large to send; ask for less');
  return result;
}
