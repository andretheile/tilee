// Playbooks in bin/board check. The command is one file that imports nothing, so this holds it to the server: for each
// text below it reports exactly the problems that the server finds, in the same words; and it reports what in
// playbooks/ is no tile's playbook.

import { describe, expect, it } from 'vitest';
import { playbookProblems } from '../api/support/files.ts';
import { Repository } from './support/repository.ts';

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

/** What is shaped like a key, a word below and above the limit of each shape, and what only looks a little like one. */
const KEYS: string[] = [
  ...['sk-', 'rk-', 'pk-', 'sk_live_', 'pk_test_', 'rk_live_', 'sk_other_', 'ghp_', 'gho_', 'ghx_', 'github_pat_', 'xoxb-', 'xoxz-', 'AKIA', 'AIza', 'Bearer ', 'eyJ'].flatMap((start) => [5, 8, 10, 16, 20, 30, 35, 40].flatMap((n) => [`${start}${'A'.repeat(n)}`, `x${start}${'Ab1'.repeat(n).slice(0, n)}`])),
  '-----BEGIN PRIVATE KEY-----', '-----BEGIN EC PRIVATE KEY-----', '-----BEGIN PUBLIC KEY-----', 'eyJhbGciOi12.eyJzdWIiOi12', 'eyJhbGciOi12.abc',
  'a'.repeat(40), '1'.repeat(40), `${'a'.repeat(30)}1`, `${'a'.repeat(31)}1`, `${'a-b_c+d='.repeat(4)}1`,
  ...['a@b.cd', 'a@b', 'chart.js@4.4.1', 'x@y.example/', 'Write to a.b+c@x-y.example.org.', '@nora', 'a@b.cd-'],
];

async function checkLines(files: Record<string, string>, tiles: readonly string[]): Promise<string[]> {
  const repository = Repository.of(Object.fromEntries(tiles.map((name) => [name, {}])));
  for (const [file, text] of Object.entries(files)) repository.write(file, text);
  return repository.checked(/ playbooks\//);
}

describe('bin/board check and the server agree on a playbook\'s form', () => {
  it.each([['what each rule is about', TEXTS], ['what others may not read', KEYS.map((text) => `${text}\n`)]])('in a text with %s', async (_what, texts) => {
    const lines = await checkLines(Object.fromEntries(texts.map((text, i) => [`playbooks/tile-${i}.md`, text])), texts.map((_, i) => `tile-${i}`));
    // As the file has it: a half of a character that takes two is none in it.
    const inFile = (text: string) => Buffer.from(text).toString();
    const expected = texts.flatMap((text, i) => playbookProblems(inFile(text)).map(({ line, message }) => `${'error'.padEnd(8)} playbooks/tile-${i}.md${line === null ? '' : `:${line}`}  ${message}`));
    expect(expected.length).toBeGreaterThan(40);
    expect(lines.filter((line) => line.includes('playbooks/tile-0.md'))).toEqual([]);
    expect([...lines].sort()).toEqual([...expected].sort());
  });
});

describe('bin/board check on playbooks/', () => {
  it('names a playbook with no tile of its name, such as one named after a project, and anything else there', async () => {
    const files = { 'playbooks/garmin_sync.md': '# Garmin\n', 'playbooks/gone.md': '# Gone\n', 'playbooks/notes.md': '# Notes\n', 'playbooks/notes.txt': 'x\n', 'playbooks/old/a.md': '# A\n' };
    const lines = await checkLines(files, ['notes']);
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
    expect(await checkLines({}, ['notes'])).toEqual([]);
  });
});
