// `signins`: every page signs in at the same moment (one page per account, each from an address of
// its own), and each that is refused comes back when the answer tells it to (its Retry-After). The
// page's form does not come back by itself: it shows the refusal and the person presses again, so
// this is a rush at its keenest. The hub checks at most two passwords at once (PASSWORD_CHECKS in
// hub/src/hub.ts) and refuses a third at once with 429 `busy` and Retry-After: 1 (account-api.ts);
// it takes 30 attempts per address in 15 minutes (SIGN_IN_ATTEMPTS).

import { addressOf, eachLimited } from '../../load/seed.mjs';
import { failureOf } from '../../load/stats.mjs';
import { verdict } from '../verdicts.mjs';
import { LOOP_P99_MS } from './bounds.mjs';
import { sleep } from '../world.mjs';

/**
 * A person who is told to come back later than this, or still waits after it, gives up: three
 * minutes, ten times what a thousand sign-ins cost the hub's two password checks at about 50 ms each.
 */
const GIVE_UP_S = 180;
/** Sign-ins sent at once: enough that every page is waiting on the hub at the same moment. */
const AT_ONCE = 1000;

/** One sign-in as the form sends it; resolves with { ok, status, code, retryAfterS }. */
async function signInOnce(origin, address, login, password) {
  try {
    const res = await fetch(`${origin}/api/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', origin, 'x-forwarded-for': address },
      body: JSON.stringify({ login, password }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (res.ok) return { ok: true, status: res.status };
    let code = 'error';
    try {
      code = JSON.parse(text).error.code;
    } catch {
      // Not JSON.
    }
    const header = res.headers.get('retry-after');
    const retryAfterS = header !== null && /^\d+$/.test(header.trim()) ? Number(header) : null;
    return { ok: false, status: res.status, code, retryAfterS };
  } catch (error) {
    return { ok: false, status: 0, code: failureOf(error).slice(2), retryAfterS: null };
  }
}

export default {
  name: 'signins',
  summary: 'every account signs in at the same moment, each from an address of its own, and comes back when told to',
  minutes: (o) => 1 + Math.min(GIVE_UP_S, o.accounts * 0.06) / 60,
  key: (entry) => {
    const n = entry.numbers;
    return `${n.in} of ${n.pages} in after ${n.lastInS} s, ${n.perSecond}/s; refusals ${Object.entries(n.refusals).map(([k, v]) => `${v}× ${k}`).join(', ') || 'none'}`;
  },
  async run(world, o) {
    await world.start();
    const count = world.accounts.length;
    const outcomes = new Array(count).fill(null);
    const refusals = {};
    let withoutWhen = 0;
    let gaveUp = 0;
    const inAt = [];
    const meter = world.meter('signins');
    const started = performance.now();
    const deadline = started + GIVE_UP_S * 1000;
    await eachLimited([...Array(count).keys()], AT_ONCE, async (i) => {
      const address = addressOf(i, 'page');
      for (;;) {
        const sent = performance.now();
        const answer = await signInOnce(world.hub.origin, address, world.accounts[i].handle, world.password);
        const t = performance.now();
        world.recorder.record('page.sign-in', t - sent, answer.ok ? null : `${answer.status} ${answer.code}`);
        if (answer.ok) {
          inAt.push((t - started) / 1000);
          outcomes[i] = 'in';
          return;
        }
        const key = `${answer.status} ${answer.code}`;
        refusals[key] = (refusals[key] ?? 0) + 1;
        if (answer.retryAfterS === null) {
          // A refusal that does not say when: the page tries again as for `busy`, after a second.
          withoutWhen += 1;
        }
        const waitMs = (answer.retryAfterS ?? 1) * 1000;
        if (t + waitMs > deadline) {
          gaveUp += 1;
          outcomes[i] = key;
          return;
        }
        await sleep(waitMs);
      }
    });
    const stage = meter.finish();
    const lastInS = inAt.length ? Math.round(Math.max(...inAt) * 10) / 10 : null;
    const inCount = outcomes.filter((x) => x === 'in').length;
    const why = {};
    for (const x of outcomes) if (x !== 'in') why[x] = (why[x] ?? 0) + 1;
    const loopP99 = stage.loop?.p99 ?? null;
    const notes = [];
    if (gaveUp > 0) notes.push(`${gaveUp} pages gave up: ${Object.entries(why).map(([k, v]) => `${v} after ${k}`).join(', ')}`);
    const verdicts = [
      verdict(`the main loop's 99th of 100 stays under ${LOOP_P99_MS} ms while the passwords are checked`, loopP99 !== null && loopP99 < LOOP_P99_MS, { p99: loopP99, max: stage.loop?.max ?? null }, { ms: LOOP_P99_MS }),
      verdict('every refusal says when to come back (a Retry-After)', withoutWhen === 0, { refusals: Object.values(refusals).reduce((a, b) => a + b, 0), withoutRetryAfter: withoutWhen }, { withoutRetryAfter: 0 }),
      verdict(`everyone is in at the end, each having come back when told to, within ${GIVE_UP_S} s`, inCount === count, { in: inCount, of: count, lastInS }, { seconds: GIVE_UP_S }),
    ];
    return {
      verdicts,
      notes,
      stages: [stage],
      numbers: { pages: count, in: inCount, lastInS, perSecond: lastInS ? Math.round((inCount / lastInS) * 10) / 10 : null, refusals, gaveUp: why },
    };
  },
};
