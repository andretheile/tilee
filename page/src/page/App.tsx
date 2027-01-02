// The page by its address. What anyone may open without an account is here and in this script: a public
// link, the page of an account, Explore. Everything else is a part that loads on its own (chunks.ts), so
// that a visitor who follows a link does not wait for the code of a board: the help, the operator's
// texts, and the board's own addresses (BoardApp.tsx). The first script (early.ts) asks for the part an
// address needs while this one is still on its way.

import { isReservedHandle, OPERATOR_TEXT_ADDRESSES, OPERATOR_TEXTS } from '../shared/index.ts';
import { chunk } from '../chunks.ts';
import { StandardLookUnlessBoard } from '../look/index.ts';
import { PageBuildNotice, ReachBanner } from '../parts/Connection.tsx';
import { BoardStatus, Part, PartFailed, UntilItStops } from '../parts/Part.tsx';
import { useApplyTheme, usePath, useThemeTokens } from '../parts/hooks.ts';
import { BOARD_WAITING } from './waiting.ts';
import { useLanguage } from '../i18n/index.ts';
import { wall } from '../parts/wall.ts';
import { FrontBar } from '../parts/FrontBar.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { ExploreView, PageView, PublicPage } from '../visitors/index.ts';

const aboutPart = chunk(() => import('./AboutPage.tsx'));
const boardPart = chunk(() => import('./BoardApp.tsx'));
const helpPart = chunk(() => import('../help/index.ts'));
const noticePart = chunk(() => import('./NoticePage.tsx'));
const selfHostPart = chunk(() => import('./SelfHostPage.tsx'));
const talkPart = chunk(() => import('./TalkApp.tsx'));
const wallPart = chunk(() => import('./Wall.tsx'));
const visitorBoard = chunk(() => import('./VisitorBoard.tsx'));

const PUBLIC_ROUTE = /^\/p\/([A-Za-z0-9_-]{1,100})\/?$/;
const EXPLORE_ROUTE = /^\/explore\/?$/;
/** The plain chat, and one conversation of it. */
const TALK_ROUTE = /^\/chat(?:\/|$)/;
/** What Tilee is. */
const ABOUT_ROUTE = /^\/about\/?$/;
/** How to have a Tilee of one's own. */
const SELF_HOST_ROUTE = /^\/selfhost\/?$/;
/** The help and the page of one part of it; which parts there are, the help knows (help/address.ts). */
const HELP_ROUTE = /^\/(?:help|hilfe)(?:\/[^/]+)?\/?$/;
/**
 * The operator's texts, the privacy notice, the imprint and the
 * terms of use, each at its addresses (the latter two with a German twin).
 */
const OPERATOR_TEXT_ROUTES = OPERATOR_TEXTS.map((text) => ({ text, route: new RegExp(`^/(?:${OPERATOR_TEXT_ADDRESSES[text].join('|')})/?$`) }));
/** A page: one segment that is a handle and not a path of the shell. */
const PAGE_ROUTE = /^\/([a-z0-9][a-z0-9_-]{0,39})\/?$/;

export function App() {
  // The whole page renders again in the other language when it changes.
  useLanguage();
  return (
    <>
      {wall ? (
        <Part of={wallPart} waiting={() => null}>
          {({ Wall }) => <Wall />}
        </Part>
      ) : (
        <>
          <ReachBanner />
          <PageBuildNotice />
        </>
      )}
      <UntilItStops>
        <Routes />
      </UntilItStops>
    </>
  );
}

function Routes() {
  const path = usePath();
  const publicToken = PUBLIC_ROUTE.exec(path)?.[1];
  // A public link needs no account: it never starts what a signed-in person's page needs.
  if (publicToken) return <PublicPage key={publicToken} token={publicToken} />;
  // Pages need no account either; a signed-in visitor's board is only used to put widgets on it.
  if (EXPLORE_ROUTE.test(path)) return <ExploreView />;
  // The operator's texts are anyone's, signed in or not, and start no board.
  const notice = OPERATOR_TEXT_ROUTES.find(({ route }) => route.test(path))?.text;
  if (notice) {
    return (
      <Part of={noticePart} waiting={(failed) => <TextComing failed={failed} />}>
        {({ NoticePage }) => <NoticePage key={notice} notice={notice} />}
      </Part>
    );
  }
  // So is the help.
  if (HELP_ROUTE.test(path)) {
    return (
      <Part of={helpPart} waiting={(failed) => <TextComing failed={failed} />}>
        {({ HelpPage }) => <HelpPage path={path} />}
      </Part>
    );
  }
  if (ABOUT_ROUTE.test(path)) {
    return (
      <Part of={aboutPart} waiting={(failed) => <UnderBar here="about" failed={failed} />}>
        {({ AboutPage }) => <AboutPage />}
      </Part>
    );
  }
  if (SELF_HOST_ROUTE.test(path)) {
    return (
      <Part of={selfHostPart} waiting={(failed) => <UnderBar here="selfhost" failed={failed} />}>
        {({ SelfHostPage }) => <SelfHostPage />}
      </Part>
    );
  }
  // The plain chat has a session of its own, and nothing of a board.
  if (TALK_ROUTE.test(path)) {
    return (
      <Part of={talkPart} waiting={(failed) => <TextComing failed={failed} />}>
        {({ TalkApp }) => <TalkApp path={path} />}
      </Part>
    );
  }
  const handle = PAGE_ROUTE.exec(path)?.[1];
  if (handle && !isReservedHandle(handle)) return <PageView key={handle} handle={handle} board={visitorBoard} />;
  return (
    <Part of={boardPart} waiting={(failed) => <BoardComing failed={failed} />}>
      {({ BoardApp }) => <BoardApp path={path} />}
    </Part>
  );
}

/** Before the board's code is there: what the board itself shows while it loads, so that nothing changes when it takes over. */
function BoardComing({ failed }: { failed: boolean }) {
  useApplyTheme(useThemeTokens(BOARD_WAITING), false);
  return <BoardStatus connection={failed ? undefined : 'connecting'}>{failed ? <PartFailed /> : undefined}</BoardStatus>;
}

/** The same before the help or a text of the operator's, which keep the look of a board they were opened from. */
function TextComing({ failed }: { failed: boolean }) {
  return (
    <div className="public-page">
      <StandardLookUnlessBoard />
      <main className="public-status">{failed ? <PartFailed /> : <LoadingRows />}</main>
    </div>
  );
}

/** The same before a page that the front page's bar leads to, which stays where it is meanwhile. */
function UnderBar({ here, failed }: { here: 'about' | 'selfhost'; failed: boolean }) {
  return (
    <div className="front-page">
      <StandardLookUnlessBoard />
      <FrontBar here={here} />
      <main>{failed ? <PartFailed /> : <LoadingRows />}</main>
    </div>
  );
}
