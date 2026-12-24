// What people share of their boards, with lists, with one another, with everyone and by a public link, as
// their pages do it, and what the page of whoever may see it gets and is told.

import type { Audience, ShareAccess, SharedResponse, SharedWidget, ShareLogEntry, SharesResponse } from './types.ts';
import type { Received } from './wire.ts';
import type { Answer, World } from './world.ts';

/** Whom a tile is shared with; what is left out is not. A list is to look, or to change with its access beside it. */
export interface To {
  lists?: (string | readonly [list: string, access: ShareAccess])[];
  everyone?: ShareAccess;
  /** On the owner's page, and that the tile knows its people; left out, both stay as they are. */
  page?: boolean;
  people?: boolean;
}

/** The body that names them, as the routes take it. */
export function audienceOf({ lists = [], everyone, ...rest }: To): Record<string, unknown> {
  return { lists: lists.map((list) => (typeof list === 'string' ? { id: list, access: 'view' } : { id: list[0], access: list[1] })), instance: everyone ?? false, ...rest };
}

/** Sharing in one world. A tile that is not named is `todo`. What must succeed throws when it is refused; `try…` gives the answer. */
export class Sharing {
  readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** A new list of `owner` with these people on it: its id. */
  async list(owner: string, name: string, ...members: string[]): Promise<string> {
    const { id } = done(await this.world.api('POST', '/api/lists', { as: owner, body: { name } }), 201);
    for (const member of members) done(await this.tryAdd(owner, id, member));
    return id;
  }

  tryAdd(owner: string, list: string, person: string): Promise<Answer<any>> {
    return this.world.api('PUT', `/api/lists/${list}/members/${encodeURIComponent(person)}`, { as: owner });
  }

  /** Takes a person off a list: its owner anybody, a person themself. */
  tryTakeOff(as: string, list: string, person: string): Promise<Answer<any>> {
    return this.world.api('DELETE', `/api/lists/${list}/members/${person}`, { as });
  }

  /** `owner` shares the tile with exactly these lists, and with everyone or not. People named one by one stay. */
  async share(owner: string, to: To, tile = 'todo'): Promise<Audience> {
    return done(await this.tryShare(owner, to, tile));
  }

  tryShare(owner: string, to: To, tile = 'todo'): Promise<Answer<any>> {
    return this.world.api('PUT', `/api/shares/${tile}`, { as: owner, body: audienceOf(to) });
  }

  /** `owner` shares the tile with one person, by their handle. */
  async give(owner: string, person: string, access: ShareAccess = 'view', tile = 'todo'): Promise<Audience> {
    return done(await this.tryGive(owner, person, access, tile));
  }

  tryGive(owner: string, person: string, access: string = 'view', tile = 'todo'): Promise<Answer<any>> {
    return this.world.api('PUT', `/api/shares/${tile}/people/${encodeURIComponent(person)}`, { as: owner, body: { access } });
  }

  /** `owner` no longer shares the tile with this person. */
  stop(owner: string, person: string, tile = 'todo'): Promise<Answer<Audience>> {
    return this.world.api('DELETE', `/api/shares/${tile}/people/${person}`, { as: owner });
  }

  /** A public link to the tile, which ends the one before: its token. */
  async link(owner: string, tile = 'todo'): Promise<string> {
    return done(await this.world.api('POST', `/api/shares/${tile}/public-link`, { as: owner }), 201).url.split('/p/')[1]!;
  }

  /** What `owner` shares, by tile, as Settings show it. */
  async audiences(owner: string): Promise<SharesResponse['widgets']> {
    return done(await this.world.api('GET', '/api/shares', { as: owner })).widgets;
  }

  /** The changes of what `owner` shares, the last one first. */
  async log(owner: string): Promise<ShareLogEntry[]> {
    return done(await this.world.api('GET', '/api/shares/log', { as: owner }));
  }

  /** What others share with this person. */
  async shownTo(person: string): Promise<SharedWidget[]> {
    return done(await this.world.api<SharedResponse>('GET', '/api/shared', { as: person })).widgets;
  }

  /** The contents of somebody else's tile (`alice/todo`), as this person gets them. */
  read(as: string, tile: string): Promise<Answer<any>> {
    return this.world.api('GET', `/api/shared/${tile}/data`, { as });
  }

  write(as: string, tile: string, data: unknown): Promise<Answer<any>> {
    return this.world.api('PUT', `/api/shared/${tile}/data`, { as, body: data });
  }

  /** The contents of a tile of their own, put there by the person or, with `token`, by their workspace. */
  async put(owner: string, data: unknown, tile = 'todo', by: 'as' | 'token' = 'as'): Promise<{ updatedAt: string }> {
    return done(await this.world.api('PUT', `/api/data/${tile}`, { [by]: owner, body: data }));
  }

  /** Opens the person's page: each call gives what it was told since the one before. */
  async page(person: string): Promise<() => Received[]> {
    const { events } = await this.world.shell(person);
    await this.world.caughtUp();
    let read = events.length;
    return () => events.slice(read, (read = events.length));
  }
}

function done<T>(answer: Answer<T>, status = 200): any {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}

/** What tells one refusal from another: nothing but this. */
export const refusalOf = ({ status, text }: Answer<unknown>): { status: number; text: string } => ({ status, text });

/** A board.json with these tiles, three to a row. */
export const boardWith = (...tiles: string[]): string => JSON.stringify({ version: 1, title: 'Board', pinned: tiles.map((widget, i) => ({ widget, x: (i % 3) * 4, y: Math.floor(i / 3) * 3, w: 4, h: 3 })) });
