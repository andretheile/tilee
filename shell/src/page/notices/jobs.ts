// The jobs of the person's tiles.

import { client } from '../../board-client.ts';
import { jobErrorText } from '../../components/Jobs.tsx';
import { notices } from '../../day/index.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import type { NoticeAction } from '../../parts/notice.ts';
import { boardPathOf } from '../../sheet.ts';
import { goTo, onTheTile, tileTitle, type Around, type Notice, type WordsOf } from './words.ts';

/** The job an entry is about, and its last run where that is the one the entry is about. */
function jobOf({ state }: Around, notice: { tile: { widget: string }; job: string; run?: string }) {
  const job = state.jobs?.jobs.find((one) => one.widget === notice.tile.widget && one.job === notice.job);
  return { job, run: job?.run?.id === notice.run ? job?.run : null, title: job?.title || notice.job };
}

function startAgain(notice: Notice<'job-failed'>, around: Around): NoticeAction | null {
  const { board } = around;
  const { job, run } = jobOf(around, notice);
  const { widget } = notice.tile;
  if (!job) return null;
  // One changed since it was shown starts only from its tile's list of jobs, which shows what it runs now.
  if (run?.code === 'job_changed') {
    return { label: t('Look at it'), run: () => goTo(boardPathOf(board.board.pinned, widget), `article.tile[data-widget="${CSS.escape(widget)}"] .tile-menu-button`) };
  }
  return { label: t('Start again'), stays: true, run: () => client.startJob(widget, notice.job, job.digest, run?.input ?? undefined) };
}

export const jobNotices: WordsOf<'job-request' | 'job-failed' | 'job-done'> = {
  'job-request': (notice, around) => {
    const request = around.state.jobs?.requests.find(({ id }) => id === notice.request);
    return {
      title: t('The builder asks to start {job}', { job: request?.title || jobOf(around, notice).title }),
      sentence: t('On the tile “{tile}”. Nothing runs until you start it.', { tile: tileTitle(around.board, notice.tile) }),
      action: { label: t('Start'), stays: true, run: () => client.answerJobRequest(notice.request, true, request?.input ?? undefined) },
      errorText: jobErrorText,
    };
  },
  'job-failed': (notice, around) => {
    const { title: job } = jobOf(around, notice);
    return {
      title: t('{job} failed', { job }),
      // The job's own sentence, as its tile says it.
      sentence: notice.message ? saidText(notice.message, notice.messageSaid) : onTheTile(around.board, notice.tile),
      action: startAgain(notice, around),
      putAway: {
        label: t('Put this result away'),
        name: t('Put the result of {job} away', { job }),
        run: async () => {
          await client.putAwayJob(notice.run);
          await notices.load();
        },
      },
      errorText: jobErrorText,
    };
  },
  'job-done': (notice, around) => {
    const { title: job, run } = jobOf(around, notice);
    return {
      title: t('{job} is done', { job }),
      // What the job said at its end, as its tile knows it.
      sentence: run?.message ? saidText(run.message, run.messageSaid) : onTheTile(around.board, notice.tile),
      action: null,
      errorText: jobErrorText,
    };
  },
};
