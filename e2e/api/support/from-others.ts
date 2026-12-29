// Tiles that somebody else made, on their way to a workspace: one taken from the library, and one that a
// program of the person's publishes with a source's token. The server sends the files, the workspace commits
// them and uploads its board, and then says that it has them. A test plays the workspace, step by step.

import { tryTake } from './hub-board.ts';
import type { MadeSourceResponse } from './types.ts';
import type { EventStream } from './wire.ts';
import type { Answer, World } from './world.ts';

/** A tile that the server sent and the workspace has not said it has. */
export interface Sent {
  /** What of its files is on the board, `widgets/<name>/widget.json` and its page. */
  files: Record<string, string>;
  /** The workspace says that it has them, and whoever sent them is told so. */
  has(): Promise<void>;
}

/** Something that the server asks of the workspace. */
export interface Trigger {
  id: string;
  type: string;
  files: { path: string; content: string }[];
  [more: string]: unknown;
}

/** The workspace of one person, at work. */
export class Receiving {
  private readonly seen = new Set<string>();
  private readonly world: World;
  private readonly handle: string;
  private readonly runner: EventStream;

  private constructor(world: World, handle: string, runner: EventStream) {
    [this.world, this.handle, this.runner] = [world, handle, runner];
  }

  static async of(world: World, handle: string): Promise<Receiving> {
    return new Receiving(world, handle, await world.runner(handle));
  }

  /** The person takes an entry of the library onto their board, as a tile of this name. */
  async take(entry: string, tile: string): Promise<Sent> {
    done(await tryTake(this.world, this.handle, entry), 202);
    const trigger = await this.asked('library-take');
    return { files: placed(tile, trigger.files), has: () => this.answers(trigger, { widget: tile }) };
  }

  /** A program publishes a tile with this manifest, by the token of a source. */
  async published(token: string, tile: string, manifest: Record<string, unknown>, version = 'v1'): Promise<Sent> {
    const body = { files: { 'index.html': PAGE, 'widget.json': JSON.stringify(manifest) }, version };
    const answer = this.world.api('PUT', `/api/publish/widgets/${tile}`, { headers: { authorization: `Bearer ${token}` }, body });
    // What is refused never reaches the workspace.
    const { id } = await Promise.race([this.asked('publish'), answer.then((refused) => Promise.reject(new Error(refused.text)))]);
    const { files } = done(await this.world.api('GET', `/api/workspace/publish/${id}`, { token: this.handle }));
    return {
      files: placed(tile, files),
      has: async () => {
        done(await this.says(`/api/workspace/publish/${id}/done`, { ok: true, commit: 'c'.repeat(40) }));
        done(await answer);
      },
    };
  }

  /** The workspace answers what it was asked: that it is done, unless it says otherwise. What follows from that is over too. */
  async answers({ id }: Pick<Trigger, 'id'>, said: Record<string, unknown> = {}): Promise<void> {
    done(await this.says(`/api/workspace/triggers/${id}/result`, { ok: true, message: '', ...said }));
    // The server thanks for the answer first. Until it has ended the take, the next one is refused.
    await this.world.settled();
  }

  /** The workspace is away from now on. */
  leaves(): void {
    this.runner.close();
  }

  private says(path: string, body: Record<string, unknown>): Promise<Answer<any>> {
    return this.world.api('POST', path, { token: this.handle, body });
  }

  /** The next thing of this kind that the server asks of the workspace. */
  async asked(type: string): Promise<Trigger> {
    const { data } = await this.runner.waitFor(({ event, data }) => event === 'trigger' && (data as Trigger).type === type && !this.seen.has((data as Trigger).id));
    this.seen.add((data as Trigger).id);
    return data as Trigger;
  }
}

/** A source of the person's that may publish tiles of these names. */
export async function newSource(world: World, handle: string, name: string, ...tiles: string[]): Promise<{ id: string; token: string }> {
  const { source, token } = done(await world.api<MadeSourceResponse>('POST', '/api/sources', { as: handle, body: { name, widgets: tiles, sites: [], place: true, ends: null } }), 201);
  return { id: source.id, token };
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>From somebody else</p></body></html>\n';

/** What the workspace uploads of a tile of this name: its page and its widget.json, as its scripts stay there. */
export const placed = (tile: string, files: { path: string; content: string }[]): Record<string, string> =>
  Object.fromEntries(files.filter(({ path }) => path === 'index.html' || path === 'widget.json').map(({ path, content }) => [`widgets/${tile}/${path}`, content]));

function done<T>(answer: Answer<T>, status = 200): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}
