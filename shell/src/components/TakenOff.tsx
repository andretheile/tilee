// Tiles off the board. Taking one off (a tile's own menu, board/use-taken-off.tsx) deletes nothing: a line at the foot
// of the screen offers "Undo" for some seconds, which puts it where it was, and after that it waits in
// the list "Taken off the board" of the bar's "+" (AddTile.tsx), from which it goes to a free place.

import { useEffect, useId, useRef, useState } from 'react';
import { hasPinnedWidget, parseWidgetRef, type PinnedEntry } from '../shared/index.ts';
import { canReach, errorSentence, type ClientState } from '../client.ts';
import { putOnBoard, removeTile } from '../board/arrangement.ts';
import { showTile } from '../board/new-tiles.ts';
import { cameByKey } from '../focus.ts';
import { linkTo, navigate } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { shownTitle } from '../tile/index.ts';
import type { PutBack } from './AddTile.tsx';
import { Head, useModal } from '../parts/Dialog.tsx';

/** How long "Undo" stands. */
const UNDO_MS = 8000;

/** A tile just taken off: its title, and the board as it was before. */
export interface TakenOff {
  widget: string;
  title: string;
  before: readonly PinnedEntry[];
}

/**
 * What was taken off, with "Undo", for some seconds; it waits while the pointer or the focus is on it.
 * After a key the focus goes to "Undo", as the menu that had it is gone with its tile. The element is
 * always there, so that a screen reader hears what comes into it.
 */
export function TakenOffNotice({ taken, onUndo, onEnd }: { taken: TakenOff | null; onUndo: () => void; onEnd: () => void }) {
  const [held, setHeld] = useState(false);
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setHeld(false);
    if (taken && cameByKey()) undo.current?.focus({ preventScroll: true });
  }, [taken]);
  useEffect(() => {
    if (!taken || held) return;
    const timer = window.setTimeout(onEnd, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [taken, held, onEnd]);
  return (
    <div
      className="taken-off-notice"
      role="status"
      data-testid="taken-off-notice"
      data-shown={taken ? '' : undefined}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      {taken && (
        <>
          <span>{t('“{title}” is off the board. You find it under +.', { title: taken.title })}</span>
          <button ref={undo} type="button" className="button button-small" onClick={onUndo}>
            {t('Undo')}
          </button>
        </>
      )}
    </div>
  );
}

/**
 * The person's own tiles that are not on the board, each with the way back onto it (into the folder,
 * while its page is open). On a board that lives on the hub, which has no builder to do it, a tile can
 * also be removed for good from here, after a question.
 */
export function TakenOffDialog({ state, putBack, onClose }: { state: ClientState; putBack?: PutBack; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  /** The tile whose removal is being asked about, and what went wrong with one. */
  const [removing, setRemoving] = useState<{ name: string; busy: boolean; error: string | null } | null>(null);
  const { board } = state;
  if (!board) return null;
  // An edit of the layout wakes a sleeping workspace, or runs directly on the hub.
  const onHub = state.workspaceMode === 'hub';
  const online = canReach(board.workspace) || onHub;
  const mayRemove = onHub && !canReach(board.workspace);
  const off = Object.entries(board.widgets)
    .filter(([name]) => !parseWidgetRef(name) && !hasPinnedWidget(board.board.pinned, name))
    .map(([name, info]) => ({ name, title: shownTitle(info.manifest), size: info.manifest.size }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const put = (name: string, size: { w: number; h: number }) => {
    onClose();
    if (putBack) return putBack.run(name);
    // From a page beside the board: it goes there with the tile.
    void putOnBoard(name, size);
    showTile(name);
    navigate('/');
  };
  const word = putBack?.folder ? t('Put into this folder') : t('Put back#tile');
  return (
    <dialog {...modal} className="dialog taken-off-dialog" aria-labelledby={titleId} data-testid="taken-off">
      <div className="dialog-body">
        <Head id={titleId} title={t('Taken off the board')} lead={off.length > 0 ? t('Your tiles that are not on the board now. What is in them is kept.') : undefined} onClose={onClose} />
        {off.length === 0 && <p>{t('Every tile is on the board.')}</p>}
        {!online && off.length > 0 && (
          <p className="arrange-offline" role="status">
            {t('Your AI is offline, so your board cannot change now')}
          </p>
        )}
        {off.length > 0 && (
          <ul className="taken-off-list">
            {off.map(({ name, title, size }) => (
              <li key={name} data-widget={name}>
                <span className="taken-off-title">{title}</span>
                {removing?.name === name ? (
                  <div className="secret-confirm" role="group" aria-label={t('Remove {title}', { title })}>
                    <p>{t('Remove {title} for good? Its data is kept for 7 days, and History can bring it back.', { title })}</p>
                    <button
                      type="button"
                      className="button button-small button-danger"
                      autoFocus
                      disabled={removing.busy}
                      onClick={() => {
                        setRemoving({ name, busy: true, error: null });
                        removeTile(name).then(
                          () => setRemoving(null),
                          (error: unknown) => setRemoving({ name, busy: false, error: errorSentence(error) }),
                        );
                      }}
                    >
                      {t('Remove')}
                    </button>
                    <button type="button" className="button button-small" disabled={removing.busy} onClick={() => setRemoving(null)}>
                      {t('Cancel')}
                    </button>
                    {removing.error && (
                      <p className="form-error" role="alert">
                        {removing.error}
                      </p>
                    )}
                  </div>
                ) : (
                  <span className="taken-off-actions">
                    {mayRemove && (
                      <button type="button" className="button button-small" aria-label={t('Remove {title}', { title })} onClick={() => setRemoving({ name, busy: false, error: null })}>
                        {t('Remove')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button-small button-primary"
                      disabled={!online}
                      aria-label={`${word}: ${title}`}
                      onClick={() => put(name, size)}
                    >
                      {word}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="share-hint">
          {tx('A tile that somebody shares with you is under {shared}.', {
            shared: (
              <a href="/shared" onClick={linkTo('/shared')}>
                {t('Shared with me')}
              </a>
            ),
          })}
        </p>
      </div>
    </dialog>
  );
}
