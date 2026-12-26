// A change of the person's board on its way (src/parts/edits.ts): what the page shows meanwhile, and when that ends.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toldText } from '../src/i18n/said.ts';
import { dropBoardNotice, sayOverBoard, type BoardNotice } from '../src/parts/board-notice.ts';
import { editsAreOf, edits } from '../src/parts/edits.ts';
import { HubError } from '../src/request.ts';
import type { BoardChanged } from '../src/server/index.ts';
import type { BoardResponse } from '../src/shared/index.ts';

vi.stubGlobal('window', globalThis);

/** What stands over the board, as the last one said it. */
let over: BoardNotice | null;
vi.mock('../src/parts/board-notice.ts', () => ({
  sayOverBoard: vi.fn((notice: BoardNotice) => void (over = notice)),
  dropBoardNotice: vi.fn((about?: string) => void (over = about === undefined || over?.about === about ? null : over)),
}));
const said = () => over && [toldText(over.message), over.tone ?? 'wrong'];

const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

/** What was sent, each to be answered when the test says so. */
let sent: { value: string[]; answer: (answer: BoardChanged) => void; refuse: (error: Error) => void }[] = [];
const order = edits<string[]>({
  name: 'order',
  put: (value) => new Promise((answer, refuse) => sent.push({ value, answer, refuse })),
  of: (board) => board.board.pinned.map((entry) => ('widget' in entry ? entry.widget : '')),
  notMade: (reason) => `Not moved. ${reason}`,
});
const boardOf = (...widgets: string[]) => ({ board: { pinned: widgets.map((widget) => ({ widget, x: 0, y: 0, w: 1, h: 1 })) } }) as unknown as BoardResponse;
const done = (id: string, over: Partial<NonNullable<BoardChanged['outcome']>> = {}): BoardChanged => ({ trigger: id, applied: 'hub', outcome: { id, type: 'board-edit', ok: true, message: '', ...over } });

let refreshed: (() => void)[] = [];
editsAreOf({ refresh: () => new Promise((resolve) => refreshed.push(resolve)) });

beforeEach(() => {
  [over, sent, refreshed] = [null, [], []];
});

describe('a change of the board', () => {
  it('shows at once, and until the board has it', async () => {
    const taken = order.send(['b', 'a']);
    expect(order.get()).toEqual({ value: ['b', 'a'], isTaken: false, isMade: false });
    order.seen(boardOf('b', 'a'));
    expect(order.get(), 'it is not made yet, whatever the board shows').not.toBeNull();
    sent[0]!.answer(done('1'));
    expect(await taken).toBe(true);
    expect(order.get()).toMatchObject({ isTaken: true, isMade: true });
    order.seen(boardOf('a', 'b'));
    expect(order.get()).not.toBeNull();
    order.seen(boardOf('b', 'a'));
    expect(order.get()).toBeNull();
    expect(said()).toBeNull();
  });

  it('is over with the next board, also when it was made otherwise', async () => {
    const taken = order.send(['b', 'gone']);
    sent[0]!.answer(done('2', { message: 'left out: gone' }));
    await taken;
    expect(said()).toEqual(['left out: gone', 'info']);
    refreshed[0]!();
    await settled();
    expect(order.get()).toBeNull();
  });

  it('gives its place to a newer one, whose end alone counts', async () => {
    const first = order.send(['a']);
    const second = order.send(['b']);
    sent[0]!.refuse(new Error('too late'));
    expect(await first).toBe(true);
    expect([order.get()?.value, said()]).toEqual([['b'], null]);
    sent[1]!.answer(done('3', { ok: false, message: 'the disk is full' }));
    expect(await second).toBe(false);
    expect([order.get(), said()]).toEqual([null, ['Not moved. the disk is full', 'wrong']]);
  });

  it('is taken back when the hub refuses it, and takes the sentence of the one before away', async () => {
    sayOverBoard({ about: 'something else', message: { text: 'x' } });
    const taken = order.send(['a']);
    expect([said(), vi.mocked(dropBoardNotice).mock.lastCall]).toEqual([null, []]);
    sent[0]!.refuse(new HubError('no runner', 'workspace_offline', 409));
    expect(await taken).toBe(false);
    expect([order.get(), said()]).toEqual([null, ['Not moved. Your AI is offline.', 'wrong']]);
  });
});
