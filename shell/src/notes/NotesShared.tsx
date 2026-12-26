// Notes among what is shared, on the page "Shared with me": what others show the person, what they ask to show, from whom the
// person wants none, and what the person shows. That page needs no workspace, so whoever has none sees what is shown to them
// all the same.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { initials } from '../components/people.ts';
import { t } from '../i18n/index.ts';
import type { AccountUser, NotesFromOthers, ShownToPerson } from '../server/index.ts';
import { useOthersNotes } from './from-others.ts';
import { loadShownNotes, unshowNotes, useShownStamp } from './hub.ts';
import { NoNotesDialog, NotesOfDialog } from './NotesOfDialog.tsx';
import { TheirPages } from './TheirPages.tsx';
import { pageKind } from './words.ts';

/** Nothing where there is none of it. */
export function NotesShared() {
  const { now, answer } = useOthersNotes();
  const [mine, setMine] = useState<ShownToPerson[]>([]);
  const [open, setOpen] = useState<{ owner: string; page: string | null } | null>(null);
  const [no, setNo] = useState<AccountUser | null>(null);
  const { busy, error, run } = useAction();
  const stamp = useShownStamp();
  useEffect(() => {
    let here = true;
    loadShownNotes().then(
      ({ shown }) => here && setMine(shown),
      () => {},
    );
    return () => {
      here = false;
    };
  }, [stamp]);
  const look = async (owner: string) => {
    if (await run(() => answer(owner, 'look'), owner)) setOpen({ owner, page: null });
  };
  const stop = (person: string, entry: string | null) =>
    void run(async () => {
      await unshowNotes(person, entry);
      setMine((await loadShownNotes()).shown);
    }, `${person}\n${entry ?? ''}`);
  return (
    <>
      {now && now.offers.length + now.from.length + now.never.length > 0 && (
        <ShownToMe now={now} busy={busy !== null} onLook={(owner) => void look(owner)} onNo={setNo} onOpen={(owner, page) => setOpen({ owner, page })} onAllow={(owner) => void run(() => answer(owner, 'again'), owner)} />
      )}
      {mine.length > 0 && <ShownByMe mine={mine} busy={busy !== null} onStop={stop} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {open && <NotesOfDialog owner={open.owner} page={open.page} onClose={() => setOpen(null)} />}
      {no && <NoNotesDialog owner={no} onClose={() => setNo(null)} />}
    </>
  );
}

function Person({ who, children }: { who: AccountUser; children?: ReactNode }) {
  return (
    <header className="owner-head">
      <span className="avatar" aria-hidden="true">
        {initials(who.name)}
      </span>
      <div className="owner-names">
        <h3 className="owner-name">{who.name}</h3>
        <p className="owner-handle">@{who.handle}</p>
      </div>
      {children}
    </header>
  );
}

function ShownToMe({ now: { offers, from, never }, busy, onLook, onNo, onOpen, onAllow }: { now: NotesFromOthers; busy: boolean; onLook: (owner: string) => void; onNo: (owner: AccountUser) => void; onOpen: (owner: string, page: string) => void; onAllow: (owner: string) => void }) {
  const headingId = useId();
  return (
    <section className="sub-section notes-shared" aria-labelledby={headingId} data-testid="notes-shown-me">
      <WithHint about={t('Notes others show you')} hint={(offers.length > 0 || from.length > 0) && t('Pages of what their assistant knows, as far as they show you them. Only to look.')}>
        <h2 className="sub-heading" id={headingId}>
          {t('Notes others show you')}
        </h2>
      </WithHint>
      {offers.map(({ owner, pages }) => (
        <div key={owner.handle} className="notes-shared-person" data-owner={owner.handle}>
          <Person who={owner} />
          <p className="sub-text">{t('{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes', { name: owner.name, n: pages })}</p>
          <span className="knows-done-actions">
            <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => onLook(owner.handle)}>
              {t('Look#notes')}
            </button>
            <button type="button" className="button button-small" disabled={busy} onClick={() => onNo(owner)}>
              {t('No…')}
            </button>
          </span>
        </div>
      ))}
      {from.map(({ owner, pages }) => (
        <div key={owner.handle} className="notes-shared-person" data-owner={owner.handle}>
          <Person who={owner}>
            <button type="button" className="button button-small owner-count" aria-label={t('No longer show me notes of {name}', { name: owner.name })} onClick={() => onNo(owner)}>
              {t('No longer show me…')}
            </button>
          </Person>
          <TheirPages pages={pages} onOpen={(page) => onOpen(owner.handle, page)} />
        </div>
      ))}
      {never.length > 0 && (
        <div className="notes-shared-person">
          <p className="sub-text">{t('From these people you want no notes:')}</p>
          <ul className="rows">
            {never.map((owner) => (
              <li key={owner.handle} className="row" data-never={owner.handle}>
                <span className="member-names">
                  <span className="member-name">{owner.name}</span>
                  <span className="member-handle">@{owner.handle}</span>
                </span>
                <button type="button" className="button button-small" disabled={busy} aria-label={t('Allow {name} again', { name: owner.name })} onClick={() => onAllow(owner.handle)}>
                  {t('Allow again')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** `onStop`: this person sees one page no more, or with null nothing. */
function ShownByMe({ mine, busy, onStop }: { mine: readonly ShownToPerson[]; busy: boolean; onStop: (person: string, page: string | null) => void }) {
  const headingId = useId();
  return (
    <section className="sub-section notes-shared" aria-labelledby={headingId} data-testid="notes-i-show">
      <WithHint about={t('Notes you show others')} hint={t('Which notes of a page somebody sees stands on the page itself. You can stop here also while your AI sleeps.')}>
        <h2 className="sub-heading" id={headingId}>
          {t('Notes you show others')}
        </h2>
      </WithHint>
      {mine.map((person) => (
        <div key={person.handle} className="notes-shared-person" data-reader={person.handle}>
          <Person who={person}>
            <button type="button" className="button button-small owner-count" disabled={busy} aria-label={t('Show {name} nothing any more', { name: person.name })} onClick={() => onStop(person.handle, null)}>
              {t('Stop showing all')}
            </button>
          </Person>
          <ul className="rows">
            {person.pages.map((page) => (
              <li key={page.id} className="row">
                <span className="row-text">
                  <span className="row-title" dir="auto">
                    {page.title}
                  </span>
                  <span className="member-handle">{pageKind(page.kind)}</span>
                </span>
                <button type="button" className="button button-small" disabled={busy} aria-label={t('Stop showing {name}: {title}', { name: person.name, title: page.title })} onClick={() => onStop(person.handle, page.id)}>
                  {t('Stop showing')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
