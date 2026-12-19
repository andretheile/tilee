// The stress scenarios, in their order of importance (eval/README.md, "The hub under stress").
// `soak` runs only when named.

import hubKill from './hub-kill.mjs';
import hubStop from './hub-stop.mjs';
import noisy from './noisy.mjs';
import signins from './signins.mjs';

export const SCENARIOS = [hubKill, hubStop, signins, noisy];

/** Run without --scenario: every scenario but those that run only when named. */
export const ONLY_WHEN_NAMED = new Set(['soak']);
