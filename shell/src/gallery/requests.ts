// What the page asks the builder for, as a message of the person's. A tile is named by its name alone, as in everything
// the page writes for a builder.

import { t } from '../i18n/index.ts';

/** To make the copy of a tile for others. */
export function prepareRequest(name: string): string {
  return t('Prepare my tile widgets/{name}/ for the gallery.', { name });
}

/** To make one tile of the person's, which they changed, and its newer version. The workspace has written what is open. */
export function combineRequest(name: string): string {
  return t('Combine my changes to widgets/{name}/ with its newer version: updates/{name}/open.md says how.', { name });
}

/** To change a copy that cannot be offered as it is. */
export function fixRequest(name: string): string {
  return t('Change the gallery copy offers/{name}/ so that it can be offered: its check lists what is wrong with it.', { name });
}

/** To change a copy whose page loads scripts without an exact version or their hash. manual/library.md says how. */
export function pinRequest(name: string): string {
  return t('Change the gallery copy offers/{name}/ so that it can be shared with everyone: give every script it loads from a CDN an exact version, and integrity with crossorigin="anonymous" (manual/library.md says how).', { name });
}

/** Whether a fault of a contribution is one the builder can fix by pinning and hashing what the page loads. */
export function isPinFault(problem: { messageSaid?: { code: string } | null }): boolean {
  const code = problem.messageSaid?.code ?? '';
  return code === 'gallery.problem.page.unpinned' || code === 'gallery.problem.page.unhashed' || code === 'gallery.problem.page.imports';
}
