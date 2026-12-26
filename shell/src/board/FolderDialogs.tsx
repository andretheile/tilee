// The small dialogs of folders: "Put into folder…" (one of the board's folders, or a new one by its
// name), the folder's new name, and the question before a folder is dissolved. Escape, a press beside
// one and Cancel change nothing; the focus goes back to what opened it.

import { useId, useState } from 'react';
import { FolderIcon, PlusIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { FolderNameField } from '../parts/FolderNameField.tsx';
import { checkFolderName } from '../rules/board-rules.ts';

/**
 * "Put into folder…": the board's folders but the one the tile is in, each a button, and "New
 * folder…", which asks for the new folder's name.
 */
export function PutIntoFolderDialog({
  title,
  folders,
  onChoose,
  onNew,
  onClose,
}: {
  /** The tile's title. */
  title: string;
  folders: readonly { key: string; name: string }[];
  onChoose: (key: string) => void;
  /** Makes a new folder of this name, with the tile in it. */
  onNew: (name: string) => void;
  onClose: () => void;
}) {
  const modal = useModal(onClose);
  const titleId = useId();
  const [naming, setNaming] = useState(folders.length === 0);
  const [name, setName] = useState('');
  const checked = checkFolderName(name);
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="put-into-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('Put “{title}” into a folder', { title })} onClose={onClose} />
        {folders.length > 0 && (
          <ul className="folder-choices" aria-label={t('Folders')}>
            {folders.map((folder) => (
              <li key={folder.key}>
                <button type="button" className="button folder-choice" data-folder={folder.key} onClick={() => onChoose(folder.key)}>
                  <FolderIcon size={14} />
                  {folder.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {naming ? (
          <form
            className="folder-new"
            onSubmit={(event) => {
              event.preventDefault();
              if (checked !== null) onNew(checked);
            }}
          >
            <FolderNameField label={t('Name of the new folder')} value={name} onChange={setName} />
            <footer className="dialog-foot">
              <button type="button" className="button" onClick={onClose}>
                {t('Cancel')}
              </button>
              <button type="submit" className="button button-primary" disabled={checked === null}>
                {t('Create folder')}
              </button>
            </footer>
          </form>
        ) : (
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={() => setNaming(true)}>
              <PlusIcon size={13} />
              {t('New folder…')}
            </button>
            <button type="button" className="button" onClick={onClose}>
              {t('Cancel')}
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
}

/** The folder's new name; without a cover tile a name is needed, with one it may be left empty. */
export function RenameFolderDialog({ name, hasCover, onSave, onClose }: { name: string; hasCover: boolean; onSave: (name: string) => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const [value, setValue] = useState(name);
  const empty = value.trim() === '';
  const valid = empty ? hasCover : checkFolderName(value) !== null;
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="rename-folder">
      <form
        className="dialog-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onSave(value.trim());
        }}
      >
        <Head id={titleId} title={t('Rename the folder “{folder}”', { folder: name })} onClose={onClose} />
        <FolderNameField label={t('Name')} value={value} onChange={setValue} optional={hasCover} />
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={!valid}>
            {t('Save')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** Asked once before a folder is dissolved: its tiles go back onto the board, and none is removed. */
export function DissolveFolderDialog({ name, hasChat, onDissolve, onClose }: { name: string; hasChat: boolean; onDissolve: () => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="dissolve-folder">
      <div className="dialog-body">
        <Head
          id={titleId}
          title={t('Dissolve the folder “{folder}”?', { folder: name })}
          lead={[
            t('Its tiles go back onto the board, each at a free spot. No tile is removed.'),
            hasChat ? t('Its chat stays in the list of chats, marked as not on the board.') : null,
          ]
            .filter(Boolean)
            .join(' ')}
          onClose={onClose}
        />
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className="button button-primary" onClick={onDissolve}>
            {t('Dissolve folder')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
