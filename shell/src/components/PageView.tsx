// A page, /<handle>: an account's board as this visitor may see it, without
// the board's own controls. The hub decides every tile with the one access check; this page only
// shows what it gets, in the owner's order and look, and follows it live. Strangers see what is on
// the page, signed-in visitors also what is shared with them and can put a widget on their own
// board, and the owner looks at it as someone else would ("view as").
//
// A page has a policy of its own (static.ts), so every way out of it to the board, or to another
// view, is a full load.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type {
  DataResponse,
  MeResponse,
  PageResponse,
  PageSettingsResponse,
  PageWidget,
  PinnedTile,
  QueryAnswer,
  QueryParam,
  SharesResponse,
  ThemeTokens,
} from '@tilee/hub/shared';
import { askQuery, loadPage, type BoardClient, type Connection, type DataEntry, type DataSource } from '../client.ts';
import { heardPageBuild } from '../page-build.ts';
import { hubGet } from '../reach.ts';
import { useApplyTheme, useThemeTokens } from '../hooks.ts';
import { setLanguage, t } from '../i18n/index.ts';
import { Backdrop, StandardBackdrop } from './Backdrop.tsx';
import { ConnectionIndicator } from './Chrome.tsx';
import { EmbedBody, EmbedNote } from './Embed.tsx';
import { SiteBody, SiteOpenLink } from './Site.tsx';
import { AlertIcon, ArrangeIcon, BackIcon, BoardMark, EyeIcon, FlagIcon, LockIcon, PageIcon, ReloadIcon } from './icons.tsx';
import { HelpMark, PageFoot } from './Foot.tsx';
import { initials } from './people.ts';
import { PlaceButton } from './Place.tsx';
import { WidgetFrame } from './WidgetFrame.tsx';
import { settingsPath } from '../settings-place.ts';
import { shownTitle } from '../tile-names.ts';

/** The data of the page's widgets, as this visitor may read it. */
class PageData implements DataSource {
  readonly #base: string;
  readonly #queries: string;
  readonly #query: string;
  readonly #entries = new Map<string, DataEntry>();
  readonly #inflight = new Map<string, Promise<DataEntry>>();
  readonly #listeners = new Map<string, Set<(entry: DataEntry) => void>>();

  constructor(handle: string, query: string) {
    this.#base = `/api/pages/${encodeURIComponent(handle)}/data/`;
    this.#queries = `/api/pages/${encodeURIComponent(handle)}/queries/`;
    this.#query = query;
  }

  /** A widget's named query on the page, checked for this visitor like its data. */
  query(name: string, query: string, params: QueryParam[]): Promise<QueryAnswer> {
    return askQuery(`${this.#queries}${encodeURIComponent(name)}/${encodeURIComponent(query)}${this.#query}`, params);
  }

  ensureData(name: string): Promise<DataEntry> {
    const known = this.#entries.get(name);
    if (known) return Promise.resolve(known);
    let request = this.#inflight.get(name);
    if (!request) {
      request = (async () => {
        try {
          const res = await hubGet(`${this.#base}${encodeURIComponent(name)}${this.#query}`, { headers: { Accept: 'application/json' } });
          if (res.ok) this.apply(name, (await res.json()) as DataResponse);
        } catch {
          // The widget starts with null and catches up with the stream.
        }
        return this.#entries.get(name) ?? { data: null, updatedAt: null };
      })().finally(() => this.#inflight.delete(name));
      this.#inflight.set(name, request);
    }
    return request;
  }

  subscribeData(name: string, listener: (entry: DataEntry) => void): () => void {
    let set = this.#listeners.get(name);
    if (!set) {
      set = new Set();
      this.#listeners.set(name, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  apply(name: string, entry: DataEntry): void {
    const current = this.#entries.get(name);
    if (current && (entry.updatedAt === null || (current.updatedAt !== null && Date.parse(entry.updatedAt) <= Date.parse(current.updatedAt)))) return;
    this.#entries.set(name, entry);
    for (const listener of [...(this.#listeners.get(name) ?? [])]) listener(entry);
  }

  /**
   * Asks again for everything it knows, after the stream was down: what changed meanwhile was not
   * heard. The hub closes a stream that fell behind.
   */
  reload(): void {
    for (const name of [...this.#entries.keys()]) {
      if (this.#inflight.has(name)) continue;
      const request = (async () => {
        try {
          const res = await hubGet(`${this.#base}${encodeURIComponent(name)}${this.#query}`, { headers: { Accept: 'application/json' } });
          if (res.ok) this.apply(name, (await res.json()) as DataResponse);
        } catch {
          // The next change comes with the stream.
        }
        return this.#entries.get(name) ?? { data: null, updatedAt: null };
      })().finally(() => this.#inflight.delete(name));
      this.#inflight.set(name, request);
    }
  }
}

type State = { kind: 'loading' } | { kind: 'ready'; page: PageResponse } | { kind: 'gone' } | { kind: 'limited' } | { kind: 'error'; error: unknown };

/** The hub answered with an error status that is not one of the page's own states. */
export class AnsweredError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** What a page that could not load says, in the page's language as it is now. */
export function loadErrorText(error: unknown): string {
  if (error instanceof AnsweredError) return t('The server answered {status}.', { status: String(error.status) });
  return error instanceof Error ? error.message : String(error);
}

/** Document addresses are valid 12 hours; a fresh page is fetched well before. */
const REFRESH_MS = 60 * 60 * 1000;

/**
 * A visitor's live stream, of a page or of a public link: opened once the first load worked, with
 * the connection's state. Back after the stream was down (the hub restarted, or closed a stream
 * that fell behind), what changed meanwhile was not heard, so `reopened` loads again. The stream
 * ends when the page is switched off or the link revoked: on an error it asks at once whether it
 * still works, and gives up if not, or opens a new stream after 3 seconds if the browser closed
 * this one. `listen` adds the stream's own events; a page build is heard on every stream. The page
 * is loaded again every REFRESH_MS, for its documents' addresses. `listen` and `reopened` are kept
 * by the caller (useCallback), since a new one opens a new stream.
 */
export function useVisitorStream(address: string, load: () => Promise<boolean>, setConnection: (connection: Connection) => void, listen: (stream: EventSource) => void, reopened: () => void): void {
  useEffect(() => {
    let stopped = false;
    let events: EventSource | null = null;
    let retry: number | undefined;
    let opened = false;
    const connect = (): void => {
      if (stopped) return;
      const stream = new EventSource(address);
      events = stream;
      stream.onopen = () => {
        setConnection('live');
        if (opened) reopened();
        opened = true;
      };
      listen(stream);
      stream.addEventListener('build', (event) => heardPageBuild((JSON.parse((event as MessageEvent<string>).data) as { id: string }).id));
      stream.onerror = () => {
        setConnection('reconnecting');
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
  }, [address, load, setConnection, listen, reopened]);
}

type Refusal = { kind: 'limited' } | { kind: 'error'; error: unknown };

/**
 * What a visitor sees while there is nothing to show: "Loading…", what the caller says of a page
 * or link that is not there (children), or, after too many requests or an error, why with "Try
 * again"; then the foot.
 */
export function VisitorStatus({ loading, refused, retry, foot, children }: { loading: boolean; refused: Refusal | null; retry: () => void; foot: React.ReactNode; children?: React.ReactNode }) {
  // No page's look is known here: the standard's, its background too.
  const tokens = useThemeTokens(undefined);
  return (
    <div className="public-page">
      <StandardBackdrop tokens={tokens} />
      <HelpMark corner />
      <main className="public-status">
        {loading && <p className="status-text status-loading">{t('Loading…')}</p>}
        {children}
        {refused && (
          <>
            <span className="public-status-icon" aria-hidden="true">
              <AlertIcon size={18} />
            </span>
            <h1 className="status-title">{refused.kind === 'limited' ? t('Too many requests') : t("Can't load this page")}</h1>
            <p className="status-text">{refused.kind === 'limited' ? t('Wait a minute, then try again.') : loadErrorText(refused.error)}</p>
            <button type="button" className="button" onClick={retry}>
              {t('Try again')}
            </button>
          </>
        )}
      </main>
      {foot}
    </div>
  );
}

/** One's own page that is off: how many widgets wait "On my page". */
type OwnPage = { waiting: number };

const json = { headers: { Accept: 'application/json' } };

/**
 * The hub answers a page that is off as it answers an unknown handle,
 * to its owner too; the page asks the session's own paths whether this visitor is the signed-in owner
 * of `handle` with the page off, and how many widgets are marked "On my page". Nothing about the
 * handle is asked of the hub, so a visitor who is not its owner learns nothing from it. Null for
 * anyone else, without pages on this server, and for a handle that cannot have a page.
 */
async function ownPageOff(handle: string): Promise<OwnPage | null> {
  try {
    const me = await hubGet('/api/me', json);
    if (!me.ok || ((await me.json()) as MeResponse).user.id !== handle) return null;
    const settings = await hubGet('/api/me/page', json);
    if (!settings.ok) return null;
    const page = (await settings.json()) as PageSettingsResponse;
    if (page.enabled || page.unavailable) return null;
    const shares = await hubGet('/api/shares', json);
    const widgets = shares.ok ? ((await shares.json()) as SharesResponse).widgets : {};
    return { waiting: Object.values(widgets).filter((audience) => audience.page).length };
  } catch {
    return null;
  }
}

/**
 * On a page anyone may open: whether the visitor has a session, and
 * while they have one the page in their account's language; a visitor without one gets the switch.
 * `known` is what the page knows already: true or false, undefined when it must ask /api/me (and
 * asks it for true too, for the language), null while it does not know yet.
 */
export function useVisitorSession(known: boolean | null | undefined): boolean | null {
  const [asked, setAsked] = useState<boolean | null>(null);
  const ask = known === true || known === undefined;
  useEffect(() => {
    if (!ask) return;
    let current = true;
    void (async () => {
      try {
        const me = await hubGet('/api/me', json);
        if (!me.ok) {
          if (current) setAsked(false);
          return;
        }
        const { language } = (await me.json()) as MeResponse;
        if (current && language) setLanguage(language);
        if (current) setAsked(true);
      } catch {
        if (current) setAsked(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [ask]);
  return known === undefined ? asked : known;
}


/** One embed across all 12 columns, and nothing else: shown edge to edge. */
function isFullPage(page: PageResponse): boolean {
  const only = page.layout.length === 1 ? page.layout[0] : undefined;
  return Boolean(only && only.w === 12 && page.widgets[only.widget]?.embed);
}

export function PageView({ handle, client }: { handle: string; client: BoardClient }) {
  const as = useMemo(() => new URLSearchParams(window.location.search).get('as'), []);
  const query = as ? `?as=${encodeURIComponent(as)}` : '';
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [connection, setConnection] = useState<Connection>('connecting');
  const source = useMemo(() => new PageData(handle, query), [handle, query]);
  const page = state.kind === 'ready' ? state.page : null;
  const tokens = useThemeTokens(page?.theme);
  useApplyTheme(tokens);
  // A signed-in visitor's own board, for "Put on my board".
  const signedIn = page?.viewer.kind === 'user';
  const visitor = useSyncExternalStore(client.subscribe, client.getState);
  useEffect(() => {
    if (!signedIn) return;
    client.start();
    return () => client.stop();
  }, [signedIn, client]);

  const load = useCallback(async (): Promise<boolean> => {
    try {
      // While the server restarts this waits quietly (reach.ts).
      const res = await hubGet(`/api/pages/${encodeURIComponent(handle)}${query}`, { headers: { Accept: 'application/json' } });
      if (res.status === 404) {
        setState({ kind: 'gone' });
        return false;
      }
      if (res.status === 429) {
        setState((s) => (s.kind === 'ready' ? s : { kind: 'limited' }));
        return false;
      }
      if (!res.ok) throw new AnsweredError(res.status);
      const next = (await res.json()) as PageResponse;
      // Running frames keep their address while their document is the same; a new one would reload them.
      setState((s) => {
        if (s.kind !== 'ready') return { kind: 'ready', page: next };
        const widgets: Record<string, PageWidget> = {};
        for (const [name, widget] of Object.entries(next.widgets)) {
          const before = s.page.widgets[name];
          widgets[name] = before && before.revision === widget.revision && !widget.embed ? { ...widget, url: before.url } : widget;
        }
        return { kind: 'ready', page: { ...next, widgets } };
      });
      return true;
    } catch (error) {
      setState((s) => (s.kind === 'ready' ? s : { kind: 'error', error }));
      return false;
    }
  }, [handle, query]);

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

  // No page here: whether it is the visitor's own that is off;
  // undefined while that is being asked.
  const [own, setOwn] = useState<OwnPage | null | undefined>(undefined);
  const gone = state.kind === 'gone';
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

  const title = page ? `${page.owner.name} (@${page.owner.id})` : gone && own ? t('Your page is off') : gone ? t('No page here') : t('Page');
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
      <VisitorStatus loading={state.kind === 'loading' || (gone && own === undefined)} refused={state.kind === 'limited' || state.kind === 'error' ? state : null} retry={() => void load()} foot={foot}>
        {gone && own && <OwnPageOff waiting={own.waiting} />}
        {gone && own === null && (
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
              {page.layout.map((entry) => (
                <PageCell
                  key={entry.widget}
                  entry={entry}
                  order={stack.indexOf(entry)}
                  widget={page.widgets[entry.widget]}
                  page={page}
                  tokens={tokens}
                  source={source}
                  place={
                    signedIn && visitor.board ? (
                      <PlaceButton
                        widgetRef={`@${page.owner.id}/${entry.widget}`}
                        title={shownTitle(page.widgets[entry.widget]?.manifest) ?? entry.widget}
                        ownerName={page.owner.name}
                        size={page.widgets[entry.widget]?.manifest.size ?? { w: entry.w, h: entry.h }}
                        state={visitor}
                        client={client}
                      />
                    ) : null
                  }
                />
              ))}
            </div>
          </section>
        )}
      </main>
      {foot}
      <Backdrop background={page.theme.background} tokens={tokens} pictureUrl={page.background?.url ?? null} />
    </div>
  );
}

function PageHeader({ page, full, connection }: { page: PageResponse; full: boolean; connection: Connection }) {
  const { owner, viewer } = page;
  const action =
    viewer.kind === 'anonymous' ? (
      <a className="button button-small page-sign-in" href="/" onClick={(event) => (event.preventDefault(), loadPage('/'))}>
        {t('Sign in')}
      </a>
    ) : (
      <a className="button button-small" href="/" onClick={(event) => (event.preventDefault(), loadPage('/'))}>
        <BackIcon size={13} />
        {viewer.kind === 'owner' ? t('Back to your board') : t('Your board')}
      </a>
    );
  return (
    <header className="page-head" data-full={full ? '' : undefined}>
      <div className="page-identity">
      <span className={owner.kind === 'page' ? 'avatar avatar-square page-avatar' : 'avatar page-avatar'} aria-hidden="true">
        {initials(owner.name)}
      </span>
      <div className="page-heading">
        <h1 className="page-name">
          {owner.name} <span className="page-handle">@{owner.id}</span>
          {owner.kind === 'page' && (
            <span className="page-kind" title={t('This page stands for a thing, managed by people on this server')}>
              <FlagIcon size={11} />
              {t('Page')}
            </span>
          )}
        </h1>
        {!full && owner.about && <p className="page-about-line">{owner.about}</p>}
        {!full && (
          <p className="page-made">
            <BoardMark size={11} /> {t('Made by a user of {app}', { app: page.appName })}
          </p>
        )}
      </div>
      </div>
      <div className="page-head-actions">
        <ConnectionIndicator connection={connection} />
        <HelpMark />
        {action}
      </div>
    </header>
  );
}

/**
 * What the owner sees at the address of their own page while it is off:
 * that it is off, that nobody else can see it, how many widgets wait on it, and the way to the
 * page settings, where it is switched on.
 */
function OwnPageOff({ waiting }: { waiting: number }) {
  return (
    <section className="own-page-off" aria-labelledby="own-page-off" data-testid="own-page-off">
      <span className="public-status-icon" aria-hidden="true">
        <PageIcon size={18} />
      </span>
      <h1 className="status-title" id="own-page-off">
        {t('Your page is off')}
      </h1>
      <p className="status-text">{t('Nobody else can see it: to everyone else, this address has no page.')}</p>
      {waiting > 0 && (
        <p className="status-text" data-testid="own-page-waiting">
          {t('{n} tile is marked “On my page” and waits there.|{n} tiles are marked “On my page” and wait there.', { n: waiting })}
        </p>
      )}
      <div className="own-page-off-actions">
        <a className="button button-primary" href={settingsPath('page')} onClick={(event) => (event.preventDefault(), loadPage(settingsPath('page')))}>
          <PageIcon size={13} />
          {t('Open page settings')}
        </a>
        <a className="button" href="/" onClick={(event) => (event.preventDefault(), loadPage('/'))}>
          <BackIcon size={13} />
          {t('Back to your board')}
        </a>
      </div>
    </section>
  );
}

/** A choice of "view as": the hub's two audiences by their id, a list by its name. */
function viewLabel(view: { id: string; label: string }): string {
  if (view.id === 'public') return t('Anyone');
  if (view.id === 'signed-in') return t('Anyone signed in here');
  return view.id.startsWith('list:') ? t('People on {list}', { list: view.label }) : view.label;
}

/** The owner's "view as": the same page as a stranger, anyone signed in, or a list sees it. */
function ViewAsBar({ page }: { page: PageResponse }) {
  if (page.viewer.kind !== 'owner') return null;
  const { as, views } = page.viewer;
  // One sentence around the choice: "You see your page as [Anyone] would see it."
  const [before = '', after = ''] = t('You see your page as {who} would see it.', { who: '\u0000' }).split('\u0000');
  return (
    <div className="view-banner view-as" role="region" aria-label={t('View your page as')}>
      <EyeIcon size={15} />
      <label className="view-as-field">
        {before.trim() && <span>{before.trim()}</span>}
        <select
          className="input"
          value={as}
          aria-label={t('View as')}
          onChange={(event) => loadPage(`/${page.owner.id}${event.target.value === 'public' ? '' : `?as=${encodeURIComponent(event.target.value)}`}`)}
        >
          {views.map((view) => (
            <option key={view.id} value={view.id}>
              {viewLabel(view)}
            </option>
          ))}
        </select>
        {after.trim() && <span>{after.trim()}</span>}
      </label>
      <span className="view-as-actions">
        <a className="button button-small" href="/?arrange=page" onClick={(event) => (event.preventDefault(), loadPage('/?arrange=page'))}>
          <ArrangeIcon size={13} />
          {t('Arrange')}
        </a>
        <a className="button button-small" href={settingsPath('page')} onClick={(event) => (event.preventDefault(), loadPage(settingsPath('page')))}>
          <PageIcon size={13} />
          {t('Settings')}
        </a>
      </span>
    </div>
  );
}

interface CellProps {
  entry: PinnedTile;
  order: number;
  widget: PageWidget | undefined;
  page: PageResponse;
  tokens: ThemeTokens;
  source: PageData;
  place: React.ReactNode;
}

function PageCell({ entry, order, widget, page, tokens, source, place }: CellProps) {
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  if (!widget) return null;
  const title = shownTitle(widget.manifest);
  const style = { '--x': entry.x + 1, '--y': entry.y + 1, '--w': entry.w, '--h': entry.h, '--order': order } as React.CSSProperties;
  const currentFault = fault?.revision === widget.revision ? fault.message : null;
  return (
    <div className="cell" style={style}>
      <article className="tile tile-page" data-widget={entry.widget} data-zone="page" data-state={currentFault ? 'error' : 'ok'} aria-label={t('{title}, by {name}', { title, name: page.owner.name })}>
        <header className="tile-bar">
          <h3 className="tile-title">{title}</h3>
          {widget.embed && <EmbedNote embed={widget.embed} />}
          {widget.site && <SiteOpenLink site={widget.site} title={title} />}
          {place}
        </header>
        <div className="tile-body">
          {widget.site ? (
            // A site of the account, at its public address.
            <SiteBody
              key={widget.revision}
              url={widget.url}
              site={widget.site}
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.id })}
              owner={false}
              foreign={page.viewer.kind !== 'owner'}
            />
          ) : widget.embed ? (
            <EmbedBody
              key={widget.revision}
              embed={widget.embed}
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.id })}
              owner={false}
              foreign={page.viewer.kind !== 'owner'}
            />
          ) : currentFault ? (
            <div className="tile-error" role="alert">
              <span className="tile-error-icon">
                <AlertIcon size={16} />
              </span>
              <p className="tile-error-heading">{t('This tile stopped')}</p>
              <ul className="tile-error-list">
                <li>{currentFault}</li>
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
              key={`${widget.revision}:${attempt}`}
              name={entry.widget}
              dataKey={entry.widget}
              url={widget.url}
              // A page has no way to open a tile: each shows the whole of itself in its place.
              view="open"
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.id })}
              tokens={tokens}
              source={source}
              write={null}
              writesNeedGesture={false}
              viewer={page.viewer.kind === 'user' ? page.viewer.id : null}
              // The page's owner's widget, for anyone else who looks: in use only after a press on its
              // tile, also for a visitor without an account.
              foreign={page.viewer.kind !== 'owner'}
              onFault={(message) => setFault({ revision: widget.revision, message })}
              onRuntimeError={() => {}}
            />
          )}
        </div>
      </article>
    </div>
  );
}
