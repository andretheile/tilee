// What search engines may show of the hub itself: the page a visitor arrives on, the gallery and the help.
// Only with SEARCH_ENGINES=on, only where anyone may register, and only as somebody without a session gets
// them. Everything else stays out (static.ts): boards, public links, the operator's texts, one-time links.
// A person's page is its owner's own choice and has nothing to do with this.

import type { HubConfig } from './config.ts';
import { escapeHtml } from './http.ts';

/**
 * The help's parts, each at `/help/<part>`. An address below the help that names none of them shows the
 * short help and is not to be found. The page has the list (shell/src/help.ts); help.test.ts holds this one to it.
 */
export const HELP_PAGES: readonly string[] = [
  'tiles', 'gallery', 'arranging', 'folders', 'look', 'wall', 'chats', 'now', 'notices', 'agent', 'own-computer',
  'sharing', 'who-reads-what', 'account', 'keyboard', 'more-help',
];

/** One of the hub's own pages, as a search engine or a link's preview shows it. */
export interface FindablePage {
  /** Its one address, without the hub's: `/hilfe` is the help too, and `/gallery/` the gallery. */
  address: string;
  title: string;
  /** Null where the page's own text says it better. */
  description: string | null;
}

/** The page at `pathname`, if search engines may show it to somebody without a session; else null. */
export function findablePage(config: HubConfig, pathname: string): FindablePage | null {
  if (!config.searchEngines || config.registration !== 'open') return null;
  const app = config.appName;
  const address = pathname.replace(/^\/hilfe(?=\/|$)/, '/help').replace(/(.)\/$/, '$1');
  if (address === '/') {
    return {
      address,
      title: `${app} · Small apps for you and the people around you, built by your own AI`,
      description: 'A board of small apps, such as a shopping list, a chore plan or a budget. Your own AI builds them, and the people you share them with need none.',
    };
  }
  if (address === '/gallery') {
    return {
      address,
      title: `Gallery · ${app}`,
      description: 'Small apps to try without an account: shopping list, chores, budget, calendar, birthdays, shared costs and more. Each one shows made-up data.',
    };
  }
  if (address === '/help') {
    return { address, title: `Help · ${app}`, description: `How ${app} works: tiles and the gallery, your day and the chats, sharing with others, and your account.` };
  }
  const part = /^\/help\/([^/]+)$/.exec(address)?.[1];
  return part && HELP_PAGES.includes(part) ? { address, title: `Help · ${app}`, description: null } : null;
}

const ROBOTS_META = /<meta name="robots" content="[^"]*"\s*\/?>/;

/** The page's document with leave to be found. */
export function withLeave(html: string): string {
  return html.replace(ROBOTS_META, '<meta name="robots" content="all" />');
}

/**
 * The document of one of the hub's own pages: its title and description, its one address, what a link to it
 * shows in a chat, and a few words for whoever reads it without running the page's code.
 */
export function withFindablePage(html: string, page: FindablePage, config: HubConfig): string {
  const title = escapeHtml(page.title);
  const at = (address: string) => escapeHtml(`${config.publicOrigin}${address}`);
  const description = page.description === null ? null : escapeHtml(page.description);
  const head = [
    `<link rel="canonical" href="${at(page.address)}" />`,
    ...(description === null ? [] : [`<meta name="description" content="${description}" />`, `<meta property="og:description" content="${description}" />`]),
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${escapeHtml(config.appName)}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:url" content="${at(page.address)}" />`,
    `<meta property="og:image" content="${at('/icon-512.png')}" />`,
    '<meta name="twitter:card" content="summary" />',
  ];
  const words = `<noscript><h1>${title}</h1>${description === null ? '' : `<p>${description}</p>`}<p><a href="/gallery">Gallery</a> · <a href="/help">Help</a></p></noscript>`;
  // Functions, because a name with "$&" in it is no pattern of a replacement.
  return withLeave(html)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>\n    ${head.join('\n    ')}`)
    .replace(/<body>/, () => `<body>\n    ${words}`);
}
