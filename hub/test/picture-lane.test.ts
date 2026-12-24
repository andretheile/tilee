// The lane in which pictures are drawn, each by a program of its own. With a stand-in for that program
// (picture-stand-in.sh): how many are drawn at once and wait, at most 2 of an account, the accounts taking
// turns, a program ended for good at its time, with an empty environment. With the program itself: its
// memory, and a hub that cannot start it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { LANE_PER_ACCOUNT, LANE_WAITING, LaneBusyError, PictureLane } from '../src/picture-lane.ts';
import { HubWorkers, TASK_KINDS } from '../src/workers.ts';
import type { PictureOutcome } from '../src/picture-rules.ts';
import { PICTURE_PROGRAM, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const STAND_IN = fileURLToPath(new URL('./picture-stand-in.sh', import.meta.url));

async function lane(options: { program?: string; atOnce?: number; timeoutMs?: number; memoryBytes?: number } = {}) {
  const log: string[] = [];
  const made = new PictureLane({ program: STAND_IN, atOnce: 1, log: (line) => log.push(line), ...options });
  const dir = await tempDir('lane-');
  let n = 0;
  const draw = (user: string, given: string | Buffer) => {
    const input = path.join(dir, `in-${++n}`);
    fs.writeFileSync(input, given);
    return made.draw(user, { input, output: path.join(dir, `out-${n}`), kind: 'png', maxBytes: 20 * 1024 * 1024 });
  };
  return { lane: made, log, draw };
}

describe('the picture lane', () => {
  it('draws one at a time; 8 wait at most, whatever else is idle; 2 of an account at most; the accounts take turns', async () => {
    const { lane: l, draw } = await lane();
    const done: string[] = [];
    const track = (label: string, p: Promise<PictureOutcome>) => p.then((o) => (done.push(label), o));
    const first = track('a1', draw('ann', 'sleep 0.3'));
    // ann's second waits; her third is refused: two of an account in the lane.
    const a2 = track('a2', draw('ann', 'sleep 0.05'));
    await expect(draw('ann', 'sleep 0.05')).rejects.toMatchObject({ reason: 'account' });
    const b1 = track('b1', draw('bob', 'sleep 0.05'));
    const b2 = track('b2', draw('bob', 'sleep 0.05'));
    const c1 = track('c1', draw('cyd', 'sleep 0.05'));
    expect(l.stats()).toMatchObject({ waiting: 4, drawing: 1 });
    // Four more accounts fill the 8 places; a ninth waiting is refused, with no other work anywhere.
    const more = ['dan', 'eve', 'fay', 'gus'].map((u) => track(u, draw(u, 'sleep 0.01')));
    expect(l.stats().waiting).toBe(LANE_WAITING);
    const refused = await draw('hal', 'sleep 0.01').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LaneBusyError);
    expect((refused as LaneBusyError).reason).toBe('waiting');
    await Promise.all([first, a2, b1, b2, c1, ...more]);
    // After ann's first: those never served before, in their order, then ann's and bob's second.
    expect(done).toEqual(['a1', 'b1', 'c1', 'dan', 'eve', 'fay', 'gus', 'a2', 'b2']);
    expect(l.stats()).toMatchObject({ waiting: 0, drawing: 0, done: 9, refused: 2, busy: { lane: 1, account: 1 } });
    // How long each waited, in the lane's fixed buckets; gus waited for all before him.
    const waits = l.stats().waits;
    expect(waits.count).toBe(9);
    expect(waits.buckets.reduce((a, b) => a + b, 0)).toBe(9);
    expect(waits.sum).toBeGreaterThanOrEqual(300 * 7);
    expect(LANE_PER_ACCOUNT).toBe(2);
  }, 30_000);

  it('draws as many at once as it may', async () => {
    const { lane: l, draw } = await lane({ atOnce: 2 });
    const drawings = [draw('ann', 'sleep 0.2'), draw('bob', 'sleep 0.2'), draw('cyd', 'sleep 0.01')];
    expect(l.stats()).toMatchObject({ waiting: 1, drawing: 2 });
    for (const outcome of await Promise.all(drawings)) expect(outcome).toEqual({ ok: true, type: 'image/png', width: 1, height: 1, frames: 1, size: 6 });
    expect(l.stats()).toMatchObject({ waiting: 0, drawing: 0, done: 3 });
  });

  it('a picture beyond its time is ended for good, and the next one is drawn at once', async () => {
    const { lane: l, draw, log } = await lane({ timeoutMs: 1000 });
    const started = Date.now();
    const slow = draw('ann', 'spin');
    const next = draw('bob', 'sleep 0.01');
    expect(await slow).toEqual({ ok: false, refusal: 'time' });
    expect(await next).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(l.stats()).toMatchObject({ timedOut: 1, done: 1, drawing: 0 });
    expect(log).toEqual(['pictures.ended: a picture took too long']);
  });

  it('the program has nothing in its environment; one that ends without an answer has drawn no picture', async () => {
    const { lane: l, draw, log } = await lane();
    expect(await draw('ann', 'env')).toEqual({ ok: false, refusal: 'size', found: 0 });
    expect(await draw('ann', 'fail')).toEqual({ ok: false, refusal: 'invalid' });
    expect(l.stats()).toMatchObject({ notPictures: 1, failed: 1 });
    expect(log).toEqual(['pictures.failed exit=3 signal=-']);
  });

  it('what waits and is drawn when the hub closes is answered, and its program ends', async () => {
    const { lane: l, draw } = await lane();
    const outcomes = [draw('ann', 'spin'), draw('bob', 'spin')];
    l.close();
    expect(await Promise.all(outcomes)).toEqual([{ ok: false, refusal: 'unavailable' }, { ok: false, refusal: 'unavailable' }]);
    await expect(draw('ann', 'spin')).rejects.toMatchObject({ reason: 'closed' });
  });

  it.runIf(process.platform === 'linux')('a picture that needs more memory than one may take is refused for it', async () => {
    const { lane: l, draw, log } = await lane({ program: PICTURE_PROGRAM, memoryBytes: 40 * 1024 * 1024 });
    const large = await sharp({ create: { width: 5000, height: 4000, channels: 3, background: '#336699' } }).png().toBuffer();
    expect(await draw('ann', large)).toEqual({ ok: false, refusal: 'memory' });
    expect(await draw('ann', await sharp({ create: { width: 50, height: 40, channels: 3, background: '#336699' } }).png().toBuffer())).toMatchObject({ ok: true, width: 50, height: 40 });
    expect(l.stats()).toMatchObject({ memory: 1, done: 1 });
    expect(log).toEqual(['pictures.ended: a picture needed too much memory']);
  });

  it('a program that is not there: no picture can be drawn', async () => {
    const { lane: l, draw, log } = await lane({ program: '/nowhere/tilee-picture' });
    expect(await draw('ann', 'sleep 1')).toEqual({ ok: false, refusal: 'unavailable' });
    expect(l.stats()).toMatchObject({ failed: 1, drawing: 0 });
    expect(log).toEqual(['pictures.failed: the program that draws them did not start: ENOENT']);
  });
});

describe('the lane and the compression of documents beside each other', () => {
  it('a document is compressed in a worker while a picture is drawn, and neither waits for the other; the pool has no kind of the lane\'s', async () => {
    expect(TASK_KINDS).toContain('compress');
    expect(TASK_KINDS as readonly string[]).not.toContain('picture');
    const { lane: l, draw } = await lane();
    const workers = new HubWorkers({ size: 1, log: () => {} });
    try {
      // The worker started first, so that what is measured is the compression, not a thread's start.
      const warm = new TextEncoder().encode('<p>warm</p>'.repeat(100));
      await workers.run<Uint8Array>('compress', { bytes: warm, encoding: 'gzip' }, [warm.buffer]);
      const drawing = draw('ann', 'sleep 5');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(l.stats().drawing).toBe(1);
      const page = new TextEncoder().encode(`<!doctype html><p>${'a large widget document. '.repeat(8000)}</p>`);
      const size = page.byteLength;
      const compressed = await workers.run<Uint8Array>('compress', { bytes: page, encoding: 'gzip' }, [page.buffer]);
      // Done while the picture is still being drawn, in its own process: neither waited for the other.
      expect(l.stats().drawing).toBe(1);
      expect(compressed.byteLength).toBeGreaterThan(0);
      expect(compressed.byteLength).toBeLessThan(size / 10);
      expect((await drawing).ok).toBe(true);
      expect(workers.stats().compress.done).toBe(2);
    } finally {
      await workers.close();
      l.close();
    }
  }, 30_000);
});
