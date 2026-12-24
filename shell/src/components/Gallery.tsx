// /gallery: what a board can hold, to take from and to get ideas
// from. Four kinds of card: what people of this server offered (first), the starters that come with
// the product, the ideas of the galleries this server follows (each marked with its gallery), and
// ideas in words, which are a request in a person's words without code. A card of an entry or a
// starter shows the widget itself, live, fed with its example (preview.ts answers it and nothing
// else does); at most 12 are live at once, and only near the visible part of the page. The search
// field asks the hub (GET /api/library?q=); ideas are filtered by their words here. On a hub with
// the gallery's App, the person's own card says where its proposal for everyone stands.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { BoardResponse, GalleryIdea, LibraryEntry, LibraryEntryFull, ProposalView, TakenTile, ThemeTokens } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { HubError, errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { canShareWithEveryone, changeRequest, entriesFor, ideasFor, needsWorkspace, proposalStateText, type GalleryFilter } from '../gallery.ts';
import { chosenTile, forgetChosenTile } from '../chosen-tile.ts';
import { saidText } from '../i18n/said.ts';
import { showWhenThere } from '../show-place.ts';
import { linkTo, navigate } from '../hooks.ts';
import { language, t, useLanguage, type Language } from '../i18n/index.ts';
import { BackToBoard, EditNotice, firstSteps, openSettingsFrom, ToTop, TopBar } from './Chrome.tsx';
import { usePageChat } from './Chat.tsx';
import { PageFoot } from './Foot.tsx';
import { CardFace, GalleryFilters, GallerySection, useLivePreviews } from './GalleryCards.tsx';
import { hasAssistantHere } from './Knows.tsx';
import { MemoryCard, memoryFits } from './MemoryCard.tsx';
import { ScriptCard, scriptFits } from './Script.tsx';
import { CheckIcon, PlugIcon, SearchIcon, SpinnerIcon, SparkIcon } from './icons.tsx';
import { BarOrnament } from './Ornament.tsx';
import { ActingBanner } from './PageAccounts.tsx';
import { problemPlace, takeBackError } from './ShareCopies.tsx';
import { useSharing } from './ShareDialog.tsx';
import { takeLabel, useTake, type TakeAction } from './Take.tsx';
import { onBoardLine, TileUpdateDialog, updateLabel } from './TileUpdate.tsx';
import { waitingWord } from './Waking.tsx';
import { offersOwnWorkspace } from './WorkspaceSettings.tsx';

interface Props {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ClientState;
  client: BoardClient;
}

/** How long the search waits after the last key before it asks the hub. */
const SEARCH_DELAY_MS = 350;

type Listing = { entries: LibraryEntry[] } | null;

export function GalleryView({ board, tokens, state, client }: Props) {
  const lang = useLanguage();
  const bar = useRef<HTMLElement>(null);
  const title = t('Gallery');
  useEffect(() => {
    document.title = [title, board.appName].join(' · ');
  }, [title, board.appName]);

  const [filter, setFilter] = useState<GalleryFilter>('all');
  const [query, setQuery] = useState('');
  const [all, setAll] = useState<Listing>(null);
  const [allError, setAllError] = useState<string | null>(null);
  const [found, setFound] = useState<{ q: string; entries: LibraryEntry[] } | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [ideas, setIdeas] = useState<GalleryIdea[] | null>(null);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads((n) => n + 1), []);
  /** A frame whose address went stale asks for the list again, at most every 20 seconds. */
  const lastStale = useRef(0);
  const onStale = useCallback(() => {
    if (Date.now() - lastStale.current < 20_000) return;
    lastStale.current = Date.now();
    reload();
  }, [reload]);

  // Everything, again whenever the library changes (the `library` event) or the language does.
  useEffect(() => {
    let current = true;
    client.library(lang).then(
      (answer) => {
        if (!current) return;
        setAll({ entries: answer.entries });
        setAllError(null);
      },
      (error: unknown) => current && setAllError(errorSentence(error)),
    );
    return () => {
      current = false;
    };
  }, [client, lang, state.libraryStamp, reloads]);
  useEffect(() => {
    let current = true;
    client.galleryIdeas(lang).then(
      (list) => current && setIdeas(list),
      () => current && setIdeas([]),
    );
    return () => {
      current = false;
    };
  }, [client, lang]);

  // The search, once the person stops typing for a moment.
  const q = query.trim();
  useEffect(() => {
    if (!q) {
      setFound(null);
      setSearchError(null);
      setSearching(false);
      return;
    }
    let current = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      client.library(lang, q).then(
        (answer) => {
          if (!current) return;
          setFound({ q, entries: answer.entries });
          setSearchError(null);
          setSearching(false);
        },
        (error: unknown) => {
          if (!current) return;
          setSearchError(searchErrorText(error));
          setSearching(false);
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [client, lang, q, state.libraryStamp, reloads]);

  const source = q ? (found?.q === q ? found.entries : null) : (all?.entries ?? null);
  const entries = source ? entriesFor(filter, source) : [];
  const shownIdeas = ideas ? ideasFor(filter, ideas, q) : [];
  const people = entries.filter((e) => !e.starter && !e.gallery);
  const starters = entries.filter((e) => e.starter);
  const shared = entries.filter((e) => e.gallery);

  // Which previews are live.
  const order = useMemo(() => (q ? entries : [...people, ...starters, ...shared]).map((e) => e.id), [q, entries, people, starters, shared]);
  const live = useLivePreviews(order);

  // Without the builder (switched off by an administrator): no ideas, which are requests to it, and no "Start from this".
  const noBuilder = state.noBuilder;
  useEffect(() => {
    if (noBuilder && filter === 'ideas') setFilter('all');
  }, [noBuilder, filter]);
  // The person's own card opens its tile's Share dialog at the copies for others, here over the gallery.
  const sharing = useSharing(board, state, client, tokens);
  const onBoard = useCallback((widget: string) => board.widgets[widget] !== undefined && !widget.startsWith('@'), [board.widgets]);
  // The tile chosen before the sign-up, in this browser's session: its card is scrolled to and marked, once.
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!all) return;
    const id = chosenTile();
    if (!id) return;
    forgetChosenTile();
    if (!all.entries.some((e) => e.id === id)) return;
    setChosen(id);
    showWhenThere(`article.gallery-card[data-entry="${CSS.escape(id)}"]`);
  }, [all]);
  const cardProps = { client, tokens, chosen, live: live.ids, observe: live.observe, onGone: reload, onStale, appName: board.appName, onBoard, noBuilder, admin: state.admin, hubBoard: state.workspaceMode === 'hub' };
  const loading = source === null && !(q ? searchError : allError);
  const chat = usePageChat({ board, state, client, tokens });
  const ideaFilter = !noBuilder && (filter === 'all' || filter === 'ideas');
  // Ready-made too, but no entries anybody else could take: the page's own cards. A script is written
  // where there is a workspace that runs it, by whoever may have their board changed.
  const own = [
    hasAssistantHere(board, state) && (!q || memoryFits(q)) && <MemoryCard key="memory" board={board} client={client} />,
    state.workspaceMode !== 'hub' && !noBuilder && (!q || scriptFits(q)) && <ScriptCard key="script" board={board} client={client} />,
  ].filter((card) => card !== false);

  return (
    <div className="page page-sub gallery-page" data-has-dock={chat.inBar ? undefined : ''} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} state={state} client={client} place="gallery" heading={<BackToBoard board={board} />} ornament={<BarOrnament board={board} tokens={tokens} />} chat={chat.bar} onFirstSteps={firstSteps(state, client)} />
      <ActingBanner state={state} client={client} />
      {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
      <main className="sub-main">
        <div className="sub-intro">
          <h1 className="sub-title">{t('Gallery')}</h1>
          <p className="sub-lead">
            {noBuilder
              ? t('What a board can hold: tiles people here offered, starters to take as they are, and tiles people gave to everyone. Each tile shows made-up data, never anybody’s own.')
              : t('What a board can hold: tiles people here offered, starters to take as they are, tiles people gave to everyone, and ideas to ask the builder for. Each tile shows made-up data, never anybody’s own.')}
          </p>
          {state.actor === null && (
            // The first step of First steps, on the board: two questions and tiles suggested from them. The gallery stays the full list.
            <p className="sub-lead">
              <button
                type="button"
                className="link-button gallery-arrive"
                onClick={() => {
                  client.showFirstSteps('tiles');
                  navigate('/');
                }}
              >
                {t('Not sure where to start? Answer two questions')}
              </button>
            </p>
          )}
        </div>
        <div className="gallery-tools">
          <GalleryFilters filter={filter} values={(['all', 'starters', 'people', 'galleries', 'ideas'] as const).filter((value) => !noBuilder || value !== 'ideas')} onFilter={setFilter} />
          <label className="gallery-search">
            <span className="sr-only">{t('Search the gallery')}</span>
            <SearchIcon size={14} />
            <input
              className="input"
              type="search"
              value={query}
              maxLength={500}
              placeholder={t('Search the gallery')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {searching && (
              <span className="gallery-search-busy" aria-hidden="true">
                <SpinnerIcon size={13} />
              </span>
            )}
          </label>
        </div>
        <p className="sr-only" role="status" aria-live="polite">
          {q && found?.q === q ? t('{n} tile found|{n} tiles found', { n: entries.length + own.length }) : ''}
        </p>
        {(q ? searchError : allError) && (
          <p className="panel-notice" data-tone="danger" role="alert">
            {q ? searchError : allError}
          </p>
        )}
        {loading && <p className="sub-empty">{t('Loading…')}</p>}

        {source && q && filter !== 'ideas' && (
          <GallerySection heading={t('Tiles that fit')} empty={t('No tile here fits “{q}”.', { q })} count={entries.length + own.length} id="gallery-found">
            {own}
            {entries.map((entry) => (
              <EntryCard key={entry.id} entry={entry} {...cardProps} />
            ))}
          </GallerySection>
        )}
        {source && !q && (filter === 'all' || filter === 'people') && (
          <GallerySection
            heading={t('From people here')}
            text={t('Tiles the people of this server offered to each other.')}
            empty={t('Nobody here has offered a tile yet. You can offer one of yours in its Share dialog.')}
            count={people.length}
            id="gallery-people"
            // In "All", an empty part says nothing: the starters follow.
            hideEmpty={filter === 'all'}
          >
            {people.map((entry) => (
              <EntryCard key={entry.id} entry={entry} {...cardProps} />
            ))}
          </GallerySection>
        )}
        {source && !q && (filter === 'all' || filter === 'starters') && (
          <GallerySection
            heading={t('Starters')}
            text={t('They come with {app} and work without an account, a key or a secret.', { app: board.appName })}
            empty={t('No starters are shown on this server.')}
            count={starters.length + own.length}
            id="gallery-starters"
          >
            {own}
            {starters.map((entry) => (
              <EntryCard key={entry.id} entry={entry} {...cardProps} starterSaid />
            ))}
          </GallerySection>
        )}
        {source && !q && (filter === 'all' || filter === 'galleries') && (
          <GallerySection
            heading={t('From galleries')}
            text={t('Tiles that people gave to everyone, from the galleries this server follows. Each card says which gallery it comes from; its page was written by someone outside this server.')}
            empty={t('No tile of a gallery is shown on this server.')}
            count={shared.length}
            id="gallery-shared"
            // In "All", an empty part says nothing.
            hideEmpty={filter === 'all'}
          >
            {shared.map((entry) => (
              <EntryCard key={entry.id} entry={entry} {...cardProps} />
            ))}
          </GallerySection>
        )}
        {ideas && ideaFilter && (
          <GallerySection
            heading={t('Ideas')}
            text={t('Things the builder can make for you, often with your own accounts or data. Ask, and it builds one of your own.')}
            empty={q ? t('No idea fits “{q}”.', { q }) : t('No ideas here yet.')}
            count={shownIdeas.length}
            id="gallery-ideas"
            hideEmpty={filter === 'all' && Boolean(q)}
          >
            {shownIdeas.map((idea) => (
              <IdeaCard key={idea.id} idea={idea} client={client} />
            ))}
          </GallerySection>
        )}
      </main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
      <ToTop bar={bar} />
      {!chat.inBar && chat.dock}
      {chat.panel}
      {sharing.dialog}
    </div>
  );
}

/** The search's own sentences: a request too long, or too many searches. */
function searchErrorText(error: unknown): string {
  if (error instanceof HubError && error.code === 'rate_limited') return t('That was many searches in a short time. Wait a minute, then search again.');
  if (error instanceof HubError && error.code === 'invalid_query') return t('Search for 1 to 500 characters.');
  return errorSentence(error);
}

// --- a card of an entry or a starter ---------------------------------------------------------------

/** The entries with their files and examples this page loaded, by id, version and language. */
const fullEntries = new Map<string, Promise<LibraryEntryFull>>();

export function loadFull(client: BoardClient, entry: LibraryEntry, lang: Language): Promise<LibraryEntryFull> {
  const key = `${entry.id}@${entry.version}@${lang}`;
  let loading = fullEntries.get(key);
  if (!loading) {
    loading = client.libraryEntry(entry.id, lang);
    loading.catch(() => fullEntries.delete(key));
    fullEntries.set(key, loading);
  }
  return loading;
}

interface CardProps {
  entry: LibraryEntry;
  client: BoardClient;
  /** The card of the tile the person chose before they signed up, marked once. */
  chosen: string | null;
  tokens: ThemeTokens;
  live: ReadonlySet<string>;
  observe: (id: string) => (element: HTMLElement | null) => void;
  /** The entry is gone: the list loads again. */
  onGone: () => void;
  onStale: () => void;
  /** The product's name, which names its own gallery. */
  appName: string;
  /** Whether a widget is one of the person's tiles on their board: its Share dialog can open. */
  onBoard: (widget: string) => boolean;
  /** The person has no builder: no "Start from this". */
  noBuilder: boolean;
  /** The person is an administrator, who decides a waiting proposal. */
  admin: boolean;
  /** The board lives on the hub, without a workspace: a tile with a script or a project cannot be taken yet. */
  hubBoard: boolean;
  /** It stands under the heading "Starters". */
  starterSaid?: boolean;
}

function EntryCard({ entry, client, chosen, tokens, live, observe, onGone, onStale, appName, onBoard, noBuilder, admin, hubBoard, starterSaid }: CardProps) {
  // Said before the press, so that a take can no longer fail after it for want of a workspace.
  const needs = needsWorkspace(entry, hubBoard);
  const isLive = live.has(entry.id);
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const take = useTake({
    client,
    entry,
    where: 'gallery',
    full,
    onGone,
    onTaken: (action, widget) => {
      // "Start from this": the builder's chat on the board, with the request begun and nothing sent;
      // the copy named by the name the take gave it, never by a text of the entry.
      if (action === 'start') {
        client.askBuilder(changeRequest(widget));
        navigate('/');
      }
    },
  });

  // The entry with its files and example, in the version the card shows; a new version loads again.
  const current = full !== null && full.version === entry.version ? full : null;
  useEffect(() => {
    if (!isLive || current) return;
    let mounted = true;
    loadFull(client, entry, language()).then(
      (loaded) => mounted && setFull(loaded),
      (failure: unknown) => {
        if (!mounted) return;
        if (failure instanceof HubError && failure.code === 'unknown_entry') onGone();
      },
    );
    return () => {
      mounted = false;
    };
  }, [isLive, current, client, entry, onGone]);

  const withdraw = async () => {
    setWithdrawing(true);
    setError(null);
    try {
      await client.withdrawEntry(entry.id);
      onGone();
    } catch (failure) {
      setError(errorSentence(failure));
      setWithdrawing(false);
    }
  };

  const state = take.state;
  const added = state.phase === 'done' && state.action === 'add';
  // Once added, the way to the board takes the focus that the card's button had.
  const cardRef = useRef<HTMLElement>(null);
  const boardLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!added) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || cardRef.current?.contains(focused)) boardLink.current?.focus();
  }, [added]);

  return (
    <article
      ref={cardRef}
      className="gallery-card"
      aria-labelledby={titleId}
      data-entry={entry.id}
      data-starter={entry.starter ? '' : undefined}
      data-mine={entry.mine ? '' : undefined}
      data-gallery={entry.gallery ? entry.gallery.id : undefined}
      data-chosen={chosen === entry.id ? '' : undefined}
    >
      <CardFace
        entry={entry}
        titleId={titleId}
        live={isLive}
        example={current ? { value: current.example } : null}
        tokens={tokens}
        observe={observe}
        onStale={onStale}
        appName={appName}
        needsWorkspace={needs}
        hubBoard={hubBoard}
        starterSaid={starterSaid}
      />
      {chosen === entry.id && (
        <p className="gallery-chosen" role="status">
          {t('You chose this tile before you signed up. Add it to your board when you like.')}
        </p>
      )}
      {entry.onBoard && entry.onBoard.length > 0 && <OnBoard entry={entry} tiles={entry.onBoard} client={client} titleId={titleId} onUpdated={onGone} />}
      <div className="gallery-actions">
        {entry.mine ? (
          confirming ? (
            <div className="secret-confirm gallery-confirm" role="group" aria-label={t('Withdraw “{title}”?', { title: entry.title })}>
              <p>{t('Withdraw “{title}” from the gallery? Copies others took stay with them.', { title: entry.title })}</p>
              <button type="button" className="button button-small button-danger" disabled={withdrawing} autoFocus onClick={() => void withdraw()}>
                {withdrawing && <SpinnerIcon size={12} />} {t('Withdraw')}
              </button>
              <button type="button" className="button button-small" disabled={withdrawing} onClick={() => setConfirming(false)}>
                {t('Keep it')}
              </button>
            </div>
          ) : (
            <>
              <button type="button" className="button" aria-describedby={titleId} onClick={() => setConfirming(true)}>
                {t('Withdraw')}
              </button>
              {canShareWithEveryone(entry) && onBoard(entry.widget) && !noBuilder && (
                <button type="button" className="button" aria-describedby={titleId} onClick={() => client.askShare(entry.widget)}>
                  {t('Copies for others')}
                </button>
              )}
            </>
          )
        ) : added ? (
          <p className="gallery-added" role="status">
            <CheckIcon size={13} />
            <span>{t('Added.')}</span>
            <a
              ref={boardLink}
              className="button button-small"
              href="/"
              onClick={(event) => {
                linkTo('/')(event);
                // Opened here and not in a tab of its own: the board goes to the tile.
                if (event.defaultPrevented) client.showTile(state.widget);
              }}
            >
              {t('Open my board')}
            </a>
          </p>
        ) : needs ? (
          <button
            type="button"
            className="button button-primary"
            aria-describedby={titleId}
            onClick={() => {
              // The settings have every way to one; a server that offers none has no such entry, and the card says so.
              if (offersOwnWorkspace(client.getState())) return openSettingsFrom('workspace');
              client.showFirstSteps('ai');
              navigate('/');
            }}
          >
            {t('Get a workspace first')}
          </button>
        ) : (
          <>
            <TakeButton action="add" describedBy={titleId} state={state} waiting={take.waiting} wakes={take.wakes} onStart={take.start} primary />
            {!noBuilder && <TakeButton action="start" describedBy={titleId} state={state} waiting={take.waiting} wakes={take.wakes} onStart={take.start} />}
          </>
        )}
      </div>
      {entry.mine && entry.proposal && (
        // Without the Share dialog (the tile is not on the board, or the builder is off), a waiting proposal is taken back here.
        <ProposalState proposal={entry.proposal} entry={entry.id} client={client} takeBack={!onBoard(entry.widget) || noBuilder} titleId={titleId} admin={admin} />
      )}
      {state.phase === 'failed' && (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {take.installing ? (
        <p className="field-hint" role="status" data-testid="take-installing">
          {t('Installing the packages of its project in your workspace. This can take some minutes; the tile follows.')}
        </p>
      ) : (
        (state.phase === 'loading' || state.phase === 'taking') && (
          <span className="sr-only" role="status">
            {state.action === 'add' ? t('Adding “{title}” to your board…', { title: entry.title }) : t('Taking “{title}”…', { title: entry.title })}
          </span>
        )
      )}
      {take.dialog}
    </article>
  );
}

/**
 * The person's tiles taken from this card's source, by their record: which version each has, and for
 * one whose source has a newer version the way to update it, which opens the update's dialog.
 */
function OnBoard({ entry, tiles, client, titleId, onUpdated }: { entry: LibraryEntry; tiles: TakenTile[]; client: BoardClient; titleId: string; onUpdated: () => void }) {
  const [open, setOpen] = useState<TakenTile | null>(null);
  const several = tiles.length > 1;
  return (
    <div className="gallery-on-board" data-testid="gallery-on-board">
      {tiles.map((tile) => (
        <p key={tile.widget} data-widget={tile.widget}>
          <CheckIcon size={11} /> <span>{onBoardLine(tile, several)}</span>
          {tile.newer && (
            <button type="button" className="button button-small" aria-describedby={titleId} onClick={() => setOpen(tile)}>
              {updateLabel(entry.starter ? null : entry.version)}
            </button>
          )}
        </p>
      ))}
      {open && (
        <TileUpdateDialog
          client={client}
          widget={open.widget}
          title={open.title}
          onClose={() => {
            setOpen(null);
          }}
          onUpdated={onUpdated}
        />
      )}
    </div>
  );
}

/**
 * Where the person's proposal for everyone stands, on their own card; the page loads again with the
 * library event. Taking back one that waits is in the tile's Share dialog, which the card's button
 * opens; where that cannot open (`takeBack`: the tile is not on the board, or the person has no
 * builder), it is here.
 */
function ProposalState({ proposal, entry, client, takeBack, titleId, admin }: { proposal: ProposalView; entry: string; client: BoardClient; takeBack: boolean; titleId: string; admin: boolean }) {
  const { busy, error, run } = useAction(takeBackError);
  const withdraw = () => run(() => client.withdrawProposal(entry));
  return (
    <div className="gallery-proposal" data-testid="proposal" data-state={proposal.state} data-proposal={proposal.id}>
      <p role="status">{proposalStateText(proposal.state, admin)}</p>
      {proposal.galleryHas !== null && <p className="gallery-proposal-reason">{t('It could not be sent: the gallery has version {version} of it already. Propose it again as the next version.', { version: proposal.galleryHas })}</p>}
      {proposal.state === 'declined' && proposal.reason && <p className="gallery-proposal-reason">{t('The administrator wrote: “{reason}”', { reason: proposal.reason })}</p>}
      {proposal.state === 'refused' && proposal.problems.length > 0 && (
        <ul className="offer-problem-list">
          {proposal.problems.slice(0, 5).map((problem, index) => (
            <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
              <code>{problemPlace(problem)}</code>
              <span>{saidText(problem.message, problem.messageSaid)}</span>
            </li>
          ))}
        </ul>
      )}
      {proposal.link && (
        <a className="gallery-proposal-link" href={proposal.link} target="_blank" rel="noopener noreferrer">
          {t('Open the proposal at the gallery')}
        </a>
      )}
      {takeBack && proposal.state === 'waiting' && (
        <button type="button" className="button button-small" aria-describedby={titleId} disabled={busy !== null} onClick={() => void withdraw()}>
          {busy && <SpinnerIcon size={12} />} {t('Take it back')}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function TakeButton({
  action,
  describedBy,
  state,
  waiting,
  wakes,
  onStart,
  primary = false,
}: {
  action: TakeAction;
  /** The card's title: a list of buttons that say the same tells them apart by it. */
  describedBy: string;
  state: ReturnType<typeof useTake>['state'];
  /** A take of this page waits; only one goes at a time. */
  waiting: boolean;
  /** This card's take waits for the workspace's wake. */
  wakes: boolean;
  onStart: (action: TakeAction) => void;
  primary?: boolean;
}) {
  const taking = state.phase === 'loading' || state.phase === 'taking';
  const busy = taking || waiting;
  const mine = taking && state.action === action;
  return (
    <button
      type="button"
      className={primary ? 'button button-primary' : 'button'}
      disabled={busy}
      aria-describedby={describedBy}
      onClick={() => onStart(action)}
    >
      {mine && <SpinnerIcon size={13} />}
      {mine && wakes ? waitingWord() : takeLabel(action, 'gallery')}
    </button>
  );
}

// --- an idea ---------------------------------------------------------------------------------------

function IdeaCard({ idea, client }: { idea: GalleryIdea; client: BoardClient }) {
  const titleId = useId();
  return (
    <article className="gallery-card gallery-idea" aria-labelledby={titleId} data-idea={idea.id}>
      <span className="gallery-idea-mark" aria-hidden="true">
        <SparkIcon size={14} />
      </span>
      <h3 id={titleId} className="gallery-card-title">
        {idea.title}
      </h3>
      <p className="gallery-idea-text">{idea.text}</p>
      {idea.needs && (
        <p className="gallery-idea-needs">
          <PlugIcon size={11} /> {t('Needs: {what}', { what: idea.needs })}
        </p>
      )}
      <div className="gallery-actions">
        <button
          type="button"
          className="button"
          aria-describedby={titleId}
          onClick={() => {
            // Into the builder's input, as it is; nothing is sent by itself.
            client.askBuilder(idea.ask);
            navigate('/');
          }}
        >
          {t('Ask for this')}
        </button>
      </div>
    </article>
  );
}
