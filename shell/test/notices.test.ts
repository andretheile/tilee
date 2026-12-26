// What stands behind the bell (day/notice-entries.ts), and the problems that only the page knows (page/notices/problems.ts).

import { describe, expect, it, vi } from 'vitest';
import type { Around } from '../src/page/notices/words.ts';
import type { NoticeWords } from '../src/parts/notice.ts';
import type { NoticeEntry } from '../src/server/index.ts';
import type { BoardResponse } from '../src/shared/index.ts';

// The page's address and what it listens to, as the client reads them once.
vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {} });
vi.stubGlobal('window', { location: { search: '' }, addEventListener: () => {} });
const { dotOf, entryOf, entryOfPage } = await import('../src/day/notice-entries.ts');
const { pageProblems } = await import('../src/page/notices/problems.ts');

const WORDS: NoticeWords = { title: 'Coffee', sentence: null, action: null };
const hub = (facts: Partial<NoticeEntry>, words: Partial<NoticeWords> = {}) => entryOf({ key: 'k', kind: 'share', group: 'new', at: null, dismissable: true, ...facts }, { ...WORDS, ...words })!;

describe('an entry behind the bell', () => {
  it('is left out where the page shows elsewhere what it is about', () => {
    expect(entryOf({ key: 'k', kind: 'refresh-failed', group: 'problems', at: null, dismissable: true }, null)).toBeNull();
  });

  it('is put away as the hub allows, or in its own way', () => {
    expect(hub({}).putAway?.name).toBe('Dismiss “Coffee”');
    expect(hub({ dismissable: false }).putAway).toBeNull();
    const putAway = { label: 'Put this result away', name: 'its own', run: vi.fn() };
    expect(hub({ dismissable: false }, { putAway }).putAway).toBe(putAway);
  });

  it('of the page itself is put away only where the hub keeps that', () => {
    const problem = { ...WORDS, key: 'page:stopped:x' };
    expect(entryOfPage(problem, true)).toMatchObject({ kind: 'stopped', group: 'problems', isUnread: false, putAway: { label: 'Dismiss' } });
    expect(entryOfPage(problem, false).putAway).toBeNull();
  });
});

describe("the bell's dot", () => {
  it('says a problem before anything that waits', () => {
    expect(dotOf([hub({ group: 'waiting' }), hub({ group: 'problems' })])).toBe('problem');
    expect(dotOf([hub({ group: 'waiting' }), hub({ group: 'problems' }, { isQuiet: true })])).toBe('waits');
  });

  it('is not there for what was read, a quiet problem, or people who have not accepted the terms', () => {
    expect(dotOf([hub({ unread: false }), hub({ group: 'problems' }, { isQuiet: true }), hub({ group: 'admin', kind: 'admin-terms' })])).toBeNull();
    expect(dotOf([hub({ unread: true })])).toBe('waits');
    expect(dotOf([hub({ group: 'admin', kind: 'admin-proposal' })])).toBe('waits');
  });
});

describe('the problems that only the page knows', () => {
  const problem = (file: string, message: string, code?: string) => ({ file, message, level: 'error', ...(code && { messageSaid: { code } }) });
  const around = (problems: ReturnType<typeof problem>[], of: Partial<Around> = {}): Around => ({
    board: { mode: 'server', board: { pinned: [] }, widgets: { plants: { manifest: { title: 'Plants' } } }, problems } as unknown as BoardResponse,
    state: { noBuilder: false } as Around['state'],
    troubles: {},
    tasks: [],
    proposed: [],
    jobs: null,
    now: 0,
    signingIn: false,
    opens: () => {},
    ...of,
  });
  const titles = (at: Around) => pageProblems(at).map(({ title }) => title);

  it('are one entry for each of the board’s own files that cannot be read, and one for all files of a broken tile', () => {
    const at = around([
      problem('board.json', 'missing', 'problem.file_missing'),
      problem('board.json', 'no JSON', 'problem.invalid_json'),
      problem('widgets/notes/manifest.json', 'no JSON'),
      problem('widgets/notes/index.html', 'missing'),
      problem('widgets/plants/data.json', 'too long'),
    ]);
    expect(titles(at)).toEqual(['Your board could not be read', 'Something is wrong in “Plants”', 'The tile “notes” can’t be shown']);
  });

  it('say nothing of a workspace that never came', () => {
    expect(titles(around([problem('board.json', 'nothing yet', 'problem.no_snapshot')]))).toEqual([]);
  });

  it('have another key when the same thing goes wrong in another way', () => {
    const stopped = (message: string) => pageProblems(around([], { troubles: { plants: { stopped: true, message } } }))[0]!.key;
    expect(stopped('one')).toMatch(/^page:stopped:/);
    expect(stopped('one')).toBe(stopped('one'));
    expect(stopped('one')).not.toBe(stopped('two'));
  });
});
