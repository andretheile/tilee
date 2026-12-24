// The operator's texts, each only where the server has it, by their names in the page's language, in a
// quiet foot at the end of every page, the board's included (PageFoot), from the one list of
// serverLinks: a further link is one more entry there. On a page without a session the foot holds the
// language switch too. The help is not in the foot: it is in the account's menu (AccountMenu.tsx) and, on a
// page without that menu, at a "?" (HelpMark). Tiles' frames and sites get nothing from here: they are
// their authors'.

import { useEffect, useSyncExternalStore } from 'react';
import type { SigninOptions } from '../shared/index.ts';
import { linkTo } from '../hooks.ts';
import { askSigninOptionsOnce, knownSigninOptions, subscribeSigninOptions } from '../signin-options.ts';
import { t } from '../i18n/index.ts';
import { LanguageButton } from './LanguageSwitch.tsx';

/** One link of the foot. */
interface ServerLink {
  /** Stable: the test id is `foot-<id>`. */
  id: string;
  href: string;
  label: string;
}

/**
 * The help's address, opened inside the page (`linkTo`), so that the page's language stays: the help
 * asks nothing that needs a session and so cannot learn the account's language by itself.
 */
export const HELP_PATH = '/help';

/**
 * The way to the help on a page without the account's menu: a small "?". `corner` sets it at the
 * page's top corner, for a page without a head of its own to hold it.
 */
export function HelpMark({ corner = false, className = '' }: { corner?: boolean; className?: string }) {
  return (
    <a className={`help-mark${corner ? ' help-mark-corner' : ''}${className ? ` ${className}` : ''}`} href={HELP_PATH} onClick={linkTo(HELP_PATH)} aria-label={t('Help')} title={t('Help')} data-testid="help-mark">
      <span aria-hidden="true">?</span>
    </a>
  );
}

/** The links, in their order: what this server has, which is none while that is not known yet. */
function serverLinks(options: SigninOptions | null): ServerLink[] {
  const links: ServerLink[] = [];
  if (options?.imprint) links.push({ id: 'imprint', href: '/imprint', label: t('Imprint') });
  if (options?.privacy) links.push({ id: 'privacy', href: '/privacy', label: t('Privacy') });
  // The terms of use, beside the two notices.
  if (options?.terms) links.push({ id: 'terms', href: '/terms', label: t('Terms of use') });
  return links;
}

/**
 * What the hub tells every page about itself (`GET /api/signin/options`): `given` by a page that has
 * it already (a signed-in page, from the client's state, which asks for it once it knows the account),
 * else asked once in the page's life and shared with whatever else of the page asks at the same time.
 */
export function useServerOptions(given?: SigninOptions | null): SigninOptions | null {
  const asked = useSyncExternalStore(subscribeSigninOptions, knownSigninOptions);
  const ask = given === undefined;
  useEffect(() => {
    if (ask) askSigninOptionsOnce();
  }, [ask]);
  return ask ? asked : given;
}

/**
 * The foot of a page: the server's links in small, muted type, readable without opening anything, and
 * on a page without a session the language switch; with neither, no foot. A link opens its page with
 * a full load, as a page of its own.
 */
export function PageFoot({ options, language = false }: { options?: SigninOptions | null; language?: boolean }) {
  const links = serverLinks(useServerOptions(options));
  if (links.length === 0 && !language) return null;
  return (
    <footer className="page-foot">
      {links.map((link) => (
        <a key={link.id} className="foot-link" href={link.href} data-testid={`foot-${link.id}`}>
          {link.label}
        </a>
      ))}
      {language && <LanguageButton />}
    </footer>
  );
}
