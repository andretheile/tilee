// The stress scenarios, in their order of importance (eval/README.md, "The hub under stress").
// `soak` runs only when named.

import big from './big.mjs';
import chats from './chats.mjs';
import everybody from './everybody.mjs';
import hubKill from './hub-kill.mjs';
import herd from './herd.mjs';
import hubStop from './hub-stop.mjs';
import noisy from './noisy.mjs';
import runnerLoss from './runner-loss.mjs';
import rush from './rush.mjs';
import signins from './signins.mjs';
import slowReaders from './slow-readers.mjs';
import soak from './soak.mjs';
import streams from './streams.mjs';

export const SCENARIOS = [hubKill, hubStop, signins, rush, noisy, chats, streams, everybody, herd, big, runnerLoss, slowReaders, soak];

/** Run without --scenario: every scenario but those that run only when named. */
export const ONLY_WHEN_NAMED = new Set(['soak']);
