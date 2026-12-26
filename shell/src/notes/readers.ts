// Who else sees something of a page of the person's notes, and how that is changed. The hub keeps who sees what and in which
// words (crates/sharing/src/notes); this only says it, and asks for a change in the person's name.
//
// - Somebody sees single notes and never "the page": what comes to it later stays the person's own.
// - The words somebody gets are those that stand here when the button is pressed. When an assistant
//   changed a note since, they still see the older words, and the page says so with both answers to it (Readers.tsx).
// - Nothing here runs without a press, and an assistant can only suggest it in words.

import { t } from '../i18n/index.ts';
import type { AccountUser, NoteFactShown, NotePage, NotePageShown, NotePart, NoteReader } from '../server/index.ts';
import { joinAnd } from '../tile/index.ts';
import { changeNotes, showNotes, unshowNotes } from './hub.ts';
import type { SetKey } from './pages.ts';

/** A page that is there, with who sees anything of it. */
export type ShownPage = NotePage & { page: NotePageShown };

export const factsOf = (page: { parts: readonly NotePart[] }): NoteFactShown[] => page.parts.flatMap((part) => ('fact' in part ? [part.fact] : []));
export const seesFact = (reader: NoteReader, fact: Pick<NoteFactShown, 'id'>): boolean => fact.id !== null && Object.hasOwn(reader.facts, fact.id);

/** People by their names; two of one name with their handles, as everyone chooses their own name. */
export function namesOf(people: readonly AccountUser[], among: readonly AccountUser[] = people): string {
  return joinAnd(people.map((one) => (among.some((other) => other.handle !== one.handle && other.name === one.name) ? `${one.name} (@${one.handle})` : one.name)));
}

/** "Nora sees 2 of 4 notes on this page." */
export function readersText({ page, readers = [] }: ShownPage): string {
  if (readers.length === 0) return t('Only you see this page.');
  if (readers.length > 1) return t('{names} see notes on this page.', { names: namesOf(readers) });
  const facts = factsOf(page);
  return t('{name} sees {n} of {all} notes on this page.', { name: readers[0]!.name, n: facts.filter((fact) => seesFact(readers[0]!, fact)).length, all: facts.length });
}

/** Said beside a field before the person saves in it: who gets the new words at once. */
export function savedText({ page, readers = [] }: ShownPage, fact: NoteFactShown | null): string | null {
  const seen = fact ? readers.filter((reader) => seesFact(reader, fact)) : readers;
  if (seen.length === 0) return null;
  const [one, names] = [seen.length === 1, { names: namesOf(seen) }];
  if (fact) return one ? t('{names} sees this note, and gets your new words as soon as you save.', names) : t('{names} see this note, and get your new words as soon as you save.', names);
  return one
    ? t('{names} sees notes on this page, and gets what you change in them as soon as you save. What you add stays yours.', names)
    : t('{names} see notes on this page, and get what you change in them as soon as you save. What you add stays yours.', names);
}

/** The page with a lasting id for itself and for every note: only what has one can be shown. No word of it changes by that. */
export async function inForm(set: SetKey, shown: ShownPage): Promise<ShownPage> {
  const { page } = shown;
  if (page.id !== null && factsOf(page).every((fact) => fact.id !== null)) return shown;
  return (await changeNotes(set, { do: 'ids', path: page.path, sha: page.sha })) as ShownPage;
}

/** Shows somebody notes of the page, by their places on it. */
export async function showTo(set: SetKey, shown: ShownPage, person: string, places: readonly number[], beside?: { head: boolean }): Promise<NotePage> {
  const now = await inForm(set, shown);
  const facts = factsOf(now.page);
  return showNotes(set, now, { person, facts: places.map((place) => facts[place]!.id!), ...(beside && { beside }) });
}

/** The page as it is once somebody sees a note no more, or null for all of it: until it is read again. */
function without({ readers = [], ...shown }: ShownPage, people: readonly string[], entry: string | null): NotePage {
  const left = readers.flatMap((reader) => {
    if (!people.includes(reader.handle)) return [reader];
    const facts = Object.fromEntries(Object.entries(reader.facts).filter(([id]) => entry !== null && id !== entry));
    return Object.keys(facts).length > 0 ? [{ ...reader, facts }] : [];
  });
  return { ...shown, readers: left };
}

/** These people see a note of the page no more, or with null none of it. */
export async function stopShowing(set: SetKey, shown: ShownPage, people: readonly string[], entry: string | null): Promise<NotePage> {
  for (const person of people) await unshowNotes(person, entry ?? shown.page.id, set);
  return without(shown, people, entry);
}

/** `work` for several people, one after the other, each with the page as it is then. */
export async function inTurn(shown: ShownPage, people: readonly string[], work: (shown: ShownPage, person: string) => Promise<NotePage>): Promise<NotePage> {
  let is: NotePage = shown;
  for (const person of people) if (is.page) is = await work(is as ShownPage, person);
  return is;
}
