// The tile of what the assistant knows (a widget.json of kind "memory"): the page draws it from the
// notes in the person's workspace, for the person alone. At rest it says what is new, with a small
// picture; opened, it shows one page in the middle, what that is linked with around it, and the page
// itself beside it, to be corrected there (Knows.tsx); or everything at once.
//
// - Every dot is a button with its page's name and kind, in the order of the list beside the picture,
//   and that list says what the picture says, so nobody needs the picture.
// - What a page is about shows by its form, never by a colour alone: a person is a circle with a letter,
//   everything else a square with a sign (memory-map.ts says where each stands).
// - A tile that notes come from, or name, is a dot too, drawn as a small tile, while the person has it on
//   their board. A press opens it, and closing it, or Back, leads to the picture as it was.
// - What others show the person of their notes stands beside it in a field of its own, with a broken outline
//   and the name of whose it is. It is to be looked at only (OthersNotes.tsx), and is nowhere at rest.
// - In the place of an opened notebook the same picture has the person's own notes too (NotebookGraph.tsx).
//   What they wrote has a thicker line, whether an assistant has a page of that name or not.
// - Nothing moves by itself. A page that is pressed slides to the middle once, where motion is wanted.
// - It is asked of the workspace when the tile comes into view and the workspace is there; a press asks
//   in any case, which wakes one that sleeps.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { BoardResponse, PageKind } from '../shared/index.ts';
import { isWaking, type BoardClient, type ClientState } from '../client.ts';
import { aboutHealth } from '../health-words.ts';
import { useToday } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { lite } from '../lite.ts';
import { around, atRest, byWeight, linksByGraph, newestPage, pageKey, skies, smallAround, tileKey, withOthers, withoutPage, withTiles, type Around, type Box, type KnownPage, type PageLink, type Pages, type SetKey, type Spot } from '../memory-map.ts';
import { pagesOf, useKnown, type Known } from '../memory-notes.ts';
import { noteKey, pageAt, withNotebook } from '../notebook.ts';
import { useOthersNotes } from '../others-notes.ts';
import { openFromTile } from '../sheet.ts';
import { Facts } from './Facts.tsx';
import { BackIcon, SearchIcon } from './icons.tsx';
import { KnowsDialog, NotePage } from './Knows.tsx';
import { noteFacts, OwnNoteShown, type Notebook } from './NotebookGraph.tsx';
import { conversationOf, DoneNotice, Loading, nameOfAssistant, nameOfSet, pageKind, tilesOnBoard, type Done } from './NoteParts.tsx';
import { PageOfOthers } from './OthersNotes.tsx';
import { checksCount, checksOf, offersTidying, TidyOffer, ToCheck, type ChecksOfSet } from './ToCheck.tsx';
import { useWaking, WaitingForWorkspace } from './Waking.tsx';

/** Neighbours in the picture, beside another graph, and in a narrow one, as on a phone. */
const AROUND = 8;
const AROUND_BESIDE = 6;
const AROUND_NARROW = 6;
const NARROW = 520;
const AROUND_REST = 5;
/** Found pages shown under the search field. */
const FOUND_MOST = 8;
/** Assistants up to this number stand side by side, more of them in a list to choose from. */
const SIDE_BY_SIDE = 3;

const NO_NOTES: Notebook['notes'] = [];

interface MemoryProps {
  client: BoardClient;
  board: BoardResponse;
  state: ClientState;
}

/** Why there is nothing to ask for here, or null where there is: the tile is of a board with a workspace. */
function withoutAssistant(board: BoardResponse, state: ClientState): string | null {
  if (board.mode !== 'server') return t('What your assistant knows needs a server with accounts.');
  return state.workspaceMode === 'hub' ? t('This tile shows what your assistant knows. There is one when your board has an AI.') : null;
}

const onlyOlder = (known: Known): boolean => [...(known.outlines?.values() ?? [])].some((outline) => outline.entries.length > 0);

/** Whether the element is in view, or near enough to be in a moment. */
function useInView(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((records) => setSeen(records.at(-1)?.isIntersecting === true), { rootMargin: '120px 0px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return seen;
}

/** The element's size, whole pixels, as it is drawn and whenever it changes. */
function useSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const [width, height] = [Math.round(element.clientWidth), Math.round(element.clientHeight)];
      setSize((old) => (old && old.width === width && old.height === height ? old : { width, height }));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

// --- a page's mark --------------------------------------------------------------------------------

const SIGNS: Record<Exclude<PageKind, 'person'> | 'note', string> = {
  place: 'M4 11l8-7 8 7M6.5 9.5V20h11V9.5M10.5 20v-5h3v5',
  plan: 'M6 21V4M6 5h11l-2.5 4L17 13H6',
  habit: 'M19 12a7 7 0 1 1-2.2-5.1M19.5 3.5v4h-4',
  topic: 'M5 6h14M5 12h14M5 18h8',
  note: 'M6.5 3.5h7l4 4v13h-11zM13.5 3.5v4h4M9.5 12h5M9.5 15.5h5',
};

/** What a page is about, by its form: a circle with the first letter of the name, or a square with a sign. A tile is a small tile with its bar, and the person's own note has the sign of its folder. */
function Mark({ page }: { page: Pick<KnownPage, 'kind' | 'title' | 'note'> }) {
  return (
    <span className="memory-mark" data-kind={page.kind} data-own={page.note ? '' : undefined} aria-hidden="true">
      {page.kind === 'person' ? (
        ([...page.title.trim()][0]?.toLocaleUpperCase() ?? '?')
      ) : page.kind === 'note' && page.note?.icon ? (
        <span className="memory-icon">{page.note.icon}</span>
      ) : page.kind === 'tile' ? null : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
          <path d={SIGNS[page.kind]} />
        </svg>
      )}
    </span>
  );
}

/** A mark grows a little with every page it is linked with, up to seven. */
const markSize = (page: KnownPage, least: number): number => least + 2 * Math.min(7, page.links.length);
const place = (at: Spot, unit: '%' | 'px', size?: number) => ({ left: `${at.x}${unit}`, top: `${at.y}${unit}`, ...(size ? { '--mark': `${size}px` } : {}) }) as CSSProperties;
const called = (page: KnownPage): string => [page.title, pageKind(page.kind), page.note && page.kind !== 'note' && t('Your note'), page.of && t('Notes of {name}', { name: page.of.name })].filter(Boolean).join(', ');

// --- at rest --------------------------------------------------------------------------------------

/** The day it is where the person is, as the notes write days. */
function dayOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** "3 new this week, 1 to check"; without anything new how many pages there are. */
function countText(fresh: number, check: number, pages: number): string {
  const first = fresh > 0 ? t('{n} new this week', { n: fresh }) : t('{n} page|{n} pages', { n: pages });
  return check > 0 ? `${first}, ${t('{n} to check', { n: check })}` : first;
}

/** What the person has to decide, of each assistant's notes that have anything. */
const checksIn = (known: Known): ChecksOfSet[] => [...(known.outlines ?? [])].flatMap(([set, outline]) => checksOf(set, outline));

/** What the tile says at rest: why there is nothing (`quiet`), or its line, its count, and all of it in one line. */
function useRest({ client, board, state }: MemoryProps, active: boolean) {
  const none = withoutAssistant(board, state);
  const known = useKnown(client, { active: none === null && active && board.workspace?.online === true, line: true });
  const today = dayOf(useToday());
  const rest = useMemo(() => atRest(known.pages, today), [known.pages, today]);
  const quiet =
    none ??
    (known.outlines
      ? known.pages.size > 0
        ? null
        : onlyOlder(known)
          ? t('Your assistant has older notes. Open the tile to see them.')
          : t('It fills as you talk with your assistant.')
      : board.workspace?.online
        ? (known.error ?? t('Loading…'))
        : isWaking(board.workspace)
          ? t('Your AI is starting.')
          : t('Your AI is offline.'));
  const short = [rest.fresh > 0 ? t('{n} new', { n: rest.fresh }) : t('{n} page|{n} pages', { n: known.pages.size }), rest.names.slice(0, 3).join(', ')].filter(Boolean).join(': ');
  return { quiet, waits: none === null && !known.outlines, line: known.line, pages: rest.pages, count: countText(rest.fresh, checksCount(checksIn(known)), known.pages.size), short };
}

/** The tiles that may be named on the board: the person's own, and none that is about their health. */
const tilesAtRest = (board: BoardResponse): ReadonlyMap<string, string> => new Map([...tilesOnBoard(board)].filter(([name, title]) => !name.startsWith('@') && !aboutHealth(title)));

/** The tile on the board. A press anywhere on it opens it, as its title does, which the keyboard has. */
export function MemoryRest({ onOpen, ...props }: MemoryProps & { onOpen: (() => void) | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const { quiet, waits, line, pages, count, short } = useRest(props, useInView(ref));
  const all = useMemo(() => withTiles(pages, tilesAtRest(props.board)), [pages, props.board]);
  const about = all.get(((line && pages.get(line.page)) ?? newestPage(pages))?.key ?? '');
  return (
    <div className="memory-rest" ref={ref} data-opens={onOpen ? '' : undefined} data-testid="memory-rest" onClick={onOpen}>
      {quiet !== null ? (
        <p className="memory-quiet" role={waits ? 'status' : undefined}>
          {quiet}
        </p>
      ) : (
        <>
          {line && (
            <p className="memory-line" dir="auto">
              {line.text}
            </p>
          )}
          {about && <SmallPicture around={smallAround(all, about, AROUND_REST)} />}
          <p className="memory-count">{count}</p>
          {/* Where the tile is only a line high. */}
          <p className="memory-short">{short}</p>
        </>
      )}
    </div>
  );
}

/** One line of a board that is a list (Tile.tsx, `line`): the same in one line. It asks for nothing itself, the tile in the line does. */
export function MemoryLine(props: MemoryProps) {
  const { quiet, short } = useRest(props, false);
  return <p className="tile-line-words">{quiet ?? short}</p>;
}

const Line = ({ from, to, className }: { from: Spot; to: Spot; className?: string }) => <line className={className} x1={`${from.x}%`} y1={`${from.y}%`} x2={`${to.x}%`} y2={`${to.y}%`} />;

/** A picture to look at, not to press. */
export function SmallPicture({ around: { centre, neighbours, sides, ...middle } }: { around: Around }) {
  return (
    <div className="memory-small" aria-hidden="true">
      <svg className="memory-lines">
        {sides.map(({ from, to }, index) => (
          <Line key={index} className="memory-side" from={from} to={to} />
        ))}
        {neighbours.map((one) => (
          <Line key={one.page.key} from={middle} to={one} />
        ))}
      </svg>
      {neighbours.map((one) => (
        <span key={one.page.key} className="memory-dot" data-kind={one.page.kind} data-name={one.above ? 'above' : 'below'} style={place(one, '%')}>
          <Mark page={one.page} />
          <bdi className="memory-name">{one.page.title}</bdi>
        </span>
      ))}
      <span className="memory-dot" data-kind={centre.kind} data-centre="" data-name="below" style={place(middle, '%')}>
        <Mark page={centre} />
        <bdi className="memory-name">{centre.title}</bdi>
      </span>
    </div>
  );
}

// --- opened ---------------------------------------------------------------------------------------

type View = 'one' | 'all' | 'check';

/** Where the person is in the opened tile. */
interface Place {
  /** Whose notes: undefined is everybody's. */
  set: SetKey | undefined;
  at: string | null;
  before: readonly string[];
  view: View;
  /** The tile that was pressed. */
  tile: string;
}

/**
 * Where the person was when they opened another tile from here, for the way back to it. The browser keeps
 * a number with its entry and nothing of the notes; the place is this page's alone, and gone with it.
 */
const left = new WeakMap<BoardClient, { entry: number; place: Place }>();
const PLACE_ENTRY = 'memoryPlace';

function leave(client: BoardClient, place: Place): void {
  const entry = Date.now();
  left.set(client, { entry, place });
  const state: unknown = window.history.state;
  window.history.replaceState({ ...(typeof state === 'object' ? state : null), [PLACE_ENTRY]: entry }, '');
}

function placeLeft(client: BoardClient): Place | null {
  const state = window.history.state as Record<string, unknown> | null;
  const kept = left.get(client);
  return kept && state?.[PLACE_ENTRY] === kept.entry ? kept.place : null;
}

/** The person closed the picture themselves: it begins anew the next time. */
export function forgetPlace(client: BoardClient): void {
  left.delete(client);
}

/** The notes of the person's own as a choice among whose notes are shown; no set has such a key. */
const NOTEBOOK = '#notebook';

/** The tile opened: the picture, and the page in its middle. `notebook`: it stands in the place of one, with its notes too. */
export function MemoryOpen({ client, board, state, notebook }: MemoryProps & { notebook?: Notebook }) {
  const none = withoutAssistant(board, state);
  const known = useKnown(client, { active: none === null, line: false });
  const others = useOthersNotes(client, none === null && state.actor === null);
  const waking = useWaking(client);
  const [was] = useState(() => placeLeft(client));
  // Whose notes: undefined is everybody's.
  const [set, setSet] = useState<SetKey | undefined>(was?.set);
  const [at, setAt] = useState<string | null>(was?.at ?? (notebook?.at ? noteKey(notebook.at) : null));
  const [before, setBefore] = useState<readonly string[]>(was?.before ?? []);
  const [view, setView] = useState<View>(was?.view ?? (notebook && notebook.at === null ? 'all' : 'one'));
  /** The page whose name takes the focus as soon as it is in the middle. */
  const [focus, setFocus] = useState<{ key: string } | null>(null);
  const [done, setDone] = useState<{ at: string; set: SetKey; done: Done } | null>(null);
  const [gone, setGone] = useState<{ page: string; read: Known['outlines'] } | null>(null);
  const [older, setOlder] = useState<{ set: SetKey } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const chatsKnown = state.tileChats !== null;
  useEffect(() => {
    if (!chatsKnown && none === null) void client.loadTileChats().catch(() => {});
  }, [client, chatsKnown, none]);

  const pages = useMemo(() => {
    const own = pagesOf(known.pages, set === NOTEBOOK ? '' : set);
    // A page the person deleted is gone at once, before the notes are read again.
    return gone && gone.read === known.outlines ? withoutPage(own, gone.page) : own;
  }, [known.pages, known.outlines, set, gone]);
  const from = set === NOTEBOOK ? undefined : others.now?.from;
  const notes = notebook && (set === undefined || set === NOTEBOOK) ? notebook.notes : NO_NOTES;
  /** The person's own: what the assistants know, and what they wrote themselves. */
  const own = useMemo(() => withNotebook(pages, notes), [pages, notes]);
  const all = useMemo(() => withOthers(withNotebook(withTiles(pages, tilesOnBoard(board)), notes), from ?? []), [pages, notes, board, from]);
  const count = useMemo(() => [...all.values()].filter((page) => page.of).length, [all]);
  // The page in the middle may be gone since, or not be this assistant's, or no longer be shown.
  const asked = at !== null ? pageAt(all, at) : undefined;
  const centre = (asked?.kind !== 'tile' ? asked : undefined) ?? all.get(newestPage(own)?.key ?? '') ?? [...all.values()].filter((page) => page.of).sort(byWeight)[0];
  const openTile = (tile: string) => {
    if (tile === notebook?.tile) return notebook.onClose();
    leave(client, { set, at: centre?.key ?? null, before, view, tile });
    openFromTile(board.board.pinned, tile);
  };
  // Back from a tile the focus is on it again, as soon as it is there.
  const awaited = useRef(was);
  useEffect(() => {
    if (!awaited.current) return;
    const moved = awaited.current.at !== at || awaited.current.view !== view;
    const dot = moved ? null : root.current?.querySelector<HTMLElement>(`button[data-page="${CSS.escape(tileKey(awaited.current.tile))}"]`);
    dot?.focus({ preventScroll: true });
    if (moved || dot) awaited.current = null;
  });
  /** Another page to the middle; from the list or a field its name takes the focus, from the picture the dot keeps it. */
  const go = useCallback(
    (key: string, { focus = true, back = false }: { focus?: boolean; back?: boolean } = {}) => {
      if (!back && centre && centre.key !== key) setBefore((keys) => [...keys, centre.key].slice(-50));
      setAt(key);
      setView('one');
      if (centre?.key !== key) setDone((one) => (one?.at === key ? one : null));
      setFocus(focus ? { key } : null);
    },
    [centre],
  );
  // A page put back is in the middle only once the notes were read again.
  const shownKey = view === 'one' ? centre?.key : undefined;
  useEffect(() => {
    if (!focus || focus.key !== shownKey) return;
    root.current?.querySelector<HTMLElement>('.knows-page-head h3')?.focus({ preventScroll: true });
    setFocus(null);
  }, [focus, shownKey]);
  const back = [...before].reverse().find((key) => all.has(key) && key !== centre?.key);

  const sets = [...(known.outlines?.entries() ?? [])].filter(([, outline]) => outline.entries.some((entry) => entry.page)).map(([key]) => key);
  const checks = checksIn(known).filter((one) => set === undefined || one.set === set);
  const toCheck = checksCount(checks);
  const olderSets = [...(known.outlines?.entries() ?? [])].filter(([key, outline]) => (set === undefined || set === key) && (outline.entries.some((entry) => !entry.page) || outline.left.length > 0));
  const toNotes = notebook && (
    <button type="button" className="button memory-back" onClick={notebook.onClose}>
      <BackIcon size={14} /> {t('Notes#back')}
    </button>
  );
  // Who has written here: the person, each assistant.
  const several = sets.length + (notebook && notebook.notes.length > 0 ? 1 : 0) > 1;
  if (none !== null && !notebook) return <div className="memory"><p className="memory-empty">{none}</p></div>;
  if (own.size === 0 && (known.outlines === null || (sets.length === 0 && count === 0))) {
    return (
      <div className="memory" ref={root}>
        {toNotes && <div className="memory-tools">{toNotes}</div>}
        <div className="memory-empty">
          {none !== null ? (
            <p>{t('No notes yet. Write one, and it shows here.')}</p>
          ) : known.error ? (
            <>
              <p className="form-error" role="alert">
                {known.error}
              </p>
              <button type="button" className="button" onClick={known.again}>
                {t('Try again')}
              </button>
            </>
          ) : known.outlines === null ? (
            waking ? <WaitingForWorkspace /> : <Loading />
          ) : (
            <>
              <p>{olderSets.length > 0 ? t('Your assistant has notes from before there were pages. It can sort them into pages that are linked with each other; then you see them here.') : t('It fills as you talk with your assistant.')}</p>
              {olderSets.map(([key]) => (
                <button key={key ?? ''} type="button" className="button" onClick={() => setOlder({ set: key })}>
                  {key === null ? t('Older notes') : t('Older notes of “{title}”', { title: nameOfSet(state, key) })}
                </button>
              ))}
            </>
          )}
        </div>
        {older && <KnowsDialog set={older.set} client={client} onClose={() => setOlder(null)} />}
      </div>
    );
  }
  return (
    <div className="memory" ref={root} data-testid="memory" data-view={view}>
      <div className="memory-tools">
        {toNotes}
        <Find pages={all} state={state} hint={notebook ? t('Find a note, a person or a plan') : t('Find a person, a place or a plan')} several={set === undefined && sets.length > 1} onGo={go} />
        {several && (
          <Whose
            sets={sets}
            own={notebook !== undefined && notebook.notes.length > 0}
            chosen={set}
            state={state}
            onChoose={(to) => {
              setSet(to);
              setDone(null);
            }}
          />
        )}
        <span className="memory-views">
          {(toCheck > 0 || view === 'check') && (
            <button type="button" className="button" aria-pressed={view === 'check'} data-testid="memory-check" onClick={() => setView(view === 'check' ? 'one' : 'check')}>
              {t('To check')} {toCheck > 0 && <span className="to-check-count">{toCheck}</span>}
            </button>
          )}
          <button type="button" className="button" onClick={() => setView(view === 'one' ? 'all' : 'one')}>
            {view === 'one' ? t('Everything at once') : t('One page at a time')}
          </button>
        </span>
      </div>
      {known.error && (
        <p className="form-error memory-trouble" role="alert">
          {known.error}
        </p>
      )}
      {/* The person's own notes are here at once, while a workspace that sleeps takes its time. */}
      {none === null && known.outlines === null && !known.error && (
        <p className="field-hint memory-trouble" role="status">
          {t('What your assistant knows is on its way.')}
        </p>
      )}
      <TidyOffer offer={known.outlines !== null && offersTidying(known.outlines)} state={state} client={client} />
      {view === 'check' ? (
        <section className="memory-checks" aria-label={t('To check')}>
          <ToCheck
            key={set === undefined ? '*' : (set ?? '')}
            sets={checks}
            several={set === undefined && sets.length > 1}
            state={state}
            client={client}
            onOpen={(of, path) => {
              const key = pageKey(of, path);
              if (pages.has(key)) go(key);
              else setOlder({ set: of });
            }}
          />
        </section>
      ) : !centre ? (
        <p className="memory-empty">{t('It fills as you talk with your assistant.')}</p>
      ) : view === 'all' ? (
        <Everything pages={all} own={own.size} others={from ?? []} onGo={(key) => go(key)} onTile={openTile} />
      ) : (
        <div className="memory-parts">
          <Picture pages={all} centre={centre} onGo={(key) => go(key, { focus: key === centre.key })} onTile={openTile} back={back === undefined ? undefined : () => (setBefore(before.slice(0, before.lastIndexOf(back))), go(back, { back: true }))} root={root} />
          <div className="memory-page">
            {done && <DoneNotice done={done.done} conversation={conversationOf(state, done.set)} client={client} onDone={() => (setDone(null), setGone(null))} />}
            {centre.of ? (
              <PageOfOthers
                key={centre.key}
                client={client}
                owner={centre.of}
                page={centre.path}
                links={<Links pages={all} page={centre} onGo={go} onTile={openTile} />}
                own={[...pages.values()].sort((a, b) => a.title.localeCompare(b.title))}
                linked={centre.links.map((link) => link.to)}
                whose={(page) => (sets.length > 1 ? nameOfAssistant(state, page.set) : null)}
              />
            ) : centre.kind === 'note' ? (
              <div className="knows-page">
                <div className="knows-page-head">
                  <h3 dir="auto" tabIndex={-1}>
                    {centre.title}
                  </h3>
                  <Facts className="knows-entry-meta" of={[pageKind('note'), ...noteFacts(centre.note!)]} />
                </div>
                <OwnNoteShown note={centre.note!} titled={false} onOpen={notebook!.onOpen} />
                <Links pages={all} page={centre} onGo={go} onTile={openTile} />
              </div>
            ) : (
              <NotePage
                key={centre.key}
                set={centre.set}
                path={centre.path}
                state={state}
                client={client}
                beside={{
                  title: centre.title,
                  kind: centre.kind as PageKind,
                  whose: sets.length > 1 ? nameOfAssistant(state, centre.set) : null,
                  news: state.notesNews,
                  links: <Links pages={all} page={centre} onGo={go} onTile={openTile} />,
                  own: centre.note && notebook && <OwnNoteShown note={centre.note} titled onOpen={notebook.onOpen} />,
                }}
                onOpen={(path) => {
                  if (path !== null) return go(pageKey(centre.set, path));
                  setGone({ page: centre.key, read: known.outlines });
                  setAt(back ?? null);
                }}
                onDone={(what) => setDone({ at: centre.key, set: centre.set, done: what })}
                // The chat stands beside the opened tile.
                onChat={(run) => client.showAnswer(run.conversation, run.message!)}
                onTile={openTile}
              />
            )}
            {olderSets.map(([key]) => (
              <button key={key ?? ''} type="button" className="button button-small memory-older" onClick={() => setOlder({ set: key })}>
                {key === null ? t('Older notes') : t('Older notes of “{title}”', { title: nameOfSet(state, key) })}
              </button>
            ))}
          </div>
        </div>
      )}
      {older && <KnowsDialog set={older.set} client={client} onClose={() => setOlder(null)} />}
    </div>
  );
}

/** Whose notes the picture shows. */
function Whose({ sets, own = false, chosen, state, onChoose }: { sets: readonly SetKey[]; own?: boolean; chosen: SetKey | undefined; state: ClientState; onChoose: (set: SetKey | undefined) => void }) {
  const name = useId();
  const choices: { key: string; set: SetKey | undefined; label: string }[] = [{ key: '*', set: undefined, label: t('Everything#notes') }, ...(own ? [{ key: NOTEBOOK, set: NOTEBOOK, label: t('Your notes') }] : []), ...sets.map((set) => ({ key: set ?? '', set, label: own && set === null && sets.length === 1 ? t('Your assistant') : nameOfAssistant(state, set) }))];
  if (choices.length > SIDE_BY_SIDE + 1) {
    return (
      <select className="input memory-whose" aria-label={t('Whose notes')} value={choices.find((choice) => choice.set === chosen)?.key} onChange={(event) => onChoose(choices.find((choice) => choice.key === event.target.value)?.set)}>
        {choices.map((choice) => (
          <option key={choice.key} value={choice.key}>
            {choice.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="segmented segmented-wrap memory-whose" role="radiogroup" aria-label={t('Whose notes')}>
      {choices.map((choice) => (
        <label key={choice.key}>
          <input type="radio" name={name} checked={choice.set === chosen} onChange={() => onChoose(choice.set)} />
          <span dir="auto">{choice.label}</span>
        </label>
      ))}
    </div>
  );
}

/** The field that finds a page by its name or its first words. */
function Find({ pages, state, hint, several, onGo }: { pages: Pages; state: ClientState; hint: string; several: boolean; onGo: (key: string) => void }) {
  const [query, setQuery] = useState('');
  const list = useId();
  const wanted = query.trim().toLocaleLowerCase();
  const found = wanted ? [...pages.values()].filter((page) => page.kind !== 'tile' && `${page.title}\n${page.about}\n${page.note?.text ?? ''}`.toLocaleLowerCase().includes(wanted)).sort((a, b) => Number(b.title.toLocaleLowerCase().startsWith(wanted)) - Number(a.title.toLocaleLowerCase().startsWith(wanted)) || byWeight(a, b)) : [];
  const open = (page: KnownPage) => {
    setQuery('');
    onGo(page.key);
  };
  return (
    <form
      className="memory-find"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (found[0]) open(found[0]);
      }}
      onKeyDown={(event) => {
        // Escape leaves the search first, and the tile only with the next press.
        if (event.key !== 'Escape' || !query) return;
        event.preventDefault();
        event.stopPropagation();
        setQuery('');
        event.currentTarget.querySelector('input')?.focus();
      }}
    >
      <SearchIcon size={14} />
      <input className="input" type="search" value={query} placeholder={hint} aria-label={hint} aria-controls={wanted ? list : undefined} onChange={(event) => setQuery(event.target.value)} />
      {wanted && (
        <div className="memory-found" id={list}>
          <p className="sr-only" role="status">
            {t('{n} page|{n} pages', { n: found.length })}
          </p>
          {found.length === 0 ? (
            <p className="field-hint">{t('No page has these words.')}</p>
          ) : (
            <ul className="knows-list">
              {found.slice(0, FOUND_MOST).map((page) => (
                <li key={page.key}>
                  <button type="button" className="knows-entry" onClick={() => open(page)}>
                    <span className="knows-entry-title" dir="auto">
                      {page.title}
                    </span>
                    <Facts className="knows-entry-meta" of={[pageKind(page.kind), page.of ? t('Notes of {name}', { name: page.of.name }) : several && nameOfAssistant(state, page.set)]} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}

/**
 * An arrow on the line, `share` of the way along it, where no mark and no name covers it: its place and its
 * turn, towards the page the other depends on.
 */
function arrow(from: { x: number; y: number }, to: { x: number; y: number }, share: number): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  return `translate(${(from.x + (to.x - from.x) * share).toFixed(1)} ${(from.y + (to.y - from.y) * share).toFixed(1)}) rotate(${((angle * 180) / Math.PI).toFixed(1)})`;
}

const ARROW = 'M-7-6 5 0-7 6z';

/** Which of the two depends on the other, on the line between them. */
function Arrows({ needs, from, to }: { needs: PageLink['needs']; from: Spot; to: Spot }) {
  return (
    <>
      {(needs === 'it' || needs === 'both') && <path className="memory-arrow" d={ARROW} transform={arrow(from, to, needs === 'both' ? 0.68 : 0.58)} />}
      {(needs === 'this' || needs === 'both') && <path className="memory-arrow" d={ARROW} transform={arrow(to, from, needs === 'both' ? 0.52 : 0.45)} />}
    </>
  );
}

/** The field of another graph, with whose it is. Every dot in it says so itself. */
function TheirField({ box, of }: { box: Box; of: { name: string } | null }) {
  return (
    <div className="memory-theirs" aria-hidden="true" data-own={of ? undefined : ''} style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}>
      <bdi>{of ? t('Notes of {name}', { name: of.name }) : t('Your notes')}</bdi>
    </div>
  );
}

/** One page in the middle and what it is linked with around it. */
function Picture({ pages, centre, onGo, onTile, back, root }: { pages: Pages; centre: KnownPage; onGo: (key: string) => void; onTile: (tile: string) => void; back: (() => void) | undefined; root: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useSize(ref);
  const narrow = size !== null && size.width < NARROW;
  const shown = useMemo(() => {
    const beside = around(pages, centre, narrow ? AROUND_NARROW : AROUND_BESIDE, narrow ? 'narrow' : 'wide');
    return beside.fields.length > 0 ? beside : around(pages, centre, narrow ? AROUND_NARROW : AROUND);
  }, [pages, centre, narrow]);
  useSlide(ref, centre.key);
  const px = (at: { x: number; y: number }) => ({ x: (at.x / 100) * (size?.width ?? 0), y: (at.y / 100) * (size?.height ?? 0) });
  const middle = px(shown);
  return (
    <section className="memory-picture" aria-label={t('“{title}” and what it is linked with', { title: centre.title })} data-testid="memory-picture" data-fields={shown.fields.length > 0 ? '' : undefined}>
      <div className="memory-ways">
        {back && (
          <button type="button" className="knows-back" onClick={back}>
            <BackIcon size={13} /> {t('Back')}
          </button>
        )}
        {shown.more > 0 && (
          <button type="button" className="button button-small memory-more" onClick={() => root.current?.querySelectorAll<HTMLElement>('.memory-links .knows-entry')[shown.next]?.focus()}>
            {t('+ {n} more', { n: shown.more })}
          </button>
        )}
      </div>
      <div className="memory-field" ref={ref}>
        {size && (
          <>
            {shown.frame && <TheirField box={shown.frame} of={centre.of!} />}
            {shown.fields.map((field) => (
              <TheirField key={field.of?.handle ?? ''} box={field} of={field.of} />
            ))}
            <svg className="memory-lines" aria-hidden="true" key={centre.key}>
              {shown.sides.map(({ from, to, far }, index) => (
                <Line key={index} className={far ? 'memory-side memory-far' : 'memory-side'} from={from} to={to} />
              ))}
              {shown.fields.flatMap((field) =>
                field.neighbours.map(({ page, link, ...at }) => link && (
                  <g key={page.key}>
                    <Line className="memory-far" from={shown} to={at} />
                    <Arrows needs={link.needs} from={middle} to={px(at)} />
                  </g>
                )),
              )}
              {shown.neighbours.map((one) => {
                return (
                  <g key={one.page.key}>
                    {one.behind.map((dot, index) => (
                      <g key={index}>
                        <Line className="memory-side" from={one} to={dot} />
                        <circle className="memory-behind" cx={`${dot.x}%`} cy={`${dot.y}%`} r="4" />
                      </g>
                    ))}
                    <Line from={shown} to={one} />
                    <Arrows needs={one.link.needs} from={middle} to={px(one)} />
                  </g>
                );
              })}
            </svg>
            {/* One list, by the page: the dot that was pressed is the one in the middle then, and keeps the focus. */}
            {[{ page: centre, above: false, x: shown.x, y: shown.y }, ...shown.neighbours, ...shown.fields.flatMap((field) => field.neighbours.map((one) => ({ ...one, above: false })))].map(({ page, above, ...at }) => {
              const isCentre = page === centre;
              return (
                <button
                  key={page.key}
                  type="button"
                  className="memory-dot"
                  data-kind={page.kind}
                  data-page={page.key}
                  data-theirs={page.of ? '' : undefined}
                  data-centre={isCentre ? '' : undefined}
                  data-name={above ? 'above' : 'below'}
                  style={place(at, '%', markSize(page, isCentre ? 58 : 34))}
                  aria-label={called(page)}
                  aria-current={isCentre || undefined}
                  onClick={() => (page.kind === 'tile' ? onTile(page.path) : onGo(page.key))}
                >
                  <Mark page={page} />
                  <bdi className="memory-name">{page.title}</bdi>
                </button>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Another page comes to the middle: what both pictures show slides from where it stood to where it
 * stands, once, and what is new appears. Not with reduced motion, nor in lite drawing.
 */
function useSlide(ref: RefObject<HTMLElement | null>, centre: string): void {
  const stood = useRef(new Map<string, { left: number; top: number }>());
  const last = useRef(centre);
  useLayoutEffect(() => {
    const from = stood.current;
    const now = new Map<string, { left: number; top: number }>();
    const moves = last.current !== centre && !lite && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    last.current = centre;
    for (const dot of ref.current?.querySelectorAll<HTMLElement>('.memory-dot') ?? []) {
      const at = { left: dot.offsetLeft, top: dot.offsetTop };
      now.set(dot.dataset.page!, at);
      if (!moves) continue;
      const old = from.get(dot.dataset.page!);
      const start = old && `${old.left - at.left}px ${old.top - at.top}px`; // i18n-ignore
      dot.animate(start ? { translate: [start, '0 0'] } : { opacity: [0, 1] }, { duration: 260, easing: 'ease-out' });
    }
    if (moves) for (const lines of ref.current?.querySelectorAll('.memory-lines') ?? []) lines.animate({ opacity: [0, 0, 1] }, { duration: 340 });
    stood.current = now;
  });
}

/** All the picture says, in words: every page this one is linked with, why, and which depends on which; those of another graph by themselves. */
function Links({ pages, page, onGo, onTile }: { pages: Pages; page: KnownPage; onGo: (key: string) => void; onTile: (tile: string) => void }) {
  const heading = useId();
  return linksByGraph(pages, page).map(({ of, same, links }, index) => (
    <div key={same ? '' : `@${of?.handle ?? ''}`} className="memory-links">
      <h4 id={`${heading}-${index}`}>{same ? t('Linked with') : of ? t('Linked with notes of {name}', { name: of.name }) : t('Linked with your notes')}</h4>
      {links.length === 0 ? (
        <p className="field-hint">{t('Nothing yet.')}</p>
      ) : (
        <ul className="knows-list" aria-labelledby={`${heading}-${index}`}>
          {links.map((link) => {
            const other = pages.get(link.to)!;
            return (
              <li key={link.to}>
                <button type="button" className="knows-entry" data-kind={other.kind} data-page={link.to} data-theirs={other.of ? '' : undefined} onClick={() => (other.kind === 'tile' ? onTile(other.path) : onGo(link.to))}>
                  <Mark page={other} />
                  <span className="knows-entry-title" dir="auto">
                    {other.title}
                    <span className="sr-only">, {pageKind(other.kind)}</span>
                  </span>
                  {link.why.length > 0 && (
                    <span className="knows-entry-meta" dir="auto">
                      {link.why.join(', ')}
                    </span>
                  )}
                  <Facts className="knows-entry-about" of={[needsText(link, page), Boolean(link.facts) && t('{n} note comes from it|{n} notes come from it', { n: link.facts! })]} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  ));
}

function needsText(link: PageLink, page: KnownPage): string | null {
  if (link.needs === 'it') return t('“{title}” depends on this', { title: page.title });
  if (link.needs === 'this') return t('Depends on “{title}”', { title: page.title });
  return link.needs === 'both' ? t('Each depends on the other') : null;
}

/** Every page as a dot, for looking; a press leads to the page, or opens the tile. What others show has a field of its own for each of them. */
function Everything({ pages, own, others, onGo, onTile }: { pages: Pages; own: number; others: readonly { owner: { name: string }; pages: readonly unknown[] }[]; onGo: (key: string) => void; onTile: (tile: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  const size = useSize(ref);
  // Its height is its own doing: only the width and the room there was at first decide.
  const room = useRef<number | null>(null);
  if (size && room.current === null) room.current = Math.max(360, Math.min(size.height, 1200));
  const width = size?.width ?? 0;
  const all = useMemo(() => (width > 0 ? skies(pages, width, room.current ?? 360) : null), [pages, width]);
  const at = useMemo(() => new Map(all?.stars.map((star) => [star.page.key, star])), [all]);
  return (
    <section className="memory-sky" ref={ref} aria-label={t('Everything at once')} data-testid="memory-sky">
      {all && (
        <>
          {others.length > 0 && (
            <p className="field-hint">
              {[t('{n} page of yours|{n} pages of yours', { n: own }), ...others.map(({ owner, pages: theirs }) => t('{n} that {name} shows you', { n: theirs.length, name: owner.name }))].join(', ')}
            </p>
          )}
          <div className="memory-sky-field" style={{ height: `${all.height}px` }}>
            {all.fields.map((field) => (
              <div key={field.of.handle} className="memory-theirs" aria-hidden="true" style={{ top: `${field.y}px`, height: `${field.height}px` }}>
                <bdi>{t('Notes of {name}', { name: field.of.name })}</bdi>
              </div>
            ))}
            <svg className="memory-lines" aria-hidden="true">
              {all.stars.flatMap((star) =>
                star.page.links.flatMap(({ to }) => {
                  const other = at.get(to);
                  return other && star.page.key < to ? [<line key={`${star.page.key}\n${to}`} className={star.page.of?.handle === other.page.of?.handle ? 'memory-side' : 'memory-far'} x1={star.x} y1={star.y} x2={other.x} y2={other.y} />] : [];
                }),
              )}
            </svg>
            {all.stars.map((star) => (
              <button key={star.page.key} type="button" className="memory-dot memory-star" data-kind={star.page.kind} data-page={star.page.key} data-theirs={star.page.of ? '' : undefined} data-name={star.named ? 'below' : 'hover'} style={place(star, 'px', markSize(star.page, 14))} aria-label={called(star.page)} onClick={() => (star.page.kind === 'tile' ? onTile(star.page.path) : onGo(star.page.key))}>
                <Mark page={star.page} />
                <bdi className="memory-name">{star.page.title}</bdi>
              </button>
            ))}
          </div>
          {all.more > 0 && <p className="field-hint">{t('{n} more page is not in the picture. Find it by its name.|{n} more pages are not in the picture. Find them by their names.', { n: all.more })}</p>}
        </>
      )}
    </section>
  );
}
