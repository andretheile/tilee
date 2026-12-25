// A program outside that publishes tiles and sites into somebody's account, and the workspace that takes them.

import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { boardFiles, publish } from './board.ts';
import { triggers } from './connector-world.ts';
import type { MadeSourceResponse, PublishSource, SourcePublish, SourcesResponse } from './types.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, RequestInit, World } from './world.ts';

export const PAGE = '<!doctype html><p id="v">Budget</p>';
export const TILE = { version: 1, title: 'Budget', size: { w: 4, h: 3 } };
export const SITE = { version: 1, title: 'Simulator', entry: 'index.html' };
export const SITE_FILES: Record<string, string | Uint8Array> = {
  'index.html': '<!doctype html><title>Simulator</title><script type="module" src="./assets/main.js"></script>',
  'assets/main.js': 'document.title += "!";',
  'assets/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 255]),
};
export const COMMIT = 'c'.repeat(40);

/** What a tile is published as; `more` is what else the body says, such as `data`. */
export function tileBody({ page = PAGE, manifest = TILE, ...more }: { page?: string; manifest?: object; [field: string]: unknown } = {}): string {
  return JSON.stringify({ files: { 'index.html': page, 'widget.json': JSON.stringify(manifest) }, version: 'abc1234', ...more });
}

/** What a site is published as: a line that names its files, and then their bytes. `more` is what else that line says. */
export function siteBody(files: Record<string, string | Uint8Array> = SITE_FILES, more: Record<string, unknown> = {}): Buffer {
  const bytes = Object.entries(files).map(([path, content]) => [path, Buffer.from(content)] as const);
  const line = { version: 'build-17', site: JSON.stringify(SITE), files: bytes.map(([path, { length }]) => ({ path, size: length })), ...more };
  return Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), ...bytes.map(([, content]) => content)]);
}

/** A body that says how long it is, whatever comes of it. */
export const announced = (bytes: number): RequestInit => ({ headers: { 'content-length': String(bytes) } });

type Body = NonNullable<RequestInit['raw']>;

/** The program outside: it has a source's token, and nothing else. */
export class Publisher {
  readonly source: PublishSource;
  readonly token: string;
  readonly #world: World;

  constructor(world: World, { source, token }: MadeSourceResponse) {
    this.#world = world;
    this.source = source;
    this.token = token;
  }

  /** A person lets one in, which may publish a tile `budget` and a site `simulator` unless they say otherwise. */
  static async of(world: World, as: string, wanted: Record<string, unknown> = {}): Promise<Publisher> {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as, body: { name: 'budget-repo', widgets: ['budget'], sites: ['simulator'], place: true, ends: null, ...wanted } });
    expect(made.status, made.text).toBe(201);
    return new Publisher(world, made.body);
  }

  tile(name = 'budget', body: Body = tileBody(), init?: RequestInit): Promise<Answer<any>> {
    return this.#sends(`widgets/${name}`, body, init);
  }

  /** What a tile that it published holds from now on. */
  holds(name: string, body: Body, init?: RequestInit): Promise<Answer<any>> {
    return this.#sends(`widgets/${name}/data`, body, init);
  }

  site(name = 'simulator', body: Body = siteBody() as Uint8Array<ArrayBuffer>, init?: RequestInit): Promise<Answer<any>> {
    return this.#sends(`sites/${name}`, body, init);
  }

  #sends(to: string, raw: Body, init: RequestInit = {}): Promise<Answer<any>> {
    return this.#world.api('PUT', `/api/publish/${to}`, { token: this.token, from: '198.51.100.20', noOrigin: true, raw, ...init });
  }

  /** What its person is shown of the last thing that it published. */
  async last(as: string): Promise<SourcePublish | null> {
    const { sources } = (await this.#world.api<SourcesResponse>('GET', '/api/sources', { as })).body;
    return sources.find(({ id }) => id === this.source.id)!.last;
  }
}

/** What a workspace is told of something published. */
interface Told {
  id: string;
  kind: 'widget' | 'site';
  name: string;
  source: string;
  version: string;
  place: boolean;
}

/** The workspace, as far as it takes what sources publish. */
export class Taker {
  readonly #world: World;
  readonly #handle: string;
  readonly #stream: EventStream;
  #seen = 0;

  constructor(world: World, handle: string, stream: EventStream) {
    this.#world = world;
    this.#handle = handle;
    this.#stream = stream;
  }

  static async of(world: World, handle: string): Promise<Taker> {
    return new Taker(world, handle, await world.runner(handle));
  }

  /** All that it was told of. */
  get told(): Told[] {
    return triggers(this.#stream, 'publish');
  }

  /** The next thing that it is told of. */
  async next(): Promise<Told> {
    const told = await waitFor(() => this.told[this.#seen]);
    this.#seen += 1;
    return told;
  }

  fetches({ id }: { id: string }): Promise<Response> {
    return this.#world.request('GET', `/api/workspace/publish/${id}`, { token: this.#handle });
  }

  /** It is about to commit it. */
  async begins({ id }: { id: string }): Promise<number> {
    return (await this.#world.api('POST', `/api/workspace/publish/${id}/take`, { token: this.#handle, body: {} })).status;
  }

  async says({ id }: { id: string }, how: object = { ok: true, commit: COMMIT }): Promise<number> {
    return (await this.#world.api('POST', `/api/workspace/publish/${id}/done`, { token: this.#handle, body: how })).status;
  }

  /** Takes the next tile as a runner does: fetches it, commits it, uploads its board with it, and says so. What it fetched. */
  async takesTile(): Promise<Record<string, string>> {
    const told = await this.next();
    const fetched = await this.fetches(told);
    expect(fetched.status).toBe(200);
    const { files } = (await fetched.json()) as { files: { path: string; content: string }[] };
    expect(await this.begins(told)).toBe(200);
    await publish(this.#world, this.#handle, boardFiles(Object.fromEntries(files.map(({ path, content }) => [`widgets/${told.name}/${path}`, content]))));
    expect(await this.says(told)).toBe(200);
    return Object.fromEntries(files.map(({ path, content }) => [path, content]));
  }

  /** Takes the next site. The line that it begins with, and the bytes of its files. */
  async takesSite(): Promise<{ line: any; bytes: Buffer }> {
    const told = await this.next();
    const fetched = await this.fetches(told);
    expect(fetched.status).toBe(200);
    const body = Buffer.from(await fetched.arrayBuffer());
    const end = body.indexOf('\n');
    expect(await this.begins(told)).toBe(200);
    expect(await this.says(told)).toBe(200);
    return { line: JSON.parse(body.subarray(0, end).toString()), bytes: body.subarray(end + 1) };
  }
}

/** The files of `budget` on a board, as the source of this name published them. */
export const publishedBy = (source: string, name = 'budget'): Record<string, string> => ({
  [`widgets/${name}/index.html`]: PAGE,
  [`widgets/${name}/widget.json`]: JSON.stringify({ ...TILE, from: { source, version: 'abc1234' } }),
});

/** The status and the code of a refusal. */
export const refusal = ({ status, body }: Answer<any>): [number, string | undefined] => [status, body?.error?.code];

/** The names of the files that wait on the server for a workspace. */
export function waiting(world: World): string[] {
  const below = path.join(world.dataDir, 'publish');
  if (!fs.existsSync(below)) return [];
  return fs.readdirSync(below, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => name);
}

/**
 * Waits until this many publishes were begun in all: each is counted before its body is read. For a test
 * that needs one to be on its way.
 */
export async function begun(world: World, count: number): Promise<void> {
  const counted = world.db.prepare(`SELECT count(*) AS n FROM publish_log WHERE kind != 'bytes'`);
  await waitFor(() => (counted.get() as { n: number }).n === count);
}
