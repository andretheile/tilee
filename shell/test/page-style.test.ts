// What the page's own surfaces do not do, whoever adds to them (DESIGN.md, "What a page shows"): no
// headings in capital letters, no coloured line at the left as an accent, no dot that pulses or glows, no
// star as an icon, no "·" that joins words, and no class name that an ad blocker hides. The looks a person chooses (looks/, Neon, Terminal) keep
// their own drawing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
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
 * What stands after "share-" in the class names that ad blockers hide on every site, with their lists against social
 * buttons on (Fanboy's Social and Annoyance lists, read on 26 December 2026).
 */
const HIDDEN_AFTER_SHARE = new Set(
  `
  a action additional addthis alt anchor area art article b badges bar before bg block blog body bottom bsky btn btns bttn butts circle column component
  cont contain count counter counters data desktop dropdown element elements email entry event facebook fb fbmessenger feed filled flat flipboard float
  floating follow footer gab general global googleplus gplus head heading help holder horiz horizontal hover ig indicator inner instagram interaction it
  items kakaotalk label launch left legend line linkedin list mail me medium menu message messenger module more nav navigation new newsvine nl panel
  pannel pin pinterest platform pn podcast popup position post prefix proposal rail reddit regular row rrss save scanning section set side signature
  signup single social socials soundcloud steemit sticky story stuff tags telegram text this tick tiktok title to toggle tool toolbar tools top topic
  tray tw twitter vertical viber video weibo whatsapp widget widgets wrap wrapper wx youtube zone
  `.split(/\s+/),
);

describe('the page', () => {
  it('reads its stylesheets', () => {
    expect(rules.length).toBeGreaterThan(1000);
  });

  it('has no part that an ad blocker takes for an advertisement, a cookie banner or a social button', () => {
    const inSheets = rules.flatMap(([rule]) => [...rule.slice(rule.indexOf(': ')).matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!));
    const inParts = files.filter((f) => f.endsWith('.tsx')).flatMap((f) => [...read(f).matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`)/g)].flatMap((m) => (m[1] ?? m[2])!.split(/\s+/)));
    const names = [...new Set([...inSheets, ...inParts])];
    expect(names.length).toBeGreaterThan(1000);
    const isHidden = (name: string) =>
      /^(?:ads?|advert|banner|cookies?|newsletter|popup|social|sponsor)(?:-|$)/.test(name) || (name.startsWith('share-') && HIDDEN_AFTER_SHARE.has(name.slice(6)));
    expect(names.filter(isHidden)).toEqual([]);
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
    expect([...read('parts/icons.tsx').matchAll(/export const (\w+)/g)].map((m) => m[1]).filter((name) => /spark|star|magic/i.test(name!))).toEqual([]);
  });

  it('joins no words with "·"', () => {
    // Titles of browser tabs are no part of the page.
    const joined = files
      .filter((f) => /\.tsx?$/.test(f) && !/^(?:i18n|shared)\//.test(f))
      .filter((f) =>
        read(f)
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '')
          .replace(/document\.title = [\s\S]*?;\n/g, '')
          .includes('·'),
      );
    expect(joined).toEqual([]);
    const starters = path.resolve(SHELL, '../../gallery/starters');
    const tiles = (fs.readdirSync(starters, { recursive: true }) as string[]).filter((f) => /(?:index\.html|strings\.json)$/.test(f));
    expect(tiles.length).toBeGreaterThan(30);
    expect(tiles.filter((f) => fs.readFileSync(path.join(starters, f), 'utf8').includes('·'))).toEqual([]);
  });
});
