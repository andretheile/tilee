// A page as somebody else sees it: in the preview before it is shown (ShowDialog.tsx), and for whoever looks at it
// (NotesOfDialog.tsx).

import type { ReactNode } from 'react';
import { t } from '../i18n/index.ts';
import type { NoteHead } from '../server/index.ts';
import { dayText, pageKind } from './words.ts';

/** What a link to another page says: the page's title, and why the note leads there. */
export function LinkWords({ link, title }: { link: { why: string; needs: boolean }; title: string }) {
  return (
    <>
      <bdi>{link.needs ? t('Depends on {title}', { title }) : title}</bdi>
      {link.why && <bdi className="knows-link-why">{link.why}</bdi>}
    </>
  );
}

/** A page as somebody else sees it: its title, its first words, and the notes with their days. The same for the preview here and for the person who looks. */
export function LookedAt({ page, facts, level: Title }: { page: NoteHead; facts: readonly { text: string; date: string | null; links?: ReactNode }[]; level: 'h3' | 'h4' }) {
  return (
    <>
      <div className="knows-page-head">
        <Title dir="auto" tabIndex={-1}>
          {page.title}
        </Title>
        <p className="knows-entry-meta">{pageKind(page.kind)}</p>
      </div>
      {page.about && (
        <p className="knows-text" dir="auto">
          {page.about}
        </p>
      )}
      <ul className="knows-facts">
        {facts.map((fact, index) => (
          <li key={index} className="knows-fact" data-testid="looked-at">
            <p className="knows-text" dir="auto">
              {fact.text}
            </p>
            {fact.links}
            {fact.date && <p className="knows-entry-meta">{dayText(fact.date)}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}
