import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { DEFAULT_THEME, folderByKey, folderName, isReservedHandle, lookOf, OPERATOR_TEXT_ADDRESSES, OPERATOR_TEXTS, type ThemeFile, type ThemeTokens } from '@tilee/hub/shared';
import { askSigninOptionsOnce, BoardClient, boardWithEdits, knownSigninOptions, subscribeSigninOptions, type ClientState } from './client.ts';
import { InvitePage, ResetPage, SignInPage } from './components/Account.tsx';
import { ForgotPage, SignupPage } from './components/Mail.tsx';
import { NoticePage } from './components/Notices.tsx';
import { SignInDialog } from './components/Agents.tsx';
import { ConnectDialog } from './components/Connect.tsx';
import { AUTHORIZE_ROUTE, AuthorizePage, keepAuthorization, resumeAuthorization, waitingAuthorization } from './components/Authorize.tsx';
import { Backdrop, StandardBackdrop } from './components/Backdrop.tsx';
import { Board } from './components/Board.tsx';
import { boardTitle, ConnectionIndicator, PageBuildNotice, ReachBanner } from './components/Chrome.tsx';
import { ExploreView } from './components/Explore.tsx';
import { FileReadingWindow } from './components/FileReading.tsx';
import { GalleryView } from './components/Gallery.tsx';
import { HelpPage } from './components/Help.tsx';
import { PageView } from './components/PageView.tsx';
import { PublicPage } from './components/PublicPage.tsx';
import { Wall } from './components/Wall.tsx';
import { ListsView, SharedView } from './components/Sharing.tsx';
import { StartersToTry } from './components/StartersToTry.tsx';
import { VisitorGalleryPage } from './components/VisitorGallery.tsx';
import { WelcomePage } from './components/Welcome.tsx';
import { navigate, useApplyTheme, usePath, useThemeTokens } from './hooks.ts';
import { LookInUse } from './look.ts';
import { holdReload } from './page-build.ts';
import { boardSheetOf, folderOfPath, SHARED_WIDGET_ROUTE } from './sheet.ts';
import { t, useLanguage } from './i18n/index.ts';
import { shownTitle } from './tile-names.ts';
import { wall } from './wall.ts';

const client = new BoardClient();
/** The look while a board loads: the standard look in the system's light or dark. */
const WAITING_THEME: ThemeFile = { ...DEFAULT_THEME, mode: 'auto' };
const INVITE_ROUTE = /^\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;
const RESET_ROUTE = /^\/reset\/([A-Za-z0-9_-]{1,100})\/?$/;
const PUBLIC_ROUTE = /^\/p\/([A-Za-z0-9_-]{1,100})\/?$/;
const SHARED_ROUTE = /^\/shared\/?$/;
const LISTS_ROUTE = /^\/lists\/?$/;
const EXPLORE_ROUTE = /^\/explore\/?$/;
/** The gallery: for signed-in accounts of the server, and for visitors where anyone may register. */
const GALLERY_ROUTE = /^\/gallery\/?$/;
/**
 * The operator's texts, the privacy notice, the imprint and the
 * terms of use, each at its addresses (the latter two with a German twin). Then the pages for a
 * forgotten password and for open sign-up.
 */
const OPERATOR_TEXT_ROUTES = OPERATOR_TEXTS.map((text) => ({ text, route: new RegExp(`^/(?:${OPERATOR_TEXT_ADDRESSES[text].join('|')})/?$`) }));
const FORGOT_ROUTE = /^\/forgot\/?$/;
const SIGNUP_ROUTE = /^\/signup\/?$/;
/** The help, at its address and its German twin. */
const HELP_ROUTE = /^\/(?:help|hilfe)\/?$/;
/** A page: one segment that is a handle and not a path of the shell. */
const PAGE_ROUTE = /^\/([a-z0-9][a-z0-9_-]{0,39})\/?$/;

export function App() {
  // The whole page renders again in the other language when it changes.
  useLanguage();
  return (
    <>
      {wall ? (
        <Wall client={client} />
      ) : (
        <>
          <ReachBanner />
          <PageBuildNotice />
        </>
      )}
      <Routes />
    </>
  );
}

function Routes() {
  const path = usePath();
  const publicToken = PUBLIC_ROUTE.exec(path)?.[1];
  // A public link needs no account: it never starts the signed-in client.
  if (publicToken) return <PublicPage key={publicToken} token={publicToken} />;
  // Pages need no account either; a signed-in visitor's board is only used to put widgets on it.
  if (EXPLORE_ROUTE.test(path)) return <ExploreView />;
  // The operator's texts are anyone's, signed in or not, and start no board.
  const notice = OPERATOR_TEXT_ROUTES.find(({ route }) => route.test(path))?.text;
  if (notice) return <NoticePage key={notice} notice={notice} client={client} />;
  // So is the help.
  if (HELP_ROUTE.test(path)) return <HelpPage client={client} />;
  const handle = PAGE_ROUTE.exec(path)?.[1];
  if (handle && !isReservedHandle(handle)) return <PageView key={handle} handle={handle} client={client} />;
  return <BoardApp path={path} />;
}

function BoardApp({ path }: { path: string }) {
  const raw = useSyncExternalStore(client.subscribe, client.getState);
  // Edits on their way and the Look panel's preview show at once.
  const edited = useMemo(() => boardWithEdits(raw), [raw]);
  const state = useMemo(() => (edited === raw.board ? raw : { ...raw, board: edited }), [raw, edited]);
  // Signed out, there is no board to wait for: the standard look shows as it is. Until a board's own
  // theme is known, the page shows the standard look's plain page in the system's light or dark, so
  // that a dark board never opens on a light page.
  const known = Boolean(state.board) || state.auth === 'signed-out';
  const tokens = useThemeTokens(state.board?.theme ?? (known ? undefined : WAITING_THEME));
  useApplyTheme(tokens, known, !state.board && state.auth === 'signed-out');
  // A tile opened over the board: its sheet, at its own address.
  const sheet = boardSheetOf(path);
  const invite = INVITE_ROUTE.exec(path)?.[1];
  const reset = RESET_ROUTE.exec(path)?.[1];
  // Someone else's tile opened over Shared with me.
  const sharedWidget = sheet ? null : SHARED_WIDGET_ROUTE.exec(path);

  useEffect(() => {
    client.start();
    return () => client.stop();
  }, []);
  // A page with something unsent waits for the person's reload (page-build.ts).
  useEffect(() => holdReload(client.waitsUnsent), []);

  const board = state.board;
  const sharingPage = board?.mode === 'server' && (SHARED_ROUTE.test(path) || LISTS_ROUTE.test(path) || GALLERY_ROUTE.test(path) || sharedWidget);
  // The first visit: /welcome instead of the board while it is ahead, and the
  // board again at / once it is over.
  const welcome = state.welcome !== null;
  // An app's request for access (MCP), only where the server lets apps in (its sign-in options say
  // `apps`): its consent page, never turned into the welcome. Elsewhere the address is one the page
  // does not know. Until the answer is there, nothing is kept or resumed, and the welcome waits on
  // that address, and at `/` while a request waits in this browser.
  const options = useSyncExternalStore(subscribeSigninOptions, knownSigninOptions);
  const askedForAccess = AUTHORIZE_ROUTE.test(path);
  useEffect(() => {
    if (askedForAccess) askSigninOptionsOnce();
  }, [askedForAccess]);
  const apps = options?.apps === true;
  const authorizing = apps && askedForAccess;
  const answerAhead = options === null && (askedForAccess || (path === '/' && waitingAuthorization() !== null));
  useEffect(() => {
    if (invite || reset || authorizing || answerAhead) return;
    if (welcome && path !== '/welcome') navigate('/welcome', { replace: true });
    else if (!welcome && state.onboarding && path === '/welcome') navigate('/', { replace: true });
  }, [welcome, state.onboarding, path, invite, reset, authorizing, answerAhead]);
  // The request is kept from the moment the answer is there, also while the sign-in page shows in its place.
  useEffect(() => {
    const query = window.location.search.replace(/^\?/, '');
    if (authorizing && query) keepAuthorization(query);
  }, [authorizing]);
  // A sign-in through another service lands on `/`: an app's request that waits in this browser
  // comes back once, within ten minutes (Authorize.tsx).
  const signedIn = state.auth === 'signed-in';
  useEffect(() => {
    if (!signedIn || !apps || path !== '/' || new URLSearchParams(window.location.search).has('signin')) return;
    const resumed = resumeAuthorization();
    if (resumed) navigate(resumed, { replace: true });
  }, [signedIn, apps, path]);
  useEffect(() => {
    if (!board || sharingPage || authorizing) return;
    const widgetTitle = sheet ? shownTitle(board.widgets[sheet]?.manifest) ?? sheet : null;
    // A folder's page, and a tile opened over it: the folder's name after the tile's.
    const key = folderOfPath(path)?.key;
    const folder = key ? folderByKey(board.board.pinned, key) : null;
    const folderTitle = folder ? folderName(folder, (name) => shownTitle(board.widgets[name]?.manifest)) : null;
    document.title = [widgetTitle, folderTitle, boardTitle(board.board.title), board.appName].filter(Boolean).join(' · ');
  }, [board, sheet, sharingPage, path, authorizing]);

  // Invite and reset links exist in server mode only. A signed-out answer means server mode; a
  // local hub never has accounts, so there these addresses show the board.
  const server = state.auth === 'signed-out' || board?.mode === 'server';
  // Signed out there is no board: the pages show the standard look whole, its background too.
  const standard = state.auth === 'signed-out' ? <StandardBackdrop tokens={tokens} /> : null;
  const withStandard = (page: React.ReactNode) => (
    <>
      {standard}
      {page}
    </>
  );
  if (invite && server) return withStandard(<InvitePage key={invite} code={invite} client={client} />);
  if (reset && server) return withStandard(<ResetPage key={reset} code={reset} client={client} />);
  // Forgotten password and open sign-up, without a session.
  if (state.auth === 'signed-out' && FORGOT_ROUTE.test(path)) return withStandard(<ForgotPage client={client} />);
  if (state.auth === 'signed-out' && SIGNUP_ROUTE.test(path)) return withStandard(<SignupPage client={client} />);
  // The gallery for a visitor, only where anyone may register; elsewhere the sign-in page.
  if (state.auth === 'signed-out' && GALLERY_ROUTE.test(path)) return withStandard(<VisitorGalleryPage client={client} tokens={tokens} />);
  if (state.auth === 'signed-out') {
    // Three tiles to try under the form, for someone who came to look: only at `/`. Any other address (a
    // tile, a list, an app that asks for access) and an app's request that waits in this browser are a
    // task of the person's, which nothing should stand beside.
    const looking = path === '/' && waitingAuthorization() === null;
    return withStandard(<SignInPage client={client} tiles={looking ? <StartersToTry client={client} tokens={tokens} /> : undefined} />);
  }
  // Signed in, the consent page needs nothing of the board but that it is a server's: it shows
  // before the first visit is known, and on the board's own background; its address shows nothing
  // until it is known whether the server lets apps in.
  if (askedForAccess && options === null && board?.mode === 'server') {
    return (
      <div className="page">
        <div className="status-screen">
          <p className="status-text status-loading">{t('Loading the board…')}</p>
        </div>
      </div>
    );
  }
  if (authorizing && board?.mode === 'server') {
    return (
      <>
        <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} />
        <AuthorizePage state={state} client={client} />
      </>
    );
  }

  if (!board) {
    return (
      <div className="page">
        <div className="status-screen">
          {state.loadError ? (
            <>
              <p className="status-title">{t("Can't reach the hub")}</p>
              <p className="status-text">{state.loadError}</p>
              <button type="button" className="button" onClick={() => void client.refreshBoard()}>
                {t('Try again')}
              </button>
            </>
          ) : (
            <p className="status-text status-loading">{t('Loading the board…')}</p>
          )}
          <ConnectionIndicator connection={state.connection} />
        </div>
      </div>
    );
  }

  // Nothing of the board before it is known whether the first visit is ahead.
  if (board.mode === 'server' && state.onboarding === null) {
    return (
      <div className="page">
        <div className="status-screen">
          <p className="status-text status-loading">{t('Loading the board…')}</p>
        </div>
      </div>
    );
  }
  // Every page of the board stands on the board's own background: the board, a tile's full view, the
  // welcome, the gallery, the lists and what is shared.
  const backdrop = <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} />;
  // /welcome shows the guided sign-in as a page of its own.
  if (board.mode === 'server' && state.welcome) {
    return (
      <>
        {backdrop}
        <WelcomePage board={board} state={state} client={client} />
      </>
    );
  }

  // The guided sign-in shows over whatever page is open, also after a reload, but not on a wall (wall.ts).
  const signIn = !wall && board.mode === 'server' && state.login ? <SignInDialog key={state.login.agent} login={state.login} client={client} /> : null;
  // So does a widget's connect script.
  const connect = !wall && board.mode === 'server' && state.connect ? <ConnectDialog key={state.connect.widget} connect={state.connect} client={client} /> : null;
  // And a file that a tile's own reader reads.
  const reading = !wall && board.mode === 'server' && state.fileReading ? <FileReadingWindow key={state.fileReading.n} asked={state.fileReading} client={client} state={state} /> : null;
  return (
    <>
      {backdrop}
      <LookInUse value={lookOf(board.theme)}>
        <Page path={path} sharedWidget={sharedWidget} board={board} tokens={tokens} state={state} />
      </LookInUse>
      {signIn}
      {connect}
      {reading}
    </>
  );
}

interface PageProps {
  path: string;
  sharedWidget: RegExpExecArray | null;
  board: NonNullable<ClientState['board']>;
  tokens: ThemeTokens;
  state: ClientState;
}

function Page({ path, sharedWidget, board, tokens, state }: PageProps) {
  // Sharing exists in server mode only. Shared with me stays as it is under the sheet of a tile opened from it.
  if (board.mode === 'server') {
    if (SHARED_ROUTE.test(path) || sharedWidget) {
      const [, owner = '', name = ''] = sharedWidget ?? [];
      return <SharedView board={board} tokens={tokens} state={state} client={client} sheet={sharedWidget ? { owner, name } : null} />;
    }
    if (LISTS_ROUTE.test(path)) return <ListsView board={board} tokens={tokens} state={state} client={client} />;
    if (GALLERY_ROUTE.test(path)) return <GalleryView key="gallery" board={board} tokens={tokens} state={state} client={client} />;
  }
  // The board, also under the sheet of a tile opened from it.
  return <Board board={board} tokens={tokens} client={client} state={state} />;
}
