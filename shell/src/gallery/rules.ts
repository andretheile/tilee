// What the hub, the builder and the page agree on about the gallery: the versions of the consents, the files of an entry,
// and the lines that go before a request.

import { WIDGET_NAME_PATTERN } from '../shared/index.ts';

/**
 * The consent text of the tile's Share dialog and its version, which the page sends
 * with an offer and the hub stores with the entry. A change of the text is a new version: an offer
 * made with an older one is refused (409 `consent_outdated`) and the dialog shows the new text.
 */
export const LIBRARY_CONSENT_VERSION = '1';

/**
 * The consent before a person's own entry is proposed to the product's gallery through this
 * server's account there, and its version: the licence, that the server's administrator looks at it
 * first, that it is proposed publicly, and that the person's handle is named with it. A change of the
 * text is a new version.
 */
export const GALLERY_PROPOSAL_CONSENT_VERSION = '6';

/** The most characters of a gallery's project's purpose, in each language (project.json `purpose`). */
export const GALLERY_PROJECT_PURPOSE_MAX = 300;

/** The product's own gallery, by its id and in GALLERIES. */
export const PRODUCT_GALLERY = 'product';

/**
 * A tile's instructions for the assistant, its playbook (`playbooks/<widget>.md` of a workspace), as a
 * file of a prepared copy, an entry and an idea. It travels with them on the way to the product's
 * gallery; no take and no update writes it.
 */
export const PLAYBOOK_FILE = 'playbook.md';

/** The scripts of an entry of this server: refresh.*, connect.* and job.*. */
export const ENTRY_SCRIPT_PATTERN = /^(?:refresh|connect|job)\.[a-z0-9]{1,8}$/;

/**
 * The lines the page puts before the user's original request after an offer card, as the
 * builder's manual (manual/library.md) quotes them. They are prompts, in English.
 */
export const LIBRARY_BUILD_NEW_LINE = 'Build something new: the user saw what the library has and wants a widget of its own. Do not search the library for this request.'; // i18n-ignore

/**
 * The taken widget by its name alone, never by its title or any other text of the entry,
 * which another account wrote. `widget` is the name the runner gave it (a widget name, never more).
 */
export function libraryStartFromLine(widget: string): string {
  const name = WIDGET_NAME_PATTERN.test(widget) ? widget : 'the-widget';
  return `Start from widgets/${name}/, which the user just took from the library: change that widget for this request instead of building a new one.`; // i18n-ignore
}
