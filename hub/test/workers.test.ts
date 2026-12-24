// The hub's worker threads. Their limits of waiting and of time, a
// worker that ends or throws, and the hub's answer 503 `busy` when a limit is reached, while it goes
// on answering everyone else. hub/test/main-loop.test.ts measures what they spare the main loop.

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { scanCopy } from '../src/library-check.ts';
import { BusyError, HubWorkers, TaskError, workerUrl, type HubWorkersOptions } from '../src/workers.ts';
import { idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const POOL_WORKER = new URL('./pool-worker.ts', import.meta.url);

const pools: HubWorkers[] = [];
let world: World | null = null;
afterEach(async () => {
  vi.useRealTimers();
  for (const pool of pools.splice(0)) await pool.close();
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

function pool(options: HubWorkersOptions = {}): HubWorkers {
  const made = new HubWorkers({ url: POOL_WORKER, log: () => {}, ...options });
  pools.push(made);
  return made;
}

async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a refusal');
}

describe('the pool', () => {
  it('starts a worker when a task needs one, at most HUB_WORKERS, and all of them with the hub', async () => {
    const workers = pool({ size: 2 });
    expect(workers.workers).toBe(0);
    const answers = await Promise.all([1, 2, 3, 4].map((value) => workers.run('events', { do: 'wait', ms: 50, value })));
    expect(answers.map((a) => (a as { value: number }).value)).toEqual([1, 2, 3, 4]);
    expect(workers.workers).toBeLessThanOrEqual(2);
    const started = pool({ size: 3 });
    started.start();
    expect(started.workers).toBe(3);
    expect(started.stats().events).toMatchObject({ waiting: 0, running: 0, done: 0 });
  });

  it('refuses a task beyond its kind\'s limit of waiting tasks, at once, with BusyError "waiting"', async () => {
    const workers = pool({ size: 1, limits: { judge: { waiting: 2 } } });
    const running = workers.run('judge', { do: 'wait', ms: 300 });
    await waitFor(() => (workers.stats().judge.running === 1 ? true : undefined));
    const waiting = [workers.run('judge', { do: 'echo' }), workers.run('judge', { do: 'echo' })];
    expect(workers.canTake('judge')).toBe(false);
    const refused = await refusal(workers.run('judge', { do: 'echo' }));
    expect(refused).toBeInstanceOf(BusyError);
    expect((refused as BusyError).reason).toBe('waiting');
    // Another kind has its own limit.
    const other = workers.run('events', { do: 'echo', value: 'other' });
    await Promise.all([running, ...waiting, other]);
    expect(workers.stats().judge).toMatchObject({ refused: 1, done: 3, waiting: 0, running: 0 });
  });

  it('ends a task beyond its time by ending its worker, which is replaced; the next task runs', async () => {
    const workers = pool({ size: 1, limits: { library: { timeoutMs: 200 } } });
    workers.start();
    const started = Date.now();
    const refused = await refusal(workers.run('library', { do: 'spin', ms: 20_000 }));
    expect(refused).toBeInstanceOf(BusyError);
    expect((refused as BusyError).reason).toBe('time');
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await workers.run('library', { do: 'echo', value: 'after' })).toMatchObject({ value: 'after' });
    expect(workers.workers).toBe(1);
    expect(workers.stats().library).toMatchObject({ timedOut: 1, done: 1 });
  });

  it('a worker that ends during its task fails that task alone; the others go on', async () => {
    const workers = pool({ size: 2 });
    workers.start();
    const [ended, other] = await Promise.allSettled([workers.run('snapshot', { do: 'exit' }), workers.run('snapshot', { do: 'wait', ms: 200, value: 'kept' })]);
    expect(ended.status).toBe('rejected');
    expect((ended as PromiseRejectedResult).reason).toBeInstanceOf(BusyError);
    expect(((ended as PromiseRejectedResult).reason as BusyError).reason).toBe('ended');
    expect(other).toMatchObject({ status: 'fulfilled', value: { value: 'kept' } });
    await waitFor(() => (workers.workers === 2 ? true : undefined));
    expect(await workers.run('snapshot', { do: 'echo', value: 'again' })).toMatchObject({ value: 'again' });
    expect(workers.stats().snapshot).toMatchObject({ failed: 1, done: 2 });
  });

  it('a task that throws fails with its error; its worker stays', async () => {
    const workers = pool({ size: 1 });
    workers.start();
    const thrown = await refusal(workers.run('judge', { do: 'throw' }));
    expect(thrown).toBeInstanceOf(TaskError);
    expect(thrown.name).toBe('RangeError');
    expect(await workers.run('judge', { do: 'echo', value: 1 })).toMatchObject({ value: 1 });
    expect(workers.workers).toBe(1);
  });

  it('gives a free worker to what a person waits for first: a run\'s events before a file of a tile\'s library is read', async () => {
    const workers = pool({ size: 1 });
    const order: string[] = [];
    const busy = workers.run('judge', { do: 'wait', ms: 200 });
    await waitFor(() => (workers.stats().judge.running === 1 ? true : undefined));
    const later = [
      workers.run('library', { do: 'echo' }).then(() => order.push('library')),
      workers.run('events', { do: 'echo' }).then(() => order.push('events')),
    ];
    await Promise.all([busy, ...later]);
    expect(order).toEqual(['events', 'library']);
  });

  it('refuses what waits and runs when the hub closes', async () => {
    const workers = pool({ size: 1 });
    const running = workers.run('judge', { do: 'wait', ms: 5000 });
    const waiting = workers.run('judge', { do: 'echo' });
    await waitFor(() => (workers.stats().judge.running === 1 ? true : undefined));
    const refusals = Promise.all([running, waiting].map(refusal));
    await workers.close();
    for (const error of await refusals) expect((error as BusyError).reason).toBe('closed');
    expect(((await refusal(workers.run('judge', { do: 'echo' }))) as BusyError).reason).toBe('closed');
  });

  it("the hub's own worker is found beside the sources and gives what the function gives on the main loop", async () => {
    expect(workerUrl().pathname.endsWith('/hub/src/worker.ts')).toBe(true);
    const workers = new HubWorkers({ size: 1, log: () => {} });
    pools.push(workers);
    const files = [
      { path: 'index.html', content: `<p>write to anna@example.org</p><script>const key = "${'ghp_'}abcdefghijklmnopqrstuvwxyz0123456789";</script>` },
      { path: 'widget.json', content: '{ "version": 1, "title": "T" }' },
      { path: 'example.json', content: '{ "who": "the secret garden party" }' },
    ];
    const data = { note: 'the secret garden party' };
    const inWorker = await workers.run('judge', { files, data: JSON.stringify(data) });
    expect(inWorker).toEqual(scanCopy(files, data));
    expect((inWorker as { reason: string }[]).map((p) => p.reason).sort()).toEqual(['email', 'looks_like_key', 'owner_data']);
  });
});

describe('starting workers', () => {
  /** Until no worker of the pool is left starting: their failures come from their threads, in real time. */
  async function settled(workers: HubWorkers): Promise<void> {
    const deadline = performance.now() + 10_000;
    while (workers.workers > 0) {
      if (performance.now() > deadline) throw new Error('a worker neither started nor failed');
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it("starts its workers whatever flags of Node the hub has: a worker gets those it needs, none it refuses", async () => {
    // What `process.execArgv` holds in a hub that Node 25's watch mode started (`pnpm dev`): all of its
    // options, among them several that a worker refuses (ERR_WORKER_INVALID_EXEC_ARGV); and the main
    // script's `--input-type` (`-e`), which ends a worker given it. Set here, so that this does not
    // depend on the watch mode of the Node that runs it.
    const own = process.execArgv;
    process.execArgv = [
      '--stack-trace-limit=10', '--use-largepages=off', '--secure-heap=0', '--secure-heap-min=2', '--v8-pool-size=4', '--node-snapshot',
      '--trace-event-file-pattern=node_trace.${rotation}.log', '--tls-cipher-list=HIGH', '--watch-path', 'hub/src', '--watch-preserve-output',
      '--watch-kill-signal=SIGTERM', '--input-type=module', '--disable-warning=ExperimentalWarning', '--conditions', 'development',
    ];
    const lines: string[] = [];
    try {
      const workers = pool({ size: 2, log: (line) => lines.push(line) });
      const answers = await Promise.all([1, 2, 3, 4].map(() => workers.run('events', { do: 'flags' })));
      const flags = answers.map((answer) => (answer as { value: string[] }).value);
      expect(flags).toEqual(Array(4).fill(['--disable-warning=ExperimentalWarning', '--conditions', 'development']));
      const started = pool({ size: 3, log: (line) => lines.push(line) });
      started.start();
      await Promise.all([1, 2, 3].map((value) => started.run('judge', { do: 'wait', ms: 50, value })));
      expect(started.workers).toBe(3);
    } finally {
      process.execArgv = own;
    }
    expect(lines).toEqual([]);
  });

  it('a worker that Node refuses to make: the start does not try again and again, the log says it once, and it heals by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // `new Worker` throws at once, as it threw for the flags of Node 25's watch mode: here because the
    // address is no file's. The address is changed to the worker's when the cause is to be gone.
    const url = new URL('http://localhost/pool-worker.ts');
    const lines: string[] = [];
    const workers = pool({
      size: 2,
      url,
      log: (line) => {
        lines.push(line);
        if (lines.length > 100) throw new Error('the pool logs every try');
      },
    });
    workers.start();
    expect(workers.workers).toBe(0);
    // Ten minutes with a task every second, as a hub's people ask: each is refused, "ended".
    const answers: Promise<unknown>[] = [];
    for (let second = 0; second < 600; second++) {
      answers.push(workers.run('events', { do: 'echo' }).catch((error: unknown) => error));
      vi.advanceTimersByTime(1000);
    }
    vi.advanceTimersByTime(60_000);
    const refusals = await Promise.all(answers);
    expect(refusals.every((error) => error instanceof BusyError && error.reason === 'ended')).toBe(true);
    expect(workers.stats().events).toMatchObject({ failed: 600, done: 0, waiting: 0 });
    expect(lines).toEqual(['workers.cannot-start ERR_INVALID_URL_SCHEME']);
    // An hour after its line, the cause is logged once more, with the tries since: two more at once,
    // then after 5, 10, 20 and 40 seconds, then once a minute from 2:15 to 60:15.
    for (let minute = 11; minute <= 61; minute++) vi.advanceTimersByTime(60_000);
    expect(lines).toEqual(['workers.cannot-start ERR_INVALID_URL_SCHEME', 'workers.cannot-start ERR_INVALID_URL_SCHEME (still: 65 failed starts since its last line)']);
    // The cause is gone: the next try, within a minute, starts a worker, and then the others.
    url.href = POOL_WORKER.href;
    vi.advanceTimersByTime(60_000);
    expect(workers.workers).toBe(1);
    vi.useRealTimers();
    await waitFor(() => (workers.workers === 2 && lines.length === 3 ? true : undefined));
    expect(lines[2]).toMatch(/^workers\.started again after \d+ failed starts$/);
    expect(await workers.run('events', { do: 'echo', value: 'healed' })).toMatchObject({ value: 'healed' });
  });

  it('a worker whose code fails as it loads: tried at waits that grow to a minute, logged once an hour, healed by itself', { timeout: 60_000 }, async () => {
    const dir = await tempDir('pool-');
    const file = path.join(dir, 'worker.mjs');
    const marks = path.join(dir, 'tries');
    // Each try leaves a mark, then fails to load a module of its own, as a worker given the main
    // script's `--input-type` fails.
    fs.writeFileSync(file, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(marks)}, '.');\nawait import('./missing.mjs');\n`);
    const tries = () => (fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8').length : 0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const lines: string[] = [];
    const workers = pool({ size: 2, url: pathToFileURL(file), log: (line) => lines.push(line) });
    workers.start();
    // Ten minutes with a task every second: each is refused, "ended".
    const answers: Promise<unknown>[] = [];
    for (let second = 0; second < 600; second++) {
      answers.push(workers.run('events', { do: 'echo' }).catch((error: unknown) => error));
      await settled(workers);
      vi.advanceTimersByTime(1000);
    }
    await settled(workers);
    const refusals = await Promise.all(answers);
    expect(refusals.every((error) => error instanceof BusyError && error.reason === 'ended')).toBe(true);
    // Two with the start and one more at once, then after 5, 10, 20 and 40 seconds, then once a
    // minute: at 2:15, 3:15 … 9:15. Before, every 5 seconds while tasks came, each try two lines.
    expect(tries()).toBe(3 + 4 + 8);
    expect(lines).toEqual(['workers.cannot-start ERR_MODULE_NOT_FOUND']);
    // Without tasks it goes on trying once a minute; an hour after its line the cause is logged again.
    for (let step = 0; step < 204; step++) {
      vi.advanceTimersByTime(15_000);
      await settled(workers);
    }
    expect(tries()).toBe(15 + 51);
    expect(lines).toEqual(['workers.cannot-start ERR_MODULE_NOT_FOUND', 'workers.cannot-start ERR_MODULE_NOT_FOUND (still: 65 failed starts since its last line)']);
    // The cause is gone: the next try starts a worker, and then the other.
    fs.writeFileSync(file, `import ${JSON.stringify(POOL_WORKER.href)};\n`);
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    await waitFor(() => (workers.workers === 2 && lines.length === 3 ? true : undefined));
    expect(lines[2]).toBe('workers.started again after 66 failed starts');
    expect(await workers.run('events', { do: 'echo', value: 'healed' })).toMatchObject({ value: 'healed' });
    expect(tries()).toBe(66);
  });
});

describe('the hub with its workers', () => {
  const copy = (index: string) => [
    { path: 'index.html', content: index },
    { path: 'widget.json', content: '{ "version": 1, "title": "Tally", "size": { "w": 3, "h": 2 }, "dataVersion": 1 }' },
    { path: 'example.json', content: '{ "count": 3 }' },
  ];

  it('a judgment beyond its time is answered 503 busy, its worker replaced, and the hub answers everyone meanwhile and after', async () => {
    world = await createWorld({ routineTickMs: 0, workerLimits: { judge: { timeoutMs: 1 } } });
    world.addUser('alice');
    world.addUser('bob');
    // A copy and data that take the scan longer than a millisecond (the judgment's budget allows a tenth of a second).
    const starts = Array.from({ length: 20_000 }, (_, i) => `k${i.toString(36).padStart(11, '0')}`);
    await world.hub.context.store.write(idFor('alice'), 'slow', JSON.stringify({ list: starts.map((s) => `${s}~`) }));
    const up = await world.api('PUT', '/api/workspace/offers/slow', { token: 'alice', body: { commit: 'abc1234', files: copy(starts.join('').slice(0, 240_000)), problems: [], hash: 'a'.repeat(64) } });
    expect(up.status).toBe(200);
    const judged = await world.api('GET', '/api/library/prepared/slow', { as: 'alice' });
    expect(judged.status).toBe(503);
    expect(judged.body.error.code).toBe('busy');
    expect(world.hub.context.workers.stats().judge.timedOut).toBe(1);
    expect((await world.api('GET', '/api/me', { as: 'bob' })).status).toBe(200);
    // A refusal for time is no fault of the copy: nothing is kept of it, and it can be asked again.
    expect((await world.api('GET', '/api/library/prepared/slow', { as: 'alice' })).status).toBe(503);
    expect(world.hub.context.workers.stats().judge.timedOut).toBe(2);
  });

  it('beyond the limit of waiting uploads a snapshot is answered 503 busy and nothing of it is stored; later it is taken', async () => {
    world = await createWorld({ routineTickMs: 0, config: { workers: 1 }, workerLimits: { snapshot: { waiting: 0 } } });
    world.addUser('bob');
    const workers = world.hub.context.workers;
    // The one worker is busy for a while: it checks a history of 8 MB, the most the runner may upload.
    const sha = 'a'.repeat(40);
    const commits = Array.from({ length: 200 }, (_, i) => ({ sha, message: `Commit ${i} ${'m'.repeat(3900)}`, at: '2026-11-28T10:00:00Z', author: 'Builder', widgets: ['w1'] }));
    const widgets: Record<string, unknown[]> = {};
    for (let k = 0; k < 380; k++) widgets[`w${k}`] = Array.from({ length: 50 }, (_, i) => ({ sha, message: `Change ${i} ${'n'.repeat(250)}`, at: '2026-11-28T10:00:00Z', author: 'Builder', dataVersion: 1 }));
    const preparing = workers.run('history', { upload: new TextEncoder().encode(JSON.stringify({ head: sha, commits, widgets })) });
    await waitFor(() => (workers.stats().history.running === 1 ? true : undefined));
    const upload = () => world!.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: 'abc1234', files: { 'board.json': '{ "version": 1, "title": "Bob" }' } } });
    const refused = await upload();
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('busy');
    expect((await world.api('GET', '/api/board', { as: 'bob' })).body.board.title).not.toBe('Bob');
    // The hub answers meanwhile.
    expect((await world.api('GET', '/api/me', { as: 'bob' })).status).toBe(200);
    await preparing;
    expect((await upload()).status).toBe(200);
    expect((await world.api('GET', '/api/board', { as: 'bob' })).body.board.title).toBe('Bob');
    expect(workers.stats().snapshot).toMatchObject({ refused: 1, done: 1 });
  });
});
