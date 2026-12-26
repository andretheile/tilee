// Putting someone else's widget on one's own board: a tile with its reference
// `@owner/name` in the first free place, at its own size, as an edit of the layout. No agent run.
// Once it is there, the button says so and offers to take it off again. Before it is put there, a
// step says whose page it is and that a widget's page can pass on what is put into it, the
// sentence a take of another person's entry says: the same step in the arrange tray.

import { useId, useRef, useState } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { CheckIcon, PinIcon, RemoveIcon, SpinnerIcon } from '../components/icons.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { t } from '../i18n/index.ts';
import { canReach, isWaking } from '../rules/workspace.ts';
import type { BoardResponse } from '../server/index.ts';
import { hasPinnedWidget } from '../shared/index.ts';
import { useWindow } from '../windows.ts';
import { othersPageSentence } from '../words/taken-tiles.ts';
import { putOnBoard, takeOffBoard } from './arrangement.ts';
import { showTile } from './new-tiles.ts';

export interface PlaceButtonProps {
  /** `@owner/name` */
  widgetRef: string;
  title: string;
  /** The owner's display name, for the step. */
  ownerName: string;
  size: { w: number; h: number };
  /** The person's own board, and whether it lives on the hub, without a workspace. */
  board: BoardResponse;
  onHub: boolean;
}

export function PlaceButton({ widgetRef, title, ownerName, size, board, onHub }: PlaceButtonProps) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (board.mode !== 'server' || board.user === widgetRef.slice(1).split('/')[0]) return null;
  const on = hasPinnedWidget(board.board.pinned, widgetRef);
  // An edit of the board wakes a sleeping workspace, or runs directly on the hub.
  const online = canReach(board.workspace) || onHub;
  const waiting = busy && isWaking(board.workspace);
  const offline = t('Your AI is offline, so your board cannot change now');
  const act = (action: () => Promise<void>) => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };
  if (on) {
    return (
      <span className="place" data-on="">
        <span className="place-on">
          <CheckIcon size={12} />
          {t('On your board')}
        </span>
        <button
          type="button"
          className="tile-action place-off"
          aria-label={t('Take {title} off your board', { title })}
          title={waiting ? waitingWord() : online ? t('Take it off your board') : offline}
          data-waiting={waiting ? '' : undefined}
          disabled={busy || !online}
          onClick={() => act(() => takeOffBoard(widgetRef))}
        >
          {busy ? <SpinnerIcon size={12} /> : <RemoveIcon size={13} />}
        </button>
      </span>
    );
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="place place-put"
        aria-label={t('Put {title} on my board', { title })}
        title={online ? t('Adds {widget} to your board', { widget: widgetRef }) : offline}
        disabled={busy || !online}
        data-waiting={waiting ? '' : undefined}
        aria-haspopup="dialog"
        onClick={() => setAsking(true)}
      >
        {busy ? <SpinnerIcon size={12} /> : <PinIcon size={12} />}
        <span>{waiting ? waitingWord() : t('Put on my board')}</span>
      </button>
      {asking && (
        <PlaceDialog
          title={title}
          ownerName={ownerName}
          label={t('Put on my board')}
          onCancel={() => {
            setAsking(false);
            button.current?.focus();
          }}
          onPut={() => {
            setAsking(false);
            // Back on the board, the person finds it there: it goes to the tile.
            showTile(widgetRef);
            act(() => putOnBoard(widgetRef, size));
          }}
        />
      )}
    </>
  );
}

/**
 * The step before another account's widget comes onto the person's board: its
 * title, the sentence, Cancel and the button that puts it there. Escape, a press beside it and
 * Cancel take nothing.
 */
function PlaceDialog({ title, ownerName, label, onPut, onCancel }: { title: string; ownerName: string; label: string; onPut: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const put = useRef(false);
  useWindow(ref);
  return (
    <dialog
      ref={ref}
      className="dialog place-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (!put.current) onCancel();
      }}
      // Inside a tile's bar or the arrange bar: nothing of a press or a key here is theirs.
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === ref.current) ref.current?.close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{t('Before you put “{title}” on your board', { title })}</h2>
            <p className="dialog-lead" data-testid="place-sentence">
              {othersPageSentence(ownerName)}
            </p>
          </div>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              put.current = true;
              ref.current?.close();
              onPut();
            }}
          >
            {label}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
