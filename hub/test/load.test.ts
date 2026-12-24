// `hub admin load` prints what tells whether a limit is near, from the running hub, which writes it
// to DATA_DIR/load.json; the hub's log has the same line every hour and after a minute with a pause
// over 200 ms; nothing in either names an account.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { LOAD_FILE, LoadMonitor, loadLine, LoopWatch, printLoad } from '../src/load.ts';
import { removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

describe("the main loop's delay", () => {
  it('is kept minute by minute for 10 minutes: the median, the 99th of 100 and the longest', () => {
    const minutes: number[] = [];
    const watch = new LoopWatch((max) => minutes.push(max));
    const t0 = 1_000_000;
    // Minute 1: 990 quiet samples and ten of 120 ms; minute 2: one pause of 900 ms.
    for (let i = 0; i < 990; i++) watch.record(0.5, t0 + i);
    for (let i = 0; i < 10; i++) watch.record(120, t0 + 1000 + i);
    watch.record(900, t0 + 60_000);
    expect(minutes).toHaveLength(1);
    expect(minutes[0]).toBeCloseTo(120, 0);
    const delay = watch.delay();
    expect(delay.minutes).toBe(2);
    expect(delay.median).toBeCloseTo(0.5, 1);
    expect(delay.p99).toBeGreaterThanOrEqual(119);
    expect(delay.max).toBeGreaterThanOrEqual(899);
    // Ten minutes later the first ones are gone.
    for (let m = 2; m <= 11; m++) watch.record(1, t0 + m * 60_000);
    expect(watch.delay()).toMatchObject({ minutes: 10 });
    expect(watch.delay().max).toBeLessThan(2);
  });

  it('a minute with a pause over 200 ms is written to the log', async () => {
    world = await createWorld({ routineTickMs: 0 });
    const t0 = 5_000_000;
    world.hub.context.load.watch.record(250, t0);
    world.hub.context.load.watch.record(1, t0 + 60_001);
    expect(world.log.filter((line) => line.startsWith('load.slow '))).toHaveLength(1);
    world.hub.context.load.watch.record(150, t0 + 60_002);
    world.hub.context.load.watch.record(1, t0 + 120_003);
    expect(world.log.filter((line) => line.startsWith('load.slow '))).toHaveLength(1);
  });
});

describe('hub admin load', () => {
  it('prints what the running hub wrote, with nothing that names an account', async () => {
    world = await createWorld({ routineTickMs: 0 });
    // Accounts whose names and handles would stand out anywhere they were printed.
    world.addUser('zebrafinch', 'Quillon Marchetti');
    world.addUser('okapiherd', 'Wenceslas Ouvrard');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'zebrafinch', body: REPORT })).status).toBe(200);
    await world.runner('zebrafinch');
    await world.shell('okapiherd');
    await world.shell('zebrafinch');
    world.hub.context.load.watch.record(3);
    await world.hub.context.load.write();
    const file = path.join(world.dataDir, LOAD_FILE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const out: string[] = [];
    const err: string[] = [];
    const code = runAdmin(['load'], world.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
    expect(code, err.join('\n')).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/Main loop\s+delay median [\d.]+ ms, 99th of 100 [\d.]+ ms, longest [\d.]+ ms/);
    expect(text).toMatch(/Open streams\s+2 of boards/);
    expect(text).toMatch(/Runners\s+1 connected/);
    expect(text).toMatch(/Triggers\s+0 waiting/);
    expect(text).toMatch(/Index\s+not set up/);
    expect(text).toMatch(/Mail\s+not set up/);
    for (const kind of ['judge', 'events', 'snapshot', 'snapshot-load', 'history', 'compress']) expect(text).toMatch(new RegExp(`\\n\\s+${kind}\\s+\\d+ / \\d+`));
    const line = loadLine(world.hub.context.load.report(), 'hour');
    expect(line).toMatch(/^load\.hour loop_ms=[\d.]+\/[\d.]+\/[\d.]+ /);
    for (const shown of [text, line, fs.readFileSync(file, 'utf8')]) {
      for (const name of ['zebrafinch', 'okapiherd', 'Quillon', 'Marchetti', 'Wenceslas', 'Ouvrard']) expect(shown).not.toContain(name);
    }
  });

  it('says so when the hub has not written it, or not for a while (exit code 1)', async () => {
    const dir = await tempDir('hub-load-');
    const out: string[] = [];
    expect(printLoad(dir, (l) => out.push(l))).toBe(1);
    expect(out.join('\n')).toMatch(/has not written its load/);
    world = await createWorld({ routineTickMs: 0 });
    await world.hub.context.load.write();
    const lines: string[] = [];
    expect(printLoad(world.dataDir, (l) => lines.push(l), Date.now() + 60_000)).toBe(1);
    expect(lines[0]).toMatch(/is 6\d seconds old: the hub is not running, or its main loop has been held/);
  });

  it('the hub writes it every 10 seconds while it runs, and its first at once', async () => {
    world = await createWorld({ routineTickMs: 0, config: { port: 0, widgetPort: 0 } });
    await world.hub.start();
    const file = path.join(world.dataDir, LOAD_FILE);
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ workers: 2, runners: 0 });
  });

  it('a data folder that is not there yet is made for the first report, with nothing in the log', async () => {
    world = await createWorld({ routineTickMs: 0 });
    const hub = world.hub;
    const file = path.join(await tempDir('hub-load-fresh-'), 'not-yet', LOAD_FILE);
    const log: string[] = [];
    const monitor = new LoadMonitor({ file, log: (line) => log.push(line), counts: () => hub.context.load.report() });
    await monitor.write();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ workers: 2, runners: 0 });
    expect(log).toEqual([]);
  });
});
