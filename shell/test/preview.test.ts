// What the page answers a preview of the library, without a
// browser: shell/src/tile/preview.ts takes one message as it came and gives what goes back. A preview gets
// its init once, with the example and the viewer's theme and nothing of the viewer; its writes stay
// in its own copy, answered as the board answers them; a query is refused; a link and an error get
// nothing. The module and the frame around it import nothing that could talk to the hub.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PREVIEW_DATA_MAX_BYTES, PREVIEW_UPDATED_AT, previewAnswerer } from '../src/tile/preview.ts';
import type { ThemeTokens } from '../src/shared/index.ts';

const SHELL = path.resolve(import.meta.dirname, '..', 'src');
const THEME = { mode: 'dark', style: 'calm', bg: '#000', surface: '#111', fg: '#fff', muted: '#999', border: '#222', accent: '#4f7cff', accentFg: '#fff', danger: '#f00', warning: '#fa0', success: '#0f0', font: 'sans-serif', density: 'comfortable', radius: 14, gap: 16 } as unknown as ThemeTokens;

function answerer(example: unknown = { items: [{ id: 'a', done: false }] }) {
  let theme = THEME;
  const a = previewAnswerer({ name: 'todo', example, theme: () => theme });
  return { a, setTheme: (next: ThemeTokens) => (theme = next) };
}

describe('a preview frame', () => {
  it('is given its init once, in answer to its first board:ready: its own name, the example, the viewer\'s theme, and nobody as the last writer', () => {
    const { a } = answerer();
    expect(a.ready).toBe(false);
    expect(a.receive({ type: 'board:ready' })).toEqual([
      { type: 'board:init', name: 'todo', theme: THEME, look: '', readOnly: false, data: { items: [{ id: 'a', done: false }] }, updatedAt: PREVIEW_UPDATED_AT, by: null, byMe: false },
    ]);
    expect(a.ready).toBe(true);
    expect(a.receive({ type: 'board:ready' })).toEqual([]);
  });

  it('keeps a write in its own copy, answered as the board answers it, and tells the frame', () => {
    const example = { n: 1 };
    const { a } = answerer(example);
    a.receive({ type: 'board:ready' });
    const answers = a.receive({ type: 'board:set-data', id: 7, data: { n: 2 } });
    expect(answers).toEqual([
      { type: 'board:set-data-result', id: 7, ok: true, updatedAt: '1970-01-01T00:00:01.000Z' },
      { type: 'board:data', data: { n: 2 }, updatedAt: '1970-01-01T00:00:01.000Z', by: null, byMe: false },
    ]);
    // The example the page holds is untouched; the frame's copy changed.
    expect(example).toEqual({ n: 1 });
    const again = previewAnswerer({ name: 'todo', example, theme: () => THEME });
    expect(again.receive({ type: 'board:ready' })[0]).toMatchObject({ data: { n: 1 } });
  });

  it('answers board.update on another version with "changed" and the current data, and takes it on the current one', () => {
    const { a } = answerer({ n: 1 });
    a.receive({ type: 'board:ready' });
    a.receive({ type: 'board:set-data', id: 1, data: { n: 2 } });
    expect(a.receive({ type: 'board:set-data', id: 2, data: { n: 11 }, base: PREVIEW_UPDATED_AT })).toEqual([
      { type: 'board:set-data-result', id: 2, ok: false, error: 'changed', code: 'changed', data: { n: 2 }, updatedAt: '1970-01-01T00:00:01.000Z', by: null, byMe: false },
    ]);
    const taken = a.receive({ type: 'board:set-data', id: 3, data: { n: 12 }, base: '1970-01-01T00:00:01.000Z' });
    expect(taken[0]).toEqual({ type: 'board:set-data-result', id: 3, ok: true, updatedAt: '1970-01-01T00:00:02.000Z' });
    expect(taken[1]).toMatchObject({ type: 'board:data', data: { n: 12 } });
    // A base of null (nothing stored) is another version too: the preview always has its example.
    expect(a.receive({ type: 'board:set-data', id: 4, data: {}, base: null })[0]).toMatchObject({ ok: false, code: 'changed' });
  });

  it('refuses what is no write: no id, a base that is none, a value that is not JSON or larger than 1 MB', () => {
    const { a } = answerer();
    a.receive({ type: 'board:ready' });
    expect(a.receive({ type: 'board:set-data', data: 1 })).toEqual([]);
    expect(a.receive({ type: 'board:set-data', id: { x: 1 }, data: 1 })).toEqual([]);
    expect(a.receive({ type: 'board:set-data', id: 'x'.repeat(65), data: 1 })).toEqual([]);
    expect(a.receive({ type: 'board:set-data', id: 1, data: 1, base: 5 })).toEqual([]);
    expect(a.receive({ type: 'board:set-data', id: 1, data: 1, base: 'x'.repeat(65) })).toEqual([]);
    expect(a.receive({ type: 'board:set-data', id: 1, data: 10n })).toMatchObject([{ type: 'board:set-data-result', id: 1, ok: false }]);
    expect(a.receive({ type: 'board:set-data', id: 2, data: 'x'.repeat(PREVIEW_DATA_MAX_BYTES) })).toMatchObject([{ type: 'board:set-data-result', id: 2, ok: false }]);
    // Nothing of those changed its copy.
    expect(a.receive({ type: 'board:set-data', id: 3, data: { ok: true } })[1]).toMatchObject({ data: { ok: true }, updatedAt: '1970-01-01T00:00:01.000Z' });
  });

  it('refuses every query, and gets nothing for a link, an error or anything else', () => {
    const { a } = answerer();
    a.receive({ type: 'board:ready' });
    expect(a.receive({ type: 'board:query', id: 9, name: 'everything', params: ['x'] })).toEqual([
      { type: 'board:query-result', id: 9, ok: false, error: expect.any(String), code: 'not_available' },
    ]);
    expect(a.receive({ type: 'board:query', name: 'everything' })).toEqual([]);
    for (const message of [
      { type: 'board:open-link', url: 'https://example.com/' },
      { type: 'board:error', message: 'boom', stack: '' },
      { type: 'board:init', name: 'x', data: 1 },
      { type: 'board:data', data: 1 },
      { type: 'board:theme', theme: {} },
      { type: 'constructor' },
      { type: '__proto__' },
      { type: 'hasOwnProperty' },
      'board:ready',
      null,
      42,
      [{ type: 'board:ready' }],
    ]) {
      expect(a.receive(message), JSON.stringify(message)).toEqual([]);
    }
  });

  it('tells a new theme once the frame was given its init, and not before', () => {
    const { a, setTheme } = answerer();
    const light = { ...THEME, mode: 'light' } as ThemeTokens;
    expect(a.theme(light)).toEqual([]);
    setTheme(light);
    expect(a.receive({ type: 'board:ready' })[0]).toMatchObject({ theme: { mode: 'light' } });
    expect(a.theme(THEME)).toEqual([{ type: 'board:theme', theme: THEME, look: '' }]);
  });
});

describe('the code that answers previews stays apart from the code that answers the person\'s own widgets', () => {
  const imports = (file: string) => [...fs.readFileSync(path.join(SHELL, file), 'utf8').matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);

  it('preview.ts and the preview\'s frame make no request of any kind', () => {
    // What the frame and the page say to each other is types alone.
    expect(imports('tile/preview.ts')).toEqual(['../shared/index.ts', './frame-messages.ts']);
    expect(fs.readFileSync(path.join(SHELL, 'tile/frame-messages.ts'), 'utf8')).not.toMatch(/^(?:import (?!type )|export (?!type |interface ))/m);
    for (const file of ['tile/preview.ts', 'tile/Preview.tsx', 'parts/focus-guard.ts']) {
      const source = fs.readFileSync(path.join(SHELL, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      for (const word of ['fetch(', 'XMLHttpRequest', 'new EventSource', 'WebSocket', 'sendBeacon', 'localStorage', 'sessionStorage', 'window.open', 'document.cookie']) {
        expect(source, `${file}: ${word}`).not.toContain(word);
      }
    }
  });

  it('the preview\'s frame uses preview.ts and a listener of its own, never what the board reads its data with, frames.ts or WidgetFrame', () => {
    const used = imports('tile/Preview.tsx');
    expect(used).toContain('./preview.ts');
    expect(used.filter((m) => m?.startsWith('.')).sort()).toEqual(['../i18n/index.ts', '../parts/focus-guard.ts', '../parts/fonts.ts', '../parts/icons.tsx', '../parts/paint.ts', '../shared/index.ts', './coming.ts', './frame-address.ts', './frame-messages.ts', './preview.ts']);
    // The fonts of the look the page shows: files of the page itself, the same for everyone, and nothing told to anyone.
    expect(imports('parts/fonts.ts')).toEqual(['../shared/index.ts', './font-store.ts']);
    expect(imports('parts/font-store.ts')).toEqual(['../shared/index.ts']);
    // The colour of a tile, worked out from the look alone.
    expect(imports('parts/paint.ts').sort()).toEqual(['../shared/index.ts', 'react']);
    // The frame's address, shared with the board's frames, knows only the page's language.
    expect(imports('tile/frame-address.ts')).toEqual(['../i18n/index.ts']);
    // What a frame shows before its page is there: an attribute of the frame, and nothing told to anyone.
    expect(imports('tile/coming.ts')).toEqual([]);
    // The watch of the keyboard talks to nobody either.
    expect(imports('parts/focus-guard.ts')).toEqual([]);
    for (const forbidden of ['./data.ts', './frames.ts', './frame-answers.ts', './WidgetFrame.tsx', '../server/index.ts']) expect(used).not.toContain(forbidden);
    // And the code that answers the person's widgets knows nothing of previews.
    for (const file of ['frames.ts', 'frame-answers.ts', 'frame-presses.ts', 'frame-writes.ts', 'WidgetFrame.tsx']) expect(imports(`tile/${file}`)).not.toContain('./preview.ts');
  });
});
