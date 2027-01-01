// The list "Taken off the board" of the bar's "+" (AddMenu.tsx), from which a tile goes back to a free place.

import { useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { AskFirst } from '../parts/AskFirst.tsx';
import { linkTo, navigate } from '../parts/hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { canReach } from '../rules/workspace.ts';
import type { BoardResponse } from '../server/index.ts';
import { hasPinnedWidget, parseWidgetRef } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import type { PutBack } from './AddMenu.tsx';
import { putOnBoard, removeTile } from './arrangement.ts';
import { showTile } from './new-tiles.ts';

interface TakenOffDialogProps {
  board: BoardResponse;
  /** The board lives on the hub, without a workspace. */
  onHub: boolean;
  putBack?: PutBack;
  onClose: () => void;
}

/**
 * The person's own tiles that are not on the board, each with the way back onto it (into the folder,
 * while its page is open). On a board that lives on the hub, which has no builder to do it, a tile can
 * also be removed for good from here, after a question.
 */
export function TakenOffDialog({ board, onHub, putBack, onClose }: TakenOffDialogProps) {
  const modal = useModal(onClose);
  const titleId = useId();
  /** The tile whose removal is being asked about. */
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, clear, run } = useAction();
  const ask = (tile: string | null) => {
    clear();
    setRemoving(tile);
  };
  // An edit of the layout wakes a sleeping workspace, or runs directly on the hub.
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
        <Head id={titleId} title={t('Taken off the board')} lead={off.length > 0 ? t('Tiles you took off the board. Everything in them is still there.') : undefined} onClose={onClose} />
        {off.length === 0 && <p>{t('All your tiles are on the board.')}</p>}
        {!online && off.length > 0 && (
          <p className="arrange-offline" role="status">
            {t('Your AI is offline. You can change your board when it’s back')}
          </p>
        )}
        {off.length > 0 && (
          <ul className="taken-off-list">
            {off.map(({ name, title, size }) => (
              <li key={name} data-widget={name}>
                <span className="taken-off-title">{title}</span>
                <span className="taken-off-actions">
                  {mayRemove && (
                    <button type="button" className="button button-small" aria-label={t('Remove {title}', { title })} aria-expanded={removing === name} disabled={busy !== null} onClick={() => ask(name)}>
                      {t('Remove')}
                    </button>
                  )}
                  <button type="button" className="button button-small button-primary" disabled={!online || busy !== null} aria-label={`${word}: ${title}`} onClick={() => put(name, size)}>
                    {word}
                  </button>
                </span>
                {removing === name && (
                  <AskFirst about={t('Remove {title}', { title })} yes={t('Remove')} busy={busy !== null} onYes={() => void run(() => removeTile(name)).then((gone) => gone && setRemoving(null))} onNo={() => ask(null)}>
                    {t('Remove {title}? You can bring the tile back from History, but its data only for 7 days.', { title })}
                  </AskFirst>
                )}
                {removing === name && error && (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="share-hint">
          {tx('Find tiles that others share with you under {shared}.', {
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
