// The card in the gallery for whoever has the tile of what the assistant knows (MemoryTile.tsx) and took it off
// the board: it goes back from here. Nobody else is offered one, because the notebook's graph shows the same,
// with the person's own notes (NotebookGraph.tsx). It stands among the tiles that come ready-made and is drawn
// by the page: the tile is for its owner alone, so it is no entry of the library, which others take from.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { CheckIcon, SpinnerIcon } from '../parts/icons.tsx';
import { waitingWord } from '../parts/Waking.tsx';
import { linkTo } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { toBoard } from '../parts/to-board.ts';
import { hasAssistantHere } from '../rules/assistants.ts';
import { canReach } from '../rules/workspace.ts';
import type { PageKind, BoardResponse } from '../server/index.ts';
import { hasPinnedWidget } from '../shared/index.ts';
import { useWaking } from '../workspace/index.ts';
import { around } from './around.ts';
import { SmallPicture } from './Mark.tsx';
import { EMPTY_OUTLINE, knownPages } from './pages.ts';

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
const memoryTile = (board: BoardResponse): string | undefined => Object.keys(board.widgets).find((name) => board.widgets[name]!.manifest.kind === 'memory');

/** The card's button, which puts the tile back on the board. */
function PutBack({ board, titleId }: { board: BoardResponse; titleId: string }) {
  const [added, setAdded] = useState(false);
  const { busy, error, run } = useAction();
  const waking = useWaking();
  const there = memoryTile(board)!;
  const reachable = canReach(board.workspace);
  const add = async () => {
    await toBoard.putOnBoard(there, board.widgets[there]!.manifest.size);
    setAdded(true);
  };
  return (
    <>
      <div className="gallery-actions">
        {hasPinnedWidget(board.board.pinned, there) ? (
          <p className="gallery-added" role={added ? 'status' : undefined}>
            <CheckIcon size={13} />
            <span>{added ? t('Added.') : t('On your board.')}</span>
            <a
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                if (event.defaultPrevented) toBoard.showTile(there);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        ) : (
          <button type="button" className="button" aria-describedby={titleId} disabled={busy !== null || !reachable} title={reachable ? undefined : t('Your AI is offline')} onClick={() => void run(add)}>
            {busy !== null && <SpinnerIcon size={12} />} {busy !== null && waking ? waitingWord() : t('Put back#tile')}
          </button>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The card as the gallery's list of own cards takes it. */
export const memoryCard = {
  title: () => t('Memory'),
  text: () => t('What your assistant knows, as pages that are linked with each other. You see it, and you can correct it. Only you.'),
  shown: ({ board, onHub }: { board: BoardResponse; onHub: boolean }) => memoryTile(board) !== undefined && hasAssistantHere(board, onHub),
  Picture: () => (
    <div className="preview memory-example">
      <SmallPicture around={example()} />
    </div>
  ),
  Actions: PutBack,
};
