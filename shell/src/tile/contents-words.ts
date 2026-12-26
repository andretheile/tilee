// What changed in a tile's contents, in the page's language: the facts the hub keeps
// (DataChanges) as a few words, "added Milk and Eggs, removed Flour", under an answer that
// changed them and in the tile's history; and who changed them. The names are text somebody typed:
// they go into the page as text only.
//
// What the assistant proposes (Proposed.tsx) is told whole, as the person says yes to it: every kind of
// change with its count, "adds 2, changes 1", then the names of each kind, and in words whatever these
// facts have no word for.

import type { DataChanges } from '../server/index.ts';
import type { ChangedThings, ContentsWriter } from '../shared/index.ts';
import { language, t } from '../i18n/index.ts';
import { joinAnd } from './names.ts';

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

type ChangeKind = 'added' | 'changed' | 'removed' | 'ticked' | 'unticked';
const KINDS: readonly ChangeKind[] = ['added', 'changed', 'removed', 'ticked', 'unticked'];

/** All of one kind, over every list. */
function allOf(changes: DataChanges, kind: ChangeKind): ChangedThings | null {
  const each = changes.lists.flatMap((list) => list[kind] ?? []);
  return each.length > 0 ? { count: each.reduce((sum, one) => sum + one.count, 0), names: each.flatMap((one) => one.names) } : null;
}

function countWords(kind: ChangeKind, n: number): string {
  switch (kind) {
    case 'added':
      return t('adds {n}', { n });
    case 'changed':
      return t('changes {n}', { n });
    case 'removed':
      return t('removes {n}', { n });
    case 'ticked':
      return t('ticks off {n}', { n });
    case 'unticked':
      return t('unticks {n}', { n });
  }
}

/** Whether the facts say everything that a proposed change does. */
export function toldWhole(changes: DataChanges | null): boolean {
  return changes !== null && !changes.other;
}

/** What a proposed change would do, counted: "adds 2, changes 1"; never without what the facts have no word for. */
export function proposedWords(changes: DataChanges | null): string {
  const parts = KINDS.flatMap((kind) => {
    const all = changes && allOf(changes, kind);
    return all ? [countWords(kind, all.count)] : [];
  });
  if (parts.length === 0) return t('changes its contents');
  return [...parts, ...(toldWhole(changes) ? [] : [t('changes something else')])].join(', ');
}

/** The things of a proposed change by kind, for the lines under it. */
export function proposedThings(changes: DataChanges | null): { kind: ChangeKind; label: string; things: string }[] {
  if (!changes) return [];
  const labels: Record<ChangeKind, () => string> = { added: () => t('New'), changed: () => t('Changed'), removed: () => t('Removed'), ticked: () => t('Ticked off'), unticked: () => t('Unticked') };
  return KINDS.flatMap((kind) => {
    const all = allOf(changes, kind);
    return all ? [{ kind, label: labels[kind](), things: things(all) }] : [];
  });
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
