// What others show the person of their notes, as they look at it: the window with somebody's pages, which
// the bell's "Look" opens (page/notices/sharing.tsx), a page among the person's own (Memory.tsx, `TheirPage`), and
// its part of the page "Shared with me" (Sharing.tsx), with what the person shows others. That page needs
// no workspace, so whoever has none sees what is shown to them all the same.
//
// - Only to look, and the words are shown as text, never as markup: somebody else wrote them.
// - What is not shown is not there: nothing here says that there is more.
// - A person can end it any time, for what is shown now or for whatever may come from somebody.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AccountUser, ShownAnswer, ShownNotePage, ShownNotesResponse } from '../shared/index.ts';
import { useAction } from '../action.ts';
import type { BoardClient, ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { useOthersNotes } from '../others-notes.ts';
import { Head, useModal } from './FolderDialogs.tsx';
import { WithHint } from './Hint.tsx';
import { BackIcon, SpinnerIcon } from './icons.tsx';
import { Loading, pageKind } from './NoteParts.tsx';
import { initials } from './people.ts';
import { LinkWords, LookedAt } from './ShowNotes.tsx';

/** One page of somebody's notes: its notes, each with what it is linked with among the pages they show. */
function TheirPage({ page, pages, onOpen, links = true }: { page: ShownNotePage; pages: readonly ShownNotePage[]; onOpen: (page: string) => void; links?: boolean }) {
  const linked = (fact: ShownNotePage['facts'][number]): ReactNode => {
    const to = fact.links.flatMap((link) => {
      const other = pages.find((one) => one.id === link.to);
      return other ? [{ ...link, title: other.title }] : [];
    });
    return (
      links &&
      to.length > 0 && (
        <span className="knows-links">
          {to.map((link, index) => (
            <button key={index} type="button" className="knows-link" onClick={() => onOpen(link.to)}>
              <LinkWords link={link} title={link.title} />
            </button>
          ))}
        </span>
      )
    );
  };
  return <LookedAt page={page} facts={page.facts.map((fact) => ({ text: fact.text, date: fact.date, links: linked(fact) }))} level="h3" />;
}

/** The pages somebody shows, by name. */
function TheirPages({ pages, onOpen }: { pages: readonly ShownNotePage[]; onOpen: (page: string) => void }) {
  return (
    <ul className="knows-list">
      {pages.map((page) => (
        <li key={page.id}>
          <button type="button" className="knows-entry" onClick={() => onOpen(page.id)}>
            <span className="knows-entry-title" dir="auto">
              {page.title}
            </span>
            <span className="knows-entry-meta">{pageKind(page.kind)}</span>
            {page.about && (
              <span className="knows-entry-about" dir="auto">
                {page.about}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The window with the pages somebody shows the person: all of them by name, and one at a time. */
export function NotesOfDialog({ client, owner, page: first = null, onClose }: { client: BoardClient; owner: string; page?: string | null; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  const { now, error, again } = useOthersNotes(client);
  const [at, setAt] = useState(first);
  const [stopping, setStopping] = useState(false);
  const theirs = now?.from.find((one) => one.owner.handle === owner);
  const only = theirs?.pages.length === 1 ? theirs.pages[0] : undefined;
  const page = theirs?.pages.find((one) => one.id === at) ?? only;
  const go = (to: string | null) => {
    setAt(to);
    window.requestAnimationFrame(() => (to === null ? body.current?.querySelector<HTMLElement>('.knows-entry') : body.current?.querySelector<HTMLElement>('.knows-page-head h3'))?.focus());
  };
  return (
    <dialog {...modal} className="dialog knows-dialog" aria-labelledby={titleId} data-testid="notes-of">
      <div className="dialog-body" ref={body}>
        <Head id={titleId} title={theirs ? t('Notes of {name}', { name: theirs.owner.name }) : t('Notes')} lead={theirs && t('Only to look. {name} decides what stands here.', { name: theirs.owner.name })} onClose={onClose} />
        {error && !theirs ? (
          <div className="knows-failed">
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="button button-small" onClick={again}>
              {t('Try again')}
            </button>
          </div>
        ) : now === null ? (
          <Loading />
        ) : !theirs ? (
          <p className="field-hint">{t('Nothing is shown to you here now.')}</p>
        ) : page ? (
          <div className="knows-page" data-testid="their-page">
            {!only && (
              <button type="button" className="knows-back" onClick={() => go(null)}>
                <BackIcon size={13} /> {t('All pages')}
              </button>
            )}
            <TheirPage page={page} pages={theirs.pages} onOpen={go} />
          </div>
        ) : (
          <TheirPages pages={theirs.pages} onOpen={go} />
        )}
        {theirs && (
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={() => setStopping(true)}>
              {t('No longer show me…')}
            </button>
          </footer>
        )}
      </div>
      {stopping && theirs && <NoNotesDialog client={client} owner={theirs.owner} onClose={(done) => (setStopping(false), done && onClose())} />}
    </dialog>
  );
}

/** "No", to what somebody wants to show or shows: these, or anything from them. */
export function NoNotesDialog({ client, owner, onClose }: { client: BoardClient; owner: AccountUser; onClose: (done: boolean) => void }) {
  const modal = useModal(() => onClose(false));
  const titleId = useId();
  const { answer } = useOthersNotes(client, false);
  const { busy, error, run } = useAction();
  const say = async (what: ShownAnswer) => {
    if (await run(() => answer(owner.handle, what), what)) onClose(true);
  };
  return (
    <dialog {...modal} className="dialog" aria-labelledby={titleId} data-testid="no-notes">
      <div className="dialog-body">
        <Head id={titleId} title={t('No notes of {name}?', { name: owner.name })} lead={t('They are gone from your board at once. What you or your assistant noted stays.')} onClose={() => onClose(false)} />
        <ul className="folder-choices">
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void say('stop')}>
              {busy === 'stop' && <SpinnerIcon size={12} />}
              {t('Not these')}
            </button>
          </li>
          <li>
            <button type="button" className="button folder-choice" disabled={busy !== null} onClick={() => void say('never')}>
              {busy === 'never' && <SpinnerIcon size={12} />}
              {t('None from {name}, also later', { name: owner.name })}
            </button>
          </li>
        </ul>
        <p className="field-hint">{t('After the second, {name} hears that you want none when they try again. You can allow it again under “Shared with me”.', { name: owner.name })}</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => onClose(false)}>
            {t('Cancel')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/**
 * A page of somebody's among the person's own, beside the picture (Memory.tsx): with all it is linked with
 * (`links`), and the way to say that it is the same as one of the person's `own` pages. That is a note on
 * the own page, seen by nobody else; the two stay two.
 */
export function PageOfOthers<Own extends { key: string; set: string | null; path: string; title: string }>({ client, owner, page: id, links, own, linked, whose }: { client: BoardClient; owner: AccountUser; page: string; links: ReactNode; own: readonly Own[]; linked: readonly string[]; whose: (page: Own) => string | null }) {
  const { now } = useOthersNotes(client);
  const [no, setNo] = useState(false);
  const [asking, setAsking] = useState(false);
  const [same, setSame] = useState('');
  const { busy, error, run } = useAction();
  const field = useId();
  const pages = now?.from.find((one) => one.owner.handle === owner.handle)?.pages ?? [];
  const page = pages.find((one) => one.id === id);
  if (!page) return <p className="field-hint">{t('Nothing is shown to you here now.')}</p>;
  const left = own.filter((one) => !linked.includes(one.key));
  const chosen = left.find((one) => one.key === same);
  return (
    <div className="knows-page" data-testid="their-page">
      <TheirPage page={page} pages={pages} onOpen={() => {}} links={false} />
      {links}
      {asking ? (
        <form
          className="knows-edit"
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen || busy !== null) return;
            void run(() => client.changeNotes(chosen.set, { do: 'link', path: chosen.path, text: t('This is the same as a page that {owner} shows me.', { owner: `@${owner.handle}` }), to: `@${owner.handle}/${page.id}`, why: t('the same') }), 'same').then((done) => done && setAsking(false));
          }}
        >
          <label htmlFor={field}>{t('Which of your pages is the same?')}</label>
          <select className="input" id={field} value={chosen ? same : ''} autoFocus onChange={(event) => setSame(event.target.value)}>
            <option value="" disabled>
              {t('Choose a page')}
            </option>
            {left.map((one) => (
              <option key={one.key} value={one.key}>
                {whose(one) ? `${one.title} (${whose(one)})` : one.title}
              </option>
            ))}
          </select>
          <p className="field-hint">{t('A line then leads from one to the other, and only you see it. Each page stays as it is.')}</p>
          <span className="knows-done-actions">
            <button type="button" className="button" onClick={() => setAsking(false)}>
              {t('Cancel')}
            </button>
            <button type="submit" className="button button-primary" disabled={!chosen} aria-busy={busy !== null || undefined}>
              {busy !== null && <SpinnerIcon size={12} />} {t('Link them')}
            </button>
          </span>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        <div className="knows-page-foot">
          {left.length > 0 && (
            <button type="button" className="button button-small" onClick={() => setAsking(true)}>
              {t('The same as a page of mine…')}
            </button>
          )}
          <button type="button" className="button button-small" onClick={() => setNo(true)}>
            {t('No longer show me…')}
          </button>
        </div>
      )}
      <p className="field-hint">{t('Only to look. {name} decides what stands here.', { name: owner.name })}</p>
      {no && <NoNotesDialog client={client} owner={owner} onClose={() => setNo(false)} />}
    </div>
  );
}

// --- "Shared with me" -------------------------------------------------------------------------------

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

/** Notes among what is shared: what others show the person, what they ask to show, from whom the person wants none, and what the person shows. Nothing where there is none of it. */
export function NotesShared({ client, state }: { client: BoardClient; state: ClientState }) {
  const { now, answer } = useOthersNotes(client);
  const [mine, setMine] = useState<ShownNotesResponse['shown']>([]);
  const [open, setOpen] = useState<{ owner: string; page: string | null } | null>(null);
  const [no, setNo] = useState<AccountUser | null>(null);
  const { busy, error, run } = useAction();
  const headingId = useId();
  const stamp = state.shownNotesStamp;
  useEffect(() => {
    let here = true;
    client.loadShownNotes().then(
      ({ shown }) => here && setMine(shown),
      () => {},
    );
    return () => {
      here = false;
    };
  }, [client, stamp]);
  const { offers = [], from = [], never = [] } = now ?? {};
  const stop = (person: string, entry: string | null) =>
    void run(async () => {
      await client.unshowNotes(person, entry);
      setMine((await client.loadShownNotes()).shown);
    }, `${person}\n${entry ?? ''}`);
  return (
    <>
      {offers.length + from.length + never.length > 0 && (
        <section className="sub-section notes-shared" aria-labelledby={`${headingId}-theirs`} data-testid="notes-shown-me">
          <WithHint about={t('Notes others show you')} hint={(offers.length > 0 || from.length > 0) && t('Pages of what their assistant knows, as far as they show you them. Only to look.')}>
            <h2 className="sub-heading" id={`${headingId}-theirs`}>
              {t('Notes others show you')}
            </h2>
          </WithHint>
          {offers.map(({ owner, pages }) => (
            <div key={owner.handle} className="notes-shared-person" data-owner={owner.handle}>
              <Person who={owner} />
              <p className="sub-text">{t('{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes', { name: owner.name, n: pages })}</p>
              <span className="knows-done-actions">
                <button
                  type="button"
                  className="button button-small button-primary"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await run(() => answer(owner.handle, 'look'), owner.handle)) setOpen({ owner: owner.handle, page: null });
                  }}
                >
                  {t('Look#notes')}
                </button>
                <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setNo(owner)}>
                  {t('No…')}
                </button>
              </span>
            </div>
          ))}
          {from.map(({ owner, pages }) => (
            <div key={owner.handle} className="notes-shared-person" data-owner={owner.handle}>
              <Person who={owner}>
                <button type="button" className="button button-small owner-count" aria-label={t('No longer show me notes of {name}', { name: owner.name })} onClick={() => setNo(owner)}>
                  {t('No longer show me…')}
                </button>
              </Person>
              <TheirPages pages={pages} onOpen={(page) => setOpen({ owner: owner.handle, page })} />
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
                    <button type="button" className="button button-small" disabled={busy !== null} aria-label={t('Allow {name} again', { name: owner.name })} onClick={() => void run(() => answer(owner.handle, 'again'), owner.handle)}>
                      {t('Allow again')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      {mine.length > 0 && (
        <section className="sub-section notes-shared" aria-labelledby={`${headingId}-mine`} data-testid="notes-i-show">
          <WithHint about={t('Notes you show others')} hint={t('Which notes of a page somebody sees stands on the page itself. You can stop here also while your AI sleeps.')}>
            <h2 className="sub-heading" id={`${headingId}-mine`}>
              {t('Notes you show others')}
            </h2>
          </WithHint>
          {mine.map((person) => (
            <div key={person.handle} className="notes-shared-person" data-reader={person.handle}>
              <Person who={person}>
                <button type="button" className="button button-small owner-count" disabled={busy !== null} aria-label={t('Show {name} nothing any more', { name: person.name })} onClick={() => stop(person.handle, null)}>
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
                    <button type="button" className="button button-small" disabled={busy !== null} aria-label={t('Stop showing {name}: {title}', { name: person.name, title: page.title })} onClick={() => stop(person.handle, page.id)}>
                      {t('Stop showing')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {open && <NotesOfDialog client={client} owner={open.owner} page={open.page} onClose={() => setOpen(null)} />}
      {no && <NoNotesDialog client={client} owner={no} onClose={() => setNo(null)} />}
    </>
  );
}

