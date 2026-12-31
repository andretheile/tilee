// The places at a tile that other areas fill. The page puts them together (page/).

import type { ReactNode } from 'react';
import { doneElsewhere, offers, place } from '../../parts/offers.ts';
import type { OwnTile, TileAddition, TileCommand } from '../../parts/tile-additions.ts';
import type { AccountUser, ShareAccess, TilePeople } from '../../server/index.ts';
import type { FrameAsks, TileAskRequest } from '../../shared/index.ts';

/**
 * What other areas add to the person's own tiles. Each is a hook, so the list is complete before the first tile is drawn:
 * their number may not change between two draws. Where two have a card for the place of the page, the first in the list has it.
 */
export const tileOffers = offers<(tile: OwnTile) => TileAddition>();

export interface Added {
  strips: readonly ReactNode[];
  instead: { card: ReactNode } | 'unknown' | null;
  commands: readonly TileCommand[];
  windows: readonly ReactNode[];
  onPush: (() => void) | undefined;
  onJobs: ((button: HTMLElement) => void) | undefined;
  onActions: (() => void) | undefined;
  onShare: (() => void) | undefined;
  /** Who else sees it, where somebody does. */
  seenBy: { note: string; mark: ReactNode } | null;
}

export function useAdded(tile: OwnTile): Added {
  const all = tileOffers.all().map((useOffer) => useOffer(tile));
  return {
    strips: all.map((one) => one.strips).filter(Boolean),
    instead: all.find((one) => one.instead)?.instead ?? null,
    commands: all.flatMap((one) => one.commands ?? []),
    windows: all.map((one) => one.windows),
    onPush: all.find((one) => one.onPush)?.onPush,
    onJobs: all.find((one) => one.onJobs)?.onJobs,
    onActions: all.find((one) => one.onActions)?.onActions,
    onShare: all.find((one) => one.onShare)?.onShare,
    seenBy: all.find((one) => one.seenBy)?.seenBy ?? null,
  };
}

/** The questions about one tile to the people who share it, and what they wish from its owner. */
export interface TileQuestions {
  /** Under its bar: the one that waits for this person, a line for the others, and the windows about them. */
  strip: ReactNode;
  /** One waits for this person here. */
  waits: boolean;
  /** What the tile's own page is told of them. */
  forPage: FrameAsks | undefined;
  /** Opens the window that asks the others, from the menu or with what the tile's page filled in; none for whoever may not ask. */
  onAsk: ((from?: { request: TileAskRequest; offered: boolean }) => void) | undefined;
  /** Opens the window that wishes for a change of somebody else's tile. */
  onWish: (() => void) | undefined;
}

export const tileQuestions = doneElsewhere<{
  /** A hook. `theirs`: of somebody else's tile, what the person may do in it, and its owner's name; none for one of their own. */
  useQuestions: (tile: string, title: string, theirs?: { access: ShareAccess; owner: string }) => TileQuestions;
}>();

/** The step before a tile that knows its people, in the place of its page, until the person answers. `owner`: null for the person's own tile. */
export const PeopleStep = place<{ tile: string; title: string; owner: AccountUser | null; info: TilePeople }>();

/** What the tile Memory holds, which the notes have: at rest, opened, and in one line. */
export const MemoryBody = place<{ as: 'rest' | 'opened' | 'line'; onOpen?: () => void }>();

/** The graph of a tile's notes in its place, begun at one of them or with all; both ways back lead to the tile, one to a note of it. */
export const TileGraph = place<{ tile: string; at: string | null; onClose: () => void; onOpen: (note: string) => void }>();
