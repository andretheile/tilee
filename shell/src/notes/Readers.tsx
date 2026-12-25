// Who else sees a page of the person's notes: said on the page itself (NotePage.tsx), note by note, and changed there.

import { t } from '../i18n/index.ts';
import type { NoteFactShown, NoteHead, NotePage, NoteReader } from '../server/index.ts';
import type { SetKey } from './pages.ts';
import { factsOf, inTurn, namesOf, readersText, seesFact, showTo, stopShowing, type ShownPage } from './readers.ts';

/** What a press here does: the page has the spinner, the error and what comes back. */
type Act = (work: () => Promise<NotePage>) => void;

interface PartProps {
  shown: ShownPage;
  set: SetKey;
  busy: boolean;
  act: Act;
  /** Opens the window, with one note chosen or none. */
  onShow: (place: number | null) => void;
}

/** Above the notes: who sees something of the page, and the way to show it. */
export function PageReaders({ shown, set, busy, act, onShow }: PartProps) {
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
        onShow={(people) => act(async () => inTurn(shown, people, (is, person) => showTo(set, is, person, [], { head: true })))}
        onStop={(people) => act(() => stopShowing(set, shown, people, null))}
      />
    </div>
  );
}

const headText = ({ title, about }: Pick<NoteHead, 'title' | 'about'>): string => [title, about].filter(Boolean).join('\n');

/** Below a note: who sees it, with one button to change that. Nothing where nobody sees anything of the page, which its head says. */
export function FactReaders({ fact, place, ...props }: PartProps & { fact: NoteFactShown; place: number }) {
  const { shown, set, busy, act, onShow } = props;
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
        onShow={(people) => act(() => inTurn(shown, people, (is, person) => showTo(set, is, person, [place], { head: false })))}
        // For one person the line below says the same.
        onStop={seen.length > 1 ? (people) => act(() => stopShowing(set, shown, people, fact.id)) : undefined}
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
              if (seen.length > 0) act(() => stopShowing(set, shown, seen.map((reader) => reader.handle), fact.id));
              else act(() => showTo(set, shown, others[0]!.handle, [place], { head: false }));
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
