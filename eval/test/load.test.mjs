// The load benchmark, small, with each server that is built: 20 accounts, 3 runners, 3 pages, two seconds a
// stage, through every stage but `first` and `sleep` (which wait for the hub's own minutes: one since its start,
// a runner connected for two, a page closed for one). The command ends with 0, its result has every field, its
// table is written, nothing of it is left in the temporary folder, and every hub it started has ended.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { folderBytes } from '../load/folder.mjs';
import { SERVERS, missing } from '../load/hub-process.mjs';
import { answerIn } from '../load/most.mjs';
import { timesBetween } from '../load/stats.mjs';
import { renderComparisons } from '../load/table.mjs';
import { readNumbers } from '../load/watch.mjs';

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

const built = SERVERS.filter((server) => !missing(server));

describe('the load benchmark', () => {
  it('has a server to run', () => assert.notDeepEqual(built, [], 'build one of the servers first (eval/README.md, "Running it")'));

  for (const server of built) it(`runs its own small hub (${server}) through the stages, records every field, and leaves nothing behind`, { timeout: 180_000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-'));
    const scratch = path.join(tmp, 't');
    const out = path.join(tmp, 'results');
    fs.mkdirSync(scratch);
    try {
      const stages = ['start', 'idle', 'connected', 'active', 'ramp', 'most'].flatMap((s) => ['--stage', s]);
      const { stdout } = await run(process.execPath, [LOAD, 'run', '--server', server, '--accounts', '20', '--runners', '3', '--pages', '3', '--seconds', '2', '--ramp-ceiling', '4', '--rate', '1', ...stages, '--label', 'test', '--out', out], {
        env: { ...process.env, TMPDIR: scratch },
        timeout: 160_000,
      });

      const started = [...stdout.matchAll(/hub started, process (\d+)/g)].map((m) => Number(m[1]));
      const ended = [...stdout.matchAll(/hub ended, process (\d+)/g)].map((m) => Number(m[1]));
      assert.equal(started.length, 6, 'the hub was started three times with few accounts and three times with all');
      assert.deepEqual([...ended].sort(), [...started].sort(), 'every hub started was ended');
      for (const pid of started) assert.equal(alive(pid), false, `process ${pid} is gone`);
      assert.deepEqual(fs.readdirSync(scratch), [], 'nothing is left in the temporary folder');

      const [file] = fs.readdirSync(out);
      assert.match(file, /^\d{4}-\d{2}-\d{2}-test\.json$/);
      const result = JSON.parse(fs.readFileSync(path.join(out, file), 'utf8'));
      assert.equal(result.format, 2);
      assert.equal(result.server, server);
      assert.equal(result.label, 'test');
      assert.match(result.commit.sha, /^[0-9a-f]{40}$/);
      for (const field of ['cpu', 'os', 'node']) assert.equal(typeof result.machine[field], 'string');
      number(result.machine.cores, 'cores');
      number(result.machine.memoryBytes, 'memory');
      assert.deepEqual(result.options, { accounts: 20, runners: 3, pages: 3, seconds: 2, tiles: 4, rate: 1, runMs: 12000, rampCeiling: 4, stages: ['start', 'idle', 'connected', 'active', 'ramp', 'most'] });
      for (const field of ['peopleMs', 'boardsMs', 'dataFolderBytes', 'hubSqliteBytes']) number(result.seeding[field], `seeding.${field}`);
      assert.equal(result.start.accounts.ms.length, 3);
      assert.equal(result.start.small.ms.length, 3);
      // The ramp ends early when a request fails.
      const names = result.stages.map((s) => s.name).filter((name) => name !== 'ramp ×4');
      assert.deepEqual(names, ['idle', 'connected', 'active', 'ramp ×2', 'most board-reads', 'most tile-reads', 'most tile-writes']);
      for (const stage of result.stages) {
        for (const field of ['median', 'p99', 'max']) number(stage.wait[field], `${stage.name} wait.${field}`);
        if (process.platform === 'linux') {
          for (const field of ['rssStart', 'rssEnd', 'rssMax']) number(stage.memory[field], `${stage.name} memory.${field}`);
          number(stage.cpu, `${stage.name} cpu`);
        }
        number(stage.peaks.pages, `${stage.name} peaks.pages`);
        for (const field of ['count', 'failed', 'refused']) number(stage.totals[field], `${stage.name} totals.${field}`);
        number(stage.sizes.hubSqlite, `${stage.name} sizes.hubSqlite`);
        number(stage.sizes.dataFolder, `${stage.name} sizes.dataFolder`);
        number(stage.benchmarkLoop.p99, `${stage.name} benchmarkLoop.p99`);
      }
      const connected = result.stages[1];
      assert.equal(connected.runnersConnected, 3);
      assert.equal(connected.pagesLoaded, 3);
      for (const kind of ['page.sign-in', 'page.board', 'page.notices', 'page.data-get', 'runner.snapshot', 'runner.stream-open']) {
        const k = connected.requests[kind];
        assert.ok(k && k.count > 0, `the connected stage has ${kind}`);
        for (const field of ['median', 'p95', 'p99', 'max']) assert.ok(k[field] === null || typeof k[field] === 'number', `${kind}.${field}`);
        assert.equal(typeof k.failures, 'object');
      }
      assert.equal(result.stages.at(-1).totals.failed, 0, 'every write of the stage `most` was taken');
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

  it('reads what a hub counted between two answers for Prometheus', () => {
    const answer = (...counts) => readNumbers(['# TYPE waits_ms histogram', ...['1', '5', '+Inf'].flatMap((le, i) => ['a', 'b'].map((of) => `waits_ms_bucket{storage="${of}",le="${le}"} ${counts[i]}`)), 'streams_open{bus="board"} 7'].join('\n'));
    const [before, after] = [answer(10, 10, 10), answer(60, 109, 110)];
    assert.equal(after['streams_open{bus="board"}'], 7);
    assert.deepEqual(timesBetween(before, after, 'waits_ms'), { count: 200, median: 1, p99: 5 });
    assert.equal(timesBetween(before, before, 'waits_ms'), null, 'nothing was counted');
    assert.equal(timesBetween(before, after, 'others_ms'), null, 'the hub has no such number');
  });

  it('puts the old and the new server side by side, when both ran alike', () => {
    const ran = (server, ms, rss, options = {}) => ({
      server,
      label: `${server} server`,
      machine: { cpu: 'a processor', cores: 4 },
      options: { accounts: 1000, stages: ['start', 'idle'], ...options },
      start: { accounts: { ms: [ms, ms, ms] } },
      stages: [
        { name: 'idle', cpu: 0.01, seconds: 60, memory: { rssEnd: rss, rssMax: rss }, totals: { count: 0, failed: 0 }, requests: {} },
        ...(server === 'new' ? [{ name: 'active', cpu: 0.02, seconds: 60, memory: null, totals: { count: 0, failed: 0 }, requests: {} }] : []),
      ],
    });
    const table = renderComparisons([ran('old', 2600, 211e6), ran('new', 12, 19e6)]);
    assert.match(table, /^### old server, new server$/m);
    assert.match(table, /^\| Start with all accounts, to the first answer \| 2,600 ms \| 12 ms \|$/m);
    assert.match(table, /^\| Memory with nobody there \| 211 MB \| 19 MB \|$/m);
    assert.equal(table.includes('Processor'), false, 'what only one of them has is left out');
    assert.equal(renderComparisons([ran('old', 2600, 211e6), ran('new', 12, 19e6, { accounts: 5000 })]), '', 'with other accounts there is nothing to compare');
    assert.equal(renderComparisons([ran('old', 2600, 211e6), ran('new', 12, 19e6, { stages: ['start'] })]), '', 'nor after other stages, as each adds to the one before');
  });

  it('counts a folder with all that is in it, and a file with two names once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-folder-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'one'), 'x'.repeat(100));
      fs.writeFileSync(path.join(dir, 'a', 'b', 'two'), 'x'.repeat(20));
      fs.linkSync(path.join(dir, 'one'), path.join(dir, 'a', 'one-again'));
      assert.equal(await folderBytes(dir), 120);
      assert.equal(await folderBytes(path.join(dir, 'nothing')), 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('knows where an answer ends', () => {
    const head = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n';
    const whole = Buffer.from(`${head}Content-Length: 2\r\n\r\n{}`);
    assert.deepEqual(answerIn(Buffer.concat([whole, whole])), { status: 200, end: whole.length });
    assert.equal(answerIn(whole.subarray(0, -1)), null);
    assert.equal(answerIn(whole.subarray(0, 20)), null);
    const pieces = Buffer.from(`${head}Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n`);
    assert.deepEqual(answerIn(pieces), { status: 200, end: pieces.length });
    assert.equal(answerIn(pieces.subarray(0, -2)), null);
  });
});
