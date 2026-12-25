// "Show this page": to whom, which notes of it, and how that looks to them.
//
// - What somebody else wrote, and what seems to be about health, is not ticked before the person does it.
// - The words of a link belong to its note, and are read in the window with it: they are there for the
//   other person as soon as they see the page that it leads to.

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Facts } from '../components/Facts.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { initials } from '../components/people.ts';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { aboutHealth } from '../health-words.ts';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { place as placeFor } from '../parts/offers.ts';
import { HubError } from '../request.ts';
import type { AccountUser, NoteFactShown, NoteLinkShown, NotePage, NotePageShown, NoteReader } from '../server/index.ts';
import { loadNotePage, loadShownNotes } from './hub.ts';
import { LinkWords, LookedAt } from './LookedAt.tsx';
import type { SetKey } from './pages.ts';
import { factsOf, inForm, seesFact, showTo, stopShowing, type ShownPage } from './readers.ts';
import { useSurroundings } from './surroundings.ts';
import { sourceText } from './words.ts';

/** The field for one person, by name or handle: how people are found is a matter of sharing (page/notes.tsx). */
export const PersonToShow = placeFor<{ field: RefObject<HTMLInputElement | null>; known: readonly AccountUser[]; suggest: readonly AccountUser[]; action: string; onChoose: (handle: string) => void }>();

/** Ticked for somebody who sees nothing of the page yet: everything but what somebody else wrote, and what seems to be about health. */
const tickedFirst = (fact: NoteFactShown): boolean => !fact.other && !aboutHealth(fact.text) && !linksAlong(fact).some((link) => aboutHealth(link.why));

/** The links of a note to other pages of the same notes: what else it leads to, such as a tile, nobody gets. */
const linksAlong = (fact: NoteFactShown): NoteLinkShown[] => fact.links.filter((link) => link.page !== null);

interface ShowDialogProps {
  set: SetKey;
  shown: ShownPage;
  /** The note it was opened at, ticked besides what the person sees already. */
  place: number | null;
  onShown: (now: NotePage) => void;
  onClose: () => void;
}

/** Everybody the person knows, to choose from; null until that is there. */
function useKnownPeople(): AccountUser[] | null {
  const [known, setKnown] = useState<AccountUser[] | null>(null);
  useEffect(() => {
    let here = true;
    loadShownNotes().then(
      ({ shown: already, known: others }) => here && setKnown([...already.map(({ handle, name }) => ({ handle, name })), ...others]),
      // Nobody is suggested then; a handle is as good.
      () => here && setKnown([]),
    );
    return () => {
      here = false;
    };
  }, []);
  return known;
}

/** Whom the page is shown to, and which notes of it: chosen here, and saved with `save`. */
function useShowing({ set, shown: first, place, onShown, onClose }: ShowDialogProps, known: AccountUser[] | null) {
  const [shown, setShown] = useState(first);
  const [person, setPerson] = useState<AccountUser | null>(null);
  // By the hashes of their lines, so that a note that is another one meanwhile is not ticked unread.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { page, readers = [] } = shown;
  const facts = factsOf(page);
  const chosen = facts.flatMap((fact, index) => (ticked.has(fact.sha) ? [index] : []));

  const work = async () => {
    if (chosen.length === 0) return onShown(await stopShowing(set, shown, [person!.handle], null));
    const formed = await inForm(set, shown);
    // Should the next step fail, the notes ticked here are found again.
    if (formed !== shown) {
      setShown(formed);
      setTicked(new Set(chosen.map((index) => factsOf(formed.page)[index]!.sha)));
      onShown(formed);
    }
    onShown(await showTo(set, formed, person!.handle, chosen));
  };
  return {
    page,
    readers,
    facts,
    person,
    /** The person chosen sees something of the page already. */
    sees: readers.some((one) => one.handle === person?.handle),
    ticked,
    chosen,
    busy,
    error,
    tick: (fact: NoteFactShown) => setTicked((old) => new Set(old.has(fact.sha) ? [...old].filter((sha) => sha !== fact.sha) : [...old, fact.sha])),
    choose: (handle: string) => {
      const sees = readers.find((one) => one.handle === handle);
      const who = sees ?? known?.find((one) => one.handle === handle);
      setPerson({ handle, name: who?.name ?? `@${handle}` });
      setTicked(new Set(facts.filter((fact, index) => (sees ? seesFact(sees, fact) : place === null && tickedFirst(fact)) || index === place).map((fact) => fact.sha)));
      setError(null);
    },
    back: () => {
      setPerson(null);
      setError(null);
    },
    save: async () => {
      setBusy(true);
      setError(null);
      try {
        await work();
        onClose();
      } catch (failure) {
        setError(errorSentence(failure));
        // It is another one now: what is new on it stands here to be read, and is not ticked.
        if (failure instanceof HubError && failure.code === 'notes_changed') {
          const now = await loadNotePage(set, page.path).catch(() => null);
          if (now?.page) {
            setShown(now as ShownPage);
            onShown(now);
          }
        }
      } finally {
        setBusy(false);
      }
    },
  };
}

export function ShowDialog(props: ShowDialogProps) {
  const { onClose } = props;
  const modal = useModal(onClose);
  const titleId = useId();
  const field = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const known = useKnownPeople();
  const it = useShowing(props, known);
  const { page, readers, facts, person, chosen, busy, error } = it;
  const choose = (handle: string) => {
    it.choose(handle);
    window.requestAnimationFrame(() => heading.current?.focus());
  };
  const back = () => {
    it.back();
    window.requestAnimationFrame(() => field.current?.focus());
  };
  return (
    <dialog {...modal} className="dialog show-dialog" aria-labelledby={titleId} data-testid="show-notes">
      <div className="dialog-body">
        <Head id={titleId} title={t('Show “{title}”', { title: page.title })} lead={person ? undefined : t('To people one by one, and only to look. You choose the notes next.')} onClose={onClose} />
        {!person ? (
          <>
            {readers.length > 0 && <WhoSees titleId={`${titleId}-now`} readers={readers} facts={facts} onChoose={choose} />}
            {known === null ? <LoadingRows /> : <PersonToShow field={field} known={known} suggest={known.filter((one) => !readers.some(({ handle }) => handle === one.handle))} action={t('Next')} onChoose={choose} />}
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
                      <input type="checkbox" checked={it.ticked.has(fact.sha)} disabled={busy} onChange={() => it.tick(fact)} />
                      <span className="share-option-text">
                        <span className="knows-text" dir="auto">
                          {fact.text}
                        </span>
                        <TickNote fact={fact} />
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
            {chosen.length > 0 && <Preview titleId={`${titleId}-looks`} name={person.name} page={page} facts={chosen.map((index) => facts[index]!)} />}
            <Consequences name={person.name} />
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
            <button type="button" className="button button-primary" disabled={chosen.length === 0 && !it.sees} aria-busy={busy || undefined} onClick={() => !busy && void it.save()}>
              {busy && <SpinnerIcon size={12} />} {!it.sees ? t('Show {name}', { name: person.name }) : chosen.length > 0 ? t('Save') : t('Stop showing')}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** Who sees notes of the page already, each with the way to change that. */
function WhoSees({ titleId, readers, facts, onChoose }: { titleId: string; readers: readonly NoteReader[]; facts: readonly NoteFactShown[]; onChoose: (handle: string) => void }) {
  return (
    <section className="share-section" aria-labelledby={titleId}>
      <h3 className="share-heading" id={titleId}>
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
              <Facts className="member-handle" of={[`@${one.handle}`, t('{n} of {all} notes', { n: facts.filter((fact) => seesFact(one, fact)).length, all: facts.length })]} />
            </span>
            <button type="button" className="button button-small" aria-label={t('Choose what {name} sees', { name: one.name })} onClick={() => onChoose(one.handle)}>
              {t('Choose…')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How the notes that are ticked look to the person. */
function Preview({ titleId, name, page, facts }: { titleId: string; name: string; page: NotePageShown; facts: readonly NoteFactShown[] }) {
  return (
    <section className="share-section" aria-labelledby={titleId}>
      <h3 className="share-heading" id={titleId}>
        {t('This is how it looks to {name}', { name })}
      </h3>
      <div className="show-preview" data-testid="show-preview">
        <LookedAt
          page={page}
          facts={facts.map((fact) => {
            const links = linksAlong(fact);
            return {
              text: fact.text,
              date: fact.date,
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
      {facts.some((fact) => linksAlong(fact).length > 0) && <p className="field-hint">{t('A link and its words are there for {name} as soon as they see the page it leads to as well. Until then nothing tells of it.', { name })}</p>}
    </section>
  );
}

/** What showing means, before the person does it. */
const Consequences = ({ name }: { name: string }) => (
  <ul className="show-hints field-hint">
    <li>{t('The title and the first words of the page go along. Everything else on it stays yours, and so does what your assistant adds.')}</li>
    <li>{t('What you correct yourself is new for {name} at once. When your assistant changes something, you are asked first.', { name })}</li>
    <li>{t('{name} is asked once and can say no. The server keeps these words while you show them, so that they can be read while your AI sleeps.', { name })}</li>
    <li>{t('What {name} or an assistant of theirs writes down from it stays there when you stop.', { name })}</li>
  </ul>
);

/** What the person should know of a note before they show it. */
function TickNote({ fact }: { fact: NoteFactShown }) {
  const around = useSurroundings();
  const links = linksAlong(fact);
  const notes = [
    ...links.map(({ title, to, why }) => (why ? t('With a link to “{title}”: {why}', { title: title ?? to, why }) : t('With a link to “{title}”', { title: title ?? to }))),
    fact.other ? sourceText(fact, undefined, around) : null,
    fact.other ? t('Somebody else wrote this') : null,
    [fact.text, ...links.map((link) => link.why)].some(aboutHealth) ? t('This seems to be about health') : null,
  ].filter((note) => note !== null);
  return notes.length > 0 && <span className="share-option-meta">{notes.join('. ')}.</span>;
}
