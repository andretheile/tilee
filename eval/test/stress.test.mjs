// The stress scenarios, tiny, with each server that is built: two cheap scenarios with 20 accounts, 3 runners,
// 3 pages and a few seconds. Only the shape is asserted: the command ends with 0
// or 1, every scenario has its verdicts with every field, the result file and the table are
// written, nothing is left in the temporary folder, and every hub it started has ended. Whether a
// verdict holds is not asserted: a bound in time fails by chance on a busy machine.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SERVERS, missing } from '../load/hub-process.mjs';
import { againstBaseline, fitLine } from '../stress/verdicts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STRESS = path.join(HERE, '..', 'stress.mjs');
const run = promisify(execFile);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the stress scenarios', () => {
  for (const server of SERVERS.filter((server) => !missing(server))) it(`run tiny in hubs of their own (${server}), record every verdict with its fields, and leave nothing behind`, { timeout: 120_000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-'));
    const scratch = path.join(tmp, 't');
    const out = path.join(tmp, 'results');
    fs.mkdirSync(scratch);
    try {
      const args = [STRESS, 'run', '--server', server, '--scenario', 'signins', '--scenario', 'streams', '--accounts', '20', '--runners', '3', '--pages', '3', '--seconds', '3', '--run-seconds', '1', '--label', 'test', '--out', out];
      let stdout;
      let code = 0;
      try {
        ({ stdout } = await run(process.execPath, args, { env: { ...process.env, TMPDIR: scratch }, timeout: 100_000 }));
      } catch (error) {
        ({ stdout, code } = error);
      }
      assert.ok(code === 0 || code === 1, `the command ends with 0 or 1, not ${code}`);

      const started = [...stdout.matchAll(/hub started, process (\d+)/g)].map((m) => Number(m[1]));
      const ended = [...stdout.matchAll(/hub ended(?: by \w+)?, process (\d+)/g)].map((m) => Number(m[1]));
      assert.equal(started.length, 2, 'a hub for each scenario');
      assert.deepEqual([...ended].sort(), [...started].sort(), 'every hub started was ended');
      for (const pid of started) assert.equal(alive(pid), false, `process ${pid} is gone`);
      assert.deepEqual(fs.readdirSync(scratch), [], 'nothing is left in the temporary folder');

      const [file] = fs.readdirSync(out);
      assert.match(file, /^\d{4}-\d{2}-\d{2}-test\.json$/);
      const result = JSON.parse(fs.readFileSync(path.join(out, file), 'utf8'));
      assert.equal(result.format, 2);
      assert.equal(result.server, server);
      assert.match(result.commit.sha, /^[0-9a-f]{40}$/);
      assert.equal(result.options.accounts, 20);
      assert.deepEqual(result.scenarios.map((s) => s.name), ['signins', 'streams']);
      for (const scenario of result.scenarios) {
        assert.equal(typeof scenario.passed, 'boolean');
        assert.equal(scenario.error, null, `${scenario.name} ran to its end`);
        assert.ok(scenario.verdicts.length > 0, `${scenario.name} has verdicts`);
        for (const v of scenario.verdicts) {
          assert.equal(typeof v.what, 'string');
          assert.equal(typeof v.ok, 'boolean');
          assert.ok('measured' in v && 'bound' in v, `${v.what}: measured and bound`);
        }
        assert.ok(scenario.stages.length > 0 && scenario.stages.every((s) => 'wait' in s && s.requests), `${scenario.name} has its stages' numbers`);
      }
      assert.equal(code, result.scenarios.every((s) => s.passed) ? 0 : 1, 'the exit code says whether every scenario passed');
      const text = JSON.stringify(result);
      for (const mark of [os.homedir(), os.hostname()]) assert.equal(text.includes(mark), false, 'the result names no one and no machine');

      const md = path.join(tmp, 'STRESS.md');
      const { stdout: table } = await run(process.execPath, [STRESS, 'table', path.join(out, file), '--out', md]);
      assert.match(table, /\| test \| signins \|/);
      assert.match(fs.readFileSync(md, 'utf8'), /^# The hub under stress\n/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses an address to aim at and an unknown scenario', async () => {
    for (const args of [['run', '--hub', 'http://127.0.0.1:9'], ['run', '--scenario', 'nothing']]) {
      let failure;
      try {
        await run(process.execPath, [STRESS, ...args]);
      } catch (error) {
        failure = error;
      }
      assert.equal(failure?.code, 2, args.join(' '));
    }
  });

  it('fits a line through samples', () => {
    const line = fitLine([[0, 10], [1, 12], [2, 14], [3, 16]]);
    assert.equal(line.slope, 2);
    assert.equal(line.intercept, 10);
    assert.equal(fitLine([[1, 5]]), null);
    assert.equal(fitLine([[1, 5], [1, 6]]), null);
  });

  it('compares a stage with its baseline by a factor and a floor', () => {
    const kind = (p99, count = 100) => ({ count, failed: 0, p99 });
    const compared = againstBaseline({ a: kind(10), b: kind(100), c: kind(10, 3) }, { a: kind(55), b: kind(301), c: kind(500, 3) }, { factor: 3, floorMs: 50 });
    assert.deepEqual(
      compared.map((c) => [c.kind, c.ok, c.bound]),
      [
        ['a', true, 60],
        ['b', false, 300],
      ],
    );
  });
});
