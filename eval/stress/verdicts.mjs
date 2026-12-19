// The pure parts of the stress scenarios' verdicts: a verdict, the comparison of a stage's requests
// with a baseline's, a straight line fitted through samples, and the numbers of a list.

import { percentile } from '../load/stats.mjs';

/** One verdict: `what` a plain sentence, whether it held, what was measured and the bound it was held against. */
export function verdict(what, ok, measured, bound) {
  return { what, ok: Boolean(ok), measured, bound };
}

const round = (n, places = 1) => (n === null || n === undefined ? null : Math.round(n * 10 ** places) / 10 ** places);

/** Median and last of a list of numbers (the last as the largest), and how many. */
export function medianAndLast(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  return { count: sorted.length, median: round(percentile(sorted, 50)), last: round(sorted.at(-1) ?? null) };
}

/**
 * The kinds of request whose 99th of 100 grew past the bound of the baseline's: more than `factor`
 * times and more than `floorMs` above it (a few milliseconds more of a fast request are noise of
 * one machine, not harm). Kinds with fewer than `minCount` answers in either are left out: their
 * 99th is one request. Returns every kind compared, with `ok`.
 */
export function againstBaseline(baseline, now, { factor, floorMs, minCount = 20, kinds = null }) {
  const out = [];
  for (const [kind, then] of Object.entries(baseline ?? {})) {
    if (kinds && !kinds.test(kind)) continue;
    const after = now?.[kind];
    if (!after || then.count - then.failed < minCount || after.count - after.failed < minCount || then.p99 === null || after.p99 === null) continue;
    const bound = Math.max(then.p99 * factor, then.p99 + floorMs);
    out.push({ kind, baseline: then.p99, now: after.p99, bound: round(bound), ok: after.p99 <= bound });
  }
  return out;
}

/**
 * The straight line through points [x, y] by least squares: its slope (y per x) and where it
 * crosses x = 0; null with fewer than two points or all at one x.
 */
export function fitLine(points) {
  const n = points.length;
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of points) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx };
}

/** The failures of a stage's requests by status and code, over every kind or those `kinds` matches. */
export function failuresBy(requests, kinds = null) {
  const all = {};
  for (const [kind, k] of Object.entries(requests ?? {})) {
    if (kinds && !kinds.test(kind)) continue;
    for (const [failure, n] of Object.entries(k.failures ?? {})) all[failure] = (all[failure] ?? 0) + n;
  }
  return all;
}

/** The sum of the counts of an object of counts. */
export const total = (counts) => Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0);
