// The window of a file that a tile's own reader reads (file-reading.ts): that it is read, then the tile as
// it would be with what was read (Proposed.tsx), or why there is nothing to take over and the way on with
// the assistant. Closed, the reading goes on: what it proposes waits under the bell.

import { useId, useRef } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { useWindow } from '../windows.ts';
import { useTitleOf } from './around.ts';
import { askAboutReading, closeReading, fileReading, quoted, readingWords, type FileReading } from './file-reading.ts';
import { NotKnown, ProposedLook } from './Proposed.tsx';

/** The window, while there is a file that this page had read. */
export function FileReadingWindow() {
  const asked = useHeld(fileReading);
  if (!asked) return null;
  const proposal = asked.reading?.state === 'proposed' ? asked.reading.proposal : undefined;
  if (proposal !== undefined) return <ProposedLook key={asked.n} id={proposal} onClose={closeReading} />;
  return <Reading key={asked.n} asked={asked} />;
}

function Reading({ asked }: { asked: FileReading }) {
  const title = useTitleOf()(asked.tile);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useWindow(ref);
  const said = readingWords(asked);
  // Closed at once and not with the dialog's own event, which comes later: how it ends meanwhile would be shown to nobody.
  const close = () => {
    ref.current?.close();
    closeReading();
  };
  // The tile holds all of it already; what its reader was not sure of is said all the same.
  const same = asked.reading?.state === 'same' ? asked.reading : null;
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      data-testid="file-reading"
      data-state={asked.error !== null ? 'failed' : (asked.reading?.state ?? 'reading')}
      onClose={closeReading}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={titleId}>{t('A file for “{title}”', { title })}</h2>
          <CloseButton onClick={close} />
        </header>
        {said === null ? (
          <>
            <p role="status">
              <SpinnerIcon size={13} /> {t('The tile reads “{file}”…', { file: quoted(asked.name) })}
            </p>
            <p className="field-hint">{t('Nothing changes before you have seen it. You can close this: what it read then waits under the bell.')}</p>
          </>
        ) : (
          <>
            <p role="status">{said}</p>
            {same?.unsure && <NotKnown unsure={same.unsure} />}
            {!same && <p className="field-hint">{t('Nothing in the tile has changed. The assistant can look at the file instead.')}</p>}
            <footer className="dialog-foot">
              <button type="button" className="button" onClick={close}>
                {t('Close')}
              </button>
              {!same && (
                <button type="button" className="button button-primary" onClick={() => void askAboutReading(asked)}>
                  {t('Ask the assistant')}
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}
