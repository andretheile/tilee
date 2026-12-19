// `hub-kill`: a crash in the middle of the active stage. The hub's process is killed with SIGKILL and
// started again on the same data folder and ports, three times at different moments, while chats run
// and the pages write data.

import { RECONNECT_S, RUN_END_S } from './bounds.mjs';
import { restartKey, restartScenario } from './restart.mjs';

/** Three crashes: one could fall into a quiet moment; three at different moments catch a run's start, its middle and its end. */
const RESTARTS = 3;
/** Each page writes its own entry about every 2 seconds: with 100 pages, 50 writes a second around each kill. */
const WRITE_EVERY_MS = 2000;
/** A page sends its next message up to 5 seconds after its run ended. */
const CHAT_PAUSE_MS = 5000;

export default {
  name: 'hub-kill',
  summary: 'the hub is killed (SIGKILL) and started again three times in the middle of chats and writes',
  key: restartKey,
  minutes: (o) => (o.seconds + 60) / 60,
  run: (world, o) =>
    restartScenario(world, o, {
      signal: 'SIGKILL',
      restarts: RESTARTS,
      bounds: { reconnectS: RECONNECT_S, runEndS: RUN_END_S, writeEveryMs: WRITE_EVERY_MS, chatPauseMs: CHAT_PAUSE_MS },
    }),
};
