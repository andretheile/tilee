// GitHub Copilot CLI (`copilot`).
//
// Read in GitHub's documentation (docs.github.com/en/copilot: how-tos/copilot-cli/set-up-copilot-cli/
// authenticate-copilot-cli, troubleshoot-copilot-cli-auth, automate-copilot-cli/run-cli-
// programmatically, reference/copilot-cli-reference/cli-command-reference, cli-programmatic-reference,
// cli-config-dir-reference), in the installed program's own help (`copilot --help`,
// `copilot help <topic>`, `copilot login --help` of 1.0.116) and in its package (the session events'
// schema, schemas/session-events.schema.json; the JSON writer of prompt mode in cli-main.js):
//
// - Sign-in: `copilot login --device-code`. The docs: "To authenticate, visit
//   https://github.com/login/device and enter code 1234-5678 / Waiting for authorization...", then
//   "Signed in successfully as Octocat." (the account's name: nothing the program prints goes to the
//   hub, the page or the log). Without a keychain the CLI asks "System keychain unavailable. Store
//   token in plaintext config file? (y/N)" (troubleshoot page; the same words in the program's
//   cli-main.js, asked only when its input and output are a terminal, and only when its login flow
//   asks for that consent, which by the runtime's own description comes after the device
//   authorization: "Awaits device authorization or answers a previous plaintext-storage request");
//   the runner answers yes, once, and `storeTokenPlaintext` in the fixed settings asks for the same
//   (docker/copilot/settings.json). The program's code shows no other question of the device sign-in
//   (a token prompt belongs to the token way, which the runner never takes); NOT SEEN in a real
//   sign-in. A workspace container has no keychain (no D-Bus, no libsecret), so the login is the file
//   ~/.copilot/config.json. Nothing is pasted back.
// - The administrator's /etc/github-copilot/managed-settings.json (docker/copilot/): no MCP server
//   but managed ones (its built-in GitHub server is exempt by its own rules), no hooks, skills,
//   agents or extensions but managed ones, no plugin marketplace, no computer or browser use, no
//   remote control. The build fails unless the program says it loaded it ("device MDM policy
//   loaded: ... keys=[...]", seen).
// - Status and sign-out: no command outside a session (`copilot login --help` and the command list of
//   `copilot --help`; `/logout` only inside one; an open request for one is github/copilot-cli issue
//   5358). Both go through runner/exec/board-copilot-login, started as copilot by its full path,
//   which says only whether the file holds a login and removes it for a sign-out; the docs name
//   deleting config.json as the way to reset the sign-in. A sign-out does not revoke the login at
//   GitHub (Settings > Applications > Authorized OAuth Apps).
// - Runs: the prompt on standard input ("Pipe a prompt to the copilot command"; never -p, whose
//   prompt would be on the command line), `--output-format json` (one JSON object per line: every
//   session event of the run but a fixed few, then a `result` record with sessionId and exitCode),
//   `--no-ask-user`, `--no-auto-update`, `--sync-session=off`, `--disable-client-telemetry`,
//   `--bash-env=off`. A new conversation gets `--session-id <a UUID the runner makes>` ("If nothing
//   matches, a new session is created only when the value is a valid UUID"), a later one
//   `--resume=<that id>` (both seen). Never `--allow-all-paths`, never COPILOT_ALLOW_ALL (exactly
//   "true" would trust the folder and load its hooks and MCP servers), never --trust-folder.
// - Its tools run without a question by allow rules of their kinds, `shell`, `write` and `read`
//   (and the search tool where the level has it), not by `--allow-all-tools`: seen with 1.0.116 in a
//   container without network, `--allow-all-tools` also lets its page tool open a host that no
//   `--allow-url` names, and a shell command that names one; with the rules of the kinds, a page or
//   command of a host that is not listed is refused ("Permission denied because no interactive user
//   response was available", "In autopilot and -p runs, a tool permission request that would prompt
//   is denied"), and so is anything else not allowed (memory, a workflow's approval).
// - Its commands: its bash is board-sh (COPILOT_BASH_PATH, which the runner sets with the
//   shim, chat.ts); the CLI starts every command as a bash of its own (`<bash> --norc --noprofile -c
//   <command>`, a new process group, no terminal, seen), so nothing of a shell is kept between two
//   commands, with the hand-over or without, and board-sh hands each one to work or quiet. A command
//   left running (`mode: "async"`) is read and stopped through board-sh too.
// - Its file tools: the folders they may use at all are the working folder (the repo),
//   the system's temporary folder (the kind's TMPDIR) and what `--add-dir` adds (the file space);
//   everything else, a link that leads out of them included, is refused (seen). On top of that every
//   run denies its file tools every home, /root, /proc and every .git folder (`--deny-tool`, "Deny
//   rules win over every allow, even --allow-all and --yolo"; seen to refuse a home folder added
//   with --add-dir, a link into it and a link to the folder above, and a patch into .git). These
//   rules are on the command line, not in the managed settings: rules
//   there leave every request they do not name to a question, which an unattended run answers no
//   (seen: a plain `echo` refused with "managed-review-required"), and an allow rule there would
//   approve also what the per-run folders and hosts leave out (seen: a read of /etc/hostname). Per
//   run, besides: `--deny-tool 'read(<the other kind's temporary folder>/**)'`, and in an assistant
//   run `--deny-tool 'write(<path>)'` for each protected path ("A rule with a path does not apply to
//   shell commands", which run as quiet).
// - Removed from every run: its workflows (`dynamic_workflows_manage`, `run_dynamic_workflow`: the
//   model writes JavaScript that the CLI runs; seen refused here with "extensions are not
//   configured", which a later version may change).
// - The internet: its page tool `web_fetch` runs in its own process; its search is the `web_search`
//   tool of its built-in GitHub MCP server, which runs at GitHub, as does `semantic_code_search`
//   (GitHub's code search over any repository). `off`: none of them (`--excluded-tools`, and
//   `--disable-builtin-mcps`); `search`: the GitHub server with only its search
//   (`--add-github-mcp-tool=web_search`, "instead of the default CLI subset", allowed by
//   `github-mcp-server(web_search)`; the other built-in server, githubiq, off), no page tool;
//   `sites`: the search, and the page tool for the listed hosts only (`--allow-url`; seen: another
//   host is refused, also in a shell command; "A redirect to a different origin than the original
//   URL requires permission approval"); `open`: every page (`--allow-all-urls`). A builder run has
//   `open`. Seen without an account: the page tool is offered at `sites` and `open` only, the code
//   search not at `off`; the search tool is never offered without a GitHub login, so that it is
//   there at `search` and above is for a signed-in "Check" to show.
// - Model and thinking level: `--model <name>` (`auto` lets Copilot choose) and
//   `--reasoning-effort <level>`, levels "none, minimal, low, medium, high, xhigh, max" (`copilot
//   --help`). Messages for a model or level it refuses (strings of its runtime): "Model '…' is not
//   available", "Your plan doesn't include this model.", "Model '…' does not support reasoning
//   effort '…'". The model that answered: `assistant.message` and `assistant.turn_end` carry `model`,
//   `session.start` the `selectedModel`.
// - Errors: `session.error` with `errorType` ("authentication", "authorization", "policy", "quota",
//   "rate_limit", "context_limit", "query"). Not signed in, the docs show "Error: No authentication
//   information found"; refused by an organisation's policy, "Error: Access denied by policy
//   settings", which the runner passes on as an `auth` end, and the hub says so in plain words.

import { detailOf, RUNNER_SAID, say, type RunnerCode } from '../said.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { IMAGE_COPILOT_HOME, IMAGE_COPILOT_LOGIN } from '../exec.ts';
import { classifyText, failureFromExit, reportedModel, truncate, activityEvent, describeToolSaid } from './common.ts';
import type { Adapter, ErrorKind, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunCommand, RunParser, ToolUse } from './types.ts';

const LABEL = 'GitHub Copilot CLI'; // said-ignore: a product's name

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Added to every start of the CLI by the runner. No update and no other copy of its code (the
 * package loader picks the newest copy in its caches unless updates are off; the image's copy is in
 * a folder nobody can write, COPILOT_PKG_CACHE_HOME of the image's environment), no login shell
 * read at start (it would run `bash -l` as the CLI's user), no indexing daemon, no client telemetry.
 */
export const COPILOT_ENV: Readonly<Record<string, string>> = {
  COPILOT_AUTO_UPDATE: 'false',
  COPILOT_DISABLE_LOGIN_SHELL_ENV: '1',
  USE_TGREP: 'false',
  COPILOT_TELEMETRY_DISABLED: 'true',
  NO_COLOR: '1',
};

/** The program starts a language server named here as itself, also in a folder it does not trust. */
export const COPILOT_REFUSED_REPO_FILES = ['.github/lsp.json'] as const;

/** The workspace's file space, which its file tools may use besides the repo. */
const FILE_SPACE = '/files';
const fileSpace = (): boolean => {
  try {
    return fs.statSync(FILE_SPACE).isDirectory();
  } catch {
    return false;
  }
};

/** The tools of its own process that reach a host of the model's choosing. */
const PAGE_TOOL = 'web_fetch';
const SEARCH_TOOL = 'web_search';
/** GitHub's code search, at GitHub: content from outside, like a search. */
const CODE_SEARCH_TOOL = 'semantic_code_search';
/** The built-in MCP server that has the search, and the other one, which no level needs. */
const GITHUB_MCP = 'github-mcp-server';
const OTHER_BUILTIN_MCP = 'githubiq';
/** Tools no run gets: workflows whose JavaScript the CLI runs itself. */
const NEVER_TOOLS = ['dynamic_workflows_manage', 'run_dynamic_workflow'] as const;
/** What its tools may do without a question (the kinds of `copilot help permissions`). */
const ALLOWED_KINDS = ['shell', 'write', 'read'] as const;
/**
 * On every run: no file tool reaches a home (the CLI's own with its login, and
 * every other), /root, /proc, or writes into a .git folder.
 */
export const COPILOT_DENIED_PATHS = ['read(/home/**)', 'write(/home/**)', 'read(/root/**)', 'write(/root/**)', 'read(/proc/**)', 'write(/proc/**)', 'write(/**/.git/**)'] as const;

/** A text of the CLI that says the login is missing or no longer taken (docs: troubleshoot-copilot-cli-auth). */
const AUTH_TEXT = /no authentication information found|authentication failed|token may be invalid, expired|classic personal access tokens/i;
/** An organisation's policy refuses the CLI for the account; the hub shows its own sentence for it. */
const POLICY_TEXT = /access denied by policy/i;
/**
 * The words the hub looks for in an `auth` end to say that an organisation switched the CLI off;
 * an end of the CLI's kinds `policy` and `authorization` always has them.
 */
const POLICY_WORDS = 'Access denied by policy settings'; // said-ignore: the CLI's own words, matched
const POLICY_KINDS: ReadonlySet<string> = new Set(['policy', 'authorization']);
/** The CLI's own error kinds (`session.error.errorType`). */
const ERROR_KIND: Readonly<Record<string, ErrorKind>> = {
  authentication: 'auth',
  authorization: 'auth',
  policy: 'auth',
  quota: 'rate_limit',
  rate_limit: 'rate_limit',
};

export class CopilotParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  model: string | null = null;
  private readonly cwd: string;
  private exitCode: number | null = null;
  private readonly errors: Array<{ type: string; message: string }> = [];
  /** Messages whose text already arrived in pieces. */
  private readonly streamed = new Set<string>();
  private lastText = '';
  private said = '';
  private lastMessage = '';
  /** For "Check": the main agent's tool calls by id, each with whether it failed and the refusal's words. */
  private readonly calls = new Map<string, ToolUse>();

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  get tools(): readonly ToolUse[] {
    return [...this.calls.values()];
  }

  private text(message: string, text: string): ParsedEvent[] {
    if (!text) return [];
    const sep = this.said && message !== this.lastMessage && !this.said.endsWith('\n\n') ? '\n\n' : '';
    this.lastMessage = message;
    this.said += sep + text;
    this.producedOutput = true;
    return [{ type: 'text', text: sep + text }];
  }

  feed(line: string): ParsedEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    const data = obj(event.data);
    // A subagent's events carry its id; only the main agent's words and tools count.
    const sub = Boolean(event.agentId) || Boolean(data.parentToolCallId);
    switch (event.type) {
      case 'session.start':
      case 'session.resume':
        if (str(data.sessionId)) this.sessionId = str(data.sessionId);
        this.model = reportedModel(data.selectedModel) ?? this.model;
        return [];
      case 'session.model_change':
        this.model = reportedModel(data.newModel) ?? this.model;
        return [];
      case 'assistant.message_delta': {
        if (sub) return [];
        const id = str(data.messageId);
        this.streamed.add(id);
        return this.text(id, str(data.deltaContent));
      }
      case 'assistant.message': {
        if (sub) return [];
        const id = str(data.messageId);
        const content = str(data.content);
        this.model = reportedModel(data.model) ?? this.model;
        if (content.trim()) this.lastText = content;
        return this.streamed.has(id) ? [] : this.text(id, content);
      }
      case 'assistant.turn_end':
        if (!sub) this.model = reportedModel(data.model) ?? this.model;
        return [];
      case 'tool.execution_start': {
        if (sub) return [];
        const name = str(data.toolName) || 'a tool';
        const input = obj(data.arguments);
        const id = str(data.toolCallId);
        if (id && this.calls.size < 500) this.calls.set(id, { name, input, error: null });
        this.producedOutput = true;
        return [activityEvent(describeToolSaid(name, input, this.cwd))];
      }
      case 'tool.execution_complete': {
        const call = this.calls.get(str(data.toolCallId));
        if (!call) return [];
        call.error = data.success !== true;
        // Only the words of a failure (a refusal, for "Check"): never what a tool returned.
        if (call.error) call.message = str(obj(data.error).message).slice(0, 1000);
        return [];
      }
      case 'session.error':
        this.errors.push({ type: str(data.errorType), message: str(data.message) });
        return [];
      case 'result':
        this.finished = true;
        if (str(event.sessionId)) this.sessionId = str(event.sessionId);
        this.exitCode = typeof event.exitCode === 'number' ? event.exitCode : null;
        return [];
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    const last = this.errors.at(-1);
    if (this.finished && this.exitCode === 0 && !last) return { ok: true, text: this.lastText || this.said, error: null };
    if (last) {
      let message = last.message || `${LABEL} reported an error (${last.type || 'unknown'})`;
      if (POLICY_KINDS.has(last.type) && !POLICY_TEXT.test(message)) message = `${POLICY_WORDS}: ${message}`;
      // The table's own kinds only: the CLI's `type` could be a name every object has ("constructor").
      const kind: ErrorKind = (Object.hasOwn(ERROR_KIND, last.type) ? ERROR_KIND[last.type] : undefined) ?? (POLICY_TEXT.test(message) || AUTH_TEXT.test(message) ? 'auth' : classifyText(message, end.stderr) ?? 'crash');
      return { ok: false, text: this.said, error: { kind, message: truncate(message, 500) } };
    }
    if (this.finished) {
      // A result without an error event: the stderr says why (an empty answer, an interruption).
      const parsed = failureFromExit(LABEL, { ...end, code: this.exitCode ?? end.code }, this.said);
      if (parsed.error && (AUTH_TEXT.test(end.stderr) || POLICY_TEXT.test(end.stderr))) parsed.error.kind = 'auth';
      return parsed;
    }
    const parsed = failureFromExit(LABEL, end, this.said);
    if (parsed.error && (AUTH_TEXT.test(end.stderr) || POLICY_TEXT.test(end.stderr))) parsed.error.kind = 'auth';
    return parsed;
  }
}

/** What board-copilot-login says: never anything of the file, only its state and a fixed word. */
type LoginAnswer = { state: 'signed-in'; stamp: string } | { state: 'signed-out'; why: string } | { state: 'unknown'; why: string };

function readAnswer(stdout: string): LoginAnswer | null {
  try {
    const a = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (a.state === 'signed-in' && typeof a.stamp === 'string' && /^[0-9a-f]{16}$/.test(a.stamp)) return { state: 'signed-in', stamp: a.stamp };
    if ((a.state === 'signed-out' || a.state === 'unknown') && typeof a.why === 'string') return { state: a.state, why: a.why };
  } catch {
    /* not an answer */
  }
  return null;
}

const UNKNOWN_DETAIL: Readonly<Record<string, RunnerCode>> = {
  link: 'agent.copilot.link',
  'not-own': 'agent.copilot.not_own',
  'user-without-token': 'agent.copilot.user_without_token',
};
const UNKNOWN_DEFAULT: RunnerCode = 'agent.copilot.unknown';

/** A tool rule's path: absolute, as the CLI matches it; a folder ("…/") covers everything below it. */
function pathRule(kind: 'read' | 'write', p: string): string {
  return p.endsWith('/') ? `${kind}(${p}**)` : `${kind}(${p})`;
}

/** `--allow-url` for each listed site; `*.example.com` covers example.com too. */
function siteRules(sites: readonly string[]): string[] {
  const out = new Set<string>();
  for (const site of sites) {
    const host = site.toLowerCase();
    if (host.startsWith('*.')) {
      out.add(host.slice(2));
      out.add(host);
    } else out.add(host);
  }
  return [...out].map((h) => `--allow-url=${h}`);
}

interface CopilotOptions {
  /** The program of status and sign-out and the arguments before its own: the image's board-copilot-login (run as copilot). Tests: python3 and the file. */
  loginProgram?: readonly string[];
  /** Tests on one machine: the home it looks in. */
  home?: string;
  /** Tests: the UUID of a new conversation. */
  newSessionId?: () => string;
}

/** The adapter; `copilot` below is the runner's, with the image's program. */
export function copilotAdapter(options: CopilotOptions = {}): Adapter {
  const [program, ...before] = options.loginProgram ?? [IMAGE_COPILOT_LOGIN];
  const after = options.home ? ['--home', options.home] : [];
  const call = (what: 'status' | 'sign-out'): [string, string[]] => [program!, [...before, what, ...after]];
  const newSession = options.newSessionId ?? randomUUID;

  const look = async (run: RunCommand): Promise<LoginAnswer | null> => {
    const [command, args] = call('status');
    const result = await run(command, args, { timeoutMs: 20_000 });
    return result.code === 0 ? readAnswer(result.stdout) : null;
  };

  return {
    name: 'copilot',
    label: LABEL,
    binary: 'copilot',
    env: COPILOT_ENV,
    signIn: {
      kind: 'device-code',
      command: 'copilot',
      args: ['login', '--device-code'],
      hosts: ['github.com'],
      // GitHub's device page, not even with an empty query or fragment: github.com serves all of
      // GitHub (the hub checks the same, hub/src/logins.ts). The address as written keeps a `?` or
      // `#` that `search` and `hash` do not show. The host, scheme, port and user part are the
      // sign-in's own check (login.ts), which ends a sign-in whose link has another host.
      isLink: (url) => url.pathname === '/login/device' && !/[?#]/.test(url.href),
      userCode(screen) {
        const match = /enter (?:the )?(?:one-time )?code:?\s+([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(screen);
        return match ? match[1]!.toUpperCase() : null;
      },
      answers: [
        // The plain file is where every agent's login is in a workspace.
        { when: /Store token in plaintext config file\?/i, input: 'y\r' },
      ],
      succeeded: (screen) => /(^|\n)\s*Signed in successfully as /.test(screen),
      failureHint: RUNNER_SAID['login.hint.copilot'],
    },
    signOut: (() => {
      const [command, args] = call('sign-out');
      return { command, args };
    })(),
    fileGuard: 'deny rules (--deny-tool write(...)) for widget code, layout, theme and tooling; seen refusing in a run without an account, not yet in a signed-in run',
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    // Its commands go through board-sh (COPILOT_BASH_PATH; each command is a bash of its
    // own, seen with 1.0.116), its file tools are kept from its home by the per-run folders and the
    // deny rules of every run, its web tools by the switches of each level.
    separation: { commands: 'built', tools: 'built', network: 'built' },
    separationRev: 1,
    homeHelper: IMAGE_COPILOT_HOME,
    bridged: false,
    checkFileTools: 'read',
    checkWeb: 'page-tool',
    checkOutside: true,
    refusedRepoFiles: COPILOT_REFUSED_REPO_FILES,
    loginFile: '.copilot/config.json',
    internetLevels: ['off', 'search', 'sites', 'open'],
    passesManual: false,

    async status(run): Promise<LoginState> {
      const answer = await look(run);
      if (!answer) return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
      if (answer.state === 'signed-out') return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
      if (answer.state === 'unknown') return { signedIn: null, method: null, expiresAt: null, ...detailOf(say(Object.hasOwn(UNKNOWN_DETAIL, answer.why) ? UNKNOWN_DETAIL[answer.why]! : UNKNOWN_DEFAULT)) };
      return { signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
    },

    invocation(prompt, sessionId, _cwd, opts = {}) {
      const args = ['--output-format', 'json', '--stream', 'on', ...ALLOWED_KINDS.map((k) => `--allow-tool=${k}`), '--no-ask-user', '--no-auto-update', '--sync-session=off', '--disable-client-telemetry', '--no-color', '--bash-env=off'];
      // The file space, which a builder writes and an assistant reads (a missing folder
      // would end the CLI at once, so only where there is one).
      if (fileSpace()) args.push('--add-dir', FILE_SPACE);
      for (const rule of COPILOT_DENIED_PATHS) args.push('--deny-tool', rule);
      for (const folder of opts.denyRead ?? []) args.push('--deny-tool', pathRule('read', `${folder.replace(/\/+$/, '')}/`));
      for (const p of opts.protect ?? []) args.push('--deny-tool', pathRule('write', p));
      const level = opts.mode === 'assistant' ? (opts.internet?.level ?? 'off') : 'open';
      const excluded: string[] = [...NEVER_TOOLS];
      const search = [`--add-github-mcp-tool=${SEARCH_TOOL}`, `--allow-tool=${GITHUB_MCP}(${SEARCH_TOOL})`, `--disable-mcp-server=${OTHER_BUILTIN_MCP}`];
      if (level === 'off') {
        excluded.push(PAGE_TOOL, CODE_SEARCH_TOOL);
        args.push('--disable-builtin-mcps');
      } else if (level === 'search') {
        excluded.push(PAGE_TOOL);
        args.push(...search);
      } else if (level === 'sites') args.push(...search, ...siteRules(opts.internet?.sites ?? []));
      else args.push(...search, '--allow-all-urls');
      args.push('--excluded-tools', excluded.join(','));
      if (opts.model) args.push('--model', opts.model);
      if (opts.effort) args.push('--reasoning-effort', opts.effort);
      // A check's runs take nothing from the repo.
      if (opts.check) args.push('--no-custom-instructions');
      args.push(...(sessionId ? [`--resume=${sessionId}`] : ['--session-id', newSession()]));
      return { command: 'copilot', args, stdin: prompt, env: { ...COPILOT_ENV } };
    },

    parser: (cwd) => new CopilotParser(cwd),
  };
}

export const copilot: Adapter = copilotAdapter();
