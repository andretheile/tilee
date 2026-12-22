// Server mode: the window with everything one assistant knows and is told, "What “Coach” knows": how
// the person wishes it to be, what it noted, and the instructions their builder wrote for its tile.
// The tile's or the folder's menu opens it, and the chat's head; the board's own, "What your assistant
// knows", leads to those of the tiles.
//
// - The notes are files of the workspace, read when this window asks and kept nowhere else: not in the
//   client's state, so that they are gone from the page with the window.
// - A page shows its notes one by one, each with where it comes from; pressing that opens the answer in
//   the chat while it is there. A note is changed by the hash of its line, a page by that of its file:
//   when it is another one by now, the page shows it and what the person typed stays in the field.
// - What an assistant noted is text and shown as text, never as markup.
// - What it noted and only the person can decide stands above the pages, "To check" (ToCheck.tsx).
// - A note from a thing in a tile is compared with that tile when the page is shown, here in the browser
//   and with the tiles the person has on their board: where the tile says something else by now, the note
//   says so, and the person decides which of the two is right.
// - A correction reaches the notes, not what a conversation has read before: the window says so, and
//   offers a new conversation beside it.
// - A page says who else sees something of it, and each note does; showing one, and stopping it, is done
//   there (ShowNotes.tsx). What is on a page is the person's own until they show it.
// The tile that shows it all as a picture (Memory.tsx) has the same page of notes beside its picture.

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  farIn,
  folderByKey,
  folderName,
  folderOf,
  NOTE_FACT_MAX,
  parseWidgetRef,
  stampOf,
  thingIn,
  tileIn,
  WISH_MAX,
  type AssistantWish,
  type BoardResponse,
  type Conversation,
  type NoteChange,
  type NoteEntry,
  type NoteFactShown,
  type NoteLeft,
  type NoteLinkShown,
  type NotePageResponse,
  type NotePageShown,
  type NoteRun,
  type NotesOutline,
  type PageKind,
  type Thing,
  type TileAddress,
} from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState, type DataEntry } from '../client.ts';
import { formatDate, t } from '../i18n/index.ts';
import type { NotesNews } from '../notes-reader.ts';
import { pageOfOthers, useOthersNotes, type FromOthers } from '../others-notes.ts';
import { openFromTile } from '../sheet.ts';
import { shownTitle } from '../tile-names.ts';
import { BackIcon, ChatIcon, CloseIcon, PencilIcon, SearchIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { askAssistant, changePage, conversationOf, dayText, DoneNotice, Loading, nameOfSet, pageKind, pageName, sourceText, thingText, tilesOnBoard, type Done, type SetKey } from './NoteParts.tsx';
import { NotesOfDialog } from './OthersNotes.tsx';
import { PlaybookBody, usePlaybooks } from './Playbooks.tsx';
import { FactReaders, factsOf, PageReaders, savedText, ShowDialog, type ShownPage } from './ShowNotes.tsx';
import { checksCount, checksOf, offersTidying, TidyOffer, ToCheck } from './ToCheck.tsx';
import { useWaking, WaitingForWorkspace } from './Waking.tsx';

/** Pages shown before "Show all", and from how many on they can be searched. */
const PAGES_FIRST = 12;

/** The set of notes a tile's assistant has: its own, or its folder's, as they share one chat. */
export function notesOfTile(board: BoardResponse, tile: string): string {
  return folderOf(board.board.pinned, tile)?.folder ?? tile;
}

/** Whose assistant a tile of the board has, by name: its own, or its folder's. */
export function assistantName(board: BoardResponse, tile: string, title: string): string {
  const folder = folderOf(board.board.pinned, tile);
  return folder ? folderName(folder, (each) => shownTitle(board.widgets[each]?.manifest)) : title;
}

/** Whether this board has an assistant whose notes its person can look into: their own board as they edit it, with a workspace. */
export function hasAssistantHere(board: BoardResponse, state: ClientState): boolean {
  return board.mode === 'server' && (board.view ?? 'draft') === 'draft' && state.workspaceMode !== 'hub';
}

/** Why a file of the notes cannot be shown. */
const LEFT: Record<NoteLeft['why'], () => string> = {
  link: () => t('It is a link to somewhere else.'),
  folder: () => t('It lies too deep in folders.'),
  kind: () => t('It is no text file.'),
  size: () => t('It is too large.'),
  many: () => t('There are too many notes to show it as well.'),
  text: () => t('It holds no text.'),
  closed: () => t('Your workspace cannot open it.'),
};

export function KnowsDialog({ set: first, client, onClose }: { set: SetKey; client: BoardClient; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [set, setSet] = useState<SetKey>(first);
  const [path, setPath] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [wishes, setWishes] = useState<AssistantWish[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The outlines this window has read: shown at once on the way back, while they are read again.
  const outlines = useRef(new Map<SetKey, NotesOutline>());

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const chatsKnown = state.tileChats !== null;
  useEffect(() => {
    if (!chatsKnown) void client.loadTileChats().catch(() => {});
  }, [client, chatsKnown]);
  useEffect(() => {
    let current = true;
    client.loadWishes().then(
      (loaded) => current && setWishes(loaded),
      (failure: unknown) => current && setError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, [client]);

  /** Shows another part of the window from its top, with the focus on its name. */
  const go = (to: { set?: SetKey; path?: string | null }) => {
    if (to.set !== undefined) {
      setSet(to.set);
      setDone(null);
    }
    setPath(to.path ?? null);
    ref.current?.scrollTo({ top: 0 });
    window.requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  };
  const title = set === null ? t('What your assistant knows') : t('What “{title}” knows', { title: nameOfSet(state, set) });
  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      className="dialog knows-dialog"
      aria-labelledby={titleId}
      data-testid="knows"
      data-set={set ?? ''}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            {set !== first && (
              <button type="button" className="knows-back" onClick={() => go({ set: first })}>
                <BackIcon size={13} /> {t('What your assistant knows')}
              </button>
            )}
            <h2 id={titleId} ref={heading} tabIndex={-1}>
              {title}
            </h2>
            {path === null && <p className="dialog-lead">{t('How this assistant should be, and what it keeps about you. You can correct all of it here.')}</p>}
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={close}>
            <CloseIcon size={14} />
          </button>
        </header>
        {done && <DoneNotice done={done} conversation={conversationOf(state, set)} client={client} onDone={() => setDone(null)} />}
        {/* What belongs to one assistant starts anew with another. */}
        {path === null ? (
          <div className="knows-parts" key={set ?? ''}>
            <section className="share-section" aria-labelledby={`${titleId}-wish`}>
              <h3 className="share-heading" id={`${titleId}-wish`}>
                {t('How it should be')}
              </h3>
              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : wishes === null ? (
                <Loading />
              ) : (
                <WishField set={set} saved={wishes.find((w) => w.set === set)?.text ?? ''} labelled={`${titleId}-wish`} client={client} onSaved={setWishes} />
              )}
            </section>
            <Noted set={set} read={outlines.current} wishes={wishes ?? []} state={state} client={client} onOpen={(to) => go({ path: to })} onSet={(to) => go({ set: to })} onDone={setDone} onChat={close} />
            {set !== null && <BuilderWrote set={set} state={state} client={client} />}
          </div>
        ) : (
          <NotePage
            key={`${set ?? ''}\n${path}`}
            set={set}
            path={path}
            state={state}
            client={client}
            onOpen={(to) => go({ path: to })}
            onDone={setDone}
            onChat={(run) => {
              close();
              client.showAnswer(run.conversation, run.message!);
            }}
            onAsked={close}
            onTile={(tile) => {
              close();
              openFromTile(state.board!.board.pinned, tile);
            }}
          />
        )}
      </div>
    </dialog>
  );
}

/** The person's own words on how the assistant should be. */
function WishField({ set, saved, labelled, client, onSaved }: { set: SetKey; saved: string; labelled: string; client: BoardClient; onSaved: (wishes: AssistantWish[]) => void }) {
  const [text, setText] = useState(saved);
  const [phase, setPhase] = useState<'edit' | 'saving' | 'saved'>('edit');
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const changed = text.trim() !== saved.trim();
  const save = async () => {
    setPhase('saving');
    setError(null);
    try {
      const wishes = await client.setWish(set, text);
      onSaved(wishes);
      setText(wishes.find((w) => w.set === set)?.text ?? '');
      setPhase('saved');
    } catch (failure) {
      setPhase('edit');
      setError(errorSentence(failure));
    }
  };
  return (
    <form
      className="knows-wish"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <textarea
        className="input"
        dir="auto"
        rows={3}
        maxLength={WISH_MAX}
        value={text}
        aria-labelledby={labelled}
        aria-describedby={hintId}
        data-testid="knows-wish"
        onChange={(event) => {
          setText(event.target.value);
          setPhase('edit');
        }}
      />
      <div className="knows-wish-foot">
        <p className="field-hint" id={hintId}>
          {t('In your own words, for example: be stricter with me. It minds this in how it talks and what it looks at. It may not do more because of it.')}
        </p>
        <button type="submit" className="button button-primary" disabled={!changed || phase === 'saving'}>
          {phase === 'saving' && <SpinnerIcon size={12} />} {phase === 'saved' && !changed ? t('Saved') : t('Save')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** What it noted: its pages, notes from before there were pages, and what cannot be shown; for the board the assistants of the tiles too. */
function Noted({
  set,
  read,
  wishes,
  state,
  client,
  onOpen,
  onSet,
  onDone,
  onChat,
}: {
  set: SetKey;
  read: Map<SetKey, NotesOutline>;
  wishes: readonly AssistantWish[];
  state: ClientState;
  client: BoardClient;
  onOpen: (path: string) => void;
  onSet: (set: string) => void;
  onDone: (done: Done) => void;
  onChat: () => void;
}) {
  const [outline, setOutline] = useState<NotesOutline | null>(read.get(set) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  // The person answered a question here: its part stays, with the way back, when that was the last one.
  const [checking, setChecking] = useState(false);
  const waking = useWaking(client);
  const headingId = useId();
  // Read again after every change: one question at a time, and once more when something changed meanwhile.
  const reading = useRef<{ again: boolean } | null>(null);
  const load = useCallback(async () => {
    if (reading.current) {
      reading.current.again = true;
      return;
    }
    setError(null);
    try {
      do {
        reading.current = { again: false };
        const loaded = await client.loadNotes(set);
        read.set(set, loaded);
        if (!reading.current.again) setOutline(loaded);
      } while (reading.current.again);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      reading.current = null;
    }
  }, [client, set, read]);
  useEffect(() => void load(), [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(null);
    try {
      await work();
    } catch (failure) {
      setFailed(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  const entries = outline?.entries ?? [];
  const pages = entries.filter((e) => e.page).sort((a, b) => (b.newest ?? '').localeCompare(a.newest ?? '') || a.title.localeCompare(b.title));
  const older = entries.filter((e) => !e.page);
  const wanted = query.trim().toLocaleLowerCase();
  const found = wanted ? pages.filter((e) => `${e.title}\n${e.about}`.toLocaleLowerCase().includes(wanted)) : pages;
  const shown = all || wanted ? found : found.slice(0, PAGES_FIRST);
  const others = set === null ? otherSets(state, outline, wishes) : [];
  const nothing = entries.length === 0 && outline?.left.length === 0 && outline.more === 0;
  const checks = outline ? checksOf(set, outline) : [];
  const toCheck = checksCount(checks);

  return (
    <>
      {(toCheck > 0 || checking) && (
        <section className="share-section" aria-labelledby={`${headingId}-check`} data-testid="knows-check">
          <h3 className="share-heading" id={`${headingId}-check`}>
            {t('To check')} {toCheck > 0 && <span className="to-check-count">{toCheck}</span>}
          </h3>
          <ToCheck
            sets={checks}
            several={false}
            state={state}
            client={client}
            onOpen={(_, path) => onOpen(path)}
            onChanged={() => {
              setChecking(true);
              void load();
            }}
            onChat={onChat}
          />
        </section>
      )}
      {set === null && <TidyOffer offer={outline !== null && offersTidying(new Map([[null, outline]]))} state={state} client={client} />}
      <section className="share-section" aria-labelledby={headingId} data-testid="knows-noted">
        <h3 className="share-heading" id={headingId}>
          {t('What it noted')}
        </h3>
        {error ? (
          <div className="knows-failed">
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="button button-small" onClick={() => void load()}>
              {t('Try again')}
            </button>
          </div>
        ) : outline === null ? (
          waking ? <WaitingForWorkspace /> : <Loading />
        ) : nothing ? (
          <p className="field-hint">{t('Nothing yet. It writes down what you tell it and what will matter later.')}</p>
        ) : (
          <>
            {pages.length > PAGES_FIRST && (
              <label className="knows-search">
                <SearchIcon size={14} />
                <input className="input" type="search" value={query} placeholder={t('Find a page')} aria-label={t('Find a page')} onChange={(event) => setQuery(event.target.value)} />
              </label>
            )}
            {shown.length > 0 && <Entries entries={shown} onOpen={onOpen} />}
            {wanted && found.length === 0 && <p className="field-hint">{t('No page has these words.')}</p>}
            {shown.length < found.length && (
              <button type="button" className="button button-small knows-more" onClick={() => setAll(true)}>
                {t('Show all {n}', { n: found.length })}
              </button>
            )}
            {older.length > 0 && !wanted && (
              <div className="knows-older" data-testid="knows-older">
                <h4>{t('Older notes')}</h4>
                <Entries entries={older} onOpen={onOpen} />
                <p className="field-hint">{t('Your assistant can sort these into pages that are linked with each other. The old files stay until you delete them.')}</p>
                <button
                  type="button"
                  className="button button-small"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await askAssistant(client, state, set, sortRequest());
                      onChat();
                    })
                  }
                >
                  <ChatIcon size={12} /> {t('Sort into pages')}
                </button>
              </div>
            )}
            {(outline.left.length > 0 || outline.more > 0) && !wanted && (
              <div className="knows-older" data-testid="knows-left">
                <h4>{t('Cannot be shown')}</h4>
                <ul className="knows-list">
                  {outline.left.map((left) => (
                    <li key={left.path} className="knows-left">
                      <span>
                        <span className="knows-entry-title">{left.path}</span>
                        <span className="knows-entry-meta">{LEFT[left.why]()}</span>
                      </span>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('Delete {title}', { title: left.path })}
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await client.changeNotes(set, { do: 'delete', path: left.path, sha: null });
                            onDone({ what: 'deleted', undo: null });
                            await load();
                          })
                        }
                      >
                        <TrashIcon size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
                {outline.more > 0 && <p className="field-hint">{t('{n} more is not named here.|{n} more are not named here.', { n: outline.more })}</p>}
              </div>
            )}
            {failed && (
              <p className="form-error" role="alert">
                {failed}
              </p>
            )}
            {asking ? (
              <div className="dialog-notice dialog-notice-action" role="group" aria-label={t('Delete all')}>
                <p>{t('Delete everything it noted? This cannot be undone.')}</p>
                <span className="knows-done-actions">
                  <button type="button" className="button button-small" autoFocus onClick={() => setAsking(false)}>
                    {t('Keep it')}
                  </button>
                  <button
                    type="button"
                    className="button button-small button-danger"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        setAsking(false);
                        // Also when some of it stayed: what is left is shown.
                        try {
                          await client.changeNotes(set, { do: 'clear' });
                          onDone({ what: 'deleted', undo: null });
                        } finally {
                          await load();
                        }
                      })
                    }
                  >
                    {t('Delete all')}
                  </button>
                </span>
              </div>
            ) : (
              <button type="button" className="button button-small button-danger knows-clear" onClick={() => setAsking(true)}>
                {t('Delete all')}
              </button>
            )}
          </>
        )}
      </section>
      {others.length > 0 && (
        <section className="share-section" aria-labelledby={`${headingId}-others`} data-testid="knows-others">
          <h3 className="share-heading" id={`${headingId}-others`}>
            {t('The assistants of your tiles')}
          </h3>
          <ul className="knows-list">
            {others.map(({ key, name, files }) => (
              <li key={key}>
                <button type="button" className="knows-entry" data-set={key} onClick={() => onSet(key)}>
                  <span className="knows-entry-title" dir="auto">
                    {name}
                  </span>
                  <span className="knows-entry-meta">{files > 0 ? t('{n} page|{n} pages', { n: files }) : t('Nothing noted yet')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The message "Sort into pages" sends, in the person's language and as theirs. */
const sortRequest = () =>
  t('Please sort your older notes into pages: one page for each person, place, plan, habit or topic, linked where they have to do with each other. Leave the old files as they are. I will look at the pages first and then delete the files myself.');

/** The other assistants that have a chat, notes or a wish of their own, by the names of their tiles. */
function otherSets(state: ClientState, outline: NotesOutline | null, wishes: readonly AssistantWish[]): { key: string; name: string; files: number }[] {
  const files = new Map((outline?.sets ?? []).map((s) => [s.key, s.files]));
  const keys = new Set([...(state.tileChats ?? []).map((c) => c.widget), ...files.keys(), ...wishes.flatMap((w) => (w.set === null ? [] : [w.set]))]);
  return [...keys].map((key) => ({ key, name: nameOfSet(state, key), files: files.get(key) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
}

function Entries({ entries, onOpen }: { entries: readonly NoteEntry[]; onOpen: (path: string) => void }) {
  return (
    <ul className="knows-list">
      {entries.map((entry) => {
        const meta = [entry.page ? pageKind(entry.kind) : null, entry.facts > 0 ? t('{n} note|{n} notes', { n: entry.facts }) : null, entry.newest ? dayText(entry.newest) : null];
        return (
          <li key={entry.path}>
            <button type="button" className="knows-entry" data-path={entry.path} onClick={() => onOpen(entry.path)}>
              <span className="knows-entry-title" dir="auto">
                {entry.title}
              </span>
              <span className="knows-entry-meta">{meta.filter(Boolean).join(' · ')}</span>
              {entry.about && (
                <span className="knows-entry-about" dir="auto">
                  {entry.about}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What the person writes: into one note, or into the whole page. */
type Editing = { of: 'text'; text: string } | { of: 'fact'; key: string; text: string };
const keyOf = (fact: NoteFactShown) => fact.id ?? fact.sha;

/** The page stands beside its picture (Memory.tsx), which knows its name before the notes are here. */
export interface Beside {
  title: string;
  kind: PageKind;
  /** Whose notes these are, where there are several assistants'. */
  whose: string | null;
  /** What may have changed the notes: the page is read again when it was these, unless the person is writing in it. */
  news: NotesNews | null;
  /** What the page is linked with, both ways, in place of what each note says of it. */
  links: ReactNode;
}

/** One page: its notes one by one, what they are linked with, and what leads here. */
export function NotePage({
  set,
  path,
  state,
  client,
  beside,
  onOpen,
  onDone,
  onChat,
  onAsked,
  onTile,
}: {
  set: SetKey;
  path: string;
  state: ClientState;
  client: BoardClient;
  beside?: Beside;
  onOpen: (path: string | null) => void;
  onDone: (done: Done) => void;
  onChat: (run: NoteRun) => void;
  /** The assistant was asked for something: its chat shows it. */
  onAsked?: () => void;
  /** Opens a tile of the board. */
  onTile: (tile: string) => void;
}) {
  const [shown, setShown] = useState<NotePageResponse | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // It was another one when the person saved: what it says now stands above what they typed.
  const [met, setMet] = useState(false);
  const [busy, setBusy] = useState(false);
  // The notes, by their lines, that the assistant was asked to correct by what their tile says now.
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  // The window to show notes in, and the note it was opened at.
  const [showing, setShowing] = useState<{ place: number | null } | null>(null);
  const [looking, setLooking] = useState<{ owner: string; page: string } | null>(null);
  const tiles = useMemo(() => tilesOnBoard(state.board), [state.board]);
  const waking = useWaking(client);
  const load = useCallback(async () => {
    setGone(null);
    try {
      setShown(await client.loadNotePage(set, path));
    } catch (failure) {
      setGone(errorSentence(failure));
    }
  }, [client, set, path]);
  useEffect(() => void load(), [load]);
  const writing = useRef(false);
  writing.current = editing !== null || busy;
  // What stands here stays when it cannot be read again now.
  const again = useRef(() => {});
  again.current = () =>
    void client.loadNotePage(set, path).then(
      (now) => !writing.current && now.page && setShown(now),
      () => {},
    );
  const heard = useRef(beside?.news);
  const news = beside?.news;
  useEffect(() => {
    if (!news || heard.current === news) return;
    heard.current = news;
    if (writing.current || (news.set !== undefined && news.set !== set)) return;
    // The person's own change of this page brought it along.
    if (news.page?.path === path) return void (news.page.now.page && setShown(news.page.now));
    again.current();
  }, [set, path, news]);
  // Somebody no longer wants to see it, or what they see is another one: who sees what is read again.
  const stamp = useRef(state.shownNotesStamp);
  useEffect(() => {
    if (stamp.current === state.shownNotesStamp) return;
    stamp.current = state.shownNotesStamp;
    if (!writing.current) again.current();
  }, [state.shownNotesStamp]);

  const page = shown?.page ?? null;
  const others = useOthersNotes(client, !beside && page !== null && factsOf(page).some((fact) => fact.links.some((link) => farIn(link.to))));
  /** Does `change` to the page as it stands here, and offers what was there back. */
  const act = async (change: Parameters<typeof changePage>[2], what: Done['what']) => {
    setBusy(true);
    setError(null);
    setMet(false);
    try {
      const { after, back } = await changePage(client, set, change);
      setEditing(null);
      const undo = async () => {
        setShown(await back!());
        onOpen(path);
      };
      onDone({ what, undo: back && undo });
      if (after.page) setShown(after);
      else onOpen(null);
    } catch (failure) {
      // It is another one now: shown as it is, and what the person typed stays in its field.
      const now = failure instanceof HubError && failure.details.page ? (failure.details as unknown as NotePageResponse) : null;
      if (now) setShown((old) => ({ page: now.page, runs: now.runs, readers: now.readers ?? old?.readers }));
      setMet(now !== null);
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  /** Changes who sees something of the page. When it is another one by now it is shown as it is, and nobody sees what the person has not read. */
  const share = async (work: () => Promise<NotePageResponse>) => {
    setBusy(true);
    setError(null);
    setMet(false);
    try {
      setShown(await work());
    } catch (failure) {
      setError(errorSentence(failure));
      const now = await client.loadNotePage(set, path).catch(() => null);
      if (now?.page) setShown(now);
    } finally {
      setBusy(false);
    }
  };

  /** What a tile says now into its note: the assistant's work, which reads the tile, and corrects what depends on the note too. */
  const takeOver = async (fact: NoteFactShown, tile: string) => {
    setBusy(true);
    setError(null);
    try {
      await askAssistant(client, state, set, t('Your note {note} on the page “{page}” comes from the tile “{tile}”, which says something else now. Please correct the note by what the tile says, and look at what depends on it.', { note: fact.id!, page: pageName(path), tile }));
      setAsked((lines) => new Set([...lines, fact.sha]));
      onDone({ what: 'asked', undo: null });
      onAsked?.();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  /** Beside the picture the page has one list of all it is linked with, and a note says only which page is missing. A tile that is not on the board is not named. */
  const shows = (link: NoteLinkShown): boolean => {
    // A page of somebody else stands here while they show it, and beside the picture in the one list.
    if (farIn(link.to)) return !beside && pageOfOthers(others.now, farIn(link.to)) !== null;
    const tile = tileOf(link);
    return beside ? link.page === null && tile === null : tile === null || tiles.has(tile);
  };
  const back = !beside && (
    <button type="button" className="knows-back" onClick={() => onOpen(null)}>
      <BackIcon size={13} /> {t('All notes')}
    </button>
  );
  const named = page ?? beside;
  const kind = page && !page.page ? t('Older note') : named && pageKind(named.kind);
  // The same element before and after the page has come, so that the focus stays on it.
  const head = named && (
    <div className="knows-page-head">
      <h3 dir="auto" tabIndex={beside ? -1 : undefined}>
        {named.title}
      </h3>
      <p className="knows-entry-meta">{[kind, beside?.whose].filter(Boolean).join(' · ')}</p>
    </div>
  );
  if (gone || !page) {
    return (
      <div className="knows-page">
        {back}
        {head}
        {gone ? (
          <p className="form-error" role="alert">
            {gone}
          </p>
        ) : waking ? (
          <WaitingForWorkspace />
        ) : (
          <Loading />
        )}
      </div>
    );
  }
  // What was typed for a note that is no longer there is not lost: it stays, to be copied.
  const facts = factsOf(page);
  const orphan = editing?.of === 'fact' && !facts.some((fact) => keyOf(fact) === editing.key) ? editing.text : null;
  // Older notes are no pages yet, and a page account has no notes of its own to show.
  const own: ShownPage | null = page.page && state.actor === null ? { ...shown!, page } : null;
  const readers = own && { shown: own, set, client, busy, act: (work: () => Promise<NotePageResponse>) => void share(work), onShow: (place: number | null) => setShowing({ place }) };
  return (
    <div className="knows-page" data-testid="knows-page" data-path={page.path}>
      {back}
      {head}
      {readers && editing?.of !== 'text' && <PageReaders {...readers} />}
      {error && (
        <p className="form-error" role="alert" data-testid="knows-error">
          {error}
        </p>
      )}
      {orphan !== null && (
        <div className="dialog-notice" role="note">
          <p>{t('This is what you wrote:')}</p>
          <p className="knows-text">{orphan}</p>
        </div>
      )}
      {editing?.of === 'text' ? (
        <Edit
          label={t('Edit as text')}
          text={editing.text}
          rows={14}
          now={met ? page.text : null}
          hint={own && savedText(own, null)}
          busy={busy}
          onText={(text) => setEditing({ of: 'text', text })}
          onCancel={() => setEditing(null)}
          onSave={() => void act({ do: 'text', path, sha: page.sha, text: editing.text }, 'changed')}
        />
      ) : (
        <>
          <ul className="knows-facts">
            {page.parts.map((part, index) =>
              'fact' in part ? (
                <li key={keyOf(part.fact)} className="knows-fact" data-testid="knows-fact" data-other={part.fact.other ? '' : undefined}>
                  {editing?.of === 'fact' && editing.key === keyOf(part.fact) ? (
                    <Edit
                      label={t('Change this note')}
                      text={editing.text}
                      rows={3}
                      max={NOTE_FACT_MAX}
                      now={met ? part.fact.text : null}
                      hint={own && savedText(own, part.fact)}
                      busy={busy}
                      onText={(text) => setEditing({ ...editing, text })}
                      onCancel={() => setEditing(null)}
                      onSave={() => void act({ do: 'change', path, fact: { id: part.fact.id, sha: part.fact.sha }, text: editing.text }, 'changed')}
                    />
                  ) : (
                    <Fact
                      fact={part.fact}
                      links={part.fact.links.filter(shows)}
                      tiles={tiles}
                      others={others}
                      run={part.fact.run ? shown?.runs[part.fact.run] : undefined}
                      state={state}
                      busy={busy}
                      onOpen={onOpen}
                      onTile={onTile}
                      onChat={onChat}
                      onLook={(owner, page) => setLooking({ owner, page })}
                      readers={readers && <FactReaders {...readers} fact={part.fact} place={facts.indexOf(part.fact)} />}
                      says={
                        asked.has(part.fact.sha) ? null : (
                          <TileSays
                            fact={part.fact}
                            tiles={tiles}
                            client={client}
                            busy={busy}
                            onTakeOver={part.fact.id === null ? undefined : (tile) => void takeOver(part.fact, tile)}
                            onRight={(stamp) => void act({ do: 'still', path, fact: { id: part.fact.id, sha: part.fact.sha }, stamp }, 'right')}
                          />
                        )
                      }
                      onChange={() => {
                        setError(null);
                        setMet(false);
                        setEditing({ of: 'fact', key: keyOf(part.fact), text: part.fact.text });
                      }}
                      onDrop={() => void act({ do: 'drop', path, fact: { id: part.fact.id, sha: part.fact.sha } }, 'deleted')}
                    />
                  )}
                </li>
              ) : (
                <li key={`text-${index}`} className="knows-text" dir="auto">
                  {part.text}
                </li>
              ),
            )}
            {page.parts.length === 0 && <li className="field-hint">{t('Nothing stands here yet.')}</li>}
          </ul>
          {(own?.readers?.length ?? 0) > 0 && <p className="field-hint">{t('Whatever your assistant adds here stays yours until you show it.')}</p>}
          {beside?.links}
          {!beside && page.from.length > 0 && (
            <div className="knows-from">
              <h4>{t('Leads here')}</h4>
              <span className="knows-links">
                {page.from.map((from, index) => (
                  <button key={index} type="button" className="knows-link" onClick={() => onOpen(from.page)}>
                    <bdi>{from.title}</bdi>
                    {from.why && <bdi className="knows-link-why">{from.why}</bdi>}
                  </button>
                ))}
              </span>
            </div>
          )}
          <div className="knows-page-foot">
            <button type="button" className="button button-small" disabled={busy} onClick={() => setEditing({ of: 'text', text: page.text })}>
              <PencilIcon size={12} /> {t('Edit as text')}
            </button>
            <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void act({ do: 'delete', path, sha: page.sha }, 'deleted')}>
              <TrashIcon size={12} /> {page.page ? t('Delete this page') : t('Delete this file')}
            </button>
          </div>
        </>
      )}
      {showing && own && <ShowDialog client={client} state={state} set={set} shown={own} place={showing.place} onShown={setShown} onClose={() => setShowing(null)} />}
      {looking && <NotesOfDialog client={client} owner={looking.owner} page={looking.page} onClose={() => setLooking(null)} />}
    </div>
  );
}

/** One note: its words, what it is linked with, and where it comes from. */
function Fact({
  fact,
  links,
  tiles,
  others,
  says,
  readers,
  run,
  state,
  busy,
  onOpen,
  onTile,
  onLook,
  onChat,
  onChange,
  onDrop,
}: {
  fact: NoteFactShown;
  links: readonly NoteLinkShown[];
  tiles: ReadonlyMap<string, string>;
  others: FromOthers;
  /** What its tile says by now, where that is something else. */
  says: ReactNode;
  /** Who else sees it. */
  readers: ReactNode;
  run: NoteRun | undefined;
  state: ClientState;
  busy: boolean;
  onOpen: (path: string) => void;
  onTile: (tile: string) => void;
  onLook: (owner: string, page: string) => void;
  onChat: (run: NoteRun) => void;
  onChange: () => void;
  onDrop: () => void;
}) {
  const source = [sourceText(fact, run, state), fact.date ? dayText(fact.date) : null].filter(Boolean).join(', ');
  return (
    <>
      <p className="knows-text" dir="auto">
        {fact.text}
      </p>
      {links.length > 0 && (
        <span className="knows-links">
          {links.map((link) => (
            <Link key={`${link.needs ? 'needs ' : ''}${link.to}`} link={link} tiles={tiles} others={others} onOpen={onOpen} onTile={onTile} onLook={onLook} />
          ))}
        </span>
      )}
      {says}
      <div className="knows-fact-foot">
        <p className="knows-entry-meta">
          {/* The answer that wrote it, while the chat still shows it. */}
          {source && run?.message ? (
            <button type="button" className="knows-source" title={t('Show this answer in the chat')} onClick={() => onChat(run)}>
              {source}
            </button>
          ) : (
            source && <span>{source}</span>
          )}
          {run?.routine && <span>{t('Noted by the routine “{title}”', { title: run.routine })}</span>}
          {fact.other && <span className="knows-other">{t('Somebody else wrote this')}</span>}
        </p>
        <span className="knows-fact-actions">
          <button type="button" className="icon-button" aria-label={t('Change: {title}', { title: fact.text })} title={t('Change')} disabled={busy} onClick={onChange}>
            <PencilIcon size={14} />
          </button>
          <button type="button" className="icon-button" aria-label={t('Delete {title}', { title: fact.text })} title={t('Delete')} disabled={busy} onClick={onDrop}>
            <TrashIcon size={14} />
          </button>
        </span>
      </div>
      {readers}
    </>
  );
}

/**
 * What the tile says now of the one thing a note is from: null as long as it is what the note was written
 * by, and where nobody can tell (the tile is not on the board, holds nothing yet, or has several such).
 */
function useTileSays(from: TileAddress | null, client: BoardClient): { thing: Thing; stamp: string } | 'gone' | null {
  const [entry, setEntry] = useState<DataEntry | null>(null);
  const tile = from?.thing && from.stamp ? from.tile : null;
  useEffect(() => {
    setEntry(null);
    if (tile === null) return;
    let here = true;
    const off = client.subscribeData(tile, setEntry);
    client.ensureData(tile).then(
      (now) => here && setEntry(now),
      // Without its contents there is nothing to compare with.
      () => {},
    );
    return () => {
      here = false;
      off();
    };
  }, [client, tile]);
  if (tile === null || !entry || entry.updatedAt === null) return null;
  const thing = thingIn(entry.data, from!.thing!);
  if (typeof thing === 'string') return thing === 'gone' ? 'gone' : null;
  const stamp = stampOf(thing);
  return stamp === from!.stamp ? null : { thing, stamp };
}

/** "The tile says something else now", with what it says and the two answers to it. */
function TileSays({ fact, tiles, client, busy, onTakeOver, onRight }: { fact: NoteFactShown; tiles: ReadonlyMap<string, string>; client: BoardClient; busy: boolean; onTakeOver: ((tile: string) => void) | undefined; onRight: (stamp: string | null) => void }) {
  const from = tileIn(fact.source);
  const says = useTileSays(from && tiles.has(from.tile) ? from : null, client);
  if (!from || says === null) return null;
  const text = says === 'gone' ? '' : thingText(says.thing);
  return (
    <div className="knows-now knows-tile-says" data-testid="tile-says">
      <p className="field-hint">{says === 'gone' ? t('This is no longer in the tile.') : text ? t('The tile says something else now:') : t('The tile says something else now.')}</p>
      {text && (
        <p className="knows-text" dir="auto">
          {/* What somebody else's tile says is quoted, as their notes are. */}
          {from.tile.startsWith('@') ? t('“{text}”', { text }) : text}
        </p>
      )}
      <span className="knows-done-actions">
        {says !== 'gone' && onTakeOver && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => onTakeOver(from.tile)}>
            {t('Take it over')}
          </button>
        )}
        <button type="button" className="button button-small" disabled={busy} onClick={() => onRight(says === 'gone' ? null : says.stamp)}>
          {t('The note is right')}
        </button>
      </span>
    </div>
  );
}

const tileOf = (link: NoteLinkShown): string | null => (link.page === null ? (tileIn(link.to)?.tile ?? null) : null);

/** What a note is linked with, or depends on: a page, a tile of the board, or a page that somebody shows the person. A page that is not there is only named. */
function Link({ link, tiles, others, onOpen, onTile, onLook }: { link: NoteLinkShown; tiles: ReadonlyMap<string, string>; others: FromOthers; onOpen: (path: string) => void; onTile: (tile: string) => void; onLook: (owner: string, page: string) => void }) {
  const tile = tileOf(link);
  const theirs = pageOfOthers(others.now, farIn(link.to));
  const name = theirs?.page.title ?? (tile === null ? link.title : tiles.get(tile)) ?? link.to;
  const words: ReactNode = (
    <>
      <bdi>
        {link.needs ? t('Depends on {title}', { title: name }) : name}
        {tile !== null && <span className="sr-only">, {pageKind('tile')}</span>}
      </bdi>
      {(link.why || theirs) && <bdi className="knows-link-why">{[link.why, theirs && t('from {name}', { name: theirs.owner.name })].filter(Boolean).join(', ')}</bdi>}
    </>
  );
  const open = theirs ? () => onLook(theirs.owner.id, theirs.page.id) : link.page !== null ? () => onOpen(link.page!) : tile !== null ? () => onTile(tile) : null;
  return open === null ? (
    <span className="knows-link" data-missing="" title={t('There is no such page')}>
      {words}
    </span>
  ) : (
    <button type="button" className="knows-link" data-needs={link.needs ? '' : undefined} data-tile={tile ?? undefined} data-theirs={theirs ? '' : undefined} onClick={open}>
      {words}
    </button>
  );
}

function Edit({ label, text, now, hint, rows, max, busy, onText, onCancel, onSave }: { label: string; text: string; now: string | null; hint: string | null; rows: number; max?: number; busy: boolean; onText: (text: string) => void; onCancel: () => void; onSave: () => void }) {
  const hintId = useId();
  return (
    <form
      className="knows-edit"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      {now !== null && (
        <div className="knows-now">
          <p className="field-hint">{t('What it says now:')}</p>
          <p className="knows-text" dir="auto">
            {now}
          </p>
        </div>
      )}
      <textarea className="input" dir="auto" rows={rows} maxLength={max} value={text} aria-label={label} aria-describedby={hint ? hintId : undefined} autoFocus onChange={(event) => onText(event.target.value)} />
      {hint && (
        <p className="field-hint" id={hintId}>
          {hint}
        </p>
      )}
      <span className="knows-done-actions">
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy || text.trim() === ''}>
          {busy && <SpinnerIcon size={12} />} {t('Save')}
        </button>
      </span>
    </form>
  );
}

/** The instructions the builder wrote for the assistant's tile, or for the tiles of its folder, each with its switch. */
function BuilderWrote({ set, state, client }: { set: string; state: ClientState; client: BoardClient }) {
  const { playbooks, error } = usePlaybooks(client, state);
  const headingId = useId();
  const folder = state.board ? folderByKey(state.board.board.pinned, set) : null;
  const tiles = folder ? folder.subTiles.map((sub) => sub.widget) : [set];
  const theirs = playbooks?.filter((p) => tiles.includes(p.widget)) ?? [];
  return (
    <section className="share-section" aria-labelledby={headingId} data-testid="knows-instructions">
      <h3 className="share-heading" id={headingId}>
        {t('Instructions from your builder')}
      </h3>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : playbooks === null ? (
        <Loading />
      ) : theirs.length === 0 ? (
        <p className="field-hint">{t('None. Your builder writes them when a tile needs them.')}</p>
      ) : (
        theirs.map((playbook) => (
          <div key={playbook.widget} className="knows-instructions">
            {folder && <h4>{playbook.title}</h4>}
            <PlaybookBody playbook={playbook} state={state} client={client} />
          </div>
        ))
      )}
    </section>
  );
}
