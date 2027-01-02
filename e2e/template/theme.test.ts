// The look of the board (theme.json), as bin/board check judges it and as the server does: both find as much
// wrong with the same themes.

import { describe, expect, it } from 'vitest';
import { themeProblems } from '../api/support/files.ts';
import { Repository } from './support/repository.ts';

/** What the command says of a theme. */
function said(theme: Record<string, unknown>): Promise<string[]> {
  const repository = Repository.of({});
  repository.write('theme.json', JSON.stringify(theme));
  return repository.checked('theme.json');
}

/** The same, held against what the server says of it. */
async function check(theme: Record<string, unknown>): Promise<string[]> {
  const lines = await said(theme);
  expect(lines.length, JSON.stringify(theme)).toBe(themeProblems(theme).length);
  return lines;
}

describe('bin/board check and the server agree on a theme', () => {
  it('where every field has one of its values', async () => {
    expect(await check({ version: 1, mode: 'dark', style: 'neon', accent: '#ff3d81', radius: 20, font: 'rounded', fontSize: 'xlarge', density: 'compact', background: { kind: 'gradient', preset: 'aurora', dim: 0.2, blur: 0 }, tileOpacity: 0.6 })).toEqual([]);
    expect(await check({ background: { kind: 'image', dim: 0.7, blur: 24 }, style: 'contrast', fontSize: 'small' })).toEqual([]);
    expect(await check({ background: { kind: 'none' } })).toEqual([]);
    expect(await check({ version: 1 })).toEqual([]);
    // The Atelier look: the style, a colour plate, its font and its gradients.
    expect(await check({ version: 1, style: 'atelier', palette: 'sage', font: 'atelier', background: { kind: 'gradient', preset: 'travertine' } })).toEqual([]);
    for (const palette of ['travertine', 'alabaster', 'linen', 'sage', 'slate', 'clay']) expect(await check({ style: 'clean', palette })).toEqual([]);
    // A look adjusted: one of its variants, Today on a card, the chat floating. Without a style it is the standard look's.
    expect(await check({ version: 1, style: 'day', variant: 'paper', today: 'card', chat: 'float' })).toEqual([]);
    expect(await check({ version: 1, today: 'headline', chat: 'bar' })).toEqual([]);
    // The colours of the tiles, a mix of the person's own and which of them a tile has.
    expect(await check({ version: 1, style: 'tilee', paints: { mix: ['#a9b79a', '#ffffff', '#3d5244', '#b4c3cc', '#dfcfa8', '#e6dece', '#6b3f4f'], of: { todo: 3, '@sam/chores': 1, 'folder:trip': 5 } } })).toEqual([]);
    expect(await check({ version: 1, style: 'terminal', variant: 'amber' })).toEqual([]);
    // What goes further: single parts drawn in another way, and CSS of the person's own.
    expect(await check({ version: 1, style: 'day', font: 'plain', parts: { tile: { corners: 0, edge: [{ width: 2, colour: 'fg' }] }, gap: 8 }, css: { page: '.board-bar { rotate: 1deg }' } })).toEqual([]);
    for (const pattern of ['arches', 'leaves', 'diamonds', 'checks', 'none']) expect(await check({ style: 'glaze', pattern })).toEqual([]);
  });

  it('where a value is wrong, which is an error, or a field does nothing, which is a warning', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ style: '#c44628' }, 'error    theme.json  "style" must be one of "tilee", "day", "glaze", "leaf", "lines", "terminal", "calm", "atelier", "clean", "paper", "contrast", "soft", "neon"'],
      // A variant is one of its own look's.
      [{ style: 'lines', variant: 'paper' }, 'error    theme.json  "variant" of the style "lines" must be one of "mint", "butter", "sky", "stone"'],
      [{ style: 'glaze', variant: 'paper' }, 'error    theme.json  "variant" does not go with the style "glaze", which has none'],
      [{ style: 'day', variant: 'constructor' }, '"variant" of the style "day" must be one of "calm", "atelier", "clean", "paper", "soft", "neon"'],
      [{ style: 'tilee', paints: { mix: ['#fff'] } }, '"paints.mix" must be seven hex colours'],
      [{ style: 'tilee', paints: { of: { todo: 8 } } }, '"paints.of" must give the names of tiles numbers from 1 to 7'],
      [{ today: 'left' }, '"today" must be one of "headline", "card"'],
      [{ chat: true }, '"chat" must be one of "bar", "float"'],
      [{ style: 'glaze', pattern: 'stripes' }, 'error    theme.json  "pattern" must be one of "arches", "leaves", "diamonds", "checks", "none"'],
      // A colour plate is a name of the list, never a colour.
      [{ palette: 'marble' }, 'error    theme.json  "palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ palette: '#ff0000' }, '"palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ palette: 'constructor' }, '"palette" must be one of "travertine", "alabaster", "linen", "sage", "slate", "clay"'],
      [{ font: 'comic' }, '"font" must be one of "atelier", "system", "serif", "mono", "rounded", "plain"'],
      [{ fontSize: 'huge' }, '"fontSize" must be one of "small", "medium", "large", "xlarge"'],
      [{ tileOpacity: 0.5 }, '"tileOpacity" must be a number from 0.6 to 1'],
      [{ background: 'aurora' }, '"background" must be { "kind": "none" }'],
      [{ background: { kind: 'gradient' } }, '"background.preset" must be one of "travertine", "terracotta", "moss", "mist", "ember", "meadow", "dusk", "aurora"'],
      [{ background: { kind: 'gradient', preset: 'aurora', dim: 0.8 } }, '"background.dim" must be a number from 0 to 0.7'],
      [{ background: { kind: 'image', blur: 30 } }, '"background.blur" must be a number from 0 to 24'],
      [{ background: { kind: 'none', dim: 0.3 } }, 'warning  theme.json  "background.dim" does not apply to a background of kind "none"'],
      [{ background: { kind: 'image', preset: 'aurora' } }, '"background.preset" does not apply to a background of kind "image"'],
      [{ sparkle: true }, 'warning  theme.json  "sparkle" is not a theme field and is ignored'],
    ];
    for (const [theme, message] of cases) {
      const lines = await check(theme);
      expect(lines.join('\n'), JSON.stringify(theme)).toContain(message);
    }
  });

  it('but for a style that this workspace does not know yet: the server may know it, with variants of its own, so it is left as it is', async () => {
    expect(await said({ version: 1, style: 'glitter', variant: 'gold' })).toEqual([expect.stringMatching(/^warning  theme\.json  "style" is "glitter", which this workspace does not know yet\. A style chosen on the board page is right as it stands: leave it\. /)]);
  });
});
