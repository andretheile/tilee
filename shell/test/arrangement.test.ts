// Where the tiles stand (src/board/arrangement.ts): what goes to the hub when one comes onto the board or goes off it,
// also while an earlier change is still on its way.

import { beforeEach, expect, it, vi } from 'vitest';
import type { BoardResponse, PinnedEntry } from '../src/shared/index.ts';

vi.stubGlobal('window', globalThis);

const { sendsBy, signedOut } = await import('../src/server/index.ts');
const { arrangementSeen, putOnBoard, savePageLayout, takeOffBoard } = await import('../src/board/arrangement.ts');

const tile = (widget: string, x: number, y: number) => ({ widget, x, y, w: 4, h: 3 });
const boardOf = (pinned: PinnedEntry[]) => ({ board: { pinned } }) as unknown as BoardResponse;

let sent: { body: unknown; answer: () => void }[];
beforeEach(() => {
  signedOut();
  sent = [];
  sendsBy(<T>(_: string, __: string, body?: unknown) => {
    const id = String(sent.length);
    return new Promise<T>((resolve) => sent.push({ body, answer: () => resolve({ trigger: id, outcome: { id, type: 'board-edit', ok: true, message: '' } } as T) }));
  });
});

it('a tile comes to the first free place, and once', async () => {
  const board = boardOf([tile('a', 0, 0)]);
  const put = putOnBoard(board, '@ben/list', { w: 4, h: 3 });
  expect(sent[0]!.body).toEqual({ pinned: [tile('a', 0, 0), tile('@ben/list', 4, 0)] });
  // It is there for the person, though the board does not have it yet.
  await putOnBoard(board, '@ben/list', { w: 4, h: 3 });
  expect(sent).toHaveLength(1);
  sent[0]!.answer();
  await put;
});

it('one goes from the board as it is before the person', async () => {
  const board = boardOf([tile('a', 0, 0), tile('b', 4, 0)]);
  void takeOffBoard(board, 'a');
  void takeOffBoard(board, 'b');
  expect(sent.map(({ body }) => body)).toEqual([{ pinned: [tile('b', 4, 0)] }, { pinned: [] }]);
});

it('counts from the board again once that has the change', async () => {
  const taken = takeOffBoard(boardOf([tile('a', 0, 0)]), 'a');
  sent[0]!.answer();
  await taken;
  arrangementSeen(boardOf([]));
  void takeOffBoard(boardOf([tile('c', 0, 0), tile('d', 4, 0)]), 'c');
  expect(sent[1]!.body).toEqual({ pinned: [tile('d', 4, 0)] });
});

it('the public page stands as the board does again', () => {
  void savePageLayout(null);
  void savePageLayout([tile('a', 0, 0)]);
  expect(sent.map(({ body }) => body)).toEqual([{ page: null }, { page: { pinned: [tile('a', 0, 0)] } }]);
});
