// The pages of somebody else's notes, as the person looks at them.
//
// - Only to look, and the words are shown as text, never as markup: somebody else wrote them.
// - What is not shown is not there: nothing here says that there is more.

import type { ReactNode } from 'react';
import type { ShownNotePage } from '../server/index.ts';
import { LinkWords, LookedAt } from './LookedAt.tsx';
import { pageKind } from './words.ts';

/** One page of somebody's notes: its notes, each with what it is linked with among the pages they show. */
export function TheirPage({ page, pages, onOpen, links = true }: { page: ShownNotePage; pages: readonly ShownNotePage[]; onOpen: (page: string) => void; links?: boolean }) {
  const linked = (fact: ShownNotePage['facts'][number]): ReactNode => {
    const to = fact.links.flatMap((link) => {
      const other = pages.find((one) => one.id === link.to);
      return other ? [{ ...link, title: other.title }] : [];
    });
    return (
      links &&
      to.length > 0 && (
        <span className="knows-links">
          {to.map((link, index) => (
            <button key={index} type="button" className="knows-link" onClick={() => onOpen(link.to)}>
              <LinkWords link={link} title={link.title} />
            </button>
          ))}
        </span>
      )
    );
  };
  return <LookedAt page={page} facts={page.facts.map((fact) => ({ text: fact.text, date: fact.date, links: linked(fact) }))} level="h3" />;
}

/** The pages somebody shows, by name. */
export function TheirPages({ pages, onOpen }: { pages: readonly ShownNotePage[]; onOpen: (page: string) => void }) {
  return (
    <ul className="knows-list">
      {pages.map((page) => (
        <li key={page.id}>
          <button type="button" className="knows-entry" onClick={() => onOpen(page.id)}>
            <span className="knows-entry-title" dir="auto">
              {page.title}
            </span>
            <span className="knows-entry-meta">{pageKind(page.kind)}</span>
            {page.about && (
              <span className="knows-entry-about" dir="auto">
                {page.about}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
