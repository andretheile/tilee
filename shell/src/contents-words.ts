// What changed in a tile's contents, in the page's language: the facts the hub keeps
// (rules/data-changes.ts) as a few words, "added Milk and Eggs, removed Flour", under an answer that
// changed them and in the tile's history; and who changed them. The names are text somebody typed:
// they go into the page as text only.

import type { ChangedThings, ContentsWriter, DataChanges } from '@tilee/hub/shared';
import { joinAnd } from './components/Tile.tsx';
import { language, t } from './i18n/index.ts';

/** At most this many parts are said ("added …" is one); what is beyond them is "something else". */
const PARTS_MAX = 4;

/** "Milk and Eggs", "Milk, Eggs, Bread and 4 more", or "3 things" where none has a name. */
function things({ count, names }: ChangedThings): string {
  if (names.length === 0) return t('{n} thing|{n} things', { n: count });
  return count > names.length ? t('{names} and {n} more|{names} and {n} more', { names: names.join(', '), n: count - names.length }) : joinAnd(names);
}

/** What changed: "added Milk, removed Flour". */
export function changeWords(changes: DataChanges | null): string {
  const parts: string[] = [];
  for (const list of changes?.lists ?? []) {
    if (list.added) parts.push(t('added {things}', { things: things(list.added) }));
    if (list.removed) parts.push(t('removed {things}', { things: things(list.removed) }));
    if (list.ticked) parts.push(t('ticked off {things}', { things: things(list.ticked) }));
    if (list.unticked) parts.push(t('unticked {things}', { things: things(list.unticked) }));
    if (list.changed) parts.push(t('changed {things}', { things: things(list.changed) }));
  }
  if (parts.length === 0) return t('changed the contents');
  const more = changes?.other === true || parts.length > PARTS_MAX;
  return [...parts.slice(0, PARTS_MAX), ...(more ? [t('changed something else')] : [])].join(', ');
}

/** The same at the start of a line. German begins with the thing's name, which stays as it was typed. */
export function changeLine(changes: DataChanges | null): string {
  const words = changeWords(changes);
  return language() === 'en' ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

/** Who wrote a tile's contents, for its owner; '' when the hub does not know. */
export function writerWords({ kind, own, by }: ContentsWriter): string {
  const name = by?.name ?? null;
  switch (kind) {
    case 'person':
      return own ? t('you#changed it') : (name ?? t('somebody it is shared with'));
    case 'assistant':
      return own ? t('your assistant') : name === null ? t('the assistant of somebody it is shared with') : t('{name}’s assistant', { name });
    case 'app':
      return own ? t('an app of yours') : name === null ? t('an app of somebody it is shared with') : t('an app of {name}', { name });
    case 'routine':
      return t('a routine');
    case 'builder':
      return t('the builder');
    case 'script':
      return t('its script');
    case 'push':
      return t('its push address');
    case 'unknown':
      return '';
  }
}
