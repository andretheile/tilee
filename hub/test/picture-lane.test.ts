// The lane in which pictures are drawn, each by a process of its own. With a stand-in for the
// drawing process (picture-child-stand-in.ts), started as the real one is: one picture at a time,
// at most 8 waiting whatever else the hub does, at most 2 of an account, the accounts taking turns;
// a process ended for good at its time and its memory, with an empty environment and its limits; a
// hub whose drawing process cannot start refuses pictures and says so once. And the static rule
// that the hub's own process never loads the decoder.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CHILD_CPU_SECONDS, CHILD_DATA_KB, LANE_PER_ACCOUNT, LANE_WAITING, LaneBusyError, PictureLane } from '../src/picture-lane.ts';
import { HubWorkers, TASK_KINDS } from '../src/workers.ts';
import type { PictureOutcome } from '../src/picture-rules.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const STAND_IN = new URL('./picture-child-stand-in.ts', import.meta.url);
const SRC = path.join(import.meta.dirname, '..', 'src');

async function lane(options: { timeoutMs?: number; memoryBytes?: number; childUrl?: URL } = {}) {
  const log: string[] = [];
  const made = new PictureLane({ log: (line) => log.push(line), childUrl: options.childUrl ?? STAND_IN, timeoutMs: options.timeoutMs, memoryBytes: options.memoryBytes });
  const dir = await tempDir('lane-');
  let n = 0;
  const draw = (user: string, say: string) => {
    const input = path.join(dir, `in-${++n}`);
    fs.writeFileSync(input, say);
    return made.draw(idFor(user), { input, output: path.join(dir, `out-${n}`), maxBytes: 20 * 1024 * 1024 });
  };
  return { lane: made, log, draw };
}

describe('the picture lane', () => {
  it('draws one at a time; 8 wait at most, whatever else is idle; 2 of an account at most; the accounts take turns', async () => {
    const { lane: l, draw } = await lane();
    const done: string[] = [];
    const track = (label: string, p: Promise<PictureOutcome>) => p.then((o) => (done.push(label), o));
    const first = track('a1', draw('ann', 'sleep 300'));
    // ann's second waits; her third is refused: two of an account in the lane.
    const a2 = track('a2', draw('ann', 'sleep 50'));
    await expect(draw('ann', 'sleep 50')).rejects.toMatchObject({ reason: 'account' });
    const b1 = track('b1', draw('bob', 'sleep 50'));
    const b2 = track('b2', draw('bob', 'sleep 50'));
    const c1 = track('c1', draw('cyd', 'sleep 50'));
    expect(l.stats()).toMatchObject({ waiting: 4, drawing: 1 });
    // Four more accounts fill the 8 places; a ninth waiting is refused, with no other work anywhere.
    const more = ['dan', 'eve', 'fay', 'gus'].map((u) => track(u, draw(u, 'sleep 10')));
    expect(l.stats().waiting).toBe(LANE_WAITING);
    const refused = await draw('hal', 'sleep 10').catch((error: unknown) => error);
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

  it('a picture beyond its time is ended for good, and the next one is drawn at once', async () => {
    // 2 seconds: room for a process's start on a busy machine, which the next picture needs too.
    const { lane: l, draw, log } = await lane({ timeoutMs: 2000 });
    const started = Date.now();
    const slow = draw('ann', 'spin');
    const next = draw('bob', 'sleep 10');
    expect(await slow).toEqual({ ok: false, refusal: 'time' });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(await next).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(8000);
    expect(l.stats()).toMatchObject({ timedOut: 1, done: 1, drawing: 0 });
    expect(log.some((line) => line.startsWith('pictures.ended time'))).toBe(true);
  }, 30_000);

  it.runIf(process.platform === 'linux')('on Linux: an empty environment, no core file, processor time and data limited, and its resident memory ended at the bound', async () => {
    const { lane: l, draw } = await lane({ memoryBytes: 150 * 1024 * 1024 });
    const env = (await draw('ann', 'env')) as unknown as { env: string[]; limits: string };
    expect(env.env.filter((name) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(name))).toEqual([]);
    const limit = (name: string) => new RegExp(`^${name}\\s+(\\S+)\\s+(\\S+)`, 'm').exec(env.limits)?.slice(1, 3);
    expect(limit('Max core file size')).toEqual(['0', '0']);
    expect(limit('Max cpu time')).toEqual([String(CHILD_CPU_SECONDS), String(CHILD_CPU_SECONDS)]);
    expect(limit('Max data size')).toEqual([String(CHILD_DATA_KB * 1024), String(CHILD_DATA_KB * 1024)]);
    expect(await draw('ann', 'grow 400')).toEqual({ ok: false, refusal: 'memory' });
    expect(l.stats().memory).toBe(1);
  }, 60_000);

  it('a drawing process that cannot start: pictures are refused as unavailable, said once in the log', async () => {
    const copy = path.join(await tempDir('lane-fail-'), 'FAIL_CHECK-child.ts');
    fs.copyFileSync(new URL(STAND_IN), copy);
    const { lane: l, draw, log } = await lane({ childUrl: new URL(`file://${copy}`) });
    expect(await l.check()).toBe(false);
    expect(await draw('ann', 'sleep 1')).toEqual({ ok: false, refusal: 'unavailable' });
    expect(await draw('bob', 'sleep 1')).toEqual({ ok: false, refusal: 'unavailable' });
    expect(log.filter((line) => line.startsWith('pictures.unavailable'))).toHaveLength(1);
    expect(l.stats()).toMatchObject({ available: false, decoder: null });
    const { lane: good, log: goodLog } = await lane();
    expect(await good.check()).toBe(true);
    expect(goodLog).toEqual(['pictures.ready sharp=stand-in vips=none']);
  }, 30_000);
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
      const drawing = draw('ann', 'sleep 5000');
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
      await l.close();
    }
  }, 30_000);
});

describe('the hub\'s own process never loads the decoder', () => {
  it('only pictures.ts imports sharp, and only picture-child.ts imports pictures.ts', () => {
    const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
    const importing = (what: RegExp) => files.filter((f) => what.test(fs.readFileSync(path.join(SRC, f), 'utf8'))).sort();
    expect(importing(/from ['"]sharp['"]|import\(['"]sharp['"]\)/)).toEqual(['picture-child.ts', 'pictures.ts']);
    expect(importing(/from ['"]\.\/pictures\.ts['"]|import\(['"]\.\/pictures\.ts['"]\)/)).toEqual(['picture-child.ts']);
  });
});
