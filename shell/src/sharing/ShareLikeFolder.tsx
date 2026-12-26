// Asked once, where the page puts a tile into a folder whose other tiles are all shared with the same people: whether it
// is to be shared with them too.

import { useId } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { PinnedFolder } from '../shared/index.ts';
import { joinAnd } from '../tile/index.ts';
import { audienceOfRest, NOBODY } from './like-folder.ts';
import { shareTiles } from './shares.ts';
import { useSurroundings } from './surroundings.ts';
import { useLastStep } from './use-last-step.ts';

export function ShareLikeFolderDialog({ widget, title, folder, folderName, onClose }: { widget: string; title: string; folder: PinnedFolder; folderName: string; onClose: () => void }) {
  const { board } = useSurroundings();
  const modal = useModal(onClose);
  const titleId = useId();
  const { busy, error, run } = useLastStep(onClose);
  const { lists, persons = [], instance } = audienceOfRest(folder, widget, board) ?? NOBODY;
  const who = [...persons.map((p) => p.name), ...lists.map((l) => l.name), ...(instance ? [t('everyone on this server')] : [])];
  const yes = () =>
    run(() =>
      shareTiles([widget], {
        lists: lists.map((l) => ({ id: l.id, access: l.access })),
        persons: persons.map((p) => ({ handle: p.handle, access: p.access })),
        instance,
      }),
    );
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="share-like-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('Share “{tile}” with the same people as the rest of “{folder}”?', { tile: title, folder: folderName })} lead={t('That is {who}.', { who: joinAnd(who) })} onClose={onClose} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Not now')}
          </button>
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void yes()}>
            {busy && <SpinnerIcon size={13} />}
            {t('Share it')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
