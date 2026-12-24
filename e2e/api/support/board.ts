// What a runner uploads, and what the page gets of it.

import type { BoardResponse, BoardView, Problem, SharedResponse, SharedWidget } from './types.ts';
import type { World } from './world.ts';

/** Files of a small board, as a runner would upload them. */
export function boardFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'board.json': JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
    'theme.json': JSON.stringify({ version: 1, mode: 'dark' }),
    'widgets/todo/index.html': '<!doctype html><p>todo v1</p>',
    'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', refresh: { command: './refresh.mjs', every: '15m' } }),
    'widgets/notes/index.html': '<!doctype html><p>notes</p>',
    'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
    ...overrides,
  };
}

/** The body of a site's upload, as the runner makes it. */
export function siteUploadBody(upload: { commit: string | null; hash: string; manifestText: string; files: { path: string; bytes: Uint8Array }[] }): Uint8Array<ArrayBuffer> {
  const header = JSON.stringify({ version: 1, commit: upload.commit ?? '', hash: upload.hash, site: upload.manifestText, files: upload.files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return new Uint8Array(Buffer.concat([Buffer.from(`${header}\n`), ...upload.files.map((f) => f.bytes)]));
}

/** What the runner reports with every agent: the levels of internet it gives (here all of them), the way it runs it, and the models its CLI listed (none). */
export const RUNS_WITH = { internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] as string[] };

/** A runner's report with Claude Code signed in and Codex installed but not signed in. */
export const REPORT = {
  agents: {
    claude: { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '', ...RUNS_WITH },
    codex: { installed: true, version: '0.172.0', signedIn: false, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
    grok: { installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
  },
};

/** Claude Code is signed in in these people's workspaces, and answers their chat. */
export async function haveClaude(world: World, ...handles: string[]): Promise<void> {
  for (const handle of handles) {
    for (const [path, init] of [['/api/workspace/agents', { token: handle, body: REPORT }], ['/api/agents/active', { as: handle, body: { agent: 'claude' } }]] as const) {
      const put = await world.api('PUT', path, init);
      if (put.status !== 200) throw new Error(`${path} of ${handle}: ${put.text}`);
    }
  }
}

/** The workspace commits these files and uploads them, as the board it shows and as the one that others see. */
export async function publish(world: World, handle: string, files: Record<string, string> = boardFiles()): Promise<void> {
  for (const view of ['published', 'draft'] as const) await boardOf(world, handle, files, view);
}

/** The board that `as` gets of their workspace's upload of these files, with what the server found wrong with them. */
export async function boardOf(world: World, as: string, files: Record<string, string>, view: BoardView = 'draft'): Promise<BoardResponse> {
  const put = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: as, body: { commit: 'abc1234', files } });
  if (put.status !== 200) throw new Error(`the upload was refused: ${put.text}`);
  return (await world.api<BoardResponse>('GET', `/api/board?view=${view}`, { as })).body;
}

/** What the server makes of a board.json on a board with these tiles, and what it says against it: each problem's level and message. */
export async function checkedBoard(world: World, as: string, board: Record<string, unknown> | string, tiles: string[]): Promise<{ board: BoardResponse['board']; problems: Problem[]; messages: [string, string][] }> {
  const files: Record<string, string> = { 'board.json': typeof board === 'string' ? board : JSON.stringify({ version: 1, title: 'T', ...board }), 'theme.json': '{"version":1}' };
  for (const name of tiles) Object.assign(files, { [`widgets/${name}/index.html`]: `<p>${name}</p>`, [`widgets/${name}/widget.json`]: JSON.stringify({ version: 1, title: name }) });
  const seen = await boardOf(world, as, files);
  const problems = seen.problems.filter(({ file }) => file === 'board.json');
  return { board: seen.board, problems, messages: problems.map(({ level, message }) => [level, message]) };
}

/** The tile that its owner shows to `as`, such as `@alice/todo`. */
export async function shownTo(world: World, as: string, ref: string): Promise<SharedWidget> {
  const { widgets } = (await world.api<SharedResponse>('GET', '/api/shared', { as })).body;
  const tile = widgets.find((one) => one.ref === ref);
  if (!tile) throw new Error(`${ref} is not shown to ${as}`);
  return tile;
}
