// The offer check's price and its resolving, the hub's side: a copy made to crowd the search's table
// is judged within the budget, and the text is searched as written and resolved, both, entities
// resolved again in what was resolved.

import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { JUDGE_STEP_BUDGET, judgeCopy, scanCopy, searchOwnerData } from '../src/library-check.ts';

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p id="v">-</p><script>board.onData((d) => { document.getElementById("v").textContent = d?.count ?? "-"; });</script></body></html>\n';
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };
const SCRIPTED = { ...MANIFEST, refresh: { command: './refresh.mjs', every: '1h' } };

function files(extra: Record<string, string> = {}, manifest: Record<string, unknown> = MANIFEST) {
  const out: Record<string, string> = { 'index.html': PAGE, 'widget.json': `${JSON.stringify(manifest, null, 2)}\n`, 'example.json': '{ "count": 3 }\n', ...extra };
  return Object.entries(out).map(([p, content]) => ({ path: p, content }));
}

/** A fixed sequence of numbers (xorshift), so that nothing here depends on Math.random. */
function sequence(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x;
  };
}

/** A text of characters that are all multiples of 2^14 (U+4000, U+8000, U+C000). */
function clustered(chars: number, seed: number): string {
  const letters = ['\u4000', '\u8000', '\uC000'];
  const next = sequence(seed);
  let out = '';
  for (let i = 0; i < chars; i++) out += letters[next() % 3];
  return out;
}

/**
 * The same of three other characters outside ASCII (一, 二 and 三, U+4E00, U+4E8C and U+4E09): as
 * many windows that differ, lower-cased the same way, and with hashes that differ in their low bits.
 * (U+4001, U+8001 and U+C001 would not do: their windows' hashes all differ from each other by a
 * multiple of 2^14, and crowd the table just the same.)
 */
function spread(chars: number, seed: number): string {
  const letters = ['\u4e00', '\u4e8c', '\u4e09'];
  const next = sequence(seed);
  let out = '';
  for (let i = 0; i < chars; i++) out += letters[next() % 3];
  return out;
}

/** The same of three ordinary letters. */
function plain(chars: number, seed: number): string {
  const letters = ['a', 'b', 'c'];
  const next = sequence(seed);
  let out = '';
  for (let i = 0; i < chars; i++) out += letters[next() % 3];
  return out;
}

function bestOf(times: number, run: () => void): number {
  run();
  let best = Infinity;
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

describe('the budget of a judgment counts all the work', () => {
  it('a copy whose characters are all multiples of 2^14 is judged as quickly as one of three other characters', () => {
    const data = { list: Array.from({ length: 25_000 }, (_, i) => clustered(12, 1000 + i)) };
    const controlData = { list: Array.from({ length: 25_000 }, (_, i) => spread(12, 1000 + i)) };
    const hostile = files({ 'index.html': clustered(85_000, 1), 'refresh.mjs': clustered(84_000, 2) }, SCRIPTED);
    const control = files({ 'index.html': spread(85_000, 1), 'refresh.mjs': spread(84_000, 2) }, SCRIPTED);
    const hostileMs = bestOf(3, () => scanCopy(hostile, data));
    const controlMs = bestOf(3, () => scanCopy(control, controlData));
    console.log(`the clustered copy scanned in ${hostileMs.toFixed(0)} ms, the other one in ${controlMs.toFixed(0)} ms`);
    // A table that lets such windows crowd into 32 slots takes about 199 ms against 11.
    expect(hostileMs).toBeLessThan(2 * controlMs + 30);
  }, 60_000);

  it('the windows of such a text spread over the table: filling it takes about one step a window', () => {
    const text = clustered(160_000, 3);
    const windows = text.length - 11;
    // One string that stands nowhere: what is spent is the table's.
    const found = searchOwnerData([text], [clustered(12, 99)], JUDGE_STEP_BUDGET);
    expect(found.exhausted).toBe(false);
    expect(found.steps).toBeLessThan(2 * windows);
  });

  it('the steps of filling the table count against the budget', () => {
    const text = plain(10_000, 4);
    expect(searchOwnerData([text], [plain(12, 5)], 5_000)).toMatchObject({ exhausted: true });
    expect(searchOwnerData([text], [plain(12, 5)], 50_000)).toMatchObject({ exhausted: false });
  });

  it('through the judgment: such a copy with its data is judged within the budget, not refused for its price', () => {
    const data = { list: Array.from({ length: 25_000 }, (_, i) => clustered(12, 1000 + i)) };
    const judged = judgeCopy(files({ 'index.html': clustered(85_000, 10), 'refresh.mjs': clustered(84_000, 100) }, SCRIPTED), [], data, 'tally');
    expect(judged.problems.map((p) => p.reason)).not.toContain('too_costly');
  });
});

describe('what resolving entities and escapes must not lose', () => {
  const reasons = (page: string, data: unknown) => judgeCopy(files({ 'index.html': page }), [], data, 'tally').problems.map((p) => p.reason);

  it('a data string with a backslash in it, written as it is, is found (the resolved text has lost the backslashes)', () => {
    const data = { path: 'C:\\Users\\anna.schmidt\\Documents' };
    expect(reasons(`<p>${data.path}</p>`, data)).toContain('owner_data');
    // And as a JavaScript string writes it.
    expect(reasons(`<script>const p = ${JSON.stringify(data.path)};</script>`, data)).toContain('owner_data');
  });

  it('a data string with an entity in it, written as it is, is found (the resolved text has the & alone)', () => {
    const data = { link: 'https://shop.example/?a=1&amp;b=2' };
    expect(reasons(`<p>${data.link}</p>`, data)).toContain('owner_data');
  });

  it('a numeric entity counts without its semicolon', () => {
    expect(reasons('<p>anna.schmidt&#64example.org</p>', null)).toContain('email');
    // Its digits as far as they go, as a browser takes them: &#x40example is U+040E, then "xample".
    expect(reasons('<p>anna.schmidt&#x40mail.example.org</p>', null)).toContain('email');
    expect(reasons('<p>anna.schmidt&#0064;example.org</p>', null)).toContain('email');
    const data = { name: 'Annabelle Schmidt-Rossi' };
    expect(reasons('<p>Annabelle&#32Schmidt-Rossi</p>', data)).toContain('owner_data');
  });

  it('the search for keys looks at the resolved text too: a key written with \\x or \\u escapes', () => {
    const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const hex = [...key].map((c) => `\\x${c.charCodeAt(0).toString(16)}`).join('');
    const unicode = [...key].map((c) => `\\u00${c.charCodeAt(0).toString(16)}`).join('');
    const script = (text: string) => judgeCopy(files({ 'refresh.mjs': `#!/usr/bin/env node\nconsole.log(1);\nconst k = "${text}";\n` }, SCRIPTED), [], null, 'tally').problems;
    expect(script(hex).filter((p) => p.reason === 'looks_like_key').map((p) => [p.file, p.line])).toEqual([['refresh.mjs', 3]]);
    expect(script(unicode).map((p) => p.reason)).toContain('looks_like_key');
    // In the page, written with entities.
    const entities = [...key].map((c) => `&#${c.charCodeAt(0)};`).join('');
    expect(reasons(`<p>${entities}</p>`, null)).toContain('looks_like_key');
  });

  it('a CSS escape: a backslash and two to six hexadecimal digits, and one space after them', () => {
    expect(reasons('<style>p::after{content:"anna.schmidt\\40 example.org"}</style>', null)).toContain('email');
    expect(reasons('<style>p::after{content:"anna.schmidt\\000040example.org"}</style>', null)).toContain('email');
  });

  it('the owner\'s data behind an entity, in capitals or behind an escape is found, each fault on the line it stands on', () => {
    const data = { note: "Tom & Jerry's flat, 3rd floor", name: 'Annabelle Schmidt-Rossi', street: 'Hauptstraße 12, 10115 Berlin' };
    expect(reasons('<p>Tom &amp; Jerry&#39;s flat, 3rd floor</p>', data)).toContain('owner_data');
    expect(reasons('<p>ANNABELLE SCHMIDT-ROSSI</p>', data)).toContain('owner_data');
    expect(reasons('<script>const s = "Hauptstra\\u00dfe 12, 10115 Berlin";</script>', data)).toContain('owner_data');
    const lines = judgeCopy(files({ 'index.html': '<p>one</p>\n<p>two</p>\n<p>anna.schmidt&#64;example.org</p>\n' }), [], null, 'tally').problems;
    expect(lines.filter((p) => p.reason === 'email').map((p) => p.line)).toEqual([3]);
  });
});

describe('entities are resolved again in what was resolved', () => {
  const reasons = (page: string, data: unknown) => judgeCopy(files({ 'index.html': page }), [], data, 'tally').problems.map((p) => p.reason);

  it('an entity written with a JavaScript escape, which innerHTML shows as @, is an address', () => {
    // Two forms: & and \x26 are "&", and innerHTML makes the entity a character.
    expect(reasons('<script>document.body.innerHTML = "anna.schmidt\\u0026#64;example.org";</script>', null)).toContain('email');
    expect(reasons('<script>document.body.innerHTML = "anna.schmidt\\x26#x40;example.org";</script>', null)).toContain('email');
    expect(reasons('<script>document.body.innerHTML = "anna.schmidt\\u0026commat;example.org";</script>', null)).toContain('email');
    // An entity of an entity, as a page that writes HTML into HTML shows it.
    expect(reasons('<p>anna.schmidt&amp;#64;example.org</p>', null)).toContain('email');
  });

  it('the owner\'s data with such an entity in it, and on the line it stands on', () => {
    const data = { note: "Tom & Jerry's flat, 3rd floor" };
    const page = '<p>one</p>\n<script>\nx.innerHTML = "Tom \\u0026amp; Jerry\\u0026#39;s flat, 3rd floor";\n</script>\n';
    const found = judgeCopy(files({ 'index.html': page }), [], data, 'tally').problems.filter((p) => p.reason === 'owner_data');
    expect(found.map((p) => p.line)).toEqual([3]);
  });
});
