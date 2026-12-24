// What others bring must not name a project: the library and publishing refuse a widget that does, and only
// the workspace's own check takes one. The projects themselves: e2e/api/workbench/projects.test.ts.

import { describe, expect, it } from 'vitest';
import { readCopy } from '../src/library-check.ts';
import { manifestFaults as hubManifestFaults } from '../src/publish-check.ts';
import { validateManifest } from '../src/validate.ts';
import type { Problem } from '../src/shared/types.ts';
// @ts-expect-error: a plain module without types (tools/publish/check.mjs)
import { manifestFaults as toolManifestFaults } from '../../tools/publish/check.mjs';

const C1 = '1'.repeat(40);

describe('what others bring: a widget that names a project', () => {
  it('the workspace\'s own check takes "project"; "projectRef" is no field', () => {
    const problems: Problem[] = [];
    expect(validateManifest({ version: 1, title: 'Runs', project: 'coach' }, 'widgets/runs/widget.json', problems)?.project).toBe('coach');
    expect(problems).toEqual([]);
    const bad: Problem[] = [];
    validateManifest({ version: 1, title: 'X', project: 'watch-sync' }, 'widgets/x/widget.json', bad);
    expect(bad.some((p) => p.level === 'error')).toBe(true);
    const ref: Problem[] = [];
    validateManifest({ version: 1, title: 'X', projectRef: { url: 'file:///home/runner/.board' } }, 'widgets/x/widget.json', ref);
    expect(ref.map((p) => p.message).join(' ')).toContain('projectRef');
  });

  it('the hub\'s publish check and tools/publish/check.mjs refuse both, alike', () => {
    const text = JSON.stringify({ version: 1, title: 'Wrapped', size: { w: 4, h: 3 }, project: 'garmin' });
    const hub = hubManifestFaults(text).map((p) => p.reason);
    const tool = (toolManifestFaults(text) as Array<{ reason: string }>).map((p) => p.reason);
    expect(hub).toEqual(['project']);
    expect(tool).toEqual(hub);
    const withRef = JSON.stringify({ version: 1, title: 'Wrapped', projectRef: { url: 'https://x.example/a/b', commit: C1 } });
    expect(hubManifestFaults(withRef).length).toBeGreaterThan(0);
    expect((toolManifestFaults(withRef) as unknown[]).length).toBeGreaterThan(0);
  });

  it('the library refuses an entry that names a project', () => {
    const files = [
      { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Coach', project: 'garmin_sync' }) },
      { path: 'index.html', content: '<!doctype html><p>x</p>' },
    ];
    expect(readCopy(files, [], 'Coach').problems.map((p) => p.reason)).toContain('project');
    const ref = [{ path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Coach', projectRef: { url: 'file:///home/runner/.board', commit: C1 } }) }, files[1]!];
    expect(readCopy(ref, [], 'Coach').problems.map((p) => p.reason)).toContain('widget_json');
  });
});
