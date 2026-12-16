// Playbooks in bin/board check. bin/board cannot import rules/playbook.ts, so this file holds the two
// together: for each made-up text below, check reports exactly the problems playbookProblems finds, with
// the same messages; and it reports what in playbooks/ is no tile's playbook.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { playbookProblems } from '@tilee/rules/playbook';
import { KEY_SHAPES, LONG_RUN } from '@tilee/rules/private-text';
import { cleanupTmp, runBoard, TEMPLATE_DIR, tmpDir, write, writeWorkspace } from './helpers.ts';

afterAll(cleanupTmp);

const noHub = { PGHOST: '', BOARD_SOCKET: '', BOARD_HUB_URL: 'http://127.0.0.1:9' };

const TEXTS: string[] = [
  '# Steps\n\nThe tile shows the steps of each day, from the table `steps_daily`.\n\n- Ask with `stepper-summary --days 7`; it only reads.\n',
  '',
  '# Steps',
  `${'a'.repeat(12_000)}\n`,
  `${'ä'.repeat(401)}\n`,
  '-\n'.repeat(301),
  'Café\r\nnext\r\n',
  'a\tb ‮ c ​ d ㅤ e ️ f  g ￾ h   i \u{e0041} j \ud800\n',
  'Run `stepper-ѕummary`, then `x\n```\nsummаry\n```\n~~~\n```\nnever closed\n',
  'Say <b>hi</b> &amp; ![a](b) and [c](d).\n[docs]: docs.md\n`<ok> &amp; [x](y)`\n',
  'See https://example.org, www.example.org, mailto:x, javascript:y, data:z, file:/x.\n',
  'Its data: steps. The file: steps.csv. `chart.js@4.4.1`\n',
  'Write to coach@example.org. Token sk-abcdefgh12345678 and abcdefghijklmnop1234567890abcdef.\n',
  Array.from({ length: 150 }, () => '<b>x</b>').join('\n') + '\n',
];

async function checkLines(files: Record<string, string>, widgets: readonly string[]): Promise<string[]> {
  const dir = tmpDir('ws-');
  writeWorkspace(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
  for (const name of widgets) {
    write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name }));
    write(dir, `widgets/${name}/index.html`, '<!doctype html><p>x</p>');
  }
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  const r = await runBoard(dir, ['check'], noHub);
  return r.stdout.split('\n').filter((line) => / playbooks\//.test(line));
}

describe('bin/board check and rules/playbook.ts agree on a playbook\'s form', () => {
  it('reports exactly the problems of each text, with the same messages', async () => {
    const widgets = TEXTS.map((_, i) => `tile-${i}`);
    const lines = await checkLines(Object.fromEntries(TEXTS.map((text, i) => [`playbooks/tile-${i}.md`, text])), widgets);
    const expected = TEXTS.flatMap((text, i) => playbookProblems(text).map((p) => `${'error'.padEnd(8)} playbooks/tile-${i}.md${p.line === null ? '' : `:${p.line}`}  ${p.message}`));
    expect(expected.length).toBeGreaterThan(40);
    expect(lines.filter((l) => l.includes('playbooks/tile-0.md'))).toEqual([]);
    expect([...lines].sort()).toEqual([...expected].sort());
  });

  it('scans for keys with the same shapes', () => {
    const board = fs.readFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), 'utf8');
    const literal = (pattern: RegExp) => new Function(`return ${pattern.exec(board)![1]};`)() as RegExp | RegExp[];
    const shapes = literal(/\nconst KEY_SHAPES = (\[[\s\S]*?\n\]);/) as RegExp[];
    expect(shapes.map((r) => r.source)).toEqual(KEY_SHAPES.map((r) => r.source));
    expect((literal(/\nconst LONG_RUN = (\/.*\/);/) as RegExp).source).toBe(LONG_RUN.source);
  });
});

describe('bin/board check on playbooks/', () => {
  it('names a playbook with no tile of its name, such as one named after a project, and anything else there', async () => {
    const dir = { 'playbooks/garmin_sync.md': '# Garmin\n', 'playbooks/gone.md': '# Gone\n', 'playbooks/notes.md': '# Notes\n', 'playbooks/notes.txt': 'x\n', 'playbooks/old/a.md': '# A\n' };
    const lines = await checkLines(dir, []);
    const orphan = 'no tile of that name; a playbook belongs to a tile: move it to playbooks/<widget>.md';
    expect(lines.find((l) => l.includes('playbooks/garmin_sync.md'))).toContain(orphan);
    expect(lines.find((l) => l.includes('playbooks/gone.md'))).toContain(orphan);
    expect(lines.find((l) => l.includes('playbooks/notes.txt'))).toContain('only files named <widget>.md');
    expect(lines.find((l) => l.includes('playbooks/old'))).toContain('only files named <widget>.md');
    expect(lines.filter((l) => l.includes('playbooks/notes.md'))).toEqual([]);
    for (const line of lines) expect(line.startsWith('error ')).toBe(true);
    expect(lines).toHaveLength(4);
  });

  it('says nothing when there is no playbooks/', async () => {
    expect(await checkLines({}, [])).toEqual([]);
  });
});
