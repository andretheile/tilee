// What a window of the gallery asked the builder for (shell/src/gallery/builder-asks.ts): that it is over is known also
// when the page heard nothing for a while.

import { beforeEach, expect, it, vi } from 'vitest';
import { HOLDER, hubFromNow, settled, Stream, type Sent } from './hub-stand-in.ts';

vi.stubGlobal('window', globalThis);
vi.stubGlobal('location', { search: '' });
vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible' });
vi.stubGlobal('addEventListener', () => {});
const { openStream, signedOut } = await import('../src/server/index.ts');
const { askBuilder, lastAsked } = await import('../src/gallery/builder-asks.ts');
const { toChat } = await import('../src/parts/to-chat.ts');

let sent: Sent[];
let asked = 0;
toChat.fill({ send: async () => ({ run: { id: `run-${++asked}` } }) } as unknown as typeof toChat);
beforeEach(() => {
  signedOut();
  asked = 0;
  sent = hubFromNow();
  openStream(HOLDER);
  Stream.now.onopen();
});

const ended = (about: string) => lastAsked(about)?.ended;
const run = (id: string, status: string) => ({ id, conversation: 'builder', status });
/** The page is cut off for a while; then the hub says how the builder's chat is. */
async function away(chat: { run: object | null; queued: number; messages: object[] }): Promise<void> {
  Stream.now.onerror();
  Stream.now.onopen();
  const chats = sent.splice(0).filter(({ url }) => url.startsWith('/api/chat?'));
  expect(chats.map(({ url }) => url)).toEqual(['/api/chat?conversation=builder']);
  await chats[0]!.answer({ conversation: 'builder', queuedInMode: chat.queued, ...chat });
  await settled();
}

it('ends with the run that it was asked with', async () => {
  await askBuilder('offers/shopping', 'Make a copy.');
  await askBuilder('offers/plants', 'Make a copy.');
  expect([ended('offers/shopping'), ended('offers/plants')]).toEqual([false, false]);
  Stream.now.says('chat', { conversation: 'builder', run: run('run-1', 'running'), queued: 1, queuedInMode: 1 });
  expect(ended('offers/shopping')).toBe(false);
  Stream.now.says('chat', { conversation: 'builder', run: run('run-1', 'done'), queued: 1, queuedInMode: 1 });
  expect([ended('offers/shopping'), ended('offers/plants')]).toEqual([true, false]);
});

it('is over also when the run ended while the page was cut off', async () => {
  await askBuilder('offers/shopping', 'Make a copy.');
  await askBuilder('offers/plants', 'Make a copy.');
  // The first one goes, the second one waits.
  await away({ run: run('run-1', 'running'), queued: 1, messages: [{ role: 'user', run: 'run-1' }, { role: 'user', run: 'run-2' }] });
  expect([ended('offers/shopping'), ended('offers/plants')]).toEqual([false, false]);
  // The first one is over, and none goes in this moment.
  await away({ run: null, queued: 1, messages: [{ role: 'user', run: 'run-1' }, { role: 'agent', run: 'run-1' }, { role: 'user', run: 'run-2' }] });
  expect([ended('offers/shopping'), ended('offers/plants')]).toEqual([true, false]);
  await away({ run: null, queued: 0, messages: [] });
  expect(ended('offers/plants')).toBe(true);
});

it('asks nothing after a gap when the builder is at nothing', async () => {
  Stream.now.onerror();
  Stream.now.onopen();
  expect(sent.filter(({ url }) => url.startsWith('/api/chat'))).toEqual([]);
});
