// The window that a script of the person's own is written and changed in (Script.tsx).

import { useEffect, useId, useState } from 'react';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { boardAgain } from '../parts/edits.ts';
import type { OwnScript, ShownScript } from '../server/index.ts';
import { whenWorkspaceBack } from '../tile/index.ts';
import { ScriptForm } from './ScriptForm.tsx';
import { addScript, changeScript, readScript } from './scripts.ts';

const NEW: OwnScript = { title: '', language: 'python', code: '', every: '1h', whileAsleep: false, secrets: [] };

/** The script of a tile, as the workspace has it now; null while it is not known, and why it could not be read. */
function useShown(tile: string | undefined): { shown: ShownScript | null; unread: { error: unknown } | null } {
  const [shown, setShown] = useState<ShownScript | null>(null);
  const [unread, setUnread] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    if (tile === undefined) return;
    let wanted = true;
    const read = () =>
      void readScript(tile).then(
        (script) => {
          if (!wanted) return;
          wanted = false;
          setShown(script);
          setUnread(null);
        },
        (error: unknown) => wanted && setUnread({ error }),
      );
    read();
    // Opened in a moment in which the workspace was not reached: read once it is back.
    const stop = whenWorkspaceBack(tile, (there) => there && wanted && read());
    return () => {
      wanted = false;
      stop?.();
    };
  }, [tile]);
  return { shown, unread };
}

/** The window of a script: a new one, or with `tile` the one of that tile. */
export function ScriptDialog({ tile, title, onClose, onAdded }: { tile?: string; title?: string; onClose: () => void; onAdded?: (tile: string) => void }) {
  const titleId = useId();
  const { shown, unread } = useShown(tile);
  /** Something was written that closing would lose. */
  const [written, setWritten] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // A press beside the window or Escape never throws away what somebody wrote.
  const leave = () => (written && !leaving ? setLeaving(true) : onClose());
  const modal = useModal(leave);
  const save = async (script: OwnScript) => {
    if (tile !== undefined && shown) {
      await changeScript(tile, script, shown.base);
      await boardAgain();
    } else {
      const added = await addScript(script);
      await boardAgain();
      onAdded?.(added);
    }
    onClose();
  };
  return (
    <dialog {...modal} className="dialog script-dialog" aria-labelledby={titleId} data-testid="script-dialog">
      <div className="dialog-body">
        <Head
          id={titleId}
          title={tile === undefined ? t('A script of your own') : t('Script of “{title}”', { title: title ?? tile })}
          lead={t('Its tile shows what it prints.')}
          onClose={leave}
        />
        {leaving && (
          <div className="dialog-notice script-leaving" role="alert">
            <p>{t('What you wrote is not saved.')}</p>
            <button type="button" className="button button-small" onClick={() => setLeaving(false)}>
              {t('Go on writing')}
            </button>
            <button type="button" className="button button-small button-danger" onClick={onClose}>
              {t('Discard')}
            </button>
          </div>
        )}
        {unread ? (
          <p className="form-error" role="alert">
            {errorSentence(unread.error)}
          </p>
        ) : tile !== undefined && !shown ? (
          <LoadingRows />
        ) : (
          <ScriptForm script={shown?.script ?? NEW} adds={tile === undefined} onWritten={() => setWritten(true)} onSave={save} />
        )}
      </div>
    </dialog>
  );
}
