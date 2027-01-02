// One page in the middle of the opened tile and what it is linked with around it (around.ts says where each stands).
//
// - Every dot is a button with its page's name and kind, in the order of the list beside the picture (Links.tsx), and that
//   list says what the picture says, so nobody needs the picture.
// - What others show the person of their notes stands beside it in a field of its own, with a broken outline and the name
//   of whose it is.
// - Nothing moves by itself. A page that is pressed slides to the middle once, where motion is wanted.

import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { BackIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { lite } from '../parts/lite.ts';
import { around, type Box, type Spot } from './around.ts';
import { called, Line, Mark, markSize, place } from './Mark.tsx';
import type { KnownPage, PageLink, Pages } from './pages.ts';
import { useSize } from './size.ts';

/** Neighbours in the picture, beside another graph, and in a narrow one, as on a phone. */
const AROUND = 8;
const AROUND_BESIDE = 6;
const AROUND_NARROW = 6;
const NARROW = 520;

/**
 * An arrow on the line, `share` of the way along it, where no mark and no name covers it: its place and its
 * turn, towards the page the other depends on.
 */
function arrow(from: { x: number; y: number }, to: { x: number; y: number }, share: number): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  return `translate(${(from.x + (to.x - from.x) * share).toFixed(1)} ${(from.y + (to.y - from.y) * share).toFixed(1)}) rotate(${((angle * 180) / Math.PI).toFixed(1)})`;
}

const ARROW = 'M-7-6 5 0-7 6z';

/** Which of the two depends on the other, on the line between them. */
function Arrows({ needs, from, to }: { needs: PageLink['needs']; from: Spot; to: Spot }) {
  return (
    <>
      {(needs === 'it' || needs === 'both') && <path className="memory-arrow" d={ARROW} transform={arrow(from, to, needs === 'both' ? 0.68 : 0.58)} />}
      {(needs === 'this' || needs === 'both') && <path className="memory-arrow" d={ARROW} transform={arrow(to, from, needs === 'both' ? 0.52 : 0.45)} />}
    </>
  );
}

/** The field of another graph, with whose it is. Every dot in it says so itself. */
function TheirField({ box, of }: { box: Box; of: { name: string } | null }) {
  return (
    <div className="memory-theirs" aria-hidden="true" data-own={of ? undefined : ''} style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}>
      <bdi>{of ? t('Notes from {name}', { name: of.name }) : t('Your notes')}</bdi>
    </div>
  );
}

/** One page in the middle and what it is linked with around it. */
export function Picture({ pages, centre, onGo, onTile, back, root }: { pages: Pages; centre: KnownPage; onGo: (key: string) => void; onTile: (tile: string) => void; back: (() => void) | undefined; root: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useSize(ref);
  const narrow = size !== null && size.width < NARROW;
  const shown = useMemo(() => {
    const beside = around(pages, centre, narrow ? AROUND_NARROW : AROUND_BESIDE, narrow ? 'narrow' : 'wide');
    return beside.fields.length > 0 ? beside : around(pages, centre, narrow ? AROUND_NARROW : AROUND);
  }, [pages, centre, narrow]);
  useSlide(ref, centre.key);
  const px = (at: { x: number; y: number }) => ({ x: (at.x / 100) * (size?.width ?? 0), y: (at.y / 100) * (size?.height ?? 0) });
  const middle = px(shown);
  return (
    <section className="memory-picture" aria-label={t('“{title}” and everything linked to it', { title: centre.title })} data-testid="memory-picture" data-fields={shown.fields.length > 0 ? '' : undefined}>
      <div className="memory-ways">
        {back && (
          <button type="button" className="knows-back" onClick={back}>
            <BackIcon size={13} /> {t('Back')}
          </button>
        )}
        {shown.more > 0 && (
          <button type="button" className="button button-small memory-more" onClick={() => root.current?.querySelectorAll<HTMLElement>('.memory-links .knows-entry')[shown.next]?.focus()}>
            {t('+ {n} more', { n: shown.more })}
          </button>
        )}
      </div>
      <div className="memory-field" ref={ref}>
        {size && (
          <>
            {shown.frame && <TheirField box={shown.frame} of={centre.of!} />}
            {shown.fields.map((field) => (
              <TheirField key={field.of?.handle ?? ''} box={field} of={field.of} />
            ))}
            <svg className="memory-lines" aria-hidden="true" key={centre.key}>
              {shown.sides.map(({ from, to, far }, index) => (
                <Line key={index} className={far ? 'memory-side memory-far' : 'memory-side'} from={from} to={to} />
              ))}
              {shown.fields.flatMap((field) =>
                field.neighbours.map(({ page, link, ...at }) => link && (
                  <g key={page.key}>
                    <Line className="memory-far" from={shown} to={at} />
                    <Arrows needs={link.needs} from={middle} to={px(at)} />
                  </g>
                )),
              )}
              {shown.neighbours.map((one) => {
                return (
                  <g key={one.page.key}>
                    {one.behind.map((dot, index) => (
                      <g key={index}>
                        <Line className="memory-side" from={one} to={dot} />
                        <circle className="memory-behind" cx={`${dot.x}%`} cy={`${dot.y}%`} r="4" />
                      </g>
                    ))}
                    <Line from={shown} to={one} />
                    <Arrows needs={one.link.needs} from={middle} to={px(one)} />
                  </g>
                );
              })}
            </svg>
            {/* One list, by the page: the dot that was pressed is the one in the middle then, and keeps the focus. */}
            {[{ page: centre, above: false, x: shown.x, y: shown.y }, ...shown.neighbours, ...shown.fields.flatMap((field) => field.neighbours.map((one) => ({ ...one, above: false })))].map(({ page, above, ...at }) => {
              const isCentre = page === centre;
              return (
                <button
                  key={page.key}
                  type="button"
                  className="memory-dot"
                  data-kind={page.kind}
                  data-page={page.key}
                  data-theirs={page.of ? '' : undefined}
                  data-centre={isCentre ? '' : undefined}
                  data-name={above ? 'above' : 'below'}
                  style={place(at, '%', markSize(page, isCentre ? 58 : 34))}
                  aria-label={called(page)}
                  aria-current={isCentre || undefined}
                  onClick={() => (page.kind === 'tile' ? onTile(page.path) : onGo(page.key))}
                >
                  <Mark page={page} />
                  <bdi className="memory-name">{page.title}</bdi>
                </button>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Another page comes to the middle: what both pictures show slides from where it stood to where it
 * stands, once, and what is new appears. Not with reduced motion, nor in lite drawing.
 */
function useSlide(ref: RefObject<HTMLElement | null>, centre: string): void {
  const stood = useRef(new Map<string, { left: number; top: number }>());
  const last = useRef(centre);
  useLayoutEffect(() => {
    const from = stood.current;
    const now = new Map<string, { left: number; top: number }>();
    const moves = last.current !== centre && !lite && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    last.current = centre;
    for (const dot of ref.current?.querySelectorAll<HTMLElement>('.memory-dot') ?? []) {
      const at = { left: dot.offsetLeft, top: dot.offsetTop };
      now.set(dot.dataset.page!, at);
      if (!moves) continue;
      const old = from.get(dot.dataset.page!);
      const start = old && `${old.left - at.left}px ${old.top - at.top}px`; // i18n-ignore
      dot.animate(start ? { translate: [start, '0 0'] } : { opacity: [0, 1] }, { duration: 260, easing: 'ease-out' });
    }
    if (moves) for (const lines of ref.current?.querySelectorAll('.memory-lines') ?? []) lines.animate({ opacity: [0, 0, 1] }, { duration: 340 });
    stood.current = now;
  });
}
