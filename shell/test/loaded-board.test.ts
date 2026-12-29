// The board as the page has it (src/board/loaded.ts): asked for once more after news that an answer may not have, and no
// more often than once a second.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Stream } from './as-page.ts';
import { beginVisit, board, boardFailure, boardTold, boardView, loadBoard, showBoard, showView, whenBoardCame } from '../src/board/loaded.ts';
import type { BoardResponse } from '../src/server/index.ts';
import { openStream, sendsBy, signedOut } from '../src/server/index.ts';
import { whenWorkspaceSaid } from '../src/workspace/index.ts';

const widget = (revision: string, more: object = {}) => ({ revision, manifest: { title: 'A' }, ...more });
const boardOf = (title: string, widgets: object = {}) => ({ mode: 'server', user: 'ada', view: 'draft', board: { title, pinned: [] }, widgets }) as unknown as BoardResponse;
const titles = () => board.get()?.board.title;

let now = 0;
let sent: { url: string; answer: (board: BoardResponse) => Promise<void>; fail: () => Promise<void> }[];
beforeEach(() => {
  // Each some time after the one before.
  vi.useFakeTimers({ now: (now += 100_000_000) });
  signedOut();
  sent = [];
  sendsBy(
    <T>(method: string, url: string) =>
      new Promise<T>((resolve, reject) => {
        const then = async (settle: () => void) => {
          settle();
          await vi.advanceTimersByTimeAsync(0);
        };
        sent.push({ url: `${method} ${url}`, answer: (now) => then(() => resolve(now as T)), fail: () => then(() => reject(new Error('no'))) });
      }),
  );
  openStream({ at: '/api/events', up: () => {}, down: () => {}, stillWanted: async () => false });
});
afterEach(() => vi.useRealTimers());

/** A board that is here, some time ago. */
async function here(now = boardOf('one')): Promise<void> {
  void loadBoard();
  await sent[0]!.answer(now);
  await vi.advanceTimersByTimeAsync(5000);
}

describe('live news', () => {
  it('has the board asked for at once, and one more time for all that comes while the answer is on its way', async () => {
    await here();
    Stream.last.say('board');
    expect(sent).toHaveLength(2);
    Stream.last.say('board');
    Stream.last.say('now');
    Stream.last.say('playbooks');
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(boardOf('two'));
    expect([titles(), sent.length]).toEqual(['two', 3]);
    await sent[2]!.answer(boardOf('three'));
    await vi.advanceTimersByTimeAsync(5000);
    expect([titles(), sent.length]).toEqual(['three', 3]);
  });

  it('that never ends costs a request a second', async () => {
    await here();
    for (let i = 0; i < 100; i++) {
      Stream.last.say('board');
      await sent.at(-1)!.answer(boardOf(`${i}`));
      await vi.advanceTimersByTimeAsync(100);
    }
    // Ten seconds, with the first one and the follow-up it had at once.
    expect(sent.length).toBeLessThan(14);
  });

  it('is not lost when a request failed, and the pauses grow', async () => {
    await here();
    Stream.last.say('board');
    await sent[1]!.fail();
    expect(boardFailure.get()).toEqual(new Error('no'));
    expect(titles()).toBe('one');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(3);
    await sent[2]!.fail();
    await vi.advanceTimersByTimeAsync(3900);
    expect(sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(200);
    await sent[3]!.answer(boardOf('two'));
    expect([titles(), boardFailure.get()]).toEqual(['two', null]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(4);
  });

  it('of a tile’s own page shows at once', async () => {
    await here(boardOf('one', { a: widget('1'), '@ben/b': widget('1') }));
    Stream.last.say('widget', { name: 'a', revision: '2', view: 'draft' });
    Stream.last.say('widget', { name: 'a', revision: '3', view: 'published' });
    Stream.last.say('shared-widget', { ref: '@ben/b', revision: '2' });
    expect(Object.values(board.get()!.widgets).map(({ revision }) => revision)).toEqual(['2', '2']);
    expect(sent).toHaveLength(1);
  });

  it('of one entry’s mark, or of a connector that no tile runs at, is no matter of the board', async () => {
    await here();
    Stream.last.say('people', { ref: 'a', key: 'k', marks: [] });
    Stream.last.say('connectors');
    expect(sent).toHaveLength(1);
    Stream.last.say('people', { ref: 'a' });
    expect(sent).toHaveLength(2);
    await sent[1]!.answer(boardOf('one', { a: widget('1', { runsAt: 'nas' }) }));
    await vi.advanceTimersByTimeAsync(5000);
    Stream.last.say('connectors');
    expect(sent).toHaveLength(3);
  });
});

describe('an answer', () => {
  it('older than another request is not shown', async () => {
    void loadBoard();
    void loadBoard();
    await sent[1]!.answer(boardOf('new'));
    await sent[0]!.answer(boardOf('old'));
    expect(titles()).toBe('new');
  });

  it('that was on its way gets what the hub said meanwhile and is to stay', async () => {
    await here();
    void loadBoard();
    boardTold((now) => ({ ...now, appName: 'told' }), true);
    expect(board.get()!.appName).toBe('told');
    await sent[1]!.answer(boardOf('two'));
    expect([titles(), board.get()!.appName, sent.length]).toEqual(['two', 'told', 2]);
    void loadBoard();
    await sent[2]!.answer(boardOf('three'));
    expect(board.get()!.appName).toBeUndefined();
  });

  it('is told of, with the board before it and whether it begins a visit', async () => {
    const came: unknown[] = [];
    whenBoardCame(({ before, visit }) => came.push([before?.board.title, visit]));
    beginVisit();
    await here();
    void loadBoard();
    await sent[1]!.answer(boardOf('two'));
    expect(came).toEqual([[undefined, true], ['one', false]]);
    expect(sent.map(({ url }) => url)).toEqual(['GET /api/board?visit=1', 'GET /api/board']);
  });
});

describe('an answer that says what is known', () => {
  const at = (workspace: object, title = 'one') => ({ ...boardOf(title), workspace }) as unknown as BoardResponse;

  it('leaves the board as it is, so that nothing is drawn again', async () => {
    await here(at({ online: true, lastSeen: '2026-01-01T10:00:00Z' }));
    const first = board.get();
    void loadBoard();
    await sent[1]!.answer(at({ online: true, lastSeen: '2026-01-01T10:00:09Z' }));
    expect(board.get()).toBe(first);
    void loadBoard();
    await sent[2]!.answer(at({ online: true, lastSeen: '2026-01-01T10:00:09Z' }, 'two'));
    expect(titles()).toBe('two');
  });

  it('says when a workspace that is away was last heard', async () => {
    await here(at({ online: false, lastSeen: '2026-01-01T10:00:00Z' }));
    void loadBoard();
    await sent[1]!.answer(at({ online: false, lastSeen: '2026-01-01T10:00:09Z' }));
    expect(board.get()!.workspace!.lastSeen).toBe('2026-01-01T10:00:09Z');
  });

  it('is told of all the same, and so is how the workspace stands', async () => {
    let [boards, workspaces] = [0, 0];
    const leave = whenBoardCame(() => void boards++);
    whenWorkspaceSaid(() => void workspaces++);
    await here(at({ online: true, lastSeen: null }));
    void loadBoard();
    await sent[1]!.answer(at({ online: true, lastSeen: null }));
    expect([boards, workspaces]).toEqual([2, 2]);
    leave();
    void loadBoard();
    await sent[2]!.answer(at({ online: true, lastSeen: null }));
    expect([boards, workspaces]).toEqual([2, 3]);
  });
});

it('an answer for who was signed in before is not shown, nor asked for again', async () => {
  void loadBoard();
  Stream.last.say('board');
  signedOut();
  await sent[0]!.answer(boardOf('one'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect([board.get(), sent.length]).toEqual([null, 1]);
});

it('the published board is no visit, and what the page shows meanwhile is over with the next answer', async () => {
  await here();
  beginVisit();
  showView('published');
  showView('published');
  expect([boardView.get(), sent[1]!.url, sent.length]).toEqual(['published', 'GET /api/board?view=published', 2]);
  showBoard((now) => ({ ...now, nowNote: null }));
  expect(board.get()!.nowNote).toBeNull();
  await sent[1]!.answer(boardOf('one'));
  expect(board.get()!.nowNote).toBeUndefined();
});

it('the tiles’ addresses are fresh each hour, until the person is signed out', async () => {
  await here();
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(sent).toHaveLength(2);
  await sent[1]!.answer(boardOf('two'));
  signedOut();
  expect([board.get(), boardFailure.get()]).toEqual([null, null]);
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
  expect(sent).toHaveLength(2);
});
