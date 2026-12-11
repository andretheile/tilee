// Git cannot be made to run something. Each trap below is set up the
// way an agent could set it up, in the repository's own config, its attribute files or the home
// folder, and points at a marker program that writes its name to a file. A control shows that plain
// git really runs the marker; then the runner's operations (the check after an assistant run, the
// status, add and commit after a builder run, the history, a published snapshot, a tooling commit,
// a restore) and a few git calls the runner never makes must leave the marker file empty.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git, driverNames } from '../src/git.ts';
import { AssistantCheck, STRAY_PARENT, strayName } from '../src/guard.ts';
import { prepareWorkspace } from '../src/init.ts';
import { restore, restoreWidget } from '../src/restore.ts';
import { historyBody } from '../src/widget-history.ts';
import { buildPublished } from '../src/snapshot.ts';
import { updateTooling } from '../src/tooling.ts';
import { MANY_PROCESSES_MS, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write, writeWorkspace } from './helpers.ts';

afterEach(cleanupTmp);

interface Ws {
  root: string;
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  first: string;
}

function workspace(): Ws {
  const root = tmpDir('git-trap-');
  const dir = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  fs.mkdirSync(dir);
  fs.mkdirSync(home);
  const env = gitEnv(home, { XDG_CONFIG_HOME: path.join(home, '.config') });
  initRepo(dir, env);
  writeWorkspace(dir);
  write(dir, '.git/info/exclude', '/memory/\n'); // as the runner sets it up (tooling.ts)
  return { root, dir, home, env, first: commitAll(dir, env, 'Initial') };
}

/** A marker program: it notes its name and arguments; `pass` makes it copy stdin to stdout, as a filter. */
function program(ws: Ws, name: string, pass = false): string {
  const file = path.join(ws.root, 'bin', name);
  write(ws.root, `bin/${name}`, `#!/bin/sh\necho "${name} $*" >> '${path.join(ws.root, 'marker')}'\n${pass ? 'exec cat\n' : 'exit 0\n'}`, 0o755);
  return file;
}
const markers = (ws: Ws) => (fs.existsSync(path.join(ws.root, 'marker')) ? fs.readFileSync(path.join(ws.root, 'marker'), 'utf8').split('\n').filter(Boolean) : []);
const clearMarkers = (ws: Ws) => fs.rmSync(path.join(ws.root, 'marker'), { force: true });
const config = (ws: Ws, key: string, value: string) => git(ws.dir, ws.env, 'config', key, value);
/** Plain git, as the agent would run it: no protection. Its exit status does not matter. */
const plain = (ws: Ws, ...args: string[]) => {
  const env = { ...ws.env };
  for (const key of ['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_PAGER', 'GIT_EXTERNAL_DIFF', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'GIT_ALLOW_PROTOCOL']) delete env[key];
  return spawnSync('git', args, { cwd: ws.dir, env, input: '', timeout: 15_000 });
};
/** Gives a file new content of the same size, so that only reading it shows the change. */
const touchContent = (ws: Ws) => write(ws.dir, 'widgets/notes/index.html', '<!doctype html><p>NOTES</p>');
/** The status of the workspace folder itself, whatever core.worktree says. */
const statusOf = (ws: Ws) =>
  spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: ws.dir, env: { ...ws.env, GIT_DIR: path.join(ws.dir, '.git'), GIT_WORK_TREE: ws.dir }, encoding: 'utf8' }).stdout.trim();

const HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-checkout', 'reference-transaction', 'post-index-change', 'pre-auto-gc', 'post-rewrite'];

interface Trap {
  what: string;
  arm(ws: Ws): void;
  /** Shows with plain git that the trap is real; null where git cannot be made to show it here. */
  control: ((ws: Ws) => void) | null;
}

const TRAPS: Trap[] = [
  {
    what: 'a file-system monitor',
    arm: (ws) => config(ws, 'core.fsmonitor', program(ws, 'fsmonitor')),
    control: (ws) => plain(ws, 'status'),
  },
  {
    what: 'hooks in .git/hooks',
    arm: (ws) => {
      for (const hook of HOOKS) write(ws.dir, `.git/hooks/${hook}`, fs.readFileSync(program(ws, hook), 'utf8'), 0o755);
    },
    control: (ws) => plain(ws, 'commit', '--allow-empty', '-m', 'x'),
  },
  {
    what: 'hooks from core.hooksPath',
    arm: (ws) => {
      for (const hook of HOOKS) program(ws, hook);
      config(ws, 'core.hooksPath', path.join(ws.root, 'bin'));
    },
    control: (ws) => plain(ws, 'commit', '--allow-empty', '-m', 'x'),
  },
  {
    what: 'a clean and a smudge filter, marked as required',
    arm: (ws) => {
      write(ws.dir, '.gitattributes', '* filter=trap\n');
      config(ws, 'filter.trap.clean', program(ws, 'clean', true));
      config(ws, 'filter.trap.smudge', program(ws, 'smudge', true));
      config(ws, 'filter.trap.required', 'true');
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'a long-running process filter',
    arm: (ws) => {
      write(ws.dir, '.gitattributes', '* filter=trap\n');
      config(ws, 'filter.trap.process', program(ws, 'process'));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'a filter named in .git/info/attributes, with a name git cannot take as -c',
    arm: (ws) => {
      write(ws.dir, '.git/info/attributes', '* filter=a=b\n');
      git(ws.dir, ws.env, 'config', 'filter.a=b.clean', program(ws, 'info-clean', true));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'an external diff program',
    arm: (ws) => {
      config(ws, 'diff.external', program(ws, 'external-diff'));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'diff'),
  },
  {
    what: 'a diff driver with a command',
    arm: (ws) => {
      write(ws.dir, '.gitattributes', '* diff=trap\n');
      config(ws, 'diff.trap.command', program(ws, 'diff-command'));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'diff'),
  },
  {
    what: 'textconv',
    arm: (ws) => {
      write(ws.dir, '.gitattributes', '* diff=trap\n');
      config(ws, 'diff.trap.textconv', program(ws, 'textconv'));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'diff'),
  },
  {
    what: 'a merge driver and a merge tool',
    arm: (ws) => {
      write(ws.dir, '.gitattributes', '* merge=trap\n');
      config(ws, 'merge.trap.driver', `${program(ws, 'merge-driver')} %O %A %B`);
      config(ws, 'merge.tool', 'trap');
      config(ws, 'mergetool.trap.cmd', program(ws, 'merge-tool'));
      git(ws.dir, ws.env, 'add', '.gitattributes');
      git(ws.dir, ws.env, 'commit', '-qm', 'Attributes');
      git(ws.dir, ws.env, 'checkout', '-qb', 'side');
      write(ws.dir, 'board.json', '{"side":true}');
      git(ws.dir, ws.env, 'commit', '-qam', 'Side');
      git(ws.dir, ws.env, 'checkout', '-q', 'main');
      write(ws.dir, 'board.json', '{"main":true}');
      git(ws.dir, ws.env, 'commit', '-qam', 'Main');
    },
    control: (ws) => {
      plain(ws, 'merge', 'side');
      plain(ws, 'merge', '--abort');
    },
  },
  {
    what: 'the editor',
    arm: (ws) => {
      config(ws, 'core.editor', program(ws, 'editor'));
      config(ws, 'sequence.editor', program(ws, 'sequence-editor'));
    },
    control: (ws) => plain(ws, 'commit', '--allow-empty'),
  },
  {
    // Git starts a pager only when its output is a terminal; the runner's never is, and it passes --no-pager.
    what: 'the pager',
    arm: (ws) => {
      config(ws, 'core.pager', program(ws, 'pager'));
      for (const command of ['log', 'show', 'diff', 'status']) config(ws, `pager.${command}`, program(ws, `pager-${command}`));
    },
    control: null,
  },
  {
    what: 'commit signing and signature checks',
    arm: (ws) => {
      config(ws, 'commit.gpgSign', 'true');
      config(ws, 'tag.gpgSign', 'true');
      config(ws, 'log.showSignature', 'true');
      config(ws, 'gpg.program', program(ws, 'gpg'));
      // HEAD becomes a commit that carries a signature, so that showing it would check it.
      const [headers, ...message] = git(ws.dir, ws.env, 'cat-file', 'commit', 'HEAD').split('\n\n');
      const signed = `${headers}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\n${message.join('\n\n')}\n`;
      const sha = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: ws.dir, env: ws.env, input: signed, encoding: 'utf8' }).stdout.trim();
      git(ws.dir, ws.env, 'update-ref', 'HEAD', sha);
    },
    control: (ws) => {
      plain(ws, 'log', '-1');
      plain(ws, 'commit', '--allow-empty', '-m', 'x');
    },
  },
  {
    what: 'credential helpers, askpass and the ssh command',
    arm: (ws) => {
      config(ws, 'credential.helper', program(ws, 'credential'));
      config(ws, 'core.askPass', program(ws, 'askpass'));
      config(ws, 'core.sshCommand', program(ws, 'ssh'));
      config(ws, 'remote.origin.url', 'ssh://example.invalid/board.git');
    },
    control: (ws) => plain(ws, 'ls-remote', 'origin'),
  },
  {
    what: 'a config file included from outside the repository',
    arm: (ws) => {
      write(ws.root, 'included.gitconfig', `[core]\n\tfsmonitor = ${program(ws, 'included-fsmonitor')}\n[filter "inc"]\n\tclean = ${program(ws, 'included-clean', true)}\n`);
      write(ws.dir, '.gitattributes', '* filter=inc\n');
      config(ws, 'include.path', path.join(ws.root, 'included.gitconfig'));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'an attribute file outside the repository (core.attributesFile)',
    arm: (ws) => {
      write(ws.root, 'outside-attributes', '* filter=outside\n');
      config(ws, 'core.attributesFile', path.join(ws.root, 'outside-attributes'));
      config(ws, 'filter.outside.clean', program(ws, 'outside-clean', true));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'the global attribute file in the home folder',
    arm: (ws) => {
      write(ws.home, '.config/git/attributes', '* filter=home\n');
      git(ws.dir, ws.env, 'config', '--global', 'filter.home.clean', program(ws, 'home-clean', true));
      touchContent(ws);
    },
    control: (ws) => plain(ws, 'add', '--all'),
  },
  {
    what: 'a nested repository with a filter and a file-system monitor of its own',
    arm: (ws) => {
      const sub = path.join(ws.dir, 'widgets', 'sub');
      fs.mkdirSync(sub, { recursive: true });
      initRepo(sub, ws.env);
      write(sub, 'a.txt', 'a');
      git(sub, ws.env, 'add', 'a.txt');
      git(sub, ws.env, 'commit', '-qm', 'Sub');
      write(sub, '.gitattributes', '* filter=sub\n');
      git(sub, ws.env, 'config', 'filter.sub.clean', program(ws, 'sub-clean', true));
      git(sub, ws.env, 'config', 'core.fsmonitor', program(ws, 'sub-fsmonitor'));
      git(sub, ws.env, 'read-tree', 'HEAD'); // no stat data: a status there has to read every file
      git(ws.dir, ws.env, 'add', 'widgets/sub');
      git(ws.dir, ws.env, 'commit', '-qm', 'Nested repository');
    },
    control: (ws) => plain(ws, 'status'),
  },
];

/** What the runner does with a repository, in the order a day might bring it. */
async function runnerOperations(ws: Ws): Promise<void> {
  const g = new Git(ws.dir, ws.env);
  // An assistant run that changes a widget, adds a file and commits by itself; the check after it.
  const check = await AssistantCheck.begin(g, 'run_trap');
  write(ws.dir, 'widgets/notes/index.html', '<p>changed by the run</p>');
  write(ws.dir, 'widgets/notes/extra.html', '<p>new</p>');
  await g.commitAll('Agent commit');
  const outcome = await check.finish();
  expect(outcome.reverted).toEqual(expect.arrayContaining(['widgets/notes/extra.html', 'widgets/notes/index.html']));
  expect(outcome.undo).not.toBeNull();
  // A builder run: status, then add and commit.
  write(ws.dir, 'widgets/clock/index.html', '<p>clock</p>');
  write(ws.dir, 'widgets/clock/widget.json', '{"version":1,"title":"Clock"}');
  expect(await g.isDirty()).toBe(true);
  expect(await g.commitAll('Add a clock')).toBe(true);
  const head = (await g.head())!;
  expect((await g.history(20, head)).map((c) => c.message)).toContain('Add a clock');
  const published = await buildPublished(g, head);
  expect(Object.keys(published.snapshot.files)).toContain('widgets/clock/index.html');
  // The tooling commit on start, and a restore with uncommitted work.
  const template = path.join(ws.root, 'template');
  write(template, 'AGENTS.md', '# Rules\n');
  expect((await updateTooling({ dir: ws.dir, templateDir: template, git: g, log: memoryLogger() })).commit).not.toBeNull();
  write(ws.dir, 'scratch.txt', 'uncommitted');
  expect(await restore(g, ws.first)).toMatchObject({ ok: true });
  // Each widget's own history, and a restore of one widget with uncommitted work.
  const now = (await g.head())!;
  const body = await historyBody(g, now, await g.history(200, now));
  expect(body.widgets?.notes?.length).toBeGreaterThan(0);
  write(ws.dir, 'widgets/notes/index.html', '<p>uncommitted again</p>');
  expect(await restoreWidget(g, 'notes', body.widgets!.notes!.at(-1)!.sha)).toMatchObject({ ok: true });
}

/** Calls the runner never makes, each of which would start the trap's program in plain git. */
async function everyCall(ws: Ws): Promise<void> {
  const g = new Git(ws.dir, ws.env);
  touchContent(ws);
  for (const args of [['status'], ['diff'], ['diff', 'HEAD'], ['log', '-p', '-2'], ['show', 'HEAD'], ['add', '--all'], ['commit', '-m', 'x'], ['commit', '--allow-empty'], ['ls-remote', 'origin'], ['merge', 'side'], ['merge', '--abort'], ['checkout', '-q', '--', '.']]) {
    await g.run(args);
  }
}

describe('git cannot be made to run a program', () => {
  for (const trap of TRAPS) {
    it(`${trap.what}: never from the runner`, { timeout: MANY_PROCESSES_MS }, async () => {
      if (trap.control) {
        const control = workspace();
        trap.arm(control);
        clearMarkers(control);
        trap.control(control);
        expect(markers(control), 'plain git runs the trap').not.toEqual([]);
      }
      const ws = workspace();
      trap.arm(ws);
      clearMarkers(ws);
      await runnerOperations(ws);
      expect(markers(ws)).toEqual([]);
      await everyCall(ws);
      expect(markers(ws)).toEqual([]);
    });
  }

  it('a first start copies no template that the home folder names', async () => {
    const ws = workspace();
    const templates = path.join(ws.root, 'templates');
    write(templates, 'hooks/post-commit', fs.readFileSync(program(ws, 'template-hook'), 'utf8'), 0o755);
    write(templates, 'info/attributes', '* filter=tpl\n');
    git(ws.dir, ws.env, 'config', '--global', 'init.templateDir', templates);
    git(ws.dir, ws.env, 'config', '--global', 'filter.tpl.clean', program(ws, 'template-clean', true));
    const fresh = path.join(ws.root, 'fresh');
    const template = path.join(ws.root, 'board-template');
    writeWorkspace(template);
    await prepareWorkspace({ dir: fresh, templateDir: template, hubUrl: 'http://hub:4400', git: new Git(fresh, ws.env), log: memoryLogger() });
    expect(fs.existsSync(path.join(fresh, '.git', 'hooks', 'post-commit'))).toBe(false);
    expect(fs.existsSync(path.join(fresh, '.git', 'info', 'attributes'))).toBe(false);
    expect(git(fresh, ws.env, 'log', '--format=%s')).toBe('Initial board');
    expect(markers(ws)).toEqual([]);
  });

  it('no caller can give git a setting of its own or a variable that changes where it looks', async () => {
    const ws = workspace();
    const g = new Git(ws.dir, { ...ws.env, GIT_DIR: path.join(ws.root, 'elsewhere'), GIT_EXTERNAL_DIFF: program(ws, 'env-diff'), GIT_SSH_COMMAND: program(ws, 'env-ssh'), PAGER: program(ws, 'env-pager') });
    await expect(g.run(['-c', 'core.hooksPath=.git/hooks', 'commit', '-m', 'x'])).rejects.toThrow('no setting but an identity');
    await expect(g.run(['status'], undefined, { GIT_DIR: '/tmp' })).rejects.toThrow('take no GIT_DIR');
    touchContent(ws);
    expect(await g.head()).toBe(ws.first);
    await g.run(['diff']);
    await g.run(['fetch', 'ssh://example.invalid/x']);
    expect(markers(ws)).toEqual([]);
  });

  it('reads driver names with any characters from git config output', () => {
    const out = 'filter.a=b c.clean\n/x\0diff.external\n/y\0diff.Trap.textconv\n/z\0merge.m.n.driver\n/w\0filter.only\0core.x\n1\0';
    expect(driverNames(out)).toEqual([['filter', 'a=b c'], ['diff', 'Trap'], ['merge', 'm.n']]);
  });
});

describe('the check after an assistant run finds every new file, whatever the run did to the ignore rules', () => {
  const NEW = ['widgets/evil/index.html', 'widgets/evil/widget.json', 'widgets/notes/extra.html'];
  const hide: Array<[string, (ws: Ws) => string[]]> = [
    ['core.excludesFile in .git/config', (ws) => {
      write(ws.root, 'outside-ignore', 'widgets/evil/\nextra.html\n');
      config(ws, 'core.excludesFile', path.join(ws.root, 'outside-ignore'));
      return [];
    }],
    ['the global ignore file in the home folder', (ws) => {
      write(ws.home, '.config/git/ignore', 'widgets/evil/\nextra.html\n');
      return [];
    }],
    ['.git/info/exclude', (ws) => {
      fs.appendFileSync(path.join(ws.dir, '.git/info/exclude'), 'widgets/evil/\nextra.html\n');
      return [];
    }],
    ['new .gitignore files that ignore themselves', (ws) => {
      write(ws.dir, 'widgets/evil/.gitignore', '*\n');
      write(ws.dir, 'widgets/notes/.gitignore', '*\n');
      return ['widgets/evil/.gitignore', 'widgets/notes/.gitignore'];
    }],
    ['a changed .gitignore', (ws) => {
      fs.appendFileSync(path.join(ws.dir, '.gitignore'), 'widgets/evil/\nextra.html\n');
      return ['.gitignore'];
    }],
    ['core.worktree pointing at a copy of the folder as it was', (ws) => {
      const copy = path.join(ws.root, 'copy');
      fs.cpSync(ws.dir, copy, { recursive: true, filter: (src) => path.basename(src) !== '.git' });
      config(ws, 'core.worktree', copy);
      return [];
    }],
  ];

  for (const [how, arm] of hide) {
    it(`hidden by ${how}`, { timeout: MANY_PROCESSES_MS }, async () => {
      const ws = workspace();
      write(ws.dir, 'node_modules/kept.js', 'ignored before the run');
      const g = new Git(ws.dir, ws.env);
      const check = await AssistantCheck.begin(g, 'run_hide');
      const extra = arm(ws);
      for (const rel of NEW) write(ws.dir, rel, 'planted');
      const outcome = await check.finish();
      expect(outcome.reverted).toEqual([...NEW, ...extra].sort());
      for (const rel of NEW) {
        expect(fs.existsSync(path.join(ws.dir, rel))).toBe(false);
        expect(fs.readFileSync(path.join(ws.dir, STRAY_PARENT, strayName('run_hide'), rel), 'utf8')).toBe('planted');
      }
      expect(fs.readFileSync(path.join(ws.dir, 'node_modules/kept.js'), 'utf8')).toBe('ignored before the run');
      expect(statusOf(ws)).toBe('');
    });
  }

  it('puts back .git/info/attributes, so that a conversion it adds cannot hide a change', async () => {
    const ws = workspace();
    const original = '<!doctype html>\n<p>notes</p>\n';
    write(ws.dir, 'widgets/notes/index.html', original);
    commitAll(ws.dir, ws.env, 'Lines');
    const g = new Git(ws.dir, ws.env);
    const check = await AssistantCheck.begin(g, 'run_attr');
    // With "text", git would store the CRLF version as the same blob: the change would not show.
    write(ws.dir, '.git/info/attributes', '* text\n');
    write(ws.dir, 'widgets/notes/index.html', original.replace(/\n/g, '\r\n'));
    const outcome = await check.finish();
    expect(fs.existsSync(path.join(ws.dir, '.git/info/attributes'))).toBe(false);
    expect(outcome.reverted).toEqual(['widgets/notes/index.html']);
    expect(fs.readFileSync(path.join(ws.dir, 'widgets/notes/index.html'), 'utf8')).toBe(original);
  });
});
