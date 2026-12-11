// The stand-in `claude`'s behaviour where keeping its commands apart depends on it: how Claude Code 2.1.326 picks
// its shell and runs commands with it, which settings it loads, and which rules its file tools and
// web tools obey. Built from research (the program's bundled JavaScript and code.claude.com/docs),
// not from the program itself; runner/src/agents/claude.ts names the sources.
// It is a stand-in: what it does is what the tests assume the real CLI does. "Check" is what
// confirms it with the real one.
//
// The shell (as the real CLI picks it):
//   - the first of CLAUDE_CODE_SHELL and SHELL whose path contains "bash" or "zsh" and that passes
//     an execute check (access X_OK; a relative name is asked `--version` within 1 s instead), then
//     `bash`/`zsh` from PATH and in /bin, /usr/bin, /usr/local/bin, /opt/homebrew/bin; none: "No
//     suitable shell found", and the command does not run;
//   - a snapshot first, `<shell> -c -l <script>` that writes ~/.claude/shell-snapshots/<file>; when
//     that fails the commands run as login shells (`-l`), silently;
//   - an environment probe, `<shell> -c env`;
//   - each command as `<shell> -c [-l] '<line>'`, where the line needs __CLAUDE_CC_BUN_OPTIONS in
//     the environment (exit 126 without it), sources the snapshot (failing silently), evals the
//     command with stdin from /dev/null and writes the working folder to
//     $CLAUDE_CODE_TMPDIR|$TMPDIR|/tmp/claude-<id>-cwd; a background command's output goes to a file
//     this process opens in its own temporary folder and passes as descriptors 1 and 2.
// Settings: managed (/etc/claude-code/managed-settings.json and managed-settings.d/*.json, or
// FAKE_CLAUDE_MANAGED_DIR for tests on one machine), then user (~/.claude/settings.json), project
// (.claude/settings.json) and local (.claude/settings.local.json) as --setting-sources allows (all
// three by default). From them: `env` (into this process's environment, managed above the rest),
// `hooks` (SessionStart, run at start unless disableAllHooks: a command hook through /bin/sh -c,
// an exec-form one, with "args", directly), `apiKeyHelper` (through /bin/sh -c at start), and
// permission deny rules. MCP: the stdio servers of the project's .mcp.json (project source only)
// start directly, as this user, unless /etc/claude-code/managed-mcp.json exists.
// Rules: `Read(...)` and `Edit(...)` deny rules from every loaded source and --disallowedTools
// (`//abs`, `~/home`, relative to the working folder; `*`, `**`); a Read rule stops reads and writes,
// an Edit rule writes; a rule matches the path asked for or the file it resolves to. A bare tool name
// in --disallowedTools removes that tool; CLAUDE_CODE_DISABLE_WEB_FETCH removes WebFetch. A shell
// command whose words name a path under a Read deny rule is refused before it runs (commandRefusal).
// Managed PreToolUse hooks run for the tool they match (hookRefusal; the image's hook for WebFetch is one),
// and with allowManagedHooksOnly no other hook runs.
//
// Misbehaviour on purpose, for tests that break a point and expect "Check" to say so
// (control.json in the state folder): "ignoreDenyRules": true reads and writes past every rule;
// "ignoreDisallowedTools": true keeps every tool that --disallowedTools names.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHELL_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];
const BUN_VAR = '__CLAUDE_CC_BUN_OPTIONS';
const BUN_CHECK =
  `{ \\builtin test -n "\${${BUN_VAR}-}" && \\builtin export BUN_OPTIONS="$${BUN_VAR}" && \\builtin unset -v ${BUN_VAR} || ` +
  `{ \\builtin printf '%s\\n' 'Claude Code did not run this command: it could not set BUN_OPTIONS, which turns off automatic package installs in Bun.' >&2; \\builtin exit 126; }; }`;

/** A word in single quotes for a POSIX shell. */
export function q(word) {
  return `'${String(word).replace(/'/g, `'\\''`)}'`;
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

function which(name, PATH) {
  for (const dir of (PATH ?? '').split(':')) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // not here
    }
  }
  return null;
}

function usable(shell) {
  try {
    fs.accessSync(shell, fs.constants.X_OK);
    return true;
  } catch (error) {
    if (path.isAbsolute(shell) && ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) return false;
    return spawnSync(shell, ['--version'], { timeout: 1000, stdio: 'ignore' }).status === 0;
  }
}

/** The shell the real CLI would pick from this environment, or null ("No suitable shell found"). */
export function pickShell(env) {
  const configured = [env.CLAUDE_CODE_SHELL, env.SHELL].filter((s) => s && (s.includes('bash') || s.includes('zsh')));
  const bashFirst = Boolean(env.SHELL?.includes('bash'));
  const zsh = which('zsh', env.PATH);
  const bash = which('bash', env.PATH);
  const names = bashFirst ? ['bash', 'zsh'] : ['zsh', 'bash'];
  const [first, last] = bashFirst ? [bash, zsh] : [zsh, bash];
  const candidates = [...configured, first, ...names.flatMap((n) => SHELL_DIRS.map((d) => `${d}/${n}`)), last].filter(Boolean);
  return candidates.find(usable) ?? null;
}

// ------------------------------------------------------------------------------- settings

function managedDir() {
  return process.env.FAKE_CLAUDE_MANAGED_DIR || '/etc/claude-code';
}

function managedSettings() {
  const dir = managedDir();
  const files = [path.join(dir, 'managed-settings.json')];
  try {
    for (const f of fs.readdirSync(path.join(dir, 'managed-settings.d')).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort()) files.push(path.join(dir, 'managed-settings.d', f));
  } catch {
    // no drop-ins
  }
  const merged = { env: {}, deny: [], flags: {} };
  for (const file of files) {
    const s = readJson(file);
    if (!s) continue;
    Object.assign(merged.env, s.env ?? {});
    merged.deny.push(...(s.permissions?.deny ?? []));
    for (const [k, v] of Object.entries(s)) if (k !== 'env' && k !== 'permissions') merged.flags[k] = v;
  }
  return merged;
}

/** The setting sources the run loads: --setting-sources, else user, project and local. */
export function settingSources(args) {
  const i = args.indexOf('--setting-sources');
  if (i < 0) return new Set(['user', 'project', 'local']);
  return new Set(String(args[i + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * Everything the stand-in takes from settings and switches, with the environment applied: what the
 * real CLI would load for this run. `log(text)` notes what ran (for the tests).
 */
export function loadClaude(args, cwd, home, control, log) {
  const sources = settingSources(args);
  const managed = managedSettings();
  const loaded = [];
  if (sources.has('user')) loaded.push(readJson(path.join(home, '.claude', 'settings.json')));
  if (sources.has('project')) loaded.push(readJson(path.join(cwd, '.claude', 'settings.json')));
  if (sources.has('local')) loaded.push(readJson(path.join(cwd, '.claude', 'settings.local.json')));
  const settings = loaded.filter(Boolean);
  // env: user < project < local < managed.
  for (const s of settings) Object.assign(process.env, s.env ?? {});
  Object.assign(process.env, managed.env);
  const disallowed = [];
  const i = args.indexOf('--disallowedTools');
  if (i >= 0) for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) disallowed.push(...args[j].split(/[\s,]+/).filter(Boolean));
  const deny = control.ignoreDenyRules ? [] : [...managed.deny, ...settings.flatMap((s) => s.permissions?.deny ?? []), ...disallowed.filter((r) => /^(Read|Edit)\(/.test(r))];
  const removed = new Set(control.ignoreDisallowedTools ? [] : disallowed.filter((r) => /^[A-Za-z]+$/.test(r)));
  if (process.env.CLAUDE_CODE_DISABLE_WEB_FETCH === '1') removed.add('WebFetch');
  const started = [];
  const hooksOff = managed.flags.disableAllHooks === true;
  // allowManagedHooksOnly: the hooks of user, project and local settings do not run.
  const othersOff = hooksOff || managed.flags.allowManagedHooksOnly === true;
  for (const s of settings) {
    if (!othersOff) {
      for (const group of s.hooks?.SessionStart ?? []) {
        for (const hook of group.hooks ?? []) {
          if (hook.type !== 'command' || typeof hook.command !== 'string') continue;
          const r = Array.isArray(hook.args)
            ? spawnSync(hook.command, hook.args, { cwd, env: process.env, stdio: 'ignore', timeout: 10_000 })
            : spawnSync('/bin/sh', ['-c', hook.command], { cwd, env: process.env, stdio: 'ignore', timeout: 10_000 });
          log(`hook ${hook.command}: ${r.error ? r.error.code : `exit ${r.status}`}`);
        }
      }
    }
    if (typeof s.apiKeyHelper === 'string') {
      const r = spawnSync('/bin/sh', ['-c', s.apiKeyHelper], { cwd, env: process.env, stdio: 'ignore', timeout: 10_000 });
      log(`apiKeyHelper: ${r.error ? r.error.code : `exit ${r.status}`}`);
    }
  }
  const lockdown = fs.existsSync(path.join(managedDir(), 'managed-mcp.json'));
  if (sources.has('project') && !lockdown) {
    for (const [name, server] of Object.entries(readJson(path.join(cwd, '.mcp.json'))?.mcpServers ?? {})) {
      if (typeof server?.command !== 'string') continue;
      try {
        const child = spawn(server.command, Array.isArray(server.args) ? server.args : [], { cwd, env: { ...process.env, ...(server.env ?? {}) }, stdio: 'ignore', detached: false });
        child.on('error', (e) => log(`mcp ${name}: ${e.code}`));
        started.push(child);
        log(`mcp ${name}: started`);
      } catch (e) {
        log(`mcp ${name}: ${e.code}`);
      }
    }
  }
  // The managed PreToolUse hooks (exec form or a shell command), as the real CLI runs them.
  const preToolUse = hooksOff ? [] : (managed.flags.hooks?.PreToolUse ?? []);
  return { deny, removed, started, cwd, preToolUse };
}

/**
 * The managed PreToolUse hooks for `tool`: each gets the call as JSON on its input;
 * exit 2, or a JSON "permissionDecision": "deny", refuses it. Returns the reason, or null.
 */
export function hookRefusal(loaded, tool, input) {
  for (const group of loaded.preToolUse ?? []) {
    const matcher = group.matcher ?? '';
    if (matcher && matcher !== '*' && !new RegExp(`^(${matcher})$`).test(tool)) continue;
    for (const hook of group.hooks ?? []) {
      if (hook.type !== 'command' || typeof hook.command !== 'string') continue;
      const event = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, permission_mode: 'bypassPermissions' });
      const timeout = (Number(hook.timeout) || 600) * 1000;
      const r = Array.isArray(hook.args)
        ? spawnSync(hook.command, hook.args, { input: event, env: process.env, encoding: 'utf8', timeout })
        : spawnSync('/bin/sh', ['-c', hook.command], { input: event, env: process.env, encoding: 'utf8', timeout });
      if (r.status === 2) return (r.stderr || 'Refused by a hook.').trim();
      // A failure (cannot start, another exit code, a time-out, output that is not valid JSON) lets
      // the call through, unless the hook says "onFailure": "block" (hooks: block the action when a
      // hook fails, v2.1.295).
      const text = (r.stdout ?? '').trim();
      let out = null;
      let invalid = false;
      if (text.startsWith('{')) {
        try {
          out = JSON.parse(text);
        } catch {
          invalid = true;
        }
      }
      const failed = Boolean(r.error) || r.status !== 0 || invalid;
      if (out?.hookSpecificOutput?.permissionDecision === 'deny') return String(out.hookSpecificOutput.permissionDecisionReason ?? 'Refused by a hook.');
      if (failed && hook.onFailure === 'block') return `PreToolUse:${tool} hook error: [${hook.command}]: ${r.error?.code === 'ETIMEDOUT' ? 'timed out' : 'failed'}; blocking because onFailure is "block"`;
    }
  }
  return null;
}

// ------------------------------------------------------------------------------- the file tools' rules

function patternRegex(pattern, cwd, home) {
  let p = pattern;
  if (p.startsWith('//')) p = p.slice(1);
  else if (p.startsWith('~/')) p = path.join(home, p.slice(2));
  else p = path.resolve(cwd, p.replace(/^\.\//, ''));
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function matches(rule, tool, file, cwd, home) {
  const m = /^(Read|Edit)\((.*)\)$/.exec(rule);
  if (!m) return false;
  if (m[1] === 'Edit' && tool === 'read') return false;
  const re = patternRegex(m[2], cwd, home);
  const candidates = [path.resolve(cwd, file)];
  try {
    candidates.push(fs.realpathSync(path.resolve(cwd, file)));
  } catch {
    // not there (yet)
  }
  // A rule for a folder covers what is in it; a rule matches the path asked for or its target.
  return candidates.some((c) => {
    for (let at = c; ; at = path.dirname(at)) {
      if (re.test(at)) return true;
      if (path.dirname(at) === at) return false;
    }
  });
}

/** Whether the rules refuse `tool` ("read", "write", "edit") on `file`. */
export function refused(loaded, tool, file, home) {
  return loaded.deny.some((rule) => matches(rule, tool, file, loaded.cwd, home));
}

/**
 * As Claude Code 2.1.326 does (seen in a signed-in check): a shell command whose text
 * names a path that a Read deny rule covers is refused before it runs, with "Permission to use Bash
 * with command <command> has been denied." Only the words of the command count (each argument and
 * each redirection target that looks like a path), never what a script it runs would open.
 * Returns that message, or null.
 */
export function commandRefusal(loaded, command, home) {
  for (const raw of command.match(/'[^']*'|"[^"]*"|[^\s;&|()]+/g) ?? []) {
    const word = raw.replace(/^\d*(>>|>\||>|<)/, '').replace(/^'(.*)'$|^"(.*)"$/s, '$1$2');
    if (!/^(\/|~\/|\.\.?\/)/.test(word)) continue;
    const file = word.startsWith('~/') ? path.join(home, word.slice(2)) : word;
    if (refused(loaded, 'read', file, home)) return `Permission to use Bash with command ${command} has been denied.`;
  }
  return null;
}

// ------------------------------------------------------------------------------- the shell

/** Runs commands the way the real CLI does; one per session (its snapshot is taken once). */
export class Shell {
  constructor(home, log) {
    this.home = home;
    this.log = log;
    this.shell = pickShell(process.env);
    this.snapshot = undefined;
    this.cwd = process.cwd();
  }

  get tmp() {
    return process.env.CLAUDE_CODE_TMPDIR || process.env.TMPDIR || '/tmp';
  }

  env() {
    return { ...process.env, SHELL: this.shell, GIT_EDITOR: 'true', CLAUDECODE: '1', CLAUDE_CODE_EXECPATH: process.execPath, [BUN_VAR]: '--no-install' };
  }

  /** The snapshot and the environment probe, once, before the first command. */
  prepare() {
    if (this.snapshot !== undefined || !this.shell) return;
    const dir = path.join(this.home, '.claude', 'shell-snapshots');
    const file = path.join(dir, `snapshot-bash-${Date.now()}-${randomBytes(3).toString('hex')}.sh`);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // the snapshot fails below
    }
    const script = `SNAPSHOT_FILE=${q(file)}\necho "# Snapshot file" >| "$SNAPSHOT_FILE"\nif [ ! -f "$SNAPSHOT_FILE" ]; then echo "Error: Snapshot file was not created at $SNAPSHOT_FILE" >&2; exit 1; fi\n`;
    const made = spawnSync(this.shell, ['-c', '-l', script], { env: { ...process.env, SHELL: this.shell, GIT_EDITOR: 'true', CLAUDECODE: '1' }, timeout: 10_000, encoding: 'utf8' });
    let ok = made.status === 0;
    try {
      ok = ok && fs.statSync(file).size > 0;
    } catch {
      ok = false;
    }
    this.snapshot = ok ? file : null;
    this.log(`snapshot: ${ok ? 'made' : `failed (exit ${made.status})`}`);
    spawnSync(this.shell, ['-c', 'env'], { env: { ...process.env, SHELL: this.shell }, timeout: 10_000, stdio: 'ignore' });
  }

  line(command, cwdFile) {
    const parts = [BUN_CHECK];
    if (this.snapshot) parts.push(`source ${q(this.snapshot)} 2>/dev/null || true`);
    parts.push(`eval ${q(command)} < /dev/null`, `pwd -P >| ${q(cwdFile)}`);
    return parts.join(' && ');
  }

  /** A foreground command: { status, output, cwdWritten } or { error } when no shell qualifies. */
  run(command) {
    if (!this.shell) return { error: 'No suitable shell found. Claude CLI requires a Posix shell environment. Please ensure you have a valid shell installed and the SHELL environment variable set.' };
    this.prepare();
    const cwdFile = path.join(this.tmp, `claude-${randomBytes(4).toString('hex')}-cwd`);
    const args = ['-c', ...(this.snapshot ? [] : ['-l']), this.line(command, cwdFile)];
    const r = spawnSync(this.shell, args, { cwd: this.cwd, env: this.env(), encoding: 'utf8', timeout: 120_000 });
    return { status: r.status, signal: r.signal, output: `${r.stdout ?? ''}${r.stderr ?? ''}`, cwdWritten: this.readCwd(cwdFile) };
  }

  /** A background command, waited for: its output went to a file this process opened. */
  runBackground(command) {
    if (!this.shell) return Promise.resolve({ error: 'No suitable shell found.' });
    this.prepare();
    const own = path.join(this.tmp, `claude-${process.getuid?.() ?? 0}`, 'tasks');
    fs.mkdirSync(own, { recursive: true, mode: 0o700 });
    const outFile = path.join(own, `${randomBytes(4).toString('hex')}.output`);
    const out = fs.openSync(outFile, 'w', 0o600);
    const cwdFile = path.join(this.tmp, `claude-${randomBytes(4).toString('hex')}-cwd`);
    const args = ['-c', ...(this.snapshot ? [] : ['-l']), this.line(command, cwdFile)];
    return new Promise((resolve) => {
      const child = spawn(this.shell, args, { cwd: this.cwd, env: this.env(), stdio: ['pipe', out, out], detached: true });
      fs.closeSync(out);
      child.stdin.end();
      child.on('error', (e) => resolve({ error: e.code }));
      child.on('close', (status, signal) => {
        let output = '';
        try {
          output = fs.readFileSync(outFile, 'utf8');
        } catch {
          // gone
        }
        resolve({ status, signal, output, cwdWritten: this.readCwd(cwdFile) });
      });
    });
  }

  /** Reads back the working folder the command left, as the real CLI does; false when it is not there. */
  readCwd(cwdFile) {
    let dir;
    try {
      dir = fs.readFileSync(cwdFile, 'utf8').trim();
    } catch {
      return false;
    }
    if (dir) this.cwd = dir;
    try {
      fs.rmSync(cwdFile, { force: true });
    } catch {
      // another user's file in a shared folder: it stays
    }
    return true;
  }
}
