// The window with the pages somebody shows the person, which the bell's "Look" opens, and the one that ends it. A person can
// end it any time, for what is shown now or for whatever may come from somebody.

import { useId, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { BackIcon, SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { AccountUser, ShownAnswer } from '../server/index.ts';
import { useOthersNotes } from './from-others.ts';
import { TheirPage, TheirPages } from './TheirPages.tsx';

/** The window with the pages somebody shows the person: all of them by name, and one at a time. */
export function NotesOfDialog({ owner, page: first = null, onClose }: { owner: string; page?: string | null; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  const { now, error, again } = useOthersNotes();
  const [at, setAt] = useState(first);
  const [stopping, setStopping] = useState(false);
  const theirs = now?.from.find((one) => one.owner.handle === owner);
  const only = theirs?.pages.length === 1 ? theirs.pages[0] : undefined;
  const page = theirs?.pages.find((one) => one.id === at) ?? only;
  const go = (to: string | null) => {
    setAt(to);
    window.requestAnimationFrame(() => (to === null ? body.current?.querySelector<HTMLElement>('.knows-entry') : body.current?.querySelector<HTMLElement>('.knows-page-head h3'))?.focus());
  };
  return (
    <dialog {...modal} className="dialog knows-dialog" aria-labelledby={titleId} data-testid="notes-of">
      <div className="dialog-body" ref={body}>
        <Head id={titleId} title={theirs ? t('Notes of {name}', { name: theirs.owner.name }) : t('Notes')} lead={theirs && t('Only to look. {name} decides what stands here.', { name: theirs.owner.name })} onClose={onClose} />
        {error && !theirs ? (
          <div className="knows-failed">
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="button button-small" onClick={again}>
              {t('Try again')}
            </button>
          </div>
        ) : now === null ? (
          <LoadingRows />
        ) : !theirs ? (
          <p className="field-hint">{t('Nothing is shown to you here now.')}</p>
        ) : page ? (
          <div className="knows-page" data-testid="their-page">
            {!only && (
              <button type="button" className="knows-back" onClick={() => go(null)}>
                <BackIcon size={13} /> {t('All pages')}
              </button>
            )}
            <TheirPage page={page} pages={theirs.pages} onOpen={go} />
          </div>
        ) : (
          <TheirPages pages={theirs.pages} onOpen={go} />
        )}
        {theirs && (
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={() => setStopping(true)}>
              {t('No longer show me…')}
            </button>
          </footer>
        )}
      </div>
      {stopping && theirs && <NoNotesDialog owner={theirs.owner} onClose={(done) => (setStopping(false), done && onClose())} />}
    </dialog>
  );
}

/** "No", to what somebody wants to show or shows: these, or anything from them. */
export function NoNotesDialog({ owner, onClose }: { owner: AccountUser; onClose: (done: boolean) => void }) {
  const modal = useModal(() => onClose(false));
  const titleId = useId();
  const { answer } = useOthersNotes(false);
  const { busy, error, run } = useAction();
  const say = async (what: ShownAnswer) => {
    if (await run(() => answer(owner.handle, what), what)) onClose(true);
  };
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="no-notes">
      <div className="dialog-body">
        <Head id={titleId} title={t('No notes of {name}?', { name: owner.name })} lead={t('They are gone from your board at once. What you or your assistant noted stays.')} onClose={() => onClose(false)} />
        <ul className="folder-choices">
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void say('stop')}>
              {busy === 'stop' && <SpinnerIcon size={12} />}
              {t('Not these')}
            </button>
          </li>
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void say('never')}>
              {busy === 'never' && <SpinnerIcon size={12} />}
              {t('None from {name}, also later', { name: owner.name })}
            </button>
          </li>
        </ul>
        <p className="field-hint">{t('After the second, {name} hears that you want none when they try again. You can allow it again under “Shared with me”.', { name: owner.name })}</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => onClose(false)}>
            {t('Cancel')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
