// Which of the page's files each of its parts brings along, read from the source: the page loads in parts, each of which
// is asked for with `import()` (src/chunks.ts). The build makes its files from it (vite.config.ts), and a test holds the
// parts to what they may bring (test/page-parts-load.test.ts).

import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, 'src');
const read = (file: string): string => fs.readFileSync(path.join(SRC, file), 'utf8');
const from = (file: string, spec: string): string => path.relative(SRC, path.resolve(SRC, path.dirname(file), spec));

/** The names in the braces of a statement that are more than types, as the other file calls them. */
const named = (braces: string): string[] =>
  braces
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one && !one.startsWith('type '))
    .map((one) => one.split(' as ')[0]!);

/**
 * Every file of the shell that `part` brings along: all it imports as a value, and what those import. Of an area's
 * index.ts only what is taken there, as the bundler does (vite.config.ts, `moduleSideEffects`).
 */
export function brought(part: string): Set<string> {
  const seen = new Set<string>();
  // Of a door all is brought by `import *`, also after somebody took one name there.
  const whole = new Set<string>();
  const taken = new Set<string>();
  const visit = (file: string, names?: string[]) => {
    const door = names && /^\w+\/index\.ts$/.test(file);
    if (!door && whole.has(file)) return;
    if (!door) whole.add(file);
    seen.add(file);
    // `import type` goes away in the build and `import()` is a part of its own; `import { type X }` keeps the import.
    for (const [, how, braces, spec] of read(file).matchAll(/^(import|export)\s+(?!type\b)(?:(?:[^;'{]*(?:\{([^}]*)\})?)\sfrom\s+)?'(\.[^']+\.tsx?)';/gms)) {
      const wanted = braces === undefined ? undefined : named(braces);
      if (door && how === 'export' && wanted && !wanted.some((name) => names.includes(name))) continue;
      const to = from(file, spec!);
      const key = `${to} ${wanted?.join() ?? ''}`;
      if (taken.has(key)) continue;
      taken.add(key);
      visit(to, wanted);
    }
  };
  visit(part);
  return seen;
}

/** The parts that these files ask for when they need them. */
const askedFor = (files: Iterable<string>): string[] => [...files].flatMap((file) => [...read(file).matchAll(/(?<!\* .*)\bimport\('(\.[^']+)'\)/g)].map(([, spec]) => from(file, spec!)));

/**
 * For each file that a page can need before anybody opens something in it, the parts that bring it. A part that is only
 * asked for from the page of somebody signed in (`last`) is not among them: whoever asks for it has all of that page.
 */
export function broughtBy(first: string, last: string): Map<string, string[]> {
  const parts = new Map<string, Set<string>>();
  const visit = (part: string) => {
    if (parts.has(part)) return;
    const files = brought(part);
    parts.set(part, files);
    if (part !== last) for (const next of askedFor(files)) visit(next);
  };
  visit(first);
  const by = new Map<string, string[]>();
  for (const [part, files] of parts) for (const file of files) by.set(file, [...(by.get(file) ?? []), part]);
  return by;
}
