// What the page's own surfaces do not do, whoever adds to them (DESIGN.md, "What a page shows"): no
// headings in capital letters, no coloured line at the left as an accent, no dot that pulses or glows, no
// star as an icon, and no "·" that joins words. The looks a person chooses (looks/, Neon, Terminal) keep
// their own drawing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../shell/src');
const read = (file: string) => fs.readFileSync(path.join(SHELL, file), 'utf8');
const files = (fs.readdirSync(SHELL, { recursive: true }) as string[]).map((file) => file.replaceAll(path.sep, '/'));

/** Every rule of the page's stylesheets that is not a look's own, as [sheet and selector, declarations]. */
const rules = files
  .filter((file) => file.endsWith('.css') && !file.startsWith('looks/'))
  .flatMap((sheet) =>
    [...read(sheet).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map((m) => [m[1]!.trim().replace(/\s+/g, ' '), m[2]!] as const)
      .filter(([selector]) => !/\[data-style=['"]?(?:neon|terminal)/.test(selector))
      .map(([selector, declarations]) => [`${sheet}: ${selector}`, declarations] as const),
  );
const where = (declaration: RegExp) => rules.filter(([, declarations]) => declaration.test(declarations)).map(([rule]) => rule);

/**
 * The files that still join words with "·", and how often. A number only goes down: a new one is laid
 * out with a gap or as a sentence. (Titles of browser tabs are no part of the page.)
 */
const JOINED: Record<string, number> = {
  'components/AccountMenu.tsx': 1,
  'components/AskOthers.tsx': 3,
  'components/Board.tsx': 6,
  'components/Chat.tsx': 2,
  'components/ChatTopics.tsx': 3,
  'components/Jobs.tsx': 1,
  'components/Knows.tsx': 2,
  'components/Memory.tsx': 3,
  'components/NoteParts.tsx': 1,
  'components/OthersNotes.tsx': 3,
  'components/ProjectParts.tsx': 1,
  'components/Proposed.tsx': 2,
  'components/PublicPage.tsx': 2,
  'components/Sharing.tsx': 1,
  'components/ShowNotes.tsx': 1,
  'components/Take.tsx': 1,
  'components/TileUpdate.tsx': 1,
  'components/TodayLine.tsx': 1,
  'tile-names.ts': 1,
};

describe('the page', () => {
  it('reads its stylesheets', () => {
    expect(rules.length).toBeGreaterThan(1000);
  });

  it('has no text in capital letters', () => {
    expect(where(/text-transform\s*:\s*uppercase/)).toEqual([]);
  });

  it('marks nothing with a line at its left', () => {
    // A line between two columns is a border of one pixel in the border's own colour.
    expect(where(/border-(?:left|inline-start)\s*:\s*(?!\s|0|none|1px solid var\(--board-border\))/)).toEqual([]);
  });

  it('has no dot that pulses or glows', () => {
    const dots = rules.filter(([rule]) => /dot\b[^,]*$/.test(rule));
    expect(dots.length).toBeGreaterThan(5);
    expect(dots.filter(([, d]) => /animation\s*:\s*pulse|box-shadow\s*:\s*(?:0 0 0 3px|var\(--halo)/.test(d) && !/memory/.test(d)).map(([rule]) => rule)).toEqual([]);
  });

  it('has no star among its icons', () => {
    expect([...read('components/icons.tsx').matchAll(/export const (\w+)/g)].map((m) => m[1]).filter((name) => /spark|star|magic/i.test(name!))).toEqual([]);
  });

  it('joins no words with "·"', () => {
    const found: Record<string, number> = {};
    for (const file of files.filter((f) => /\.tsx?$/.test(f) && !f.startsWith('i18n/'))) {
      const code = read(file)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/document\.title = [\s\S]*?;\n/g, '');
      const n = code.split('·').length - 1;
      if (n > 0) found[file] = n;
    }
    expect(found).toEqual(JOINED);
  });
});
