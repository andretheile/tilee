// A server whose people have a tile that names scripts at the two hosts of code (code-hosts.ts). A test says
// what the hosts have, stores pages, and loads scripts from the tiles' origin as a frame does.

import { boardFiles } from './board.ts';
import { at, codeHosts } from './code-hosts.ts';
import type { Answer, GalleryStandIn } from './gallery-stand-in.ts';
import type { BoardResponse, BoardView } from './types.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** Paths of a package that differ by their number. */
export const numbered = (name: string, count: number): string[] => Array.from({ length: count }, (_, i) => `/npm/${name}@1.0.0/${name}${i}.js`);

/** A script that names these paths of its host in turn. */
export const importing = (...paths: string[]): string => `${paths.map((path) => `import "${path}";`).join('\n')}\nexport {};\n`;

/** A tile's page that loads these addresses, or paths at their host. */
export function pageWith(...scripts: string[]): string {
  const tags = scripts.map((script) => (script.startsWith('/') && !script.startsWith('//') ? at(script) : script)).map((address) => (address.endsWith('/+esm') ? `<script type="module">import * as m from '${address}'; window.m = m;</script>` : `<script src="${address}"></script>`));
  return `<!doctype html><html><head><meta charset="utf-8">${tags.join('\n')}</head><body><p>a tile</p></body></html>\n`;
}

/** The files of one more tile of a board, whose page loads these. */
export const tileWith = (name: string, ...scripts: string[]): Record<string, string> => ({
  [`widgets/${name}/index.html`]: pageWith(...scripts),
  [`widgets/${name}/widget.json`]: JSON.stringify({ version: 1, title: name }),
});

/** What a board says of a script that its tile goes without. */
export interface Missing {
  level: string;
  /** What is wrong, and why, by the codes of their sentences. */
  code: string;
  reason?: string;
  message: string;
}

export class TileLibraries {
  readonly #hosts: GalleryStandIn;
  readonly world: World;

  private constructor(hosts: GalleryStandIn, world: World) {
    this.#hosts = hosts;
    this.world = world;
  }

  /** The hosts, and a server on which these people are. */
  static async start(people: string[] = ['alice', 'bob'], options: WorldOptions = {}): Promise<TileLibraries> {
    const hosts = await codeHosts();
    const world = await createWorld({ reach: hosts.reach, ...options });
    if (people.length > 0) await world.addUsers(...people);
    return new TileLibraries(hosts, world);
  }

  /** The hosts have these scripts from now on, each with this text or answer, or with a text of its own. */
  have(paths: string | string[], answer?: Answer): void {
    for (const path of [paths].flat()) this.#hosts.answers.set(path, answer ?? `export const path = ${JSON.stringify(path)};\n`);
  }

  haveNoMore(path: string): void {
    this.#hosts.answers.delete(path);
  }

  text(path: string): Answer | undefined {
    return this.#hosts.answers.get(path);
  }

  /** What was asked of the hosts so far. */
  get requests(): GalleryStandIn['requests'] {
    return this.#hosts.requests;
  }

  /** How often this path was asked of its host. */
  asked(path: string): number {
    return this.requests.filter((request) => request.path === path).length;
  }

  /** The person's workspace stores a board whose tile `todo` has this page, with more tiles if `more` has them. */
  async uploads(who: string, page: string, view: BoardView = 'draft', more: Record<string, string> = {}): Promise<void> {
    const put = await this.world.api('PUT', `/api/workspace/snapshot/${view}`, { token: who, body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page, ...more }) } });
    if (put.status !== 200) throw new Error(`the upload was refused: ${put.text}`);
  }

  /** So does it, and what the page names is fetched, as far as it is. */
  async stores(who: string, page: string, view?: BoardView, more?: Record<string, string>): Promise<void> {
    await this.uploads(who, page, view, more);
    await this.world.settled();
  }

  async board(who: string): Promise<BoardResponse> {
    const answer = await this.world.api<BoardResponse>('GET', '/api/board', { as: who });
    if (answer.status !== 200) throw new Error(`no board: ${answer.text}`);
    await this.world.settled();
    return answer.body;
  }

  /** What the person's board says of scripts that their tiles go without. */
  async missing(who: string): Promise<Missing[]> {
    return (await this.board(who)).problems.flatMap(({ level, message, messageSaid }) => {
      const code = messageSaid?.code ?? '';
      const reason = messageSaid?.values?.reason as { code?: string } | undefined;
      return code.startsWith('problem.library_') ? [{ level, code: code.slice('problem.library_'.length), ...(reason?.code ? { reason: reason.code } : {}), message }] : [];
    });
  }

  /** A script as the frame of a tile loads it, from the tiles' origin. */
  loads(path: string, headers: Record<string, string> = {}, { method = 'GET', from }: { method?: string; from?: string } = {}): Promise<Response> {
    return this.world.widget(path, { headers: { 'sec-fetch-dest': 'script', ...headers }, from }, method);
  }

  /** The statuses with which these scripts are answered. */
  async statuses(...paths: string[]): Promise<number[]> {
    const statuses: number[] = [];
    for (const path of paths) {
      const answer = await this.loads(path);
      await answer.arrayBuffer();
      statuses.push(answer.status);
    }
    return statuses;
  }

  /** The paths that the server has something noted for, with their state. */
  noted(): Record<string, string> {
    const rows = this.world.db.prepare('SELECT path, state FROM tile_library_files ORDER BY path').all() as { path: string; state: string }[];
    return Object.fromEntries(rows.map(({ path, state }) => [path, state]));
  }

  async close(): Promise<void> {
    await this.world.close();
    await this.#hosts.close();
  }
}
