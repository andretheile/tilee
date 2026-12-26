// The bell with everything the page knows: each area's words for the hub's entries, and the page's own problems.

import { useSignIn } from '../../agents/index.ts';
import { NoticesBell } from '../../day/index.ts';
import { firstVisit, session } from '../../entry/index.ts';
import { useNow } from '../../hooks.ts';
import { useHeld } from '../../parts/held.ts';
import { useAskingTiles } from '../../parts/asking.ts';
import type { NoticeWords } from '../../parts/notice.ts';
import { useKept, type NoticeEntry, type BoardResponse } from '../../server/index.ts';
import type { NoticeKind } from '../../shared/index.ts';
import { proposals, tasks, troubles } from '../../tile/index.ts';
import { jobs as ownJobs } from '../../workbench/index.ts';
import { administratorNotices } from './administrator.ts';
import { chatNotices } from './chat.tsx';
import { dayNotices } from './day.tsx';
import { entryNotices } from './entry.tsx';
import { galleryNotices } from './gallery.tsx';
import { jobNotices } from './jobs.ts';
import { pageProblems } from './problems.ts';
import { refreshNotices } from './refresh.tsx';
import { sharingNotices } from './sharing.tsx';
import { workbenchNotices } from './workbench.tsx';
import type { Around, Notice, WordsOf } from './words.ts';

const WORDS: WordsOf<NoticeKind> = {
  ...dayNotices,
  ...chatNotices,
  ...entryNotices,
  ...jobNotices,
  ...workbenchNotices,
  ...refreshNotices,
  ...sharingNotices,
  ...galleryNotices,
  ...administratorNotices,
};

function wordsOf(entry: NoticeEntry, around: Around): NoticeWords | null {
  // Its facts are those of its kind.
  const words = WORDS[entry.kind as NoticeKind] as ((notice: NoticeEntry, around: Around) => NoticeWords) | undefined;
  // A kind that a newer hub has and this page does not know yet is left out.
  return words?.(entry, around) ?? null;
}

export function Bell({ board }: { board: BoardResponse }) {
  const here = session.use();
  const making = useKept(firstVisit).value?.workspace ?? null;
  const { value: jobs } = useKept(ownJobs);
  // An AI's entry offers no second sign-in while one shows on the page.
  const signingIn = useSignIn().login !== null;
  const known = { board, session: here, making, jobs, troubles: useHeld(troubles), tasks: useHeld(tasks), proposed: useKept(proposals).value?.proposed ?? [], now: useNow(), signingIn };
  // The tiles on the open page that ask for their missing key themselves: no notice says it again.
  const asking = useAskingTiles();
  const isSaid = (entry: NoticeEntry): boolean => {
    if (entry.kind !== 'refresh-failed') return false;
    const { missingSecrets, tile } = entry as Notice<'refresh-failed'>;
    return missingSecrets.length > 0 && asking.has(tile.widget);
  };
  return (
    <NoticesBell
      wordsOf={(entry, opens) => (isSaid(entry) ? null : wordsOf(entry, { ...known, opens }))}
      problems={(opens) => pageProblems({ ...known, opens })}
    />
  );
}
