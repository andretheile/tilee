// What a person is shown of somebody else's script before they say yes to it, at a take and at an update: who wrote it,
// what it contacts and reaches, which of their secrets it gets, and its files to read.

import { useId } from 'react';
import { t } from '../i18n/index.ts';
import { KeyIcon } from '../parts/icons.tsx';
import { ShownText } from '../parts/ShownText.tsx';
import type { LibraryEntry, LibraryFile } from '../server/index.ts';
import { joinAnd } from '../tile/index.ts';

type Source = Pick<LibraryEntry, 'by' | 'gallery' | 'contacts' | 'wantsSecrets'>;

/** Who wrote the script, and what could be read of what it contacts. */
export function scriptSentence({ by, gallery, contacts }: Source): string {
  const hosts = joinAnd(contacts);
  if (gallery && !by.name) {
    return contacts.length > 0
      ? t('This tile contains a script from outside this server. It runs for you and connects to {hosts}.', { hosts })
      : t('This tile contains a script from outside this server. It runs for you. What it connects to is unclear.');
  }
  return contacts.length > 0
    ? t('This tile contains a script by {name}. It runs for you and connects to {hosts}.', { name: by.name, hosts })
    : t('This tile contains a script by {name}. It runs for you. What it connects to is unclear.', { name: by.name });
}

/** `gets`: the secrets it asks for that the person has set; null when the page could not learn which. */
export function ScriptNotes({ of: { contacts, wantsSecrets }, gets }: { of: Source; gets: string[] | null }) {
  return (
    <ul className="script-notes" data-testid="script-notes">
      <li>
        {contacts.length > 0
          ? t('These addresses are in the script. It can use others too.')
          : t('It can use other addresses too.')}
      </li>
      <li>{t('It can also read and change your database and your files.')}</li>
      {gets !== null && gets.length > 0 && (
        <li data-testid="script-secrets">
          <KeyIcon size={12} /> {t('It gets your keys {names} right away.', { names: joinAnd(gets) })}
        </li>
      )}
      {gets === null && wantsSecrets.length > 0 && (
        <li data-testid="script-secrets">
          <KeyIcon size={12} /> {t('It gets your keys {names} once you enter them.', { names: joinAnd(wantsSecrets) })}
        </li>
      )}
    </ul>
  );
}

export function ScriptFiles({ files, hint }: { files: readonly LibraryFile[]; hint: string }) {
  const headingId = useId();
  return (
    <section className="dialog-part" aria-labelledby={headingId}>
      <h3 id={headingId} className="dialog-part-title">
        {t('Its script#files')}
      </h3>
      <p className="share-hint">{hint}</p>
      {files.map((file) => (
        <div key={file.path} className="code-file">
          <p className="code-file-name">
            <code>{file.path}</code>
          </p>
          <pre className="code-file-text" tabIndex={0} aria-label={file.path}>
            <ShownText text={file.content} />
          </pre>
        </div>
      ))}
    </section>
  );
}
