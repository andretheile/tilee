// A run's events from the runner. A body of more than 16 KB is read and checked in a worker, a
// smaller one on the main loop, with the same answers; batches of a run go on in the order they
// came; the bus hands events to the open streams in slices, each stream's in their order. What a
// page sees is what it sees of batches sent one after the other, also when two batches come close
// together. (The main loop's pause while the largest batch is handed to twelve streams is measured
// in main-loop.test.ts.)

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { EventBus, TURN_HANDED } from '../src/events.ts';
import { EVENTS_INLINE_BYTES } from '../src/run-events.ts';
import type { ChatEvent, PostMessageResponse } from '../src/shared/types.ts';
import { removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

/** A hub with alice's runner and agent, one running run of hers, and a page of hers open. */
async function running(options: Parameters<typeof createWorld>[0] = {}): Promise<{ w: World; run: string; page: EventStream }> {
  const w = await createWorld({ triggerTimeoutMs: 60_000, ...options });
  worlds.push(w);
  w.addUser('alice');
  w.addUser('bob');
  expect((await w.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await w.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  await w.runner('alice');
  const page = await w.shell('alice');
  const posted = await w.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Build the long thing', conversation: 'builder' } });
  expect(posted.status).toBe(202);
  return { w, run: posted.body.run.id, page };
}

/** `inProcess`: without the wire, where two posts at once are two connections and either may come first. */
const post = (w: World, run: string, body: unknown, token = 'alice', inProcess = false) =>
  w.api('POST', `/api/workspace/runs/${run}/events`, { token, inProcess, ...(typeof body === 'string' ? { raw: body, headers: { 'content-type': 'application/json' } } : { body }) });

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

    // Now all three at once: two in workers, the small one (which ends the run) on the main loop at
    // once. They go on in the order they came, and the page sees what it saw.
    const now = await running();
    const answers = await Promise.all([large, largeToo, small].map((body) => post(now.w, now.run, body, 'alice', true)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(now.w.hub.context.workers.stats().events.done).toBe(2);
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
    const answers = await Promise.all([wrong, batch('right', 4, 10)].map((body) => post(w, run, body, 'alice', true)));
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
      { body: { events: [{ type: 'text', text: 3 }] }, error: { code: 'invalid_body', message: 'events.0.text: text must be a string' } },
      { body: { events: Array.from({ length: 1001 }, () => ({ type: 'text', text: '' })) }, error: { code: 'invalid_body', message: 'events: at most 1000 events at once' } },
      { body: { events: [{ type: 'end', ok: true, commit: 'not a sha' }] }, error: { code: 'invalid_body', message: 'events.0.commit: commit must be a commit sha' } },
      { body: 'null', error: { code: 'invalid_body' } },
    ];
    let inWorkers = 0;
    for (const { body, error } of cases) {
      // The same body, as it is and padded past the size that goes to a worker (with spaces, which JSON ignores).
      const small = typeof body === 'string' ? body : JSON.stringify(body);
      const answers = [];
      for (const text of [small, `${small}${' '.repeat(EVENTS_INLINE_BYTES)}`]) {
        if (Buffer.byteLength(text) > EVENTS_INLINE_BYTES) inWorkers++;
        const res = await post(w, run, text);
        expect(res.status, text.slice(0, 40)).toBe(400);
        expect(res.body.error).toMatchObject(error);
        answers.push(res.body);
      }
      expect(answers[1]).toEqual(answers[0]);
    }
    expect(w.hub.context.workers.stats().events.done).toBe(inWorkers);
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

describe('the bus hands events on in slices', () => {
  it("keeps each key's events in their order, gives the loop back, and lets the keys take turns", async () => {
    const bus = new EventBus<number>();
    const got: Record<string, number[]> = { a: [], b: [], c: [] };
    const batches: number[] = [];
    bus.subscribe('a', (n) => got.a!.push(n), null, (ns) => {
      batches.push(ns.length);
      got.a!.push(...ns);
    });
    bus.subscribe('b', (n) => got.b!.push(n));
    // What is published outside sliced() is handed on at once.
    bus.publish('b', 0);
    expect(got.b).toEqual([0]);
    bus.sliced('a', () => {
      for (let i = 0; i < 20_000; i++) bus.publish('a', i);
    });
    // Not all at once: the rest waits for later turns of the loop.
    expect(got.a!.length).toBeLessThan(20_000);
    expect(got.a!.length).toBeLessThanOrEqual(TURN_HANDED);
    expect(bus.waiting).toBe(20_000 - got.a!.length);
    // What is published for that key now waits behind the rest; another key's event goes at once.
    bus.publish('a', 20_000);
    bus.publish('b', 1);
    expect(got.b).toEqual([0, 1]);
    // Another key's slice, a moment later, takes turns with the first key's: its last event comes long before the first key's.
    await new Promise((resolve) => setImmediate(resolve));
    bus.sliced('b', () => {
      for (let i = 2; i < 5000; i++) bus.publish('b', i);
    });
    // A listener that comes now gets nothing published before it.
    bus.subscribe('c', (n) => got.c!.push(n));
    bus.publish('c', 7);
    expect(got.c).toEqual([7]);
    await bus.settled('b');
    expect(got.b).toHaveLength(5000);
    expect(got.a!.length).toBeLessThan(20_001);
    await bus.settled('a');
    expect(got.a).toEqual(Array.from({ length: 20_001 }, (_, i) => i));
    expect(bus.waiting).toBe(0);
    // A listener that takes many got most of them in pieces.
    expect(batches.length).toBeGreaterThan(0);
    expect(Math.max(...batches)).toBeGreaterThan(1);
  });

  it('an event goes to those subscribed when it was published, and to none that left meanwhile', async () => {
    const bus = new EventBus<number>();
    const early: number[] = [];
    const late: number[] = [];
    const stop = bus.subscribe('a', (n) => early.push(n));
    bus.sliced('a', () => {
      for (let i = 0; i < 5000; i++) bus.publish('a', i);
    });
    const before = early.length;
    stop();
    bus.subscribe('a', (n) => late.push(n));
    bus.publish('a', -1);
    await bus.settled('a');
    expect(early.length).toBe(before);
    expect(late).toEqual([-1]);
    // Without slices (the work inline), everything at once.
    const whole = new EventBus<number>({ slices: false });
    const all: number[] = [];
    whole.subscribe('a', (n) => all.push(n));
    whole.sliced('a', () => {
      for (let i = 0; i < 5000; i++) whole.publish('a', i);
    });
    expect(all).toHaveLength(5000);
    await whole.settled('a');
  });
});
