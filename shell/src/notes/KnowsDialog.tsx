// The window with everything one assistant knows and is told, "What “Coach” knows": how
// the person wishes it to be, what it noted, and the instructions their builder wrote for its tile.
// The tile's or the folder's menu opens it, and the chat's head; the board's own, "What your assistant
// knows", leads to those of the tiles.
//
// - The notes are files of the workspace, read when this window asks and kept nowhere else, so that they are gone from
//   the page with the window.
// - What it noted and only the person can decide stands above the pages, "To check" (ToCheck.tsx).
// - A correction reaches the notes, not what a conversation has read before: the window says so, and
//   offers a new conversation beside it (Done.tsx).

import { useEffect, useId, useRef, useState } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { BackIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { place } from '../parts/offers.ts';
import type { AssistantWish, NotesOutline } from '../server/index.ts';
import { folderByKey } from '../shared/index.ts';
import { openFromTile } from '../sheet.ts';
import { useWindow } from '../windows.ts';
import { DoneNotice, type Done } from './Done.tsx';
import { loadWishes } from './hub.ts';
import { Noted } from './Noted.tsx';
import { NotePage } from './NotePage.tsx';
import type { SetKey } from './pages.ts';
import { useSurroundings, useTileChats } from './surroundings.ts';
import { nameOfSet } from './words.ts';
import { WishField } from './WishField.tsx';

/** The instructions that the builder wrote for these tiles, each with its switch. `titled`: each says for which tile. */
export const InstructionsOf = place<{ tiles: readonly string[]; titled: boolean }>();

/** The person's words to every assistant; null until they were read. */
function useWishes() {
  const [wishes, setWishes] = useState<AssistantWish[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    loadWishes().then(
      (loaded) => current && setWishes(loaded),
      (failure: unknown) => current && setError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, []);
  return { wishes, setWishes, error };
}

export function KnowsDialog({ set: first, onClose }: { set: SetKey; onClose: () => void }) {
  const around = useSurroundings();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [set, setSet] = useState<SetKey>(first);
  const [path, setPath] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const { wishes, setWishes, error } = useWishes();
  // The outlines this window has read: shown at once on the way back, while they are read again.
  const outlines = useRef(new Map<SetKey, NotesOutline>());
  useWindow(ref);
  useTileChats();

  /** Shows another part of the window from its top, with the focus on its name. */
  const go = (to: { set?: SetKey; path?: string | null }) => {
    if (to.set !== undefined) {
      setSet(to.set);
      setDone(null);
    }
    setPath(to.path ?? null);
    ref.current?.scrollTo({ top: 0 });
    window.requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  };
  const close = () => ref.current?.close();
  return (
    <dialog
      ref={ref}
      className="dialog knows-dialog"
      aria-labelledby={titleId}
      data-testid="knows"
      data-set={set ?? ''}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            {set !== first && (
              <button type="button" className="knows-back" onClick={() => go({ set: first })}>
                <BackIcon size={13} /> {t('What your assistant knows')}
              </button>
            )}
            <h2 id={titleId} ref={heading} tabIndex={-1}>
              {set === null ? t('What your assistant knows') : t('What “{title}” knows', { title: nameOfSet(around, set) })}
            </h2>
            {path === null && <p className="dialog-lead">{t('How this assistant should be, and what it keeps about you. You can correct all of it here.')}</p>}
          </div>
          <CloseButton onClick={close} />
        </header>
        {done && <DoneNotice done={done} set={set} onDone={() => setDone(null)} />}
        {/* What belongs to one assistant starts anew with another. */}
        {path === null ? (
          <div className="knows-parts" key={set ?? ''}>
            <section className="share-section" aria-labelledby={`${titleId}-wish`}>
              <h3 className="share-heading" id={`${titleId}-wish`}>
                {t('How it should be')}
              </h3>
              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : wishes === null ? (
                <LoadingRows />
              ) : (
                <WishField set={set} saved={wishes.find((w) => w.set === set)?.text ?? ''} labelled={`${titleId}-wish`} onSaved={setWishes} />
              )}
            </section>
            <Noted set={set} read={outlines.current} wishes={wishes ?? []} onOpen={(to) => go({ path: to })} onSet={(to) => go({ set: to })} onDone={setDone} onChat={close} />
            {set !== null && <BuilderWrote set={set} />}
          </div>
        ) : (
          <NotePage
            key={`${set ?? ''}\n${path}`}
            set={set}
            path={path}
            onOpen={(to) => go({ path: to })}
            onDone={setDone}
            onChat={(run) => {
              close();
              around.showAnswer(run.conversation, run.message!);
            }}
            onAsked={close}
            onTile={(tile) => {
              close();
              openFromTile(around.board!.board.pinned, tile);
            }}
          />
        )}
      </div>
    </dialog>
  );
}

/** The instructions the builder wrote for the assistant's tile, or for the tiles of its folder. */
function BuilderWrote({ set }: { set: string }) {
  const { board } = useSurroundings();
  const headingId = useId();
  const folder = board ? folderByKey(board.board.pinned, set) : null;
  return (
    <section className="share-section" aria-labelledby={headingId} data-testid="knows-instructions">
      <h3 className="share-heading" id={headingId}>
        {t('Instructions from your builder')}
      </h3>
      <InstructionsOf tiles={folder ? folder.subTiles.map((sub) => sub.widget) : [set]} titled={folder !== null} />
    </section>
  );
}
