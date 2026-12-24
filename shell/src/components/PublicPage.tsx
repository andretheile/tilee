// The page behind a public link, /p/<token>: one widget, open and read-only, for anyone with the link
// and without a login. It is as wide as an opened tile on a board, or wider where its maker gave it
// most of the board's width, and as high as what it draws, up to the window. It names the owner by display name
// only, follows the widget live, and says so as soon as the link stops working.

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { PublicResponse, QueryAnswer, QueryParam } from '../shared/index.ts';
import type { Connection } from '../client.ts';
import type { DataEntry, DataSource } from '../data-source.ts';
import { hubGet } from '../reach.ts';
import { useApplyTheme, useThemeTokens } from '../hooks.ts';
import { askQuery } from '../request.ts';
import { t, tx } from '../i18n/index.ts';
import { AlertIcon, BoardMark, LockIcon, ReloadIcon } from './icons.tsx';
import { StandardBackdrop } from './Backdrop.tsx';
import { ConnectionIndicator } from './Connection.tsx';
import { EmbedBody } from './Embed.tsx';
import { HelpMark, PageFoot } from './Foot.tsx';
import { AnsweredError, useVisitorStream, VisitorStatus } from './Visitor.tsx';
import { WidgetFrame, type FrameExtent } from './WidgetFrame.tsx';
import { shownTitle } from '../tile-names.ts';

/** The widget's data, as the page last heard it. */
class PublicData implements DataSource {
  #entry: DataEntry = { data: null, updatedAt: null };
  readonly #listeners = new Set<(entry: DataEntry) => void>();
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  /** The widget's named query on its public link. */
  query(_key: string, name: string, params: QueryParam[]): Promise<QueryAnswer> {
    return askQuery(`/api/public/${encodeURIComponent(this.#token)}/queries/${encodeURIComponent(name)}`, params);
  }

  ensureData(): Promise<DataEntry> {
    return Promise.resolve(this.#entry);
  }

  subscribeData(_key: string, listener: (entry: DataEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  apply(entry: DataEntry): void {
    const current = this.#entry.updatedAt;
    if (entry.updatedAt === null || (current !== null && Date.parse(entry.updatedAt) <= Date.parse(current))) return;
    this.#entry = entry;
    for (const listener of [...this.#listeners]) listener(entry);
  }
}

/** From this many of the board's 12 columns on, a tile is one to be seen wide: a long chart, a table. */
const WIDE_COLUMNS = 8;

type PageState =
  | { kind: 'loading' }
  | { kind: 'ready'; info: PublicResponse }
  | { kind: 'gone' }
  | { kind: 'limited' }
  | { kind: 'error'; error: unknown };

export function PublicPage({ token }: { token: string }) {
  const [state, setState] = useState<PageState>({ kind: 'loading' });
  const [connection, setConnection] = useState<Connection>('connecting');
  const [fault, setFault] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** The frame that said how high what it draws is (its key), and that height; its full height until then. */
  const [drawn, setDrawn] = useState<{ frame: string; height: number | null } | null>(null);
  const source = useMemo(() => new PublicData(token), [token]);
  const info = state.kind === 'ready' ? state.info : null;
  const tokens = useThemeTokens(info?.theme);
  useApplyTheme(tokens);

  /** Fetches the link's widget. True while the link works. */
  const load = useCallback(async (): Promise<boolean> => {
    try {
      // While the server restarts this waits quietly (reach.ts).
      const res = await hubGet(`/api/public/${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' } });
      if (res.status === 404) {
        setState({ kind: 'gone' });
        return false;
      }
      if (res.status === 429) {
        setState((s) => (s.kind === 'ready' ? s : { kind: 'limited' }));
        return false;
      }
      if (!res.ok) throw new AnsweredError(res.status);
      const body = (await res.json()) as PublicResponse;
      source.apply({ data: body.data, updatedAt: body.updatedAt });
      // Keep the address of a running frame unless the document changed; a new address alone
      // would reload it.
      setState((s) => (s.kind === 'ready' && s.info.revision === body.revision ? { kind: 'ready', info: { ...body, url: s.info.url } } : { kind: 'ready', info: body }));
      return true;
    } catch (error) {
      setState((s) => (s.kind === 'ready' ? s : { kind: 'error', error }));
      return false;
    }
  }, [token, source]);

  const listen = useCallback(
    (stream: EventSource) => {
      stream.addEventListener('data', (event) => {
        const { data, updatedAt } = JSON.parse((event as MessageEvent<string>).data) as DataEntry;
        source.apply({ data, updatedAt });
      });
      stream.addEventListener('widget', () => void load());
    },
    [load, source],
  );
  const reopened = useCallback(() => void load(), [load]);
  useVisitorStream(`/api/public/${encodeURIComponent(token)}/events`, load, setConnection, listen, reopened);

  const title = info ? t('{title} · shared by {name}', { title: shownTitle(info.manifest), name: info.owner.name }) : t('Shared tile');
  useEffect(() => {
    document.title = title;
  }, [title]);

  if (!info) {
    return (
      // A public link never has a session; the server's links.
      <VisitorStatus loading={state.kind === 'loading'} refused={state.kind === 'limited' || state.kind === 'error' ? state : null} retry={() => void load()} foot={<PageFoot language />}>
        {state.kind === 'gone' && (
          <>
            <span className="public-status-icon" aria-hidden="true">
              <LockIcon size={18} />
            </span>
            <h1 className="status-title">{t("This link doesn't work")}</h1>
            <p className="status-text">{t('Its owner may have stopped sharing it. Ask them for a new link.')}</p>
          </>
        )}
      </VisitorStatus>
    );
  }

  const embed = info.manifest.kind === 'embed';
  const frame = `${info.revision}:${attempt}`;
  const height = !embed && !fault && drawn?.frame === frame ? drawn.height : null;
  const onExtent = (extent: FrameExtent) => setDrawn({ frame, height: extent.more ? null : extent.bottom });
  return (
    <div className="public-page" data-width={embed ? 'full' : info.manifest.size.w >= WIDE_COLUMNS ? 'wide' : undefined}>
      <header className="public-head">
        <span className="public-mark" aria-hidden="true">
          <BoardMark size={16} />
        </span>
        <div className="public-heading">
          <h1 className="public-title">{shownTitle(info.manifest)}</h1>
          <p className="public-by">{tx('Shared by {name} · made by a user of {app}', { name: <strong>{info.owner.name}</strong>, app: info.appName })}</p>
        </div>
        <ConnectionIndicator connection={connection} />
        <HelpMark />
      </header>
      <main className="public-main">
        <article
          className="tile tile-public"
          data-state={fault ? 'error' : 'ok'}
          data-fit={height === null ? undefined : ''}
          style={height === null ? undefined : ({ '--drawn-h': `${height}px` } as CSSProperties)}
          aria-label={t('{title}, shared by {name}', { title: shownTitle(info.manifest), name: info.owner.name })}
        >
          <div className="tile-body">
            {embed ? (
              <EmbedBody
                embed={{ url: info.url, host: new URL(info.url).host, allowed: true }}
                title={t('{title}, shared by {name}', { title: shownTitle(info.manifest), name: info.owner.name })}
                owner={false}
              />
            ) : fault ? (
              <div className="tile-error" role="alert">
                <span className="tile-error-icon">
                  <AlertIcon size={16} />
                </span>
                <p className="tile-error-heading">{t('This tile stopped')}</p>
                <ul className="tile-error-list">
                  <li>{fault}</li>
                </ul>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setFault(null);
                    setAttempt((n) => n + 1);
                  }}
                >
                  <ReloadIcon size={14} /> {t('Reload')}
                </button>
              </div>
            ) : (
              <WidgetFrame
                key={frame}
                // The document knows its own name from the hub; a public answer names nothing else.
                name=""
                dataKey="public"
                url={info.url}
                // The one tile of the page, opened.
                view="open"
                title={t('{title}, shared by {name}', { title: shownTitle(info.manifest), name: info.owner.name })}
                tokens={tokens}
                source={source}
                write={null}
                writesNeedGesture={false}
                // Another account's widget: in use only after a press on its tile, also for a visitor without an account.
                foreign
                fit
                onExtent={onExtent}
                onFault={setFault}
                onRuntimeError={() => {}}
              />
            )}
          </div>
        </article>
      </main>
      <PageFoot language />
      {/* The owner's background stays on their board; the tile stands on the standard's. */}
      <StandardBackdrop tokens={tokens} />
    </div>
  );
}
