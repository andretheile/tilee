// The table across result files: a result recorded in the local trial (the stand-in agent, which
// passes nothing, written before tasks had levels: they come from the task files) and two made-up
// files of one label, which count together.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readResult, renderTable, resultsDocument, summarize } from '../lib/table.mjs';
import { loadTasks } from '../lib/tasks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RECORDED = path.join(HERE, 'examples', 'stand-in-codex.json');
const LEVELS = Object.fromEntries(loadTasks(path.join(HERE, '..', 'tasks')).map((t) => [t.id, t.level]));

const run = (task, job, passed, ms, extra = {}) => ({ task, job, rep: 1, passed, failed: passed ? null : 'x: y', ms, run: { status: 'done', error: null, agent: 'claude', model: 'claude-fake', activity: 4 }, answer: '', checks: [], ...extra });
const madeUp = (results) => ({ format: 1, label: 'claude fake', date: '2026-12-12', agent: 'claude', results });

describe('the table', () => {
  it('reads the recorded trial: nothing passed, every task failed once, the median of nine runs', () => {
    const [row] = summarize([readResult(RECORDED)], LEVELS);
    assert.deepEqual(row.builder, { passed: 0, all: 3, offered: 0, looked: 0, levels: [{ level: 1, passed: 0, all: 3 }] });
    assert.deepEqual(row.assistant, { passed: 0, all: 6, levels: [{ level: 1, passed: 0, all: 6 }] });
    assert.equal(row.medianMs, 1007);
    assert.equal(row.medianFirstWordsMs, null);
    assert.equal(row.failed.length, 9);
  });

  it('counts the files of one label together, leaves setup failures out of the shares, shares by level, and renders Markdown', () => {
    const rows = summarize(
      [
        readResult(RECORDED),
        madeUp([
          run('countdown-build', 'builder', true, 60_000, { level: 1, firstWordsMs: 4000, look: { ok: true, faults: [{ kind: 'cut' }] }, run: { status: 'done', model: 'claude-fake', looks: 2 }, offered: ['st_countdown'], firstAnswer: 'I found a ready-made "Countdown" tile.' }),
          run('shopping-delete', 'assistant', true, 20_000, { level: 1, firstWordsMs: 3000 }),
          run('todo-nothing', 'assistant', false, 10_000, { level: 1, firstWordsMs: 2000 }),
          run('milk-only', 'assistant', true, 15_000, { level: 2 }),
          run('opening-hours', 'assistant', true, 18_000, { level: 2, needs: ['search'] }),
        ]),
        madeUp([
          run('countdown-build', 'builder', false, 90_000, { level: 1, look: { ok: true, faults: [] } }),
          run('routine-birthdays', 'assistant', false, 12_000, { level: 3, firstWordsMs: 5000 }),
          { task: 'shopping-add', job: 'assistant', level: 1, rep: 1, passed: false, failed: 'setup: 409 workspace_offline', notRun: 'setup', ms: null, run: null, answer: '', checks: [] },
        ]),
      ],
      LEVELS,
    );
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1].assistant, { passed: 2, all: 4, levels: [{ level: 1, passed: 1, all: 2 }, { level: 2, passed: 1, all: 1 }, { level: 3, passed: 0, all: 1 }] });
    assert.deepEqual(rows[1].builder, { passed: 1, all: 2, offered: 1, looked: 1, levels: [{ level: 1, passed: 1, all: 2 }] });
    assert.deepEqual(rows[1].search, { passed: 1, all: 1 });
    assert.equal(rows[1].medianMs, 18_000);
    assert.equal(rows[1].medianFirstWordsMs, 3500);
    assert.equal(
      renderTable(rows),
      [
        '| Label | Agent, model | Builder | Faults | Assistant | Web search | Median time | First words | Failed tasks |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
        '| stand-in codex | codex | 0/3 (0 %); L1 0/3 | – | 0/6 (0 %); L1 0/6 | – | 1.0 s | – | birthday-shopping, birthdays-next-week, countdown-build, countdown-change, einkauf-loeschen-de, packing-list-build, shopping-add, shopping-delete, todo-nothing |',
        '| claude fake | claude: claude-fake | 1/2 (50 %); L1 1/2, 1× gallery first, 1× looked | 0.5 a tile, 1/2 without | 2/4 (50 %); L1 1/2, L2 1/1, L3 0/1 | 1/1 (100 %) | 18 s | 3.5 s | countdown-build, routine-birthdays, todo-nothing; 1 not run |',
        '',
      ].join('\n'),
    );
    assert.match(resultsDocument(rows, ['a/2026-12-12-x.json']), /^# Results\n\nMade by `node eval\/bench.mjs table` from `2026-12-12-x.json`\./);
  });

  it('refuses a file that is not a result', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-eval-'));
    try {
      fs.writeFileSync(path.join(dir, 'other.json'), '{"format": 2}');
      assert.throws(() => readResult(path.join(dir, 'other.json')), /other\.json: not a result file of format 1/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is printed and written by the command', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-eval-'));
    try {
      const out = path.join(dir, 'RESULTS.md');
      const printed = execFileSync(process.execPath, [path.join(HERE, '..', 'bench.mjs'), 'table', RECORDED, '--out', out], { encoding: 'utf8' });
      assert.match(printed, /\| stand-in codex \| codex \| 0\/3 \(0 %\); L1 0\/3 \|/);
      assert.match(fs.readFileSync(out, 'utf8'), /from `stand-in-codex.json`/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the command', () => {
  it('refuses to run without the word that the account is a test account, before it signs in', () => {
    const bench = path.join(HERE, '..', 'bench.mjs');
    let failure;
    try {
      execFileSync(process.execPath, [bench, 'run', '--label', 'x'], { encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, TILEE_EVAL_HUB: 'http://127.0.0.1:9' } });
    } catch (error) {
      failure = error;
    }
    assert.equal(failure?.status, 2);
    assert.match(failure.stderr, /it runs only on an account made for it: say which with --test-account/);
  });
});
