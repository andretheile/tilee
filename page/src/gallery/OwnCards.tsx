// The gallery's own cards: tiles that come ready-made too, but are no entries of the library, which others take from.
// Whoever has such a tile offers its card (page/): its words, its picture and what is pressed. The gallery draws the
// frame, and finds a card by its words as it finds the entries.

import { useId, type ComponentType } from 'react';
import { session } from '../entry/index.ts';
import { offers } from '../parts/offers.ts';
import type { BoardResponse } from '../server/index.ts';
import { useSurroundings } from './surroundings.ts';
import { firstSentence } from './words.ts';

export interface OwnCard {
  key: string;
  title: () => string;
  text: () => string;
  /** Whether this board is offered it. `noBuilder`: an administrator switched the builder off. */
  shown: (at: { board: BoardResponse; onHub: boolean; noBuilder: boolean }) => boolean;
  /** The example in it, a `.preview`. */
  Picture: ComponentType;
  /** Its `.gallery-actions`, and what they say or open. `titleId`: the card's title, which a button names. */
  Actions: ComponentType<{ board: BoardResponse; titleId: string }>;
}

export const ownCards = offers<OwnCard>();

/** Whether the search's words fit the card. */
function fits({ title, text }: OwnCard, query: string): boolean {
  const words = `${title()} ${text()}`.toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => words.includes(word));
}

/** Those that this board is offered, and that fit the search where there is one. */
export function useOwnCards(q: string): React.ReactNode[] {
  const { board } = useSurroundings();
  const here = { ...session.use(), board };
  return ownCards
    .all()
    .filter((card) => card.shown(here) && (!q || fits(card, q)))
    .map((card) => <OwnCardView key={card.key} card={card} board={board} />);
}

function OwnCardView({ card: { key, title, text, Picture, Actions }, board }: { card: OwnCard; board: BoardResponse }) {
  const titleId = useId();
  return (
    <article className="gallery-card" aria-labelledby={titleId} data-testid={`${key}-card`}>
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {title()}
        </h3>
      </div>
      <p className="gallery-card-desc">{firstSentence(text())}</p>
      <div className="tile gallery-preview">
        <Picture />
      </div>
      <Actions board={board} titleId={titleId} />
    </article>
  );
}
