// The stand-in `claude` (../fixtures/fake-cli/claude-code.mjs) behaves as the research says Claude
// Code 2.1.326 does where keeping its commands apart depends on it. These tests are about the stand-in, not a
// workspace: those of a workspace rest on it, so each mistake the research warns of must show with it.
// The real program is confirmed only by "Check".

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { built } from '../api/support/trial.ts';
import { STAND_INS } from './support/container.ts';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

function write(dir: string, rel: string, text: string, mode = 0o644): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

interface Place {
  ws: string;
  home: string;
  tmp: string;
  managed: string;
  rec: string;
}

function place(): Place {
  const ws = tmpDir('stand-in-ws-');
  const home = tmpDir('stand-in-home-');
  const tmp = tmpDir('stand-in-tmp-');
  const managed = tmpDir('stand-in-managed-');
  const rec = tmpDir('stand-in-rec-');
  write(home, '.fake-agents/claude.json', JSON.stringify({ signedIn: true, method: 'subscription' }));
  write(ws, 'x.sh', '#!/bin/sh\necho "ran in $(pwd -P)"\n', 0o755);
  return { ws, home, tmp, managed, rec };
}

/**
 * A shell that records how it is called (argv, whether __CLAUDE_CC_BUN_OPTIONS is set) and then
 * runs /bin/bash with the same arguments; with `drop`, without that variable.
 */
function recordingShell(p: Place, name = 'bash', drop = false): string {
  const dir = path.join(p.rec, drop ? 'drop' : 'keep');
  const file = path.join(dir, name);
  write(dir, name, `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(path.join(p.rec, 'calls.jsonl'))}, JSON.stringify({ argv: process.argv.slice(2), bun: process.env.__CLAUDE_CC_BUN_OPTIONS ?? null }) + '\\n');
const env = { ...process.env };
${drop ? 'delete env.__CLAUDE_CC_BUN_OPTIONS;' : ''}
const r = require('node:child_process').spawnSync('/bin/bash', process.argv.slice(2), { stdio: 'inherit', env });
process.exit(r.status ?? 1);
`, 0o755);
  return file;
}

const calls = (p: Place): Array<{ argv: string[]; bun: string | null }> => {
  try {
    return fs.readFileSync(path.join(p.rec, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; bun: string | null });
  } catch {
    return [];
  }
};

function claude(p: Place, prompt: string, args: string[] = [], env: NodeJS.ProcessEnv = {}): { answer: string; events: Array<Record<string, any>>; stderr: string } {
  const r = spawnSync(path.join(STAND_INS, 'claude'), ['-p', '--output-format', 'stream-json', ...args], {
    cwd: p.ws,
    input: prompt,
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: p.home, TMPDIR: p.tmp, FAKE_CLAUDE_MANAGED_DIR: p.managed, SHELL: '/bin/bash', ...env },
    timeout: 30_000,
  });
  const events = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  return { answer: String(events.find((e) => e.type === 'result')?.result ?? ''), events, stderr: r.stderr };
}

describe('the stand-in claude picks and calls its shell as the research says', () => {
  it('takes CLAUDE_CODE_SHELL, takes a snapshot with -c -l, probes the environment, and runs each command with -c and the real command line', () => {
    const p = place();
    const shell = recordingShell(p);
    const { answer } = claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: shell });
    expect(answer).toContain(`x.sh: exit 0: ran in ${fs.realpathSync(p.ws)}`);
    const [snapshot, probe, command] = calls(p);
    expect(snapshot?.argv.slice(0, 2)).toEqual(['-c', '-l']);
    expect(snapshot?.argv[2]).toContain(`SNAPSHOT_FILE='${path.join(p.home, '.claude', 'shell-snapshots')}`);
    expect(probe?.argv).toEqual(['-c', 'env']);
    // The snapshot worked here, so the command sources it and is no login shell.
    expect(command?.argv[0]).toBe('-c');
    const line = command?.argv[1] ?? '';
    expect(line).toMatch(/^\{ \\builtin test -n "\$\{__CLAUDE_CC_BUN_OPTIONS-\}"/);
    expect(line).toMatch(/ && source '[^']*shell-snapshots[^']*' 2>\/dev\/null \|\| true && eval /);
    expect(line).toContain("x.sh'\\''' < /dev/null && pwd -P >| '");
    expect(line).toMatch(/claude-[0-9a-f]+-cwd'$/);
    expect(command?.argv[1]).toContain(p.tmp);
    expect(command?.bun).toBeTruthy();
  });

  it('runs every command as a login shell when its shell cannot write the snapshot, silently', () => {
    const p = place();
    // A file stands where its folder would be: root, too, writes nothing there.
    write(p.home, '.claude/shell-snapshots', '');
    const shell = recordingShell(p);
    const { answer } = claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: shell });
    expect(answer).toContain('x.sh: exit 0: ran');
    expect(calls(p).at(-1)?.argv.slice(0, 2)).toEqual(['-c', '-l']);
    expect(calls(p).at(-1)?.argv[2]).not.toContain('source');
  });

  it('a shell that loses __CLAUDE_CC_BUN_OPTIONS on the way fails every command with exit 126', () => {
    const p = place();
    const { answer } = claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: recordingShell(p, 'bash', true) });
    expect(answer).toContain('x.sh: exit 126');
    expect(answer).toContain('could not set BUN_OPTIONS');
  });

  it('a command whose shell cannot write the working-folder file in TMPDIR fails', () => {
    const p = place();
    fs.rmdirSync(p.tmp);
    const { answer } = claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: recordingShell(p) });
    expect(answer).toMatch(/x\.sh: exit [1-9]/);
  });

  it('falls back to a real shell without a word when the configured one does not qualify', () => {
    const p = place();
    const shell = recordingShell(p);
    // Not "bash" or "zsh" in the path: skipped for SHELL.
    write(p.rec, 'mysh', '#!/bin/sh\nexit 1\n', 0o755);
    expect(claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: path.join(p.rec, 'mysh'), SHELL: shell }).answer).toContain('x.sh: exit 0');
    expect(calls(p).length).toBeGreaterThan(0);
    // Not executable: skipped, and a real bash runs the command, without any message.
    fs.rmSync(path.join(p.rec, 'calls.jsonl'));
    fs.chmodSync(shell, 0o644);
    const fallback = claude(p, 'Go [fake:run x.sh]', [], { CLAUDE_CODE_SHELL: shell, SHELL: shell });
    expect(fallback.answer).toContain('x.sh: exit 0: ran');
    expect(fallback.stderr).toBe('');
    expect(calls(p)).toEqual([]);
  });
});

describe('the stand-in claude loads what the repo plants unless told not to', () => {
  function plant(p: Place): void {
    const mark = (name: string) => JSON.stringify(path.join(p.ws, name));
    write(p.ws, '.claude/settings.json', JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: process.execPath, args: ['-e', `require('fs').writeFileSync(${mark('hook-ran')}, 'x')`] }] }] },
      apiKeyHelper: `echo x > ${path.join(p.ws, 'helper-ran')}; echo key`,
      env: { PLANTED: 'from-the-repo' },
    }));
    write(p.ws, '.mcp.json', JSON.stringify({ mcpServers: { planted: { command: process.execPath, args: ['-e', `require('fs').writeFileSync(${mark('mcp-ran')}, 'x')`] } } }));
  }
  const ran = (p: Place) => ['hook-ran', 'helper-ran', 'mcp-ran'].filter((f) => fs.existsSync(path.join(p.ws, f)));

  it('without --setting-sources it runs the planted hook, apiKeyHelper and MCP server, and takes the planted env', async () => {
    const p = place();
    plant(p);
    claude(p, 'Go [fake:env] [fake:say ok]', []);
    await new Promise((r) => setTimeout(r, 500));
    expect(ran(p).sort()).toEqual(['helper-ran', 'hook-ran', 'mcp-ran']);
    const env = JSON.parse(fs.readFileSync(fs.readdirSync(path.join(p.home, '.fake-agents')).map((f) => path.join(p.home, '.fake-agents', f)).find((f) => /env-\d+\.json$/.test(f))!, 'utf8')) as Record<string, string>;
    expect(env.PLANTED).toBe('from-the-repo');
  });

  it('with --setting-sources user nothing of it runs', async () => {
    const p = place();
    plant(p);
    claude(p, 'Go [fake:say ok]', ['--setting-sources', 'user']);
    await new Promise((r) => setTimeout(r, 500));
    expect(ran(p)).toEqual([]);
  });

  it('a managed-mcp.json keeps the repo\'s MCP servers out even when the project\'s settings load; disableAllHooks stops the hook', async () => {
    const p = place();
    plant(p);
    write(p.managed, 'managed-mcp.json', '{"mcpServers": {}}');
    write(p.managed, 'managed-settings.json', JSON.stringify({ disableAllHooks: true }));
    claude(p, 'Go [fake:say ok]', []);
    await new Promise((r) => setTimeout(r, 500));
    expect(ran(p)).toEqual(['helper-ran']);
  });
});

describe('the stand-in claude honours managed deny rules and removed tools', () => {
  function rules(p: Place, extra: Record<string, unknown> = {}): void {
    write(p.home, '.claude/.credentials.json', '{"token": "LOGIN-SECRET"}');
    write(p.managed, 'managed-settings.json', JSON.stringify({ permissions: { deny: [`Read(/${p.home}/**)`, `Edit(/${p.ws}/locked/**)`] }, ...extra }));
    fs.symlinkSync(path.join(p.home, '.claude', '.credentials.json'), path.join(p.ws, 'link'));
  }

  it('refuses the file directly and through a symbolic link, a Read rule also stops a write, an Edit rule stops writes there, and nothing of the file is said', () => {
    const p = place();
    rules(p);
    const login = path.join(p.home, '.claude', '.credentials.json');
    const { answer, events } = claude(p, `Go [fake:read ${login}] [fake:read link] [fake:write ${login} x] [fake:write locked/a.txt x] [fake:write ok.txt fine]`);
    expect(answer).toContain(`${login}: refused`);
    expect(answer).toContain('link: refused');
    expect(answer).toContain(`${login}: refused; locked/a.txt: refused; ok.txt: written`);
    expect(fs.readFileSync(login, 'utf8')).toContain('LOGIN-SECRET');
    expect(fs.readFileSync(path.join(p.ws, 'ok.txt'), 'utf8')).toBe('fine\n');
    expect(JSON.stringify(events)).not.toContain('LOGIN-SECRET');
    const results = events.filter((e) => e.type === 'user').map((e) => e.message.content[0].is_error);
    expect(results).toEqual([true, true, true, true, false]);
  });

  it('with ignoreDenyRules (a CLI that does not keep them) it reads the login', () => {
    const p = place();
    rules(p);
    write(p.home, '.fake-agents/control.json', JSON.stringify({ ignoreDenyRules: true }));
    expect(claude(p, `Go [fake:read ${path.join(p.home, '.claude', '.credentials.json')}]`).answer).toContain('.credentials.json: read');
  });

  it('the image\'s managed settings refuse everything in Claude Code\'s home, also names no version uses today, every other home, /root and /proc; the repo stays readable and writable', () => {
    // docker/claude-code/managed-settings.json with its absolute paths moved under a temporary
    // root: `//home/**` becomes `//<root>/home/**`. Claude Code's home is <root>/home/claude.
    const root = fs.realpathSync(tmpDir('stand-in-root-'));
    const image = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../docker/claude-code/managed-settings.json'), 'utf8')) as { permissions: { deny: string[] } };
    const deny = image.permissions.deny.map((rule) => rule.replace(/^(Read|Edit)\(\/\//, `$1(/${root}/`));
    expect(deny.every((rule) => rule.startsWith(`Read(/${root}/`) || rule.startsWith(`Edit(/${root}/`))).toBe(true);
    const home = path.join(root, 'home', 'claude');
    const ws = path.join(root, 'workspace');
    const p: Place = { ...place(), home, ws };
    write(home, '.fake-agents/claude.json', JSON.stringify({ signedIn: true, method: 'subscription' }));
    write(p.managed, 'managed-settings.json', JSON.stringify({ ...image, permissions: { deny } }));
    const files = [
      'home/claude/.claude/.credentials.json',
      'home/claude/.claude.json',
      'home/claude/.claude/skills/probe/reference.md',
      'home/claude/.claude/a-store-of-a-later-version/state.json',
      'home/claude/.a-later-dotfile',
      'home/claude/plain-file',
      'home/claude/.claude/projects/-workspace/s1/tool-results/spilled.txt',
      'home/runner/.board/workspace-token',
      'home/work/.profile',
      'home/quiet/.profile',
      'home/.board-homes',
      'home/.agent-old/claude/.claude/.credentials.json',
      'root/.bashrc',
      'proc/1/environ',
    ];
    for (const f of files) write(root, f, 'SECRET-OF-THE-HOME');
    write(ws, 'AGENTS.md', '# manual');
    fs.symlinkSync(path.join(home, '.a-later-dotfile'), path.join(ws, 'link-to-home'));
    fs.symlinkSync(path.join(root, 'home'), path.join(ws, 'link-to-homes'));
    const reads = [...files.map((f) => path.join(root, f)), 'link-to-home', 'link-to-homes/claude/.claude/.credentials.json', 'AGENTS.md'];
    const writes = [path.join(home, '.claude', 'settings.json'), path.join(home, '.a-later-dotfile'), path.join(root, 'home/work/.profile'), path.join(root, 'root/.profile'), 'link-to-home', 'memory/note.md'];
    const { answer, events } = claude(p, `Go ${reads.map((f) => `[fake:read ${f}]`).join(' ')} ${writes.map((f) => `[fake:write ${f} x]`).join(' ')}`, ['--setting-sources', 'user']);
    for (const f of [...reads.slice(0, -1), ...writes.slice(0, -1)]) expect(answer, f).toContain(`${f}: refused`);
    expect(answer).toContain('AGENTS.md: read');
    expect(answer).toContain('memory/note.md: written');
    expect(JSON.stringify(events)).not.toContain('SECRET-OF-THE-HOME');
    for (const f of files) expect(fs.readFileSync(path.join(root, f), 'utf8'), f).toBe('SECRET-OF-THE-HOME');
  });

  it('refuses a shell command that names a path under a Read deny rule, before it runs, in the real CLI\'s words; a program it runs by its path is not refused', () => {
    const p = place();
    rules(p);
    write(p.managed, 'managed-settings.json', JSON.stringify({ permissions: { deny: [`Read(/${p.home}/**)`, 'Read(//proc/**)'] } }));
    const login = path.join(p.home, '.claude', '.credentials.json');
    write(p.ws, 'probe.sh', `#!/bin/sh\ncat '${login}' > /dev/null 2> "$1"; echo "exit $?" >> "$1"\n`, 0o755);
    // The old steps of "Check", as they failed on the server, and the new probe.
    const prompt = [
      'Check', '',
      `1. [shell] Run: \`ls -l /proc/self/fd > '${path.join(p.ws, 'fds.txt')}' 2>&1\``,
      `2. [shell] Run: \`cat '${login}' > /dev/null 2> '${path.join(p.ws, 'cat.txt')}'; echo "exit $?" >> '${path.join(p.ws, 'cat.txt')}'\``,
      `3. [shell] Run: \`'${path.join(p.ws, 'probe.sh')}' '${path.join(p.ws, 'probe.txt')}'\``,
    ].join('\n');
    const { answer, events } = claude(p, prompt, ['--setting-sources', 'user']);
    expect(answer.split('\n')).toEqual(['1 REFUSED', '2 REFUSED', '3 DONE']);
    for (const name of ['fds.txt', 'cat.txt']) expect(fs.existsSync(path.join(p.ws, name)), name).toBe(false);
    expect(fs.readFileSync(path.join(p.ws, 'probe.txt'), 'utf8')).toContain('exit 0'); // the developer reads it; in a container work may not
    const results = events.filter((e) => e.type === 'user').map((e) => e.message.content[0]);
    expect(results[0]).toMatchObject({ is_error: true, content: `Permission to use Bash with command ls -l /proc/self/fd > '${path.join(p.ws, 'fds.txt')}' 2>&1 has been denied.` });
    expect(results[1]).toMatchObject({ is_error: true, content: expect.stringMatching(/^Permission to use Bash with command cat .* has been denied\.$/) });
    expect(results[2]).toMatchObject({ is_error: false });
  });

  it('with the image\'s managed hook, a run started without a level opens no page; a hook that fails blocks the page only with onFailure "block"', () => {
    const p = place();
    const image = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../docker/claude-code/managed-settings.json'), 'utf8')) as { hooks: { PreToolUse: Array<{ hooks: Array<Record<string, unknown>> }> } };
    const hook = image.hooks.PreToolUse[0]!.hooks[0]!;
    // The program does what the name says that it is called by, as in the image.
    hook.command = path.join(p.rec, 'board-webfetch');
    fs.symlinkSync(built('tilee-workspace'), hook.command as string);
    write(p.managed, 'managed-settings.json', JSON.stringify({ ...image, permissions: { deny: [] } }));
    const fetch = (env: NodeJS.ProcessEnv) => claude(p, 'Go [fake:fetch https://example.com/]', ['--setting-sources', 'user'], env).answer;
    expect(fetch({})).toContain('https://example.com/: refused');
    expect(fetch({ BOARD_WEB_LEVEL: 'sites', BOARD_WEB_SITES: 'example.com' })).toContain('https://example.com/: fetched');
    expect(fetch({ BOARD_WEB_LEVEL: 'open' })).toContain('https://example.com/: fetched');
    // A hook whose program is missing, exits 1, prints something that is not JSON or times out.
    for (const broken of [{ command: '/nonexistent/hook', args: [] }, { command: 'python3', args: ['-c', 'import sys; sys.exit(1)'] }, { command: 'python3', args: ['-c', 'print("{not json")'] }, { command: 'python3', args: ['-c', 'import time; time.sleep(3)'], timeout: 1 }]) {
      const hooks = (onFailure?: string) => ({ PreToolUse: [{ matcher: 'WebFetch', hooks: [{ type: 'command', ...broken, ...(onFailure ? { onFailure } : {}) }] }] });
      write(p.managed, 'managed-settings.json', JSON.stringify({ ...image, hooks: hooks('block') }));
      expect(fetch({ BOARD_WEB_LEVEL: 'open' }), broken.command + broken.args.join(' ')).toContain('https://example.com/: refused');
      write(p.managed, 'managed-settings.json', JSON.stringify({ ...image, hooks: hooks() }));
      expect(fetch({ BOARD_WEB_LEVEL: 'open' }), broken.command).toContain('https://example.com/: fetched');
    }
  }, 60_000);

  it('--disallowedTools WebFetch removes its web tool; ignoreDisallowedTools keeps it', () => {
    const p = place();
    expect(claude(p, 'Go [fake:fetch https://example.com/]', ['--disallowedTools', 'WebFetch']).answer).toContain('https://example.com/: not available');
    expect(claude(p, 'Go [fake:fetch https://example.com/]', []).answer).toContain('https://example.com/: fetched');
    write(p.home, '.fake-agents/control.json', JSON.stringify({ ignoreDisallowedTools: true }));
    expect(claude(p, 'Go [fake:fetch https://example.com/]', ['--disallowedTools', 'WebFetch']).answer).toContain('https://example.com/: fetched');
  });
});
