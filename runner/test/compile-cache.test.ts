// Node's compile cache of a CLI's own process lies in the CLI user's home, never in the kind's
// temporary folder that the CLI shares with its command user, and a command never gets it, as far as
// it can be tried on one machine: the exec service's handler with a home of the test, starting the
// Node that runs the test (fixtures/compile-cache-harness.py). That the real GitHub Copilot CLI keeps
// its cache there in the image is in copilot-container.test.ts.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXEC_SCRIPT } from '../src/exec.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterAll(() => cleanupTmp());

type Step = { step: string; printed: string; heard: unknown[]; [key: string]: unknown };

function harness(): Map<string, Step> {
  const dir = tmpDir('compile-cache-');
  const r = spawnSync('python3', ['-I', '-B', path.join(RUNNER_DIR, 'test', 'fixtures', 'compile-cache-harness.py'), path.dirname(EXEC_SCRIPT), dir, process.execPath], { encoding: 'utf8', timeout: 60_000 });
  expect(r.stderr).toBe('');
  return new Map(r.stdout.trim().split('\n').map((line) => {
    const step = JSON.parse(line) as Step;
    return [step.step, step];
  }));
}

describe('a CLI\'s compile cache of Node is its own', () => {
  let steps = new Map<string, Step>();
  beforeAll(() => {
    steps = harness();
  }, 60_000);
  const printed = (name: string) => JSON.parse(steps.get(name)!.printed) as Record<string, unknown>;

  it('a program a CLI user\'s service starts keeps it in ~/.cache/node-compile-cache (0700), not in the shared TMPDIR, whatever the request named', () => {
    const cli = steps.get('cli')!;
    expect(cli.heard).toEqual([{ pid: expect.any(Number) }, { exit: 0 }]);
    const cache = path.join(cli.home as string, '.cache', 'node-compile-cache');
    const seen = printed('cli');
    expect(seen.cache).toBe(cache);
    expect(seen.disabled).toBeNull();
    expect(path.dirname(seen.directory as string)).toBe(cache);
    expect(cli.shared).toEqual([]);
    expect(cli.cache_mode).toBe('0o700');
    expect((cli.cache as string[]).length).toBeGreaterThan(0);
  });

  it('where that folder cannot be had (a ~/.cache that is a link), the cache is off and nothing is written anywhere', () => {
    const linked = steps.get('linked')!;
    expect(linked.heard).toEqual([{ pid: expect.any(Number) }, { exit: 0 }]);
    expect(printed('linked')).toEqual({ status: 'DISABLED', directory: null, cache: null, disabled: '1' });
    expect(linked.shared).toEqual([]);
    expect(linked.outside).toEqual([]);
  });

  it('a command that board-sh hands to work gets neither variable', () => {
    const command = steps.get('command')!;
    expect(command.heard).toEqual([{ pid: expect.any(Number) }, { exit: 0 }]);
    expect(printed('command')).toEqual({ NODE_COMPILE_CACHE: null, NODE_DISABLE_COMPILE_CACHE: null, TMPDIR: expect.stringMatching(/shared$/) });
    expect(command.work).toEqual([]);
  });
});
