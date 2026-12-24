// Alice's page, with a tile shared in each way beside the one that is on it: `todo` is on her page, `notes`
// is for her list Family, on which Bob is, `clock` for everyone here, `link` has a public link, and `secret`
// is hers. Bob shares `shared` with everyone, and she has it on her board. Carol has an account and no more.

import { boardFiles, publish } from './board.ts';
import { Sharing } from './shares.ts';
import type { PageResponse } from './types.ts';
import type { EventStream } from './wire.ts';
import { createWorld, type Answer, type World } from './world.ts';

/** What stands in each of her tiles. */
export const SAID = { todo: 'on the page', notes: 'for the family', clock: 'for everyone', secret: 'only alice', link: 'by link' };
/** Those that are not on her page. */
export const OTHERS = ['notes', 'clock', 'secret', 'link'] as const;

const tile = (name: string, title: string) => ({ [`widgets/${name}/index.html`]: `<!doctype html><p>${name}</p>`, [`widgets/${name}/widget.json`]: JSON.stringify({ version: 1, title }) });

/** Her board, with more fields in its board.json and more files. */
export function filesOfAlice(more: Record<string, unknown> = {}, files: Record<string, string> = {}): Record<string, string> {
  const at = (widget: string, x: number, y: number) => ({ widget, x, y, w: 4, h: 3 });
  const pinned = [at('secret', 0, 0), at('notes', 4, 0), at('todo', 0, 3), at('clock', 4, 3), at('link', 8, 3), { ...at('@bob/shared', 0, 6), h: 2 }];
  return boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Alice board', pinned, ...more }), ...tile('todo', 'Todo'), ...tile('secret', 'Secret'), ...tile('clock', 'Clock'), ...tile('link', 'Link'), ...files });
}

export class PageWorld extends Sharing {
  /** Alice's list. */
  readonly family: string;

  constructor(world: World, family: string) {
    super(world);
    this.family = family;
  }

  /** The page of a handle as this person gets it, or a stranger; `query` such as `?as=public`. */
  at(handle: string, as?: string, query = ''): Promise<Answer<PageResponse & { error?: { code: string } }>> {
    return this.world.api('GET', `/api/pages/${handle}${query}`, { as });
  }

  /** What is in a tile of Alice's, by way of her page. */
  tile(name: string, as?: string, query = ''): Promise<Answer<any>> {
    return this.world.api('GET', `/api/pages/alice/data/${name}${query}`, { as });
  }

  /** Her page, open. */
  open(as?: string, from?: string): Promise<EventStream> {
    return this.world.events('/api/pages/alice/events', { as, from });
  }

  /** Changes the settings of a person's page. */
  set(person: string, settings: Record<string, unknown>): Promise<Answer<any>> {
    return this.world.api('PUT', '/api/me/page', { as: person, body: settings });
  }

  /** Alice's workspace writes this into one of her tiles. */
  says(name: string, text: string): Promise<{ updatedAt: string }> {
    return this.put('alice', { text }, name, 'token');
  }
}

export async function createPageWorld(env: Record<string, string> = {}): Promise<PageWorld> {
  const world = await createWorld({ env });
  await world.addUsers('alice', 'bob', 'carol');
  const pages = new PageWorld(world, await new Sharing(world).list('alice', 'Family', 'bob'));
  await publish(world, 'alice', filesOfAlice());
  await publish(world, 'bob', boardFiles(tile('shared', 'Bob shares')));
  await pages.share('alice', { page: true });
  await pages.share('alice', { lists: [pages.family] }, 'notes');
  await pages.share('alice', { everyone: 'view' }, 'clock');
  await pages.link('alice', 'link');
  await pages.share('bob', { everyone: 'view' }, 'shared');
  for (const [name, text] of Object.entries(SAID)) await pages.says(name, text);
  await pages.set('alice', { enabled: true, about: 'Things I share' });
  return pages;
}

/** The tiles of a page. */
export const tilesOf = ({ body }: Answer<PageResponse>): string[] => Object.keys(body.widgets).sort();

/** Everything of an answer that tells it from another. */
export const wholeOf = ({ status, headers, text }: Answer<unknown>): { status: number; headers: [string, string][]; text: string } => ({ status, headers: [...headers].sort(), text });
