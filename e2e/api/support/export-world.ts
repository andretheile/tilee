// Somebody takes their tiles along: the workspace that is asked for the files, and the archive that comes.

import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import { triggers } from './connector-world.ts';
import { readZip } from './read-zip.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { Answer, RequestInit, World } from './world.ts';

export interface SentFile {
  path: string;
  bytes: Uint8Array;
  exec?: boolean;
}

export const file = (path: string, text = 'x', exec = false): SentFile => ({ path, bytes: Buffer.from(text), ...(exec ? { exec } : {}) });

/** What a workspace sends: a line that names its files, and then their bytes. `more` is what else that line says. */
export function filesBody(files: SentFile[], more: Record<string, unknown> = {}): Uint8Array<ArrayBuffer> {
  const line = { version: 1, commit: 'abc1234', files: files.map(({ path, bytes, exec }) => ({ path, size: bytes.byteLength, ...(exec ? { exec } : {}) })), left: [], ...more };
  return new Uint8Array(Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), ...files.map(({ bytes }) => bytes)]));
}

/** As many megabytes of a tile that nothing makes smaller: more than the buffers of a connection take. */
export const large = (megabytes = 30): Uint8Array<ArrayBuffer> => filesBody(Array.from({ length: megabytes / 5 }, (_, i) => ({ path: `widgets/large/${i}.bin`, bytes: randomBytes(5 * 1024 * 1024) })));

/** Asks for the archive, as the page does. `from`: of what the server has. */
export const takeAlong = (world: World, as: string, from?: 'hub'): Promise<Response> => world.request('POST', '/api/me/export', { as, body: from ? { from } : {} });

/** The same, where a refusal is what matters. */
export const tryAlong = (world: World, as: string, from?: 'hub'): Promise<Answer<any>> => world.api('POST', '/api/me/export', { as, body: from ? { from } : {} });

/** A workspace that is asked for its files, one time after the other. */
export class Giver {
  readonly #world: World;
  readonly #handle: string;
  readonly #stream: EventStream;
  #seen = 0;

  private constructor(world: World, handle: string, stream: EventStream) {
    this.#world = world;
    this.#handle = handle;
    this.#stream = stream;
  }

  static async of(world: World, handle: string): Promise<Giver> {
    return new Giver(world, handle, await world.runner(handle));
  }

  /** The id under which it is asked for them. */
  async asked(): Promise<string> {
    const { id } = await waitFor(() => triggers(this.#stream, 'export')[this.#seen]);
    this.#seen += 1;
    return id;
  }

  gives(id: string, raw: RequestInit['raw'], init: RequestInit = {}): Promise<Answer<any>> {
    return this.#world.api('PUT', `/api/workspace/export/${id}`, { token: this.#handle, raw, ...init });
  }

  /** `as` asks for the archive, and the workspace answers with `body`. */
  async answers(body: RequestInit['raw'], as = this.#handle): Promise<{ put: Answer<any>; res: Response }> {
    const asks = takeAlong(this.#world, as);
    const put = await this.gives(await this.asked(), body);
    return { put, res: await asks };
  }

  close(): void {
    this.#stream.close();
  }
}

export interface Unpacked {
  /** The folder that all of it is in. */
  top: string;
  /** What is in it, by its path there. */
  files: Map<string, { text: string; mode: number }>;
  readme: string;
}

export async function unpacked(res: Response): Promise<Unpacked> {
  expect(res.status).toBe(200);
  const zip = readZip(new Uint8Array(await res.arrayBuffer()));
  const [top, ...others] = [...new Set(zip.map(({ path }) => path.split('/')[0]!))];
  expect(others).toEqual([]);
  const files = new Map(zip.map(({ path, bytes, mode }) => [path.slice(top!.length + 1), { text: Buffer.from(bytes).toString('utf8'), mode }]));
  expect(files.size).toBe(zip.length);
  return { top: top!, files, readme: files.get('README.txt')!.text };
}
