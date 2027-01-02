// Where the tiles stand (src/board/arrangement.ts): what goes to the hub when one comes onto the board or goes off it,
// also while an earlier change is still on its way.

import { beforeEach, expect, it, vi } from 'vitest';
import './as-page.ts';
import { putOnBoard, savePageLayout, takeOffBoard } from '../src/board/arrangement.ts';
import { board, loadBoard } from '../src/board/loaded.ts';
import type { BoardResponse } from '../src/server/index.ts';
import { sendsBy, signedOut } from '../src/server/index.ts';
import type { PinnedEntry } from '../src/shared/index.ts';

const tile = (widget: string, x: number, y: number) => ({ widget, x, y, w: 4, h: 3 });
const boardOf = (pinned: PinnedEntry[]) => ({ mode: 'server', board: { pinned }, widgets: {} }) as unknown as BoardResponse;

let sent: { body: unknown; answer: () => void; answerWith: (answer: unknown) => void }[];
beforeEach(() => {
  signedOut();
  sent = [];
  sendsBy(<T>(_: string, __: string, body?: unknown) => {
    const id = String(sent.length);
    return new Promise<T>((resolve) => {
      const answerWith = (answer: unknown) => resolve(answer as T);
      sent.push({ body, answerWith, answer: () => answerWith({ trigger: id, outcome: { id, type: 'board-edit', ok: true, message: '' } }) });
    });
  });
});

it('a tile comes to the first free place, and once', async () => {
  board.set(boardOf([tile('a', 0, 0)]));
  const put = putOnBoard('@ben/list', { w: 4, h: 3 });
  expect(sent[0]!.body).toEqual({ pinned: [tile('a', 0, 0), tile('@ben/list', 4, 0)] });
  // It is there for the person, though the board does not have it yet.
  await putOnBoard('@ben/list', { w: 4, h: 3 });
  expect(sent).toHaveLength(1);
  sent[0]!.answer();
  await put;
});

it('one goes from the board as it is before the person', async () => {
  board.set(boardOf([tile('a', 0, 0), tile('b', 4, 0)]));
  void takeOffBoard('a');
  void takeOffBoard('b');
  expect(sent.map(({ body }) => body)).toEqual([{ pinned: [tile('b', 4, 0)] }, { pinned: [] }]);
});

it('counts from the board again once that has the change', async () => {
  board.set(boardOf([tile('a', 0, 0), tile('b', 4, 0)]));
  const taken = takeOffBoard('a');
  sent[0]!.answer();
  await taken;
  void loadBoard();
  sent.at(-1)!.answerWith(boardOf([tile('b', 4, 0)]));
  await vi.waitFor(() => expect(board.get()!.board.pinned).toHaveLength(1));
  board.set(boardOf([tile('c', 0, 0), tile('d', 4, 0)]));
  void takeOffBoard('c');
  expect(sent.at(-1)!.body).toEqual({ pinned: [tile('d', 4, 0)] });
});

it('the public page stands as the board does again', () => {
  void savePageLayout(null);
  void savePageLayout([tile('a', 0, 0)]);
  expect(sent.map(({ body }) => body)).toEqual([{ page: null }, { page: { pinned: [tile('a', 0, 0)] } }]);
});
