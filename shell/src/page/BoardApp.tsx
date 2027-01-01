// The page at an address of the board (App.tsx has the others): it has the board loaded and followed, decides whether a
// board shows, and shows what is there without one: signing in and signing up, an invitation, a
// forgotten password, the gallery for a visitor, and an app's request for access. The board itself is
// in SignedIn.tsx. Both load on their own (chunks.ts), so that a visitor's page does without them. On a server without
// boards there is nothing else here than signing in and the settings: all other addresses lead to the plain chat.

import { useEffect } from 'react';
import { boardFailure, loadBoard, shownBoard } from '../board/index.ts';
import { keepBoardShown } from './board-shown.ts';
import { chunk } from '../chunks.ts';
import { BoardBackdrop, StandardBackdrop } from '../look/index.ts';
import { BoardStatus, Part, PartFailed } from '../parts/Part.tsx';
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
  takeWayBack,
  SignInPage,
  SignupPage,
  waitingAuthorization,
  welcome as welcomePage,
} from '../entry/index.ts';
import { GALLERY_ROUTE, StartersToTry, VisitorGalleryPage } from '../gallery/index.ts';
import { navigate, useApplyTheme, useThemeTokens, WAITING_THEME } from '../parts/hooks.ts';
import { BOARD_WAITING } from './waiting.ts';
import { t } from '../i18n/index.ts';
import { hasBoards } from '../parts/has-boards.ts';
import { wall } from '../parts/wall.ts';
import { auth, connection, followSession } from './session.ts';
import { useBoardNotice } from '../parts/board-notice.ts';
import { useHeld } from '../parts/held.ts';
import { askSigninOptionsOnce, errorSentence, useKept, useOfSigninOptions } from '../server/index.ts';
import type { ThemeFile, ThemeTokens } from '../shared/index.ts';
import { LOGIN_ROUTE } from '../words/login-path.ts';
import { settingsOfPath } from '../words/settings-place.ts';

const signedInPart = chunk(() => import('./SignedIn.tsx'));
const chatSettingsPart = chunk(() => import('./ChatSettings.tsx'));

const INVITE_ROUTE = /^\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;
const RESET_ROUTE = /^\/reset\/([A-Za-z0-9_-]{1,100})\/?$/;
/** The pages for a forgotten password and for open sign-up. */
const FORGOT_ROUTE = /^\/forgot\/?$/;
const SIGNUP_ROUTE = /^\/signup\/?$/;

/**
 * An app's request for access (MCP), only where the server lets apps in (its sign-in options say `apps`): its consent page,
 * never turned into the welcome. Elsewhere the address is one the page does not know. Until the answer is there, nothing is
 * kept or resumed, and the welcome waits on that address, and at `/` while a request waits in this browser (`isUnknown`).
 */
function useAccessAsked(path: string): { here: boolean; isUnknown: boolean; consents: boolean } {
  const here = AUTHORIZE_ROUTE.test(path);
  useEffect(() => {
    if (here) askSigninOptionsOnce();
  }, [here]);
  const waits = here || (path === '/' && waitingAuthorization() !== null);
  const isUnknown = useOfSigninOptions((options) => options === null && waits);
  const consents = useOfSigninOptions((options) => here && options?.apps === true);
  // The request is kept from the moment the answer is there, also while the sign-in page shows in its place.
  useEffect(() => {
    const query = window.location.search.replace(/^\?/, '');
    if (consents && query) keepAuthorization(query);
  }, [consents]);
  return { here, isUnknown, consents };
}

/** A sign-in through another service lands on `/`: an app's request that waits in this browser comes back once, within ten minutes (entry/apps/authorization.ts). */
function useAccessResumed(path: string, signedIn: boolean): void {
  const apps = useOfSigninOptions((options) => options?.apps === true);
  useEffect(() => {
    if (!signedIn || !apps || path !== '/' || new URLSearchParams(window.location.search).has('signin')) return;
    const resumed = resumeAuthorization();
    if (resumed) navigate(resumed, { replace: true });
  }, [signedIn, apps, path]);
}

/**
 * A sign-in through another service that began in the plain chat goes back there. That is a page of its own. Without boards
 * everybody does, but from what they came here for (`stays`).
 */
function useBackToChat(path: string, signedIn: boolean, stays: boolean): void {
  useEffect(() => {
    if (!signedIn || (hasBoards ? path !== '/' : stays || settingsOfPath(path) !== null)) return;
    const back = takeWayBack() ?? (hasBoards ? null : '/chat');
    if (back) window.location.replace(back);
  }, [signedIn, path, stays]);
}

/** Notes in this browser that a board shows, and whether it is always light or dark; or that none does. */
function useBoardKept(session: ReturnType<typeof auth.get>, mode: ThemeFile['mode'] | undefined): void {
  useEffect(() => {
    if (session === 'signed-out') keepBoardShown(null);
    else if (session === 'signed-in') keepBoardShown(!wall && shownBoard.get()?.mode === 'server' ? 'account' : 'other', mode);
  }, [session, mode]);
}

/**
 * The code of the board itself: at once with a session, and without one as soon as somebody uses a form of these pages, who
 * will soon have one. `<Part>` below asks again for one that did not come.
 */
function useBoardCode(session: ReturnType<typeof auth.get>): void {
  useEffect(() => {
    if (session === 'unknown') return;
    const load = () => void (hasBoards ? signedInPart() : chatSettingsPart()).catch(() => {});
    if (session === 'signed-in') return load();
    const onUse = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.auth-card')) load();
    };
    document.addEventListener('input', onUse);
    document.addEventListener('click', onUse);
    return () => {
      document.removeEventListener('input', onUse);
      document.removeEventListener('click', onUse);
    };
  }, [session]);
}

export function BoardApp({ path }: { path: string }) {
  const board = shownBoard.use();
  const session = auth.use();
  const signedOut = session === 'signed-out';
  const signedIn = session === 'signed-in';
  // Signed out, there is no board to wait for: the standard look shows as it is. Until a board's own
  // theme is known, the page shows the standard look's plain page, light or dark as the board was that
  // showed here last, so that a dark board never opens on a light page.
  const known = board !== null || signedOut;
  // Without boards it is light or dark as the device is, like the chat.
  const theme = hasBoards || signedOut ? board?.theme : WAITING_THEME;
  const tokens = useThemeTokens(theme ?? (known ? undefined : BOARD_WAITING));
  useApplyTheme(tokens, known, !board && signedOut);
  // Invite and reset links.
  const invite = INVITE_ROUTE.exec(path)?.[1];
  const reset = RESET_ROUTE.exec(path)?.[1];

  useEffect(followSession, []);
  useBoardKept(session, theme?.mode);
  useBoardCode(session);
  const access = useAccessAsked(path);
  // The first visit: /welcome instead of the board while it is ahead, and the board again at / once it is over.
  const welcome = useHeld(welcomePage) !== null;
  const visitKnown = useKept(firstVisit).value !== null;
  const stays = Boolean(invite || reset || access.consents || access.isUnknown);
  useEffect(() => {
    if (stays) return;
    if (welcome && path !== '/welcome') navigate('/welcome', { replace: true });
    else if (!welcome && visitKnown && path === '/welcome') navigate('/', { replace: true });
  }, [welcome, visitKnown, path, stays]);
  // After the welcome, which would else take the address that this one goes to.
  useAccessResumed(path, signedIn);
  useBackToChat(path, signedIn, stays);
  // Signed in, the sign-in page's address is the board's.
  useEffect(() => {
    if (signedIn && LOGIN_ROUTE.test(path)) navigate('/', { replace: true });
  }, [signedIn, path]);

  // These links exist in server mode only. A signed-out answer means server mode; a local hub never
  // has accounts, so there these addresses show the board.
  const server = signedOut || board?.mode === 'server';
  const link = !server ? null : invite ? <InvitePage key={invite} code={invite} /> : reset ? <ResetPage key={reset} code={reset} /> : null;
  if (link || signedOut) {
    return (
      <>
        {/* Signed out there is no board: the pages show the standard look whole, its background too. */}
        {signedOut && <StandardBackdrop tokens={tokens} />}
        {link ?? <WithoutSession path={path} tokens={tokens} />}
      </>
    );
  }
  // Signed in, the consent page needs nothing of the board but that it is a server's: it shows
  // before the first visit is known, and on the board's own background; its address shows nothing
  // until it is known whether the server lets apps in.
  if (access.here && access.isUnknown && board?.mode === 'server') return <BoardStatus />;
  if (access.consents && board?.mode === 'server') {
    return (
      <>
        <BoardBackdrop theme={board.theme} tokens={tokens} />
        <AuthorizePage />
      </>
    );
  }
  if (!board) return <NoBoardYet />;
  // Nothing of the board before it is known whether the first visit is ahead.
  if (board.mode === 'server' && !visitKnown) return <BoardStatus />;
  if (!hasBoards) {
    return (
      <Part of={chatSettingsPart} waiting={(failed) => <BoardStatus>{failed ? <PartFailed /> : undefined}</BoardStatus>}>
        {({ ChatSettings }) => <ChatSettings path={path} board={board} />}
      </Part>
    );
  }
  return (
    <Part of={signedInPart} waiting={(failed) => <BoardStatus>{failed ? <PartFailed /> : undefined}</BoardStatus>}>
      {({ SignedIn }) => <SignedIn path={path} board={board} tokens={tokens} />}
    </Part>
  );
}

/** The pages of a server for somebody who is not signed in. */
function WithoutSession({ path, tokens }: { path: string; tokens: ThemeTokens }) {
  // The sign-in page says which changes were not saved.
  const lost = useBoardNotice()?.message ?? null;
  if (FORGOT_ROUTE.test(path)) return <ForgotPage />;
  if (SIGNUP_ROUTE.test(path)) return <SignupPage />;
  // The gallery for a visitor, only where anyone may register; elsewhere the sign-in page.
  if (hasBoards && GALLERY_ROUTE.test(path)) return <VisitorGalleryPage tokens={tokens} signIn={<SignInPage lost={lost} />} />;
  // The front page for someone who came to look: only at `/`. Any other address (the sign-in's own, a
  // tile, a list, an app that asks for access) and an app's request that waits in this browser are a
  // task of the person's, which nothing should stand before; and a screen on a wall is somebody's.
  const looking = hasBoards && path === '/' && !wall && waitingAuthorization() === null;
  return <SignInPage lost={lost} front={looking ? (options) => <FrontPage options={options} tiles={(id) => <StartersToTry id={id} tokens={tokens} />} /> : undefined} />;
}

/** While the first answer is on its way, or why none came. */
function NoBoardYet() {
  const failure = boardFailure.use();
  return (
    <BoardStatus connection={connection.use()}>
      {failure !== null ? (
        <>
          <p className="status-title">{t("Can't reach the server")}</p>
          <p className="status-text">{errorSentence(failure)}</p>
          <button type="button" className="button" onClick={() => void loadBoard()}>
            {t('Try again')}
          </button>
        </>
      ) : undefined}
    </BoardStatus>
  );
}
