// What a person is shown of somebody else's script before they say yes to it, at a take and at an update: who wrote it,
// what it contacts and reaches, which of their secrets it gets, and its files to read.

import { useId } from 'react';
import { t } from '../i18n/index.ts';
import { KeyIcon } from '../components/icons.tsx';
import { ShownText } from '../parts/ShownText.tsx';
import type { LibraryEntry, LibraryFile } from '../server/index.ts';
import { joinAnd } from '../tile/index.ts';

type Source = Pick<LibraryEntry, 'by' | 'gallery' | 'contacts' | 'wantsSecrets'>;

/** Who wrote the script, and what could be read of what it contacts. */
export function scriptSentence({ by, gallery, contacts }: Source): string {
  const hosts = joinAnd(contacts);
  if (gallery && !by.name) {
    return contacts.length > 0
      ? t('This tile brings a script by someone outside this server. It runs for you and contacts {hosts}.', { hosts })
      : t('This tile brings a script by someone outside this server. It runs for you; no address it contacts can be read from it.');
  }
  return contacts.length > 0
    ? t('This tile brings a script by {name}. It runs for you and contacts {hosts}.', { name: by.name, hosts })
    : t('This tile brings a script by {name}. It runs for you; no address it contacts can be read from it.', { name: by.name });
}

/** `gets`: the secrets it asks for that the person has set; null when the page could not learn which. */
export function ScriptNotes({ of: { contacts, wantsSecrets }, gets }: { of: Source; gets: string[] | null }) {
  return (
    <ul className="script-notes" data-testid="script-notes">
      <li>
        {contacts.length > 0
          ? t('These addresses are what could be read in the script’s text: while it runs, it can put together others and contact them too.')
          : t('While it runs, it can put addresses together and contact them.')}
      </li>
      <li>{t('Like every script of your tiles, it can also read and change your database and your files, and read the code of your tiles.')}</li>
      {gets !== null && gets.length > 0 && (
        <li data-testid="script-secrets">
          <KeyIcon size={12} /> {t('It will get your {names} from its first run.', { names: joinAnd(gets) })}
        </li>
      )}
      {gets === null && wantsSecrets.length > 0 && (
        <li data-testid="script-secrets">
          <KeyIcon size={12} /> {t('It will get your {names} if you have set them.', { names: joinAnd(wantsSecrets) })}
        </li>
      )}
    </ul>
  );
}

export function ScriptFiles({ files, hint }: { files: readonly LibraryFile[]; hint: string }) {
  const headingId = useId();
  return (
    <section className="share-section" aria-labelledby={headingId}>
      <h3 id={headingId} className="share-heading">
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
