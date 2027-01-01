// A restored version in the page's words (shell/src/parts/restored.ts): the message the workspace or the
// hub saved it under, read back, with its time in the person's own zone and their language.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGerman, setLanguage } from '../src/i18n/index.ts';
import { restoredOf, versionLines } from '../src/parts/restored.ts';

const NOW = Date.parse('2026-12-22T08:00:00Z');
const old = { sha: '614f532aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', message: 'Change the budget', at: '2026-12-21T22:22:31.000Z', author: 'Ada' };
const version = (message: string) => ({ sha: 'b'.repeat(40), message, at: '2026-12-22T07:00:00.000Z', author: 'runner' });
/** The narrow space some browsers put before "PM". */
const plain = (lines: { subject: string; author: string }) => ({ ...lines, subject: lines.subject.replace(/\s/g, ' ') });

// The German catalog loads on demand; from here on a switch to it is immediate.
beforeAll(loadGerman);

describe('a restored version', () => {
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'Europe/Berlin';
    setLanguage('en');
  });
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    setLanguage('en');
  });

  it('says in the person\'s zone which version is back, and that it was them', () => {
    const board = version('Restore the board from 2026-12-21 22:22 UTC (614f532)');
    const tile = version('Restore Budget from 2026-12-21 22:22 UTC (614f532)');
    // 22:22 in UTC is 11:22 in the evening in Berlin.
    expect(plain(versionLines(board, [board, old], NOW, null))).toEqual({ subject: 'Back to the version from Dec 21, 11:22 PM', author: 'you' });
    expect(plain(versionLines(tile, [tile, old], NOW, null))).toEqual({ subject: '“Budget” back to the version from Dec 21, 11:22 PM', author: 'you' });
    expect(plain(versionLines(tile, [tile, old], NOW, null, { own: true })).subject).toBe('Back to the version from Dec 21, 11:22 PM');
    setLanguage('de');
    expect(plain(versionLines(tile, [tile, old], NOW, null))).toEqual({ subject: '„Budget“ zurück zur Version vom 21. Dez., 23:22', author: 'du' });
  });

  it('takes the time from the message when that version is no longer listed, in any zone, and says the year of another one', () => {
    const at = (message: string) => restoredOf(message, [])?.at;
    expect(at('Restore Notes from 2026-12-21 22:22 UTC (614f532)')).toBe(Date.parse('2026-12-21T22:22:00Z'));
    expect(at('Restore Notes from 2026-12-21 22:22 UTC+01:00 (614f532)')).toBe(Date.parse('2026-12-21T21:22:00Z'));
    expect(plain(versionLines(version('Restore the board from 2025-03-02 09:05 UTC (614f532)'), [], NOW, null)).subject).toBe('Back to the version from Mar 2, 2025, 10:05 AM');
  });

  it('gives a tile restored on the hub, known by its folder there, its title', () => {
    const lines = versionLines(version('Restore widgets/todo/ from 2026-12-21 22:22 UTC (614f532)'), [], NOW, null, { titleOf: (name) => (name === 'todo' ? 'To-do' : name) });
    expect(lines.subject).toMatch(/^“To-do” back to the version from /);
  });

  it('names nobody on a page account, which several people manage, and leaves every other message as it is', () => {
    const actor = { handle: 'club', name: 'Club' };
    expect(versionLines(version('Restore the board from 2026-12-21 22:22 UTC (614f532)'), [], NOW, actor).author).toBe('');
    expect(versionLines({ ...old, message: 'Restore the old colours from memory\n\nMore.' }, [], NOW, null)).toEqual({ subject: 'Restore the old colours from memory', author: 'Ada' });
  });

  it('calls the first version that, and names nobody where the workspace saved it by itself', () => {
    const first = { ...old, message: 'Initial board', author: 'Board workspace' };
    expect(versionLines(first, [], NOW, null)).toEqual({ subject: 'First version', author: '' });
    setLanguage('de');
    expect(versionLines(first, [], NOW, null)).toEqual({ subject: 'Erste Fassung', author: '' });
  });
});
