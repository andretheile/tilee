// An existing workspace gets the current tooling on start (runner/src/tooling.ts): the helper CLI
// and the manuals, never widgets, board.json or theme.json. The older workspaces here are made by the
// runner from a copy of the template in which some tooling files differ and some are missing, so
// that the runner's record (.board/tooling.json) names what it wrote.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { prepareWorkspace } from '../src/init.ts';
import { TOOLING_COMMIT, TOOLING_FILES } from '../src/tooling.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';

afterEach(cleanupTmp);

/** The worked examples: a connect script, a tile that reads its file, the reference tiles To-do and Weather, a package tile (in git's order). */
const EXAMPLES = [
  'examples/connect/connect.mjs', 'examples/connect/refresh.mjs', 'examples/connect/widget.json',
  'examples/duty-roster/index.html', 'examples/duty-roster/intake.py', 'examples/duty-roster/roster-2027-01-new.xlsx', 'examples/duty-roster/roster-2027-01.xlsx', 'examples/duty-roster/widget.json',
  'examples/package-tile/connect.py', 'examples/package-tile/index.html', 'examples/package-tile/job.py', 'examples/package-tile/refresh.py', 'examples/package-tile/widget.json',
  'examples/todo/index.html', 'examples/todo/widget.json',
  'examples/weather/index.html', 'examples/weather/refresh.mjs', 'examples/weather/widget.json',
];
/** The builder's topic files (in git's order). */
const MANUAL = ['manual/cover.md', 'manual/home.md', 'manual/jobs.md', 'manual/layout.md', 'manual/library.md', 'manual/look.md', 'manual/package-tiles.md', 'manual/phone.md', 'manual/playbooks.md', 'manual/projects.md', 'manual/python.md', 'manual/repair.md', 'manual/routines.md', 'manual/sites.md', 'manual/sources.md', 'manual/spreadsheets.md', 'manual/storage.md'];
const HUB = 'http://hub:4400';

const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel));
const template = (rel: string) => fs.readFileSync(path.join(TEMPLATE_DIR, rel));
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const prepare = (ws: { dir: string; git: Git }, templateDir = TEMPLATE_DIR, log = memoryLogger()) =>
  prepareWorkspace({ dir: ws.dir, templateDir, hubUrl: HUB, git: ws.git, log }).then(() => log);
const status = (ws: { dir: string; env: NodeJS.ProcessEnv }) => git(ws.dir, ws.env, 'status', '--porcelain').split('\n').filter(Boolean).map((l) => l.trim()).sort();

/** A copy of the template with `changes` written over it and `removed` taken out. */
function templateWith(changes: Record<string, string | Buffer>, removed: string[] = []): string {
  const dir = tmpDir('template-');
  fs.cpSync(TEMPLATE_DIR, dir, { recursive: true });
  for (const [rel, text] of Object.entries(changes)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  for (const rel of removed) fs.rmSync(path.join(dir, rel), { recursive: true });
  return dir;
}

/** A workspace that the runner made from `templateDir` and recorded what it wrote. */
async function madeFrom(templateDir: string) {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  const ws = { dir, env, git: new Git(dir, env) };
  await prepare(ws, templateDir);
  return ws;
}

/**
 * A workspace the runner made from an older template: its bin/board and AGENTS.md were other
 * versions, it had no ASSISTANT.md, no example and no topic files, and its board had a widget.
 */
const OLDER_CHANGED = ['AGENTS.md', 'bin/board'];
const OLDER_MISSING = ['ASSISTANT.md', ...EXAMPLES, ...MANUAL];
const olderWorkspace = () =>
  madeFrom(templateWith(
    {
      'AGENTS.md': '# The builder\'s manual, an older version\n', 'bin/board': '#!/usr/bin/env node\n// an older version of the helper\n',
      'widgets/todo/widget.json': '{ "version": 1, "title": "Todo" }\n', 'widgets/todo/index.html': '<p>todo</p>\n',
    },
    ['ASSISTANT.md', 'examples', 'manual'],
  ));

/** A folder copied in and committed by hand: git knows it, the runner's record does not. */
function committedByHand(source: string) {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  fs.cpSync(source, dir, { recursive: true });
  initRepo(dir, env);
  const first = commitAll(dir, env, 'Initial board');
  return { dir, env, first, git: new Git(dir, env) };
}

describe('the tooling of an existing workspace', () => {
  it('a workspace made from an older template gets the current versions of its tooling files and the ones it lacks in one commit, and nothing else changes', async () => {
    const ws = await olderWorkspace();
    expect(git(ws.dir, ws.env, 'log', '--format=%s')).toBe('Initial board');
    const untouched = ['board.json', 'theme.json', 'widgets/todo/widget.json', 'CLAUDE.md'].map((rel) => [rel, read(ws.dir, rel)] as const);
    write(ws.dir, 'widgets/todo/index.html', '<p>the user is in the middle of something</p>'); // uncommitted

    const log = await prepare(ws);

    expect(git(ws.dir, ws.env, 'log', '--format=%s')).toBe(`${TOOLING_COMMIT}\nInitial board`);
    expect(git(ws.dir, ws.env, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([...OLDER_CHANGED, ...OLDER_MISSING].sort());
    for (const rel of [...OLDER_CHANGED, ...OLDER_MISSING]) expect(read(ws.dir, rel).equals(template(rel)), rel).toBe(true);
    for (const rel of ['bin/board', 'examples/connect/connect.mjs', 'examples/connect/refresh.mjs', 'examples/weather/refresh.mjs', 'examples/duty-roster/intake.py', 'examples/package-tile/refresh.py', 'examples/package-tile/connect.py', 'examples/package-tile/job.py']) expect(git(ws.dir, ws.env, 'ls-files', '-s', rel), rel).toMatch(/^100755 /);
    for (const [rel, before] of untouched) expect(read(ws.dir, rel).equals(before), rel).toBe(true);
    // The user's uncommitted work is neither committed nor lost.
    expect(status(ws)).toEqual(['M widgets/todo/index.html']);
    expect(read(ws.dir, 'widgets/todo/index.html').toString()).toBe('<p>the user is in the middle of something</p>');

    expect(log.events.filter((e) => e.event.startsWith('tooling.')).map((e) => [e.event, e.fields.path ?? e.fields.files])).toEqual([
      ['tooling.updated', 'bin/board'],
      ['tooling.updated', 'AGENTS.md'],
      ['tooling.created', 'ASSISTANT.md'],
      ['tooling.created', 'examples/connect/widget.json'],
      ['tooling.created', 'examples/connect/connect.mjs'],
      ['tooling.created', 'examples/connect/refresh.mjs'],
      ['tooling.created', 'examples/todo/widget.json'],
      ['tooling.created', 'examples/todo/index.html'],
      ['tooling.created', 'examples/weather/widget.json'],
      ['tooling.created', 'examples/weather/index.html'],
      ['tooling.created', 'examples/weather/refresh.mjs'],
      ['tooling.created', 'manual/storage.md'],
      ['tooling.created', 'manual/jobs.md'],
      ['tooling.created', 'manual/python.md'],
      ['tooling.created', 'manual/library.md'],
      ['tooling.created', 'manual/sites.md'],
      ['tooling.created', 'manual/home.md'],
      ['tooling.created', 'manual/routines.md'],
      ['tooling.created', 'manual/sources.md'],
      ['tooling.created', 'manual/layout.md'],
      ['tooling.created', 'manual/look.md'],
      ['tooling.created', 'manual/cover.md'],
      ['tooling.created', 'manual/phone.md'],
      ['tooling.created', 'manual/projects.md'],
      ['tooling.created', 'manual/package-tiles.md'],
      ['tooling.created', 'manual/spreadsheets.md'],
      ['tooling.created', 'manual/playbooks.md'],
      ['tooling.created', 'manual/repair.md'],
      ['tooling.created', 'examples/duty-roster/widget.json'],
      ['tooling.created', 'examples/duty-roster/index.html'],
      ['tooling.created', 'examples/duty-roster/intake.py'],
      ['tooling.created', 'examples/duty-roster/roster-2027-01.xlsx'],
      ['tooling.created', 'examples/duty-roster/roster-2027-01-new.xlsx'],
      ['tooling.created', 'examples/package-tile/widget.json'],
      ['tooling.created', 'examples/package-tile/index.html'],
      ['tooling.created', 'examples/package-tile/refresh.py'],
      ['tooling.created', 'examples/package-tile/connect.py'],
      ['tooling.created', 'examples/package-tile/job.py'],
      ['tooling.committed', 'bin/board,AGENTS.md,ASSISTANT.md,examples/connect/widget.json,examples/connect/connect.mjs,examples/connect/refresh.mjs,examples/todo/widget.json,examples/todo/index.html,examples/weather/widget.json,examples/weather/index.html,examples/weather/refresh.mjs,manual/storage.md,manual/jobs.md,manual/python.md,manual/library.md,manual/sites.md,manual/home.md,manual/routines.md,manual/sources.md,manual/layout.md,manual/look.md,manual/cover.md,manual/phone.md,manual/projects.md,manual/package-tiles.md,manual/spreadsheets.md,manual/playbooks.md,manual/repair.md,examples/duty-roster/widget.json,examples/duty-roster/index.html,examples/duty-roster/intake.py,examples/duty-roster/roster-2027-01.xlsx,examples/duty-roster/roster-2027-01-new.xlsx,examples/package-tile/widget.json,examples/package-tile/index.html,examples/package-tile/refresh.py,examples/package-tile/connect.py,examples/package-tile/job.py'],
    ]);
    const record = JSON.parse(read(ws.dir, '.board/tooling.json').toString());
    expect(Object.keys(record.files).sort()).toEqual([...TOOLING_FILES].sort());
    for (const rel of TOOLING_FILES) expect(record.files[rel], rel).toBe(sha(template(rel)));
    expect(fs.readFileSync(path.join(ws.dir, '.git/info/exclude'), 'utf8')).toMatch(/^\/memory\/$/m);
  });

  it('leaves a tooling file someone changed, says so in the log, and updates the rest', async () => {
    const ws = await olderWorkspace();
    write(ws.dir, 'AGENTS.md', `${read(ws.dir, 'AGENTS.md')}\n## House rules\n\nAlways use green.\n`);
    commitAll(ws.dir, ws.env, 'Add house rules');

    const log = await prepare(ws);

    expect(read(ws.dir, 'AGENTS.md').toString()).toContain('Always use green.');
    expect(log.events.find((e) => e.event === 'tooling.kept')).toMatchObject({ level: 'warn', fields: { path: 'AGENTS.md', reason: expect.stringContaining('changed since it was written') } });
    expect(git(ws.dir, ws.env, 'show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean)).toEqual([TOOLING_COMMIT, 'ASSISTANT.md', 'bin/board', ...EXAMPLES, ...MANUAL]);
    expect(status(ws)).toEqual([]);
  });

  it('changes nothing on the next start, nor in a workspace made from the current template', async () => {
    const ws = await olderWorkspace();
    await prepare(ws);
    const head = git(ws.dir, ws.env, 'rev-parse', 'HEAD');
    const again = await prepare(ws);
    expect(git(ws.dir, ws.env, 'rev-parse', 'HEAD')).toBe(head);
    expect(again.events.filter((e) => e.event.startsWith('tooling.'))).toEqual([]);

    const dir = tmpDir('new-ws-');
    const env = gitEnv(tmpDir('home-'));
    const fresh = await prepare({ dir, git: new Git(dir, env) });
    expect(git(dir, env, 'log', '--format=%s')).toBe('Initial board');
    expect(fresh.events.filter((e) => e.event.startsWith('tooling.'))).toEqual([]);
    expect(Object.keys(JSON.parse(read(dir, '.board/tooling.json').toString()).files).sort()).toEqual([...TOOLING_FILES].sort());
  });

  it('updates what it wrote itself when a newer image brings a newer version, and brings back a missing file', async () => {
    const dir = tmpDir('ws-');
    const env = gitEnv(tmpDir('home-'));
    const ws = { dir, env, git: new Git(dir, env) };
    await prepare(ws); // a new workspace: the runner wrote every tooling file

    // The user edits CLAUDE.md; a newer image changes ASSISTANT.md and CLAUDE.md, and bin/board is gone.
    write(dir, 'CLAUDE.md', '@AGENTS.md\n\nAnswer in German.\n');
    commitAll(dir, env, 'Answer in German');
    fs.rmSync(path.join(dir, 'bin/board'));
    const newer = templateWith({ 'ASSISTANT.md': '# The assistant\'s manual, version 2\n', 'CLAUDE.md': '@AGENTS.md\n@ASSISTANT.md\n' });
    const log = await prepare(ws, newer);

    expect(read(dir, 'ASSISTANT.md').toString()).toBe('# The assistant\'s manual, version 2\n');
    expect(read(dir, 'CLAUDE.md').toString()).toContain('Answer in German.');
    expect(read(dir, 'bin/board').equals(template('bin/board'))).toBe(true);
    expect(fs.statSync(path.join(dir, 'bin/board')).mode & 0o111).not.toBe(0);
    expect(log.events.find((e) => e.event === 'tooling.kept')?.fields.path).toBe('CLAUDE.md');
    expect(log.events.find((e) => e.event === 'tooling.created')?.fields.path).toBe('bin/board');
    // bin/board came back as it is in HEAD, so only ASSISTANT.md is in the commit.
    expect(git(dir, env, 'show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean)).toEqual([TOOLING_COMMIT, 'ASSISTANT.md']);
    expect(status(ws)).toEqual([]);
  });

  it('a workspace whose user changed the example keeps it, and gets it back when it was deleted', async () => {
    const ws = await olderWorkspace();
    await prepare(ws);
    write(ws.dir, 'examples/connect/refresh.mjs', '#!/usr/bin/env node\n// mine now\n', 0o755);
    fs.rmSync(path.join(ws.dir, 'examples/connect/connect.mjs'));
    commitAll(ws.dir, ws.env, 'Make the example my own');
    const log = await prepare(ws);
    expect(read(ws.dir, 'examples/connect/refresh.mjs').toString()).toContain('mine now');
    expect(read(ws.dir, 'examples/connect/connect.mjs').equals(template('examples/connect/connect.mjs'))).toBe(true);
    expect(log.events.find((e) => e.event === 'tooling.kept')?.fields.path).toBe('examples/connect/refresh.mjs');
  });

  it('a tooling file that someone made before the template had one is left alone and named in the log; the other files come', async () => {
    const ws = await olderWorkspace();
    write(ws.dir, 'manual/storage.md', '# Where we keep things\n\nOur own notes.\n');
    commitAll(ws.dir, ws.env, 'Our own notes');

    const log = await prepare(ws);

    expect(read(ws.dir, 'manual/storage.md').toString()).toBe('# Where we keep things\n\nOur own notes.\n');
    expect(log.events.filter((e) => e.event === 'tooling.kept')).toEqual([
      expect.objectContaining({ level: 'warn', fields: expect.objectContaining({ path: 'manual/storage.md', reason: expect.stringContaining('changed since it was written') }) }),
    ]);
    const others = MANUAL.filter((rel) => rel !== 'manual/storage.md');
    expect(git(ws.dir, ws.env, 'show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean)).toEqual([TOOLING_COMMIT, 'AGENTS.md', 'ASSISTANT.md', 'bin/board', ...EXAMPLES, ...others]);
    for (const rel of others) expect(read(ws.dir, rel).equals(template(rel)), rel).toBe(true);
    expect(status(ws)).toEqual([]);

    // The next start leaves it alone again, says so again, and commits nothing.
    const head = git(ws.dir, ws.env, 'rev-parse', 'HEAD');
    const again = await prepare(ws);
    expect(git(ws.dir, ws.env, 'rev-parse', 'HEAD')).toBe(head);
    expect(again.events.filter((e) => e.event.startsWith('tooling.')).map((e) => [e.event, e.fields.path])).toEqual([['tooling.kept', 'manual/storage.md']]);
    expect(read(ws.dir, 'manual/storage.md').toString()).toContain('Our own notes.');
  });

  it('a workspace without the runner\'s record keeps a tooling file that is not the current version, and says so', async () => {
    const ws = committedByHand(templateWith({ 'manual/jobs.md': '# Jobs, as we wrote them\n' }));
    const log = await prepare(ws);
    expect(read(ws.dir, 'manual/jobs.md').toString()).toBe('# Jobs, as we wrote them\n');
    expect(log.events.filter((e) => e.event.startsWith('tooling.')).map((e) => [e.event, e.fields.path])).toEqual([['tooling.kept', 'manual/jobs.md']]);
    expect(log.events.find((e) => e.event === 'tooling.kept')?.fields.reason).toBe('changed since it was written; delete it and restart the workspace to get the current version');
    expect(git(ws.dir, ws.env, 'log', '--format=%s')).toBe('Initial board');
  });

  it('commits nothing but leaves the files when git cannot commit, and logs it', async () => {
    const ws = await olderWorkspace();
    fs.writeFileSync(path.join(ws.dir, '.git/index.lock'), ''); // another git process holds the index
    const log = memoryLogger();
    await prepareWorkspace({ dir: ws.dir, templateDir: TEMPLATE_DIR, hubUrl: HUB, git: ws.git, log });
    fs.rmSync(path.join(ws.dir, '.git/index.lock'));
    expect(log.has('tooling.commit-failed')).toBe(true);
    expect(read(ws.dir, 'AGENTS.md').equals(template('AGENTS.md'))).toBe(true);
    expect(git(ws.dir, ws.env, 'log', '--format=%s')).toBe('Initial board');
  });
});
