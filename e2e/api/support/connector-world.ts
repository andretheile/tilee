// A person with a connector: a tile that runs its refresh script at their home, the files of it that their
// workspace sent, and the connector's own requests.

import { expect } from 'vitest';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

export const PASSWORD = 'a made-up password for these tests';

/** A tile that runs its script at the connector "home". */
export const PLUG = { version: 1, title: 'Plug', runsAt: 'home', reaches: [{ name: 'plug', label: "The plug's address" }], refresh: { command: './refresh.mjs', every: '5m' } };
export const SCRIPT = '#!/usr/bin/env node\nconsole.log(process.env.BOARD_REACH_PLUG);\n';

/** The files of a board whose tile "plug" has this widget.json, with others beside it. */
export const plugFiles = (manifest: object = PLUG, others: Record<string, object> = {}): Record<string, string> => ({
  'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ widget: 'plug', x: 0, y: 0, w: 4, h: 3 }] }),
  ...Object.fromEntries(Object.entries({ plug: manifest, ...others }).flatMap(([name, one]) => [[`widgets/${name}/index.html`, `<p>${name}</p>`], [`widgets/${name}/widget.json`, JSON.stringify(one)]])),
});

/** Both views of a workspace's board, as its runner uploads them. */
export async function publish(world: World, handle: string, files = plugFiles()): Promise<void> {
  for (const view of ['published', 'draft']) {
    const { status, text } = await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(status, text).toBe(200);
  }
}

/** The files of "plug" for its connector, as the workspace sends them. */
export function sendFiles(world: World, handle: string, script = SCRIPT, manifest: object = PLUG): Promise<Answer<any>> {
  const file = (path: string, text: string, exec: boolean) => ({ path, exec, content: Buffer.from(text).toString('base64') });
  const files = [file('widget.json', JSON.stringify(manifest), false), file('refresh.mjs', script, true)];
  return world.api('PUT', '/api/workspace/tile-runs/plug', { token: handle, body: { commit: 'abc1234', files } });
}

/** A connector, as its program meets the server. */
export class Connector {
  readonly #world: World;
  readonly id: string;
  token: string;

  private constructor(world: World, id: string, token: string) {
    this.#world = world;
    this.id = id;
    this.token = token;
  }

  static async of(world: World, handle: string, name = 'home'): Promise<Connector> {
    const { status, body, text } = await world.api('POST', '/api/connectors', { as: handle, body: { name, password: PASSWORD } });
    expect(status, text).toBe(201);
    return new Connector(world, body.id, body.token);
  }

  api(method: string, path: string, body?: unknown): Promise<Answer<any>> {
    return this.#world.api(method, path, { headers: this.#headers(), ...(body === undefined ? {} : { body }) });
  }

  /** The tiles it may run now. */
  async tiles(): Promise<unknown> {
    return (await this.api('GET', '/api/connector/tiles')).body.tiles;
  }

  /** What it is told, as long as it is connected. */
  connect(): Promise<EventStream> {
    return this.#world.events('/api/connector/triggers', { headers: this.#headers() });
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}` };
  }

  /** The person's yes to the files with this digest. */
  approve(handle: string, digest: string, reaches: unknown = { plug: '192.168.178.59' }): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/connectors/${this.id}/tiles/plug/approval`, { as: handle, body: { digest, reaches } });
  }
}

/** Everything up to the yes: the board published, its files sent, a connector, and the yes. */
export async function runsPlug(world: World, handle: string): Promise<{ connector: Connector; digest: string }> {
  await publish(world, handle);
  const { digest } = (await sendFiles(world, handle)).body;
  const connector = await Connector.of(world, handle);
  expect((await connector.approve(handle, digest)).status).toBe(200);
  return { connector, digest };
}

/** The triggers of one type that a runner or a connector was sent. */
export const triggers = (stream: EventStream, type?: string): any[] => stream.events.filter((event) => event.event === 'trigger').map((event) => event.data as any).filter((trigger) => !type || trigger.type === type);
