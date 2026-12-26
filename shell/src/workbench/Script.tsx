// A script of the person's own, without an AI (a widget.json of kind "script"): what its tile shows, which is the end of what
// the last run printed; the window it is written and changed in; and its card in the gallery, which opens the window.

import { useEffect, useId, useState } from 'react';
import { CheckIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { boardAgain } from '../parts/edits.ts';
import { toBoard } from '../parts/to-board.ts';
import { canReach } from '../rules/workspace.ts';
import type { OwnScript, ShownScript } from '../server/index.ts';
import type { RefreshStatus } from '../shared/index.ts';
import { whenWorkspaceBack } from '../tile/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { ScriptForm } from './ScriptForm.tsx';
import { addScript, changeScript, readScript } from './scripts.ts';

/** What the last run printed, and under it why it failed. It is text, whatever is in it. */
export function ScriptBody({ status }: { status: RefreshStatus | undefined }) {
  const failure = status?.ok === false ? saidText(status.message.trim(), status.messageSaid) : '';
  const output = status?.output ?? '';
  const quiet = !status || status.ok === null ? t('It has not run yet. What it prints shows here.') : output === '' && failure === '' ? t('It ran and printed nothing.') : null;
  return (
    // Focusable, so that the keyboard scrolls a long output.
    <div className="script-body" tabIndex={0} role="group" aria-label={t('What the script printed')} data-testid="script-output">
      {quiet ? <p className="script-quiet">{quiet}</p> : output && <pre>{output}</pre>}
      {failure && <pre data-failed="">{failure}</pre>}
    </div>
  );
}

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

function CardActions({ titleId }: { titleId: string }) {
  const workspace = useWorkspace();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const reachable = canReach(workspace);
  return (
    <>
      <div className="gallery-actions">
        <button type="button" className="button" aria-describedby={titleId} disabled={!reachable} title={reachable ? undefined : t('Your AI is offline')} onClick={() => setOpen(true)}>
          {t('Write a script')}
        </button>
        {added !== null && (
          <p className="gallery-added" role="status">
            <CheckIcon size={13} />
            <span>{t('Added.')}</span>
            <a
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                if (event.defaultPrevented) toBoard.showTile(added);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        )}
      </div>
      {open && <ScriptDialog onClose={() => setOpen(false)} onAdded={setAdded} />}
    </>
  );
}

/**
 * The card in the gallery (components/OwnCards.tsx), for a board with a workspace that runs scripts, and for whoever may
 * have their board changed. A board has as many scripts as the person likes.
 */
export const scriptCard = {
  title: () => t('A script of your own'),
  text: () => t('Write a few lines in Python, JavaScript or for the shell. They run as often as you say, without an AI, and the tile shows what they print. Only you see it.'),
  shown: ({ onHub, noBuilder }: { onHub: boolean; noBuilder: boolean }) => !onHub && !noBuilder,
  Picture: () => (
    <div className="preview script-example" aria-hidden="true">
      <pre>{t('Backup: done, 03:12\nDisk: 61 % used\nWebsite: up for 41 days')}</pre>
    </div>
  ),
  Actions: CardActions,
};
