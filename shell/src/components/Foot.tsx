// What every page of the hub links of its server: the help, always,
// and the operator's texts, each only where the server has it, by their names
// in the page's language. They stand in a quiet foot at the end of every page, the board's included
// (PageFoot), from the one list of serverLinks: a further link is one more entry there. The account's
// menu has the help's entry too (Account.tsx). Tiles' frames and sites get nothing from here: they are
// their authors'.

import { useEffect, useSyncExternalStore } from 'react';
import type { SigninOptions } from '@tilee/hub/shared';
import { askSigninOptionsOnce, knownSigninOptions, subscribeSigninOptions } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { LanguageButton } from './LanguageSwitch.tsx';

/** One link of the foot. */
interface ServerLink {
  /** Stable: the test id is `foot-<id>`. */
  id: string;
  href: string;
  label: string;
  /**
   * Opened inside the page, so that the page's language stays: the help, which asks
   * nothing that needs a session and so cannot learn the account's language by itself. The operator's
   * texts open with a full load.
   */
  inPage?: true;
}

/** The help's address, opened inside the page (`linkTo`): from the foot, the account's menu and the sign-in pages' panel. */
export const HELP_PATH = '/help';

/** The links, in their order: the help, then what this server has, which is none while that is not known yet. */
function serverLinks(options: SigninOptions | null): ServerLink[] {
  const links: ServerLink[] = [{ id: 'help', href: HELP_PATH, label: t('Help'), inPage: true }];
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
 * on a page without a session the language switch. It is on every page, the board's included, since
 * the help's link is always there. A link opens its page with a full load, as a page of its own, but
 * the help's, which opens inside the page.
 */
export function PageFoot({ options, language = false }: { options?: SigninOptions | null; language?: boolean }) {
  const links = serverLinks(useServerOptions(options));
  return (
    <footer className="page-foot">
      {links.map((link) => (
        <a key={link.id} className="foot-link" href={link.href} onClick={link.inPage ? linkTo(link.href) : undefined} data-testid={`foot-${link.id}`}>
          {link.label}
        </a>
      ))}
      {language && <LanguageButton />}
    </footer>
  );
}
