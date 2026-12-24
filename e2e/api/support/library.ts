// The library of a server: the tiles that its people offer each other, and the starters that it brings itself.
// A workspace prepares a copy of a tile, its person looks at the copy and offers it, and others take it.

import { LIBRARY_CONSENT_VERSION, type Conversation, type LibraryEntry, type LibraryEntryFull, type PreparedOffer } from './types.ts';
import type { Answer, RequestInit, World } from './world.ts';

export interface CopyFile {
  path: string;
  content: string;
}

export const TALLY_PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = d?.count ?? "–"; });</script></body></html>\n';
export const TALLY = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };
/** A script that fetches from a host, and the words of a widget.json that let it run. */
export const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.example.org/count');\nconsole.log(await res.text());\n";
export const REFRESHES = { refresh: { command: './refresh.mjs', every: '1h' } };

/** A copy of the tile Tally: its files, with these beside them or in their place (null: without), and its widget.json. */
export function tally(files: Record<string, string | null> = {}, manifest: Record<string, unknown> = {}): CopyFile[] {
  const all = { 'index.html': TALLY_PAGE, 'widget.json': `${JSON.stringify({ ...TALLY, ...manifest }, null, 2)}\n`, 'example.json': '{ "count": 3 }\n', ...files };
  return Object.entries(all).flatMap(([path, content]) => (content === null ? [] : [{ path, content }]));
}

/** An example with another count, which makes another copy of it. */
export const counts = (count: number): Record<string, string> => ({ 'example.json': `{ "count": ${count} }\n` });

export class Library {
  readonly #world: World;
  /** The copies that were uploaded so far: each has a hash of its own, as each has another commit. */
  #uploads = 0;

  constructor(world: World) {
    this.#world = world;
  }

  /** The workspace uploads a copy it prepared, with what its runner found wrong with it. */
  tryUpload(owner: string, tile: string, files: CopyFile[] = tally(), more: Record<string, unknown> = {}): Promise<Answer<any>> {
    return this.#world.api('PUT', `/api/workspace/offers/${tile}`, { token: owner, body: { commit: 'abc1234', files, problems: [], hash: (++this.#uploads).toString(16).padStart(64, '0'), ...more } });
  }

  async upload(owner: string, tile: string, files?: CopyFile[], more?: Record<string, unknown>): Promise<void> {
    done(await this.tryUpload(owner, tile, files, more));
  }

  /** The workspace has the copy no more. */
  async drop(owner: string, tile: string): Promise<void> {
    done(await this.#world.api('DELETE', `/api/workspace/offers/${tile}`, { token: owner }));
  }

  /** The copy as its owner looks at it before they offer it. */
  tryPrepared(as: string, tile = 'tally'): Promise<Answer<any>> {
    return this.#world.api('GET', `/api/library/prepared/${tile}`, { as });
  }

  async prepared(as: string, tile?: string): Promise<PreparedOffer> {
    return done(await this.tryPrepared(as, tile));
  }

  /** The person offers the copy that they were shown, by its hash. */
  tryOffer(as: string, tile: string, shown: string, consent = LIBRARY_CONSENT_VERSION): Promise<Answer<any>> {
    return this.#world.api('POST', '/api/library', { as, body: { widget: tile, consent, shown } });
  }

  /** The copy is uploaded, looked at and offered, by somebody who acts for the owner if `as` says so. */
  async offer(owner: string, tile = 'tally', files?: CopyFile[], as = owner): Promise<LibraryEntryFull> {
    await this.upload(owner, tile, files);
    const { shown, problems } = await this.prepared(as, tile);
    if (problems.length > 0) throw new Error(`the copy has faults: ${JSON.stringify(problems)}`);
    return done(await this.tryOffer(as, tile, shown), 201);
  }

  /** What the library has for this person, in the language they ask for. */
  async entries(as: string, query = ''): Promise<LibraryEntry[]> {
    return done(await this.#world.api('GET', `/api/library${query}`, { as })).entries;
  }

  async ids(as: string): Promise<string[]> {
    return (await this.entries(as)).map(({ id }) => id);
  }

  tryEntry(as: string, id: string): Promise<Answer<any>> {
    return this.#world.api('GET', `/api/library/${id}`, { as });
  }

  async entry(as: string, id: string): Promise<LibraryEntryFull> {
    return done(await this.tryEntry(as, id));
  }

  tryWithdraw(as: string, id: string): Promise<Answer<any>> {
    return this.#world.api('DELETE', `/api/library/${id}`, { as });
  }

  async withdraw(as: string, id: string): Promise<void> {
    done(await this.tryWithdraw(as, id));
  }

  tryTake(as: string, id: string, body: Record<string, unknown> = {}): Promise<Answer<any>> {
    return this.#world.api('POST', `/api/library/${id}/take`, { as, body: { version: 1, ...body } });
  }
}

/** A run of an agent asks the library with its own token. */
export function asRun(world: World, { token }: { token: string }): (method: string, path: string, init?: RequestInit) => Promise<Answer<any>> {
  return (method, path, init) => world.api(method, path, { ...init, token });
}

/** The last answer of an agent in one of the person's chats. */
export async function lastAnswer(world: World, as: string, conversation: Conversation = 'builder'): Promise<any> {
  return done(await world.api('GET', `/api/chat?conversation=${conversation}`, { as })).messages.filter(({ role }: { role: string }) => role === 'agent').at(-1);
}

function done(answer: Answer<any>, status = 200): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}
