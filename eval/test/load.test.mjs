// The load benchmark, small: 20 accounts, 3 runners, 3 pages, two seconds a stage, through every
// stage but `sleep` (which waits for the hub's own minutes: a runner connected for two, a page
// closed for one). It needs the built hub (pnpm build). The command ends with 0, its result has
// every field, its table is written, nothing of it is left in the temporary folder, and every hub
// it started has ended.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOAD = path.join(HERE, '..', 'load.mjs');
const run = promisify(execFile);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const number = (value, what) => assert.equal(typeof value, 'number', `${what} is a number`);

describe('the load benchmark', () => {
  it('runs its own small hub through the stages, records every field, and leaves nothing behind', { timeout: 120_000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-'));
    const scratch = path.join(tmp, 't');
    const out = path.join(tmp, 'results');
    fs.mkdirSync(scratch);
    try {
      const stages = ['start', 'idle', 'connected', 'active', 'ramp'].flatMap((s) => ['--stage', s]);
      const { stdout } = await run(process.execPath, [LOAD, 'run', '--accounts', '20', '--runners', '3', '--pages', '3', '--seconds', '2', '--ramp-ceiling', '4', '--rate', '1', ...stages, '--label', 'test', '--out', out], {
        env: { ...process.env, TMPDIR: scratch },
        timeout: 100_000,
      });

      const started = [...stdout.matchAll(/hub started, process (\d+)/g)].map((m) => Number(m[1]));
      const ended = [...stdout.matchAll(/hub ended, process (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(started.length >= 3, 'the hub was started for the seeding and the stages');
      assert.deepEqual([...ended].sort(), [...started].sort(), 'every hub started was ended');
      for (const pid of started) assert.equal(alive(pid), false, `process ${pid} is gone`);
      assert.deepEqual(fs.readdirSync(scratch), [], 'nothing is left in the temporary folder');

      const [file] = fs.readdirSync(out);
      assert.match(file, /^\d{4}-\d{2}-\d{2}-test\.json$/);
      const result = JSON.parse(fs.readFileSync(path.join(out, file), 'utf8'));
      assert.equal(result.format, 1);
      assert.equal(result.label, 'test');
      assert.match(result.commit.sha, /^[0-9a-f]{40}$/);
      for (const field of ['cpu', 'os', 'node']) assert.equal(typeof result.machine[field], 'string');
      number(result.machine.cores, 'cores');
      number(result.machine.memoryBytes, 'memory');
      assert.deepEqual(result.options, { accounts: 20, runners: 3, pages: 3, seconds: 2, tiles: 4, rate: 1, runMs: 12000, rampCeiling: 4, stages: ['start', 'idle', 'connected', 'active', 'ramp'] });
      for (const field of ['storeMs', 'throughHubMs', 'shareMs', 'dataFolderBytes', 'hubSqliteBytes']) number(result.seeding[field], `seeding.${field}`);
      assert.equal(result.start.accounts.ms.length, 3);
      assert.equal(result.start.small.ms.length, 3);
      assert.deepEqual(
        result.stages.map((s) => s.name),
        ['idle', 'connected', 'active', 'ramp ×2', 'ramp ×4'],
      );
      for (const stage of result.stages) {
        for (const field of ['median', 'p99', 'max']) number(stage.loop[field], `${stage.name} loop.${field}`);
        for (const field of ['rssStart', 'rssEnd', 'rssMax']) number(stage.memory[field], `${stage.name} memory.${field}`);
        number(stage.cpu, `${stage.name} cpu`);
        number(stage.hubReport.loop.p99, `${stage.name} hubReport.loop.p99`);
        assert.ok(stage.hubReport.tasks && stage.hubReport.streams, `${stage.name} has the hub's tasks and streams`);
        for (const field of ['count', 'failed', 'refused']) number(stage.totals[field], `${stage.name} totals.${field}`);
        number(stage.sizes.hubSqlite, `${stage.name} sizes.hubSqlite`);
        number(stage.sizes.dataFolder, `${stage.name} sizes.dataFolder`);
        number(stage.benchmarkLoop.p99, `${stage.name} benchmarkLoop.p99`);
      }
      const connected = result.stages[1];
      assert.equal(connected.runnersConnected, 3);
      assert.equal(connected.pagesLoaded, 3);
      for (const kind of ['page.sign-in', 'page.board', 'page.notices', 'page.tile-doc', 'page.data-get', 'runner.snapshot', 'runner.stream-open']) {
        const k = connected.requests[kind];
        assert.ok(k && k.count > 0, `the connected stage has ${kind}`);
        for (const field of ['median', 'p95', 'p99', 'max']) assert.ok(k[field] === null || typeof k[field] === 'number', `${kind}.${field}`);
        assert.equal(typeof k.failures, 'object');
      }
      assert.ok(result.ramp && 'gaveWay' in result.ramp);
      // Neither where this machine keeps a person's files nor what it is called: a user's name alone
      // can be a word of the result (a machine's user called "runner").
      const text = JSON.stringify(result);
      for (const mark of [os.homedir(), os.hostname()]) assert.equal(text.includes(mark), false, 'the result names no one and no machine');

      const md = path.join(tmp, 'LOAD.md');
      const { stdout: table } = await run(process.execPath, [LOAD, 'table', path.join(out, file), '--out', md]);
      assert.match(table, /\| test \| connected \|/);
      assert.match(fs.readFileSync(md, 'utf8'), /^# The hub under load\n/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses an address to aim at: it only ever starts a hub of its own', async () => {
    let failure;
    try {
      await run(process.execPath, [LOAD, 'run', '--hub', 'http://127.0.0.1:9']);
    } catch (error) {
      failure = error;
    }
    assert.equal(failure?.code, 2);
    assert.match(failure.stderr, /Unknown option '--hub'/);
  });
});
