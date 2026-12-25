// A note of the person's own beside the picture (NotebookGraph.tsx): it is read here, and changed in its tile.

import { useMemo } from 'react';
import { Facts } from '../components/Facts.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { formatDate, t } from '../i18n/index.ts';
import { readable } from './notebook.ts';
import type { OwnNote } from './pages.ts';

/** Where a note of the person's own stands, and when it was changed last. */
export function noteFacts(note: OwnNote): (string | null)[] {
  return [note.subject && [note.icon, note.subject].filter(Boolean).join(' '), note.day && t('Edited {day}', { day: formatDate(`${note.day}T00:00:00Z`, { day: 'numeric', month: 'short', timeZone: 'UTC' }) })];
}

/** A note of the person's own, to be read here; it is changed in the tile. `titled`: its title stands above it already. */
export function OwnNoteShown({ note, titled, onOpen }: { note: OwnNote; titled: boolean; onOpen: (id: string) => void }) {
  const text = useMemo(() => readable(note.text).trim(), [note.text]);
  return (
    <section className="own-note" data-testid="own-note" aria-label={t('Your note')}>
      {titled ? (
        <div className="own-note-head">
          <h4>{t('Your note')}</h4>
          <Facts className="knows-entry-meta" of={noteFacts(note)} />
        </div>
      ) : null}
      {text ? (
        <div className="own-note-text" dir="auto">
          <Markdown text={text} />
        </div>
      ) : (
        <p className="field-hint">{t('Nothing stands here yet.')}</p>
      )}
      <button type="button" className="button button-small" onClick={() => onOpen(note.id)}>
        {t('Open this note')}
      </button>
    </section>
  );
}
