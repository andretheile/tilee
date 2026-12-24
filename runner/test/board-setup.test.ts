// A tile's set-up steps (`setup` in widget.json) in bin/board check and in the hub's check. bin/board
// cannot import the hub's code, so this file holds the two together: for each widget.json below,
// bin/board reports an error about "setup" exactly when the hub does, and both name the same fault.

import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Problem } from '../../shell/src/shared/types.ts';
import { validateManifest } from '../../hub/src/validate.ts';
import { cleanupTmp, runBoard, TEMPLATE_DIR, tmpDir, write, writeWorkspace } from './helpers.ts';
import fs from 'node:fs';

afterAll(cleanupTmp);

const noHub = { PGHOST: '', BOARD_SOCKET: '', BOARD_HUB_URL: 'http://127.0.0.1:9' };

const base = {
  version: 1,
  title: 'Example Sync',
  refresh: { command: './refresh.py', every: '30m', secrets: ['EXAMPLE_SESSION'] },
  connect: { command: './connect.py', title: 'Sign in to Example', secrets: ['EXAMPLE_EMAIL', 'EXAMPLE_PASSWORD', 'EXAMPLE_SESSION'] },
  jobs: { import: { command: './job.py import', title: 'Import your history', secrets: ['EXAMPLE_SESSION'], limit: '2h' } },
};
const step = (id: string, does: string, title = `Step ${id}`) => ({ id, title, does });

/** A widget.json's setup, and the part of the message both checks must name (none: no error). */
const cases: [string, unknown, string | null][] = [
  ['the three kinds of step', [step('email', 'secret:EXAMPLE_EMAIL'), step('signin', 'connect'), step('import', 'job:import')], null],
  ['six steps', Array.from({ length: 6 }, (_, i) => step(`s${i}`, 'connect')), null],
  ['seven steps', Array.from({ length: 7 }, (_, i) => step(`s${i}`, 'connect')), 'at most 6 steps'],
  ['not a list', { signin: 'connect' }, 'must be a list of steps'],
  ['an empty list', [], 'must be a list of steps'],
  ['a step that is no object', ['connect'], 'setup[0]'],
  ['an id with capitals', [step('SignIn', 'connect')], '.id'],
  ['an id of 25 characters', [step(`a${'b'.repeat(24)}`, 'connect')], '.id'],
  ['an id twice', [step('signin', 'connect'), step('signin', 'job:import')], 'named twice'],
  ['an empty title', [step('signin', 'connect', '  ')], '.title'],
  ['a title of 81 characters', [step('signin', 'connect', 'x'.repeat(81))], '.title'],
  ['a title of 80 characters, some of them outside the BMP', [step('signin', 'connect', `${'x'.repeat(78)}\u{1F600}\u{1F600}`)], null],
  ['a title with a direction mark', [step('signin', 'connect', 'Sign in‮ to Example')], '.title'],
  ['a title with a zero-width space', [step('signin', 'connect', 'Sign​in')], '.title'],
  ['a title with a line feed', [step('signin', 'connect', 'Sign in\nnow')], '.title'],
  ['a title with a tag character', [step('signin', 'connect', 'Sign in\u{E0041}')], '.title'],
  ['does that is none of the four', [step('signin', 'run:./connect.py')], 'must be "connect", "job:<name>", "secret:<NAME>" or "settings"'],
  ['does "job:" without a name', [step('import', 'job:')], 'must be "connect", "job:<name>", "secret:<NAME>" or "settings"'],
  ['the settings of a project, where the widget names none', [step('choose', 'settings')], 'names no project'],
  ['a job the tile does not declare', [step('import', 'job:backfill')], 'the job "backfill"'],
  ['a secret no script declares', [step('key', 'secret:EXAMPLE_API_KEY')], 'the secret EXAMPLE_API_KEY'],
];

/** bin/board check's lines about setup, for a workspace whose one widget has `manifest`. */
async function localSetupLines(manifest: unknown): Promise<string[]> {
  const dir = tmpDir('ws-');
  writeWorkspace(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
  write(dir, 'board.json', JSON.stringify({ version: 1, title: 'T', pinned: [{ widget: 'sync', x: 0, y: 0, w: 4, h: 3 }] }));
  write(dir, 'widgets/sync/index.html', '<!doctype html><p>sync</p>');
  for (const script of ['refresh.py', 'connect.py', 'job.py']) write(dir, `widgets/sync/${script}`, '#!/usr/bin/env python3\n', 0o755);
  write(dir, 'widgets/sync/widget.json', JSON.stringify(manifest));
  const r = await runBoard(dir, ['check'], noHub);
  return (r.stdout + r.stderr).split('\n').filter((line) => line.includes('setup'));
}

describe('bin/board check and the hub agree on a tile\'s set-up steps', () => {
  it.each(cases)('%s', async (_name, setup, named) => {
    const manifest = { ...base, setup };
    const problems: Problem[] = [];
    const checked = validateManifest(manifest, 'widgets/sync/widget.json', problems);
    const hubErrors = problems.filter((p) => p.level === 'error' && p.message.includes('setup'));
    const local = await localSetupLines(manifest);
    const localErrors = local.filter((line) => line.startsWith('error'));
    if (named === null) {
      expect(hubErrors).toEqual([]);
      expect(localErrors, local.join('\n')).toEqual([]);
      expect(checked?.setup).toEqual((setup as Array<{ id: string; title: string; does: string }>).map((s) => ({ ...s, title: s.title.trim() })));
    } else {
      expect(hubErrors.map((p) => p.message).join('\n')).toContain(named);
      expect(localErrors.join('\n')).toContain(named);
      // The tile is still shown; its steps are left out whole.
      expect(checked).not.toBeNull();
      expect(checked?.setup).toBeUndefined();
    }
  });

  it('the settings of the project the widget names: a step of its own, beside the others', async () => {
    const manifest = { ...base, project: 'example_sync', setup: [step('email', 'secret:EXAMPLE_EMAIL'), step('choose', 'settings'), step('signin', 'connect')] };
    const problems: Problem[] = [];
    expect(validateManifest(manifest, 'widgets/sync/widget.json', problems)?.setup).toEqual(manifest.setup);
    expect(problems.filter((p) => p.level === 'error' && p.message.includes('setup'))).toEqual([]);
    const local = await localSetupLines(manifest);
    expect(local.filter((line) => line.startsWith('error')), local.join('\n')).toEqual([]);
  });

  it('a step\'s unknown field is a warning in both, and the steps stay', async () => {
    const manifest = { ...base, setup: [{ ...step('signin', 'connect'), colour: 'red' }] };
    const problems: Problem[] = [];
    expect(validateManifest(manifest, 'widgets/sync/widget.json', problems)?.setup).toEqual([step('signin', 'connect')]);
    expect(problems.filter((p) => p.level === 'error')).toEqual([]);
    expect(problems.some((p) => p.level === 'warning' && p.message.includes('colour'))).toBe(true);
    const local = await localSetupLines(manifest);
    expect(local.filter((line) => line.startsWith('error'))).toEqual([]);
    expect(local.some((line) => line.startsWith('warning') && line.includes('colour'))).toBe(true);
  });

  it('a tile without a connect script, or an embed, has no step that names one', async () => {
    const withoutConnect = { version: 1, title: 'X', setup: [step('signin', 'connect')] };
    const problems: Problem[] = [];
    expect(validateManifest(withoutConnect, 'widgets/sync/widget.json', problems)?.setup).toBeUndefined();
    expect(problems.map((p) => p.message).join('\n')).toContain('declares no connect script');
    expect((await localSetupLines(withoutConnect)).join('\n')).toContain('declares no connect script');
    const embed = { version: 1, title: 'X', kind: 'embed', embed: { url: 'https://example.org/' }, setup: [step('signin', 'connect')] };
    const embedProblems: Problem[] = [];
    expect(validateManifest(embed, 'widgets/sync/widget.json', embedProblems)?.setup).toBeUndefined();
    expect(embedProblems.some((p) => p.message.includes('setup is read only'))).toBe(true);
    expect((await localSetupLines(embed)).join('\n')).toContain('no set-up steps');
  });
});
