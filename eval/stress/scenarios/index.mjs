// The stress scenarios, in their order of importance (eval/README.md, "The hub under stress").
// `soak` runs only when named.

import hubKill from './hub-kill.mjs';
import hubStop from './hub-stop.mjs';
import signins from './signins.mjs';

export const SCENARIOS = [hubKill, hubStop, signins];

/** Run without --scenario: every scenario but those that run only when named. */
export const ONLY_WHEN_NAMED = new Set(['soak']);
