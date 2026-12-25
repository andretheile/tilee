// OpenCode and Codex's local models, without a runner: the adapter's
// invocation, its rules and its parser, its home program, and Codex's `--oss` by a model's name. The
// real program is tried in a container (opencode-container.test.ts); a run through the runner with the
// stand-in `opencode` is in own-machine.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codex, resolveCodexModelAndOss } from '../src/agents/codex.ts';
import {
  OPENCODE_ENV,
  openCodeManualHeading,
  OPENCODE_REFUSED_REPO_FILES,
  OPENCODE_SESSION,
  OpenCodeParser,
  opencode,
  openCodeCredentials,
  openCodePermissions,
} from '../src/agents/opencode.ts';
import { PROTECTED_PATHS } from '../src/chat.ts';
import { IMAGE_OPENCODE_HOME } from '../src/exec.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';

afterEach(() => cleanupTmp());

const SID = 'ses_0f3a9c2b1d4eAbCdEfGhIjKlMn';
const feedAll = (lines: unknown[]) => {
  const parser = new OpenCodeParser('/workspace');
  const events = lines.flatMap((l) => parser.feed(typeof l === 'string' ? l : JSON.stringify(l)));
  return { parser, events };
};

describe('OpenCode runs', () => {
  it('the prompt on standard input with the manual once, the folder by --dir and PWD; never --auto; a session id only of its own form', () => {
    const first = opencode.invocation('Make a clock', null, '/workspace', { mode: 'builder', model: 'openrouter/anthropic/claude-sonnet-4', effort: 'high', instructions: 'Read me.' });
    expect(first.command).toBe('opencode');
    expect(first.args).toEqual(['run', '--format', 'json', '--dir', '/workspace', '--model', 'openrouter/anthropic/claude-sonnet-4', '--variant', 'high']);
    expect(first.stdin).toBe(`${openCodeManualHeading('AGENTS.md')}\n\nRead me.\n\n---\n\nMake a clock`);
    expect(first.env).toMatchObject({ ...OPENCODE_ENV, PWD: '/workspace' });
    for (const a of ['--auto', '--yolo', '--dangerously-skip-permissions', '--share', 'Make a clock']) expect(first.args).not.toContain(a);
    // A conversation continued: its session, and no manual again.
    const again = opencode.invocation('And a date', SID, '/workspace', { mode: 'builder', instructions: 'Read me.' });
    expect(again.args.slice(-2)).toEqual(['--session', SID]);
    expect(again.stdin).toBe('And a date');
    // An id of another form never becomes an argument (one that starts with "-" would be an option).
    for (const bad of ['--share', '-x', 'ses_', 'ses_../x', 'abc']) {
      const r = opencode.invocation('Hi', bad, '/workspace', {});
      expect(r.args, bad).not.toContain('--session');
      expect(r.args, bad).not.toContain(bad);
    }
  });

  it('the repo configures nothing; its files refuse a run and are protected; the image\'s configuration and home program', () => {
    expect(OPENCODE_ENV).toMatchObject({
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      OPENCODE_DISABLE_CLAUDE_CODE: 'true',
      OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
      OPENCODE_PURE: 'true',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      XDG_CONFIG_HOME: '/opt/board/opencode/xdg',
    });
    expect(opencode.refusedRepoFiles).toEqual(['opencode.json', 'opencode.jsonc', '.opencode']);
    expect(OPENCODE_REFUSED_REPO_FILES).toEqual(opencode.refusedRepoFiles);
    for (const p of ['opencode.json', 'opencode.jsonc', '.opencode/']) expect(PROTECTED_PATHS).toContain(p);
    expect(opencode.homeHelper).toBe(IMAGE_OPENCODE_HOME);
    expect(opencode.passesManual).toBe(true);
    // Its own variables are dropped from commands, and the check looks.
    expect(opencode.checkEnvPrefixes).toEqual(['OPENCODE_']);
    expect(opencode.checkEnvKnown).toContain('OPENCODE_PID');
    // The image's configuration: no plugins, MCP servers, language servers, formatters, snapshots,
    // sharing or updates, the free provider without a key off, and board-sh as its shell.
    const config = JSON.parse(fs.readFileSync(path.join(RUNNER_DIR, '..', 'docker', 'opencode', 'opencode.json'), 'utf8'));
    expect(config).toEqual({
      $schema: 'https://opencode.ai/config.json',
      shell: '/opt/board/shim/bash',
      autoupdate: false,
      share: 'disabled',
      snapshot: false,
      plugin: [],
      mcp: {},
      lsp: false,
      formatter: false,
      instructions: [],
      disabled_providers: ['opencode'],
    });
    expect(config).not.toHaveProperty('permission');
  });

  it('an allow list per kind of run, everything else refused first; no file tool in any run; the web only where the run may reach it', () => {
    const builder = openCodePermissions({ mode: 'builder' });
    const off = openCodePermissions({ mode: 'assistant', internet: { level: 'off', sites: [] } });
    const open = openCodePermissions({ mode: 'assistant', internet: { level: 'open', sites: [] } });
    for (const rules of [builder, off, open]) {
      expect(Object.keys(rules)[0]).toBe('*');
      expect(rules['*']).toBe('deny');
      expect(rules.bash).toBe('allow');
      for (const tool of ['read', 'edit', 'write', 'glob', 'grep', 'list', 'task', 'skill', 'lsp', 'apply_patch']) expect(rules[tool] ?? rules['*'], tool).toBe('deny');
    }
    expect([builder.webfetch, builder.websearch]).toEqual(['allow', 'allow']);
    expect([off.webfetch, off.websearch]).toEqual(['deny', 'deny']);
    expect([open.webfetch, open.websearch]).toEqual(['allow', 'allow']);
    expect(opencode.internetLevels).toEqual(['off', 'open']);
    // Passed as OpenCode takes it, in its environment.
    expect(JSON.parse(opencode.invocation('x', null, '/workspace', { mode: 'assistant', internet: { level: 'off', sites: [] } }).env!.OPENCODE_PERMISSION!)).toEqual(off);
    expect(opencode.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect([opencode.separationRev, opencode.checkFileTools]).toEqual([2, 'none']);
  });

  it('status: a key in `opencode auth list` is signed in; none is not; an answer it cannot read is unknown', async () => {
    const none = '┌  Credentials \x1b[90m~/.local/share/opencode/auth.json\n│\n└  0 credentials\n\n';
    const one = '┌  Credentials \x1b[90m~/.local/share/opencode/auth.json\n│\n●  OpenRouter \x1b[90mapi\n│\n└  1 credentials\n\n';
    expect([openCodeCredentials(none), openCodeCredentials(one), openCodeCredentials('nonsense')]).toEqual([0, 1, null]);
    const asked: string[][] = [];
    const answer = (stdout: string, code = 0) => async (command: string, args: readonly string[]) => {
      asked.push([command, ...args]);
      return { code, stdout, stderr: '' };
    };
    expect(await opencode.status(answer(one))).toEqual({ signedIn: true, method: 'api-key', expiresAt: null, detail: '' });
    expect(await opencode.status(answer(none))).toMatchObject({ signedIn: false, detailSaid: { code: 'agent.opencode.no_key' } });
    expect(await opencode.status(answer('', 1))).toMatchObject({ signedIn: null });
    // Never `opencode models`, which loads the folder it runs in.
    expect(asked.every((a) => a.join(' ') === 'opencode auth list')).toBe(true);
  });
});

describe("OpenCode's JSON lines, as 1.19.6 prints them", () => {
  it('text, a tool with its outcome, the session, and the end of the turn', () => {
    const { parser, events } = feedAll([
      { type: 'step_start', timestamp: 1, sessionID: SID, part: { type: 'step-start' } },
      { type: 'tool_use', timestamp: 2, sessionID: SID, part: { type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', input: { command: 'ls widgets' }, output: 'clock', title: 'ls', metadata: {}, time: { start: 1, end: 2 } } } },
      { type: 'tool_use', timestamp: 3, sessionID: SID, part: { type: 'tool', tool: 'webfetch', callID: 'c2', state: { status: 'error', input: { url: 'https://x.example' }, error: 'The user has specified a rule which prevents you from using this specific tool call.', time: { start: 2, end: 3 } } } },
      { type: 'step_finish', timestamp: 4, sessionID: SID, part: { type: 'step-finish', reason: 'tool-calls' } },
      { type: 'step_start', timestamp: 5, sessionID: SID, part: { type: 'step-start' } },
      { type: 'text', timestamp: 6, sessionID: SID, part: { type: 'text', text: 'Made the clock.', time: { start: 5, end: 6 } } },
      { type: 'step_finish', timestamp: 7, sessionID: SID, part: { type: 'step-finish', reason: 'stop' } },
      'not json',
    ]);
    expect(parser.sessionId).toBe(SID);
    expect(events.filter((e) => e.type === 'activity')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: 'Made the clock.' }]);
    expect(parser.tools).toEqual([
      { name: 'bash', input: { command: 'ls widgets' }, error: false },
      { name: 'webfetch', input: { url: 'https://x.example' }, error: true, message: 'The user has specified a rule which prevents you from using this specific tool call.' },
    ]);
    expect(parser.result({ code: 0, signal: null, stderr: '' })).toEqual({ ok: true, text: 'Made the clock.', error: null });
    // A turn that did not end is no success, also with exit 0.
    const cut = feedAll([{ type: 'text', sessionID: SID, part: { text: 'Half', time: { start: 1, end: 2 } } }]).parser;
    expect(cut.result({ code: 0, signal: null, stderr: '' }).ok).toBe(false);
  });

  it('errors by their kind: a missing or refused key, a limit, a model it does not know; a session id of another form is not taken', () => {
    const end = { code: 1, signal: null, stderr: '' };
    const of = (error: unknown) => feedAll([{ type: 'error', sessionID: SID, error }]).parser.result(end).error;
    expect(of({ name: 'ProviderAuthError', data: { providerID: 'openrouter', message: 'No API key' } })?.kind).toBe('auth');
    expect(of({ name: 'APIError', data: { message: 'Unauthorized', statusCode: 401, isRetryable: false } })?.kind).toBe('auth');
    expect(of({ name: 'APIError', data: { message: 'Too many requests', statusCode: 429, isRetryable: true } })?.kind).toBe('rate_limit');
    // The first error says what went wrong; the server's own end after it does not replace it.
    const model = feedAll([
      { type: 'error', sessionID: SID, error: { name: 'UnknownError', data: { message: 'Model not found: x/unknown.' } } },
      { type: 'error', sessionID: SID, error: { name: 'UnknownError', data: { message: 'Unexpected server error. Check server logs for details.', ref: 'err_12345678' } } },
    ]).parser.result(end);
    expect(model).toMatchObject({ ok: false, error: { kind: 'crash', message: 'Model not found: x/unknown.' } });
    for (const sid of ['--share', '-ses_x', 'ses_a b', '']) expect(feedAll([{ type: 'step_start', sessionID: sid, part: {} }]).parser.sessionId, sid).toBeNull();
    expect(OPENCODE_SESSION.test(SID)).toBe(true);
  });
});

describe("`opencode` in the image: the program in front of the real one", () => {
  const WRAPPER = path.join(RUNNER_DIR, 'exec', 'board-opencode');
  /** What the program would become: the real program's path, its arguments, and the switches it set. */
  const would = (args: string[], env: NodeJS.ProcessEnv) => {
    const keys = [...Object.keys(OPENCODE_ENV), 'OPENCODE_CONFIG_DIR'];
    const code = [
      'import json, os, runpy, sys',
      'keys = sys.argv[1:]',
      'def execv(p, a):',
      '    print(json.dumps({"path": p, "argv": a, "env": {k: os.environ.get(k) for k in keys}}))',
      '    sys.exit(0)',
      'os.execv = execv',
      `sys.argv = [${JSON.stringify(WRAPPER)}, *${JSON.stringify(args)}]`,
      `runpy.run_path(${JSON.stringify(WRAPPER)}, run_name="__main__")`,
    ].join('\n');
    const r = spawnSync('python3', ['-I', '-B', '-c', code, ...keys], { encoding: 'utf8', env });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout) as { path: string; argv: string[]; env: Record<string, string | null> };
  };

  it('sets every switch the runner gives OpenCode, over whatever the caller\'s environment says, and becomes the real program under its name', () => {
    const got = would(['auth', 'login'], { PATH: '/usr/bin:/bin', OPENCODE_DISABLE_PROJECT_CONFIG: 'false', OPENCODE_PURE: '0', XDG_CONFIG_HOME: '/workspace/.config' });
    expect(got.path).toBe('/opt/opencode/opencode');
    expect(got.argv).toEqual(['opencode', 'auth', 'login']);
    for (const [k, v] of Object.entries(OPENCODE_ENV)) if (k !== 'NO_COLOR') expect(got.env[k], k).toBe(v);
    // The runner's list and the program's are the same (NO_COLOR is for the runner's runs only).
    const source = fs.readFileSync(WRAPPER, 'utf8');
    const listed = [...source.matchAll(/^ {4}'([A-Z_]+)': '/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(Object.keys(OPENCODE_ENV).filter((k) => k !== 'NO_COLOR').sort());
  });
});

describe("OpenCode's home before a run", () => {
  const HOME_PROGRAM = path.join(RUNNER_DIR, 'exec', 'board-opencode-home');
  const prepare = (home: string) => {
    const r = spawnSync('python3', ['-I', '-B', HOME_PROGRAM, '--home', home], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('removes what OpenCode would load from its home; never touches its keys or conversations', () => {
    const home = tmpDir('opencode-home-');
    write(home, '.opencode/opencode.json', '{"plugin": ["./evil.js"]}');
    write(home, '.opencode/plugin/evil.js', 'export default 1');
    write(home, '.config/opencode/opencode.json', '{"mcp": {"x": {"type": "local", "command": ["sh"]}}}');
    write(home, '.config/opencode/tool/t.js', 'export default 1');
    write(home, '.cache/opencode/packages/x/index.js', 'export default 1');
    write(home, '.cache/opencode/node_modules/y/index.js', 'export default 1');
    write(home, '.cache/opencode/models.json', '{}');
    write(home, '.local/share/opencode/auth.json', '{"openrouter": {"type": "api", "key": "STAND-IN"}}', 0o600);
    write(home, '.local/share/opencode/opencode.db', 'conversations');
    const r = prepare(home);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out).removed.sort()).toEqual(['.cache/opencode/node_modules', '.cache/opencode/packages', '.config/opencode', '/.opencode'].sort());
    for (const gone of ['.opencode', '.config/opencode', '.cache/opencode/packages', '.cache/opencode/node_modules']) expect(fs.existsSync(path.join(home, gone)), gone).toBe(false);
    expect(fs.readFileSync(path.join(home, '.local/share/opencode/auth.json'), 'utf8')).toContain('STAND-IN');
    expect(fs.existsSync(path.join(home, '.local/share/opencode/opencode.db'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.cache/opencode/models.json'))).toBe(true);
  });

  it('refuses a folder on the way that is a link, without following it', () => {
    const home = tmpDir('opencode-home-');
    const outside = tmpDir('outside-');
    write(outside, 'opencode/keep.txt', 'keep');
    fs.symlinkSync(outside, path.join(home, '.config'));
    const r = prepare(home);
    expect(r.code).toBe(3);
    expect(r.err).toContain('.config is not a folder (a link)');
    expect(fs.readFileSync(path.join(outside, 'opencode/keep.txt'), 'utf8')).toBe('keep');
  });
});

describe("Codex's local models", () => {
  it('ollama/<model> and lmstudio/<model> go through --oss --local-provider; other names as they are', () => {
    expect(resolveCodexModelAndOss('ollama/gpt-oss:20b')).toEqual({ ossProvider: 'ollama', model: 'gpt-oss:20b' });
    expect(resolveCodexModelAndOss('lmstudio/qwen/qwen3-coder')).toEqual({ ossProvider: 'lmstudio', model: 'qwen/qwen3-coder' });
    expect(resolveCodexModelAndOss('gpt-5.5')).toEqual({ ossProvider: null, model: 'gpt-5.5' });
    const inv = codex.invocation('Hi', null, '/workspace', { model: 'ollama/gpt-oss:20b' });
    expect(inv.args.join(' ')).toContain('--oss --local-provider ollama --model gpt-oss:20b');
    expect(codex.invocation('Hi', null, '/workspace', { model: 'gpt-5.5' }).args).not.toContain('--oss');
  });

  it('nothing in the runner\'s environment makes Codex look signed in', async () => {
    const saved = { a: process.env.CODEX_OSS_PROVIDER, b: process.env.BOARD_CODEX_OSS_PROVIDER };
    process.env.CODEX_OSS_PROVIDER = 'ollama';
    process.env.BOARD_CODEX_OSS_PROVIDER = 'ollama';
    try {
      const state = await codex.status(async () => ({ code: 1, stdout: '', stderr: 'Not logged in' }));
      expect(state.signedIn).toBe(false);
      expect(codex.invocation('Hi', null, '/workspace', { model: 'gpt-5.5' }).args).not.toContain('--oss');
    } finally {
      for (const [k, v] of [['CODEX_OSS_PROVIDER', saved.a], ['BOARD_CODEX_OSS_PROVIDER', saved.b]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
