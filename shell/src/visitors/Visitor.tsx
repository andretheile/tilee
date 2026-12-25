// What the pages for visitors have in common, which anyone may open without an account: a public link
// (PublicPage.tsx), the page of an account (PageView.tsx) and Explore. Nothing here leads to the board or
// to its client, so that a visitor's page loads without them.

import { useEffect, useState } from 'react';
import { StandardBackdrop } from '../components/Backdrop.tsx';
import type { Connection } from '../components/Connection.tsx';
import { HelpMark } from '../components/Foot.tsx';
import { AlertIcon, ReloadIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useThemeTokens } from '../hooks.ts';
import { setLanguage, t } from '../i18n/index.ts';
import { heardPageBuild } from '../page-build.ts';
import { hubGet, reconnectPause } from '../reach.ts';
import { HubError } from '../request.ts';
import type { MeResponse } from '../shared/index.ts';

/** Why there is nothing to show: no such page or link, too many requests, or an error. */
export type Refusal = { kind: 'gone' } | { kind: 'limited' } | { kind: 'error'; error: unknown };

export function refusalOf(error: unknown): Refusal {
  const status = error instanceof HubError ? error.status : null;
  return status === 404 ? { kind: 'gone' } : status === 429 ? { kind: 'limited' } : { kind: 'error', error };
}

/** What a page that could not load says, in the page's language as it is now. */
function loadErrorText(error: unknown): string {
  if (error instanceof HubError) return t('The server answered {status}.', { status: String(error.status) });
  return error instanceof Error ? error.message : String(error);
}

/** Document addresses are valid 12 hours; a fresh page is fetched well before. */
const REFRESH_MS = 60 * 60 * 1000;

/**
 * A visitor's live stream, of a page or of a public link: opened once the first load worked, with
 * the connection's state. Each time it is up, `reopened` loads again: what changed between the
 * first load and the first open, or while the stream was down (the hub restarted, or closed a
 * stream that fell behind), was not heard. The stream ends when the page is switched off or the
 * link revoked: on an error it asks at once whether it still works, and gives up if not, or opens a
 * new stream after a moment if the browser closed this one. `listen` adds the stream's own events;
 * a page build is heard on every stream. The page is loaded again every REFRESH_MS, for its
 * documents' addresses. `listen` and `reopened` are kept by the caller (useCallback), since a new
 * one opens a new stream.
 */
export function useVisitorStream(address: string, load: () => Promise<boolean>, setConnection: (connection: Connection) => void, listen: (stream: EventSource) => void, reopened: () => void): void {
  useEffect(() => {
    let stopped = false;
    let events: EventSource | null = null;
    let retry: number | undefined;
    const connect = (): void => {
      if (stopped) return;
      const stream = new EventSource(address);
      events = stream;
      stream.onopen = () => {
        setConnection('live');
        reopened();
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
            retry = window.setTimeout(connect, reconnectPause());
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

/**
 * What a visitor sees while there is nothing to show: "Loading…", what the caller says of a page
 * or link that is not there (children), or, after too many requests or an error, why with "Try
 * again"; then the foot.
 */
export function VisitorStatus({ loading, refused, retry, foot, children }: { loading: boolean; refused: Exclude<Refusal, { kind: 'gone' }> | null; retry: () => void; foot: React.ReactNode; children?: React.ReactNode }) {
  // No page's look is known here: the standard's, its background too.
  const tokens = useThemeTokens(undefined);
  return (
    <div className="public-page">
      <StandardBackdrop tokens={tokens} />
      <HelpMark corner />
      <main className="public-status">
        {loading && <LoadingRows />}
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

/** A tile that stopped, in its place. */
export function Stopped({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <div className="tile-error" role="alert">
      <span className="tile-error-icon">
        <AlertIcon size={16} />
      </span>
      <p className="tile-error-heading">{t('This tile stopped')}</p>
      <ul className="tile-error-list">
        <li>{message}</li>
      </ul>
      <button type="button" className="button" onClick={onReload}>
        <ReloadIcon size={14} /> {t('Reload')}
      </button>
    </div>
  );
}

/** Who is signed in here; null for a visitor without a session. */
export async function whoIsHere(): Promise<MeResponse | null> {
  const me = await hubGet('/api/me', { headers: { Accept: 'application/json' } });
  return me.ok ? ((await me.json()) as MeResponse) : null;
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
        const me = await whoIsHere();
        if (!current) return;
        if (me?.language) setLanguage(me.language);
        setAsked(me !== null);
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
