// What a person opens, out of a part of the page that comes after the board (chunks.ts). It is there at nearly every
// press, as the page asks for it soon after the board (`loadSoon`); this is for the presses before that, and for a
// connection that is gone. The page fills a place with it (page/), so whoever opens it need not know of it.

import { createElement, useEffect, useId, useState, type ComponentType } from 'react';
import type { Chunk } from '../chunks.ts';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useChunk } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { Head, useModal } from './Dialog.tsx';

/** So long nothing shows for a window that is on its way: one that says so and goes at once would only flash. */
const MOMENT_MS = 400;

/** The window that `pick` takes from the part. Some say when they close whether something was done. */
export function lateWindow<Part, Props extends { onClose: (done: boolean) => void }>(part: Chunk<Part>, pick: (part: Part) => ComponentType<Props>): ComponentType<Props> {
  return function LateWindow(props: Props) {
    const { part: there, failed, retry } = useChunk(part);
    return there ? createElement(pick(there), props) : <OnItsWay failed={failed} onRetry={retry} onClose={() => props.onClose(false)} />;
  };
}

/**
 * The same for what stands in a place of the page. `className`: of the place until then. `Waits`: what stands there while it
 * loads, in the shape of what follows. `quiet`: nothing does, as there may be nothing to show.
 */
export function latePart<Part, Props extends object>(part: Chunk<Part>, pick: (part: Part) => ComponentType<Props>, { className, Waits = LoadingRows, quiet }: { className?: string; Waits?: ComponentType; quiet?: true } = {}): ComponentType<Props> {
  return function LatePart(props: Props) {
    const { part: there, failed, retry } = useChunk(part);
    if (there) return createElement(pick(there), props);
    if (quiet && !failed) return null;
    return (
      <div className={className}>
        <div className="late-part">{failed ? <DidNotCome onRetry={retry} /> : <Waits />}</div>
      </div>
    );
  };
}

function OnItsWay({ failed, onRetry, onClose }: { failed: boolean; onRetry: () => void; onClose: () => void }) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), MOMENT_MS);
    return () => clearTimeout(timer);
  }, []);
  // Once it stands it stays, also while it is tried again.
  const [stands, setStands] = useState(false);
  if (!stands && (isLong || failed)) setStands(true);
  return stands && <Window failed={failed} onRetry={onRetry} onClose={onClose} />;
}

function Window({ failed, onRetry, onClose }: { failed: boolean; onRetry: () => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="on-its-way">
      <div className="dialog-body">
        <Head id={titleId} title={failed ? t('That did not load') : t('Loading…')} onClose={onClose} />
        {failed ? <DidNotCome onRetry={onRetry} /> : <LoadingRows />}
      </div>
    </dialog>
  );
}

function DidNotCome({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="did-not-come" role="alert">
      <p>{t('It could not be loaded. Check your connection, or reload the page.')}</p>
      <button type="button" className="button" onClick={onRetry}>
        {t('Try again')}
      </button>
    </div>
  );
}
