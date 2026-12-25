// The card in the gallery for whoever has the tile of what the assistant knows (Memory.tsx) and took it off
// the board: it goes back from here. Nobody else is offered one, because the notebook's graph shows the same,
// with the person's own notes (NotebookGraph.tsx). It stands among the tiles that come ready-made and is drawn
// by the page: the tile is for its owner alone, so it is no entry of the library, which others take from.

import { useId, useState } from 'react';
import { EMPTY_OUTLINE, hasPinnedWidget, type BoardResponse, type PageKind } from '../shared/index.ts';
import { canReach, errorSentence, type BoardClient } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { around, knownPages } from '../memory-map.ts';
import { firstSentence } from './GalleryCards.tsx';
import { CheckIcon, SpinnerIcon } from './icons.tsx';
import { SmallPicture } from './Memory.tsx';
import { useWaking, waitingWord } from './Waking.tsx';

const memoryTitle = () => t('Memory');
const memoryText = () => t('What your assistant knows, as pages that are linked with each other. You see it, and you can correct it. Only you.');

/** Whether the search's words fit the card. */
export function memoryFits(query: string): boolean {
  const words = `${memoryTitle()} ${memoryText()}`.toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => words.includes(word));
}

/** Made-up pages, as on every card of the gallery. */
function example() {
  const page = (title: string, kind: PageKind, ...links: string[]) => ({
    path: title, page: true, id: null, title, kind, about: '', facts: 1, others: 0, newest: null, tiles: [],
    links: links.map((to) => ({ fact: null, to, page: to, why: '', needs: false })),
  });
  const [mia, school, choir, hike, reading] = [t('Mia'), t('School#example'), t('Choir#example'), t('Hike#example'), t('Reading#example')];
  const pages = knownPages(new Map([[null, { ...EMPTY_OUTLINE, entries: [page(mia, 'person', school, choir, hike, reading), page(school, 'place', reading), page(choir, 'habit'), page(hike, 'plan'), page(reading, 'topic')] }]]));
  return around(pages, [...pages.values()][0]!, 4);
}

/** The tile Memory of this board, on it or taken off. */
export const memoryTile = (board: BoardResponse): string | undefined => Object.keys(board.widgets).find((name) => board.widgets[name]!.manifest.kind === 'memory');

export function MemoryCard({ board, client, there }: { board: BoardResponse; client: BoardClient; there: string }) {
  const titleId = useId();
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waking = useWaking(client);
  const onBoard = hasPinnedWidget(board.board.pinned, there);
  const reachable = canReach(board.workspace);
  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      await client.putOnBoard(there, board.widgets[there]!.manifest.size);
      setAdded(true);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setAdding(false);
    }
  };
  return (
    <article className="gallery-card" aria-labelledby={titleId} data-testid="memory-card">
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {memoryTitle()}
        </h3>
      </div>
      <p className="gallery-card-desc">{firstSentence(memoryText())}</p>
      <div className="tile gallery-preview">
        <div className="preview memory-example">
          <SmallPicture around={example()} />
        </div>
      </div>
      <div className="gallery-actions">
        {onBoard ? (
          <p className="gallery-added" role={added ? 'status' : undefined}>
            <CheckIcon size={13} />
            <span>{added ? t('Added.') : t('On your board.')}</span>
            <a
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                if (event.defaultPrevented) client.showTile(there);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        ) : (
          <button type="button" className="button" aria-describedby={titleId} disabled={adding || !reachable} title={reachable ? undefined : t('Your AI is offline')} onClick={() => void add()}>
            {adding && <SpinnerIcon size={12} />} {adding && waking ? waitingWord() : t('Put back#tile')}
          </button>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
