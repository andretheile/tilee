// What stands in place of what still loads: the still outline of what follows, at its place and in its
// size, so that nothing moves when it comes. There are three: the board, cards in their grid (the
// gallery, what is shared), and rows (a page of the settings, a list, a window). The board's is its plain
// tiles, as they are until their pages have drawn (WidgetFrame.tsx): grey lines in them would come and go
// before anything is there to read. It shows only once something takes longer than a moment (parts.css),
// and a screen reader hears "Loading…".

import { useLayoutEffect, useState } from 'react';
import { t } from '../i18n/index.ts';

/** How many cards or rows stand there while nobody knows how many come. */
const CARDS = 4;
const ROWS = 3;

const some = (n: number, draw: (i: number) => React.ReactNode) => Array.from({ length: n }, (_, i) => draw(i));

function Outline({ shape, sinceMs = 0, children }: { shape: 'page' | 'cards' | 'rows'; sinceMs?: number; children: React.ReactNode }) {
  return (
    <div className="skeleton" data-shape={shape} role="status" style={sinceMs > 0 ? ({ '--skeleton-since': `${sinceMs}ms` } as React.CSSProperties) : undefined}>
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

/** How many outlines of a page stand now, and since when there has been one without a gap. */
let standing = 0;
let standingSince = 0;

/**
 * How long a page's outline has stood there already when this one takes over. While a page loads, several follow each other
 * (before the page's code, before the board's, before the first visit is known), and each is a new element. It goes on where the
 * last one was: it would else go away and come again.
 */
function useStoodFor(): number {
  const [stoodFor] = useState(() => {
    const now = performance.now();
    if (standing === 0) standingSince = now;
    return Math.round(now - standingSince);
  });
  useLayoutEffect(() => {
    standing += 1;
    return () => {
      standing -= 1;
    };
  }, []);
  return stoodFor;
}

/** A whole page before its board is there: the first tiles under the bar's room, or the bar and under it cards or rows. */
export function LoadingPage({ of }: { of: 'board' | 'cards' | 'rows' }) {
  return (
    <Outline shape="page" sinceMs={useStoodFor()}>
      <span className="skeleton-top">
        {of !== 'board' && (
          <>
            <span className="skeleton-bar" />
            <span className="skeleton-control" />
          </>
        )}
      </span>
      {of === 'board' && (
        <div className="skeleton-tiles">
          {some(6, (i) => (
            <span key={i} className="skeleton-card" />
          ))}
        </div>
      )}
      {of === 'cards' && <div className="gallery-grid">{cards(8)}</div>}
      {of === 'rows' && rows(ROWS)}
    </Outline>
  );
}
