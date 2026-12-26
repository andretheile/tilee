// The list beside the picture: every page the one in the middle is linked with.

import { useId } from 'react';
import { Facts } from '../components/Facts.tsx';
import { t } from '../i18n/index.ts';
import { Mark } from './Mark.tsx';
import { linksByGraph, type KnownPage, type PageLink, type Pages } from './pages.ts';
import { pageKind } from './words.ts';

/** All the picture says, in words: every page this one is linked with, why, and which depends on which; those of another graph by themselves. */
export function Links({ pages, page, onGo, onTile }: { pages: Pages; page: KnownPage; onGo: (key: string) => void; onTile: (tile: string) => void }) {
  const heading = useId();
  return linksByGraph(pages, page).map(({ of, same, links }, index) => (
    <div key={same ? '' : `@${of?.handle ?? ''}`} className="memory-links">
      <h4 id={`${heading}-${index}`}>{same ? t('Linked with') : of ? t('Linked with notes of {name}', { name: of.name }) : t('Linked with your notes')}</h4>
      {links.length === 0 ? (
        <p className="field-hint">{t('Nothing yet.')}</p>
      ) : (
        <ul className="knows-list" aria-labelledby={`${heading}-${index}`}>
          {links.map((link) => {
            const other = pages.get(link.to)!;
            return (
              <li key={link.to}>
                <button type="button" className="knows-entry" data-kind={other.kind} data-page={link.to} data-theirs={other.of ? '' : undefined} onClick={() => (other.kind === 'tile' ? onTile(other.path) : onGo(link.to))}>
                  <Mark page={other} />
                  <span className="knows-entry-title" dir="auto">
                    {other.title}
                    <span className="sr-only">, {pageKind(other.kind)}</span>
                  </span>
                  {link.why.length > 0 && (
                    <span className="knows-entry-meta" dir="auto">
                      {link.why.join(', ')}
                    </span>
                  )}
                  <Facts className="knows-entry-about" of={[needsText(link, page), Boolean(link.facts) && t('{n} note comes from it|{n} notes come from it', { n: link.facts! })]} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  ));
}

function needsText(link: PageLink, page: KnownPage): string | null {
  if (link.needs === 'it') return t('“{title}” depends on this', { title: page.title });
  if (link.needs === 'this') return t('Depends on “{title}”', { title: page.title });
  return link.needs === 'both' ? t('Each depends on the other') : null;
}
