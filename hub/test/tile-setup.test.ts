// A tile's set-up steps: what the page reads of a tile's data as the steps that are done, that the
// steps reach no one but the tile's owner, and what `does` names. The check of `setup` in widget.json,
// with bin/board's beside it, is in runner/test/board-setup.test.ts.

import { describe, expect, it } from 'vitest';
import { setupAction, setupDone } from '../src/shared/setup.ts';
import type { Problem } from '../src/shared/types.ts';
import { viewerManifest } from '../src/shares.ts';
import { validateManifest } from '../src/validate.ts';

const done = (data: unknown) => [...setupDone(data)].sort();

describe('which steps the tile\'s data says are done', () => {
  it('an object of ids to true', () => {
    expect(done({ setup: { signin: true, import: true }, days: [] })).toEqual(['import', 'signin']);
    expect(done({ setup: {} })).toEqual([]);
    // A step the tile no longer names is still an id; the page asks only for the steps it shows.
    expect(done({ setup: { 'old-step': true } })).toEqual(['old-step']);
  });

  it('anything else is nothing done, never an error', () => {
    const bad: unknown[] = [
      undefined,
      null,
      'setup',
      42,
      [],
      [{ signin: true }],
      {},
      { setup: null },
      { setup: true },
      { setup: 'signin' },
      { setup: ['signin'] },
      { setup: { signin: 'true' } },
      { setup: { signin: 1 } },
      { setup: { signin: true, import: false } },
      { setup: { signin: true, Import: true } },
      { setup: { signin: true, '': true } },
      { setup: { signin: true, ['x'.repeat(25)]: true } },
      { setup: { signin: { done: true } } },
      { setup: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`s${i}`, true])) },
      { setup: new Map([['signin', true]]) },
      { setup: Object.assign(Object.create({ inherited: true }), { signin: true }) },
      JSON.parse('{"__proto__": {"signin": true}}'),
      { setup: JSON.parse('{"__proto__": true}') },
    ];
    for (const data of bad) expect(done(data), JSON.stringify(data) ?? String(data)).toEqual([]);
  });
});

describe('what a step does', () => {
  it('names the connect script, a job, a secret or the project\'s settings, and nothing else', () => {
    expect(setupAction('connect')).toEqual({ kind: 'connect' });
    expect(setupAction('settings')).toEqual({ kind: 'settings' });
    expect(setupAction('job:import')).toEqual({ kind: 'job', job: 'import' });
    expect(setupAction('secret:EXAMPLE_EMAIL')).toEqual({ kind: 'secret', name: 'EXAMPLE_EMAIL' });
    for (const does of ['', 'Connect', 'job:', 'secret:', 'settings:', 'Settings', 'refresh', 'https://example.org/', null, 1, { kind: 'connect' }]) expect(setupAction(does)).toBeNull();
  });
});

describe('the steps reach the tile\'s owner only', () => {
  it('a viewer\'s manifest (a shared tile, a page, a public link) has none', () => {
    const problems: Problem[] = [];
    const manifest = validateManifest(
      {
        version: 1,
        title: 'Example Sync',
        connect: { command: './connect.py', title: 'Sign in to Example' },
        setup: [{ id: 'signin', title: 'Sign in to Example', does: 'connect' }],
      },
      'widgets/sync/widget.json',
      problems,
    );
    expect(problems).toEqual([]);
    expect(manifest?.setup).toEqual([{ id: 'signin', title: 'Sign in to Example', does: 'connect' }]);
    expect(viewerManifest(manifest!)).not.toHaveProperty('setup');
    expect(viewerManifest(manifest!)).not.toHaveProperty('connect');
  });
});
