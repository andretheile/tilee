// The pages about sharing: "Shared with me", with one of its tiles opened over it, and the person's lists. Sharing has what
// stands in them; the bar, the chat and the tiles are other areas'.

import { useCallback, useEffect, useId, useRef, type ReactNode } from 'react';
import { client } from '../board-client.ts';
import { usePageChat } from '../components/Chat.tsx';
import { BackToBoard, EditNotice, firstSteps, ToTop, TopBar } from '../components/Chrome.tsx';
import { PageFoot } from '../components/Foot.tsx';
import { BarOrnament } from '../components/Ornament.tsx';
import { ActingBanner } from '../components/PageAccounts.tsx';
import { PlaceButton } from '../components/Place.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { SharedTile } from '../components/Tile.tsx';
import { TileSheet, useHeldSheet } from '../components/TileSheet.tsx';
import { errorSentence } from '../error-sentence.ts';
import { linkTo, useSearch } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { kept, useKept, type SharedWidget } from '../server/index.ts';
import { type BoardResponse, type ThemeTokens } from '../shared/index.ts';
import { Lists, MarkNotice, SharedTiles } from '../sharing/index.ts';
import { closeSheet, isFullSearch, openTile, setSheetFull } from '../sheet.ts';
import { endedSentence, endedText, shownTitle } from '../tile-names.ts';

interface PageProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ReturnType<typeof client.getState>;
}

interface SubPageProps extends PageProps {
  current: 'shared' | 'lists';
  children: ReactNode;
  /** A tile opened over the page: its sheet, given the chat, which goes into it while it is open. */
  sheet?: ((chat: ReactNode) => ReactNode) | null;
  /** Whether that sheet is open: one whose changes wait stays in the page closed (useHeldSheet). */
  sheetOpen?: boolean;
}

function SubPage({ board, tokens, state, current, children, sheet = null, sheetOpen = sheet !== null }: SubPageProps) {
  const bar = useRef<HTMLElement>(null);
  const chat = usePageChat({ board, state, client, tokens });
  return (
    <div className="page page-sub" data-has-dock={chat.inBar ? undefined : ''} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} state={state} client={client} place={current} heading={<BackToBoard board={board} />} ornament={<BarOrnament board={board} tokens={tokens} />} chat={sheetOpen ? null : chat.bar} onFirstSteps={firstSteps(state, client)} />
      <ActingBanner state={state} client={client} />
      {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
      <MarkNotice notice={state.markNotice} onDismiss={client.dismissMarkNotice} />
      <nav className="tabs" aria-label={t('Sharing')}>
        <a className="tab" href="/shared" aria-current={current === 'shared' ? 'page' : undefined} onClick={linkTo('/shared')}>
          {t('Shared with me')}
        </a>
        <a className="tab" href="/lists" aria-current={current === 'lists' ? 'page' : undefined} onClick={linkTo('/lists')}>
          {t('Your lists')}
        </a>
      </nav>
      <main className="sub-main">
        {/* The chosen tab says it. */}
        <h1 className="sr-only">{current === 'shared' ? t('Shared with me') : t('Your lists')}</h1>
        {children}
      </main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
      <ToTop bar={bar} />
      {!sheetOpen && !chat.inBar && chat.dock}
      {!sheetOpen && chat.panel}
      {sheet?.(
        sheetOpen && (
          <>
            {chat.dock}
            {chat.panel}
          </>
        ),
      )}
    </div>
  );
}

/** What a tile of somebody else's has of it, at rest and opened. */
function propsOf(tile: SharedWidget, { board, tokens, state }: PageProps) {
  return {
    client,
    dataKey: tile.ref,
    name: tile.name,
    title: shownTitle(tile.manifest),
    owner: tile.owner,
    server: tile.server,
    revision: tile.revision,
    url: tile.url,
    tokens,
    source: client,
    access: tile.access,
    viewer: board.user,
    write: tile.access === 'edit' ? (data: unknown, base: string | null | undefined, how: Parameters<typeof client.putData>[3]) => client.putData(tile.ref, data, base, how) : undefined,
    changesWait: state.waitingTiles.includes(tile.ref),
    people: tile.people,
    onPeopleAnswer: (answer: Parameters<typeof client.answerPeople>[1]) => client.answerPeople(tile.ref, answer),
    myName: state.me?.name ?? null,
  };
}

/**
 * Shared with me: each tile as its cover, whose title opens it as a sheet over this page, at
 * /shared/<owner>/<name> (`sheet`).
 */
export function SharedView({ sheet: asked, ...page }: PageProps & { sheet: { owner: string; name: string } | null }) {
  const { board, state } = page;
  const title = t('Shared with me');
  const sheet = useHeldSheet(asked && `@${asked.owner}/${asked.name}`, state.waitingTiles);
  const sheetOpen = asked !== null;
  const opened = useKept(kept('GET /api/shared')).value?.widgets.find((tile) => tile.ref === sheet);
  useEffect(() => {
    document.title = (opened && sheetOpen ? [shownTitle(opened.manifest), `${opened.owner.name} (@${opened.owner.handle})`, board.appName] : [title, board.appName]).join(' · ');
  }, [title, opened, sheetOpen, board.appName]);
  return (
    <SubPage
      {...page}
      current="shared"
      sheetOpen={sheetOpen}
      sheet={
        sheet !== null
          ? (chat) => (
              <OpenedTile key={`sheet:${sheet.slice(1)}`} {...page} tileRef={sheet} tile={opened} open={sheetOpen}>
                {chat}
              </OpenedTile>
            )
          : null
      }
    >
      <SharedTiles
        tileAs={(tile) => (
          <SharedTile
            {...propsOf(tile, page)}
            zone="shared"
            onOpen={() => openTile(tile.ref, 'shared')}
            embed={tile.manifest.kind === 'embed' && tile.manifest.embed ? { url: tile.url, host: new URL(tile.url).host, allowed: true } : undefined}
            place={<PlaceButton widgetRef={tile.ref} title={shownTitle(tile.manifest)} ownerName={tile.owner.name} size={tile.manifest.size} state={state} client={client} />}
          />
        )}
      />
    </SubPage>
  );
}

/** A tile of somebody else's in its sheet, or why there is none. */
function OpenedTile({ tileRef, tile, open, children, ...page }: PageProps & { tileRef: string; tile: SharedWidget | undefined; open: boolean; children: ReactNode }) {
  const titleId = useId();
  const close = useCallback(() => closeSheet('/shared'), []);
  const full = isFullSearch(useSearch());
  return (
    <TileSheet name={tileRef} open={open} labelledBy={titleId} full={full} onLeaveFull={() => setSheetFull(false)} onClose={close}>
      {tile ? (
        <SharedTile {...propsOf(tile, page)} zone="full" onClose={close} titleId={titleId} full={{ on: full, toggle: () => setSheetFull(!full) }} />
      ) : (
        <NoTile board={page.board} tileRef={tileRef} titleId={titleId} onClose={close} />
      )}
      {children}
    </TileSheet>
  );
}

function NoTile({ board, tileRef, titleId, onClose }: { board: BoardResponse; tileRef: string; titleId: string; onClose: () => void }) {
  const { value: known, error } = useKept(kept('GET /api/shared'));
  // Not shared any more, but on the person's board while it was: its last title.
  const ended = board.ended?.[tileRef];
  return (
    <div className="tile-sheet-missing">
      {known || error ? (
        <>
          <h2 id={titleId} className="tile-title">
            {ended ? endedSentence(ended) : t('Not shared with you')}
          </h2>
          <p>{!known ? errorSentence(error) : ended ? endedText(ended) : t('This tile is not shared with you, or there is none at this address.')}</p>
        </>
      ) : (
        <LoadingRows n={2} />
      )}
      <button type="button" className="button" onClick={onClose}>
        {t('Close')}
      </button>
    </div>
  );
}

export function ListsView(page: PageProps) {
  const title = t('Your lists');
  useEffect(() => {
    document.title = [title, page.board.appName].join(' · ');
  }, [title, page.board.appName]);
  return (
    <SubPage {...page} current="lists">
      <Lists />
    </SubPage>
  );
}
