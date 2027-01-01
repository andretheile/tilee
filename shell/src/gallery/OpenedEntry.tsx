// A tile of the gallery, opened from its card to be tried: as large as the window, as a tile of the board in full screen,
// in its open view and with the made-up example. Above it stands the rest of what is said of it, below it what can be done
// with it. Nothing pressed in it is kept: closed, it is gone. It is as wide as an opened tile of the board, in the window's
// middle; only one that needs more has the whole width.

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import { useNarrow } from '../parts/hooks.ts';
import { BackIcon, CloseIcon } from '../parts/icons.tsx';
import { useWindow } from '../parts/windows.ts';
import { PreviewFrame } from '../tile/index.ts';
import { Facts, type EntryShown } from './CardFace.tsx';
import { closeTry, useTrying } from './trying.ts';

interface Props extends EntryShown {
  /** What can be done with it, for its foot; nothing for one's own, whose card has it. */
  children?: React.ReactNode;
}

/** The window of an entry, while its tile stands open. */
export function OpenedEntry(props: Props) {
  const open = useTrying(props.entry.id);
  return open && props.entry.preview !== undefined ? <Opened {...props} /> : null;
}

function Opened({ entry, example, tokens, onStale, appName, needsWorkspace, onHub, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const narrow = useNarrow();
  // The frame keeps the address that it loaded, as every listing makes a new one, until that has run out: a gallery left
  // open for some hours.
  const address = entry.preview!;
  const [stale, setStale] = useState<string | null>(null);
  useWindow(ref);
  useLayoutEffect(() => {
    const dialog = ref.current;
    // Gone by Back: closed first, so that the focus goes to where it came from.
    return () => dialog?.close();
  }, []);
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="dialog gallery-opened" aria-labelledby={titleId} data-entry={entry.id} data-wide={example?.wide ? '' : undefined} onClose={() => ref.current?.open || closeTry()}>
      <header className="gallery-opened-head">
        <h2 id={titleId}>{entry.title}</h2>
        {/* Where a tile of the board has its way out: before the title on a phone, else at the end. */}
        <button type="button" className="icon-button" aria-label={t('Close {title}', { title: entry.title })} title={t('Close')} onClick={close}>
          {narrow ? <BackIcon size={16} /> : <CloseIcon size={14} />}
        </button>
      </header>
      <div className="gallery-opened-says">
        {entry.description && <p className="gallery-card-desc">{entry.description}</p>}
        <Facts entry={entry} appName={appName} needsWorkspace={needsWorkspace} onHub={onHub} whole />
        <p className="gallery-opened-example">{t('This is example data. Nothing you change here is saved.')}</p>
      </div>
      <div className="tile gallery-opened-tile">
        {example && (
          <PreviewFrame
            key={`${entry.version}:${stale !== null && stale !== address}`}
            url={address}
            name={entry.widget}
            example={example.value}
            title={entry.title}
            tokens={tokens}
            onStale={() => (setStale(address), onStale())}
            tryIn={null}
            live
            onEscape={close}
          />
        )}
      </div>
      {children && <footer className="gallery-opened-foot">{children}</footer>}
    </dialog>
  );
}
