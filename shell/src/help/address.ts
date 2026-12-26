// Which page of the help an address shows.

import { HELP_PARTS, type HelpPartId } from '../i18n/help/parts.ts';

const isHelpPart = (id: string): id is HelpPartId => (HELP_PARTS as readonly string[]).includes(id);

const HELP_ADDRESS = /^(\/(?:help|hilfe))(?:\/([^/]+))?\/?$/;

/**
 * What an address of the help shows: the page of one part, or the short help (`part` null), which an
 * address below it that names no part shows too. `base` is `/help` or `/hilfe`, which the help's own
 * links keep. Null for an address that is not the help's.
 */
export function helpAddress(pathname: string): { base: string; part: HelpPartId | null } | null {
  const found = HELP_ADDRESS.exec(pathname);
  if (!found) return null;
  const part = found[2] ?? '';
  return { base: found[1]!, part: isHelpPart(part) ? part : null };
}
