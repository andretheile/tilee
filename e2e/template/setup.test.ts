// A tile's set-up steps (`setup` in widget.json), as bin/board check judges them and as the server does: for each
// widget.json below the command reports an error exactly when the server does, and both name the same fault.

import { describe, expect, it } from 'vitest';
import { readManifest } from '../api/support/files.ts';
import { Repository } from './support/repository.ts';

const base = {
  version: 1,
  title: 'Example Sync',
  refresh: { command: './refresh.py', every: '30m', secrets: ['EXAMPLE_SESSION'] },
  connect: { command: './connect.py', title: 'Connect Example', secrets: ['EXAMPLE_EMAIL', 'EXAMPLE_PASSWORD', 'EXAMPLE_SESSION'] },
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
  ['does that is none of the five', [step('signin', 'run:./connect.py')], 'must be "connect", "job:<name>", "secret:<NAME>", "settings" or "receive"'],
  ['does "job:" without a name', [step('import', 'job:')], 'must be "connect", "job:<name>", "secret:<NAME>", "settings" or "receive"'],
  ['the push address, where no script receives anything', [step('phone', 'receive')], 'no refresh script that receives something'],
  ['the settings of a project, where the widget names none', [step('choose', 'settings')], 'names no project'],
  ['a job the tile does not declare', [step('import', 'job:backfill')], 'the job "backfill"'],
  ['a secret no script declares', [step('key', 'secret:EXAMPLE_API_KEY')], 'the secret EXAMPLE_API_KEY'],
];

/** bin/board check's lines about setup, for a workspace whose one widget has `manifest`. */
function localSetupLines(manifest: Record<string, unknown>): Promise<string[]> {
  const scripts = Object.fromEntries(['refresh.py', 'connect.py', 'job.py'].map((script) => [script, '#!/usr/bin/env python3\n']));
  return Repository.of({ sync: { manifest, scripts } }).checked('setup');
}

describe('bin/board check and the hub agree on a tile\'s set-up steps', () => {
  it.each(cases)('%s', async (_name, setup, named) => {
    const manifest = { ...base, setup };
    const { manifest: checked, problems } = readManifest(manifest, 'widgets/sync/widget.json');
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
    const hub = readManifest(manifest, 'widgets/sync/widget.json');
    expect(hub.manifest?.setup).toEqual(manifest.setup);
    expect(hub.problems.filter((p) => p.level === 'error' && p.message.includes('setup'))).toEqual([]);
    const local = await localSetupLines(manifest);
    expect(local.filter((line) => line.startsWith('error')), local.join('\n')).toEqual([]);
  });

  it('the push address of a tile whose script receives something', async () => {
    const manifest = { ...base, refresh: { ...base.refresh, receives: 'apple-health' }, setup: [step('phone', 'receive')] };
    const hub = readManifest(manifest, 'widgets/sync/widget.json');
    expect([hub.manifest?.setup, hub.problems]).toEqual([manifest.setup, []]);
    expect((await localSetupLines(manifest)).filter((line) => line.startsWith('error'))).toEqual([]);
  });

  it('a step\'s unknown field is a warning in both, and the steps stay', async () => {
    const manifest = { ...base, setup: [{ ...step('signin', 'connect'), colour: 'red' }] };
    const hub = readManifest(manifest, 'widgets/sync/widget.json');
    expect(hub.manifest?.setup).toEqual([step('signin', 'connect')]);
    expect(hub.problems.filter((p) => p.level === 'error')).toEqual([]);
    expect(hub.problems.some((p) => p.level === 'warning' && p.message.includes('colour'))).toBe(true);
    const local = await localSetupLines(manifest);
    expect(local.filter((line) => line.startsWith('error'))).toEqual([]);
    expect(local.some((line) => line.startsWith('warning') && line.includes('colour'))).toBe(true);
  });

  it('a tile without a connect script, or an embed, has no step that names one', async () => {
    const withoutConnect = { version: 1, title: 'X', setup: [step('signin', 'connect')] };
    const hub = readManifest(withoutConnect, 'widgets/sync/widget.json');
    expect(hub.manifest?.setup).toBeUndefined();
    expect(hub.problems.map((p) => p.message).join('\n')).toContain('declares no connect script');
    expect((await localSetupLines(withoutConnect)).join('\n')).toContain('declares no connect script');
    const embed = { version: 1, title: 'X', kind: 'embed', embed: { url: 'https://example.org/' }, setup: [step('signin', 'connect')] };
    const hubOfEmbed = readManifest(embed, 'widgets/sync/widget.json');
    expect(hubOfEmbed.manifest?.setup).toBeUndefined();
    expect(hubOfEmbed.problems.some((p) => p.message.includes('setup is read only'))).toBe(true);
    expect((await localSetupLines(embed)).join('\n')).toContain('no set-up steps');
  });
});
