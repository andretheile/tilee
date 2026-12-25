// What stands in place of what still loads: the still outline of what follows, at its place and in its
// size, so that nothing moves when it comes. There are three: the board, cards in their grid (the
// gallery, what is shared), and rows (a page of the settings, a list, a window). It shows only once
// something takes longer than a moment (styles.css), and a screen reader hears "Loading…".

import { t } from '../i18n/index.ts';

/** How many cards or rows stand there while nobody knows how many come. */
const CARDS = 4;
const ROWS = 3;

const some = (n: number, draw: (i: number) => React.ReactNode) => Array.from({ length: n }, (_, i) => draw(i));

function Outline({ shape, children }: { shape: 'page' | 'cards' | 'rows'; children: React.ReactNode }) {
  return (
    <div className="skeleton" data-shape={shape} role="status">
      <span className="sr-only">{t('Loading…')}</span>
      {children}
    </div>
  );
}

const rows = (n: number) =>
  some(n, (i) => (
    <span key={i} className="skeleton-row">
      <span className="skeleton-bar" />
      <span className="skeleton-bar" />
      <span className="skeleton-control" />
    </span>
  ));

/** Rows with a name, a line and a control at their end. `n`: how many usually come. */
export function LoadingRows({ n = ROWS }: { n?: number }) {
  return <Outline shape="rows">{rows(n)}</Outline>;
}

const cards = (n: number) =>
  some(n, (i) => (
    <span key={i} className="skeleton-card">
      <span className="skeleton-bar" />
      <span className="skeleton-bar" />
    </span>
  ));

/** Cards, as many beside each other as the gallery has. `headed`: under the heading of their part. */
export function LoadingCards({ n = CARDS, headed = false }: { n?: number; headed?: boolean }) {
  return (
    <Outline shape="cards">
      {headed && <span className="skeleton-bar skeleton-heading" />}
      <div className="gallery-grid">{cards(n)}</div>
    </Outline>
  );
}

/** A whole page before its board is there: the bar, and under it the first tiles, cards or rows. */
export function LoadingPage({ of }: { of: 'board' | 'cards' | 'rows' }) {
  return (
    <Outline shape="page">
      <span className="skeleton-top">
        <span className="skeleton-bar" />
        <span className="skeleton-control" />
      </span>
      {of === 'board' && <div className="skeleton-tiles">{cards(6)}</div>}
      {of === 'cards' && <div className="gallery-grid">{cards(8)}</div>}
      {of === 'rows' && rows(ROWS)}
    </Outline>
  );
}
