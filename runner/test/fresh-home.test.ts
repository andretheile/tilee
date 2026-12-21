// The users that run tiles' code (script, job, a connector's home1 to home4) keep nothing from one
// run to the next ('fresh' in board_exec.py's policy), as far as it can be tried on one machine: an
// exec service with a listener handed to it, its home and shared temporary folder folders of the
// test, and a stand-in for ending every process of its user (fixtures/fresh-home-harness.py). That
// the image's services do it as script and job, with their real homes and /tmp, is in
// containers.test.ts.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXEC_SCRIPT } from '../src/exec.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterAll(() => cleanupTmp());

type Step = { step: string; status?: number; printed?: string; heard?: unknown[]; [key: string]: unknown };

function harness(): Map<string, Step> {
  const dir = tmpDir('fresh-home-');
  const r = spawnSync('python3', ['-I', '-B', path.join(RUNNER_DIR, 'test', 'fixtures', 'fresh-home-harness.py'), path.dirname(EXEC_SCRIPT), dir], { encoding: 'utf8', timeout: 60_000 });
  expect(r.stderr).toBe('');
  return new Map(r.stdout.trim().split('\n').map((line) => {
    const step = JSON.parse(line) as Step;
    return [step.step, step];
  }));
}

describe('a run of a user that runs tiles\' code starts with nothing of the runs before', () => {
  let steps = new Map<string, Step>();
  beforeAll(() => {
    steps = harness();
  }, 60_000);
  const printed = (name: string) => JSON.parse(steps.get(name)!.printed!) as Record<string, unknown>;

  it('a run gets the emptied home, a temporary folder in it, and no user site', () => {
    const first = steps.get('first')!;
    expect(first.status, first.printed).toBe(0);
    const seen = printed('first');
    expect(seen.tmp).toBe(path.join(seen.home as string, 'tmp'));
    expect(seen.nousersite).toBe('1');
    // What a run before the service's start left is gone at its start.
    expect(seen.listed).toEqual(['.gitconfig', '.local', 'closed', 'tmp']);
  });

  it('what one run left in its home, its user site, its temporary folder and a shared one is gone when the runner settles its turn, and a file planted while the service was idle is gone before the next run', () => {
    expect(steps.get('settle')).toMatchObject({ answer: { ended: 0, left: 0 }, home: [], shared: [] });
    const next = steps.get('next')!;
    expect(next.status, next.printed).toBe(0);
    expect(next.printed).not.toContain('PTH-LOADED');
    expect(printed('next')).toEqual({ home: ['tmp'], shared: [], planted: false, user_site_on: false });
  });

  it('a .pth file in the user site that is still there is not loaded (PYTHONNOUSERSITE)', () => {
    const kept = steps.get('kept')!;
    expect(kept.status, kept.printed).toBe(0);
    expect(kept.printed).not.toContain('PTH-LOADED');
    expect(printed('kept')).toMatchObject({ planted: true, user_site_on: false });
  });

  it('a run whose home cannot be emptied is refused, and says why', () => {
    expect(steps.get('refused')).toMatchObject({ status: 126, printed: '', heard: [{ error: 'EACCES', message: expect.stringMatching(/^the nohome service did not start the run: what the last run left in its home could not be removed \(.*no-such-home is missing\)$/) }] });
  });

  it('the clearing opens closed folders, takes apart a tree deeper than it goes, never follows a link, closes the home, and in a shared folder takes only the user\'s own', () => {
    expect(steps.get('clear')).toEqual({ step: 'clear', problems: [[], []], home: [], shared: [], outside: 'stays', mode: '0o700', other: [], others_left: ['not-mine'] });
  });

  it('the clearing walks a folder of thousands of entries without holding their names and misses none while it removes them; another user\'s entries stay and cost nothing of its budget', () => {
    const wide = steps.get('wide')!;
    expect(wide).toMatchObject({ problems: [[], []], home: [], shared: [], others_left: 4000 });
    // 4,000 names of over 200 characters in one folder are about 1 MB as a list; read a few at a
    // time, the clearing holds a small part of that at any moment.
    expect(wide.peak).toBeLessThan(200_000);
    // With a budget of one entry, 4,000 of another user's are passed without a problem.
    expect(wide.others).toEqual([]);
  });
});
