// A read of the hub that somebody sent before the page's own code was there (src/early.ts, src/server/reach.ts).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const answers: (() => Promise<Response>)[] = [];
const sent: string[] = [];
vi.stubGlobal('window', globalThis);
vi.stubGlobal('fetch', (address: string) => {
  sent.push(address);
  return answers.shift()!();
});
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
const { hubGet, sentBefore } = await import('../src/server/reach.ts');
const { askedFirst, askFirst, boardShownLast, forgetFirst, keepBoardShown, modeShownLast } = await import('../src/page/board-shown.ts');

const says = (what: string) => () => Promise.resolve(Response.json({ what }));
const read = async (address: string) => ((await (await hubGet(address)).json()) as { what: string }).what;
const BOARD = '/api/board?visit=1';

beforeEach(() => {
  forgetFirst();
  answers.length = sent.length = 0;
  sentBefore(askedFirst);
});

describe('what the first script asked for', () => {
  it('is the answer for whoever asks there first, and nobody else', async () => {
    answers.push(says('board'), says('visit'));
    askFirst();
    expect(sent).toEqual([BOARD, '/api/onboarding']);
    expect(await read(BOARD)).toBe('board');
    expect(await read('/api/onboarding')).toBe('visit');
    expect(sent).toHaveLength(2);
    answers.push(says('newer'));
    expect(await read(BOARD)).toBe('newer');
  });

  it('is asked for again where it failed', async () => {
    vi.useFakeTimers();
    answers.push(() => Promise.reject(new TypeError('no network')), says('visit'), () => Promise.resolve(Response.json({ ok: true })), says('board'));
    askFirst();
    const board = read(BOARD);
    await vi.runAllTimersAsync();
    expect(await board).toBe('board');
    expect(sent).toEqual([BOARD, '/api/onboarding', '/api/health', BOARD]);
    vi.useRealTimers();
  });

  it('is for nobody once the person is signed out', async () => {
    answers.push(says('theirs'), says('theirs'), says('mine'));
    askFirst();
    forgetFirst();
    expect(await read(BOARD)).toBe('mine');
  });
});

it('a browser keeps which board showed last, also as an earlier page wrote it', () => {
  expect(boardShownLast()).toBeNull();
  keepBoardShown('account');
  expect(boardShownLast()).toBe('account');
  kept.set('board-shown', '1');
  expect(boardShownLast()).toBe('other');
  keepBoardShown(null);
  expect(boardShownLast()).toBeNull();
});

it('a browser keeps whether that board is always light or always dark, and nothing of one that follows the system', () => {
  keepBoardShown('account', 'dark');
  expect([boardShownLast(), modeShownLast()]).toEqual(['account', 'dark']);
  keepBoardShown('other', 'light');
  expect([boardShownLast(), modeShownLast()]).toEqual(['other', 'light']);
  keepBoardShown('account', 'auto');
  expect([boardShownLast(), modeShownLast()]).toEqual(['account', null]);
  kept.set('board-shown', 'account pink');
  expect(modeShownLast()).toBeNull();
  keepBoardShown(null);
  expect(modeShownLast()).toBeNull();
});
