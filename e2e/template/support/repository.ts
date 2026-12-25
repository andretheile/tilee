// A workspace's repository in a folder of its own, made of the template, and its bin/board as somebody in it runs it.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';

export const TEMPLATE = fileURLToPath(new URL('../../../workspace-template', import.meta.url));

/** The text of a file of the template. */
export const ofTemplate = (file: string): string => fs.readFileSync(path.join(TEMPLATE, file), 'utf8');

/** A server that nobody answers for: what the command says of the files alone. */
export const NO_HUB = { BOARD_HUB_URL: 'http://127.0.0.1:9' };

export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

const made: string[] = [];

/** A new empty folder, by the path that has no link in it, gone at the end of the test file. */
export function newFolder(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-template-')));
  made.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

export class Repository {
  readonly dir = newFolder();
  /** What the command finds in its environment beside that of the tests: where the server is, and as whom it asks. */
  env: NodeJS.ProcessEnv = NO_HUB;

  /** All of the template, as a new workspace has it. */
  static ofTemplate(): Repository {
    const repository = new Repository();
    fs.cpSync(TEMPLATE, repository.dir, { recursive: true });
    return repository;
  }

  /** The command alone, with a board of these tiles, each three rows high and below the one before, or with this board.json. */
  static of(tiles: Record<string, Tile>, board: unknown = pinning(Object.keys(tiles))): Repository {
    const repository = new Repository();
    repository.write('bin/board', ofTemplate('bin/board'), 0o755);
    repository.write('board.json', JSON.stringify(board));
    repository.write('theme.json', '{"version":1}');
    for (const [name, tile] of Object.entries(tiles)) repository.tile(name, tile);
    return repository;
  }

  /** The template with three tiles side by side: a page that never changes, and two of its examples. */
  static withTiles(): Repository {
    const repository = Repository.ofTemplate();
    for (const example of ['todo', 'weather']) fs.cpSync(path.join(TEMPLATE, 'examples', example), path.join(repository.dir, 'widgets', example), { recursive: true });
    repository.tile('welcome', { manifest: { title: 'Welcome', description: 'Explains the board to a new user. Static, no data.', size: { w: 3, h: 3 } }, html: '<!doctype html>\n<html>\n<body>\n<p>Welcome to your board.</p>\n</body>\n</html>\n' });
    repository.board((board) => (board.pinned = [{ widget: 'welcome', x: 0, y: 0, w: 3, h: 3 }, { widget: 'weather', x: 3, y: 0, w: 4, h: 3 }, { widget: 'todo', x: 7, y: 0, w: 3, h: 3 }]));
    return repository;
  }

  write(file: string, text: string, mode = 0o644): void {
    const at = path.join(this.dir, file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, text);
    fs.chmodSync(at, mode);
  }

  read(file: string): string {
    return fs.readFileSync(path.join(this.dir, file), 'utf8');
  }

  has(file: string): boolean {
    return fs.existsSync(path.join(this.dir, file));
  }

  remove(file: string): void {
    fs.rmSync(path.join(this.dir, file), { recursive: true });
  }

  /** Writes a tile: its widget.json, its page, and its scripts, which may be run. */
  tile(name: string, { manifest = {}, html = `<!doctype html><p>${name}</p>`, scripts = {} }: Tile = {}): void {
    this.write(`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, ...manifest }));
    if (html !== null) this.write(`widgets/${name}/index.html`, html);
    for (const [file, text] of Object.entries(scripts)) this.write(`widgets/${name}/${file}`, text, 0o755);
  }

  /** Changes board.json. */
  board(change: (board: any) => void): void {
    const board = JSON.parse(this.read('board.json'));
    change(board);
    this.write('board.json', JSON.stringify(board, null, 2));
  }

  /** The files that a workspace uploads of its board: board.json, theme.json, and each tile's widget.json and page. */
  uploaded(): Record<string, string> {
    const tiles = this.has('widgets') ? fs.readdirSync(path.join(this.dir, 'widgets')) : [];
    const files = ['board.json', 'theme.json', ...tiles.flatMap((name) => ['widget.json', 'index.html'].map((file) => `widgets/${name}/${file}`))];
    return Object.fromEntries(files.filter((file) => this.has(file)).map((file) => [file, this.read(file)]));
  }

  /** Runs bin/board, whatever it ends with. */
  run(args: readonly string[], { input, env = {} }: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Ran> {
    // Nothing of a workspace that the tests themselves run in, nor whom this machine trusts out there.
    const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:BOARD_|PG|PIP_|SSL_CERT|REQUESTS_CA)/.test(name)));
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(this.dir, 'bin/board'), ...args], { cwd: this.dir, env: { ...own, ...this.env, ...env } });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
      child.on('close', (status) => resolve({ status, stdout, stderr }));
      // One that ends without reading what it is given is no fault of the test's.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  /** The lines of `bin/board check` about these files, without a server. */
  async checked(about: string | RegExp): Promise<string[]> {
    const { stdout, stderr } = await this.run(['check'], { env: NO_HUB });
    return `${stdout}${stderr}`.split('\n').filter((line) => (typeof about === 'string' ? line.includes(about) : about.test(line)));
  }
}

export interface Tile {
  manifest?: Record<string, unknown>;
  /** null: it has none. */
  html?: string | null;
  scripts?: Record<string, string>;
}

const pinning = (tiles: string[]) => ({ version: 1, title: 'Test', pinned: tiles.map((widget, i) => ({ widget, x: 0, y: i * 3, w: 4, h: 3 })) });
