// The questions about a tile as this page has them (GET /api/asks), told apart by tile, and the little
// of them that the tile's own page is given (`board.asks`).

import { useMemo, useSyncExternalStore } from 'react';
import { ASK_NEED_ALL, type Ask, type AsksResponse, type FrameAsks, type PreparedAsk, type TileAsk, type TileAskRequest } from '@tilee/hub/shared';
import type { BoardClient } from './client.ts';

/**
 * What the window "Ask the others" begins with: nothing, what a tile filled in, a question asked before,
 * or one that an assistant or a routine prepared. One that is only `offered` waits in a line at the tile
 * until the person opens it there.
 */
export type AskStart = { from: 'menu' } | { from: 'tile'; request: TileAskRequest; offered: boolean } | { from: 'ask'; ask: Ask } | { from: 'prepared'; prepared: PreparedAsk };

const NONE: readonly Ask[] = [];
const NONE_PREPARED: readonly PreparedAsk[] = [];
const byTile = new WeakMap<AsksResponse, Map<string, readonly Ask[]>>();

/** The questions about one tile, the open ones first; the same list until something of them changes. */
export function asksOf(asks: AsksResponse | null, key: string): readonly Ask[] {
  if (!asks) return NONE;
  let tiles = byTile.get(asks);
  if (!tiles) {
    tiles = new Map();
    for (const ask of asks.asks) tiles.set(ask.ref, [...(tiles.get(ask.ref) ?? []), ask]);
    byTile.set(asks, tiles);
  }
  return tiles.get(key) ?? NONE;
}

/** The questions about a tile for a component; none without a client (a page, a public link). */
export function useAsks(client: BoardClient | undefined, key: string): readonly Ask[] {
  return useSyncExternalStore(client ? client.subscribe : subscribeToNothing, () => (client ? asksOf(client.getState().asks, key) : NONE));
}
const subscribeToNothing = () => () => {};

/** What is prepared about a tile and waits for the person's press, by the tiles of one answer of the hub's. */
const preparedByTile = new WeakMap<AsksResponse, Map<string, readonly PreparedAsk[]>>();

function preparedOf(asks: AsksResponse | null, key: string): readonly PreparedAsk[] {
  if (!asks) return NONE_PREPARED;
  let tiles = preparedByTile.get(asks);
  if (!tiles) {
    tiles = new Map();
    for (const one of asks.prepared) if (one.ask === null) tiles.set(one.ref, [...(tiles.get(one.ref) ?? []), one]);
    preparedByTile.set(asks, tiles);
  }
  return tiles.get(key) ?? NONE_PREPARED;
}

/** The questions prepared about a tile that wait to be sent, for a component. */
export function usePreparedAsks(client: BoardClient | undefined, key: string): readonly PreparedAsk[] {
  return useSyncExternalStore(client ? client.subscribe : subscribeToNothing, () => (client ? preparedOf(client.getState().asks, key) : NONE_PREPARED));
}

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
export function tileAsksOf(asks: readonly Ask[]): TileAsk[] {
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
      named: ask.named ?? [],
      change: ask.change ? { list: ask.change.list, id: ask.change.id } : null,
    }));
}

/** The same for a frame, with whether the person looking may ask here. */
export function useFrameAsks(asks: readonly Ask[], can: boolean): FrameAsks {
  return useMemo(() => ({ asks: tileAsksOf(asks), can }), [asks, can]);
}
