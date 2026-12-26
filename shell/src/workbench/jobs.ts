// The jobs of the person's tiles, long scripts that only the person starts: the list with the one that runs and what the
// builder asks to start, and what the person does with them.

import { errorSentence, notWoken, offlineSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { ask, kept, useOf, type Job, type Jobs } from '../server/index.ts';

export const jobs = kept('GET /api/jobs');

/** The jobs of a tile, in its own order; none while they are not known. */
export const useJobsOf = (tile: string): readonly Job[] => useOf(jobs, ({ value }) => value?.jobs.filter((job) => job.widget === tile) ?? []);

export const running = ({ run }: Job): boolean => run?.state === 'running';

/**
 * Starts a job as it was shown (`digest`, which the list gave with its command, keys and limit), with the person's answer to
 * its question where it asks one. When the job changed since, the hub refuses, and the list is there anew to show it again.
 */
export async function startJob({ widget, job, digest }: Pick<Job, 'widget' | 'job' | 'digest'>, input: string | undefined): Promise<void> {
  try {
    await ask('POST /api/widgets/{tile}/jobs/{job}/start', { tile: widget, job, body: { digest, input } });
  } finally {
    await jobs.load();
  }
}

export async function stopJob(run: string): Promise<void> {
  await ask('POST /api/jobs/{run}/stop', { run });
  await jobs.load();
}

/** Puts an ended run's result away on its tile, for every page of the account. */
export async function putAwayJob(run: string): Promise<void> {
  await ask('POST /api/jobs/{run}/put-away', { run });
  await jobs.load();
}

/** The person answers the builder's request: starts the job, with the answer to its question where it asks one. */
export async function startRequested(request: string, input: string | undefined): Promise<void> {
  try {
    await ask('POST /api/jobs/requests/{request}/start', { request, body: { input } });
  } finally {
    await jobs.load();
  }
}

/** Not now: the job stays on its tile. */
export async function declineRequested(request: string): Promise<void> {
  try {
    await ask('POST /api/jobs/requests/{request}/decline', { request });
  } finally {
    await jobs.load();
  }
}

/** Why no job can start now, or null. `reachable`: the workspace takes a start now, also by waking for it (canReach). */
export function jobsBlocked({ available, over }: Jobs, reachable: boolean): string | null {
  if (!available) return t('Jobs need an update of this server first. Ask your administrator.');
  if (!reachable) return t('Your AI is offline.');
  if (over) return t('Your space for files and the database is full.');
  return null;
}

/** Why a start or a stop did not go, in the page's words. */
export function jobErrorText(error: unknown): string {
  // The start waited for a wake that failed.
  if (notWoken(error)) return t('Your AI could not be woken, so the job did not start. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'job_running':
        return t('Another job is running. One runs at a time.');
      case 'workspace_offline':
        return offlineSentence(error);
      case 'not_protected':
        return t('Jobs need an update of this server first. Ask your administrator.');
      case 'over_allowance':
        return t('Your space for files and the database is full. Make room first.');
      case 'unknown_job':
        return t('This job is not in the tile any more.');
      case 'job_changed':
        return t('This job was changed after it was shown. Look at what it runs now, then start it again.');
      case 'request_expired':
        return t('This request waited more than 24 hours and has ended. Ask the builder again if you still want it.');
      case 'invalid_input':
        return t('This answer is not one the job takes. Pick another, then start it.');
      default:
        return errorSentence(error);
    }
  }
  return t("Can't reach the server. Check your connection.");
}
