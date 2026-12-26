// The page at an address of the board (App.tsx has the others): it starts the client, decides whether a
// board shows, and shows what is there without one: signing in and signing up, an invitation, a
// forgotten password, the gallery for a visitor, and an app's request for access. The board itself is
// in SignedIn.tsx. Both load on their own (chunks.ts), so that a visitor's page does without them.

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { client } from './board-client.ts';
import { keepBoardShown } from './board-shown.ts';
import { chunk } from './chunks.ts';
import { boardWithEdits } from './client.ts';
import { Backdrop, StandardBackdrop } from './components/Backdrop.tsx';
import { BoardStatus, Part, PartFailed } from './components/Part.tsx';
import {
  AUTHORIZE_ROUTE,
  AuthorizePage,
  firstVisit,
  ForgotPage,
  FrontPage,
  InvitePage,
  keepAuthorization,
  ResetPage,
  resumeAuthorization,
  SignInPage,
  SignupPage,
  waitingAuthorization,
  welcome as welcomePage,
} from './entry/index.ts';
import { GALLERY_ROUTE, StartersToTry, VisitorGalleryPage } from './gallery/index.ts';
import { navigate, useApplyTheme, useThemeTokens, WAITING_THEME } from './hooks.ts';
import { t } from './i18n/index.ts';
import { wall } from './wall.ts';
import { holdReload } from './page-build.ts';
import { useHeld } from './parts/held.ts';
import { askSigninOptionsOnce, knownSigninOptions, subscribeSigninOptions, useKept } from './server/index.ts';
import { LOGIN_ROUTE } from './words/login-path.ts';

const signedInPart = chunk(() => import('./SignedIn.tsx'));

const INVITE_ROUTE = /^\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;
const RESET_ROUTE = /^\/reset\/([A-Za-z0-9_-]{1,100})\/?$/;
/** The pages for a forgotten password and for open sign-up. */
const FORGOT_ROUTE = /^\/forgot\/?$/;
const SIGNUP_ROUTE = /^\/signup\/?$/;

export function BoardApp({ path }: { path: string }) {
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
  const invite = INVITE_ROUTE.exec(path)?.[1];
  const reset = RESET_ROUTE.exec(path)?.[1];

  useEffect(() => {
    client.start();
    return () => client.stop();
  }, []);
  // A page with something unsent waits for the person's reload (page-build.ts).
  useEffect(() => holdReload(client.waitsUnsent), []);

  const board = state.board;
  // The first visit: /welcome instead of the board while it is ahead, and the
  // board again at / once it is over.
  const welcome = useHeld(welcomePage) !== null;
  const visitKnown = useKept(firstVisit).value !== null;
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
    else if (!welcome && visitKnown && path === '/welcome') navigate('/', { replace: true });
  }, [welcome, visitKnown, path, invite, reset, authorizing, answerAhead]);
  // The request is kept from the moment the answer is there, also while the sign-in page shows in its place.
  useEffect(() => {
    const query = window.location.search.replace(/^\?/, '');
    if (authorizing && query) keepAuthorization(query);
  }, [authorizing]);
  // A sign-in through another service lands on `/`: an app's request that waits in this browser
  // comes back once, within ten minutes (entry/apps/authorization.ts).
  const signedIn = state.auth === 'signed-in';
  useEffect(() => {
    if (!signedIn || !apps || path !== '/' || new URLSearchParams(window.location.search).has('signin')) return;
    const resumed = resumeAuthorization();
    if (resumed) navigate(resumed, { replace: true });
  }, [signedIn, apps, path]);
  // Signed in, the sign-in page's address is the board's.
  useEffect(() => {
    if (signedIn && LOGIN_ROUTE.test(path)) navigate('/', { replace: true });
  }, [signedIn, path]);
  // The code of the board itself: at once with a session, and without one as soon as somebody uses a form
  // of these pages, who will soon have one. `<Part>` below asks again for one that did not come.
  useEffect(() => {
    if (state.auth === 'unknown') return;
    keepBoardShown(signedIn);
    const load = () => void signedInPart().catch(() => {});
    if (signedIn) return load();
    const onUse = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.auth-card')) load();
    };
    document.addEventListener('input', onUse);
    document.addEventListener('click', onUse);
    return () => {
      document.removeEventListener('input', onUse);
      document.removeEventListener('click', onUse);
    };
  }, [state.auth, signedIn]);

  // Invite and reset links exist in server mode only. A signed-out answer means server mode; a
  // local hub never has accounts, so there these addresses show the board.
  const server = state.auth === 'signed-out' || board?.mode === 'server';
  // Signed out there is no board: the pages show the standard look whole, its background too.
  // The sign-in page says which changes were not saved.
  const lost = state.editNotice?.message ?? null;
  const standard = state.auth === 'signed-out' ? <StandardBackdrop tokens={tokens} /> : null;
  const withStandard = (page: React.ReactNode) => (
    <>
      {standard}
      {page}
    </>
  );
  if (invite && server) return withStandard(<InvitePage key={invite} code={invite} />);
  if (reset && server) return withStandard(<ResetPage key={reset} code={reset} />);
  // Forgotten password and open sign-up, without a session.
  if (state.auth === 'signed-out' && FORGOT_ROUTE.test(path)) return withStandard(<ForgotPage />);
  if (state.auth === 'signed-out' && SIGNUP_ROUTE.test(path)) return withStandard(<SignupPage />);
  // The gallery for a visitor, only where anyone may register; elsewhere the sign-in page.
  if (state.auth === 'signed-out' && GALLERY_ROUTE.test(path)) return withStandard(<VisitorGalleryPage tokens={tokens} signIn={<SignInPage lost={lost} />} />);
  if (state.auth === 'signed-out') {
    // The front page for someone who came to look: only at `/`. Any other address (the sign-in's own, a
    // tile, a list, an app that asks for access) and an app's request that waits in this browser are a
    // task of the person's, which nothing should stand before; and a screen on a wall is somebody's.
    const looking = path === '/' && !wall && waitingAuthorization() === null;
    return withStandard(<SignInPage lost={lost} front={looking ? (options) => <FrontPage options={options} tiles={(id) => <StartersToTry id={id} tokens={tokens} />} /> : undefined} />);
  }
  // Signed in, the consent page needs nothing of the board but that it is a server's: it shows
  // before the first visit is known, and on the board's own background; its address shows nothing
  // until it is known whether the server lets apps in.
  if (askedForAccess && options === null && board?.mode === 'server') return <BoardStatus />;
  if (authorizing && board?.mode === 'server') {
    return (
      <>
        <Backdrop background={board.theme.background} tokens={tokens} pictureUrl={state.assets?.background?.url ?? null} ownLook={board.theme.wears !== undefined} />
        <AuthorizePage />
      </>
    );
  }

  if (!board) {
    return (
      <BoardStatus connection={state.connection}>
        {state.loadError ? (
          <>
            <p className="status-title">{t("Can't reach the server")}</p>
            <p className="status-text">{state.loadError}</p>
            <button type="button" className="button" onClick={() => void client.refreshBoard()}>
              {t('Try again')}
            </button>
          </>
        ) : undefined}
      </BoardStatus>
    );
  }

  // Nothing of the board before it is known whether the first visit is ahead.
  if (board.mode === 'server' && !visitKnown) return <BoardStatus />;
  return (
    <Part of={signedInPart} waiting={(failed) => <BoardStatus>{failed ? <PartFailed /> : undefined}</BoardStatus>}>
      {({ SignedIn }) => <SignedIn path={path} board={board} tokens={tokens} state={state} />}
    </Part>
  );
}
