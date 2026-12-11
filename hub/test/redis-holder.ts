// A hub process that takes part in holding one duty on the real Redis server, for redis-server.test.ts:
// run as a process of its own, so that the test can pause it (SIGSTOP),
// let it go on (SIGCONT) or end it (SIGKILL), as a process that sleeps through its lease's end or dies.
//
//   node hub/test/redis-holder.ts '<json: host, port, user, passwordFile, name, ttlMs, tryEveryMs, sampleMs>'
//
// It prints one JSON line per event and per sample, with the wall clock of this machine (the test's
// own processes are on the same one): {"t", "event": "acquired"|"lost", "token", "reason"} and
// {"t", "held", "token"}, where `held` is what `Lease.held()` says at that moment: what the process
// would act on. "stop" on its standard input stops the duty cleanly and ends the process.

import { RedisSharedState } from '../src/shared-state/redis.ts';
import type { Lease } from '../src/shared-state/types.ts';

const options = JSON.parse(process.argv[2] ?? '{}') as {
  host: string;
  port: number;
  user: string;
  passwordFile: string;
  name: string;
  ttlMs?: number;
  tryEveryMs?: number;
  sampleMs?: number;
};

const say = (line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ t: Date.now(), ...line })}\n`);

const state = new RedisSharedState(
  { url: `redis://${options.user}@${options.host}:${options.port}`, host: options.host, port: options.port, user: options.user, prefix: `${options.user}:`, passwordFile: options.passwordFile },
  { log: () => {}, client: { commandTimeoutMs: 1000, pingEveryMs: 1000, backoffFirstMs: 50, backoffMaxMs: 500 } },
);
let lease: Lease | null = null;
const duty = state.duties.hold(
  options.name,
  {
    acquired(l) {
      lease = l;
      say({ event: 'acquired', token: l.token, owner: l.owner });
    },
    lost(l, reason) {
      say({ event: 'lost', token: l.token, reason });
    },
  },
  { ttlMs: options.ttlMs, tryEveryMs: options.tryEveryMs },
);
setInterval(() => {
  const current = lease;
  say({ held: current ? current.held() : false, token: current?.token ?? null });
}, options.sampleMs ?? 20);

process.stdin.setEncoding('utf8');
process.stdin.on('data', (text: string) => {
  if (!text.includes('stop')) return;
  void duty.stop().then(async () => {
    await state.close();
    say({ event: 'stopped' });
    process.exit(0);
  });
});
say({ event: 'started', process: state.processId });
