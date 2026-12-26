// What the page draws of a part of it that loads on its own (chunks.ts), and what it says until the part
// is there or when it does not come.

import { useEffect } from 'react';
import type { Chunk } from '../chunks.ts';
import type { Connection } from '../client.ts';
import { useChunk, usePath } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { reloadWall } from '../page-build.ts';
import { wall } from '../wall.ts';
import { ConnectionIndicator } from './Connection.tsx';
import { LoadingPage } from './Skeleton.tsx';

/** On a wall a part that did not come is asked for again this often. */
const WALL_AGAIN_MS = 30_000;

/** Draws a part once it is there; before, what `waiting` says: that it loads or, `failed`, that it did not come. */
export function Part<T>({ of, waiting, children }: { of: Chunk<T>; waiting: (failed: boolean) => React.ReactNode; children: (part: T) => React.ReactNode }) {
  const { part, failed, retry } = useChunk(of);
  // Nobody presses "Try again" on a wall: it asks by itself, and loads the page again once the hub hands out a newer one.
  useEffect(() => {
    if (!wall || !failed) return;
    const timer = window.setTimeout(() => {
      retry();
      void reloadWall(Infinity);
    }, WALL_AGAIN_MS);
    return () => window.clearTimeout(timer);
  }, [failed, retry]);
  return part === null ? waiting(failed) : children(part);
}

/**
 * A part did not come. "Try again" loads the page anew: a browser may keep that a file was not there, and
 * after an update of the hub only a new page knows the names of its files.
 */
export function PartFailed() {
  return (
    <>
      <p className="status-title">{t("Can't load this page")}</p>
      <p className="status-text">{t('Try again in a moment.')}</p>
      <button type="button" className="button" onClick={() => window.location.reload()}>
        {t('Try again')}
      </button>
    </>
  );
}

/** The pages that hold cards, and those that hold rows; every other address behind the sign-in shows the board. */
const CARDS_ROUTE = /^\/(gallery|shared)(\/|$)/;
const ROWS_ROUTE = /^\/lists\/?$/;
/** The pages of one step for a person who has no board yet or cannot sign in: they have no outline. */
const STEP_ROUTE = /^\/(welcome|invite|reset|forgot|login|signup|oauth)(\/|$)/;

/** The page while its board loads, or with what it has to say instead. */
export function BoardStatus({ connection, children }: { connection?: Connection; children?: React.ReactNode }) {
  const path = usePath();
  if (children) {
    return (
      <div className="page">
        <div className="status-screen">
          {children}
          {connection && <ConnectionIndicator connection={connection} />}
        </div>
      </div>
    );
  }
  const of = CARDS_ROUTE.test(path) ? 'cards' : ROWS_ROUTE.test(path) ? 'rows' : 'board';
  return (
    <div className={of === 'board' ? 'page' : 'page page-sub'}>
      {!STEP_ROUTE.test(path) && <LoadingPage of={of} />}
      {/* Nothing comes while the server is out of reach, and the outline alone would not say so. */}
      {(connection === 'reconnecting' || connection === 'offline') && <ConnectionIndicator connection={connection} />}
    </div>
  );
}
