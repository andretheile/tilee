// The steps with which somebody sets up a tile: which of them its data says are done, and what each one opens.
// That nobody but its owner gets them is in e2e/api/sharing/shown.test.ts.

import { describe, expect, it } from 'vitest';
import { setupAction, setupDone } from '../src/shared/index.ts';

const done = (data: unknown) => [...setupDone(data)].sort();

describe('which steps are done', () => {
  it('those that the tile’s data names with true', () => {
    expect(done({ setup: { signin: true, import: true }, days: [] })).toEqual(['import', 'signin']);
    expect(done({ setup: {} })).toEqual([]);
    // A step the tile no longer has is still a name; the page asks only for the steps it shows.
    expect(done({ setup: { 'old-step': true } })).toEqual(['old-step']);
  });

  it('none when the data is anything else, which is never an error', () => {
    const others: unknown[] = [
      undefined, null, 'setup', 42, [], [{ signin: true }], {},
      ...[null, true, 'signin', ['signin'], { signin: 'true' }, { signin: 1 }, { signin: true, import: false }, { signin: { done: true } }].map((setup) => ({ setup })),
      ...['Import', '', 'x'.repeat(25)].map((name) => ({ setup: { signin: true, [name]: true } })),
      { setup: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`s${i}`, true])) },
      { setup: new Map([['signin', true]]) },
      { setup: Object.assign(Object.create({ inherited: true }), { signin: true }) },
      JSON.parse('{"__proto__": {"signin": true}}'),
      { setup: JSON.parse('{"__proto__": true}') },
    ];
    for (const data of others) expect(done(data), JSON.stringify(data) ?? String(data)).toEqual([]);
  });
});

it('a step opens the sign-in of the tile, a job, a secret, the settings of its project or its push address, and nothing else', () => {
  expect(setupAction('connect')).toEqual({ kind: 'connect' });
  expect(setupAction('settings')).toEqual({ kind: 'settings' });
  expect(setupAction('receive')).toEqual({ kind: 'receive' });
  expect(setupAction('job:import')).toEqual({ kind: 'job', job: 'import' });
  expect(setupAction('secret:EXAMPLE_EMAIL')).toEqual({ kind: 'secret', name: 'EXAMPLE_EMAIL' });
  for (const does of ['', 'Connect', 'job:', 'secret:', 'settings:', 'Settings', 'refresh', 'https://example.org/', null, 1, { kind: 'connect' }]) expect(setupAction(does), String(does)).toBeNull();
});
