// Files that the AI hands over with a message: pictures stand in it, others are there to download, and one that is no longer
// kept says so.

import { Facts } from '../components/Facts.tsx';
import { FileIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { sizeText } from '../i18n/sizes.ts';
import type { ChatMessage } from '../server/index.ts';

type Given = NonNullable<ChatMessage['files']>;

/** A reference that the board shows under the text (`file:<24 hex>`) reads in the text as the file's name, not as its id. */
export function withoutFileRefs(text: string, files: ChatMessage['files']): string {
  if (!files || files.length === 0) return text;
  const names = new Map(files.map(({ id, name }) => [id, name]));
  return text.replace(/\bfile:([0-9a-f]{24})\b/g, (whole, id: string) => {
    const name = names.get(id);
    return name ? `“${name}”` : whole;
  });
}

function OneFile({ file: { name, size, url, picture, expired } }: { file: Given[number] }) {
  const words = (
    <>
      <span className="chat-file-name" title={name}>
        {name}
      </span>
      <span className="chat-file-size">{sizeText(size)}</span>
    </>
  );
  if (expired) {
    return (
      <span className="chat-given-expired">
        <FileIcon size={13} />
        <span>{t('{name} — removed after 30 days', { name })}</span>
      </span>
    );
  }
  if (!url) {
    // Named but with no address for this view (a stream of no session): only its name.
    return (
      <span className="chat-given-expired">
        <FileIcon size={13} />
        <Facts of={[name, sizeText(size)]} />
      </span>
    );
  }
  if (picture) {
    return (
      <>
        <img className="chat-given-picture" src={url} alt={name} loading="lazy" />
        <span className="chat-given-meta">{words}</span>
      </>
    );
  }
  return (
    <a className="chat-given-download" href={url} download={name} rel="noreferrer">
      <FileIcon size={13} />
      {words}
    </a>
  );
}

export function GivenFiles({ files }: { files: ChatMessage['files'] }) {
  if (!files || files.length === 0) return null;
  return (
    <ul className="chat-given-files" aria-label={t('Files from your AI')}>
      {files.map((file) => (
        <li key={file.id} className="chat-given-file" data-picture={file.picture && !file.expired ? '' : undefined} data-expired={file.expired ? '' : undefined}>
          <OneFile file={file} />
        </li>
      ))}
    </ul>
  );
}
