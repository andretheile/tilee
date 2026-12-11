// A worker for workers.test.ts: it does what each task says, whatever its kind: answers, works for a
// while, throws, ends its thread, or tells the flags of Node it was started with. The pool cannot
// tell it from the hub's own worker.ts.

import { parentPort } from 'node:worker_threads';

const port = parentPort!;
port.on('message', (message: { id: number; kind: string; payload: { do: string; ms?: number; value?: unknown } }) => {
  const { do: what, ms = 0 } = message.payload;
  const value = what === 'flags' ? process.execArgv : message.payload.value;
  if (what === 'exit') process.exit(3);
  if (what === 'throw') {
    port.postMessage({ id: message.id, ok: false, error: { name: 'RangeError', message: 'thrown on purpose' } });
    return;
  }
  if (what === 'spin') {
    const until = Date.now() + ms;
    while (Date.now() < until);
  }
  if (what === 'wait') {
    setTimeout(() => port.postMessage({ id: message.id, ok: true, result: { kind: message.kind, value } }), ms);
    return;
  }
  port.postMessage({ id: message.id, ok: true, result: { kind: message.kind, value } });
});
port.postMessage({ ready: true });
