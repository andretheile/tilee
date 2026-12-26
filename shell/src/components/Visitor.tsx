// What the pages for visitors have in common, which anyone may open without an account: a public link
// (PublicPage.tsx), the page of an account (PageView.tsx) and Explore. Nothing here leads to the board or
// to its client, so that a visitor's page loads without them.

import { useEffect, useState } from 'react';
import type { MeResponse } from '../shared/index.ts';
import { useThemeTokens } from '../hooks.ts';
import { setLanguage, t } from '../i18n/index.ts';
import { heardPageBuild } from '../page-build.ts';
import { hubGet, reconnectPause } from '../reach.ts';
import { StandardBackdrop } from './Backdrop.tsx';
import type { Connection } from './Connection.tsx';
import { HelpMark } from './Foot.tsx';
import { AlertIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';

/** The hub answered with an error status that is not one of the page's own states. */
export class AnsweredError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** What a page that could not load says, in the page's language as it is now. */
function loadErrorText(error: unknown): string {
  if (error instanceof AnsweredError) return t('The server answered {status}.', { status: String(error.status) });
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
        const me = await hubGet('/api/me', { headers: { Accept: 'application/json' } });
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
