// The page behind a public link, /p/<token>: one widget, full size and
// read-only, for anyone with the link and without a login. It names the owner by display name
// only, follows the widget live, and says so as soon as the link stops working.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PublicResponse, QueryAnswer, QueryParam } from '@tilee/hub/shared';
import { askQuery, type Connection, type DataEntry, type DataSource } from '../client.ts';
import { heardPageBuild } from '../page-build.ts';
import { hubGet } from '../reach.ts';
import { useApplyTheme, useThemeTokens } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { ConnectionIndicator } from './Chrome.tsx';
import { AlertIcon, BoardMark, LockIcon, ReloadIcon } from './icons.tsx';
import { EmbedBody } from './Embed.tsx';
import { PageFoot } from './Foot.tsx';
import { AnsweredError, loadErrorText } from './PageView.tsx';
import { WidgetFrame } from './WidgetFrame.tsx';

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

type PageState =
  | { kind: 'loading' }
  | { kind: 'ready'; info: PublicResponse }
  | { kind: 'gone' }
  | { kind: 'limited' }
  | { kind: 'error'; error: unknown };

/** The document's address is valid for 12 hours; a fresh one is fetched well before. */
const REFRESH_MS = 60 * 60 * 1000;

export function PublicPage({ token }: { token: string }) {
  const [state, setState] = useState<PageState>({ kind: 'loading' });
  const [connection, setConnection] = useState<Connection>('connecting');
  const [fault, setFault] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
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

  useEffect(() => {
    let stopped = false;
    let events: EventSource | null = null;
    let retry: number | undefined;
    let opened = false;
    const connect = (): void => {
      if (stopped) return;
      const stream = new EventSource(`/api/public/${encodeURIComponent(token)}/events`);
      events = stream;
      stream.onopen = () => {
        setConnection('live');
        // Back after the stream was down (the hub restarted, or closed a stream that fell behind):
        // what changed meanwhile was not heard, so the widget and its data are loaded again.
        if (opened) void load();
        opened = true;
      };
      stream.addEventListener('data', (event) => {
        const { data, updatedAt } = JSON.parse((event as MessageEvent<string>).data) as DataEntry;
        source.apply({ data, updatedAt });
      });
      stream.addEventListener('widget', () => void load());
      stream.addEventListener('build', (event) => heardPageBuild((JSON.parse((event as MessageEvent<string>).data) as { id: string }).id));
      stream.onerror = () => {
        setConnection('reconnecting');
        // The stream ends when the link is revoked: ask at once whether it still works.
        void load().then((works) => {
          if (stopped || events !== stream) return;
          if (!works) {
            stream.close();
            events = null;
            setConnection('offline');
          } else if (stream.readyState === EventSource.CLOSED) {
            events = null;
            retry = window.setTimeout(connect, 3000);
          }
        });
      };
    };
    void load().then((works) => works && connect());
    const refresh = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      stopped = true;
      events?.close();
      window.clearTimeout(retry);
      window.clearInterval(refresh);
    };
  }, [token, load, source]);

  const title = info ? t('{title} · shared by {name}', { title: info.manifest.title, name: info.owner.name }) : t('Shared tile');
  useEffect(() => {
    document.title = title;
  }, [title]);

  if (!info) {
    return (
      <div className="public-page">
        <main className="public-status">
          {state.kind === 'loading' && <p className="status-text status-loading">{t('Loading…')}</p>}
          {state.kind === 'gone' && (
            <>
              <span className="public-status-icon" aria-hidden="true">
                <LockIcon size={18} />
              </span>
              <h1 className="status-title">{t("This link doesn't work")}</h1>
              <p className="status-text">{t('Its owner may have stopped sharing it. Ask them for a new link.')}</p>
            </>
          )}
          {(state.kind === 'limited' || state.kind === 'error') && (
            <>
              <span className="public-status-icon" aria-hidden="true">
                <AlertIcon size={18} />
              </span>
              <h1 className="status-title">{state.kind === 'limited' ? t('Too many requests') : t("Can't load this page")}</h1>
              <p className="status-text">{state.kind === 'limited' ? t('Wait a minute, then try again.') : loadErrorText(state.error)}</p>
              <button type="button" className="button" onClick={() => void load()}>
                {t('Try again')}
              </button>
            </>
          )}
        </main>
        {/* A public link never has a session; the server's links. */}
        <PageFoot language />
      </div>
    );
  }

  return (
    <div className="public-page">
      <header className="public-head">
        <span className="public-mark" aria-hidden="true">
          <BoardMark size={16} />
        </span>
        <div className="public-heading">
          <h1 className="public-title">{info.manifest.title}</h1>
          <p className="public-by">{tx('Shared by {name} · made by a user of {app}', { name: <strong>{info.owner.name}</strong>, app: info.appName })}</p>
        </div>
        <ConnectionIndicator connection={connection} />
      </header>
      <main className="public-main">
        <article className="tile tile-public" data-state={fault ? 'error' : 'ok'} aria-label={t('{title}, shared by {name}', { title: info.manifest.title, name: info.owner.name })}>
          <div className="tile-body">
            {info.manifest.kind === 'embed' ? (
              <EmbedBody
                embed={{ url: info.url, host: new URL(info.url).host, allowed: true }}
                title={t('{title}, shared by {name}', { title: info.manifest.title, name: info.owner.name })}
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
                key={`${info.revision}:${attempt}`}
                // The document knows its own name from the hub; a public answer names nothing else.
                name=""
                dataKey="public"
                url={info.url}
                title={t('{title}, shared by {name}', { title: info.manifest.title, name: info.owner.name })}
                tokens={tokens}
                source={source}
                write={null}
                writesNeedGesture={false}
                // Another account's widget: in use only after a press on its tile, also for a visitor without an account.
                foreign
                onFault={setFault}
                onRuntimeError={() => {}}
              />
            )}
          </div>
        </article>
      </main>
      <PageFoot language />
    </div>
  );
}
