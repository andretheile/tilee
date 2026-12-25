import { waitFor as wait } from '../../api/support/wait.ts';

/**
 * Waits until `check` gives something, or says yes. What a workspace does takes longer than an answer of the server: it
 * starts programs, commits and uploads, on a computer that may be busy with other things.
 */
export const waitFor: typeof wait = (check, timeoutMs = 20_000) => wait(check, timeoutMs);
