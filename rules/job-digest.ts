// The digest of a job's definition: what the page showed a person of a job before they started it, as
// one short word. The hub sends it with the start, the runner makes it again from the widget.json it
// has now, and starts nothing when the two differ. So both must write the same text to the last
// character, for a job of any kind; one text that both import (the workspace package @tilee/rules).
//
// Beside job-ask.ts and not in it: the page reads that one, and this needs Node's own hash.

import { createHash } from 'node:crypto';
import { askDigestPart, type JobAsk } from './job-ask.ts';

/** What of a job the person was shown: whatever is here cannot change between their start and the run. */
export interface DigestedJob {
  /** As the manifest has it, without the white space around it. */
  command: string;
  limitMs: number;
  /** The names of the secrets it gets, in any order. */
  secrets: readonly string[];
  /** The project whose user runs it, so that a job the person started cannot run as another project's. */
  project?: string | undefined;
  /** Its question, so that an answer is never given to another question. */
  ask?: JobAsk | undefined;
}

/**
 * SHA-256, in lower-case hex, of the JSON text {"command":…,"limit":<minutes>,"secrets":[…]}: the
 * limit in whole minutes, the secrets' names sorted, each once. A project's job has "project" before
 * "secrets", and a job that asks has its question first, as askDigestPart writes it:
 * {"ask":{…},"command":…}. The text is fixed: a hub and a runner of different versions compare it, so
 * a field may only be added for jobs that have not had it, and stands there only for those.
 */
export function jobDigest(job: DigestedJob): string {
  const text = JSON.stringify({
    ...(job.ask ? { ask: askDigestPart(job.ask) } : {}),
    command: job.command,
    limit: Math.round(job.limitMs / 60_000),
    ...(job.project ? { project: job.project } : {}),
    secrets: [...new Set(job.secrets)].sort(),
  });
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
