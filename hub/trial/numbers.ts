// The number of an account is drawn from its handle here, so that a test can name one before it is made and
// after it is gone (e2e/api/support/numbers.ts reckons the same).

import { createHash } from 'node:crypto';

/** `draw` counts the numbers drawn for one account: one that comes back under the handle of an account that is gone gets the next. */
export function idFor(handle: string, draw = 0): string {
  const drawn = createHash('sha256').update(`${draw} ${handle}`).digest().readBigUInt64BE();
  return String(100_000_000_000_000n + (drawn % 900_000_000_000_000n));
}
