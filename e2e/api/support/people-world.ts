// A tile that knows its people: Alice's chores, which say so, beside a plain tile. Bob and Carol are on her
// list Family, and Dave is on none. Each person answers for themselves whether the tile may know them.

import { publish } from './board.ts';
import { boardWith, Sharing, type To } from './shares.ts';
import type { Audience, BoardResponse, PeopleAnswersResponse, PeopleState, TileMark } from './types.ts';
import type { Answer, World } from './world.ts';

export const CHORES = { version: 1, title: 'Chores', size: { w: 4, h: 3 }, people: true };
export const PLAIN = { version: 1, title: 'Plain', size: { w: 4, h: 3 } };

/** What everybody does with Alice's tile `name`; where a function takes a tile, another of hers. */
export class Knowing extends Sharing {
  name = 'chores';
  /** Alice's list Family. */
  family = '';

  /** The four are there and the list is made; Alice has no board yet. */
  static async people(world: World, password?: string): Promise<Knowing> {
    const knowing = new Knowing(world);
    for (const [handle, name] of [['alice', 'Alice Owner'], ['bob', 'Bob Brother'], ['carol', 'Carol Cousin'], ['dave', 'Dave Elsewhere']] as const) await world.addUser(handle, name, { password });
    knowing.family = await knowing.list('alice', 'Family', 'bob', 'carol');
    return knowing;
  }

  /** Alice's board has the two tiles, and nobody sees them yet. */
  static async on(world: World, password?: string): Promise<Knowing> {
    const knowing = await Knowing.people(world, password);
    await knowing.board({ chores: CHORES, plain: PLAIN });
    return knowing;
  }

  /** The same, with the chores shared with Family and switched on. */
  static async shared(world: World, password?: string): Promise<Knowing> {
    const knowing = await Knowing.on(world, password);
    await knowing.switch(true);
    return knowing;
  }

  /** Alice's board with these tiles, by their manifests. */
  async board(tiles: Record<string, Record<string, unknown>>): Promise<void> {
    await publish(this.world, 'alice', { 'board.json': boardWith(...Object.keys(tiles)), ...filesOf(tiles) });
  }

  /** The tile is shared with Family, to change, and knows its people or not; `more` in place of these. */
  switch(people: boolean, more: To = {}): Promise<Audience> {
    return this.share('alice', this.to(people, more), this.name);
  }

  trySwitch(people: boolean, more: To = {}): Promise<Answer<any>> {
    return this.tryShare('alice', this.to(people, more), this.name);
  }

  private to(people: boolean, more: To): To {
    return { lists: [[this.family, 'edit']], people, ...more };
  }

  /** Whether the tile knows its people now, as the owner's shares say it. */
  async knows(tile = this.name): Promise<boolean> {
    return (await this.audiences('alice'))[tile]?.people === true;
  }

  async answer(person: string, answer: 'yes' | 'no', tile = this.name): Promise<void> {
    done(await this.tryAnswer(person, answer, tile));
  }

  tryAnswer(person: string, answer: 'yes' | 'no', tile = this.name): Promise<Answer<any>> {
    return this.world.api('PUT', `/api/people/alice/${tile}/answer`, { as: person, body: { answer } });
  }

  /** What the tile is given when this person looks at it. */
  async state(person: string, tile = this.name): Promise<PeopleState> {
    return done(await this.tryState(person, tile));
  }

  tryState(person: string, tile = this.name): Promise<Answer<PeopleState>> {
    return this.world.api('GET', `/api/people/alice/${tile}`, { as: person });
  }

  /** The tile's own number for a person who said yes; null for one who did not. */
  async idOf(person: string, tile = this.name): Promise<string | null> {
    return (await this.state(person, tile)).me;
  }

  /** The person's mark at a key, with what is marked. */
  async mark(person: string, key: string, value?: unknown): Promise<TileMark[]> {
    return done(await this.tryMark(person, key, value)).marks;
  }

  tryMark(person: string, key: string, value?: unknown): Promise<Answer<{ marks: TileMark[]; error?: { code: string } }>> {
    return this.world.api('PUT', `/api/people/alice/${this.name}/marks`, { as: person, body: value === undefined ? { key } : { key, value } });
  }

  /** Clears the person's own marks at a key or at several, or, for the owner, everyone's. */
  tryClear(person: string, keys: string | string[], all = false): Promise<Answer<any>> {
    return this.world.api('POST', `/api/people/alice/${this.name}/marks/clear`, { as: person, body: { ...(Array.isArray(keys) ? { keys } : { key: keys }), ...(all ? { all: true } : {}) } });
  }

  /** What the person answered to tiles, as their settings list it. */
  async answers(person: string): Promise<PeopleAnswersResponse['answers']> {
    return done(await this.world.api<PeopleAnswersResponse>('GET', '/api/me/people', { as: person })).answers;
  }

  /** Who the tile says changed it last, to this person. */
  async by(person: string, tile = this.name): Promise<unknown> {
    return done(person === 'alice' ? await this.world.api('GET', `/api/data/${tile}`, { as: person }) : await this.read(person, `alice/${tile}`)).by;
  }

  /** Changes the tile; who the answer says it was. */
  async writes(person: string, data: unknown, tile = this.name): Promise<unknown> {
    return done(await this.write(person, `alice/${tile}`, data)).by;
  }

  /** The owner's own board. */
  async owners(): Promise<BoardResponse> {
    return done(await this.world.api<BoardResponse>('GET', '/api/board', { as: 'alice' }));
  }
}

/** The files of these tiles. */
export const filesOf = (tiles: Record<string, Record<string, unknown>>): Record<string, string> =>
  Object.fromEntries(Object.entries(tiles).flatMap(([name, manifest]) => [[`widgets/${name}/widget.json`, JSON.stringify(manifest)], [`widgets/${name}/index.html`, `<!doctype html><p>${name}</p>`]]));

function done<T>(answer: Answer<T>): T {
  if (answer.status !== 200) throw new Error(`${answer.status}: ${answer.text}`);
  return answer.body;
}
