// The words and limits the hub, the runner and the page agree on stand once, in rules/. This holds
// what cannot be seen from the imports: that both sides make the same of them, and that the programs
// of a workspace that can import nothing (bin/board, and the two that write files) hold the same.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { ABILITIES, abilitiesHeader, abilitiesOf } from '@tilee/rules/abilities';
import { JOB_NAME_PATTERN, JOBS_MAX, REACH_NAME_PATTERN } from '@tilee/rules/board-rules';
import { GIVEN_FILE_MAX_BYTES, KEPT_NAME_PATTERN, PICTURE_KEY_PATTERN, UPLOAD_MAX_BYTES } from '@tilee/rules/passed-files';
import { MAX_SECRETS, SECRET_NAME_PATTERN, SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES, SECRET_VALUE_MAX_BYTES, secretNameFault } from '@tilee/rules/secret-names';
import { jobDefinition, jobDigest } from '../src/jobs.ts';
import { secretNameProblem, type Problem, type WidgetJob } from '../src/shared/types.ts';
import { validateManifest } from '../src/validate.ts';
import { jobDigest as runnerDigest } from '../../runner/src/jobs.ts';
import { readJob } from '../../runner/src/manifest.ts';
import { secretNameProblem as runnerNameProblem } from '../../runner/src/secrets.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

const read = (path: string) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('the name of a secret', () => {
  it('has one rule, and each side its own sentence for the same fault', () => {
    expect(secretNameFault('WEATHER_API_KEY')).toBeNull();
    expect(secretNameProblem('WEATHER_API_KEY')).toBeNull();
    expect(runnerNameProblem('WEATHER_API_KEY')).toBeNull();
    for (const name of ['', 'A', 'a_key', '1KEY', 'KEY-1', 'K'.repeat(65), 'KEY\n', 7, null, undefined, ['KEY']]) {
      expect(secretNameFault(name), String(name)).toEqual({ why: 'form' });
      expect(secretNameProblem(name)).toBe('A secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.');
      expect(runnerNameProblem(name)).toBe('a secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as STRAVA_CLIENT_ID');
    }
    for (const prefix of SECRET_RESERVED_PREFIXES) {
      expect(secretNameFault(`${prefix}X`)).toEqual({ why: 'prefix', prefix });
      expect(secretNameProblem(`${prefix}X`)).toBe(`A secret name may not start with ${prefix}: such a name could change how the workspace's tools run.`);
      expect(runnerNameProblem(`${prefix}X`)).toBe(`a secret name may not start with ${prefix}`);
    }
    for (const name of SECRET_RESERVED_NAMES) {
      expect(secretNameFault(name)).toEqual({ why: 'reserved' });
      expect(secretNameProblem(name)).toBe(`${name} cannot be the name of a secret: it would change how the workspace's tools run.`);
      expect(runnerNameProblem(name)).toBe(`${name} cannot be a secret's name`);
    }
  });
});

describe('the digest of a job', () => {
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const job = (more: Partial<WidgetJob> = {}): WidgetJob => ({ command: './job.mjs', title: 'Import', limit: '1h', ...more });

  it('is over a text that hubs and runners of other versions write too', () => {
    expect(jobDigest(jobDefinition(job()))).toBe(sha('{"command":"./job.mjs","limit":60,"secrets":[]}'));
    expect(jobDigest(jobDefinition(job({ limit: '90m', secrets: ['ZETA', 'ALPHA'] }), 'coach'))).toBe(sha('{"command":"./job.mjs","limit":90,"project":"coach","secrets":["ALPHA","ZETA"]}'));
    expect(jobDigest(jobDefinition(job({ limit: 'soon' })))).toBeNull();
  });

  it('comes out the same from what the hub shows and from what the runner reads of the same widget.json', async () => {
    const dir = await tempDir();
    fs.mkdirSync(`${dir}/widgets/importer`, { recursive: true });
    fs.writeFileSync(`${dir}/widgets/importer/job.mjs`, '', { mode: 0o755 });
    const ask = { label: ' How far back ', type: 'choice', choices: [{ value: '365', label: 'The last year' }, { value: '730', label: 'Two years' }], default: '730' };
    const jobs = {
      plain: { command: ' ./job.mjs ', title: 'Plain' },
      // A name that is there twice counts once on both sides.
      keys: { command: './job.mjs', title: 'Keys', limit: '12h', secrets: ['ZETA', 'ALPHA', 'ZETA'] },
      asks: { command: './job.mjs --all', title: 'Asks', limit: '1m', ask },
    };
    for (const project of [undefined, 'coach']) {
      const written = { version: 1, title: 'Importer', ...(project ? { project } : {}), jobs };
      fs.writeFileSync(`${dir}/widgets/importer/widget.json`, JSON.stringify(written));
      const problems: Problem[] = [];
      const manifest = validateManifest(written, 'widgets/importer/widget.json', problems)!;
      expect(Object.keys(manifest.jobs!), JSON.stringify(problems)).toEqual(Object.keys(jobs));
      const seen = new Set<string>();
      for (const [name, job] of Object.entries(manifest.jobs!)) {
        const spec = await readJob(dir, 'importer', name);
        if ('error' in spec) throw new Error(spec.error);
        expect(runnerDigest(spec), name).toBe(jobDigest(jobDefinition(job, manifest.project)));
        seen.add(runnerDigest(spec));
      }
      expect(seen.size).toBe(3);
    }
  });
});

describe('what a runner says it can do', () => {
  it('reaches the hub whole, whatever else a newer runner says before it and however many words that are', () => {
    expect([...abilitiesOf(abilitiesHeader(ABILITIES))]).toEqual([...ABILITIES]);
    const newer = Array.from({ length: 20 }, (_, i) => `later-${i}`);
    expect([...abilitiesOf([...newer, 'scripts', 'BAD WORD', 'intake'].join(','))]).toEqual(['scripts', 'intake']);
  });

  it('is nothing for a runner that says nothing, or only words this hub does not know', () => {
    for (const header of [undefined, '', ' , ,', 'folder, FOLDERS, notes entries']) expect(abilitiesOf(header).size, String(header)).toBe(0);
  });
});

describe('the programs that can import nothing hold the same', () => {
  const list = (names: readonly string[]) => `[${names.map((name) => `'${name}'`).join(', ')}]`;
  /** The number a line `NAME = 25 * 1024 * 1024` gives. */
  const sizeIn = (text: string, name: string) => {
    const line = new RegExp(`^(?:const )?${name} = ([0-9 *]+);?$`, 'm').exec(text);
    return line ? line[1]!.split('*').reduce((product, factor) => product * Number(factor), 1) : null;
  };

  it('workspace-template/bin/board', () => {
    const board = read('workspace-template/bin/board');
    expect(board).toContain(`const SECRET_RE = ${SECRET_NAME_PATTERN};`);
    expect(board).toContain(`const SECRET_PREFIXES = ${list(SECRET_RESERVED_PREFIXES)};`);
    expect(board).toContain(`const SECRET_RESERVED = ${list(SECRET_RESERVED_NAMES)};`);
    expect(sizeIn(board, 'MAX_SECRETS')).toBe(MAX_SECRETS);
    expect(sizeIn(board, 'MAX_SECRET_BYTES')).toBe(SECRET_VALUE_MAX_BYTES);
    expect(sizeIn(board, 'GIVEN_FILE_MAX_BYTES')).toBe(GIVEN_FILE_MAX_BYTES);
    expect(board).toContain(`const PICTURE_KEY_RE = ${PICTURE_KEY_PATTERN};`);
    expect(board).toContain(`const REACH_RE = ${REACH_NAME_PATTERN};`);
    expect(board).toContain(`const JOB_RE = ${JOB_NAME_PATTERN};`);
    expect(sizeIn(board, 'MAX_JOBS')).toBe(JOBS_MAX);
  });

  it('runner/exec/board-upload and board-keep', () => {
    expect(sizeIn(read('runner/exec/board-upload'), 'MAX_SIZE')).toBe(UPLOAD_MAX_BYTES);
    // Python writes a character as \x00 where JavaScript writes \u0000.
    expect(read('runner/exec/board-keep')).toContain(`NAME = re.compile(r'${KEPT_NAME_PATTERN.source.replaceAll('\\u00', '\\x')}')`);
  });
});
