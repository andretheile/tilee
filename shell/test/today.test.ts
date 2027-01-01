// What Today says and in which order, and what the page does with a line that the person hides or finishes there
// (src/day).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byTile, linesOf } from '../src/day/today-lines.ts';
import { Today } from '../src/day/today.ts';
import { sendsBy, signedOut, type BoardResponse, type NowLine, type NowOnBoard } from '../src/server/index.ts';

const NOW = Date.parse('2026-05-04T09:00:00Z');
const TODAY = '2026-05-04';
const line = (widget: string, text: string, more: Partial<NowLine> = {}): NowLine => ({ widget, text, until: '2026-05-04T20:00:00Z', ...more });

const boardOf = (lines: NowLine[], now: NowOnBoard[] = []) =>
  ({
    nowLines: lines,
    nowNote: null,
    widgets: Object.fromEntries([...lines, ...now].map(({ widget }) => [widget, {}])),
    board: { now, pinned: [] },
  }) as unknown as BoardResponse;

vi.stubGlobal('window', globalThis);

let board: BoardResponse;
let sent: string[];
let answers: () => Promise<unknown>;
let today: Today;
const says = (which: 'every' | 'first' = 'every') => linesOf(board, today.get().done, today.get().hidden, NOW, TODAY)[which].map(({ text, finished }) => (finished ? `${text} (${finished})` : text));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  sent = [];
  answers = () => Promise.resolve({ undo: 'u1' });
  sendsBy(<T>(method: string, url: string, body?: unknown) => {
    sent.push(`${method} ${url} ${JSON.stringify(body)}`);
    return answers() as Promise<T>;
  });
  today = new Today({ get: () => board, show: (next) => (board = next), refresh: () => Promise.resolve() });
});
afterEach(() => {
  signedOut();
  vi.useRealTimers();
});

describe('Today', () => {
  it('says what is overdue, then what is due today, then what was placed, then the rest, the soonest to end first', () => {
    board = boardOf(
      [line('a', 'later'), line('b', 'soon', { until: '2026-05-04T10:00:00Z' }), line('c', 'due', { due: TODAY }), line('d', 'overdue', { due: '2026-05-02' }), line('e', 'longer overdue', { due: '2026-05-01' })],
      [{ widget: 'f', reason: 'placed', until: '2026-05-04T20:00:00Z', by: 'user' }],
    );
    expect(says()).toEqual(['longer overdue', 'overdue', 'due', 'placed', 'soon', 'later']);
  });

  it('leaves out what is not yet or no more so, put off, put away or done, and has one line of each tile at rest', () => {
    board = boardOf([
      line('a', 'one'),
      line('a', 'two', { until: '2026-05-04T21:00:00Z' }),
      line('b', 'not yet', { from: '2026-05-04T10:00:00Z' }),
      line('b', 'over', { until: '2026-05-04T08:00:00Z' }),
      line('b', 'put off', { later: '2026-05-05T00:00:00Z' }),
      line('b', 'put away', { dismissed: true }),
      line('b', 'done', { tick: 'made' }),
    ]);
    expect(says()).toEqual(['one', 'two']);
    expect(says('first')).toEqual(['one']);
  });

  it('puts the lines of one tile together at the place of its first, and leaves an entry that was placed by itself', () => {
    board = boardOf(
      [line('a', 'due', { due: TODAY }), line('a', 'later'), line('b', 'overdue', { due: '2026-05-02' }), line('c', 'soon', { until: '2026-05-04T10:00:00Z' })],
      [{ widget: 'a', reason: 'placed', until: '2026-05-04T20:00:00Z', by: 'user' }],
    );
    const { every, first } = linesOf(board, [], null, NOW, TODAY);
    const together = byTile(every).map(({ lines }) => lines.map(({ text }) => text));
    expect(together).toEqual([['overdue'], ['due', 'later'], ['placed'], ['soon']]);
    // The places are those at rest: only more stands at them.
    expect(together.map(([text]) => text)).toEqual(first.map(({ text }) => text));
  });

  it('hides a line at once, and the hub learns of it only when it can no longer be brought back', async () => {
    board = boardOf([line('a', 'one'), line('b', 'two')]);
    today.hide({ kind: 'line', widget: 'a', text: 'one' });
    expect([says(), sent]).toEqual([['two'], []]);
    today.undoHide();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([says(), sent]).toEqual([['one', 'two'], []]);
    today.hide({ kind: 'line', widget: 'a', text: 'one' });
    await vi.advanceTimersByTimeAsync(8000);
    expect(sent).toEqual(['POST /api/now-lines/dismiss {"widget":"a","text":"one"}']);
    expect(today.get().hidden).toBeNull();
    expect(says()).toEqual(['two']);
  });

  it('waits with it while the person is on "Undo", and tells the one before when another is hidden', async () => {
    board = boardOf([line('a', 'one'), line('b', 'two')]);
    today.hide({ kind: 'line', widget: 'a', text: 'one' });
    today.hold(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([]);
    today.hide({ kind: 'later', widget: 'b', text: 'two', until: '2026-05-05T00:00:00Z' });
    expect(sent).toEqual(['POST /api/now-lines/dismiss {"widget":"a","text":"one"}']);
    expect(says()).toEqual([]);
  });

  it('keeps a finished line in its place, whatever its tile says since, until it can no longer be undone and nobody is on "Undo"', async () => {
    const one = line('a', 'one', { tick: 'open' });
    board = boardOf([line('b', 'zero', { until: '2026-05-04T19:00:00Z' }), one, line('c', 'two', { until: '2026-05-04T21:00:00Z' })]);
    const finishing = today.finish(one);
    expect(says()).toEqual(['zero', 'one (sending)', 'two']);
    await finishing;
    board = { ...board, nowLines: board.nowLines.filter(({ text }) => text !== 'one') };
    today.hold(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(says()).toEqual(['zero', 'one (done)', 'two']);
    today.hold(false);
    await vi.advanceTimersByTimeAsync(8000);
    expect(says()).toEqual(['zero', 'two']);
  });

  it('takes a finished line back', async () => {
    const one = line('a', 'one', { tick: 'open' });
    board = boardOf([one]);
    await today.finish(one);
    await today.unfinish(one);
    expect(sent).toEqual(['POST /api/now-lines/done {"widget":"a","text":"one"}', 'POST /api/now-lines/undo {"undo":"u1"}']);
    expect(says()).toEqual(['one (back)']);
  });

  it('says for some seconds why a line could not be finished, which then stands as before', async () => {
    const one = line('a', 'one', { tick: 'open' });
    board = boardOf([one]);
    const error = new Error('no');
    answers = () => Promise.reject(error);
    await today.finish(one);
    expect([says(), today.get().error]).toEqual([['one'], error]);
    await vi.advanceTimersByTimeAsync(8000);
    expect(today.get().error).toBeNull();
  });

  it('forgets a line that the person hid when they are signed out', async () => {
    board = boardOf([line('a', 'one')]);
    today.hide({ kind: 'line', widget: 'a', text: 'one' });
    signedOut();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([today.get().hidden, sent]).toEqual([null, []]);
  });
});
