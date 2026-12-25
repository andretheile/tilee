// Several tiles that somebody shared with the person in one go, made into a folder of the person's own.

import { useId, useState } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { FolderNameField } from '../parts/FolderNameField.tsx';
import { checkFolderName } from '../rules/board-rules.ts';
import { joinAnd } from '../tile-names.ts';
import { shared } from './shares.ts';
import { useSurroundings } from './surroundings.ts';
import { useLastStep } from './use-last-step.ts';

/** A size for a tile whose manifest names none. */
const DEFAULT_SIZE = { w: 4, h: 3 };

/** `name`: what the owner calls the folder that they shared, to start with. */
export function SharedFolderDialog({ owner, tiles, name: start, onClose }: { owner: string; tiles: readonly { ref: string; title: string }[]; name: string; onClose: () => void }) {
  const { makeFolder } = useSurroundings();
  const modal = useModal(onClose);
  const titleId = useId();
  const [name, setName] = useState(start);
  const { busy, error, run } = useLastStep(onClose);
  const checked = checkFolderName(name);
  const sizeOf = (ref: string) => shared.get().value?.widgets.find((tile) => tile.ref === ref)?.manifest.size ?? DEFAULT_SIZE;
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="shared-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('A folder for the tiles from {name}', { name: owner })} lead={joinAnd(tiles.map((tile) => `“${tile.title}”`))} hint={<p>{t('The folder is yours: arrange it as you like. The tiles stay {name}’s, and go when {name} stops sharing them.', { name: owner })}</p>} onClose={onClose} />
        <form
          className="folder-new"
          onSubmit={(event) => {
            event.preventDefault();
            if (checked !== null) void run(() => makeFolder(checked, tiles.map(({ ref }) => ({ ref, size: sizeOf(ref) }))));
          }}
        >
          <FolderNameField label={t('Name of the folder')} value={name} onChange={setName} />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button type="submit" className="button button-primary" disabled={checked === null || busy}>
              {busy && <SpinnerIcon size={13} />}
              {t('Create folder')}
            </button>
          </footer>
        </form>
      </div>
    </dialog>
  );
}
