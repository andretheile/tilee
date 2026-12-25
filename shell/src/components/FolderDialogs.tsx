// The small dialogs of folders: "Put into folder…" (one of the board's folders, or a new one by its
// name), the folder's new name, and the question before a folder is dissolved. Escape, a press beside
// one and Cancel change nothing; the focus goes back to what opened it.

import { useEffect, useId, useRef, useState } from 'react';
import { GROUP_TITLE_MAX } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { checkFolderName } from '../folders.ts';
import { useWindow } from '../windows.ts';
import { CloseButton } from './CloseButton.tsx';
import { WithHint } from './Hint.tsx';
import { FolderIcon, PlusIcon } from './icons.tsx';

/** A modal dialog that is open while it is mounted, and gives the focus back to what had it. */
export function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    return () => {
      if (dialog?.open) dialog.close();
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);
  useWindow(ref);
  const props = {
    ref,
    // Escape: the dialog's own cancel, and nothing under it.
    onCancel: (event: React.SyntheticEvent) => {
      event.preventDefault();
      onClose();
    },
    onClick: (event: React.MouseEvent) => {
      event.stopPropagation();
      if (event.target === ref.current) onClose();
    },
    // Inside a tile's bar: nothing of a press or a key here is the tile's.
    onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  };
  return props;
}

export function Head({ id, title, lead, hint, onClose }: { id: string; title: string; lead?: string; hint?: React.ReactNode; onClose: () => void }) {
  return (
    <header className="dialog-head">
      <div>
        <WithHint about={title} hint={hint}>
          <h2 id={id}>{title}</h2>
        </WithHint>
        {lead && <p className="dialog-lead">{lead}</p>}
      </div>
      <CloseButton onClick={onClose} />
    </header>
  );
}

/** A folder's name in a field: 1 to 60 characters, said under the field when it is none. */
export function NameField({ value, onChange, label, optional = false }: { value: string; onChange: (value: string) => void; label: string; optional?: boolean }) {
  const hint = useId();
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="input" name="folder-name" autoFocus required={!optional} maxLength={GROUP_TITLE_MAX * 2} aria-describedby={hint} value={value} onChange={(event) => onChange(event.target.value)} />
      <span className="field-hint" id={hint}>
        {optional ? t('At most {max} characters. Left empty, the folder has its cover tile’s name.', { max: GROUP_TITLE_MAX }) : t('1 to {max} characters.', { max: GROUP_TITLE_MAX })}
      </span>
    </label>
  );
}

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
            <NameField label={t('Name of the new folder')} value={name} onChange={setName} />
            <footer className="dialog-foot">
              <button type="button" className="button" onClick={onClose}>
                {t('Cancel')}
              </button>
              <button type="submit" className="button button-primary" disabled={checked === null}>
                {t('Make the folder')}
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
        <NameField label={t('Name')} value={value} onChange={setValue} optional={hasCover} />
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
