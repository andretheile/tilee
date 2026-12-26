// Puts the day where the page shows it: Today over the board, the bell in the bar, and its cards under the answers in
// the chat. It also gives the day what other areas know.

import { useEffect, useMemo, type ReactNode } from 'react';
import { underAnswer } from '../chat/index.ts';
import { board, inBar, loadBoard, showBoard, type Came } from '../board/index.ts';
import {
  FitCards,
  fits,
  forgetThisDevice,
  keepNotices,
  PlaybooksChanged,
  RoutineCards,
  routines,
  SurroundingsProvider,
  Today,
  type Surroundings,
} from '../day/index.ts';
import { account } from '../entry/index.ts';
import { useLanguage } from '../i18n/index.ts';
import { useKept, whenLeaving, type BoardResponse } from '../server/index.ts';
import { parseWidgetRef } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { audienceIn, audienceSentence, givenIn, otherServers, shares } from '../sharing/index.ts';
import { Bell } from './notices/Bell.tsx';

export const today = new Today({
  get: board.get,
  show: (now) => showBoard(() => now as Came['board']),
  refresh: loadBoard,
});

underAnswer.add({ at: 'routines', load: () => void routines.load(), OfRun: RoutineCards });
underAnswer.add({ at: 'rules', load: () => void fits.load(), OfRun: FitCards });
underAnswer.add({ at: 'playbooks', OfAnswer: ({ message: { playbooks }, titleOf }) => playbooks && playbooks.length > 0 && <PlaybooksChanged names={playbooks} titleOf={titleOf} /> });

inBar.add(Bell);

// While the session still may say so: a browser that is no longer signed in gets nothing more on its lock screen.
whenLeaving(() => {
  return forgetThisDevice([board.get()?.user, account.get().value?.user.handle].filter((handle) => handle !== undefined));
});

const accountOf = ({ mode, user }: BoardResponse): string | null => (mode === 'server' ? user : null);

function useAudienceOf(): (tile: string) => string {
  const [shared, away] = [useKept(shares).value, useKept(otherServers).value];
  return (tile) => audienceSentence({ audience: audienceIn(shared, tile), away: givenIn(away, tile) });
}

function useAround(board: BoardResponse): Surroundings {
  // A tile's title is in the page's language.
  const language = useLanguage();
  return useMemo(
    () => ({
      appName: board.appName,
      account: accountOf(board),
      tiles: () =>
        Object.entries(board.widgets)
          .filter(([name]) => !parseWidgetRef(name))
          .map(([name, info]) => ({ name, title: shownTitle(info.manifest) }))
          .sort((a, b) => a.title.localeCompare(b.title)),
      useAudienceOf,
    }),
    [board, language],
  );
}

/** Everything of a signed-in person's page, with the day in it. */
export function WithDay({ board, children }: { board: BoardResponse; children: ReactNode }) {
  useEffect(() => {
    today.start();
    return () => today.stop();
  }, []);
  const account = accountOf(board);
  useEffect(() => (account === null ? undefined : keepNotices()), [account]);
  return <SurroundingsProvider value={useAround(board)}>{children}</SurroundingsProvider>;
}
