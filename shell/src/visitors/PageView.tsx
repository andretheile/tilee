// A page, /<handle>: an account's board as this visitor may see it, without
// the board's own controls. The hub decides every tile with the one access check; this page only
// shows what it gets, in the owner's order and look, and follows it live. Strangers see what is on
// the page, signed-in visitors also what is shared with them and can put a widget on their own
// board, and the owner looks at it as someone else would ("view as").
//
// A page has a policy of its own, so every way out of it to the board, or to another
// view, is a full load.

import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import type { Chunk } from '../chunks.ts';
import { Backdrop } from '../components/Backdrop.tsx';
import type { Connection } from '../components/Connection.tsx';
import { PageFoot } from '../components/Foot.tsx';
import { LockIcon } from '../components/icons.tsx';
import type { DataEntry } from '../data-source.ts';
import { useApplyTheme, useThemeTokens } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { ask, type AccountPage, type PageWidget } from '../server/index.ts';
import { shownTitle } from '../tile-names.ts';
import { OwnPageOff, ownPageOff, type OwnPage } from './OwnPageOff.tsx';
import { PageData } from './page-data.ts';
import { PageHeader, ViewAsBar } from './PageHeader.tsx';
import { PageTile } from './PageTile.tsx';
import { refusalOf, useVisitorSession, useVisitorStream, VisitorStatus, type Refusal } from './Visitor.tsx';

/** A signed-in visitor's own board, for "Put on my board". It loads for them only, since it brings all that a board needs. */
export type VisitorBoard = Chunk<{
  startBoard: () => () => void;
  PutOnBoard: ComponentType<{ widgetRef: string; title: string; ownerName: string; size: { w: number; h: number } }>;
}>;

type State = { kind: 'loading' } | { kind: 'ready'; page: AccountPage } | Refusal;

/** The page as it is now; running frames keep their address while their document is the same: a new one would reload them. */
function withFramesKept(before: AccountPage, next: AccountPage): AccountPage {
  const widgets: Record<string, PageWidget> = {};
  for (const [name, widget] of Object.entries(next.widgets)) {
    const had = before.widgets[name];
    widgets[name] = had && had.revision === widget.revision && !widget.embed ? { ...widget, url: had.url } : widget;
  }
  return { ...next, widgets };
}

/** The page of `handle`, live, as this visitor or (`as`) as somebody else would see it. */
function usePage(handle: string, as: string | null) {
  const query = as ? `?as=${encodeURIComponent(as)}` : '';
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [connection, setConnection] = useState<Connection>('connecting');
  const source = useMemo(() => new PageData(handle, query), [handle, query]);
  const load = useCallback(async (): Promise<boolean> => {
    try {
      const page = await ask('GET /api/pages/{handle}', { handle, query: { as: as ?? undefined } });
      setState((s) => ({ kind: 'ready', page: s.kind === 'ready' ? withFramesKept(s.page, page) : page }));
      return true;
    } catch (error) {
      const refusal = refusalOf(error);
      setState((s) => (s.kind === 'ready' && refusal.kind !== 'gone' ? s : refusal));
      return false;
    }
  }, [handle, as]);
  const listen = useCallback(
    (stream: EventSource) => {
      stream.addEventListener('data', (event) => {
        const { name, data, updatedAt, by } = JSON.parse((event as MessageEvent<string>).data) as { name: string } & DataEntry;
        // Who changed it only reaches a visitor the hub may tell.
        source.apply(name, { data, updatedAt, by: by ?? null });
      });
      stream.addEventListener('widget', () => void load());
      stream.addEventListener('page', () => void load());
    },
    [load, source],
  );
  const reopened = useCallback(() => {
    void load();
    source.reload();
  }, [load, source]);
  useVisitorStream(`/api/pages/${encodeURIComponent(handle)}/events${query}`, load, setConnection, listen, reopened);
  return { state, connection, source, load };
}

/** The visitor's own board while they are signed in, once it is there. */
function useVisitorBoard(board: VisitorBoard, signedIn: boolean) {
  const [there, setThere] = useState(board.loaded);
  useEffect(() => {
    if (!signedIn) return;
    let stop: (() => void) | null = null;
    let left = false;
    board().then(
      (part) => {
        if (left) return;
        stop = part.startBoard();
        setThere(part);
      },
      // Without it the page is what a visitor without a board sees.
      () => {},
    );
    return () => {
      left = true;
      stop?.();
    };
  }, [board, signedIn]);
  return signedIn ? there : null;
}

/** Where there is no page: whether it is the visitor's own that is off; undefined while that is being asked. */
function useOwnPageOff(handle: string, gone: boolean): OwnPage | null | undefined {
  const [own, setOwn] = useState<OwnPage | null | undefined>(undefined);
  useEffect(() => {
    if (!gone) return;
    let stopped = false;
    setOwn(undefined);
    void ownPageOff(handle).then((found) => {
      if (!stopped) setOwn(found);
    });
    return () => {
      stopped = true;
    };
  }, [gone, handle]);
  return own;
}

export function PageView({ handle, board }: { handle: string; board: VisitorBoard }) {
  const as = useMemo(() => new URLSearchParams(window.location.search).get('as'), []);
  const { state, connection, source, load } = usePage(handle, as);
  const page = state.kind === 'ready' ? state.page : null;
  const tokens = useThemeTokens(page?.theme);
  useApplyTheme(tokens);
  const own = useVisitorBoard(board, page?.viewer.kind === 'user');

  const gone = state.kind === 'gone';
  const off = useOwnPageOff(handle, gone);
  const title = page ? `${page.owner.name} (@${page.owner.handle})` : gone && off ? t('Your page is off') : gone ? t('No page here') : t('Page');
  useEffect(() => {
    document.title = title;
  }, [title]);

  // A visitor the hub named is known; without a page, only /api/me can say.
  const viewer = page?.viewer.kind ?? (state.kind === 'loading' ? null : undefined);
  const session = useVisitorSession(viewer === null ? null : viewer === undefined ? undefined : viewer !== 'anonymous');
  // The server's links, and for a visitor without a session the language switch.
  const foot = <PageFoot language={session === false} />;

  if (!page) {
    return (
      <VisitorStatus loading={state.kind === 'loading' || (gone && off === undefined)} refused={state.kind === 'limited' || state.kind === 'error' ? state : null} retry={() => void load()} foot={foot}>
        {gone && off && <OwnPageOff waiting={off.waiting} />}
        {gone && off === null && (
          <>
            <span className="public-status-icon" aria-hidden="true">
              <LockIcon size={18} />
            </span>
            <h1 className="status-title">{t('There is no page here')}</h1>
            <p className="status-text">{t('This address has no page, or its owner switched it off.')}</p>
          </>
        )}
      </VisitorStatus>
    );
  }

  const full = isFullPage(page);
  const stack = [...page.layout].sort((a, b) => a.y - b.y || a.x - b.x);
  return (
    <div className="page page-view" data-full={full ? '' : undefined}>
      <PageHeader page={page} full={full} connection={connection} />
      {page.viewer.kind === 'owner' && <ViewAsBar page={page} />}
      <main className="page-main">
        {page.layout.length === 0 ? (
          <div className="empty">
            <p className="empty-title">{t('Nothing here yet')}</p>
            <p className="empty-text">
              {page.viewer.kind === 'owner' ? t('Put a tile on your page from its share dialog.') : t('{name} has not put anything on this page yet.', { name: page.owner.name })}
            </p>
          </div>
        ) : (
          <section className="zone zone-pinned" aria-label={t("{name}'s page", { name: page.owner.name })}>
            <div className="grid">
              {page.layout.map((entry) => {
                const widget = page.widgets[entry.widget];
                return (
                  <PageTile
                    key={entry.widget}
                    entry={entry}
                    order={stack.indexOf(entry)}
                    widget={widget}
                    page={page}
                    tokens={tokens}
                    source={source}
                    place={
                      own && (
                        <own.PutOnBoard
                          widgetRef={`@${page.owner.handle}/${entry.widget}`}
                          title={shownTitle(widget?.manifest) ?? entry.widget}
                          ownerName={page.owner.name}
                          size={widget?.manifest.size ?? { w: entry.w, h: entry.h }}
                        />
                      )
                    }
                  />
                );
              })}
            </div>
          </section>
        )}
      </main>
      {foot}
      <Backdrop background={page.theme.background} tokens={tokens} pictureUrl={page.background?.url ?? null} ownLook={page.theme.wears !== undefined} />
    </div>
  );
}

/** One embed across all 12 columns, and nothing else: shown edge to edge. */
function isFullPage(page: AccountPage): boolean {
  const only = page.layout.length === 1 ? page.layout[0] : undefined;
  return Boolean(only && only.w === 12 && page.widgets[only.widget]?.embed);
}
