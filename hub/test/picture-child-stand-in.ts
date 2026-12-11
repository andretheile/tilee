// A stand-in for picture-child.ts in the lane's tests: started by the
// lane as the real one is (its limits, an empty environment, the two paths and the bounds), it does
// what its input file says instead of drawing, and answers in the same form:
//
//   sleep <ms>     waits, then answers a picture
//   spin           computes until it is ended
//   grow <MB>      takes that much memory, touched, then waits to be ended
//   env            answers what it has of an environment and of its limits (/proc/self/limits)
//   anything else  answers a picture at once
//
// With FAIL_CHECK in its name (a copy the tests make), `--check` fails, as a hub without the
// decoder's library for its platform does.

import fs from 'node:fs';

const args = process.argv.slice(2);
const answer = (outcome: unknown) => process.stdout.write(`${JSON.stringify(outcome)}\n`);
const picture = { ok: true, kind: 'png', type: 'image/png', width: 1, height: 1, frames: 1, size: 1, ms: 1 };

if (args[0] === '--check') {
  if (import.meta.url.includes('FAIL_CHECK')) process.exit(1);
  answer({ ok: true, sharp: 'stand-in', vips: 'none', loaders: [] });
} else {
  const [input, output] = args;
  const say = fs.readFileSync(input!, 'utf8').trim().split(/\s+/);
  if (say[0] === 'sleep') await new Promise((resolve) => setTimeout(resolve, Number(say[1])));
  if (say[0] === 'spin') for (;;);
  if (say[0] === 'grow') {
    const kept: Buffer[] = [];
    for (let i = 0; i < Number(say[1]); i++) kept.push(Buffer.alloc(1024 * 1024, 1));
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
  if (say[0] === 'env') {
    let limits = '';
    try {
      limits = fs.readFileSync('/proc/self/limits', 'utf8');
    } catch {
      limits = '';
    }
    answer({ ok: false, refusal: 'invalid', env: Object.keys(process.env), limits, pid: process.pid });
  } else {
    fs.writeFileSync(output!, 'x');
    answer(picture);
  }
}
