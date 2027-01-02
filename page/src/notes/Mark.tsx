// How a page is drawn in every picture of the notes: its mark, the line to another one, and a small picture that is only
// looked at.
//
// What a page is about shows by its form, never by a colour alone: a person is a circle with a letter, everything else a
// square with a sign, and a tile a small tile.

import type { CSSProperties } from 'react';
import { t } from '../i18n/index.ts';
import type { PageKind } from '../server/index.ts';
import type { Around, Spot } from './around.ts';
import type { KnownPage } from './pages.ts';
import { pageKind } from './words.ts';

const SIGNS: Record<Exclude<PageKind, 'person'> | 'note', string> = {
  place: 'M4 11l8-7 8 7M6.5 9.5V20h11V9.5M10.5 20v-5h3v5',
  plan: 'M6 21V4M6 5h11l-2.5 4L17 13H6',
  habit: 'M19 12a7 7 0 1 1-2.2-5.1M19.5 3.5v4h-4',
  topic: 'M5 6h14M5 12h14M5 18h8',
  note: 'M6.5 3.5h7l4 4v13h-11zM13.5 3.5v4h4M9.5 12h5M9.5 15.5h5',
};

/** What a page is about, by its form: a circle with the first letter of the name, or a square with a sign. A tile is a small tile with its bar, and the person's own note has the sign of its folder. */
export function Mark({ page }: { page: Pick<KnownPage, 'kind' | 'title' | 'note'> }) {
  return (
    <span className="memory-mark" data-kind={page.kind} data-own={page.note ? '' : undefined} aria-hidden="true">
      {page.kind === 'person' ? (
        ([...page.title.trim()][0]?.toLocaleUpperCase() ?? '?')
      ) : page.kind === 'note' && page.note?.icon ? (
        <span className="memory-icon">{page.note.icon}</span>
      ) : page.kind === 'tile' ? null : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
          <path d={SIGNS[page.kind]} />
        </svg>
      )}
    </span>
  );
}

/** A mark grows a little with every page it is linked with, up to seven. */
export const markSize = (page: KnownPage, least: number): number => least + 2 * Math.min(7, page.links.length);
export const place = (at: Spot, unit: '%' | 'px', size?: number) => ({ left: `${at.x}${unit}`, top: `${at.y}${unit}`, ...(size ? { '--mark': `${size}px` } : {}) }) as CSSProperties;
export const called = (page: KnownPage): string => [page.title, pageKind(page.kind), page.note && page.kind !== 'note' && t('Your note'), page.of && t('Notes from {name}', { name: page.of.name })].filter(Boolean).join(', ');

/** A line between two places. */
export const Line = ({ from, to, className }: { from: Spot; to: Spot; className?: string }) => <line className={className} x1={`${from.x}%`} y1={`${from.y}%`} x2={`${to.x}%`} y2={`${to.y}%`} />;

/** A picture to look at, not to press. */
export function SmallPicture({ around: { centre, neighbours, sides, ...middle } }: { around: Around }) {
  return (
    <div className="memory-small" aria-hidden="true">
      <svg className="memory-lines">
        {sides.map(({ from, to }, index) => (
          <Line key={index} className="memory-side" from={from} to={to} />
        ))}
        {neighbours.map((one) => (
          <Line key={one.page.key} from={middle} to={one} />
        ))}
      </svg>
      {neighbours.map((one) => (
        <span key={one.page.key} className="memory-dot" data-kind={one.page.kind} data-name={one.above ? 'above' : 'below'} style={place(one, '%')}>
          <Mark page={one.page} />
          <bdi className="memory-name">{one.page.title}</bdi>
        </span>
      ))}
      <span className="memory-dot" data-kind={centre.kind} data-centre="" data-name="below" style={place(middle, '%')}>
        <Mark page={centre} />
        <bdi className="memory-name">{centre.title}</bdi>
      </span>
    </div>
  );
}
