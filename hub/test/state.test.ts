// What the hub keeps in memory from one request to the next lives in the classes made for it, and
// nowhere else. The check reads every module of hub/src (state-scan.ts) and fails on state at a
// module's top level that this list does not name with its reason.

import { describe, expect, it } from 'vitest';
import { hubClasses, scanFiles, scanSource } from './state-scan.ts';

/** What stays at a module's top level, and why it is no state that a request leaves for the next. */
const ALLOWED: Record<string, Record<string, string>> = {
  'hub/src/admin.ts': {
    config: "the admin CLI's entry, a process of its own that reads its settings once; not the hub's",
  },
  'hub/src/account-stands.ts': {
    checks:
      "from a hub's data folder to the check its hub registered at its start and takes away when it closes: no request sets it, and its answer comes from the hub's database, the same in every process",
  },
  'hub/src/library-check.ts': {
    lowerCache:
      'a memo of toLowerCase for one code unit: what it holds follows from its key alone, the same in every process and thread, at most 65,536 entries',
    CSS_ESCAPE: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
    NUMERIC_REFERENCE: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
  },
  'hub/src/sql-shape.ts': {
    CONTINUATION: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
    PARAM: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
    DOLLAR: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
    NUMBER: 'a sticky regular expression: its lastIndex is set right before each exec, in the same synchronous step',
  },
  'hub/src/proxies.ts': {
    lists: "a WeakMap from the TRUSTED_PROXIES list of the hub's settings to its BlockList: follows from the settings alone, and goes with them",
  },
  'hub/src/sse.ts': {
    encoded: 'a WeakMap from an event to its bytes, so that every stream of one event sends the same bytes: goes with the event',
  },
  'hub/src/tile-updates.ts': {
    starterHashes:
      "a WeakMap from a starter the hub's library loaded to the hash of the files a take of it writes in each language: follows from the starter alone, which is read once at the hub's start, and goes with it",
  },
  'hub/src/timezones.ts': {
    formatters: 'one Intl.DateTimeFormat per time zone name that Intl accepts (about 600): follows from its key alone',
  },
};

describe('memory in named places', () => {
  it('no module of the hub keeps state at its top level but what the list names, with its reason', () => {
    const found = scanFiles();
    const unexplained = found.filter((f) => !ALLOWED[f.file]?.[f.name]).map((f) => `${f.file}:${f.line} ${f.name} (${f.why})`);
    expect(unexplained, 'state at the top level of a module: move it into a class of its own, or name it here with its reason').toEqual([]);
    // Nothing on the list that the scan does not find.
    const named = Object.entries(ALLOWED).flatMap(([file, names]) => Object.keys(names).map((name) => `${file} ${name}`));
    expect(named.filter((entry) => !found.some((f) => `${f.file} ${f.name}` === entry))).toEqual([]);
  });

  it('the check finds what it is for', () => {
    const classes = hubClasses();
    expect(classes.has('RateLimiter') && classes.has('EventBus') && classes.has('TakeWaits')).toBe(true);
    const source = `
      import { RateLimiter } from './limiter.ts';
      let source: string | null = null;
      export let count = 0;
      const cache = new Map<string, number>();
      const seen: string[] = [];
      const counts: Record<string, number> = {};
      const limiter = new RateLimiter(5, 60_000);
      const TABLE = new Uint32Array(4);
      TABLE.fill(7);
      const FIXED = new Set(['a', 'b']);
      const PATTERN = /x/g;
      const shadowed = new Map<string, number>();
      export function read(key: string): number {
        source ??= 'read';
        cache.set(key, 1);
        seen.push(key);
        counts[key] = (counts[key] ?? 0) + 1;
        return TABLE[0]! + (FIXED.has(key) ? 1 : 0) + (PATTERN.test(key) ? 1 : 0);
      }
      export function local(shadowed: Map<string, number>): void {
        shadowed.set('own', 1);
        const inner = () => { const FIXED = new Set<string>(); FIXED.add('own'); };
        inner();
      }
      class Holder {
        static readonly NAME = 'holder';
        static all = new Map<string, Holder>();
      }
      export { Holder };
    `;
    const found = scanSource('hub/src/example.ts', source, classes).map((f) => f.name).sort();
    // FIXED, PATTERN and TABLE (filled while the module loads) are no state, nor is `shadowed`: what
    // the function changes is its parameter of that name, as `FIXED` in `inner` is its own.
    expect(found).toEqual(['Holder.all', 'cache', 'count', 'counts', 'limiter', 'seen', 'source']);
  });

  it('it fails on the state this section moved, put back where it was', () => {
    // sdk.ts before: the SDK read on the first request into a top-level let.
    const sdk = "let source: string | null = null;\nexport function sdkSource(): string {\n  if (source === null) source = 'text';\n  return source;\n}\n";
    expect(scanSource('hub/src/sdk.ts', sdk).map((f) => f.name)).toEqual(['source']);
    // public-api.ts before: open streams per client in a Map, here at the top level.
    const counts = 'const perClient = new Map<string, number>();\nexport function opened(key: string): void {\n  perClient.set(key, (perClient.get(key) ?? 0) + 1);\n}\n';
    expect(scanSource('hub/src/public-api.ts', counts).map((f) => f.name)).toEqual(['perClient']);
  });
});
