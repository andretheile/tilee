// Grok Build (`grok`), SpaceXSI's coding agent for the terminal.
//
// Seen in the real program, `grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]`, in a container
// without network or account, its model a local stand-in (runner/test/grok-container.test.ts), and
// read in its user guide (docs.x.ai/build; the same pages come with the program):
//
// - Runs: `grok -p --output-format streaming-json --no-auto-update --always-approve --cwd <dir>
//   --tools <list> --disallowed-tools <list> [--disable-web-search] [-m <model>]
//   [--reasoning-effort <level>] [--resume <id>] --no-subagents --no-memory --no-plan`, the prompt
//   on standard input (`-p` without a value reads it to its end, also from the runner's pipe).
//   --always-approve, because a headless run refuses every command that would need an approval ("No
//   one can approve this action in a non-interactive session"), and an allow rule for the shell is
//   not taken in its place; it approves only what the tool list leaves, and commands run as work or
//   quiet (below).
// - Its stream (one JSON object a line on stdout): `available_commands` (`tools`: the tools the run
//   offers, in its own names, run_terminal_command, todo_write, web_search, read_file and so on),
//   `tool_call` (`toolCallId`, `toolName`, `rawInput`), `tool_call_update` (the same id, `status`
//   null, in_progress, completed or failed, a failure's words in `content`), `text` (`data`, a piece
//   of the answer), `thought`, `usage`, `end` (`stopReason` end_turn or cancelled, `sessionId` a
//   UUID, `modelUsage` keyed by the model) and `error` (`message`; "Not signed in. ..." without a
//   login, exit 1).
// - Its tools: `--tools` is an allow list of the tools the model gets, `--disallowed-tools` takes
//   off what the list still adds (its MCP tools, Await). With both, the model got only Shell and
//   TodoWrite (and WebSearch where the run may search), and a call of any other tool was answered
//   "Tool not found" without running anything. Its own file tools (Read, Write, StrReplace, Delete,
//   Glob, Grep, EditNotebook), its workflow tool (Execute) and its helpers (Task) are never there:
//   they would act as grok, which holds the login. The agent works on files with commands.
// - Its commands: its shell tool starts bash (SHELL when its name is bash) as `bash -O extglob -c
//   <script>`, after one `bash -O extglob -ilc` that reads the shell's state; SHELL is board-sh, so
//   each is handed to work or quiet (chat.ts, board_exec.py). It gives each command GROK_ and CURSOR_
//   variables of its own, which board-sh drops; its command script then sets CURSOR_CONVERSATION_ID
//   and CURSOR_REQUEST_ID itself. It hands the command its shell's state and the command on
//   descriptors 3 to 5, socket pairs, which board-sh passes on for grok only (OWN_PAIRS). In the
//   image its first `bash -ilc` gives it no state, so each command's output ends with "dump_bash_state:
//   command not found" and no working folder or variable carries over to the next command (seen).
//   It starts its own background service and that service's watchdog through /bin/sh, which the image
//   leaves open to grok alone.
// - Its web: WebSearch is a search at the vendor (the model's API with its hosted search tool);
//   no tool of the process opens a page. `--disable-web-search` and leaving it off the list take it
//   away. Seen only with an API key's route; with a subscription's login nobody has seen its list.
// - Fixed configuration: /etc/grok/requirements.toml, root's, which the program always reads
//   (`grok inspect` names it as the layer system-requirements): no MCP servers, no plugins or
//   marketplaces, nothing taken over from .cursor/, .claude/ or .codex/, no updates, no memory, no
//   helpers, no workflows. Its home program (runner/exec/board-grok-home) removes before every run
//   what it would still read from its home. The runner refuses a run while the repo holds a file
//   that would configure it (`refusedRepoFiles`). In a folder it does not trust (no --trust, and
//   the home program removes its list of trusted folders) it loads nothing of the project, AGENTS.md
//   included (its user guide: "Startup loading requires folder trust"); the runner passes the manual
//   (`passesManual`).
// - Status: `grok whoami --format json` (no model call): `isAuthenticated` true or false, "Not
//   logged in" without a login, exit 0. Its login: ~/.grok/auth.json, mode 0600 (its user guide).
// - Sign-in: `grok login --device-auth`, in the runner's terminal. Root's requirements file turns
//   its sign-in chooser on and its key-bound sign-in (login_dpop) off. Seen with 2.0.15, also
//   without network: it shows a menu, "Choose a sign-in method", with the rows "Sign in with Cursor"
//   and "Sign in with Grok", "▶" before the preselected one (Cursor's the first time; "the one used
//   last" afterwards, its configuration reference), and redraws it after each key. After "Sign in
//   with Grok" and Enter it prints "Open this URL in a browser to sign in:", a link
//   https://cursor.com/api/auth/login?redirect_uri=/loginDeepControl?...&force_login=true, "This sign-in goes through Cursor, so some pages may say
//   Cursor." and "Waiting for the sign-in to finish...", with no code, and asks Cursor's server until
//   the sign-in is approved. Without the chooser it prints at once Cursor's own sign-in page,
//   https://cursor.com/loginDeepControl?..., which is never shown. The runner answers the menu with
//   Grok's row (GROK_SIGN_IN_ANSWERS) and shows only the /api/auth/login link. Not seen: what it
//   prints after an approval, its exit code then, and where it keeps the login then (its user
//   guide: ~/.grok/auth.json); the sign-in ends when the program does, and the login state decides.
//   A link on another host ends the sign-in without showing it.
// - Sign-out: `grok logout` ("No cached session to log out of." without a login, exit 0).
// - Models: `-m <model>`; the program lists them only for a signed-in account (`grok models`). The
//   thinking level: `--reasoning-effort <level>`, the levels of its configuration reference; a
//   model without levels ignores it ("has no effort levels; ignoring --effort").

import { activityEvent, classifyText, describeToolSaid, failureFromExit, reportedModel, truncate } from './common.ts';
import { IMAGE_GROK_HOME } from '../exec.ts';
import { detailOf, say } from '../said.ts';
import type { Adapter, InvocationOptions, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunParser, ToolUse } from './types.ts';

const LABEL = 'Grok Build';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Added to every start of Grok Build by the runner: its runs, its sign-in, its status. No update,
 * no experiment and no campaign of the vendor's server (root's requirements file says the same), and
 * its runtime from the image's folder, root's (docker/workspace.Dockerfile).
 */
export const GROK_ENV: Readonly<Record<string, string>> = {
  GROK_DISABLE_AUTOUPDATER: '1',
  GROK_DISABLE_EXPERIMENTS: '1',
  GROK_CAMPAIGNS: '0',
  GROK_AGENT_HOST_RUNTIME_DIR: '/opt/grok/runtime',
  NO_COLOR: '1',
};

/** Files of the repo that would configure it (its project settings, MCP servers, hooks, rules); a run is refused while one is there. */
export const GROK_REFUSED_REPO_FILES = ['.grok', '.cursor', '.mcp.json'] as const;

/** A session id as Grok Build makes them: a UUID. */
export const GROK_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The heading of the manual on a new conversation's first prompt (passesManual). */
export const GROK_MANUAL_HEADING = "The workspace's manual, AGENTS.md (given here: Grok Build reads no file of the repository by itself):"; // said-ignore: for the agent

/**
 * What `--tools` alone still leaves (its MCP tools, Await), and the tools that must never be there
 * whatever it adds. A name that is not there any more is only a warning on stderr ("name no tool, so
 * they remove nothing"), so the list names only these.
 */
const ALWAYS_OFF = ['CallMcpTool', 'GetMcpTools', 'ListMcpResources', 'FetchMcpResource', 'Await', 'Execute', 'Task', 'StrReplace', 'Delete', 'EditNotebook'] as const;

/**
 * The tools a run may have at all, in the names its stream gives them (its shell, its plan, its
 * search); "Check" fails the point `tools` when the program offers or calls any other.
 */
export const GROK_ONLY_TOOLS = /^(run_terminal_command|todo_write|web_search)$/;

/**
 * Its sign-in menu, answered so that "Sign in with Grok" is chosen whichever row it preselects
 * (Cursor's, or the one used last): Down while the mark is on Cursor's row, Enter once it is on
 * Grok's. Each answer is typed once, and only against what the program printed after the last one,
 * so Enter waits for the menu redrawn after Down, and neither can come twice.
 */
export const GROK_SIGN_IN_ANSWERS = [
  { when: /^[ \t]*▶[ \t]*Sign in with Cursor\b/m, input: '\x1b[B' },
  { when: /^[ \t]*▶[ \t]*Sign in with Grok\b/m, input: '\r' },
] as const;

/** The sign-in link names exactly one address to return to, Cursor's page for a program's sign-in. */
function returnsToCursor(url: URL): boolean {
  const back = url.searchParams.getAll('redirect_uri');
  return back.length === 1 && back[0]!.startsWith('/loginDeepControl?');
}

/** Whether the run may search the web with its own tool: a builder always, an assistant from `search` on. */
function searches(opts: InvocationOptions): boolean {
  if (opts.mode !== 'assistant') return true;
  const level = opts.internet?.level ?? 'off';
  return level === 'search' || level === 'open';
}

/** The run's tool flags. */
export function grokToolArgs(opts: InvocationOptions = {}): string[] {
  const search = searches(opts);
  const args = ['--tools', ['Shell', 'TodoWrite', ...(search ? ['WebSearch'] : [])].join(','), '--disallowed-tools', ALWAYS_OFF.join(',')];
  if (!search) args.push('--disable-web-search');
  return args;
}

/** What `grok whoami --format json` says: signed in, signed out, or null when it cannot be read. */
export function grokSignedIn(stdout: string): boolean | null {
  try {
    const data = obj(JSON.parse(stdout));
    return typeof data.isAuthenticated === 'boolean' ? data.isAuthenticated : null;
  } catch {
    return null;
  }
}

/** Its words for a run without a login. */
const NOT_SIGNED_IN = /^Not signed in\b|not authenticated/i;

/** The input as the check and the activity line read it: its read tool names the file `target_file`. */
function inputOf(raw: Json): Json {
  const target = str(raw.target_file);
  return target && !('path' in raw) ? { ...raw, path: target } : raw;
}

/** Its tools' names in the names the activity line knows. */
const ACTIVITY_NAMES: Readonly<Record<string, string>> = { run_terminal_command: 'shell', search_replace: 'str_replace', list_dir: 'ls' };

/** The words of a failed tool's result. */
function failureText(event: Json): string {
  const parts: string[] = [];
  for (const item of Array.isArray(event.content) ? event.content : []) {
    const text = str(obj(obj(item).content).text) || str(obj(item).text);
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

export class GrokParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  model: string | null = null;
  private readonly cwd: string;
  private end: Json | null = null;
  private errorMessage: string | null = null;
  private readonly calls = new Map<string, ToolUse>();
  private readonly offered = new Set<string>();
  private said = '';
  /** The text since the last tool call; the last one with words is the answer. */
  private segment = '';
  private lastSegment = '';

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  /** Its calls, and the tools it offered (`offered`), never what a tool returned. */
  get tools(): readonly ToolUse[] {
    return [...[...this.offered].map((name): ToolUse => ({ name, input: {}, error: null, offered: true })), ...this.calls.values()];
  }

  private closeSegment(): void {
    if (this.segment.trim()) this.lastSegment = this.segment;
    this.segment = '';
  }

  feed(line: string): ParsedEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    switch (event.type) {
      case 'available_commands': {
        for (const name of Array.isArray(event.tools) ? event.tools : []) {
          if (typeof name === 'string' && name && this.offered.size < 100) this.offered.add(name.slice(0, 80));
        }
        return [];
      }
      case 'text': {
        const text = str(event.data);
        if (!text) return [];
        const sep = this.segment === '' && this.said && !this.said.endsWith('\n\n') ? '\n\n' : '';
        this.segment += text;
        this.said += sep + text;
        this.producedOutput = true;
        return [{ type: 'text', text: sep + text }];
      }
      case 'tool_call': {
        const id = str(event.toolCallId);
        const name = str(event.toolName) || 'tool';
        const input = inputOf(obj(event.rawInput));
        // One line per call: a call that is reported again changes nothing.
        if (id && this.calls.has(id)) return [];
        this.closeSegment();
        if (this.calls.size < 500) this.calls.set(id || `${name}:${this.calls.size}`, { name, input, error: null });
        this.producedOutput = true;
        return [activityEvent(describeToolSaid(ACTIVITY_NAMES[name] ?? name, input, this.cwd))];
      }
      case 'tool_call_update': {
        const call = this.calls.get(str(event.toolCallId));
        const status = str(event.status);
        if (!call || (status !== 'completed' && status !== 'failed')) return [];
        call.error = status === 'failed';
        // Only the words of a failure (a refusal, for "Check"): never what a tool returned.
        if (call.error) call.message = truncate(failureText(event), 300);
        else delete call.message;
        return [];
      }
      case 'end': {
        this.end = event;
        this.finished = true;
        this.closeSegment();
        // An id is passed back as an argument, so only one of its form is kept.
        const sid = str(event.sessionId);
        if (GROK_SESSION.test(sid)) this.sessionId = sid;
        const [model] = Object.keys(obj(event.modelUsage));
        this.model = reportedModel(model) ?? this.model;
        return [];
      }
      case 'error': {
        this.errorMessage ??= str(event.message) || `${LABEL} reported an error`;
        this.finished = true;
        this.closeSegment();
        return [];
      }
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    if (this.errorMessage !== null) {
      const kind = NOT_SIGNED_IN.test(this.errorMessage) ? 'auth' : (classifyText(this.errorMessage, end.stderr) ?? 'crash');
      return { ok: false, text: this.said, error: { kind, message: truncate(this.errorMessage, 500) } };
    }
    if (this.end && str(this.end.stopReason) === 'end_turn' && end.code === 0 && !end.signal) return { ok: true, text: this.lastSegment || this.said, error: null };
    if (this.end && end.code === 0 && !end.signal) {
      // Another reason (cancelled: a command it could not run without an approval, or a stop).
      const message = `${LABEL} ended the run early (${truncate(str(this.end.stopReason) || 'no reason', 40)})`;
      return { ok: false, text: this.said, error: { kind: classifyText(message, end.stderr) ?? 'crash', message } };
    }
    return failureFromExit(LABEL, end, this.said);
  }
}

export const grok: Adapter = {
  name: 'grok',
  label: LABEL,
  binary: 'grok',
  env: GROK_ENV,
  signIn: {
    kind: 'device-code',
    command: 'grok',
    args: ['login', '--device-auth'],
    // Grok's own sign-in goes through cursor.com; Cursor's own sign-in page (/loginDeepControl) is
    // never the link, and no code goes with it. The link returns to that page of Cursor's, which
    // hands the login to the program: a path on cursor.com, never another site (seen with 2.0.15).
    hosts: ['cursor.com'],
    isLink: (url) => url.pathname === '/api/auth/login' && returnsToCursor(url),
    answers: GROK_SIGN_IN_ANSWERS,
  },
  signOut: { command: 'grok', args: ['logout'] },
  fileGuard: 'no file tools of its own (--tools); its commands run as quiet, which cannot write the repo outside memory/',
  efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  internetLevels: ['off', 'search', 'open'],
  // All three seen with the real 2.0.15 (runner/test/grok-container.test.ts).
  separation: { commands: 'built', tools: 'built', network: 'built' },
  separationRev: 1,
  homeHelper: IMAGE_GROK_HOME,
  bridged: false,
  checkFileTools: 'none',
  checkOnlyTools: GROK_ONLY_TOOLS,
  checkWeb: 'outside',
  refusedRepoFiles: GROK_REFUSED_REPO_FILES,
  // CURSOR_ too: the agent harness it is built on names its variables so. Its command script itself
  // sets CURSOR_CONVERSATION_ID and CURSOR_REQUEST_ID (the ids of the conversation and of the
  // request, seen with 2.0.15), after board-sh, as work or quiet; those two alone are left out.
  checkEnvPrefixes: ['GROK_', 'XAI_', 'CURSOR_'],
  checkEnvSetByCommand: ['CURSOR_CONVERSATION_ID', 'CURSOR_REQUEST_ID'],
  checkEnvKnown: Object.keys(GROK_ENV).filter((k) => k.startsWith('GROK_')),
  loginFile: '.grok/auth.json',
  passesManual: true,

  async status(run): Promise<LoginState> {
    const result = await run('grok', ['whoami', '--format', 'json'], { timeoutMs: 30_000, env: GROK_ENV });
    // Its output names the account; only the one field is read, and nothing of it is passed on.
    const signedIn = result.code === 0 ? grokSignedIn(result.stdout) : null;
    if (signedIn === true) return { signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
    if (signedIn === false) return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
    return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
  },

  invocation(prompt, sessionId, cwd, opts = {}) {
    const args = ['-p', '--output-format', 'streaming-json', '--no-auto-update', '--always-approve', '--cwd', cwd, ...grokToolArgs(opts), '--no-subagents', '--no-memory', '--no-plan'];
    if (opts.model) args.push('-m', opts.model);
    if (opts.effort) args.push('--reasoning-effort', opts.effort);
    const resume = sessionId !== null && GROK_SESSION.test(sessionId);
    if (resume) args.push('--resume', sessionId);
    // The manual once, with the first prompt of a conversation; a continued one has it already.
    const manual = !resume && opts.instructions ? `${GROK_MANUAL_HEADING}\n\n${opts.instructions}\n\n---\n\n` : '';
    return { command: 'grok', args, stdin: `${manual}${prompt}`, env: { ...GROK_ENV } };
  },

  parser: (cwd) => new GrokParser(cwd),
};
