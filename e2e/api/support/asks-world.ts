// Questions to the people who have a tile: Alice has the tile Rides, with Thursday free, and beside it a
// plain one; Bob, Carol, Dave and Erin have accounts, and nothing of hers until she shares it.

import { publish } from './board.ts';
import { boardWith, Sharing } from './shares.ts';
import { TelegramStandIn } from './telegram-stand-in.ts';
import { pairTelegram, telegramEnv, toldIn } from './telegram-world.ts';
import type { Ask, AskPeopleResponse, AsksResponse, NoticesResponse } from './types.ts';
import { createWorld, type Answer, type World, type WorldOptions } from './world.ts';

export const RIDES = { days: [{ id: 'thu', name: 'Thursday' }, { id: 'fri', name: 'Friday', who: 'Mum' }], other: 1 };
/** The change that a yes makes in it: who said it drives on Thursday. */
export const DRIVES = { list: 'days', id: 'thu', set: { who: '$name' } };
export const RIDE = 'Who can drive on Thursday?';

type Refused = { error?: { code: string; message: string } };
/** The chats in Telegram of those who have paired one. */
export const CHATS = { alice: 81001, bob: 81002, carol: 81003 };
export type WithChat = keyof typeof CHATS;

export class Asking extends Sharing {
  readonly #telegram: TelegramStandIn | null;

  private constructor(world: World, telegram: TelegramStandIn | null) {
    super(world);
    this.#telegram = telegram;
  }

  /** Everybody has an account, and Alice's board is published. */
  static async on(world: World, password?: string, telegram: TelegramStandIn | null = null): Promise<Asking> {
    const asking = new Asking(world, telegram);
    for (const handle of ['alice', 'bob', 'carol', 'dave', 'erin']) await asking.person(handle, undefined, password);
    await asking.publish();
    await asking.put('alice', RIDES, 'rides');
    return asking;
  }

  async person(handle: string, name = handle[0]!.toUpperCase() + handle.slice(1), password?: string): Promise<void> {
    await this.world.addUser(handle, name, { password });
  }

  /** Alice's board with these tiles alone. Rides knows its people. */
  async publish(...tiles: ('rides' | 'plain')[]): Promise<void> {
    const all = tiles.length > 0 ? tiles : (['rides', 'plain'] as const);
    const manifest = { rides: { version: 1, title: 'Rides', de: { title: 'Fahrten' }, people: true }, plain: { version: 1, title: 'Plain' } };
    await publish(this.world, 'alice', { 'board.json': boardWith(...all), ...Object.fromEntries(all.flatMap((name) => [[`widgets/${name}/widget.json`, JSON.stringify(manifest[name])], [`widgets/${name}/index.html`, '<!doctype html><p>x</p>']])) });
  }

  /** Gives Rides to these people, to look at. */
  async rides(...people: string[]): Promise<void> {
    for (const person of people) await this.give('alice', person, 'view', 'rides');
  }

  /** Says whether the tile may know this person's name. */
  async named(person: string, answer: 'yes' | 'no'): Promise<void> {
    done(await this.world.api('PUT', '/api/people/alice/rides/answer', { as: person, body: { answer } }));
  }

  /** What is in Rides, and who wrote it. */
  async inRides(): Promise<{ data: any; by: { id: string; name: string } | null }> {
    const { data, by } = done(await this.world.api('GET', '/api/data/rides', { as: 'alice' }));
    return { data, by };
  }

  whom(as: string, tile = 'rides'): Promise<Answer<AskPeopleResponse>> {
    return this.world.api('GET', `/api/asks/alice/${tile}/people`, { as });
  }

  /** Asks these people who can drive; `more` in place of its parts. */
  tryAsk(as: string, people: string[], more: Record<string, unknown> = {}): Promise<Answer<Ask & Refused>> {
    return this.world.api('POST', '/api/asks', { as, body: { owner: 'alice', widget: 'rides', text: RIDE, answers: ['Yes', 'No'], need: 1, until: null, people, ...more } });
  }

  /** The same for a question that goes out: its id. */
  async ask(as: string, people: string[], more: Record<string, unknown> = {}): Promise<string> {
    return done(await this.tryAsk(as, people, more), 201).id;
  }

  /** Answers with the first of the answers (0), which is the yes, or another. */
  tryAnswer(as: string, ask: string, answer: number): Promise<Answer<Ask & Refused>> {
    return this.world.api('PUT', `/api/asks/${ask}/answer`, { as, body: { answer } });
  }

  async answer(as: string, ask: string, answer: number): Promise<Ask> {
    return done(await this.tryAnswer(as, ask, answer));
  }

  /** The asker asks once more, or ends it. */
  press(as: string, ask: string, button: 'again' | 'close'): Promise<Answer<Ask & Refused>> {
    return this.world.api('POST', `/api/asks/${ask}/${button}`, { as });
  }

  tryDelete(as: string, ask: string): Promise<Answer<unknown>> {
    return this.world.api('DELETE', `/api/asks/${ask}`, { as });
  }

  /** No more questions about this tile, or from this person. */
  stopAsking(as: string, ask: string, from: 'tile' | 'person'): Promise<Answer<unknown>> {
    return this.world.api('POST', `/api/asks/${ask}/stop`, { as, body: { from } });
  }

  /** What the person sees of questions: those they asked or were asked, and those prepared for them. */
  async all(as: string): Promise<AsksResponse> {
    return done(await this.world.api<AsksResponse>('GET', '/api/asks', { as }));
  }

  async seen(as: string, ask: string): Promise<Ask | undefined> {
    return (await this.all(as)).asks.find(({ id }) => id === ask);
  }

  /** The entries of one kind in the person's bell. */
  async bell(as: string, kind: 'ask' | 'ask-ended' | 'ask-prepared' = 'ask'): Promise<any[]> {
    return done(await this.world.api<NoticesResponse>('GET', '/api/notices', { as })).notices.filter((notice) => notice.kind === kind);
  }

  /** What somebody was told in their chat, once what a question's end does is done. */
  async phone(person: WithChat = 'alice'): Promise<string[]> {
    await this.world.settled();
    return toldIn(this.world, this.telegram, CHATS[person]);
  }

  /** The stand-in for Telegram, where there is one (`createAsking({ phones: [] })`). */
  get telegram(): TelegramStandIn {
    if (!this.#telegram) throw new Error('there is no Telegram here');
    return this.#telegram;
  }

  /** Somebody pairs their chat, or another one. */
  pair(person: WithChat, chat = CHATS[person]): Promise<void> {
    return pairTelegram(this.world, this.telegram, person, chat);
  }

  async close(): Promise<void> {
    await this.world.close();
    await this.#telegram?.close();
  }
}

/** With `phones` there is Telegram, and these people have paired their chat with it. */
export async function createAsking({ phones, ...options }: WorldOptions & { phones?: WithChat[] } = {}): Promise<Asking> {
  const telegram = phones ? await TelegramStandIn.start() : null;
  const world = await createWorld(telegram ? { ...options, every: { telegram: 100, ...options.every }, env: { ...(await telegramEnv(telegram)), ...options.env } } : options);
  const asking = await Asking.on(world, undefined, telegram);
  for (const person of phones ?? []) await asking.pair(person);
  return asking;
}

/** The code of a refusal; undefined where there was none. */
export const codeOf = ({ body }: Answer<unknown>): string | undefined => (body as Refused | null)?.error?.code;

function done<T>(answer: Answer<T>, status = 200): T {
  if (answer.status !== status) throw new Error(`${answer.status} instead of ${status}: ${answer.text}`);
  return answer.body;
}
