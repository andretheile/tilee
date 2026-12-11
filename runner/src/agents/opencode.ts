// OpenCode (`opencode`, MIT): an open-source agent CLI for API keys of many
// providers (OpenRouter, Anthropic's and OpenAI's APIs, DeepSeek, …) and models on one's own servers.
//
// Read in the program's source at its tag v1.19.6 (github.com/anomalyco/opencode; packages/opencode
// and packages/core), and confirmed against the real program in a container without
// network or account (runner/test/opencode-container.test.ts):
//
// - Runs: `opencode run --format json --dir <cwd> [--session <id>] [--model <provider/model>]
//   [--variant <level>]`, the prompt on standard input (read to its end when stdin is no terminal;
//   given as arguments, every argument with a space would reach the model in quotation marks).
//   PWD is set to the folder too: the run asks its in-process server for the folder in PWD. Never
//   `--auto` (its other names: `--yolo`, `--dangerously-skip-permissions`), which answers "once" to
//   every question of its rules: a question is answered no in a run without it, and the rules
//   below ask none.
// - Its stream (one JSON object a line on stdout, `{ type, timestamp, sessionID, … }`; every other
//   word on stderr): `step_start`, `text` (a finished part: `part.text`, `part.time.end`),
//   `tool_use` (a finished tool: `part.tool`, `part.callID`, `part.state.status` completed or error,
//   `part.state.input`, `part.state.error`), `step_finish` (`part.reason`, the provider's: another
//   step follows on `tool-calls`), `reasoning` (only with --thinking, never asked for), and `error`
//   (`error.name`, `error.data.message`, `error.data.statusCode`). It exits 1 after an error. A
//   session id is `ses_` with 26 letters and digits; one that is not is never passed back.
// - Nothing of the repo configures it. OPENCODE_DISABLE_PROJECT_CONFIG keeps
//   out the repo's opencode.json(c), its .opencode/ folders (plugins, tools, agents, commands) and
//   its AGENTS.md (the runner passes the manual itself, `passesManual`); OPENCODE_DISABLE_CLAUDE_CODE
//   and OPENCODE_DISABLE_EXTERNAL_SKILLS the CLAUDE.md files and the skills of .claude/ and
//   .agents/; OPENCODE_PURE every plugin that is not built in, OPENCODE_DISABLE_DEFAULT_PLUGINS the
//   built-in ones (sign-ins of other vendors' subscriptions, never used here). The runner refuses a
//   run besides while the repo holds such a file (`refusedRepoFiles`).
// - Its fixed configuration: XDG_CONFIG_HOME of every start points at the image's folder
//   /opt/board/opencode/xdg, so that its own configuration is the image's opencode.json, root's,
//   which nothing in the workspace can change, and its folder cannot be written (so it installs no
//   package there); the same file is /etc/opencode/opencode.json, the administrator's file it merges
//   last, which sets these values and removes nothing another file named (the switches above are the
//   fence, not this file): no MCP servers, no language servers or formatters, no snapshots (they
//   would run git as opencode over the repo), no sharing, no updates, no free provider without a key
//   (`disabled_providers: ["opencode"]`: it would answer on OpenCode's free service with a public
//   key). Its home program (runner/exec/board-opencode-home) removes before every run what it would
//   still read from its home: ~/.opencode, ~/.config/opencode, the package caches.
// - The switches hold for every start in the image, not only the runner's: `opencode` there is
//   runner/exec/board-opencode, root's, in front of the real program, which sets them whatever the
//   caller's environment says (a terminal's `auth login` in the repo); the
//   runner gives them too, for a start outside the image (the tests' stand-in).
// - Its tools: OPENCODE_PERMISSION, an allow list per kind of run. Every tool is refused
//   (`"*": "deny"`, which also takes a refused tool off the model's list) but its shell (`bash`), its
//   plan (`todowrite`), and its page tool and search where the run may reach the web (a builder
//   always, an assistant at `open`). Its own file tools (read, edit, write, patch, glob, grep) are
//   never there: their rules match paths relative to the repo as written, and follow a link, so no
//   rule could keep them from its login (~/.local/share/opencode/auth.json) through a link in the
//   repo. The agent works on files with commands instead, which run as work or quiet.
// - Its commands: its shell is `$SHELL -c <command>`, one process per command; SHELL is
//   board-sh, so each is handed to work or quiet (chat.ts, board_exec.py). It gives each command its
//   own variables (OPENCODE_PID and every OPENCODE_ variable it was started with), which board-sh
//   drops.
// - Status: `opencode auth list` (it loads no project, starts no model): "N credentials" on its last
//   line; a key there is signed in. A key is put there in a terminal of the workspace, as opencode:
//   `opencode auth login` (docker/README.md). It has no sign-in the runner could drive with a link
//   (API keys and models of one's own only; no vendor's subscription sign-in).

import { activityEvent, classifyText, describeToolSaid, failureFromExit, kindFromStatus, reportedModel, truncate } from './common.ts';
import { IMAGE_OPENCODE_HOME } from '../exec.ts';
import { detailOf, say } from '../said.ts';
import type { Adapter, ErrorKind, InvocationOptions, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunParser, ToolUse } from './types.ts';

const LABEL = 'OpenCode';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The image's folder that is OpenCode's configuration folder in every start. */
const IMAGE_OPENCODE_XDG = '/opt/board/opencode/xdg';

/** Added to every start of OpenCode by the runner: its runs, its status. */
export const OPENCODE_ENV: Readonly<Record<string, string>> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
  OPENCODE_DISABLE_CLAUDE_CODE: 'true',
  OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
  OPENCODE_PURE: 'true',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
  OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
  OPENCODE_DISABLE_MODELS_FETCH: 'true',
  OPENCODE_DISABLE_AUTOUPDATE: 'true',
  OPENCODE_DISABLE_TERMINAL_TITLE: 'true',
  XDG_CONFIG_HOME: IMAGE_OPENCODE_XDG,
  NO_COLOR: '1',
};

/** Files of the repo that would configure it; a run is refused while one is there. */
export const OPENCODE_REFUSED_REPO_FILES = ['opencode.json', 'opencode.jsonc', '.opencode'] as const;

/** A session id as OpenCode 1.19.6 makes them (`ses_`, then 26 letters and digits); a little room either way. */
export const OPENCODE_SESSION = /^ses_[A-Za-z0-9]{10,64}$/;

/** The heading of the manual on a new conversation's first prompt (passesManual). */
export const OPENCODE_MANUAL_HEADING = "The workspace's manual, AGENTS.md (given here: OpenCode reads no file of the repository by itself):"; // said-ignore: for the agent

/** The tools a run has. Everything else, its file tools first, is refused. */
export function openCodePermissions(opts: InvocationOptions = {}): Record<string, 'allow' | 'deny'> {
  const web = opts.mode !== 'assistant' || opts.internet?.level === 'open' ? 'allow' : 'deny';
  // Rules in this order: the last that matches decides, so the refusal of everything comes first.
  return {
    '*': 'deny',
    bash: 'allow',
    // Asked by its shell for a command that names a folder outside the repo (/files, the temporary
    // folders): the command runs as work or quiet, whose rights decide.
    external_directory: 'allow',
    todowrite: 'allow',
    webfetch: web,
    websearch: web,
    // Three equal calls in a row: refused, which the model hears, instead of a question, which the
    // run would answer no and end.
    doom_loop: 'deny',
  };
}

/** The number of keys `opencode auth list` names on its last line ("1 credentials"), or null. */
export function openCodeCredentials(stdout: string): number | null {
  const clean = stdout.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const counts = [...clean.matchAll(/(\d+)\s+credentials?\b/g)];
  const last = counts.at(-1);
  return last ? Number(last[1]) : null;
}

function modelOf(event: Json, part: Json): string | null {
  for (const where of [event, part, obj(event.info)]) {
    const provider = str(where.providerID);
    const id = str(where.modelID);
    if (provider && id) return reportedModel(`${provider}/${id}`);
  }
  return null;
}

/** OpenCode's error names that mean the key is missing or refused. */
const AUTH_ERRORS = new Set(['ProviderAuthError']);

export class OpenCodeParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  model: string | null = null;
  private readonly cwd: string;
  private completed = false;
  private errorInfo: { message: string; status: unknown; name: string } | null = null;
  private readonly calls = new Map<string, ToolUse>();
  private said = '';
  private lastText = '';

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  get tools(): readonly ToolUse[] {
    return [...this.calls.values()];
  }

  feed(line: string): ParsedEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    const part = obj(event.part);
    const sid = str(event.sessionID) || str(part.sessionID);
    // An id is passed back as an argument, so only one of its form is kept.
    if (OPENCODE_SESSION.test(sid)) this.sessionId = sid;
    this.model = modelOf(event, part) ?? this.model;

    switch (event.type) {
      case 'step_start':
        this.completed = false;
        return [];
      case 'text': {
        const text = str(part.text);
        if (!text) return [];
        const sep = this.said && !this.said.endsWith('\n\n') ? '\n\n' : '';
        this.said += sep + text;
        if (text.trim()) this.lastText = text;
        this.producedOutput = true;
        return [{ type: 'text', text: sep + text }];
      }
      case 'tool_use': {
        const name = str(part.tool) || 'tool';
        const state = obj(part.state);
        const input = obj(state.input);
        const id = str(part.callID) || str(part.id) || `${name}:${this.calls.size}`;
        const failed = str(state.status) === 'error';
        if (this.calls.has(id) || this.calls.size < 500) {
          // Only the name, the input and whether it failed, with the words of a failure (a refusal,
          // for "Check"): never what a tool returned.
          this.calls.set(id, { name, input, error: failed, ...(failed ? { message: truncate(str(state.error), 300) } : {}) });
        }
        this.producedOutput = true;
        return [activityEvent(describeToolSaid(name, input, this.cwd))];
      }
      case 'step_finish': {
        // The provider's reason; `tool-calls` means another step follows.
        const reason = str(part.reason);
        if (reason !== 'tool-calls') {
          this.completed = true;
          this.finished = true;
        }
        return [];
      }
      case 'error': {
        const error = obj(event.error);
        const data = obj(error.data);
        const name = str(error.name);
        const message = str(data.message) || str(error.message) || `${LABEL} reported an error${name ? ` (${name})` : ''}`;
        // The first error says what went wrong; a later one (the server's "Unexpected server error")
        // only that the run ended with it.
        this.errorInfo ??= { message, status: data.statusCode, name };
        this.finished = true;
        return [];
      }
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    if (this.errorInfo) {
      const { message, status, name } = this.errorInfo;
      const kind: ErrorKind = AUTH_ERRORS.has(name) ? 'auth' : (kindFromStatus(status) ?? classifyText(message, end.stderr) ?? 'crash');
      return { ok: false, text: this.said, error: { kind, message: truncate(message, 500) } };
    }
    if (this.completed && end.code === 0 && !end.signal) return { ok: true, text: this.lastText || this.said, error: null };
    return failureFromExit(LABEL, end, this.said);
  }
}

export const opencode: Adapter = {
  name: 'opencode',
  label: LABEL,
  binary: 'opencode',
  // API keys and models of one's own only, put in from a terminal.
  signIn: null,
  signOut: null,
  env: OPENCODE_ENV,
  fileGuard: 'no file tools of its own (OPENCODE_PERMISSION "*": "deny"); its commands run as quiet, which cannot write the repo outside memory/',
  efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  internetLevels: ['off', 'open'],
  // All three confirmed with the real 1.19.6 (runner/test/opencode-container.test.ts).
  separation: { commands: 'built', tools: 'built', network: 'built' },
  // 2: its own file tools are refused, and the agent works on files with commands.
  separationRev: 2,
  homeHelper: IMAGE_OPENCODE_HOME,
  bridged: false,
  checkFileTools: 'none',
  checkWeb: 'page-tool',
  refusedRepoFiles: OPENCODE_REFUSED_REPO_FILES,
  checkEnvPrefixes: ['OPENCODE_'],
  checkEnvKnown: ['OPENCODE_PID', 'OPENCODE_PERMISSION', ...Object.keys(OPENCODE_ENV).filter((k) => k.startsWith('OPENCODE_'))],
  loginFile: '.local/share/opencode/auth.json',
  passesManual: true,

  async status(run): Promise<LoginState> {
    const listed = await run('opencode', ['auth', 'list'], { timeoutMs: 15_000, env: OPENCODE_ENV });
    const count = listed.code === 0 ? openCodeCredentials(listed.stdout) : null;
    if (count === null) return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
    if (count > 0) return { signedIn: true, method: 'api-key', expiresAt: null, detail: '' };
    return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.opencode.no_key')) };
  },

  invocation(prompt, sessionId, cwd, opts = {}) {
    const args = ['run', '--format', 'json', '--dir', cwd];
    const resume = sessionId !== null && OPENCODE_SESSION.test(sessionId);
    if (resume) args.push('--session', sessionId);
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--variant', opts.effort);
    // The manual once, with the first prompt of a conversation; a continued one has it already.
    const manual = !resume && opts.instructions ? `${OPENCODE_MANUAL_HEADING}\n\n${opts.instructions}\n\n---\n\n` : '';
    return {
      command: 'opencode',
      args,
      stdin: `${manual}${prompt}`,
      env: { ...OPENCODE_ENV, OPENCODE_PERMISSION: JSON.stringify(openCodePermissions(opts)), PWD: cwd },
    };
  },

  parser: (cwd) => new OpenCodeParser(cwd),
};
