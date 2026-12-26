// The tile of what the assistant knows (a widget.json of kind "memory"): the page draws it from the
// notes in the person's workspace, for the person alone. At rest it says what is new, with a small
// picture; opened (MemoryOpen.tsx), it shows one page in the middle, what that is linked with around it,
// and the page itself beside it, to be corrected there; or everything at once.
//
// It is asked of the workspace when the tile comes into view and the workspace is there; a press asks
// in any case, which wakes one that sleeps.

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { aboutHealth } from '../health-words.ts';
import { useToday } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { isWaking } from '../rules/workspace.ts';
import type { BoardResponse } from '../server/index.ts';
import { smallAround } from './around.ts';
import { atRest } from './at-rest.ts';
import { checksCount, checksIn } from './checks.ts';
import { useKnown, withoutAssistant, type Known } from './known.ts';
import { SmallPicture } from './Mark.tsx';
import { MemoryOpen } from './MemoryOpen.tsx';
import { newestPage, withTiles } from './pages.ts';
import { useSurroundings } from './surroundings.ts';
import { tilesOnBoard } from './words.ts';

const AROUND_REST = 5;

/** The tile as the board has it: at rest, opened, or as one line of a board that is a list. */
export function MemoryTile({ as, onOpen }: { as: 'rest' | 'opened' | 'line'; onOpen?: () => void }) {
  if (as === 'line') return <MemoryLine />;
  return as === 'opened' ? <MemoryOpen /> : <MemoryRest onOpen={onOpen} />;
}

const onlyOlder = (known: Known): boolean => [...(known.outlines?.values() ?? [])].some((outline) => outline.entries.length > 0);

/** Whether the element is in view, or near enough to be in a moment. */
function useInView(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((records) => setSeen(records.at(-1)?.isIntersecting === true), { rootMargin: '120px 0px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return seen;
}

/** The day it is where the person is, as the notes write days. */
function dayOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** "3 new this week, 1 to check"; without anything new how many pages there are. */
function countText(fresh: number, check: number, pages: number): string {
  const first = fresh > 0 ? t('{n} new this week', { n: fresh }) : t('{n} page|{n} pages', { n: pages });
  return check > 0 ? `${first}, ${t('{n} to check', { n: check })}` : first;
}

/** What the tile says at rest: why there is nothing (`quiet`), or its line, its count, and all of it in one line. */
function useRest(active: boolean) {
  const around = useSurroundings();
  const workspace = around.board?.workspace;
  const none = withoutAssistant(around);
  const known = useKnown({ active: none === null && active && workspace?.online === true, line: true });
  const today = dayOf(useToday());
  const rest = useMemo(() => atRest(known.pages, today), [known.pages, today]);
  const quiet =
    none ??
    (known.outlines
      ? known.pages.size > 0
        ? null
        : onlyOlder(known)
          ? t('Your assistant has older notes. Open the tile to see them.')
          : t('It fills as you talk with your assistant.')
      : workspace?.online
        ? (known.error ?? t('Loading…'))
        : isWaking(workspace)
          ? t('Your AI is starting.')
          : t('Your AI is offline.'));
  const short = [rest.fresh > 0 ? t('{n} new', { n: rest.fresh }) : t('{n} page|{n} pages', { n: known.pages.size }), rest.names.slice(0, 3).join(', ')].filter(Boolean).join(': ');
  return { quiet, waits: none === null && !known.outlines, line: known.line, pages: rest.pages, count: countText(rest.fresh, checksCount(checksIn(known)), known.pages.size), short };
}

/** The tiles that may be named on the board: the person's own, and none that is about their health. */
const tilesAtRest = (board: BoardResponse | null): ReadonlyMap<string, string> => new Map([...tilesOnBoard(board)].filter(([name, title]) => !name.startsWith('@') && !aboutHealth(title)));

/** The tile on the board. A press anywhere on it opens it, as its title does, which the keyboard has. */
function MemoryRest({ onOpen }: { onOpen: (() => void) | undefined }) {
  const { board } = useSurroundings();
  const ref = useRef<HTMLDivElement>(null);
  const { quiet, waits, line, pages, count, short } = useRest(useInView(ref));
  const all = useMemo(() => withTiles(pages, tilesAtRest(board)), [pages, board]);
  const about = all.get(((line && pages.get(line.page)) ?? newestPage(pages))?.key ?? '');
  return (
    <div className="memory-rest" ref={ref} data-opens={onOpen ? '' : undefined} data-testid="memory-rest" onClick={onOpen}>
      {quiet !== null ? (
        <p className="memory-quiet" role={waits ? 'status' : undefined}>
          {quiet}
        </p>
      ) : (
        <>
          {line && (
            <p className="memory-line" dir="auto">
              {line.text}
            </p>
          )}
          {about && <SmallPicture around={smallAround(all, about, AROUND_REST)} />}
          <p className="memory-count">{count}</p>
          {/* Where the tile is only a line high. */}
          <p className="memory-short">{short}</p>
        </>
      )}
    </div>
  );
}

/** One line of a board that is a list (Tile.tsx, `line`): the same in one line. It asks for nothing itself, the tile in the line does. */
function MemoryLine() {
  const { quiet, short } = useRest(false);
  return <p className="tile-line-words">{quiet ?? short}</p>;
}
