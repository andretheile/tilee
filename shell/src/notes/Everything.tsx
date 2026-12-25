// Everything at once, in the opened tile (sky.ts says where each page stands).

import { useMemo, useRef } from 'react';
import { t } from '../i18n/index.ts';
import { called, Mark, markSize, place } from './Mark.tsx';
import type { Pages } from './pages.ts';
import { useSize } from './size.ts';
import { skies } from './sky.ts';

/** Every page as a dot, for looking; a press leads to the page, or opens the tile. What others show has a field of its own for each of them. */
export function Everything({ pages, own, others, onGo, onTile }: { pages: Pages; own: number; others: readonly { owner: { name: string }; pages: readonly unknown[] }[]; onGo: (key: string) => void; onTile: (tile: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  const size = useSize(ref);
  // Its height is its own doing: only the width and the room there was at first decide.
  const room = useRef<number | null>(null);
  if (size && room.current === null) room.current = Math.max(360, Math.min(size.height, 1200));
  const width = size?.width ?? 0;
  const all = useMemo(() => (width > 0 ? skies(pages, width, room.current ?? 360) : null), [pages, width]);
  const at = useMemo(() => new Map(all?.stars.map((star) => [star.page.key, star])), [all]);
  return (
    <section className="memory-sky" ref={ref} aria-label={t('Everything at once')} data-testid="memory-sky">
      {all && (
        <>
          {others.length > 0 && (
            <p className="field-hint">
              {[t('{n} page of yours|{n} pages of yours', { n: own }), ...others.map(({ owner, pages: theirs }) => t('{n} that {name} shows you', { n: theirs.length, name: owner.name }))].join(', ')}
            </p>
          )}
          <div className="memory-sky-field" style={{ height: `${all.height}px` }}>
            {all.fields.map((field) => (
              <div key={field.of.handle} className="memory-theirs" aria-hidden="true" style={{ top: `${field.y}px`, height: `${field.height}px` }}>
                <bdi>{t('Notes of {name}', { name: field.of.name })}</bdi>
              </div>
            ))}
            <svg className="memory-lines" aria-hidden="true">
              {all.stars.flatMap((star) =>
                star.page.links.flatMap(({ to }) => {
                  const other = at.get(to);
                  return other && star.page.key < to ? [<line key={`${star.page.key}\n${to}`} className={star.page.of?.handle === other.page.of?.handle ? 'memory-side' : 'memory-far'} x1={star.x} y1={star.y} x2={other.x} y2={other.y} />] : [];
                }),
              )}
            </svg>
            {all.stars.map((star) => (
              <button key={star.page.key} type="button" className="memory-dot memory-star" data-kind={star.page.kind} data-page={star.page.key} data-theirs={star.page.of ? '' : undefined} data-name={star.named ? 'below' : 'hover'} style={place(star, 'px', markSize(star.page, 14))} aria-label={called(star.page)} onClick={() => (star.page.kind === 'tile' ? onTile(star.page.path) : onGo(star.page.key))}>
                <Mark page={star.page} />
                <bdi className="memory-name">{star.page.title}</bdi>
              </button>
            ))}
          </div>
          {all.more > 0 && <p className="field-hint">{t('{n} more page is not in the picture. Find it by its name.|{n} more pages are not in the picture. Find them by their names.', { n: all.more })}</p>}
        </>
      )}
    </section>
  );
}
