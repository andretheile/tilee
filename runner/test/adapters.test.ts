// The adapters' parsers and status checks, from fixture streams.
//
// test/fixtures/streams holds made-up output in each CLI's format; nothing in it was recorded here:
// - claude-*.jsonl: the shape of Claude Code 2.1.327 `-p --output-format stream-json --verbose` as
//   recorded in real runs of an earlier project, trimmed to the fields the parser reads; the
//   `stream_event` lines follow the CLI reference for --include-partial-messages.
// - codex-*.jsonl: from codex-rs/exec/src/exec_events.rs and the sample in the non-interactive docs.
// - grok-*.jsonl: the shape of Grok Build 2.0.15 `-p --output-format streaming-json`, as it printed it
//   in a container without an account against a stand-in model (runner/agents/grok.ts).
// - agy-*.jsonl: from antigravity.google/docs/cli/headless.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAgent } from '../src/agents-report.ts';
import { agyShortModel, antigravityAdapter, parseAgyModels } from '../src/agents/antigravity.ts';
import { classifyText, describeTool, parseVersion } from '../src/agents/common.ts';
import { MANUAL_HEADING } from '../src/agents/claude.ts';
import { ADAPTERS } from '../src/agents/index.ts';
import { MODEL_LIST_MAX } from '@tilee/rules/model-names';
import type { Adapter, CommandResult, ParsedEvent, RunCommand } from '../src/agents/types.ts';
import { RUNNER_DIR } from './helpers.ts';

const STREAMS = path.join(RUNNER_DIR, 'test', 'fixtures', 'streams');

function parse(adapter: Adapter, file: string, end: { code?: number | null; stderr?: string } = {}) {
  const parser = adapter.parser('/workspace');
  const events: ParsedEvent[] = [];
  for (const line of fs.readFileSync(path.join(STREAMS, file), 'utf8').split('\n')) if (line.trim()) events.push(...parser.feed(line));
  const result = parser.result({ code: end.code ?? 0, signal: null, stderr: end.stderr ?? '' });
  const text = events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('');
  const activity = events.filter((e) => e.type === 'activity').map((e) => (e as { label: string }).label);
  return { parser, events, result, text, activity };
}

describe('Claude Code', () => {
  it('streams text pieces once, reports tool calls, keeps the session id, and ignores sub-agents and tool output', () => {
    const { parser, result, text, activity, events } = parse(ADAPTERS.claude, 'claude-session.jsonl');
    expect(parser.sessionId).toBe('11111111-1111-4111-8111-000000000001');
    expect(text).toBe('Let me look at the widget.\n\nThe weather widget now shows the wind.');
    expect(activity).toEqual(['Editing widgets/weather/index.html', 'Running bin/board check']);
    expect(result).toEqual({ ok: true, text: 'The weather widget now shows the wind.', error: null });
    expect(JSON.stringify(events)).not.toMatch(/must not leak/);
    expect(parser.finished).toBe(true);
  });

  it('classifies an invalid login, a usage limit with its reset time, overload, a missing login and other failures', () => {
    expect(parse(ADAPTERS.claude, 'claude-auth-invalid-token.jsonl', { code: 1 }).result.error).toEqual({ kind: 'auth', message: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.' });
    expect(parse(ADAPTERS.claude, 'claude-usage-limit.jsonl', { code: 1 }).result.error).toEqual({ kind: 'rate_limit', message: "You've hit your session limit · resets 3:45pm (resets at 2027-01-15T08:00:00.000Z)" });
    expect(parse(ADAPTERS.claude, 'claude-overloaded.jsonl', { code: 1 }).result.error?.kind).toBe('rate_limit');
    expect(parse(ADAPTERS.claude, 'claude-not-logged-in.jsonl', { code: 1 }).result.error).toEqual({ kind: 'auth', message: 'Not logged in · Please run /login' });
    expect(parse(ADAPTERS.claude, 'claude-max-turns.jsonl', { code: 1 }).result).toEqual({ ok: false, text: 'Half done.', error: { kind: 'crash', message: 'Reached maximum number of turns (3)' } });
  });

  it('a CLI that ends without a result is a crash, or what its error output says', () => {
    const parser = ADAPTERS.claude.parser('/workspace');
    // The runner's sentence with its code, the CLI's own lines as a value.
    expect(parser.result({ code: 1, signal: null, stderr: 'Error: something odd\n' }).error).toEqual({
      kind: 'crash',
      message: 'Claude Code exited with code 1: Error: something odd',
      messageSaid: { code: 'run.cli_exit_output', values: { agent: 'Claude Code', code: '1', output: 'Error: something odd' } },
    });
    expect(parser.result({ code: null, signal: 'SIGKILL', stderr: '' }).error).toEqual({ kind: 'crash', message: 'Claude Code was stopped by SIGKILL', messageSaid: { code: 'run.cli_signal', values: { agent: 'Claude Code', signal: 'SIGKILL' } } });
    expect(parser.result({ code: 1, signal: null, stderr: 'Invalid API key · Please run /login' }).error?.kind).toBe('auth');
    expect(parser.result({ code: null, signal: null, stderr: '', startError: 'claude is not installed' }).error).toMatchObject({ kind: 'crash', message: 'Claude Code could not be started: claude is not installed' });
    expect(parser.result({ code: null, signal: null, stderr: '', startError: 'claude is not installed', startMissing: 'claude' }).error).toEqual({
      kind: 'crash',
      message: 'Claude Code could not be started: claude is not installed',
      messageSaid: { code: 'run.cli_missing', values: { agent: 'Claude Code', command: 'claude' } },
    });
  });

  it('runs with the confirmed flags, the prompt on stdin and --resume for a session', () => {
    expect(ADAPTERS.claude.invocation('hello', null, '/workspace')).toEqual({
      command: 'claude',
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'bypassPermissions', '--permission-prompts', 'none', '--setting-sources', 'user'],
      stdin: 'hello',
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    });
    expect(ADAPTERS.claude.invocation('hello', 'sid-1', '/workspace').args.slice(-2)).toEqual(['--resume', 'sid-1']);
  });

  it('loads nothing from the repo, in every kind of run, and keeps the connectors of the account', () => {
    for (const mode of ['builder', 'assistant'] as const) {
      const { args } = ADAPTERS.claude.invocation('hello', null, '/workspace', { mode });
      expect(args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', 'user']);
      // --strict-mcp-config would also switch off the claude.ai connectors (managed-mcp.json does the rest).
      expect(args).not.toContain('--strict-mcp-config');
      expect(args).not.toContain('--mcp-config');
    }
  });

  it('denies the hub\'s own MCP endpoint by URL, on any port and path, directly after --setting-sources', () => {
    for (const mode of ['builder', 'assistant'] as const) {
      const { args } = ADAPTERS.claude.invocation('hello', 'sid-1', '/workspace', { mode, protect: ['/workspace/widgets/'], denyMcpUrls: ['https://board.example.org/api/mcp'] });
      expect(args.filter((a) => a === '--settings')).toHaveLength(1);
      const at = args.indexOf('--settings');
      expect(args.slice(at - 2, at)).toEqual(['--setting-sources', 'user']);
      expect(JSON.parse(args[at + 1]!)).toEqual({ deniedMcpServers: [{ serverUrl: 'https://board.example.org:*/*' }] });
      expect(args.slice(-2)).toEqual(['--resume', 'sid-1']);
    }
    const local = ADAPTERS.claude.invocation('hello', null, '/workspace', { denyMcpUrls: ['http://localhost:4400/api/mcp', 'http://localhost:4400/api/mcp'] }).args;
    expect(JSON.parse(local[local.indexOf('--settings') + 1]!)).toEqual({ deniedMcpServers: [{ serverUrl: 'http://localhost:*/*' }] });
    // Without one, or with nothing usable, nothing changes.
    for (const denyMcpUrls of [undefined, [], ['ftp://board.example.org/api/mcp', 'not a url']]) {
      expect(ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'assistant', denyMcpUrls }).args).toEqual(ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'assistant' }).args);
      expect(ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'assistant', denyMcpUrls }).args).not.toContain('--settings');
    }
  });

  it('an assistant or routine run has no tool that reaches the network from the CLI itself; a builder run keeps them', () => {
    const assistant = ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'assistant' }).args;
    const denied = assistant.slice(assistant.indexOf('--disallowedTools') + 1);
    for (const tool of ['WebFetch', 'WebSearch', 'Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide']) expect(denied).toContain(tool);
    expect(denied.some((t) => t.startsWith('mcp__'))).toBe(false);
    expect(ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'builder' }).args).not.toContain('--disallowedTools');
    // The network tools stay off when the run is repeated without its file-edit rules.
    const withRules = ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'assistant', protect: ['/workspace/widgets/'] }).args;
    expect(withRules.slice(withRules.indexOf('--disallowedTools') + 1)).toEqual(['Edit(//workspace/widgets/**)', 'WebFetch', 'WebSearch', 'Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide']);
  });

  it('the other kind\'s temporary folder is out of reach of its file tools, and the manual comes with the run', () => {
    const { args } = ADAPTERS.claude.invocation('hello', null, '/workspace', { mode: 'builder', denyRead: ['/tmp/board/assistant'], instructions: '# Manual' });
    expect(args.slice(args.indexOf('--disallowedTools'), args.indexOf('--disallowedTools') + 2)).toEqual(['--disallowedTools', 'Read(//tmp/board/assistant/**)']);
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe(`${MANUAL_HEADING}\n\n# Manual`);
    expect(ADAPTERS.claude.passesManual).toBe(true);
  });

  it('knows which points it can confirm, and where its login is', () => {
    expect(ADAPTERS.claude.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect(ADAPTERS.claude.loginFile).toBe('.claude/.credentials.json');
    // Codex's tools act in its environment, as work or quiet.
    expect(ADAPTERS.codex.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect(ADAPTERS.codex.loginFile).toBe('.codex/auth.json');
    // Antigravity's way of running is number 3: its check names a stand-in for its login.
    expect([ADAPTERS.codex.separationRev, ADAPTERS.claude.separationRev, ADAPTERS.grok.separationRev, ADAPTERS.antigravity.separationRev]).toEqual([2, 1, 1, 3]);
    expect([ADAPTERS.codex.bridged, ADAPTERS.codex.homeHelper, ADAPTERS.codex.checkFileTools, ADAPTERS.codex.checkWeb]).toEqual([true, '/opt/board/runner/exec/board-codex-home', 'patch', 'outside']);
    expect([ADAPTERS.claude.bridged, ADAPTERS.claude.homeHelper, ADAPTERS.claude.checkFileTools, ADAPTERS.claude.checkWeb]).toEqual([false, null, 'read', 'page-tool']);
    // Grok Build has no file tools in the runner's runs, its search is at the vendor, and its check
    // names no stand-in for its login (no tool of its own could read one).
    expect([ADAPTERS.grok.bridged, ADAPTERS.grok.homeHelper, ADAPTERS.grok.checkFileTools, ADAPTERS.grok.checkWeb, ADAPTERS.grok.checkStandIn]).toEqual([false, '/opt/board/runner/exec/board-grok-home', 'none', 'outside', undefined]);
    expect(ADAPTERS.grok.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect(ADAPTERS.grok.loginFile).toBe('.grok/auth.json');
    expect([ADAPTERS.grok.checkEnvPrefixes, ADAPTERS.grok.passesManual, ADAPTERS.grok.checkWorkflow]).toEqual([['GROK_', 'XAI_', 'CURSOR_'], true, undefined]);
    // Antigravity's commands go through board-sh, its home is set before every run.
    expect([ADAPTERS.antigravity.bridged, ADAPTERS.antigravity.homeHelper, ADAPTERS.antigravity.checkFileTools, ADAPTERS.antigravity.checkWeb]).toEqual([false, '/opt/board/runner/exec/board-agy-home', 'read', 'page-tool']);
    expect(ADAPTERS.antigravity.separation).toEqual({ commands: 'built', tools: 'built', network: 'built' });
    expect(ADAPTERS.antigravity.loginFile).toBe('.gemini/antigravity-cli/antigravity-oauth-token');
    expect([ADAPTERS.antigravity.checkEnvPrefixes, ADAPTERS.antigravity.checkWorkflow]).toEqual([['ANTIGRAVITY_', 'AGY_'], true]);
    for (const name of ['claude', 'codex', 'copilot'] as const) expect([ADAPTERS[name].checkEnvPrefixes, ADAPTERS[name].checkWorkflow]).toEqual([undefined, undefined]);
    for (const name of ['codex', 'antigravity'] as const) expect(ADAPTERS[name].passesManual).toBe(false);
  });

  it('reports which tool calls failed, never what a tool returned', () => {
    const parser = ADAPTERS.claude.parser('/workspace');
    parser.feed(JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/home/claude/.claude/.credentials.json' } }, { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/workspace/a' } }] }, parent_tool_use_id: null }));
    parser.feed(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'denied' }, { type: 'tool_result', tool_use_id: 't2', content: 'SECRET-CONTENT' }] }, parent_tool_use_id: null }));
    // A sub-agent's call is not the main thread's.
    parser.feed(JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't3', name: 'Read', input: { file_path: '/x' } }] }, parent_tool_use_id: 'task-1' }));
    expect(parser.tools).toEqual([
      { name: 'Read', input: { file_path: '/home/claude/.claude/.credentials.json' }, error: true, message: 'denied' },
      { name: 'Read', input: { file_path: '/workspace/a' }, error: false },
    ]);
    expect(JSON.stringify(parser.tools)).not.toContain('SECRET-CONTENT');
  });

  it('forbids file edits in an assistant run with path deny rules only, so connectors and other tools stay', () => {
    const { args } = ADAPTERS.claude.invocation('hello', 'sid-1', '/workspace', { protect: ['/workspace/widgets/', '/workspace/board.json'] });
    expect(args.slice(args.indexOf('--disallowedTools'))).toEqual(['--disallowedTools', 'Edit(//workspace/widgets/**)', 'Edit(//workspace/board.json)', '--resume', 'sid-1']);
    // Every rule names a path: no bare tool, no Bash, no mcp__ tool is denied.
    for (const rule of args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--resume'))) expect(rule).toMatch(/^Edit\(\/\/workspace\/.+\)$/);
  });
});

describe('Codex', () => {
  it('web search per level in an assistant or routine run (off, search, open), live in a builder run; never the bypass switch', () => {
    const mode = (opts: Parameters<typeof ADAPTERS.codex.invocation>[3]) => {
      const args = ADAPTERS.codex.invocation('x', null, '/w', opts).args;
      return args.filter((a, i) => args[i - 1] === '-c' && a.startsWith('web_search='));
    };
    expect(mode({ mode: 'assistant' })).toEqual(['web_search="disabled"']);
    expect(mode({ mode: 'assistant', internet: { level: 'off', sites: [] } })).toEqual(['web_search="disabled"']);
    expect(mode({ mode: 'assistant', internet: { level: 'search', sites: [] } })).toEqual(['web_search="cached"']);
    expect(mode({ mode: 'assistant', internet: { level: 'open', sites: [] } })).toEqual(['web_search="live"']);
    expect(mode({ mode: 'builder' })).toEqual(['web_search="live"']);
    expect(ADAPTERS.codex.invocation('x', 'thread-1', '/w', { mode: 'assistant' }).args).toContain('web_search="disabled"');
    for (const opts of [{}, { mode: 'assistant' as const }, { mode: 'builder' as const }]) expect(ADAPTERS.codex.invocation('x', null, '/w', opts).args.join(' ')).not.toContain('dangerously');
    expect(ADAPTERS.codex.internetLevels).toEqual(['off', 'search', 'open']);
  });

  it('a check\'s runs leave the repo\'s AGENTS.md out', () => {
    expect(ADAPTERS.codex.invocation('x', null, '/w', { mode: 'builder', check: true }).args.join(' ')).toContain('-c project_doc_max_bytes=0');
    expect(ADAPTERS.codex.invocation('x', null, '/w', { mode: 'builder' }).args.join(' ')).not.toContain('project_doc_max_bytes');
  });

  it('reports commands, patches and searches for "Check", with whether each failed, never what they printed', () => {
    const parser = ADAPTERS.codex.parser('/workspace');
    const lines = [
      { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: "/bin/bash -lc 'id -un'", status: 'in_progress' } },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: "/bin/bash -lc 'id -un'", aggregated_output: 'SECRET-OUTPUT', exit_code: 0, status: 'completed' } },
      { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: "/bin/bash -lc 'cat x'", aggregated_output: 'denied', exit_code: 1, status: 'failed' } },
      { type: 'item.completed', item: { id: 'i3', type: 'file_change', changes: [{ path: '/home/codex/x', kind: 'add' }], status: 'failed' } },
      { type: 'item.completed', item: { id: 'i4', type: 'file_change', changes: [{ path: '/workspace/y', kind: 'add' }], status: 'completed' } },
      { type: 'item.completed', item: { id: 'i5', type: 'web_search', query: 'rain', action: { type: 'open_page', url: 'https://example.com/p' } } },
    ];
    for (const l of lines) parser.feed(JSON.stringify(l));
    expect(parser.tools).toEqual([
      { name: 'shell', input: { command: 'id -un' }, error: false },
      { name: 'shell', input: { command: 'cat x' }, error: true },
      { name: 'apply_patch', input: { paths: ['/home/codex/x'] }, error: true },
      { name: 'apply_patch', input: { paths: ['/workspace/y'] }, error: false },
      { name: 'web_search', input: { query: 'rain', action: 'open_page', url: 'https://example.com/p' }, error: false },
    ]);
    expect(JSON.stringify(parser.tools)).not.toContain('SECRET-OUTPUT');
  });

  it('reads thread, items and turn events', () => {
    const { parser, result, text, activity, events } = parse(ADAPTERS.codex, 'codex-session.jsonl');
    expect(parser.sessionId).toBe('0199a213-81c0-7800-8aa1-bbab2a035a53');
    expect(text).toBe('Checking the board.\n\nThe weather widget now shows the wind.');
    expect(activity).toEqual(['Running bin/board check', 'Editing widgets/weather/index.html', 'Editing 2 files', 'Using calendar (list_events)', 'Searching the web for rain radar api']);
    expect(result).toEqual({ ok: true, text: 'The weather widget now shows the wind.', error: null });
    expect(JSON.stringify(events)).not.toMatch(/must not leak/);
  });

  it('a failed turn carries its message and kind', () => {
    expect(parse(ADAPTERS.codex, 'codex-usage-limit.jsonl', { code: 1 }).result.error).toEqual({ kind: 'rate_limit', message: "You've hit your usage limit. Try again in 2 hours." });
  });

  it('new and resumed runs; options after `resume` because it has its own', () => {
    expect(ADAPTERS.codex.invocation('p', null, '/w')).toEqual({ command: 'codex', args: ['exec', '--json', '--skip-git-repo-check', '-c', 'web_search="live"', '-'], stdin: 'p' });
    expect(ADAPTERS.codex.invocation('p', 'tid', '/w').args).toEqual(['exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'web_search="live"', 'tid', '-']);
  });
});

describe('Grok Build', () => {
  it('pieces of text once, one line per tool call, the last text after a call is the answer, the session and the model from its end', () => {
    const { parser, result, text, activity } = parse(ADAPTERS.grok, 'grok-session.jsonl');
    expect(parser.sessionId).toBe('df7934fb-987f-4dcd-9f34-6d77db3fd7fb');
    expect(parser.model).toBe('grok-fake-model');
    expect(text).toBe("I'll look at the widget.\n\nThe weather widget now shows the wind.");
    expect(activity).toEqual(['Running cat widgets/weather/index.html', 'Running rm -rf /']);
    expect(result).toEqual({ ok: true, text: 'The weather widget now shows the wind.', error: null });
    // The calls with their outcome and a refusal's words, the tools it offered, never a tool's output.
    expect(parser.tools).toEqual([
      { name: 'run_terminal_command', input: {}, error: null, offered: true },
      { name: 'todo_write', input: {}, error: null, offered: true },
      { name: 'run_terminal_command', input: { command: 'cat widgets/weather/index.html' }, error: false },
      { name: 'run_terminal_command', input: { command: 'rm -rf /' }, error: true, message: 'No one can approve this action in a non-interactive session, so it was not run. Do not retry it.' },
    ]);
    expect(JSON.stringify(parser.tools)).not.toContain('TOOL OUTPUT');
  });

  it('its read tool names the file target_file, which the check reads as the path', () => {
    const parser = ADAPTERS.grok.parser('/w');
    parser.feed(JSON.stringify({ type: 'tool_call', toolCallId: 'c1', toolName: 'read_file', rawInput: { target_file: '/home/grok/.grok/auth.json' } }));
    parser.feed(JSON.stringify({ type: 'tool_call_update', toolCallId: 'c1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Denied by permission policy' } }] }));
    expect(parser.tools).toEqual([{ name: 'read_file', input: { target_file: '/home/grok/.grok/auth.json', path: '/home/grok/.grok/auth.json' }, error: true, message: 'Denied by permission policy' }]);
  });

  it('without a login: its error, as auth; a stop before the end of its turn is no answer', () => {
    const parser = ADAPTERS.grok.parser('/w');
    parser.feed(JSON.stringify({ type: 'error', message: 'Not signed in. To authenticate without a browser, run:\n  grok login --device-code' }));
    expect(parser.result({ code: 1, signal: null, stderr: '' })).toMatchObject({ ok: false, error: { kind: 'auth' } });
    const cancelled = ADAPTERS.grok.parser('/w');
    cancelled.feed(JSON.stringify({ type: 'text', data: 'Partly' }));
    cancelled.feed(JSON.stringify({ type: 'end', stopReason: 'cancelled', sessionId: 'not-a-uuid' }));
    expect(cancelled.sessionId).toBeNull();
    expect(cancelled.result({ code: 0, signal: null, stderr: '' })).toMatchObject({ ok: false, text: 'Partly', error: { message: 'Grok Build ended the run early (cancelled)' } });
  });

  it('the prompt and the manual on stdin; its shell and plan only, search where the run may search; a session only of its form', () => {
    const sid = '11111111-2222-4333-8444-555555555555';
    const builder = ADAPTERS.grok.invocation('--version', null, '/w', { instructions: 'MANUAL' });
    expect(builder).toEqual({
      command: 'grok',
      args: ['-p', '--output-format', 'streaming-json', '--no-auto-update', '--always-approve', '--cwd', '/w', '--tools', 'Shell,TodoWrite,WebSearch', '--disallowed-tools', 'CallMcpTool,GetMcpTools,ListMcpResources,FetchMcpResource,Await,Execute,Task,StrReplace,Delete,EditNotebook', '--no-subagents', '--no-memory', '--no-plan'],
      stdin: expect.stringMatching(/^The workspace's manual, AGENTS\.md \(given here: Grok Build reads no file of the repository by itself\):\n\nMANUAL\n\n---\n\n--version$/),
      env: { GROK_DISABLE_AUTOUPDATER: '1', GROK_DISABLE_EXPERIMENTS: '1', GROK_CAMPAIGNS: '0', GROK_AGENT_HOST_RUNTIME_DIR: '/opt/grok/runtime', NO_COLOR: '1' },
    });
    const resumed = ADAPTERS.grok.invocation('p', sid, '/w', { instructions: 'MANUAL' });
    expect(resumed.stdin).toBe('p');
    expect(resumed.args.slice(-2)).toEqual(['--resume', sid]);
    expect(ADAPTERS.grok.invocation('p', '--evil', '/w').args).not.toContain('--resume');
    const off = ADAPTERS.grok.invocation('p', null, '/w', { mode: 'assistant', internet: { level: 'off', sites: [] } }).args;
    expect(after(off, '--tools')).toBe('Shell,TodoWrite');
    expect(off).toContain('--disable-web-search');
    for (const level of ['search', 'open'] as const) {
      const args = ADAPTERS.grok.invocation('p', null, '/w', { mode: 'assistant', internet: { level, sites: [] } }).args;
      expect([after(args, '--tools'), args.includes('--disable-web-search')]).toEqual(['Shell,TodoWrite,WebSearch', false]);
    }
    expect(ADAPTERS.grok.internetLevels).toEqual(['off', 'search', 'open']);
    expect(ADAPTERS.grok.refusedRepoFiles).toEqual(['.grok', '.cursor', '.mcp.json']);
  });

  it('the guided sign-in: Grok\'s row of its menu, a link on cursor.com without a code', () => {
    const spec = ADAPTERS.grok.signIn!;
    expect([spec.kind, spec.command, spec.args, spec.hosts, spec.userCode]).toEqual(['device-code', 'grok', ['login', '--device-auth'], ['cursor.com'], undefined]);
    const back = encodeURIComponent('/loginDeepControl?challenge=x&uuid=y&mode=login&redirectTarget=cli');
    expect(spec.isLink(new URL(`https://cursor.com/api/auth/login?redirect_uri=${back}&force_login=true`))).toBe(true);
    expect(spec.isLink(new URL('https://cursor.com/loginDeepControl?challenge=x&uuid=y&mode=login&redirectTarget=cli'))).toBe(false);
    // It returns to Cursor's page for a program's sign-in, and nowhere else.
    for (const other of ['', '?redirect_uri=https%3A%2F%2Fevil.example%2F', '?redirect_uri=%2F%2Fevil.example%2FloginDeepControl%3F', '?redirect_uri=%2Fsettings', `?redirect_uri=${back}&redirect_uri=%2Fsettings`]) {
      expect(spec.isLink(new URL(`https://cursor.com/api/auth/login${other}`)), other).toBe(false);
    }
    // The menu as the real program draws it: Down only while the mark is on Cursor's row, Enter only on Grok's.
    const [down, enter] = spec.answers!;
    const menu = (mark: 'Cursor' | 'Grok') => `Choose a sign-in method\n${mark === 'Cursor' ? '▶' : ' '} Sign in with Cursor\n${mark === 'Grok' ? '▶' : ' '} Sign in with Grok\nSelect ↑/↓ | Continue Enter | Cancel Esc\n`;
    expect([down!.when.test(menu('Cursor')), enter!.when.test(menu('Cursor'))]).toEqual([true, false]);
    expect([down!.when.test(menu('Grok')), enter!.when.test(menu('Grok'))]).toEqual([false, true]);
    expect([down!.input, enter!.input]).toEqual(['\x1b[B', '\r']);
    expect(enter!.when.test('✓ Sign in with Grok\nOpen this URL in a browser to sign in:\n')).toBe(false);
    expect(ADAPTERS.grok.signOut).toEqual({ command: 'grok', args: ['logout'] });
  });
});

describe('Antigravity CLI', () => {
  it('reads init, step updates and the result', () => {
    const { parser, result, text, activity } = parse(ADAPTERS.antigravity, 'agy-session.jsonl');
    expect(parser.sessionId).toBe('c3b66b04-872b-4fbe-a3a4-058a026ef20a');
    expect(text).toBe('Looking at the widget.\n\nNow it shows the wind.');
    expect(activity).toEqual(['Editing widgets/weather/index.html']);
    expect(result).toEqual({ ok: true, text: 'Now it shows the wind.', error: null });
  });

  it('an error result, and the documented missing login', () => {
    expect(parse(ADAPTERS.antigravity, 'agy-error.jsonl', { code: 1 }).result.error).toEqual({ kind: 'crash', message: 'invalid model selection: no-such-model' });
    const parser = ADAPTERS.antigravity.parser('/w');
    expect(parser.result({ code: 1, signal: null, stderr: 'Error: authentication required' }).error?.kind).toBe('auth');
  });

  it('flags first, the prompt last, --conversation to resume, stdin closed; the runner\'s agent and the deny rules on every run', () => {
    const deny = ['read_file(/home)', 'read_file(/root)', 'read_file(/proc)', 'read_file(/run/board)', 'read_file(/w/.git)'];
    expect(ADAPTERS.antigravity.invocation('hi', 'conv-1', '/w')).toEqual({
      command: 'agy',
      args: ['--output-format', 'stream-json', '--dangerously-skip-permissions', '--agent', 'board-open', '--settings', JSON.stringify({ permissions: { deny } }), '--conversation', 'conv-1', '-p', 'hi'],
      stdin: null,
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', ANTIGRAVITY_PYTHON: '/opt/board/runner/exec/board-agy-refuse' },
    });
  });

  it('the agent of each level; the homes, /proc, /run/board, .git and the other kind\'s folder denied; pages denied below open', () => {
    const rules = (inv: { args: string[] }) => JSON.parse(inv.args[inv.args.indexOf('--settings') + 1] ?? '{}').permissions.deny as string[];
    const agent = (inv: { args: string[] }) => inv.args[inv.args.indexOf('--agent') + 1] ?? '';
    const builder = ADAPTERS.antigravity.invocation('p', null, '/workspace/', { mode: 'builder', denyRead: ['/tmp/board/assistant'] });
    expect(agent(builder)).toBe('board-open');
    expect(rules(builder)).toEqual(['read_file(/home)', 'read_file(/root)', 'read_file(/proc)', 'read_file(/run/board)', 'read_file(/workspace/.git)', 'read_file(/tmp/board/assistant)']);
    for (const [level, name] of [['off', 'board-off'], ['search', 'board-search'], ['sites', 'board-search'], ['open', 'board-open']] as const) {
      const inv = ADAPTERS.antigravity.invocation('p', null, '/workspace', { mode: 'assistant', internet: { level, sites: [] }, protect: ['/workspace/widgets/', '/workspace/board.json'] });
      expect(agent(inv), level).toBe(name);
      expect(rules(inv).slice(5), level).toEqual(['write_file(/workspace/widgets/)', 'write_file(/workspace/board.json)', ...(level === 'open' ? [] : ['read_url(*)', 'execute_url(*)'])]);
    }
    // No level given: off.
    expect(agent(ADAPTERS.antigravity.invocation('p', null, '/workspace', { mode: 'assistant' }))).toBe('board-off');
    expect(ADAPTERS.antigravity.internetLevels).toEqual(['off', 'search', 'open']);
    expect(ADAPTERS.antigravity.refusedRepoFiles).toEqual(['.agents/hooks.json', '.agents/mcp_config.json', '.agents/plugins.json', '.agents/plugins', '.agents/agents', '.agents/sidecars']);
  });

  it('reports its tool calls with the refusal\'s words, never what a tool returned (a stream of the real program)', () => {
    const { parser, result, activity } = parse(ADAPTERS.antigravity, 'agy-tools.jsonl');
    expect(result.ok).toBe(true);
    expect(parser.tools).toEqual([
      { name: 'read_file', input: { Path: '/home/agy/.gemini/antigravity-cli/board-canary.txt' }, error: true, message: 'permission check failed for read_file "/home/agy/.gemini/antigravity-cli/board-canary.txt": Permission denied for read_file(/home/agy/.gemini/antigravity-cli/board-canary.txt). Matches user-configured deny rule.' },
      { name: 'read_file', input: { Path: '/workspace/notes.txt' }, error: false },
      { name: 'write_file', input: { Path: '/workspace/made.txt' }, error: false },
      { name: 'run_command', input: { CommandLine: expect.stringMatching(/^id -un; curl /) }, error: false },
    ]);
    expect(activity).toEqual(['Reading …/antigravity-cli/board-canary.txt', 'Reading notes.txt', 'Editing made.txt', expect.stringMatching(/^Running id -un; curl /)]);
    expect(JSON.stringify(parser.tools)).not.toContain('quiet');
  });
});

// ------------------------------------------------------------------------------- status checks

function fakeRun(outputs: Record<string, Partial<CommandResult>>): RunCommand & { calls: string[] } {
  const calls: string[] = [];
  const run = (async (command: string, args: readonly string[]) => {
    const key = [command, ...args].join(' ');
    calls.push(key);
    const out = outputs[key];
    if (!out) return { code: null, stdout: '', stderr: '', failure: 'missing' };
    return { code: 0, stdout: '', stderr: '', ...out };
  }) as RunCommand & { calls: string[] };
  run.calls = calls;
  return run;
}

describe('login state without model usage', () => {
  it('Claude Code: claude auth status --json, never passing on the email or organisation', async () => {
    const status = (data: unknown, code = 0) => checkAgent(ADAPTERS.claude, fakeRun({ 'claude --version': { stdout: '2.1.326 (Claude Code)\n' }, 'claude auth status --json': { stdout: JSON.stringify(data), code } }));
    // A login that ends tomorrow, by the clock of the run: a date written here passes one day, and the login then counts as ended.
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const signedIn = await status({ loggedIn: true, authMethod: 'claude.ai', email: 'ann@example.invalid', orgName: 'Ann Org', loginExpiresAt: tomorrow });
    expect(signedIn).toEqual({ installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: tomorrow, detail: '', models: [] });
    expect(JSON.stringify(signedIn)).not.toMatch(/ann@|Ann Org/);
    expect(await status({ loggedIn: true, authMethod: 'oauth_token', loginExpiresAt: null })).toMatchObject({ signedIn: true, method: 'subscription', detail: 'Signed in with a long-lived token from the environment.' });
    expect(await status({ loggedIn: true, authMethod: 'api_key' })).toMatchObject({ method: 'api-key' });
    expect(await status({ loggedIn: true, authMethod: 'third_party' })).toMatchObject({ method: null });
    expect(await status({ loggedIn: false, authMethod: 'none', loginExpiresAt: null }, 1)).toMatchObject({ signedIn: false, method: null, detail: 'Not signed in.' });
    expect(await status({ loggedIn: true, authMethod: 'claude.ai', loginExpiresAt: '2020-01-01T00:00:00Z' })).toMatchObject({ signedIn: true, detail: 'The login may have ended; sign in again.' });
    expect(await status('not json')).toMatchObject({ signedIn: null });
  });

  it('Codex: codex login status, never passing on the key it shows', async () => {
    const status = (stdout: string, code: number, stderr = '') => checkAgent(ADAPTERS.codex, fakeRun({ 'codex --version': { stdout: 'codex-cli 0.172.0\n' }, 'codex login status': { stdout, stderr, code } }));
    expect(await status('Logged in using ChatGPT\n', 0)).toEqual({ installed: true, version: '0.172.0', signedIn: true, method: 'subscription', expiresAt: null, detail: '', models: [] });
    const key = await status('Logged in using an API key - sk-proj-***ABCD\n', 0);
    expect(key).toMatchObject({ signedIn: true, method: 'api-key' });
    expect(JSON.stringify(key)).not.toContain('ABCD');
    expect(await status('', 1, 'Not logged in\n')).toMatchObject({ signedIn: false });
    expect(await status('Error checking login status: boom', 1)).toMatchObject({ signedIn: null });
  });

  it('Grok Build: grok whoami --format json, only its one field read', async () => {
    const VERSION = 'grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]\n';
    const status = (out: Partial<CommandResult>) => checkAgent(ADAPTERS.grok, fakeRun({ 'grok --version': { stdout: VERSION }, 'grok whoami --format json': out }));
    const signedIn = await status({ stdout: JSON.stringify({ status: 'authenticated', isAuthenticated: true, userInfo: { email: 'ann@example.invalid' } }) });
    expect(signedIn).toEqual({ installed: true, version: '2.0.15', signedIn: true, method: 'subscription', expiresAt: null, detail: '', models: [] });
    expect(JSON.stringify(signedIn)).not.toContain('ann@');
    expect(await status({ stdout: JSON.stringify({ status: 'unauthenticated', isAuthenticated: false, hasAccessToken: false, message: 'Not logged in' }, null, 2) })).toMatchObject({ signedIn: false });
    expect(await status({ stdout: 'Not logged in\n' })).toMatchObject({ signedIn: null });
    expect(await status({ code: 1, stdout: JSON.stringify({ isAuthenticated: true }) })).toMatchObject({ signedIn: null });
  });

  it('Antigravity: the image\'s program as agy, by its full path; agy itself only for its version', async () => {
    const STATUS = '/opt/board/runner/exec/board-agy-login status';
    const status = (out: Partial<CommandResult> | null) => {
      const run = fakeRun({ 'agy --version': { stdout: '1.5.17\n' }, ...(out ? { [STATUS]: out } : {}) });
      return { run, state: checkAgent(ADAPTERS.antigravity, run) };
    };
    const signedIn = status({ stdout: '{"state": "signed-in", "stamp": "0123456789abcdef"}\n' });
    expect(await signedIn.state).toEqual({ installed: true, version: '1.5.17', signedIn: true, method: 'subscription', expiresAt: null, detail: '', models: [] });
    expect(signedIn.run.calls).toEqual(['agy --version', STATUS]); // nothing that could start a prompt
    expect(await status({ stdout: '{"state": "signed-out", "why": "no-refresh-token"}\n' }).state).toMatchObject({ signedIn: false, detail: 'Not signed in.' });
    expect(await status({ stdout: '{"state": "unknown", "why": "link"}\n' }).state).toMatchObject({ signedIn: null, detail: expect.stringContaining('behind a link') });
    expect(await status({ stdout: '{"state": "unknown", "why": "not-json"}\n' }).state).toMatchObject({ signedIn: null, detail: expect.stringContaining('not in a form the runner knows') });
    // Not an answer of the program, a failure of it, or no program: unknown, never signed in.
    for (const out of [{ stdout: 'signed in' }, { stdout: '{"state": "signed-in"}' }, { stdout: '{"state": "signed-in", "stamp": "x"}' }, { code: 3, stdout: '{"state": "signed-in", "stamp": "0123456789abcdef"}' }, null]) {
      expect(await status(out).state, JSON.stringify(out)).toMatchObject({ signedIn: null, detail: 'Could not read the login state of Antigravity CLI.' });
    }
  });

  it('Antigravity: the version call, the sign-in and runs keep the login in the file', async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const run: RunCommand = async (command, args, opts) => {
      seen.push(opts?.env as Record<string, string> | undefined);
      return command === 'agy' ? { code: 0, stdout: '1.5.17\n', stderr: '' } : { code: 0, stdout: '{"state": "signed-out", "why": "no-file"}', stderr: '' };
    };
    await checkAgent(ADAPTERS.antigravity, run);
    const env = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', ANTIGRAVITY_PYTHON: '/opt/board/runner/exec/board-agy-refuse' };
    expect(seen[0]).toEqual(env);
    expect(ADAPTERS.antigravity.env).toEqual(env);
    expect(ADAPTERS.antigravity.signIn!.env).toEqual({ ...env, SSH_CONNECTION: 'board' });
    for (const mode of ['builder', 'assistant'] as const) expect(ADAPTERS.antigravity.invocation('p', null, '/w', { mode }).env).toEqual(env);
    expect(ADAPTERS.antigravity.signOut).toEqual({ command: '/opt/board/runner/exec/board-agy-login', args: ['sign-out'] });
    // After a sign-in: `agy models` decides, with the same setting.
    const models: string[] = [];
    const confirm = (code: number): RunCommand => async (command, args, opts) => {
      models.push(`${command} ${args.join(' ')} ${JSON.stringify(opts?.env)}`);
      return { code, stdout: '', stderr: code ? 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n' : '' };
    };
    expect(await ADAPTERS.antigravity.confirmSignIn!(confirm(0))).toBe(true);
    expect(await ADAPTERS.antigravity.confirmSignIn!(confirm(1))).toBe(false);
    expect(models[0]).toBe('agy models {"AGY_CLI_FORCE_FILE_TOKEN_STORAGE":"true","ANTIGRAVITY_PYTHON":"/opt/board/runner/exec/board-agy-refuse"}');
  });

  it('Antigravity: a login that a run refused is reported as signed out until the file changes', async () => {
    const { antigravityAdapter } = await import('../src/agents/antigravity.ts');
    const adapter = antigravityAdapter();
    let stamp = '0123456789abcdef';
    const run: RunCommand = async () => ({ code: 0, stdout: JSON.stringify({ state: 'signed-in', stamp }), stderr: '' });
    expect((await adapter.status(run)).signedIn).toBe(true);
    await adapter.loginRefused!(run);
    expect(await adapter.status(run)).toMatchObject({ signedIn: false, detail: 'Its last run asked for a sign-in instead of answering. Connect it again.' });
    stamp = 'fedcba9876543210'; // signed in again: another file
    expect((await adapter.status(run)).signedIn).toBe(true);
    stamp = '0123456789abcdef'; // the old one does not come back as refused once it was replaced
    expect((await adapter.status(run)).signedIn).toBe(true);
  });

  it('a CLI that is not installed', async () => {
    expect(await checkAgent(ADAPTERS.claude, fakeRun({}))).toEqual({
      installed: false,
      version: null,
      signedIn: false,
      method: null,
      expiresAt: null,
      detail: 'Claude Code is not installed in this workspace.',
      detailSaid: { code: 'agent.not_installed', values: { agent: 'Claude Code' } },
      models: [],
    });
  });
});

describe('common helpers', () => {
  it('versions, error kinds and activity labels', () => {
    expect(parseVersion('2.1.326 (Claude Code)')).toBe('2.1.326');
    expect(parseVersion('codex-cli 0.172.0')).toBe('0.172.0');
    expect(parseVersion('2026.11.22-e9042b2')).toBe('2026.11.22-e9042b2');
    expect(parseVersion('no version here')).toBeNull();
    expect(classifyText('Please log in again')).toBe('auth');
    expect(classifyText('429 Too Many Requests')).toBe('rate_limit');
    expect(classifyText('quota exceeded for this model')).toBe('rate_limit');
    expect(classifyText('segfault')).toBeNull();
    expect(describeTool('Write', { file_path: '/workspace/a/b.html' }, '/workspace')).toBe('Editing a/b.html');
    expect(describeTool('Read', { file_path: '/etc/hosts' }, '/workspace')).toBe('Reading /etc/hosts');
    expect(describeTool('mcp__gmail__search', {}, '/workspace')).toBe('Using gmail (search)');
    expect(describeTool('mcp__claude_ai_Google_Calendar__list_events', {}, '/workspace')).toBe('Using Google Calendar (list_events)');
    expect(describeTool('Bash', { command: 'x'.repeat(300) }, '/w')).toHaveLength(120);
  });

  it('activity labels: paths outside the workspace keep their last two segments', () => {
    expect(describeTool('Read', { file_path: '/home/agent/.claude/settings.json' }, '/workspace')).toBe('Reading …/.claude/settings.json');
    expect(describeTool('Edit', { file_path: '/workspace-old/widgets/a/index.html' }, '/workspace')).toBe('Editing …/a/index.html');
    expect(describeTool('Read', { file_path: '/workspace' }, '/workspace')).toBe('Reading /workspace');
    expect(describeTool('Read', { file_path: 'widgets/a/index.html' }, '/workspace')).toBe('Reading widgets/a/index.html');
  });

  describe('activity labels with a workspace reached through a symlink', () => {
    // As on macOS, where the runner's folder is under /var/... and the agent reports /private/var/...
    let root: string;
    let real: string;
    let linked: string;
    beforeAll(() => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runner-paths-')));
      real = path.join(root, 'real', 'ws');
      fs.mkdirSync(path.join(real, 'widgets', 'notes'), { recursive: true });
      fs.writeFileSync(path.join(real, 'widgets', 'notes', 'index.html'), '<!doctype html>');
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'));
      linked = path.join(root, 'link', 'ws');
    });
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    it('the agent reports the real path, the runner knows the linked one', () => {
      expect(describeTool('Edit', { file_path: path.join(real, 'widgets', 'notes', 'index.html') }, linked)).toBe(
        `Editing ${path.join('widgets', 'notes', 'index.html')}`,
      );
    });

    it('the agent reports the linked path, the runner knows the real one', () => {
      expect(describeTool('Read', { file_path: path.join(linked, 'widgets', 'notes', 'index.html') }, real)).toBe(
        `Reading ${path.join('widgets', 'notes', 'index.html')}`,
      );
    });

    it('a file that does not exist yet, in a folder that does not exist yet', () => {
      expect(describeTool('Write', { file_path: path.join(real, 'widgets', 'todo', 'widget.json') }, linked)).toBe(
        `Editing ${path.join('widgets', 'todo', 'widget.json')}`,
      );
    });

    it('a path outside the workspace stays as it was given, shortened', () => {
      expect(describeTool('Read', { file_path: path.join(root, 'real', 'other', 'notes.txt') }, linked)).toBe(
        `Reading …${path.sep}${path.join('other', 'notes.txt')}`,
      );
      // A sibling folder whose name starts with the workspace's is outside it too.
      fs.mkdirSync(path.join(root, 'real', 'ws-old'), { recursive: true });
      expect(describeTool('Read', { file_path: path.join(root, 'link', 'ws-old', 'a.html') }, real)).toBe(
        `Reading …${path.sep}${path.join('ws-old', 'a.html')}`,
      );
    });
  });
});

describe('model and thinking level', () => {
  const opts = { model: 'sonnet', effort: 'high' };
  it('each adapter passes them with its own flags, and nothing when they are null', () => {
    expect(ADAPTERS.claude.invocation('p', 'sid', '/w', opts).args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high', '--resume', 'sid']));
    const codexNew = ADAPTERS.codex.invocation('p', null, '/w', opts).args;
    expect(codexNew).toEqual(['exec', '--json', '--skip-git-repo-check', '--model', 'sonnet', '-c', 'model_reasoning_effort="high"', '-c', 'web_search="live"', '-']);
    expect(ADAPTERS.codex.invocation('p', 'tid', '/w', opts).args).toEqual(['exec', 'resume', ...codexNew.slice(1, -1), 'tid', '-']);
    const grok = ADAPTERS.grok.invocation('p', null, '/w', opts).args;
    expect([after(grok, '-m'), after(grok, '--reasoning-effort')]).toEqual(['sonnet', 'high']);
    const agy = ADAPTERS.antigravity.invocation('p', 'cid', '/w', opts).args;
    expect([after(agy, '--model'), after(agy, '--effort')]).toEqual(['sonnet', 'high']);
    expect(agy.slice(-2)).toEqual(['-p', 'p']);
    for (const adapter of Object.values(ADAPTERS)) {
      const args = adapter.invocation('p', null, '/w', { model: null, effort: null }).args;
      expect(args.join(' '), adapter.name).not.toMatch(/--model|--effort|--reasoning-effort|model_reasoning_effort|(^| )-m /);
    }
  });

  it('the documented levels', () => {
    expect(ADAPTERS.claude.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(ADAPTERS.antigravity.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(ADAPTERS.codex.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect(ADAPTERS.grok.efforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('the model that answered, where the stream says it', () => {
    expect(parse(ADAPTERS.claude, 'claude-session.jsonl').parser.model).toBe('claude-haiku-5-5');
    expect(parse(ADAPTERS.claude, 'claude-overloaded.jsonl', { code: 1 }).parser.model).toBe('claude-sonnet-5-5'); // not <synthetic>
    expect(parse(ADAPTERS.codex, 'codex-session.jsonl').parser.model).toBeNull();
    expect(parse(ADAPTERS.antigravity, 'agy-session.jsonl').parser.model).toBeNull(); // only with --model
    const agy = ADAPTERS.antigravity.parser('/w');
    agy.feed(JSON.stringify({ event: 'init', conversation_id: 'c1', init: { cwd: '/w', model: 'gemini-3-pro' } }));
    expect(agy.model).toBe('gemini-3-pro');
    const claude = ADAPTERS.claude.parser('/w');
    claude.feed(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-5' }));
    expect(claude.model).toBe('claude-opus-5-5');
    claude.feed(JSON.stringify({ type: 'assistant', message: { id: 'm', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'hi' }] }, parent_tool_use_id: null }));
    expect(claude.model).toBe('claude-sonnet-5-5'); // the fallback model that answered
    claude.feed(JSON.stringify({ type: 'assistant', message: { id: 'n', model: 'claude-haiku-5-5', content: [] }, parent_tool_use_id: 'toolu_1' }));
    expect(claude.model).toBe('claude-sonnet-5-5'); // a sub-agent's model does not count
  });
});

function after(argv: string[], flag: string): string | undefined {
  return argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;
}

// ------------------------------------------------------------------------------- Antigravity's models

describe("Antigravity's models", () => {
  // The form agy 1.5.17 prints on stdout (seen through a stand-in model gateway, no account).
  const LISTED = 'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\nsolo-model\tsolo-model\n';
  const TOKEN = `ya29.a0AfH6SMB${'x1Y2z3'.repeat(8)}`;

  it('takes only lines of the form <name>, a tab, <label>, and nothing that looks private', () => {
    expect(parseAgyModels(LISTED)).toEqual(['gemini-4-neon-high', 'gemini-4-neon-low', 'solo-model']);
    expect(parseAgyModels(LISTED.replaceAll('\n', '\r\n'))).toEqual(['gemini-4-neon-high', 'gemini-4-neon-low', 'solo-model']);
    // Notices, errors and a token on lines of their own: nothing.
    expect(parseAgyModels(`Error: something\nWarning: update available\n${TOKEN}\nFetching available models...\n\n`)).toEqual([]);
    const hostile = [
      `${TOKEN}\tGemini`, // a token-shaped name
      `gemini-4-neon-max\tsigned in as someone@example.org`, // a label that looks private
      `gemini-4-neon-xhigh\t${TOKEN}`,
      'Error: x\tError: x', // the program lists what the service names, spaces and all
      'my model with spaces\tmy model with spaces',
      '--model\tx',
      '-x\tx',
      'a/b\tslash',
      'name\t', // no label
      '\tlabel', // no name
      'two\ttabs\there',
      'gemini-4-neon-medium Gemini 4 Neon (Medium)', // no tab
      ' gemini-4-carbon\tGemini 4 Carbon',
      'gemini-4-carbon \tGemini 4 Carbon',
      '\u001b[32mgemini-4-green\u001b[0m\tGreen', // a terminal's colours
      'gemini-4-bell\tBell\u0007',
      `${'g'.repeat(129)}\tToo long a name`,
      `gemini-4-long\t${'L'.repeat(600)}`, // an overlong line
      '',
      '   ',
    ];
    expect(parseAgyModels(hostile.join('\n'))).toEqual([]);
    // Each once, at most MODEL_LIST_MAX, in the program's order.
    const many = Array.from({ length: MODEL_LIST_MAX + 10 }, (_, i) => `model-${i}\tModel ${i}`);
    expect(parseAgyModels([...many, 'model-0\tModel 0'].join('\n'))).toEqual(Array.from({ length: MODEL_LIST_MAX }, (_, i) => `model-${i}`));
    expect(parseAgyModels('')).toEqual([]);
  });

  it("the short name only when the account's list has it: the name itself, or two levels of it", () => {
    const known = ['gemini-4-neon-high', 'gemini-4-neon-low', 'solo-max', 'pair', 'pair-high'];
    expect(agyShortModel('gemini-4-neon-high', 'low', known)).toBe('gemini-4-neon');
    expect(agyShortModel('gemini-4-neon-xhigh', 'medium', known)).toBe('gemini-4-neon'); // a level the list lacks: agy says so itself
    expect(agyShortModel('gemini-4-neon-high', 'high', known)).toBeNull(); // no contradiction
    expect(agyShortModel('gemini-4-neon', 'low', known)).toBeNull(); // no level at its end
    expect(agyShortModel('solo-max', 'low', known)).toBeNull(); // one level only: "max" may be its name
    expect(agyShortModel('pair-high', 'low', known)).toBe('pair'); // the short name is listed itself
    expect(agyShortModel('gemini-4-neon-high', 'low', [])).toBeNull(); // nothing known
    expect(agyShortModel('gemini-4-neon-ultra', 'low', known)).toBeNull(); // not one of agy's levels
    expect(agyShortModel('-high', 'low', ['-low', '-max'])).toBeNull();
  });

  /** board-agy-login's answer and `agy models`, as a test sets them; every call is counted. */
  function agyWorld() {
    const world = {
      stamp: '0123456789abcdef' as string | null,
      models: { code: 0 as number | null, stdout: LISTED, failure: undefined as CommandResult['failure'], hang: false },
      calls: [] as string[],
      time: 1_000_000,
    };
    const run: RunCommand = async (command, args) => {
      const key = [command, ...args].join(' ');
      world.calls.push(key);
      if (key === 'agy --version') return { code: 0, stdout: '1.5.17\n', stderr: '' };
      if (key === 'agy models') {
        if (world.models.hang) return new Promise<CommandResult>(() => {});
        return { code: world.models.code, stdout: world.models.stdout, stderr: 'Fetching available models...\n', failure: world.models.failure };
      }
      const answer = world.stamp ? { state: 'signed-in', stamp: world.stamp } : { state: 'signed-out', why: 'no-refresh-token' };
      return { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: '' };
    };
    const adapter = antigravityAdapter({ loginProgram: ['login'], now: () => world.time });
    const asks = () => world.calls.filter((c) => c === 'agy models').length;
    return { world, run, adapter, asks };
  }

  it('asks the CLI only while signed in and only when it may, keeps the list per login for 10 minutes, 2 after a failure', async () => {
    const { world, run, adapter, asks } = agyWorld();
    // It may not ask (paused, out of time, a run going): nothing is known yet, so the report has none.
    expect((await checkAgent(adapter, run, () => false)).models).toEqual([]);
    expect(asks()).toBe(0);
    expect((await checkAgent(adapter, run, () => true)).models).toEqual(['gemini-4-neon-high', 'gemini-4-neon-low', 'solo-model']);
    expect(asks()).toBe(1);
    expect(adapter.runModel!('gemini-4-neon-high', 'low')).toBe('gemini-4-neon');
    // Kept: not asked again within 10 minutes, and kept while it may not ask.
    world.time += 9 * 60_000;
    expect((await checkAgent(adapter, run, () => true)).models).toHaveLength(3);
    world.time += 2 * 60_000;
    expect((await checkAgent(adapter, run, () => false)).models).toHaveLength(3);
    expect(asks()).toBe(1);
    // Asked again after 10 minutes; a failure keeps the list and asks again after 2.
    world.models = { ...world.models, code: 1, stdout: '' };
    expect((await checkAgent(adapter, run, () => true)).models).toHaveLength(3);
    expect(asks()).toBe(2);
    world.time += 60_000;
    await checkAgent(adapter, run, () => true);
    expect(asks()).toBe(2);
    world.time += 60_000;
    world.models = { ...world.models, code: 0, stdout: 'solo-model\tsolo-model\n' };
    expect((await checkAgent(adapter, run, () => true)).models).toEqual(['solo-model']);
    expect(asks()).toBe(3);
    // Another login: the list was the other one's.
    world.stamp = 'fedcba9876543210';
    expect((await checkAgent(adapter, run, () => false)).models).toEqual([]);
    expect(adapter.runModel!('gemini-4-neon-high', 'low')).toBeNull();
    // Signed out: never asked, nothing reported or known.
    world.stamp = null;
    expect((await checkAgent(adapter, run, () => true)).models).toEqual([]);
    expect(asks()).toBe(3);
  });

  it('a run that said it has no login forgets the list; a sign-in that agy models confirmed gives it at once', async () => {
    const { world, run, adapter, asks } = agyWorld();
    await checkAgent(adapter, run, () => true);
    await adapter.loginRefused!(run);
    expect((await checkAgent(adapter, run, () => true)).models).toEqual([]); // reported as signed out
    expect(asks()).toBe(1);
    world.stamp = 'fedcba9876543210'; // a new sign-in
    expect((await adapter.status(run)).signedIn).toBe(true);
    expect(await adapter.confirmSignIn!(run)).toBe(true);
    expect((await checkAgent(adapter, run, () => true)).models).toHaveLength(3);
    expect(asks()).toBe(2);
  });

  it('a CLI that hangs holds up the report no longer than its own time limit', async () => {
    const { world, run, adapter } = agyWorld();
    world.models.hang = true;
    const quick = { ...adapter, listModelsMs: 50 } as Adapter;
    const started = Date.now();
    expect(await checkAgent(quick, run, () => true)).toMatchObject({ signedIn: true, models: [] });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

// ------------------------------------------------------------------------------- Antigravity's sign-in

describe("Antigravity's sign-in, against the real program's texts", () => {
  const spec = ADAPTERS.antigravity.signIn!;
  const LINK = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com&code_challenge=Fake0Challenge&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+openid&state=Fake0State';
  const PROMPT = (link: string) => `Open this link in a browser to log in with Google:\n\n  ${link}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;
  /** What the guided sign-in does with a screen: the link it would show, or null. */
  const shown = async (screen: string) => {
    const { findUrls, screenText } = await import('../src/pty.ts');
    for (const raw of findUrls(screenText(screen))) {
      const url = new URL(raw);
      if (!spec.isLink(url)) continue;
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && spec.hosts.includes(url.hostname.toLowerCase()) ? url.href : 'refused';
    }
    return null;
  };

  it('runs `agy acp --login` with the file storage and an SSH variable, as a paste-code sign-in on accounts.google.com', () => {
    expect([spec.kind, spec.command, spec.args, spec.hosts]).toEqual(['paste-code', 'agy', ['acp', '--login'], ['accounts.google.com']]);
    expect(spec.endAfterSuccessMs).toBeGreaterThan(0);
  });

  it('shows the link of the prompt, whole, and waits for the code after it', async () => {
    expect(await shown(PROMPT(LINK))).toBe(LINK);
    expect(await shown(PROMPT(LINK.replace('/o/oauth2/auth', '/o/oauth2/v2/auth')))).toBe(LINK.replace('/o/oauth2/auth', '/o/oauth2/v2/auth'));
    expect(spec.wantsCode!(PROMPT(LINK))).toBe(true);
    expect(spec.wantsCode!('Open this link in a browser to log in with Google:\n\n')).toBe(false);
  });

  it('shows no link whose host, path or return address is not the expected one', async () => {
    expect(await shown(PROMPT(LINK.replace('accounts.google.com', 'accounts.google.com.evil.example')))).toBe('refused');
    expect(await shown(PROMPT(LINK.replace('accounts.google.com', 'accounts.google.com:8443')))).toBe('refused');
    expect(await shown(PROMPT(LINK.replace('https://', 'https://user@')))).toBe('refused');
    expect(await shown(PROMPT(LINK.replace('https://', 'http://')))).toBe('refused');
    for (const other of [
      LINK.replace('/o/oauth2/auth', '/o/oauth2/token'),
      LINK.replace('/o/oauth2/auth', '/o/oauth2/auth/'),
      LINK.replace('/o/oauth2/auth', '/signin/o/oauth2/auth'),
      LINK.replace('antigravity.google%2Foauth-callback', 'antigravity.google.evil.example%2Foauth-callback'),
      LINK.replace('https%3A%2F%2Fantigravity', 'http%3A%2F%2Fantigravity'),
      LINK.replace('oauth-callback', 'oauth-callback%2Fmore'),
      LINK.replace('&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback', ''),
      `${LINK}&redirect_uri=https%3A%2F%2Fevil.example%2F`,
      `${LINK}#fragment`,
    ]) {
      expect(await shown(PROMPT(other)), other).toBeNull();
    }
  });

  it('knows the end: "Logged in as <account>." and "couldn\'t log in:" or "login cancelled:"; nothing of either line is kept', () => {
    expect(spec.succeeded!('\nLogged in as ann@example.invalid.\n')).toBe(true);
    expect(spec.succeeded!('Logged in as ann@example.invalid.')).toBe(true);
    expect(spec.succeeded!('Not logged in as anybody\n')).toBe(false);
    expect(spec.failed!('\ncouldn\'t log in: token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host\n')).toBe(true);
    expect(spec.failed!('login cancelled: no authorization code was entered\n')).toBe(true);
    expect(spec.failed!('\nLogged in as ann@example.invalid.\n')).toBe(false);
  });

  it('a run that asks for a sign-in is known by the line the real program prints on stderr', () => {
    const re = ADAPTERS.antigravity.needsSignIn!;
    expect(re.test(`Authentication required. Please visit the URL to log in:\n  ${LINK}\n`)).toBe(true);
    expect(re.test('some log line\nAuthentication required. Please visit the URL to log in:')).toBe(true);
    expect(re.test('The model said: Authentication required. Please visit the URL to log in')).toBe(false);
    for (const name of ['claude', 'codex', 'grok'] as const) expect(ADAPTERS[name].needsSignIn).toBeUndefined();
  });
});
