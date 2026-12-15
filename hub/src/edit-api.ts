// Editing the board from the page, server mode only: the user's new layout or
// theme goes to the runner as a `board-edit` trigger, and the runner writes it into the repo and
// commits it, so that it is part of the history. Only a session may do this (auth.ts): the builder
// changes the files itself, and a workspace or run token is refused here.
//
// The hub checks the edit with the rules of board.json and theme.json, strictly: what the page sends
// is written into the repo as it is, so anything a file would only get a warning for is refused.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { authEnded, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { applyHubLayout, applyHubPageLayout, applyHubTheme, isHubNativeBoard, removeFromHubBoard, type HubAnswer } from './hub-board.ts';
import { apiError } from './http.ts';
import { sharedWidget } from './shares.ts';
import { allPinnedWidgets, BOARD_MAX_WIDGETS, countTiles, hasPinnedWidget, isFolder, normalizePinnedEntry, parseWidgetRef, WIDGET_NAME_PATTERN, type PinnedEntry, type PinnedTile, type Problem } from './shared/types.ts';
import { checkThemeBody, isPlainObject, validateBoard } from './validate.ts';

// said-ignore: the page shows its own sentence for each code (shell/src/i18n/errors.ts)
const BEFORE_FOLDERS = 'the board cannot be arranged until your workspace has started with the current version; a workspace on your own computer takes it once you update it there';
// said-ignore: as above
const RUNNER_BEFORE_FOLDERS = 'folders cannot be arranged until your workspace runs the current version; a workspace on your own computer takes it once you update it there';

/** At most this many tiles: the widget limit of a snapshot. */
const LAYOUT_MAX_TILES = BOARD_MAX_WIDGETS;

/**
 * The answer to an edit of a board that lives on the hub: 202 with
 * the outcome the page also gets as its `trigger` event, `applied: "hub"` and the new state's id (null
 * when nothing changed); the hub's refusal; 401/403 when the session's right ended while the edit
 * waited. Null when the board is not the hub's (any more): the edit then goes to the workspace.
 */
export function answerHub(c: Context<Env>, ctx: HubContext, answer: HubAnswer, extra: Record<string, unknown> = {}): Response | null {
  switch (answer.kind) {
    case 'not_hub':
      return null;
    case 'ended':
      return authEnded(ctx, c);
    case 'refused':
      return apiError(c, answer.status, answer.code, answer.message);
    case 'done':
      return c.json({ trigger: answer.trigger, outcome: answer.outcome, applied: 'hub', revision: answer.revision, ...extra }, 202);
  }
}

/** 60 edits a minute of a board on the hub, per account, all paths together; counted before the work. */
export function tooManyHubEdits(c: Context<Env>, ctx: HubContext, user: string): Response | null {
  const boards = ctx.server!.hubBoards;
  if (boards.edits.take(user)) return null;
  c.header('Retry-After', String(Math.max(1, Math.ceil(boards.edits.retryAfterMs(user) / 1000))));
  return apiError(c, 429, 'too_many_requests', 'at most 60 changes a minute to a board on the hub; try again in a moment');
}

export function registerEditRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const limit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body may have at most 64 KB') });
  const offline = (c: Context) => apiError(c, 409, 'workspace_offline', 'the workspace is not connected; start it and try again');

  const json = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      return undefined;
    }
  };

  app.put('/api/layout', limit, async (c) => {
    const raw = await json(c);
    // The page's own arrangement: { "page": { "pinned" } }, or { "page": null }
    // to drop it so that the page follows the board's order again.
    if (isPlainObject(raw) && 'page' in raw) {
      if (!ctx.config.pages) return apiError(c, 409, 'pages_off', 'this server has no pages (PAGES is off)');
      return pageLayout(c, raw);
    }
    if (!isPlainObject(raw) || !Array.isArray(raw.pinned) || Object.keys(raw).some((key) => key !== 'pinned')) {
      return apiError(c, 400, 'invalid_layout', 'expected { "pinned": [{ "widget", "x", "y", "w", "h" }] } or { "page": { "pinned": [...] } }');
    }
    if (raw.pinned.length > LAYOUT_MAX_TILES) return apiError(c, 400, 'invalid_layout', `at most ${LAYOUT_MAX_TILES} tiles`);
    // The tiles of folders count with the tiles, before any is looked at.
    if (countTiles(raw.pinned) > LAYOUT_MAX_TILES) return apiError(c, 400, 'invalid_layout', `at most ${LAYOUT_MAX_TILES} tiles including the tiles of folders`);
    const user = c.get('user');
    const draft = await ctx.boards.load(user, 'draft');
    // A board the hub holds with a tile of the shape from before folders shows that tile without its
    // others: a layout of the page would take them off the board, so none is taken until the board has
    // folders (the workspace's start writes them).
    if (draft.problems.some((p) => p.messageSaid?.code === 'problem.topic_shape')) {
      return apiError(c, 409, 'board_before_folders', BEFORE_FOLDERS);
    }
    // The rules of board.json, against the widgets in the draft.
    const problems: Problem[] = [];
    const board = validateBoard({ version: 1, title: draft.board.title, pinned: raw.pinned }, { dirs: new Set(draft.widgetDirs) }, problems);
    const first = problems[0];
    if (first) {
      return apiError(c, 400, 'invalid_layout', first.message.replace(/; (the tile is|the folder is|it is) not shown$/, '').replace(/; it is ignored(, and the page makes the folder's cover)?$/, '').replace(/ is not a known field and is ignored$/, ' is not a known field'));
    }
    // A widget someone shares may stay where it is (on its own or in a folder), or be placed while shared.
    for (const widget of allPinnedWidgets(board.pinned)) {
      const ref = parseWidgetRef(widget);
      if (!ref || hasPinnedWidget(draft.board.pinned, widget)) continue;
      if (!(await sharedWidget(ctx, user, ref.owner, ref.name))) {
        return apiError(c, 400, 'invalid_layout', `${widget} is not shared with you`);
      }
    }
    // Written as the runner writes them: a tile's five fields, a folder's own.
    const pinned: PinnedEntry[] = board.pinned.map(normalizePinnedEntry);
    // A board that lives on the hub is edited by the hub itself, folders and
    // all: no runner is asked.
    if (isHubNativeBoard(server, user)) {
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      const answered = answerHub(c, ctx, await applyHubLayout(ctx, user, pinned, c.get('stillAuthorized')));
      if (answered) return answered;
    }
    // A sleeping workspace is woken, and the edit waits for it.
    await server.sleep.awake(user, 'edit');
    // A runner that does not say it knows folders would drop them from board.json.
    if (pinned.some(isFolder) && server.triggers.isOnline(user) && !server.triggers.knows(user, 'folders')) {
      return apiError(c, 409, 'runner_before_folders', RUNNER_BEFORE_FOLDERS);
    }
    const trigger = server.triggers.send(user, { type: 'board-edit', layout: { pinned } });
    if (!trigger) return offline(c);
    return c.json({ trigger: trigger.id }, 202);
  });

  /** The page's arrangement: the owner's own widgets in the draft, no references, no overlaps. */
  const pageLayout = async (c: Context<Env>, raw: Record<string, unknown>): Promise<Response> => {
    const user = c.get('user');
    if (Object.keys(raw).length !== 1) return apiError(c, 400, 'invalid_layout', 'the body is { "pinned" } or { "page" }');
    let nextPage: PinnedTile[] | null = null;
    if (raw.page !== null) {
      const page = raw.page;
      if (!isPlainObject(page) || !Array.isArray(page.pinned) || Object.keys(page).some((key) => key !== 'pinned')) {
        return apiError(c, 400, 'invalid_layout', 'page must be { "pinned": [{ "widget", "x", "y", "w", "h" }] } or null');
      }
      if (page.pinned.length > LAYOUT_MAX_TILES) return apiError(c, 400, 'invalid_layout', `at most ${LAYOUT_MAX_TILES} tiles`);
      const draft = await ctx.boards.load(user, 'draft');
      const problems: Problem[] = [];
      const board = validateBoard({ version: 1, title: draft.board.title, page: { pinned: page.pinned } }, { dirs: new Set(draft.widgetDirs) }, problems);
      const first = problems[0];
      if (first) {
        return apiError(c, 400, 'invalid_layout', first.message.replace(/; (the tile is|it is) not shown( there)?$/, '').replace(/, so it is not shown there$/, '').replace(/ is not a known field and is ignored$/, ' is not a known field'));
      }
      nextPage = (board.page?.pinned ?? []).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }));
    }
    if (isHubNativeBoard(server, user)) {
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      const answered = answerHub(c, ctx, await applyHubPageLayout(ctx, user, nextPage, c.get('stillAuthorized')));
      if (answered) return answered;
    }
    await server.sleep.awake(user, 'edit');
    const trigger = server.triggers.send(user, { type: 'board-edit', page: nextPage === null ? null : { pinned: nextPage } });
    if (!trigger) return offline(c);
    return c.json({ trigger: trigger.id }, 202);
  };

  app.put('/api/theme', limit, async (c) => {
    const check = checkThemeBody(await json(c));
    if (!check.ok) return apiError(c, 400, 'invalid_theme', check.message);
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) {
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      const answered = answerHub(c, ctx, await applyHubTheme(ctx, user, check.theme, c.get('stillAuthorized')));
      if (answered) return answered;
    }
    await server.sleep.awake(user, 'edit');
    const trigger = server.triggers.send(user, { type: 'board-edit', theme: check.theme });
    if (!trigger) return offline(c);
    return c.json({ trigger: trigger.id }, 202);
  });

  // A widget is removed from a board that lives on the hub, its folder
  // with it; its data stays 7 days. A workspace's widgets are removed by its builder (or by hand).
  app.delete('/api/widgets/:name', async (c) => {
    const name = c.req.param('name') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    const user = c.get('user');
    if (!isHubNativeBoard(server, user)) {
      return apiError(c, 409, 'workspace_board', "this board is its workspace's: its builder removes a widget's folder (the page takes a tile off the board)");
    }
    const limited = tooManyHubEdits(c, ctx, user);
    if (limited) return limited;
    const answered = answerHub(c, ctx, await removeFromHubBoard(ctx, user, name, c.get('stillAuthorized')));
    return answered ?? apiError(c, 409, 'workspace_board', "this board is its workspace's: its builder removes a widget's folder (the page takes a tile off the board)");
  });
}
