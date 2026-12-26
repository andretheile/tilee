// The files that the workspace gave the person, in the chat or as a tile's pictures: how much of their room they take, where
// each one is, and deleting one.

import { useAction } from '../action.ts';
import { sizeText } from '../components/AccountMenu.tsx';
import { littleLeft, WithHint } from '../components/Hint.tsx';
import { FileIcon, ImageIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { ask, kept, useLoaded, type GivenFile } from '../server/index.ts';

const givenFiles = kept('GET /api/files');

/** Where a given file is: in the chat (until when), or a picture of a tile. */
function placeOf(file: GivenFile): string {
  if (file.kind === 'widget') return t('picture "{key}" of the tile {widget}', { key: file.key ?? '', widget: file.widget ?? '' });
  if (file.expired) return t('in the chat, removed after 30 days');
  return t('in the chat, until {date}', { date: file.expiresAt ? new Date(file.expiresAt).toLocaleDateString() : '' });
}

/** The files given to the person, how much of their room they take, and deleting one. */
export function GivenFiles() {
  const { value: given } = useLoaded(givenFiles);
  const { busy, error, run } = useAction();
  // Nothing was given yet: nothing to show, and nothing to do here.
  if (given?.files.length === 0 && !error) return null;
  const remove = async (id: string) => {
    await ask('DELETE /api/files/{id}', { id });
    await givenFiles.load();
  };
  return (
    <section className="given-files" data-testid="given-files" aria-label={t('Files given to you')}>
      <div className="database-summary">
        <WithHint about={t('Files given to you')} hint={t('Deleting a file takes it out of the chat or the tile for good; a file of the chat goes by itself after 30 days.')}>
          <strong>{t('Files given to you')}</strong>
        </WithHint>
        {given && littleLeft(given.kept, given.limit) && <span className="database-table-size">{t('{used} of {max}', { used: sizeText(given.kept), max: sizeText(given.limit) })}</span>}
      </div>
      {given && (
        <ul className="given-files-list">
          {given.files.map((file) => (
            <li key={file.id} className="given-file" data-file={file.id}>
              <span className="given-file-icon" aria-hidden="true">
                {file.picture ? <ImageIcon size={13} /> : <FileIcon size={13} />}
              </span>
              <span className="given-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="given-file-where">{placeOf(file)}</span>
              <span className="given-file-where">{sizeText(file.size)}</span>
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={busy !== null}
                aria-label={t('Delete {name}', { name: file.name })}
                onClick={() => void run(() => remove(file.id), file.id)}
              >
                {busy === file.id ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {t('Delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
