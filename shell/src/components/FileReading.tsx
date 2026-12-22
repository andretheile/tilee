// The window of a file that a tile's own reader reads (file-reading.ts): that it is read, then the tile as
// it would be with what was read (Proposed.tsx), or why there is nothing to take over and the way on with
// the assistant. Closed, the reading goes on: what it proposes waits under the bell.

import { useEffect, useId, useRef } from 'react';
import type { BoardClient, ClientState } from '../client.ts';
import { quoted, readingWords, type FileReading } from '../file-reading.ts';
import { t } from '../i18n/index.ts';
import { CloseIcon, SpinnerIcon } from './icons.tsx';
import { contentsTitle, NotKnown, ProposedLook } from './Proposed.tsx';

export function FileReadingWindow({ asked, client, state }: { asked: FileReading; client: BoardClient; state: ClientState }) {
  const proposal = asked.reading?.state === 'proposed' ? asked.reading.proposal : undefined;
  if (proposal !== undefined) return <ProposedLook id={proposal} client={client} onClose={() => client.closeReading()} />;
  return <Reading asked={asked} client={client} title={contentsTitle(state, asked.tile)} />;
}

function Reading({ asked, client, title }: { asked: FileReading; client: BoardClient; title: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const said = readingWords(asked);
  const unsure = asked.reading?.unsure;
  // Closed at once and not with the dialog's own event, which comes later: how it ends meanwhile would be shown to nobody.
  const close = () => {
    ref.current?.close();
    client.closeReading();
  };
  const same = asked.reading?.state === 'same';
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      data-testid="file-reading"
      data-state={asked.error !== null ? 'failed' : (asked.reading?.state ?? 'reading')}
      onClose={() => client.closeReading()}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={titleId}>{t('A file for “{title}”', { title })}</h2>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={close}>
            <CloseIcon size={14} />
          </button>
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
            {unsure && <NotKnown unsure={unsure} />}
            {!same && <p className="field-hint">{t('Nothing in the tile has changed. The assistant can look at the file instead.')}</p>}
            <footer className="dialog-foot">
              <button type="button" className="button" onClick={close}>
                {t('Close')}
              </button>
              {!same && (
                <button type="button" className="button button-primary" onClick={() => void client.askAboutReading(asked)}>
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
