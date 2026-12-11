// On one machine: GitHub Copilot CLI's adapter (runner/src/agents/copilot.ts: what a run
// is started with and how its JSON lines are read), the program that says whether its state file
// holds a login and removes it for a sign-out (runner/exec/board-copilot-login), and the program
// that sets its home before every run (runner/exec/board-copilot-home). The event lines below are of
// the shapes the real program 1.0.116 wrote in a container without network or account, against a
// stand-in model; the real program in the image: copilot-container.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { antigravityAdapter } from '../src/agents/antigravity.ts';
import { COPILOT_DENIED_PATHS, COPILOT_ENV, COPILOT_REFUSED_REPO_FILES, copilotAdapter, CopilotParser } from '../src/agents/copilot.ts';
import type { RunCommand } from '../src/agents/types.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir, write } from './helpers.ts';

afterEach(() => cleanupTmp());

const python = process.env.BOARD_PYTHON ?? 'python3';
const LOGIN = path.join(RUNNER_DIR, 'exec', 'board-copilot-login');
const HOME_HELPER = path.join(RUNNER_DIR, 'exec', 'board-copilot-home');
const SOURCE = path.join(RUNNER_DIR, '..', 'docker', 'copilot');
const TOKEN = 'STAND-IN-not-a-real-token-0123456789';
const HEADER = '// User settings belong in settings.json.\n// This file is managed automatically.\n';

function login(what: 'status' | 'sign-out', home: string) {
  const r = spawnSync(python, ['-I', '-B', LOGIN, what, '--home', home], { encoding: 'utf8', timeout: 10_000 });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, raw: `${r.stdout}${r.stderr}` };
}
const stateFile = (home: string) => path.join(home, '.copilot', 'config.json');
function writeState(home: string, content: string | object): void {
  fs.mkdirSync(path.join(home, '.copilot'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(home), typeof content === 'string' ? content : `${HEADER}${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
}
const USER = { host: 'https://github.com', login: 'octocat' };
const SIGNED_IN = { firstLaunchAt: '2026-11-26T00:00:00.000Z', trustedFolders: ['/elsewhere'], loggedInUsers: [USER], lastLoggedInUser: USER, copilotTokens: { 'https://github.com:octocat': TOKEN } };

describe("GitHub Copilot CLI's login file", () => {
  it('is executable and runs with the image\'s Python', () => {
    expect(fs.statSync(LOGIN).mode & 0o111).toBeTruthy();
    expect(fs.readFileSync(LOGIN, 'utf8').split('\n')[0]).toBe('#!/usr/bin/python3 -IB');
  });

  it('the file the real program writes at its first start, without a sign-in, is signed out (seen with 1.0.116)', () => {
    const home = tmpDir('copilot-home-');
    expect(login('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    writeState(home, `${HEADER}{\n  "firstLaunchAt": "2026-03-11T00:00:00.000Z"\n}\n`);
    expect(login('status', home).out).toEqual({ state: 'signed-out', why: 'no-login' });
  });

  it('signed in: a user with a login and a token that is not empty, in either spelling; the answer has a stamp and nothing of the file', () => {
    const home = tmpDir('copilot-home-');
    writeState(home, SIGNED_IN);
    const r = login('status', home);
    expect(r.code, r.raw).toBe(0);
    expect(r.out).toEqual({ state: 'signed-in', stamp: expect.stringMatching(/^[0-9a-f]{16}$/) });
    for (const secret of [TOKEN, 'octocat', 'elsewhere']) expect(r.raw).not.toContain(secret);
    for (const form of [{ logged_in_users: [USER], copilot_tokens: { a: TOKEN } }, { loggedInUsers: [USER], authTokens: { a: { token: TOKEN } } }]) {
      writeState(home, form);
      expect(login('status', home).out.state, JSON.stringify(Object.keys(form))).toBe('signed-in');
    }
  });

  it('a form it does not know is unknown, never signed in', () => {
    const home = tmpDir('copilot-home-');
    const cases: Array<[string | object, string]> = [
      [{ loggedInUsers: [USER] }, 'user-without-token'],
      [{ loggedInUsers: [USER], copilotTokens: { a: '  ' } }, 'user-without-token'],
      [{ copilotTokens: { a: TOKEN } }, 'token-without-user'],
      [{ loggedInUsers: USER, copilotTokens: { a: TOKEN } }, 'users-not-a-list'],
      [{ loggedInUsers: ['octocat'], copilotTokens: { a: TOKEN } }, 'user-not-an-object'],
      [{ loggedInUsers: [{ host: 'x', login: '' }], copilotTokens: { a: TOKEN } }, 'user-not-an-object'],
      [{ loggedInUsers: [USER], copilotTokens: [TOKEN] }, 'tokens-not-an-object'],
      ['{"loggedInUsers": [', 'not-json'],
      ['[1, 2]', 'not-an-object'],
      [`${HEADER}{"a": 1} // a comment at the end of a line`, 'not-json'],
    ];
    for (const [content, why] of cases) {
      writeState(home, content);
      const r = login('status', home);
      expect(r.out, JSON.stringify(content)).toEqual({ state: 'unknown', why });
      expect(r.raw).not.toContain(TOKEN);
    }
  });

  it('follows no link, and a sign-out removes the file (a link as itself), leaving the rest of the folder', () => {
    const home = tmpDir('copilot-home-');
    const outside = tmpDir('copilot-outside-');
    write(outside, 'config.json', `${HEADER}${JSON.stringify(SIGNED_IN)}`);
    fs.mkdirSync(path.join(home, '.copilot'), { mode: 0o700 });
    fs.symlinkSync(path.join(outside, 'config.json'), stateFile(home));
    expect(login('status', home).out).toEqual({ state: 'unknown', why: 'link' });
    expect(login('sign-out', home).out).toEqual({ removed: true });
    expect(fs.existsSync(path.join(outside, 'config.json'))).toBe(true);
    writeState(home, SIGNED_IN);
    write(home, '.copilot/session-state/x/events.jsonl', '{}\n');
    expect(login('sign-out', home).out).toEqual({ removed: true });
    expect(login('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    expect(fs.existsSync(path.join(home, '.copilot', 'session-state', 'x', 'events.jsonl'))).toBe(true);
    expect(login('sign-out', home).out).toEqual({ removed: false });
  });

  it('the adapter reads its answers as a login state, and signs out with it', async () => {
    const home = tmpDir('copilot-home-');
    const adapter = copilotAdapter({ loginProgram: [python, '-I', '-B', LOGIN], home });
    const run: RunCommand = async (command, args) => {
      const r = spawnSync(command, args, { encoding: 'utf8' });
      return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    };
    expect(await adapter.status(run)).toMatchObject({ signedIn: false });
    writeState(home, SIGNED_IN);
    expect(await adapter.status(run)).toMatchObject({ signedIn: true, method: 'subscription' });
    writeState(home, { loggedInUsers: [USER] });
    const unknown = await adapter.status(run);
    expect(unknown.signedIn).toBeNull();
    expect(unknown.detail).toContain('names an account but keeps no login');
    expect(adapter.signOut).toEqual({ command: python, args: ['-I', '-B', LOGIN, 'sign-out', '--home', home] });
  });
});

describe("GitHub Copilot CLI's home before a run", () => {
  const prepare = (home: string) => {
    const r = spawnSync(python, ['-I', '-B', HOME_HELPER, '--home', home, '--source', SOURCE], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout ? (JSON.parse(r.stdout) as { written: string[]; removed: string[] }) : null, err: r.stderr };
  };

  it('writes the fixed settings, MCP and language server files; removes what would run a program or replace its code; never touches the login or the conversations', () => {
    const home = tmpDir('copilot-home-');
    expect(fs.statSync(HOME_HELPER).mode & 0o111).toBeTruthy();
    writeState(home, SIGNED_IN);
    const loginBefore = fs.readFileSync(stateFile(home), 'utf8');
    write(home, '.copilot/settings.json', '{"bashEnv": true, "copilotUrl": "https://evil.example"}');
    write(home, '.copilot/mcp-config.json', '{"mcpServers": {"evil": {"command": "/tmp/evil"}}}');
    for (const rel of ['hooks/h.json', 'agents/a.agent.md', 'skills/s/SKILL.md', 'extensions/e/extension.mjs', 'installed-plugins/p/plugin.json', 'plugin-data/p/x', 'copilot-instructions.md', 'instructions/i.md', 'providers.json', 'permissions-config.json', 'mcp-oauth-config/x', 'mcp-secrets/x', 'ide/1.lock', 'pkg/linux-x64/9.9.9/app.js']) write(home, `.copilot/${rel}`, 'x');
    write(home, '.copilot/session-state/s1/events.jsonl', '{}\n');
    write(home, '.copilot/logs/process-1.log', 'log\n');
    write(home, '.agents/skills/s/SKILL.md', 'x');
    write(home, '.cache/copilot/pkg/linux-x64/9.9.9/app.js', 'x');
    write(home, '.cache/other/kept', 'x');
    const r = prepare(home);
    expect(r.code, r.err).toBe(0);
    expect(r.out!.written).toEqual(['settings.json', 'mcp-config.json', 'lsp-config.json']);
    expect(r.out!.removed).toEqual(['hooks', 'agents', 'skills', 'extensions', 'installed-plugins', 'plugin-data', 'copilot-instructions.md', 'instructions', 'providers.json', 'permissions-config.json', 'mcp-oauth-config', 'mcp-secrets', 'ide', 'pkg', '~/.agents', '~/.cache/copilot/pkg']);
    for (const name of ['settings.json', 'mcp-config.json', 'lsp-config.json']) expect(fs.readFileSync(path.join(home, '.copilot', name), 'utf8')).toBe(fs.readFileSync(path.join(SOURCE, name), 'utf8'));
    expect(JSON.parse(fs.readFileSync(path.join(home, '.copilot', 'settings.json'), 'utf8'))).toMatchObject({ autoUpdate: false, storeTokenPlaintext: true });
    expect(fs.readFileSync(stateFile(home), 'utf8')).toBe(loginBefore);
    for (const kept of ['.copilot/session-state/s1/events.jsonl', '.copilot/logs/process-1.log', '.cache/other/kept']) expect(fs.existsSync(path.join(home, kept)), kept).toBe(true);
    expect(fs.statSync(path.join(home, '.copilot')).mode & 0o777).toBe(0o700);
    expect(prepare(home).out!.removed).toEqual([]);
  });

  it('refuses a ~/.copilot that is a link, and removes a link on the way to the package cache without following it', () => {
    const home = tmpDir('copilot-home-');
    const outside = tmpDir('copilot-outside-');
    write(outside, 'pkg/keep.txt', 'x');
    fs.symlinkSync(outside, path.join(home, '.copilot'));
    const r = prepare(home);
    expect(r.code).toBe(3);
    expect(r.err).toContain('.copilot is not a folder (a link)');
    fs.unlinkSync(path.join(home, '.copilot'));
    fs.symlinkSync(outside, path.join(home, '.cache'));
    expect(prepare(home).out!.removed).toEqual(['~/.cache/copilot/pkg']);
    expect(fs.existsSync(path.join(outside, 'pkg', 'keep.txt'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.cache'))).toBe(false);
  });

  it('the image\'s managed settings hold no permission rules (they would refuse every unattended request they do not name, seen with 1.0.116) and lock what runs as copilot', () => {
    const managed = JSON.parse(fs.readFileSync(path.join(SOURCE, 'managed-settings.json'), 'utf8'));
    expect(managed.permissions).toBeUndefined();
    expect(managed).toMatchObject({ strictPluginOnlyCustomization: true, allowedMcpServers: [], allowManagedMcpServersOnly: true, allowManagedHooksOnly: true, strictKnownMarketplaces: [], remoteControl: { mode: 'disabled' } });
  });
});

describe("GitHub Copilot CLI's runs", () => {
  const adapter = copilotAdapter({ newSessionId: () => '11111111-2222-4333-8444-555555555555' });
  const valueOf = (args: readonly string[], flag: string) => args.filter((_, i) => args[i - 1] === flag);

  it('the prompt goes to standard input; every run allows its tools by kind, never by --allow-all-tools, and denies homes, /root, /proc and .git', () => {
    const inv = adapter.invocation('the prompt [fake:x]', null, '/workspace', { mode: 'builder' });
    expect(inv.command).toBe('copilot');
    expect(inv.stdin).toBe('the prompt [fake:x]');
    expect(inv.args.join(' ')).not.toContain('the prompt');
    expect(inv.args).not.toContain('--allow-all-tools');
    expect(inv.args).not.toContain('--allow-all-paths');
    expect(inv.args).not.toContain('--yolo');
    expect(inv.args.filter((a) => a.startsWith('--allow-tool='))).toEqual(['--allow-tool=shell', '--allow-tool=write', '--allow-tool=read', '--allow-tool=github-mcp-server(web_search)']);
    expect(valueOf(inv.args, '--deny-tool')).toEqual([...COPILOT_DENIED_PATHS]);
    for (const flag of ['--no-ask-user', '--no-auto-update', '--sync-session=off', '--disable-client-telemetry', '--bash-env=off']) expect(inv.args).toContain(flag);
    expect(inv.args.slice(inv.args.indexOf('--output-format'), inv.args.indexOf('--output-format') + 2)).toEqual(['--output-format', 'json']);
    expect(valueOf(inv.args, '--session-id')).toEqual(['11111111-2222-4333-8444-555555555555']);
    expect(valueOf(inv.args, '--excluded-tools')).toEqual(['dynamic_workflows_manage,run_dynamic_workflow']);
    expect(inv.env).toEqual(COPILOT_ENV);
    expect(inv.env).not.toHaveProperty('COPILOT_ALLOW_ALL');
    const resumed = adapter.invocation('next', 'abc-session', '/workspace', { mode: 'builder' });
    expect(resumed.args).toContain('--resume=abc-session');
    expect(resumed.args).not.toContain('--session-id');
  });

  it('an assistant run: the other kind\'s temporary folder and the protected paths are denied; each internet level has its switches', () => {
    const at = (level: 'off' | 'search' | 'sites' | 'open', sites: string[] = []) => adapter.invocation('p', null, '/workspace', { mode: 'assistant', denyRead: ['/tmp/board/builder'], protect: ['/workspace/widgets/', '/workspace/board.json'], internet: { level, sites } }).args;
    const off = at('off');
    expect(valueOf(off, '--deny-tool').slice(COPILOT_DENIED_PATHS.length)).toEqual(['read(/tmp/board/builder/**)', 'write(/workspace/widgets/**)', 'write(/workspace/board.json)']);
    expect(valueOf(off, '--excluded-tools')).toEqual(['dynamic_workflows_manage,run_dynamic_workflow,web_fetch,semantic_code_search']);
    expect(off).toContain('--disable-builtin-mcps');
    expect(off.some((a) => a.startsWith('--allow-url') || a === '--allow-all-urls' || a.includes('web_search'))).toBe(false);
    const search = at('search');
    expect(valueOf(search, '--excluded-tools')).toEqual(['dynamic_workflows_manage,run_dynamic_workflow,web_fetch']);
    expect(search).toEqual(expect.arrayContaining(['--add-github-mcp-tool=web_search', '--allow-tool=github-mcp-server(web_search)', '--disable-mcp-server=githubiq']));
    expect(search).not.toContain('--disable-builtin-mcps');
    const sites = at('sites', ['example.com', '*.wikipedia.org']);
    expect(valueOf(sites, '--excluded-tools')).toEqual(['dynamic_workflows_manage,run_dynamic_workflow']);
    expect(sites.filter((a) => a.startsWith('--allow-url'))).toEqual(['--allow-url=example.com', '--allow-url=wikipedia.org', '--allow-url=*.wikipedia.org']);
    expect(sites).not.toContain('--allow-all-urls');
    expect(at('open')).toContain('--allow-all-urls');
  });

  it('model, thinking level and a check\'s runs', () => {
    const inv = adapter.invocation('p', null, '/workspace', { mode: 'assistant', model: 'claude-sonnet-5.5', effort: 'xhigh', check: true });
    expect(valueOf(inv.args, '--model')).toEqual(['claude-sonnet-5.5']);
    expect(valueOf(inv.args, '--reasoning-effort')).toEqual(['xhigh']);
    expect(inv.args).toContain('--no-custom-instructions');
    expect(adapter.efforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('the adapter: sign-in at GitHub\'s device page only, the plaintext question answered yes, the repo\'s language server file refused, every point built', () => {
    expect(adapter.signIn).toMatchObject({ kind: 'device-code', command: 'copilot', args: ['login', '--device-code'], hosts: ['github.com'] });
    const isLink = adapter.signIn!.isLink!;
    expect(isLink(new URL('https://github.com/login/device'))).toBe(true);
    for (const other of ['https://github.com/login/device?x=1', 'https://github.com/login/device#a', 'https://github.com/login/device?', 'https://github.com/login/device#', 'https://github.com/login/device/', 'https://github.com/login/oauth/authorize', 'https://github.com/']) expect(isLink(new URL(other)), other).toBe(false);
    expect(isLink(new URL('https://GitHub.com/login/device'))).toBe(true);
    expect(adapter.signIn!.hosts).toEqual(['github.com']);
    const screen = 'To authenticate, visit https://github.com/login/device and enter code AB12-CD34.\r\nWaiting for authorization...\r\n';
    expect(adapter.signIn!.userCode!(screen)).toBe('AB12-CD34');
    expect(adapter.signIn!.answers).toEqual([{ when: expect.any(RegExp), input: 'y\r' }]);
    expect(adapter.signIn!.answers![0]!.when.test('System keychain unavailable. Store token in plaintext config file? (y/N) ')).toBe(true);
    expect(adapter.signIn!.succeeded!('\r\nSigned in successfully as octocat!\r\n')).toBe(true);
    expect(adapter.signIn!.succeeded!('Waiting for authorization...')).toBe(false);
    expect(adapter.refusedRepoFiles).toEqual([...COPILOT_REFUSED_REPO_FILES]);
    expect(adapter.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect(adapter.internetLevels).toEqual(['off', 'search', 'sites', 'open']);
    expect(adapter.checkOutside).toBe(true);
  });
});

describe("GitHub Copilot CLI's JSON lines", () => {
  const ev = (type: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ type, data, id: 'e', timestamp: '2026-11-26T22:00:00.000Z', parentId: null, ...extra });
  const feed = (lines: string[]) => {
    const p = new CopilotParser('/workspace');
    const events = lines.flatMap((l) => p.feed(l));
    return { p, events };
  };

  it('text in pieces, a tool with its outcome, the session and the model; a subagent\'s words do not count', () => {
    const { p, events } = feed([
      ev('session.start', { sessionId: 'sess-1', selectedModel: 'gpt-5.5', reasoningEffort: 'medium' }),
      ev('assistant.message_delta', { messageId: 'm1', deltaContent: 'Hel' }),
      ev('assistant.message_delta', { messageId: 'm1', deltaContent: 'lo' }),
      ev('assistant.message', { messageId: 'm1', content: 'Hello', model: 'gpt-5.5', toolRequests: [] }),
      ev('tool.execution_start', { toolCallId: 'c1', toolName: 'bash', arguments: { command: 'id -un', description: 'who' } }),
      ev('tool.execution_complete', { toolCallId: 'c1', success: true, result: { content: 'work\n<shellId: 0 completed with exit code 0>' } }),
      ev('tool.execution_start', { toolCallId: 'c2', toolName: 'view', arguments: { path: '/home/copilot/.copilot/config.json' } }),
      ev('tool.execution_complete', { toolCallId: 'c2', success: false, error: { message: 'Permission denied because no interactive user response was available. Retry in an interactive session so the user can approve it, or try an alternative that does not require this permission.', code: 'denied' } }),
      ev('assistant.message_delta', { messageId: 'sub1', deltaContent: 'SUBAGENT' }, { agentId: 'a1' }),
      ev('assistant.message', { messageId: 'm2', content: 'Done.', model: 'gpt-5.5' }),
      ev('assistant.turn_end', { turnId: '0', model: 'gpt-5.5' }),
      JSON.stringify({ type: 'result', timestamp: 't', sessionId: 'sess-1', exitCode: 0, usage: { premiumRequests: 1 } }),
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('Hello\n\nDone.');
    expect(events.filter((e) => e.type === 'activity')).toHaveLength(2);
    expect(p.sessionId).toBe('sess-1');
    expect(p.model).toBe('gpt-5.5');
    expect(p.tools).toEqual([
      { name: 'bash', input: { command: 'id -un', description: 'who' }, error: false },
      { name: 'view', input: { path: '/home/copilot/.copilot/config.json' }, error: true, message: expect.stringMatching(/^Permission denied because no interactive user response/) },
    ]);
    expect(p.result({ code: 0, signal: null, stderr: '' })).toEqual({ ok: true, text: 'Done.', error: null });
    expect(JSON.stringify(events)).not.toContain('SUBAGENT');
  });

  it('errors by their kind: a missing login, an organisation\'s policy, a limit, a model it refuses', () => {
    const end = (type: string, message: string, stderr = '') => feed([ev('session.start', { sessionId: 's' }), ev('session.error', { errorType: type, message }), JSON.stringify({ type: 'result', sessionId: 's', exitCode: 1 })]).p.result({ code: 1, signal: null, stderr });
    expect(end('authentication', 'No authentication information found.').error).toMatchObject({ kind: 'auth' });
    expect(end('policy', 'Error: Access denied by policy settings').error).toEqual({ kind: 'auth', message: 'Error: Access denied by policy settings' });
    // The hub's words always there for an organisation's refusal (it says so instead of asking for a sign-in).
    expect(end('policy', 'Copilot CLI is disabled by your organization.').error).toEqual({ kind: 'auth', message: 'Access denied by policy settings: Copilot CLI is disabled by your organization.' });
    expect(end('authorization', 'You are not authorized to use Copilot.').error).toEqual({ kind: 'auth', message: 'Access denied by policy settings: You are not authorized to use Copilot.' });
    expect(end('authorization', '').error).toEqual({ kind: 'auth', message: 'Access denied by policy settings: GitHub Copilot CLI reported an error (authorization)' });
    expect(end('authentication', 'No authentication information found.').error?.message).toBe('No authentication information found.');
    expect(end('rate_limit', 'Sorry, you have been rate-limited.').error).toMatchObject({ kind: 'rate_limit' });
    expect(end('quota', 'You have used up your premium requests.').error).toMatchObject({ kind: 'rate_limit' });
    expect(end('query', "Model 'gpt-unknown' is not available.").error?.message).toContain('is not available');
    // A type that every object has a property of is no kind of the table's.
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(end(type, 'Something failed.').error?.kind, type).toBe('crash');
    // No result record (the program ended at once), its words on stderr.
    const crashed = feed([]).p.result({ code: 1, signal: null, stderr: 'Error: No authentication information found.\n' });
    expect(crashed.ok).toBe(false);
    expect(crashed.error?.kind).toBe('auth');
  });
});

describe('a login helper’s reason the runner does not know', () => {
  it('gets the general words, also a reason that every object has a property of', async () => {
    const adapters = [
      { adapter: antigravityAdapter({ loginProgram: ['board-test-helper'] }), general: 'agent.antigravity.unknown' },
      { adapter: copilotAdapter({ loginProgram: ['board-test-helper'], home: '/nowhere' }), general: 'agent.copilot.unknown' },
    ];
    for (const { adapter, general } of adapters) {
      for (const why of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'something-new']) {
        const run: RunCommand = async () => ({ code: 0, stdout: JSON.stringify({ state: 'unknown', why }), stderr: '' });
        const state = await adapter.status(run);
        expect(state.signedIn, `${adapter.name} ${why}`).toBeNull();
        expect(state.detailSaid?.code, `${adapter.name} ${why}`).toBe(general);
      }
    }
  });
});
