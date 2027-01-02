// What stands under an answer. Most of it is another area's, which brings it here (page/answers.tsx), and none of them knows
// the chat. Only an open conversation shows any of it, so it loads with that.

import type { ComponentType } from 'react';
import { offers, place } from '../parts/offers.ts';
import type { ChatMessage, OfferCard } from '../server/index.ts';

/** The places under an answer, from its text down. */
const PLACES = ['contents', 'proposed', 'routines', 'rules', 'settings', 'keys', 'pages', 'asks', 'jobs', 'project-settings', 'found', 'playbooks', 'looks', 'copies'] as const;

export interface OfRun {
  run: string;
  titleOf: (tile: string) => string;
}

export interface OfAnswer {
  message: ChatMessage;
  /** The conversation that it stands in. */
  messages: readonly ChatMessage[];
  titleOf: (tile: string) => string;
  /** Closes the chat. */
  onClose: () => void;
}

export interface UnderAnswer {
  at: (typeof PLACES)[number];
  /** Asks for what the cards show, as the chat opens, where the page does not have it anyway. */
  load?: () => void;
  /** Stands once under the last message of a run, about what that run did. */
  OfRun?: ComponentType<OfRun>;
  /** It does so while the run still goes, too. */
  atOnce?: true;
  /** Stands under every answer, about what the answer says itself. */
  OfAnswer?: ComponentType<OfAnswer>;
}

export const underAnswer = offers<UnderAnswer>();

/** What the page loads together with the conversation: whatever brings something here. */
export const withConversation = offers<() => Promise<unknown>>();

/** Everything that stands under answers, in the order of the places. What the page adds is there before a conversation is drawn. */
export const cardsInOrder = (): readonly UnderAnswer[] => (inOrder ??= [...underAnswer.all()].sort((a, b) => PLACES.indexOf(a.at) - PLACES.indexOf(b.at)));
let inOrder: readonly UnderAnswer[] | null = null;

/** What the builder found in the gallery instead of building. `original`: the request it answered, as long as it is in the conversation; `live`: the tiles can be tried. */
export const FoundTiles = place<{ run: string; offers: readonly OfferCard[]; original: string | null; live: boolean }>();
/** A tile's copy for others that the run made. `latest`: no later answer has one of this tile. */
export const PreparedCopy = place<{ name: string; title: string; latest: boolean }>();
/** That the run changed a tile which others can take, at the time of the answer; one of the next steps. */
export const ChangedOffer = place<{ name: string; title: string; at: string }>();
/** That the run made one tile of the person's and its newer version, for them to look at; one of the next steps. */
export const MergedTile = place<{ name: string; title: string }>();
