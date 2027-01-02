// The questions about tiles that concern this person, and those prepared for them: told apart by tile, with the little
// of them that a tile's own page is given (`board.asks`), and what can be done with one.

import { useMemo, useSyncExternalStore } from 'react';
import { offers } from '../parts/offers.ts';
import { ask as askHub, kept, type Answer, type Ask, type AskRequest, type Kept, type PreparedAsk } from '../server/index.ts';
import { ASK_NEED_ALL, parseWidgetRef, type FrameAsks, type TileAsk, type TileAskRequest } from '../shared/index.ts';

/**
 * What the window "Ask the others" begins with: nothing, what a tile filled in, a question asked before,
 * or one that an assistant or a routine prepared. One that is only `offered` waits in a line at the tile
 * until the person opens it there.
 */
export type AskStart = { from: 'menu' } | { from: 'tile'; request: TileAskRequest; offered: boolean } | { from: 'ask'; ask: Ask } | { from: 'prepared'; prepared: PreparedAsk };

export const asks = kept('GET /api/asks');
/** From whom and about which tiles the person wants no more questions. */
export const askStops = kept('GET /api/me/ask-stops');

// --- by tile --------------------------------------------------------------------------------

/** Some of an answer by the tiles that it is about, sorted once for each answer: the same list until something of them changes. */
export function byTile<All extends object, T extends { ref: string }>(from: Kept<All>, pick: (all: All) => readonly T[]): (key: string) => readonly T[] {
  const none: readonly T[] = [];
  const sorted = new WeakMap<All, Map<string, readonly T[]>>();
  return (key) => {
    const all = from.get().value;
    if (!all) return none;
    let tiles = sorted.get(all);
    if (!tiles) {
      tiles = new Map();
      for (const one of pick(all)) tiles.set(one.ref, [...(tiles.get(one.ref) ?? []), one]);
      sorted.set(all, tiles);
    }
    return tiles.get(key) ?? none;
  };
}

const asksOf = byTile(asks, (all) => all.asks);
/** What waits for the person's press; one that was sent is among the questions. */
const preparedOf = byTile(asks, (all) => all.prepared.filter((one) => one.ask === null));

/** The questions about one tile, the open ones first. */
export const useAsks = (key: string): readonly Ask[] => useSyncExternalStore(asks.subscribe, () => asksOf(key));

/** The questions prepared about a tile that wait to be sent. */
export const usePreparedAsks = (key: string): readonly PreparedAsk[] => useSyncExternalStore(asks.subscribe, () => preparedOf(key));

/** Why a prepared question cannot go as it is; null when it can. */
export function preparedStops(prepared: PreparedAsk, now: number): 'nobody' | 'time' | null {
  if (!prepared.people.some((person) => !person.not)) return 'nobody';
  return prepared.until !== null && Date.parse(prepared.until) <= now ? 'time' : null;
}

/** Whether the question still waits for this person's answer. */
export const waitsForMe = (ask: Ask): boolean => ask.ending === null && ask.mine?.answer === null;

/**
 * What a tile's page is told of its open questions: numbers, and by name only who said yes to showing
 * their name in this tile, also where the person looking sees every name on the board's own strip. That
 * this person was asked is left out.
 */
function tileAsksOf(asks: readonly Ask[]): TileAsk[] {
  return asks
    .filter((ask) => ask.ending === null)
    .map((ask) => ({
      id: ask.id,
      text: ask.text,
      answers: ask.answers,
      need: ask.need === ASK_NEED_ALL ? 'all' : ask.need,
      until: ask.until,
      asked: ask.asked,
      counts: ask.counts,
      named: (ask.named ?? []).flatMap(({ id, name, answer }) => (answer === null ? [] : [{ id, name, answer }])),
      change: ask.change ? { list: ask.change.list, id: ask.change.id } : null,
    }));
}

/** The same for a frame, with whether the person looking may ask here. */
export function useFrameAsks(asks: readonly Ask[], can: boolean): FrameAsks {
  return useMemo(() => ({ asks: tileAsksOf(asks), can }), [asks, can]);
}

// --- what can be done with one --------------------------------------------------------------

/** What else of the page changes with a question or a wish, asked for again after each step: the notices. */
export const movesWithAsks = offers<() => Promise<void>>();

/** The question as the hub answered it, in its place, until the list comes again. */
function put(ask: Ask): void {
  if (asks.get().value === null) return void asks.load();
  asks.change(({ asks, prepared }) => ({ asks: asks.some((one) => one.id === ask.id) ? asks.map((one) => (one.id === ask.id ? ask : one)) : [ask, ...asks], prepared }));
}

/** One step, then the questions and what moves with them as they are now, also when it was refused: the question may have ended meanwhile. */
async function step(act: () => Promise<unknown>): Promise<void> {
  try {
    await act();
  } finally {
    await Promise.all([asks.load(), ...movesWithAsks.all().map((load) => load())]);
  }
}

/** The tile that a board names `key`: the person's own by its name, someone else's by `@owner/name`. */
function tileOf(key: string, me: string): { owner: string; tile: string } {
  const ref = parseWidgetRef(key);
  return ref ? { owner: ref.owner, tile: ref.name } : { owner: me, tile: key };
}

/** Whom the person, `me`, may ask about a tile. */
export const askablePeople = (key: string, me: string): Promise<Answer<'GET /api/asks/{owner}/{tile}/people'>> => askHub('GET /api/asks/{owner}/{tile}/people', tileOf(key, me));

/** Sends a question; only the button of the page's own window calls this (AskWindow.tsx). */
export async function sendAsk(key: string, me: string, question: Omit<AskRequest, 'owner' | 'widget'>): Promise<void> {
  const { owner, tile } = tileOf(key, me);
  put(await askHub('POST /api/asks', { body: { owner, widget: tile, ...question } }));
}

/** The person's answer by its number, from 0; it can be changed until the question is settled. */
export const answerAsk = (id: string, answer: number): Promise<void> => step(async () => put(await askHub('PUT /api/asks/{ask}/answer', { ask: id, body: { answer } })));

/** Sends a prepared question to these of its people; only a button that named them calls this (PreparedAsk.tsx). */
export const sendPrepared = (id: string, people: string[]): Promise<void> => step(async () => put(await askHub('POST /api/asks/prepared/{ask}/send', { ask: id, body: { people } })));

/** The person does not want to ask what was prepared. */
export const dropPrepared = (id: string): Promise<void> => step(() => askHub('DELETE /api/asks/prepared/{ask}', { ask: id }));

export const askAgain = (id: string): Promise<void> => step(async () => put(await askHub('POST /api/asks/{ask}/again', { ask: id })));

export const closeAsk = (id: string): Promise<void> => step(async () => put(await askHub('POST /api/asks/{ask}/close', { ask: id })));

export const deleteAsk = (id: string): Promise<void> => step(() => askHub('DELETE /api/asks/{ask}', { ask: id }));

/** No more questions from the tile the question is about, or from whoever asks it. */
export async function stopAsks(id: string, from: 'tile' | 'person'): Promise<void> {
  await step(() => askHub('POST /api/asks/{ask}/stop', { ask: id, body: { from } }));
  await askStops.again();
}

/** The person may be asked again. */
export async function unstopAsks(id: string): Promise<void> {
  const now = await askHub('DELETE /api/me/ask-stops/{stop}', { stop: id });
  askStops.change(() => now);
}
