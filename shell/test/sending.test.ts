// A message that waits for the workspace goes by itself once that is there (shell/src/chat/sending.ts).

import { beforeEach, expect, it, vi } from 'vitest';
import { HOLDER, hubFromNow, settled, Stream, type Sent } from './hub-stand-in.ts';

vi.stubGlobal('window', globalThis);
vi.stubGlobal('location', { search: '' });
vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {}, visibilityState: 'visible' });
vi.stubGlobal('addEventListener', () => {});
const { openStream, signedOut, UnreachableError } = await import('../src/server/index.ts');
const { outbox, send } = await import('../src/chat/sending.ts');

let sent: Sent[];
beforeEach(() => {
  signedOut();
  sent = hubFromNow();
  openStream(HOLDER);
});

const messages = () => sent.filter(({ url }) => url === '/api/chat/messages');
const texts = () => messages().map(({ body }) => (body as { text: string }).text);
const taken = (conversation: string) => ({ message: { id: `m-${conversation}`, conversation, at: '2026-01-01T00:00:00Z', text: '' } });

it('goes also when it began to wait while another one was on its way', async () => {
  for (const [text, conversation] of [['one', 'assistant'], ['two', 'builder']] as const) {
    const refused = expect(send(text, conversation)).rejects.toBeInstanceOf(UnreachableError);
    Stream.now.says('workspace', { online: false });
    await messages().at(-1)!.refuse(new UnreachableError());
    await refused;
    await settled();
    if (conversation === 'assistant') {
      // The first one is on its way again, and has no answer yet.
      Stream.now.says('workspace', { online: true });
      expect(texts()).toEqual(['one', 'one']);
      sent.splice(0, 1);
    }
  }
  expect(outbox.get().builder?.waiting).toBe('workspace');
  Stream.now.says('workspace', { online: true });
  await messages()[0]!.answer(taken('assistant'));
  await settled();
  expect(texts()).toEqual(['one', 'two', 'two']);
  await messages()[2]!.answer(taken('builder'));
  expect(outbox.get()).toEqual({});
});
