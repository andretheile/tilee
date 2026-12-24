// The board that arranges itself each morning, server mode only (arranged.ts keeps the day's order):
//
//   GET    /api/workspace/arrange              a run of the assistant (a chat's or a routine's): the
//                                              summary of the person's board (`bin/board arrange`)
//   PUT    /api/workspace/runs/:run/arrange    the run of the routine marked `arranges`, switched on and
//                                              allowed, for its own run: { "order": [keys] }
//                                              (`bin/board arrange --order`)
//   DELETE /api/arranged                       the person (a session): today's order goes
//
// The summary is every top-level entry of the person's working board in their own order (phoneOrder):
// its key, title, the start of its description, size, for a folder its tiles' titles, what the hub
// knows of it (data stored, the last refresh, a set-up that waits), its entry and lines in Today (the
// tiles' own text, a shared tile's with its owner, as `bin/board now` has them) and the person's
// `collapsed` choice. Never a tile's data, never another person's data: of a shared tile only its
// title, its owner and its lines in Today, which the person sees too.
//
// The order changes nothing but itself: not board.json, not `phone`, not `collapsed`, not the page.
// The hub checks it: each key a top-level entry of the board, once, at most BOARD_MAX_WIDGETS; the
// entries left out follow in the person's own order; an entry that waits for the person, as far as the
// hub knows it (a set-up that waits, a failed refresh), stands first whatever the run sent, in the run's
// order among them; at most ARRANGE_WRITES_PER_DAY orders a day. The person's open pages hear `board`.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { tileRunInfos } from './connectors-api.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { todayOf } from './now-api.ts';
import { PROJECT } from './projects.ts';
import { refreshStatus } from './refresh-status.ts';
import { secretNames } from './secret-reports.ts';
import { settingsStepDone, setupAction, setupDone } from './shared/setup.ts';
import {
  manifestTitle,
  ARRANGE_DESCRIPTION_MAX,
  ARRANGE_WRITES_PER_DAY,
  BOARD_MAX_WIDGETS,
  entryKey,
  folderName,
  folderTiles,
  isFolder,
  parseWidgetRef,
  phoneOrder,
  type ArrangeEntry,
  type ArrangeResponse,
  type ArrangeSummary,
  type ArrangeTileState,
} from './shared/types.ts';

/** A text the tile brings, cut to `max` characters. */
function cut(text: string, max: number): string {
  const chars = [...text.trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * Every top-level entry of the user's working board, in their own order, with what the hub knows of
 * it: the summary's entries. The arranging command decides from the same entries which wait.
 */
async function arrangeEntries(ctx: HubContext, server: ServerParts, user: string): Promise<ArrangeEntry[]> {
  const { board, widgets } = await ctx.boards.load(user, 'draft');
  const withData = new Set(await ctx.store.widgetsWithData(user));
  const setupMarks = await ctx.store.setupMarks(user, Object.keys(widgets).filter((name) => (widgets[name]!.manifest.setup ?? []).length > 0));
  const records = await server.accountRecords.of(user);
  const statuses = refreshStatus(records);
  const atConnector = await tileRunInfos(server, user);
  const workspaceSecrets = new Set((secretNames(records) ?? []).map((s) => s.name));
  const projects = new Map(records.all(PROJECT).map((p) => [p.name, server.projects.settingsSummary(records, p)]));
  const today = await todayOf(ctx, user);
  const nowEntries = ctx.nowZone.list(today.texts);

  const lang = server.accounts.language(user) ?? 'en';
  const titleOf = (widget: string): string => {
    const own = widgets[widget]?.manifest;
    return (parseWidgetRef(widget) ? today.tiles.get(widget)?.title : own && manifestTitle(own, lang)) ?? widget;
  };

  /** What the hub knows of one of the user's own tiles; a shared one says nothing of its owner's data. */
  const stateOf = (widget: string): ArrangeTileState => {
    if (parseWidgetRef(widget)) return {};
    const state: ArrangeTileState = { data: withData.has(widget) };
    const manifest = widgets[widget]?.manifest;
    if (!manifest) return state;
    if (manifest.refresh) {
      const status = statuses[widget];
      state.refresh = { ok: status?.ok ?? null, at: status?.lastRun ?? null };
    }
    const steps = manifest.setup ?? [];
    if (steps.length > 0) {
      const done = setupDone(setupMarks.get(widget) ?? null);
      const connector = atConnector.get(widget)?.connectorId;
      const secrets = connector ? new Set(server.connectors.secrets(connector).map((s) => s.name)) : workspaceSecrets;
      const open = steps.some((step) => {
        const action = setupAction(step.does);
        if (action?.kind === 'settings') return !settingsStepDone(manifest.project ? projects.get(manifest.project) : undefined);
        return !done.has(step.id) && !(action?.kind === 'secret' && secrets.has(action.name));
      });
      if (open) state.setupWaits = true;
    }
    return state;
  };
  const waits = (state: ArrangeTileState) => state.setupWaits === true || state.refresh?.ok === false;
  const linesOf = (names: readonly string[]) =>
    today.lines
      .filter((line) => names.includes(line.widget) && !line.dismissed)
      .map((line) => ({ text: line.text, ...(line.from ? { from: line.from } : {}), until: line.until, ...(line.owner !== undefined ? { owner: line.owner } : {}) }));
  const todayEntry = (names: readonly string[]) => {
    const entry = nowEntries.find((e) => names.includes(e.widget));
    return entry ? { reason: entry.reason, until: entry.until, by: entry.by } : undefined;
  };

  return phoneOrder(board.pinned).map((entry): ArrangeEntry => {
    const key = entryKey(entry);
    const size = { w: entry.w, h: entry.h };
    if (isFolder(entry)) {
      const tiles = folderTiles(entry).map((t) => t.widget);
      const states = tiles.map(stateOf);
      const own = states.filter((s) => s.data !== undefined);
      const state: ArrangeTileState = own.length > 0 ? { data: own.some((s) => s.data) } : {};
      const runs = states.map((s) => s.refresh).filter((r) => r !== undefined);
      const failed = runs.filter((r) => r.ok === false).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
      const latest = [...runs].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
      if (failed[0]) state.refresh = failed[0];
      else if (latest[0]) state.refresh = latest[0];
      if (states.some((s) => s.setupWaits)) state.setupWaits = true;
      const lines = linesOf(tiles);
      const inToday = todayEntry(tiles);
      return {
        key,
        title: folderName(entry, (w) => titleOf(w)),
        size,
        tiles: tiles.map(titleOf),
        ...state,
        waits: states.some(waits),
        ...(inToday ? { today: inToday } : {}),
        ...(lines.length > 0 ? { lines } : {}),
      };
    }
    const widget = entry.widget;
    const ref = parseWidgetRef(widget);
    const state = stateOf(widget);
    const description = ref ? undefined : widgets[widget]?.manifest.description;
    const owner = ref ? today.tiles.get(widget)?.owner : undefined;
    const lines = linesOf([widget]);
    const inToday = todayEntry([widget]);
    return {
      key,
      title: titleOf(widget),
      ...(description?.trim() ? { description: cut(description, ARRANGE_DESCRIPTION_MAX) } : {}),
      size,
      ...(owner !== undefined ? { owner } : {}),
      ...state,
      waits: waits(state),
      ...(inToday ? { today: inToday } : {}),
      ...(lines.length > 0 ? { lines } : {}),
      ...(entry.collapsed !== undefined ? { collapsed: entry.collapsed } : {}),
    };
  });
}

/**
 * The day's order from what a run sent: the sent keys, then those left out in the person's own order,
 * and of all of them those that wait for the person first, in that order among them. `moved` are the
 * waiting entries that now stand elsewhere than the run's order (sent, then left out) put them.
 */
function arrangedOrder(entries: readonly ArrangeEntry[], sent: readonly string[]): { order: string[]; moved: string[] } {
  const asked = [...sent, ...entries.map((e) => e.key).filter((key) => !sent.includes(key))];
  const waiting = new Set(entries.filter((e) => e.waits).map((e) => e.key));
  const order = [...asked.filter((key) => waiting.has(key)), ...asked.filter((key) => !waiting.has(key))];
  return { order, moved: order.filter((key, i) => waiting.has(key) && asked[i] !== key) };
}

const orderSchema = z
  .object({
    order: z
      .array(z.string({ error: 'each key is text' }).max(120, { error: 'a key has at most 120 characters' }), { error: 'order is a list of the entries\' keys' })
      .max(BOARD_MAX_WIDGETS, { error: `order names at most ${BOARD_MAX_WIDGETS} entries` }),
  })
  .strict();

export function registerArrangeRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { arranged, routines } = server;

  /** The run of the assistant (a chat's or a routine's) that asks, or the answer that refuses it. */
  const assistantRun = (c: Context<Env>, what: string) => {
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run) return apiError(c, 403, 'run_token_required', `${what} is for a run of the assistant, with its run token`);
    if (run.mode !== 'assistant') return apiError(c, 403, 'not_for_builder', `${what} is the assistant's; a builder's run does not arrange the board`);
    return run;
  };

  app.get('/api/workspace/arrange', async (c) => {
    const run = assistantRun(c, 'the summary of the board');
    if (run instanceof Response) return run;
    const user = c.get('user');
    const today = await ctx.store.today(user);
    const answer: ArrangeSummary = {
      today: arranged.today(user),
      timezone: routines.timezone(user),
      entries: await arrangeEntries(ctx, server, user),
      arranged: arranged.shown(user, today),
      writesLeft: arranged.writesLeft(user, today),
    };
    return c.json(answer);
  });

  app.put(
    '/api/workspace/runs/:run/arrange',
    bodyMax(32 * 1024, 'the body may have at most 32 KB'),
    async (c) => {
      const run = assistantRun(c, 'bin/board arrange --order');
      if (run instanceof Response) return run;
      if (c.req.param('run') !== run.id) return apiError(c, 404, 'unknown_run', 'there is no such run');
      const user = c.get('user');
      const routine = run.routine ? routines.get(await server.accountRecords.of(user), run.routine) : null;
      if (!routine || !routine.arranges || !routine.enabled || !routine.approved) {
        return apiError(
          c,
          403,
          'not_arranging',
          'only a run of the routine the user chose to arrange the board sends an order, while that routine is switched on and allowed; nothing was changed',
        );
      }
      const body = await readBody(c, orderSchema);
      if (body instanceof Response) return body;
      const entries = await arrangeEntries(ctx, server, user);
      const keys = new Set(entries.map((e) => e.key));
      const seen = new Set<string>();
      for (const key of body.order) {
        if (!keys.has(key)) return apiError(c, 400, 'unknown_entry', `"${key}" is no entry of the board (bin/board arrange lists their keys); nothing was changed`);
        if (seen.has(key)) return apiError(c, 400, 'doubled_entry', `"${key}" is named twice; name each entry once; nothing was changed`);
        seen.add(key);
      }
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      const { order, moved } = arrangedOrder(entries, body.order);
      const stored = await arranged.set(user, order, run.id, { id: routine.id, title: routine.title });
      if (!stored.ok) {
        return apiError(c, 429, 'arrange_limit', `the board was arranged ${ARRANGE_WRITES_PER_DAY} times today already, as often as a day allows; today's order stands`);
      }
      ctx.bus.publish(user, { event: 'board', data: {} });
      const answer: ArrangeResponse = { arranged: stored.arranged, movedFirst: moved, writesLeft: stored.writesLeft };
      return c.json(answer);
    },
  );

  app.delete('/api/arranged', async (c) => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'session_only', "only the person takes back their own order of the board");
    const user = c.get('user');
    const dropped = await arranged.drop(user);
    if (dropped) ctx.bus.publish(user, { event: 'board', data: {} });
    return c.json({ dropped });
  });
}
