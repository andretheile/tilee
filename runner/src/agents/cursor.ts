// Cursor CLI (`agent`).
//
// Confirmed against `agent` 2026.11.22-e9042b2 in the board-workspace image (`--help` of agent,
// login, logout, status) and cursor.com/docs/cli: reference/authentication and
// reference/output-format:
//
// - Status: `agent status --format json` ("View authentication status"; --format text|json). The
//   docs only say it shows "Whether you're authenticated"; the JSON field `isAuthenticated` is from
//   the CLI's bundled code (src/commands/status.ts), not from documentation. It asks Cursor's
//   server for the account (no model usage). Unverified: never run here.
// - Sign-in: `agent login` with NO_OPEN_BROWSER=1 prints the link (docs and --help). How it finishes
//   is not documented. The bundled code (src/commands/login.ts) polls until the browser sign-in is
//   done, may show a six-digit "matching code" to compare, and then stores the login, which the
//   docs only call "securely stored locally" (a system keyring is not in the image). Not confirmed,
//   so the guided sign-in says to sign in from a terminal in the workspace.
// - Sign-out: `agent logout` ("Sign out and clear stored authentication"). Where the login is kept
//   and what this clears is not documented beyond "securely stored locally" (cursor.com/docs/cli/
//   reference/authentication); the runner asks `agent status` afterwards, and
//   believes the exit code only when that cannot be read. CURSOR_API_KEY in the environment stays.
// - Runs: `agent -p --output-format stream-json --stream-partial-output --force --trust
//   --workspace <dir> [--resume=<id>] -- <prompt>`. Every flag is in --help. The docs
//   offer no stdin route for the prompt, so it is an argument (visible to the workspace user's own
//   processes only). Stream format from the output-format docs: with --stream-partial-output, an
//   assistant event with `timestamp_ms` and without `model_call_id` is a new piece of text; the
//   flushes before a tool call (`model_call_id`) and at the end of a turn (neither) repeat it.
//   On failure "the process exits with a non-zero code and the stream may end early without a
//   terminal event", with the message on stderr.
//
// - Assistant runs: no per-run way to forbid file edits, so the runner's check after the
//   run is the only protection. `--mode plan|ask` is "read-only" by `--help`, with nothing saying
//   shell commands (bin/board) still run. Write deny rules exist, but cursor.com/docs/cli/reference/
//   permissions and /configuration put them only in ~/.cursor/cli-config.json or
//   <project>/.cursor/cli.json, which a builder run going at the same time would read too, and
//   document no flag for one run; what else moves with CURSOR_CONFIG_DIR is not documented.
//
// - Model: `--model <model>`, "Model to use (e.g., gpt-5, sonnet-4-thinking).
//   Parameterized models accept quoted bracket overrides, e.g.
//   'claude-opus-4-8[context=1m,effort=high,fast=false]'" (`agent --help` of 2026.11.22-e9042b2 in
//   the board-workspace image); cursor.com/docs/cli/reference/parameters: "Model to
//   use", a global option. Thinking level: no flag or setting of its own (neither in --help nor in the
//   parameters reference); it exists only inside such bracketed model names, which the model-name
//   pattern does not allow. So `effort` is ignored for Cursor, and the run's log says so.
// - The model that answered: `model` of the `system` `init` event, a display name such as "Claude 4
//   Sonnet" (cursor.com/docs/cli/reference/output-format).
//
// Not tried for real here: a run.

import { classifyText, failureFromExit, reportedModel, truncate, activityEvent, describeToolSaid } from './common.ts';
import { detailOf, say, type Sentence } from '../said.ts';
import type { Adapter, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunParser } from './types.ts';

const LABEL = 'Cursor';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function messageText(message: unknown): string {
  const content = obj(message).content;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (obj(b).type === 'text' ? str(obj(b).text) : '')).join('') : '';
}

const TOOL_NAMES: Record<string, string> = {
  readToolCall: 'read', writeToolCall: 'write', editToolCall: 'edit', strReplaceToolCall: 'edit', deleteToolCall: 'edit',
  shellToolCall: 'shell', grepToolCall: 'grep', globToolCall: 'glob', lsToolCall: 'ls', webSearchToolCall: 'web_search',
};

class CursorParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  model: string | null = null;
  private readonly cwd: string;
  private result_: Json | null = null;
  /** Text of the current segment (between tool calls); the last one is the answer. */
  private segment = '';
  private lastSegment = '';
  private deltaInSegment = false;
  private said = '';

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  private emit(text: string, newSegment: boolean): ParsedEvent[] {
    if (!text) return [];
    const sep = newSegment && this.said && !this.said.endsWith('\n') ? '\n\n' : '';
    this.said += sep + text;
    this.producedOutput = true;
    return [{ type: 'text', text: sep + text }];
  }

  private closeSegment(): void {
    if (this.segment.trim()) this.lastSegment = this.segment;
    this.segment = '';
    this.deltaInSegment = false;
  }

  feed(line: string): ParsedEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    if (str(event.session_id)) this.sessionId = str(event.session_id);
    switch (event.type) {
      case 'system':
        if (event.subtype === 'init') this.model = reportedModel(event.model) ?? this.model;
        return [];
      case 'assistant': {
        const text = messageText(event.message);
        const isDelta = 'timestamp_ms' in event && !('model_call_id' in event);
        if (isDelta) {
          const first = this.segment === '';
          this.deltaInSegment = true;
          this.segment += text;
          return this.emit(text, first);
        }
        // A flush repeats what the deltas said; without deltas it is the whole segment.
        if (this.deltaInSegment) {
          this.closeSegment();
          return [];
        }
        this.segment = text;
        const out = this.emit(text, true);
        this.closeSegment();
        return out;
      }
      case 'tool_call': {
        if (event.subtype !== 'started') return [];
        this.closeSegment();
        const call = obj(event.tool_call);
        const [key = 'tool'] = Object.keys(call);
        const body = obj(call[key]);
        let label: Sentence;
        if (key === 'function') {
          let args: unknown = body.arguments;
          if (typeof args === 'string') {
            try {
              args = JSON.parse(args);
            } catch {
              args = {};
            }
          }
          label = describeToolSaid(str(body.name) || 'a tool', obj(args), this.cwd);
        } else {
          label = describeToolSaid(TOOL_NAMES[key] ?? key.replace(/ToolCall$/, ''), obj(body.args), this.cwd);
        }
        this.producedOutput = true;
        return [activityEvent(label)];
      }
      case 'result':
        this.result_ = event;
        this.finished = true;
        this.closeSegment();
        return [];
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    const res = this.result_;
    if (!res) return failureFromExit(LABEL, end, this.said);
    const failed = Boolean(res.is_error) || (res.subtype !== undefined && res.subtype !== 'success');
    if (!failed) return { ok: true, text: this.lastSegment || str(res.result), error: null };
    const message = str(res.result) || str(res.error) || `${LABEL} reported an error`;
    return { ok: false, text: this.said, error: { kind: classifyText(message, end.stderr) ?? 'crash', message: truncate(message, 500) } };
  }
}

export const cursor: Adapter = {
  name: 'cursor',
  label: LABEL,
  binary: 'agent',
  signIn: null,
  signOut: { command: 'agent', args: ['logout'] },
  fileGuard: null,
  efforts: [],
  // None of the three is built for Cursor yet (its commands run as cursor; its rules
  // live in a file of the CLI's own user, and a symbolic link gets past a read rule; its web tools go
  // off only in an allow-list mode without --force). Where it keeps its login is not documented.
  separation: { commands: 'not_built', tools: 'not_built', network: 'not_built' },
  separationRev: 1,
  homeHelper: null,
  bridged: false,
  checkFileTools: 'read',
  checkWeb: 'page-tool',
  loginFile: null,
  // With --force its web search and web fetch are approved whatever permissions.deny
  // says (seen in its bundle, src/headless.ts); the only switch, CURSOR_FORCED_SHELL_EGRESS, is
  // undocumented and also forces its own shell sandbox. So only `open`.
  internetLevels: ['open'],
  passesManual: false,

  async status(run): Promise<LoginState> {
    const result = await run('agent', ['status', '--format', 'json'], { timeoutMs: 30_000 });
    let data: Json | null = null;
    try {
      data = obj(JSON.parse(result.stdout));
    } catch {
      data = null;
    }
    if (data && typeof data.isAuthenticated === 'boolean') {
      return data.isAuthenticated
        ? { signedIn: true, method: 'subscription', expiresAt: null, detail: '' }
        : { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
    }
    return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
  },

  invocation(prompt, sessionId, cwd, opts = {}) {
    // Never --approve-mcps, which would approve every server of the repo's
    // .cursor/mcp.json (a file work can write) without asking.
    const args = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--force', '--trust', '--workspace', cwd];
    if (opts.model) args.push('--model', opts.model);
    if (sessionId) args.push(`--resume=${sessionId}`);
    args.push('--', prompt);
    return { command: 'agent', args, stdin: null };
  },

  parser: (cwd) => new CursorParser(cwd),
};
