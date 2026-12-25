// `hub-stop`: the stop a deployment makes, in the middle of the active stage: SIGTERM (the hub closes
// its streams and servers and ends within 3 seconds, TO_STOP in crates/hub/src/main.rs), then the start on the same
// data folder and ports, three times at different moments, while chats run and the pages write data.
// Besides the verdicts of `hub-kill`, each stop gives its gap (`gapMs`): from the first failed
// request of a page to the first answered one, what a deployment costs the people on the page.

import { RECONNECT_S, RUN_END_S } from './bounds.mjs';
import { restartKey, restartScenario } from './restart.mjs';

/** Three stops at different moments, as `hub-kill`. */
const RESTARTS = 3;
/** Each page writes its own entry about every 2 seconds, as `hub-kill`. */
const WRITE_EVERY_MS = 2000;
/** A page sends its next message up to 5 seconds after its run ended. */
const CHAT_PAUSE_MS = 5000;

export default {
  name: 'hub-stop',
  summary: 'the hub is stopped as a deployment stops it (SIGTERM) and started again, three times, in the middle of chats and writes',
  key: restartKey,
  minutes: (o) => (o.seconds + 60) / 60,
  run: (world, o) =>
    restartScenario(world, o, {
      signal: 'SIGTERM',
      restarts: RESTARTS,
      bounds: { reconnectS: RECONNECT_S, runEndS: RUN_END_S, writeEveryMs: WRITE_EVERY_MS, chatPauseMs: CHAT_PAUSE_MS },
    }),
};
