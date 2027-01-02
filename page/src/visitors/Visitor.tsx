// What the pages for visitors have in common, which anyone may open without an account: a public link
// (PublicPage.tsx), the page of an account (PageView.tsx) and Explore. Nothing here leads to the board or
// to its client, so that a visitor's page loads without them.

import { useCallback, useEffect, useState } from 'react';
import { StandardBackdrop } from '../look/index.ts';
import { AlertIcon, ReloadIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { useThemeTokens } from '../parts/hooks.ts';
import { setLanguage, t } from '../i18n/index.ts';
import { HelpMark } from '../parts/Foot.tsx';
import { HubError, hubGet, type Me } from '../server/index.ts';
import { follow, type Followed, type Found } from './follow.ts';

/** Why there is nothing to show: no such page or link, too many requests, or an error. */
export type Refusal = { kind: 'gone' } | { kind: 'limited' } | { kind: 'error'; error: unknown };

export function refusalOf(error: unknown): Refusal {
  const status = error instanceof HubError ? error.status : null;
  return status === 404 ? { kind: 'gone' } : status === 429 ? { kind: 'limited' } : { kind: 'error', error };
}

/** The same for whoever follows it. */
export const foundNothing = (refusal: Refusal): Found => (refusal.kind === 'gone' ? 'gone' : 'unsaid');

/** What a page that could not load says, in the page's language as it is now. */
function loadErrorText(error: unknown): string {
  if (error instanceof HubError) return t('The server answered with {status}.', { status: String(error.status) });
  return error instanceof Error ? error.message : String(error);
}

/**
 * Follows a page or a public link (follow.ts). `load`, `catchUp` and `listen` are kept by the caller (useCallback), since
 * a new one opens a new stream. Returns what starts all of it again, for a page that could not be loaded.
 */
export function useFollowed({ address, load, catchUp, listen, setConnection }: Followed): () => void {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => follow({ address, load, catchUp, listen, setConnection }), [address, load, catchUp, listen, setConnection, attempt]);
  return useCallback(() => setAttempt((n) => n + 1), []);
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
            <h1 className="status-title">{refused.kind === 'limited' ? t('Too many requests') : t('Can’t load this page')}</h1>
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
export async function whoIsHere(): Promise<Me | null> {
  const me = await hubGet('/api/me', { headers: { Accept: 'application/json' } });
  return me.ok ? ((await me.json()) as Me) : null;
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
