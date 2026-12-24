// A run's events from the runner. A body of more than 16 KB is read and checked in a worker, a
// smaller one on the main loop, with the same answers; batches of a run go on in the order they
// came; the bus hands events to the open streams in slices, each stream's in their order. What a
// page sees is what it sees of batches sent one after the other, also when two batches come close
// together. (The main loop's pause while the largest batch is handed to twelve streams is measured
// in main-loop.test.ts.)

import { afterEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import type { ChatEvent, PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const EVENTS_INLINE_BYTES = 16_384;

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});

/** A hub with alice's runner and agent, one running run of hers, and a page of hers open. */
async function running(options: Parameters<typeof createWorld>[0] = {}): Promise<{ w: World; run: string; page: EventStream }> {
  const w = await createWorld({ ...options });
  worlds.push(w);
  await w.addUser('alice');
  await w.addUser('bob');
  expect((await w.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await w.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  await w.runner('alice');
  const page = await w.shell('alice');
  const posted = await w.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Build the long thing', conversation: 'builder' } });
  expect(posted.status).toBe(202);
  return { w, run: posted.body.run.id, page };
}

const post = (w: World, run: string, body: unknown, token = 'alice') =>
  w.api('POST', `/api/workspace/runs/${run}/events`, { token, ...(typeof body === 'string' ? { raw: body, headers: { 'content-type': 'application/json' } } : { body }) });

/** Posts one after the other on connections of their own, so close that none waits for the answer to the one before. */
async function closeTogether(w: World, run: string, bodies: unknown[]): Promise<Awaited<ReturnType<typeof post>>[]> {
  const answers = [];
  for (const body of bodies) {
    answers.push(post(w, run, body));
    // Once this has its answer, the one before has left here, however busy the machine is.
    await w.api('GET', '/api/health');
  }
  return Promise.all(answers);
}

/** What a page shows of the chat events it got, without ids and times. */
function shown(page: EventStream): unknown[] {
  return page.events
    .filter((e) => e.event === 'chat')
    .map((e) => e.data as ChatEvent)
    .map((e) => ('message' in e ? ['message', e.message.role, e.message.text] : 'event' in e ? [e.event.type, 'text' in e.event ? e.event.text : e.event.label] : ['run', e.run.status]));
}

/** A batch of a run's events of about `bytes` bytes: text and activity lines, ending with `end` when asked. */
function batch(tag: string, count: number, size: number, end = false): { events: unknown[] } {
  const events: unknown[] = [];
  for (let i = 0; i < count; i++) {
    events.push(i % 2 === 0 ? { type: 'text', text: `${tag} text ${i} ${'x'.repeat(size)}\n` } : { type: 'activity', label: `${tag} step ${i} ${'y'.repeat(size)}` });
  }
  if (end) events.push({ type: 'end', ok: true, text: `${tag} done`, commit: null });
  return { events };
}

describe("a run's events from the runner", () => {
  it('a page sees them in the order they were sent, also when two batches come close together', async () => {
    const large = batch('first', 300, 100);
    const small = batch('second', 6, 10, true);
    const largeToo = batch('third', 300, 100);
    expect(JSON.stringify(large).length).toBeGreaterThan(EVENTS_INLINE_BYTES);
    expect(JSON.stringify(small).length).toBeLessThan(EVENTS_INLINE_BYTES);

    // Before: one batch after the other, as a runner sends them. What the page sees is the reference.
    const before = await running();
    for (const body of [large, largeToo, small]) expect((await post(before.w, before.run, body)).status).toBe(200);
    await waitFor(() => (shown(before.page).some((e) => (e as string[])[0] === 'run' && (e as string[])[1] === 'done') ? true : undefined));
    const reference = shown(before.page);
    expect(reference.length).toBeGreaterThan(600);

    // Now each right behind the other, without waiting for an answer; the small one ends the run. They go
    // on in the order they came, and the page sees what it saw.
    const now = await running();
    const answers = await closeTogether(now.w, now.run, [large, largeToo, small]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    await waitFor(() => (shown(now.page).length >= reference.length ? true : undefined));
    expect(shown(now.page)).toEqual(reference);
    // And the chat as the page loads it says the same.
    const state = await now.w.api('GET', '/api/chat?conversation=builder', { as: 'alice' });
    const stateBefore = await before.w.api('GET', '/api/chat?conversation=builder', { as: 'alice' });
    expect(state.body.messages.map((m: { role: string; text: string }) => [m.role, m.text])).toEqual(stateBefore.body.messages.map((m: { role: string; text: string }) => [m.role, m.text]));
  });

  it('a batch that is refused gives up its place: the next goes on', async () => {
    const { w, run, page } = await running();
    const wrong = batch('wrong', 300, 100);
    (wrong.events[7] as { type: string }).type = 'thought';
    const answers = await closeTogether(w, run, [wrong, batch('right', 4, 10)]);
    expect(answers.map((a) => a.status)).toEqual([400, 200]);
    await waitFor(() => (shown(page).some((e) => (e as string[])[1]?.startsWith('right step 3')) ? true : undefined));
    expect(shown(page).some((e) => (e as string[])[1]?.startsWith('wrong'))).toBe(false);
  });

  it('answers alike, whether the body is checked on the main loop or in a worker', async () => {
    const { w, run } = await running();
    const padding = 'p'.repeat(EVENTS_INLINE_BYTES);
    const cases: { body: unknown; error: { code: string; message?: string } }[] = [
      { body: '{ not json', error: { code: 'invalid_json', message: 'the body must be JSON' } },
      { body: { events: [{ type: 'thought', text: 'hm' }] }, error: { code: 'invalid_body' } },
      { body: { events: [{ type: 'text', text: 3 }] }, error: { code: 'invalid_body', message: expect.stringMatching(/^events\.0\b/) } },
      { body: { events: Array.from({ length: 1001 }, () => ({ type: 'text', text: '' })) }, error: { code: 'invalid_body', message: expect.stringMatching(/^events: /) } },
      { body: { events: [{ type: 'end', ok: true, commit: 'not a sha' }] }, error: { code: 'invalid_body', message: expect.stringMatching(/^events\.0\b/) } },
      { body: 'null', error: { code: 'invalid_body' } },
    ];
    for (const { body, error } of cases) {
      // The same body, as it is and padded past the size that goes to a worker (with spaces, which JSON ignores).
      const small = typeof body === 'string' ? body : JSON.stringify(body);
      const answers = [];
      for (const text of [small, `${small}${' '.repeat(EVENTS_INLINE_BYTES)}`]) {
        const res = await post(w, run, text);
        expect(res.status, text.slice(0, 40)).toBe(400);
        expect(res.body.error).toMatchObject(error);
        answers.push(res.body);
      }
      expect(answers[1]).toEqual(answers[0]);
    }
    // An activity line is cut to 120 characters, either way.
    for (const label of ['short line', `long line ${padding}`]) {
      expect((await post(w, run, { events: [{ type: 'activity', label }] })).status).toBe(200);
    }
    const state = await w.api('GET', '/api/chat?conversation=builder', { as: 'alice' });
    expect(state.body.run.activity).toEqual(['short line', `long line ${'p'.repeat(110)}`]);
    // Another account's run, and one that ended.
    expect((await post(w, run, { events: [{ type: 'text', text: 'hello' }], padding }, 'bob')).status).toBe(404);
    expect((await post(w, run, { events: [{ type: 'end', ok: true, text: 'done', padding }] })).status).toBe(200);
    expect((await post(w, run, { events: [{ type: 'text', text: 'late' }], padding })).status).toBe(409);
  });
});

describe('a run that says more than an answer can hold', () => {
  it('is heard on the page as far as an answer goes, whatever its runner sends', async () => {
    const most = 100_000;
    const { w, run, page } = await running();
    for (const text of ['a'.repeat(90_000), 'b'.repeat(1_500_000), 'c'.repeat(10)]) expect((await post(w, run, { events: [{ type: 'text', text }] })).status).toBe(200);
    const texts = page.events.filter(({ event }) => event === 'chat').map(({ data }) => (data as { event?: { type: string; text: string } }).event).filter((event) => event?.type === 'text');
    const whole = 'a'.repeat(90_000) + 'b'.repeat(most - 90_000);
    expect(texts.map((event) => event!.text).join('') === whole).toBe(true);
    // Who opens the page now sees the same.
    expect((await w.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).body.run.text === whole).toBe(true);
  });
});
