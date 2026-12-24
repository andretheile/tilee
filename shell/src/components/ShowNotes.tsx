// Who else sees a page of the person's notes: said on the page itself, note by note, and changed there
// (Knows.tsx has the page). The hub keeps who sees what and in which words (hub/src/entry-shares.ts);
// this only says it, and asks for a change in the person's name.
//
// - Somebody sees single notes and never "the page": what comes to it later stays the person's own.
// - The words somebody gets are those that stand here when the button is pressed. When an assistant
//   changed a note since, they still see the older words, and the page says so with both answers to it.
// - What somebody else wrote, and what seems to be about health, is not ticked before the person does it.
// - The words of a link belong to its note, and are read in the window with it: they are there for the
//   other person as soon as they see the page that it leads to.
// - Nothing here runs without a press, and an assistant can only suggest it in words.

import { useEffect, useId, useRef, useState } from 'react';
import type { AccountUser, NoteFactShown, NoteLinkShown, NotePageResponse, NotePageShown, NoteReader, ShownHead } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { aboutHealth } from '../health-words.ts';
import { t } from '../i18n/index.ts';
import { joinAnd } from '../tile-names.ts';
import { Head, useModal } from './FolderDialogs.tsx';
import { SpinnerIcon } from './icons.tsx';
import { dayText, Loading, pageKind, sourceText, type SetKey } from './NoteParts.tsx';
import { initials } from './people.ts';
import { PersonField } from './SharePerson.tsx';

/** A page that is there, with who sees anything of it. */
export type ShownPage = NotePageResponse & { page: NotePageShown };

export const factsOf = (page: Pick<NotePageShown, 'parts'>): NoteFactShown[] => page.parts.flatMap((part) => ('fact' in part ? [part.fact] : []));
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

// --- the changes ------------------------------------------------------------------------------------

/** The page with a lasting id for itself and for every note: only what has one can be shown. No word of it changes by that. */
async function inForm(client: BoardClient, set: SetKey, shown: ShownPage): Promise<ShownPage> {
  const { page } = shown;
  if (page.id !== null && factsOf(page).every((fact) => fact.id !== null)) return shown;
  return (await client.changeNotes(set, { do: 'ids', path: page.path, sha: page.sha })) as ShownPage;
}

/** Shows somebody notes of the page, by their places on it. */
async function showTo(client: BoardClient, set: SetKey, shown: ShownPage, person: string, places: readonly number[], beside?: { head: boolean }): Promise<NotePageResponse> {
  const now = await inForm(client, set, shown);
  const facts = factsOf(now.page);
  return client.showNotes(set, now, { person, facts: places.map((place) => facts[place]!.id!), ...(beside && { beside }) });
}

/** The page as it is once somebody sees a note no more, or null for all of it: until it is read again. */
function without({ readers = [], ...shown }: ShownPage, people: readonly string[], entry: string | null): NotePageResponse {
  const left = readers.flatMap((reader) => {
    if (!people.includes(reader.handle)) return [reader];
    const facts = Object.fromEntries(Object.entries(reader.facts).filter(([id]) => entry !== null && id !== entry));
    return Object.keys(facts).length > 0 ? [{ ...reader, facts }] : [];
  });
  return { ...shown, readers: left };
}

/** These people see a note of the page no more, or with null none of it. */
async function stopShowing(client: BoardClient, set: SetKey, shown: ShownPage, people: readonly string[], entry: string | null): Promise<NotePageResponse> {
  for (const person of people) await client.unshowNotes(person, entry ?? shown.page.id, set);
  return without(shown, people, entry);
}

// --- on the page ------------------------------------------------------------------------------------

/** What a press here does: the page has the spinner, the error and what comes back. */
type Act = (work: () => Promise<NotePageResponse>) => void;

interface PartProps {
  shown: ShownPage;
  set: SetKey;
  client: BoardClient;
  busy: boolean;
  act: Act;
  /** Opens the window, with one note chosen or none. */
  onShow: (place: number | null) => void;
}

/** Above the notes: who sees something of the page, and the way to show it. */
export function PageReaders({ shown, set, client, busy, act, onShow }: PartProps) {
  const { page, readers = [] } = shown;
  const old = readers.flatMap((reader) => (reader.head ? [{ reader, words: headText(reader.head) }] : []));
  return (
    <div className="note-readers" data-testid="note-readers">
      <p className="field-hint">{readersText(shown)}</p>
      {factsOf(page).length > 0 && (
        <button type="button" className="button button-small" disabled={busy} onClick={() => onShow(null)}>
          {t('Show this page…')}
        </button>
      )}
      <OlderWords
        old={old}
        now={headText(page)}
        busy={busy}
        onShow={(people) => act(async () => inTurn(shown, people, (is, person) => showTo(client, set, is, person, [], { head: true })))}
        onStop={(people) => act(() => stopShowing(client, set, shown, people, null))}
      />
    </div>
  );
}

const headText = ({ title, about }: Pick<ShownHead, 'title' | 'about'>): string => [title, about].filter(Boolean).join('\n');

/** The same for several people, one after the other, each with the page as it is then. */
async function inTurn(shown: ShownPage, people: readonly string[], work: (shown: ShownPage, person: string) => Promise<NotePageResponse>): Promise<NotePageResponse> {
  let is: NotePageResponse = shown;
  for (const person of people) if (is.page) is = await work(is as ShownPage, person);
  return is;
}

/** Below a note: who sees it, with one button to change that. Nothing where nobody sees anything of the page, which its head says. */
export function FactReaders({ fact, place, ...props }: PartProps & { fact: NoteFactShown; place: number }) {
  const { shown, set, client, busy, act, onShow } = props;
  const { readers = [] } = shown;
  if (readers.length === 0) return null;
  const seen = readers.filter((reader) => seesFact(reader, fact));
  const others = readers.filter((reader) => !seen.includes(reader));
  const old = seen.flatMap((reader) => {
    const words = reader.facts[fact.id!];
    return words === null || words === undefined ? [] : [{ reader, words }];
  });
  const about = { title: fact.text };
  return (
    <>
      <OlderWords
        old={old}
        now={fact.text}
        busy={busy}
        onShow={(people) => act(() => inTurn(shown, people, (is, person) => showTo(client, set, is, person, [place], { head: false })))}
        // For one person the line below says the same.
        onStop={seen.length > 1 ? (people) => act(() => stopShowing(client, set, shown, people, fact.id)) : undefined}
      />
      <p className="note-reader" data-testid="note-reader" data-seen={seen.length > 0 ? '' : undefined}>
        <span>{seen.length > 0 ? t('You and {names}', { names: namesOf(seen, readers) }) : t('Only you')}</span>
        {/* One button in one place, so that the focus stays on it when it says the other thing. */}
        {(seen.length > 0 || others.length === 1) && (
          <button
            type="button"
            className="knows-source"
            aria-disabled={busy || undefined}
            aria-label={seen.length > 0 ? t('Stop showing: {title}', about) : t('Show {name}: {title}', { name: namesOf(others, readers), ...about })}
            onClick={() => {
              if (busy) return;
              if (seen.length > 0) act(() => stopShowing(client, set, shown, seen.map((reader) => reader.handle), fact.id));
              else act(() => showTo(client, set, shown, others[0]!.handle, [place], { head: false }));
            }}
          >
            {seen.length > 0 ? t('Stop showing') : t('Show {name}', { name: namesOf(others, readers) })}
          </button>
        )}
        {readers.length > 1 && others.length > 0 && (
          <button type="button" className="knows-source" disabled={busy} aria-label={t('Show: {title}', about)} onClick={() => onShow(place)}>
            {t('Show…')}
          </button>
        )}
      </p>
    </>
  );
}

/** The words somebody still sees, where the note or the page has others by now: the person decides whether they get the new ones. */
function OlderWords({ old, now, busy, onShow, onStop }: { old: readonly { reader: NoteReader; words: string }[]; now: string; busy: boolean; onShow: (people: string[]) => void; onStop?: (people: string[]) => void }) {
  const kinds = [...new Set(old.map(({ words }) => words))];
  return kinds.map((words) => {
    const people = old.filter((one) => one.words === words).map(({ reader }) => reader);
    const [ids, one, names] = [people.map(({ handle: id }) => id), people.length === 1, { names: namesOf(people, old.map(({ reader }) => reader)) }];
    return (
      <div key={words} className="knows-now knows-tile-says" data-testid="older-words" role="group" aria-label={one ? t('{names} still sees what stood here before', names) : t('{names} still see what stood here before', names)}>
        <p className="field-hint">
          {words === now
            ? one
              ? t('{names} still sees this as it was before, with other links or another day.', names)
              : t('{names} still see this as it was before, with other links or another day.', names)
            : one
              ? t('This is another one now. {names} still sees:', names)
              : t('This is another one now. {names} still see:', names)}
        </p>
        {words !== now && (
          <p className="knows-text" dir="auto">
            {words}
          </p>
        )}
        <span className="knows-done-actions">
          <button type="button" className="button button-small" disabled={busy} onClick={() => onShow(ids)}>
            {words === now ? t('Show {names} how it is now', names) : t('Show {names} the new words', names)}
          </button>
          {onStop && (
            <button type="button" className="button button-small" disabled={busy} onClick={() => onStop(ids)}>
              {t('Stop showing')}
            </button>
          )}
        </span>
      </div>
    );
  });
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

// --- the window -------------------------------------------------------------------------------------

/** Ticked for somebody who sees nothing of the page yet: everything but what somebody else wrote, and what seems to be about health. */
const tickedFirst = (fact: NoteFactShown): boolean => !fact.other && !aboutHealth(fact.text) && !linksAlong(fact).some((link) => aboutHealth(link.why));

/** The links of a note to other pages of the same notes: what else it leads to, such as a tile, nobody gets. */
const linksAlong = (fact: NoteFactShown): NoteLinkShown[] => fact.links.filter((link) => link.page !== null);

/**
 * "Show this page": to whom, which notes of it, and how that looks to them. `place` is the note it was
 * opened at, ticked besides what the person sees already.
 */
export function ShowDialog({ client, state, set, shown: first, place, onShown, onClose }: { client: BoardClient; state: ClientState; set: SetKey; shown: ShownPage; place: number | null; onShown: (now: NotePageResponse) => void; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const field = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [shown, setShown] = useState(first);
  const [known, setKnown] = useState<AccountUser[] | null>(null);
  const [person, setPerson] = useState<AccountUser | null>(null);
  // By the hashes of their lines, so that a note that is another one meanwhile is not ticked unread.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    client.loadShownNotes().then(
      ({ shown: already, known: others }) => here && setKnown([...already.map(({ handle, name }) => ({ handle, name })), ...others]),
      // Nobody is suggested then; a handle is as good.
      () => here && setKnown([]),
    );
    return () => {
      here = false;
    };
  }, [client]);
  const { page, readers = [] } = shown;
  const facts = factsOf(page);
  const reader = readers.find((one) => one.handle === person?.handle);
  const chosen = facts.flatMap((fact, index) => (ticked.has(fact.sha) ? [index] : []));

  const choose = (handle: string) => {
    const sees = readers.find((one) => one.handle === handle);
    const who = sees ?? known?.find((one) => one.handle === handle);
    setPerson({ handle: handle, name: who?.name ?? `@${handle}` });
    setTicked(new Set(facts.filter((fact, index) => (sees ? seesFact(sees, fact) : place === null && tickedFirst(fact)) || index === place).map((fact) => fact.sha)));
    setError(null);
    window.requestAnimationFrame(() => heading.current?.focus());
  };
  const back = () => {
    setPerson(null);
    setError(null);
    window.requestAnimationFrame(() => field.current?.focus());
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (chosen.length === 0) onShown(await stopShowing(client, set, shown, [person!.handle], null));
      else {
        const formed = await inForm(client, set, shown);
        // Should the next step fail, the notes ticked here are found again.
        if (formed !== shown) {
          setShown(formed);
          setTicked(new Set(chosen.map((index) => factsOf(formed.page)[index]!.sha)));
          onShown(formed);
        }
        onShown(await showTo(client, set, formed, person!.handle, chosen));
      }
      onClose();
    } catch (failure) {
      setError(errorSentence(failure));
      // It is another one now: what is new on it stands here to be read, and is not ticked.
      if (failure instanceof HubError && failure.code === 'notes_changed') {
        const now = await client.loadNotePage(set, page.path).catch(() => null);
        if (now?.page) {
          setShown(now as ShownPage);
          onShown(now);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog {...modal} className="dialog show-dialog" aria-labelledby={titleId} data-testid="show-notes">
      <div className="dialog-body">
        <Head id={titleId} title={t('Show “{title}”', { title: page.title })} lead={person ? undefined : t('To people one by one, and only to look. You choose the notes next.')} onClose={onClose} />
        {!person ? (
          <>
            {readers.length > 0 && (
              <section className="share-section" aria-labelledby={`${titleId}-now`}>
                <h3 className="share-heading" id={`${titleId}-now`}>
                  {t('Who sees notes on this page')}
                </h3>
                <ul className="share-options share-persons">
                  {readers.map((one) => (
                    <li key={one.handle} className="share-row share-person-row" data-handle={one.handle}>
                      <span className="avatar avatar-sm" aria-hidden="true">
                        {initials(one.name)}
                      </span>
                      <span className="member-names">
                        <span className="member-name">{one.name}</span>
                        <span className="member-handle">
                          @{one.handle} · {t('{n} of {all} notes', { n: facts.filter((fact) => seesFact(one, fact)).length, all: facts.length })}
                        </span>
                      </span>
                      <button type="button" className="button button-small" aria-label={t('Choose what {name} sees', { name: one.name })} onClick={() => choose(one.handle)}>
                        {t('Choose…')}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {known === null ? <Loading /> : <PersonField field={field} known={known} suggest={known.filter((one) => !readers.some(({ handle: id }) => id === one.handle))} serverName={state.server} disabled={false} action={t('Next')} only="view" onShare={async (handle) => choose(handle)} />}
          </>
        ) : (
          <>
            <section className="share-section" aria-labelledby={`${titleId}-notes`}>
              <div className="show-who">
                <h3 id={`${titleId}-notes`} ref={heading} tabIndex={-1} dir="auto">
                  {t('What {name} sees', { name: person.name })}
                </h3>
                <span className="member-handle">@{person.handle}</span>
                <button type="button" className="button button-small" disabled={busy} onClick={back}>
                  {t('Somebody else')}
                </button>
              </div>
              <ul className="share-options show-ticks">
                {facts.map((fact, index) => (
                  <li key={`${index}\n${fact.sha}`}>
                    <label className="share-option">
                      <input type="checkbox" checked={ticked.has(fact.sha)} disabled={busy} onChange={() => setTicked((old) => new Set(old.has(fact.sha) ? [...old].filter((sha) => sha !== fact.sha) : [...old, fact.sha]))} />
                      <span className="share-option-text">
                        <span className="knows-text" dir="auto">
                          {fact.text}
                        </span>
                        <TickNote fact={fact} state={state} />
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
            {chosen.length > 0 && (
              <section className="share-section" aria-labelledby={`${titleId}-looks`}>
                <h3 className="share-heading" id={`${titleId}-looks`}>
                  {t('This is how it looks to {name}', { name: person.name })}
                </h3>
                <div className="show-preview" data-testid="show-preview">
                  <LookedAt
                    page={page}
                    facts={chosen.map((index) => {
                      const { text, date } = facts[index]!;
                      const links = linksAlong(facts[index]!);
                      return {
                        text,
                        date,
                        links: links.length > 0 && (
                          <span className="knows-links">
                            {links.map((link, at) => (
                              <span key={at} className="knows-link">
                                <LinkWords link={link} title={link.title ?? link.to} />
                              </span>
                            ))}
                          </span>
                        ),
                      };
                    })}
                    level="h4"
                  />
                </div>
                {chosen.some((index) => linksAlong(facts[index]!).length > 0) && <p className="field-hint">{t('A link and its words are there for {name} as soon as they see the page it leads to as well. Until then nothing tells of it.', { name: person.name })}</p>}
              </section>
            )}
            <ul className="show-hints field-hint">
              <li>{t('The title and the first words of the page go along. Everything else on it stays yours, and so does what your assistant adds.')}</li>
              <li>{t('What you correct yourself is new for {name} at once. When your assistant changes something, you are asked first.', { name: person.name })}</li>
              <li>{t('{name} is asked once and can say no. The server keeps these words while you show them, so that they can be read while your workspace sleeps.', { name: person.name })}</li>
              <li>{t('What {name} or an assistant of theirs writes down from it stays there when you stop.', { name: person.name })}</li>
            </ul>
          </>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Cancel')}
          </button>
          {person && (
            <button type="button" className="button button-primary" disabled={chosen.length === 0 && !reader} aria-busy={busy || undefined} onClick={() => !busy && void save()}>
              {busy && <SpinnerIcon size={12} />} {!reader ? t('Show {name}', { name: person.name }) : chosen.length > 0 ? t('Save') : t('Stop showing')}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** What the person should know of a note before they show it. */
function TickNote({ fact, state }: { fact: NoteFactShown; state: ClientState }) {
  const source = fact.other ? sourceText(fact, undefined, state) : null;
  const links = linksAlong(fact);
  const notes = [
    ...links.map(({ title, to, why }) => (why ? t('With a link to “{title}”: {why}', { title: title ?? to, why }) : t('With a link to “{title}”', { title: title ?? to }))),
    source,
    fact.other ? t('Somebody else wrote this') : null,
    [fact.text, ...links.map((link) => link.why)].some(aboutHealth) ? t('This seems to be about health') : null,
  ].filter((note) => note !== null);
  return notes.length > 0 && <span className="share-option-meta">{notes.join('. ')}.</span>;
}

/** What a link to another page says: the page's title, and why the note leads there. */
export function LinkWords({ link, title }: { link: { why: string; needs: boolean }; title: string }) {
  return (
    <>
      <bdi>{link.needs ? t('Depends on {title}', { title }) : title}</bdi>
      {link.why && <bdi className="knows-link-why">{link.why}</bdi>}
    </>
  );
}

/** A page as somebody else sees it: its title, its first words, and the notes with their days. The same for the preview here and for the person who looks. */
export function LookedAt({ page, facts, level: Title }: { page: ShownHead; facts: readonly { text: string; date: string | null; links?: React.ReactNode }[]; level: 'h3' | 'h4' }) {
  return (
    <>
      <div className="knows-page-head">
        <Title dir="auto" tabIndex={-1}>
          {page.title}
        </Title>
        <p className="knows-entry-meta">{pageKind(page.kind)}</p>
      </div>
      {page.about && (
        <p className="knows-text" dir="auto">
          {page.about}
        </p>
      )}
      <ul className="knows-facts">
        {facts.map((fact, index) => (
          <li key={index} className="knows-fact" data-testid="looked-at">
            <p className="knows-text" dir="auto">
              {fact.text}
            </p>
            {fact.links}
            {fact.date && <p className="knows-entry-meta">{dayText(fact.date)}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}
