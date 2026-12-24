// The words and limits the hub, the runner and the page agree on stand once for the two in TypeScript, in rules/. This
// holds what cannot be seen from the imports: what the runner makes of them, and that the programs of a workspace that
// can import nothing (bin/board, and the two that write files) hold the same.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ABILITIES, abilitiesHeader } from '@tilee/rules/abilities';
import { JOB_NAME_PATTERN, JOBS_MAX, REACH_NAME_PATTERN } from '@tilee/rules/board-rules';
import { GIVEN_FILE_MAX_BYTES, KEPT_NAME_PATTERN, PICTURE_KEY_PATTERN, UPLOAD_MAX_BYTES } from '@tilee/rules/passed-files';
import { MAX_SECRETS, SECRET_NAME_PATTERN, SECRET_RESERVED_NAMES, SECRET_RESERVED_PREFIXES, SECRET_VALUE_MAX_BYTES, secretNameFault } from '@tilee/rules/secret-names';
import { jobDigest } from '../src/jobs.ts';
import { readJob } from '../src/manifest.ts';
import { secretNameProblem } from '../src/secrets.ts';
import { cleanupTmp, tmpDir, write } from './helpers.ts';

afterAll(cleanupTmp);

const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

describe('the name of a secret', () => {
  it('has one rule, and the runner a sentence for each fault', () => {
    expect(secretNameFault('WEATHER_API_KEY')).toBeNull();
    expect(secretNameProblem('WEATHER_API_KEY')).toBeNull();
    for (const name of ['', 'A', 'a_key', '1KEY', 'KEY-1', 'K'.repeat(65), 'KEY\n', 7, null, undefined, ['KEY']]) {
      expect(secretNameFault(name), String(name)).toEqual({ why: 'form' });
      expect(secretNameProblem(name)).toBe('a secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as STRAVA_CLIENT_ID');
    }
    for (const prefix of SECRET_RESERVED_PREFIXES) {
      expect(secretNameFault(`${prefix}X`)).toEqual({ why: 'prefix', prefix });
      expect(secretNameProblem(`${prefix}X`)).toBe(`a secret name may not start with ${prefix}`);
    }
    for (const name of SECRET_RESERVED_NAMES) {
      expect(secretNameFault(name)).toEqual({ why: 'reserved' });
      expect(secretNameProblem(name)).toBe(`${name} cannot be a secret's name`);
    }
  });
});

describe('the digest of a job', () => {
  const { jobs } = JSON.parse(read('docs/test-vectors/job-digest.json')) as { jobs: { widget: Record<string, unknown>; text: string }[] };

  it.each(jobs)('is over the text the hub writes too: $text', async ({ widget, text }) => {
    const dir = tmpDir();
    write(dir, 'widgets/importer/widget.json', JSON.stringify(widget));
    write(dir, 'widgets/importer/job.mjs', '');
    fs.chmodSync(path.join(dir, 'widgets/importer/job.mjs'), 0o755);
    const job = await readJob(dir, 'importer', 'run');
    if ('error' in job) throw new Error(job.error);
    expect(jobDigest(job)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });
});

it('says what it can do in words that the hub reads whole', () => {
  // crates/rules/src/abilities.rs has the same words, and takes any others for those of a newer runner.
  const known = [...read('crates/rules/src/abilities.rs').matchAll(/^ +[A-Z]\w+ = "([a-z-]+)",$/gm)].map(([, word]) => word);
  expect(abilitiesHeader(ABILITIES).split(',').map((word) => word.trim()).sort()).toEqual(known.sort());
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
