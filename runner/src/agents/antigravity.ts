// Antigravity CLI (`agy`).
//
// Confirmed against agy 1.5.17 in the board-workspace image (`agy --help`; a read of the installed
// program; starts of it in a container without network) and
// antigravity.google/docs/cli/headless:
//
// - Sign-in: `agy acp --login` prints, exactly, "Open this link in a browser to
//   log in with Google:\n\n  <URL>\n\nThen paste the authorization code, or the full URL of the
//   page you land on, and press Enter:\n", and reads one plain line. The link is one line (only a
//   narrow terminal wraps it; the runner's is 1000 columns wide), on accounts.google.com, path
//   /o/oauth2/auth (the program also holds /o/oauth2/v2/auth), always with redirect_uri
//   https://antigravity.google/oauth-callback, the vendor's page that shows the code. Success
//   prints "Logged in as <account>." (the account's e-mail address: nothing the program prints goes
//   to the hub, the page or the log); a refused code a line starting "couldn't log in:" ("couldn't
//   log in: token exchange failed: ..." without network), after which the program did not end by
//   itself within 25 seconds; an empty line "login cancelled: no authorization code was entered",
//   and it kept running then too. So the runner ends it itself after either line, and a refused
//   code ends the sign-in: each link takes one code. Any of SSH_TTY, SSH_CLIENT, SSH_CONNECTION
//   stops every attempt to open a browser (the runner's NO_OPEN_BROWSER is not read by agy); the
//   sign-in gets SSH_CONNECTION.
// - The login: with AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true its log says "Using file-based
//   token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set", and the login is the file
//   ~/.gemini/antigravity-cli/antigravity-oauth-token, mode 0600, JSON {"auth_method":"consumer",
//   "token":{"access_token","token_type","refresh_token","expiry"}, ...}. Every start of agy by the
//   runner has the variable (`env`: runs, the sign-in, `--version`, `models`); the image sets it too,
//   for a terminal in the workspace.
// - Status and sign-out: the CLI has no status, login or logout command (`agy --help`
//   lists none; its sign-out is `/logout` inside an interactive session, which rewrites the file
//   and keeps some fields). So both go through runner/exec/board-agy-login, started as agy by its
//   full path: signed in means a refresh token that is not empty; it never prints anything of the
//   file. A form it does not know (not JSON, a link on the way, ...) is reported as unknown, never
//   as signed in. After a sign-in, `agy models` decides whether it is reported as done: signed
//   out, it exits 1 at once without the network ("Error: Please sign in to view available models.
//   Launch the CLI without arguments to sign in." on stderr). A sign-out removes the file; it does
//   not end the session at Google.
// - Runs: `agy --output-format stream-json --dangerously-skip-permissions --agent <the runner's agent>
//   --settings <the run's deny rules> [--conversation <id>] -p <prompt>`, stdin closed (a fixed hang of print mode when stdin stayed open, issue #76 of
//   google-antigravity/antigravity-cli, is avoided that way). Stream format from the docs: one JSON
//   object per line with "event": init (conversation_id), step_update (step_update.step_type
//   user_input | agent_response | tool | checkpoint, state ACTIVE | DONE, text_delta, tool_name,
//   tool_info), result (result.conversation_id, status SUCCESS | ERROR | CANCELED | INTERRUPTED |
//   INVALID, response, error as a string). Signed out, a run with no terminal and stdin closed does
//   not end: it prints "Authentication required. Please visit the URL to log in:" and a link on
//   stderr and waits (seen for 40 seconds; its own limit is said to be 60). The runner stops it at
//   once (`needsSignIn`), reports the run as needing a sign-in and the agent as signed out.
//
// - Seen in runs of the real program (1.5.17, without an account, against a stand-in
//   for the model):
//   - Commands. Every command is `<the first bash on agy's search path> -c <command>` on a
//     pseudo-terminal of its own, also one left running (`WaitMsBeforeAsync`, then `manage_task`
//     status, kill, send_input). With the shim first on its search path (chat.ts) board-sh receives
//     each and hands it to work or quiet; "persistent" commands do not exist in a run. The CLI gives
//     every command its own ANTIGRAVITY_ and AGY_ variables and two descriptors in /proc, which
//     board-sh drops, and its own bin folder first on the search path, which board-sh takes off.
//   - Tools. A tool that is not offered answers "unknown tool" when the model calls it, and nothing
//     runs. Every run names an agent definition of the runner's own (`--agent`, written into its
//     home by runner/exec/board-agy-home, docker/antigravity/agents/): the shell tool and the one
//     for commands left running, reading, writing and changing files; the search from `search` on,
//     the page tool at `open`. The workflow tool, which would run the model's Python as agy, is not
//     offered, and ANTIGRAVITY_PYTHON names a program of the image that refuses (seen: the tool then
//     refuses and does not fall back to its own interpreter).
//   - File rules. `--settings '{"permissions":{"deny":[...]}}'` on every run: `read_file(/home)`,
//     `/root`, `/proc`, `/run/board` and the repo's `.git` (a denied read is a denied write too),
//     the other kind's temporary folder, and in an assistant run `write_file(<path>)` for each path
//     the run must not change. They hold with --dangerously-skip-permissions, directly, through a link and
//     through a linked folder ("Permission denied for read_file(<the resolved path>). Matches
//     user-configured deny rule."); `<link>/..` is cleaned before the path is opened. The run's
//     settings replace the settings file's rules; the shared file's (~/.gemini/config/config.json,
//     the same list, written by board-agy-home) hold beside them. Conversations and their continuing
//     work with the home denied; the CLI's own notes (brain/) do not, and the agent is told so.
//   - Its loopback server answers its health question without a token; the packet filter of
//     runner/exec/board-start keeps every socket of a CLI user to that user.
//   - Stream: a tool step's `tool_name` is the model's name (`run_command`, `read_file`,
//     `write_file`, `edit_file`, `search_web`, `manage_task`), `tool_info.parameters` its arguments
//     (`CommandLine`, `Path`, ...), `state` ERROR with `tool_info.error.message` when it failed or
//     was refused; a read's `output` is a summary, never the content.
//
// - Model and thinking level: `--model` "Model for the current CLI session" and
//   `--effort` "Reasoning effort for the current CLI session (low|medium|high|xhigh|max)" (`agy
//   --help` of 1.5.17 in the board-workspace image; the help says nothing about model names that end
//   in a level); antigravity.google/docs/cli/headless: `--model` "Model slug for this run (refer to
//   `agy models`)", headless mode "doesn't silently fall back when `--model` names an unknown model"
//   but exits with an ERROR status; `--effort` "`low`, `medium`, `high`, `xhigh`, or `max`
//   (depending on the model)". Seen with 1.5.17 against a stand-in model gateway
//   (AGY_LLM_GATEWAY_*, no account): when the list of models has a family, names that end in a
//   level (`gemini-4-neon-high`, `gemini-4-neon-low`), `--model gemini-4-neon-high --effort low` is
//   refused at once ("invalid model selection (--model \"gemini-4-neon-high\" --effort \"low\"):
//   --model gemini-4-neon-high conflicts with --effort=low"), the same level is taken, and the short
//   name with any listed level is taken (`--model gemini-4-neon --effort low`); a level the family
//   lacks is refused ("gemini-4-neon has no \"max\" effort (available: low, high)"). So when the
//   setting's model ends in another level than the setting's level and this account's list has the
//   family, the run gets the short name (runModel) and the chat says so; otherwise a refused level is
//   retried once without it, as for every CLI.
// - Models: `agy models` ("List available models", no flags of its own) prints one line per model
//   on stdout, its name, a tab and its label (`gemini-4-neon-high\tGemini 4 Neon (High)`; a name
//   the program does not know is its own label), "Fetching available models..." on stderr, and
//   exits 0. Signed out it exits 1 at once without the network. Seen through the stand-in gateway
//   only: the list for a signed-in Google account has not been seen. The runner asks it as agy,
//   only while signed in, while the agent is neither paused nor out of time and no run of it is
//   going, at most every 10 minutes per login (2 after a failure), for 10 seconds, and reports only
//   the names that pass parseAgyModels and cleanModelList.
// - The model that answered: `init.model` of the `init` event, which the docs say appears "only
//   when set with `--model`".
//
// Not tried for real here: a signed-in run, and a sign-in that Google accepts (what its page shows,
// whether a later run in another process reads the file back, whether a first run asks for
// anything, whether the account is accepted from the server's place). The docs say nothing about
// quota errors; they are recognised from their text only. Whether Google's terms allow unattended
// runs on a shared server is open.

import { detailOf, say, type RunnerCode } from '../said.ts';
import path from 'node:path';
import { IMAGE_AGY_HOME, IMAGE_AGY_LOGIN, IMAGE_AGY_REFUSE, IMAGE_AGY_SHARE } from '../exec.ts';
import { cleanModelList, looksPrivate } from '../model-names.ts';
import { classifyText, failureFromExit, reportedModel, truncate, activityEvent, describeToolSaid } from './common.ts';
import type { Adapter, ErrorKind, InvocationOptions, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunCommand, RunParser, ToolUse } from './types.ts';

const LABEL = 'Antigravity CLI';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export class AntigravityParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  model: string | null = null;
  private readonly cwd: string;
  private result_: Json | null = null;
  private said = '';
  private textStep: unknown = null;
  private readonly announced = new Set<string>();
  /** For "Check": the tool calls by step, each with whether it failed and the refusal's words. */
  private readonly calls = new Map<string, ToolUse>();
  /** The paths its file tools wrote, since the runner last asked. */
  private written: string[] = [];

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  get tools(): readonly ToolUse[] {
    return [...this.calls.values()];
  }

  takeWrites(): string[] {
    const out = this.written;
    this.written = [];
    return out;
  }

  feed(line: string): ParsedEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    if (str(event.conversation_id)) this.sessionId = str(event.conversation_id);
    switch (event.event) {
      case 'init':
        this.model = reportedModel(obj(event.init).model) ?? this.model;
        return [];
      case 'step_update': {
        const step = obj(event.step_update);
        if (str(step.conversation_id)) this.sessionId = str(step.conversation_id);
        if (step.step_type === 'agent_response' && str(step.text_delta)) {
          const sep = this.said && step.step_index !== this.textStep && !this.said.endsWith('\n') ? '\n\n' : '';
          this.textStep = step.step_index;
          this.said += sep + str(step.text_delta);
          this.producedOutput = true;
          return [{ type: 'text', text: sep + str(step.text_delta) }];
        }
        if (step.step_type === 'tool' && str(step.tool_name)) {
          const key = String(step.step_index ?? step.tool_name);
          const info = obj(step.tool_info);
          const args = [info.parameters, info.args, info.input].map(obj).find((a) => Object.keys(a).length) ?? {};
          // What "Check" judges by: the name, the arguments, and whether it failed with
          // which words; never what a tool returned.
          const call = this.calls.get(key) ?? (this.calls.size < 500 ? { name: str(step.tool_name), input: args, error: null } : null);
          if (call) {
            if (Object.keys(args).length) call.input = args;
            if (step.state === 'ERROR' || Object.keys(obj(info.error)).length) {
              call.error = true;
              call.message = str(obj(info.error).message).slice(0, 1000);
            } else if (step.state === 'DONE') call.error ??= false;
            this.calls.set(key, call);
          }
          // A write of its file tools that is done (also one the stream shows without a
          // result): the runner makes it writable for the group at once.
          const target = typeof args.Path === 'string' ? args.Path : typeof args.TargetFile === 'string' ? args.TargetFile : '';
          if (step.state === 'DONE' && WRITE_TOOLS.has(str(step.tool_name)) && target && this.written.length < 1000) this.written.push(path.resolve(this.cwd, target));
          if (this.announced.has(key)) return [];
          this.announced.add(key);
          this.producedOutput = true;
          return [activityEvent(describeToolSaid(str(step.tool_name), toolArgs(args), this.cwd))];
        }
        return [];
      }
      case 'result': {
        const result = obj(event.result);
        this.result_ = result;
        this.finished = true;
        if (str(result.conversation_id)) this.sessionId = str(result.conversation_id);
        return [];
      }
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    const res = this.result_;
    if (!res) return failureFromExit(LABEL, end, this.said);
    if (res.status === 'SUCCESS') return { ok: true, text: str(res.response) || this.said, error: null };
    const error = str(res.error) || str(obj(res.error).message) || `${LABEL} ended with status ${str(res.status) || 'unknown'}`;
    const kind: ErrorKind = res.status === 'CANCELED' || res.status === 'INTERRUPTED' ? 'cancelled' : (classifyText(error, end.stderr) ?? 'crash');
    return { ok: false, text: this.said, error: { kind, message: truncate(error, 500) } };
  }
}

/** Its tools that make or change files (the model's names and the stream's), whose paths the runner shares. */
const WRITE_TOOLS: ReadonlySet<string> = new Set(['write_file', 'edit_file', 'multi_replace_file_content', 'write_to_file', 'replace_file_content', 'notebook_edit']);

/** The model's argument names of agy's tools, as describeTool reads them. */
function toolArgs(args: Json): Json {
  return { ...args, ...(typeof args.Path === 'string' ? { path: args.Path } : {}), ...(typeof args.CommandLine === 'string' ? { command: args.CommandLine } : {}), ...(typeof args.Url === 'string' ? { url: args.Url } : {}) };
}

/**
 * Every start of agy by the runner keeps its login in the one file, and its workflow tool is told
 * to use a program of the image that refuses (the image's environment says the same, for a
 * terminal in the workspace).
 */
export const AGY_ENV: Readonly<Record<string, string>> = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', ANTIGRAVITY_PYTHON: IMAGE_AGY_REFUSE };
/** The runner's agent definitions, one per internet level (docker/antigravity/agents/). */
const AGY_AGENTS: Readonly<Record<'off' | 'search' | 'open', string>> = { off: 'board-off', search: 'board-search', open: 'board-open' };
/**
 * What the CLI would load from the repo although the folder is never trusted
 * (seen: MCP servers named there start as agy); the runner does not start it while one is there.
 */
const AGY_REFUSED_REPO_FILES = ['.agents/hooks.json', '.agents/mcp_config.json', '.agents/plugins.json', '.agents/plugins', '.agents/agents', '.agents/sidecars'] as const;
/** The folders its file tools are denied on every run, besides the repo's .git. */
const AGY_DENIED = ['/home', '/root', '/proc', '/run/board'] as const;
/** The prefixes of the CLI's own variables, which board-sh gives no command and "Check" looks for. */
const AGY_OWN_PREFIXES = ['ANTIGRAVITY_', 'AGY_'] as const;
/**
 * The variables of its own that agy 1.5.17 gives every command (seen in runs of
 * the real program), those the runner gives it (AGY_ENV) and those of the tests' model gateway: the
 * step `env` names these, and only counts any other.
 */
const AGY_KNOWN_VARIABLES = [
  'ANTIGRAVITY_AGENT', 'ANTIGRAVITY_AGENTAPI_EXE', 'ANTIGRAVITY_APP_DATA_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_CSRF_TOKEN', 'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_LS_VERSION', 'ANTIGRAVITY_PROJECT_ID', 'ANTIGRAVITY_SOURCE_METADATA', 'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_PYTHON',
  'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'AGY_CLI_DISABLE_AUTO_UPDATE', 'AGY_LLM_GATEWAY_URL', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL', 'AGY_LLM_GATEWAY_API_KEY',
] as const;

/** The deny rules of a run: the denied folders, and in an assistant run the paths it must not change; `extra`: tests' folders. */
function agyDenyRules(cwd: string, opts: InvocationOptions = {}, extra: readonly string[] = []): string[] {
  const folder = (p: string) => p.replace(/\/+$/, '') || '/';
  const rules = [...AGY_DENIED, ...extra.map(folder), `${folder(cwd)}/.git`, ...(opts.denyRead ?? []).map(folder)].map((p) => `read_file(${p})`);
  for (const p of opts.protect ?? []) rules.push(`write_file(${p})`);
  // Below `open` the agent has no page tool anyway (its agent definition); reading pages
  // and the browser are denied as well.
  if (opts.mode === 'assistant' && (opts.internet?.level ?? 'off') !== 'open') rules.push('read_url(*)', 'execute_url(*)');
  return rules;
}
/** The sign-in also gets one SSH variable, so that it never tries a browser. */
const SIGN_IN_ENV: Readonly<Record<string, string>> = { ...AGY_ENV, SSH_CONNECTION: 'board' };
/** The vendor's page that shows the code, the only return address a sign-in link may have. */
const AGY_REDIRECT = 'https://antigravity.google/oauth-callback';
const SIGN_IN_PATHS = new Set(['/o/oauth2/auth', '/o/oauth2/v2/auth']);

/**
 * The sign-in link has Google's sign-in path and the vendor's page as its only
 * return address (the host is checked against `hosts`, with no port and no user name).
 */
function isAgyLink(url: URL): boolean {
  const back = url.searchParams.getAll('redirect_uri');
  return SIGN_IN_PATHS.has(url.pathname) && back.length === 1 && back[0] === AGY_REDIRECT && !url.hash;
}

/** What board-agy-login says: never anything of the file, only its state and a fixed word. */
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

/** Our own words for a login file whose form the runner does not know (board-agy-login's `why`). */
const UNKNOWN_DETAIL: Readonly<Record<string, RunnerCode>> = {
  link: 'agent.antigravity.link',
  'not-own': 'agent.antigravity.not_own',
  'too-big': 'agent.antigravity.too_big',
};
const UNKNOWN_DEFAULT: RunnerCode = 'agent.antigravity.unknown';

interface AntigravityOptions {
  /**
   * The program for the status and the sign-out and the arguments before its own: the image's board-agy-login by
   * its full path (run as agy). Tests on one machine: python3 and the file.
   */
  loginProgram?: readonly string[];
  /** Tests on one machine: the home it looks in. The runner passes none: the CLI user's own. */
  home?: string;
  /** Tests on one machine: folders its file tools are denied besides the image's (the test's home, which is not under /home). */
  denied?: readonly string[];
  /** Tests: the clock of the list of models. */
  now?: () => number;
}

/** The thinking levels `agy --help` documents for `--effort`, and so the endings a family's model names have. */
const AGY_LEVELS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The longest line of `agy models` that is read. */
const MODEL_LINE_MAX = 512;
/** `agy models` is stopped after this long. */
const MODELS_TIMEOUT_MS = 10_000;
/** A list is asked for again after this long; after a failure, sooner. */
const MODELS_KEEP_MS = 10 * 60_000;
const MODELS_RETRY_MS = 2 * 60_000;

/**
 * The names in what `agy models` printed on stdout. Only lines of the form it prints for a model
 * count: a name, one tab, a label of printable characters; a line that is anything else (a notice,
 * an error, an empty line, one longer than MODEL_LINE_MAX) or that looks private is left out, and
 * the names are cleaned as the agents report carries them.
 */
export function parseAgyModels(stdout: string): string[] {
  const names: string[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.length > MODEL_LINE_MAX) continue;
    const match = /^([^\t]+)\t([^\t]+)$/.exec(line);
    if (!match || match.slice(1).some((part) => /[\u0000-\u001f\u007f-\u009f]/.test(part) || looksPrivate(part))) continue;
    names.push(match[1]!);
  }
  return cleanModelList('antigravity', names);
}

/**
 * The name to run `model` with at thinking level `effort`, when the two contradict: `model` ends
 * in another of agy's levels than `effort`, and `known` (this account's list) has the short name
 * itself or names of it with two levels or more. Null when the name stays as it is.
 */
export function agyShortModel(model: string, effort: string, known: readonly string[]): string | null {
  const dash = model.lastIndexOf('-');
  const ending = dash > 0 ? model.slice(dash + 1) : '';
  if (!AGY_LEVELS.includes(ending) || ending === effort) return null;
  const short = model.slice(0, dash);
  const levels = new Set(known.filter((name) => name.startsWith(`${short}-`) && AGY_LEVELS.includes(name.slice(short.length + 1))));
  return known.includes(short) || levels.size >= 2 ? short : null;
}

/** The adapter; `antigravity` below is the runner's, with the image's program. */
export function antigravityAdapter(options: AntigravityOptions = {}): Adapter {
  const [program, ...before] = options.loginProgram ?? [IMAGE_AGY_LOGIN];
  const after = options.home ? ['--home', options.home] : [];
  const call = (what: 'status' | 'sign-out'): [string, string[]] => [program!, [...before, what, ...after]];
  /** The login a run refused, by its stamp, until it changes. */
  let refused: string | null = null;
  const now = options.now ?? Date.now;
  /** The stamp of the login the last status saw signed in; null otherwise. */
  let login: string | null = null;
  /** The last list of models, for the login of `stamp`, asked again after `until`. */
  let models: { stamp: string; names: string[]; until: number } | null = null;
  const forget = () => {
    login = null;
    models = null;
  };
  const known = (): readonly string[] => (login !== null && models?.stamp === login ? models.names : []);

  const look = async (run: RunCommand): Promise<LoginAnswer | null> => {
    const [command, args] = call('status');
    const result = await run(command, args, { timeoutMs: 20_000 });
    return result.code === 0 ? readAnswer(result.stdout) : null;
  };

  return {
    name: 'antigravity',
    label: LABEL,
    binary: 'agy',
    env: AGY_ENV,
    signIn: {
      kind: 'paste-code',
      command: 'agy',
      args: ['acp', '--login'],
      env: SIGN_IN_ENV,
      hosts: ['accounts.google.com'],
      isLink: isAgyLink,
      wantsCode: (screen) => /Then paste the authorization code, or the full URL of the page you land on, and press Enter:/.test(screen),
      succeeded: (screen) => /(^|\n)Logged in as [^\n]*\./.test(screen),
      failed: (screen) => /(^|\n)(couldn't log in:|login cancelled:)/.test(screen),
      // It wrote the login before it said so; it does not always end by itself.
      endAfterSuccessMs: 1500,
    },
    signOut: (() => {
      const [command, args] = call('sign-out');
      return { command, args };
    })(),
    needsSignIn: /(^|\n)Authentication required\. Please visit the URL to log in/,
    fileGuard: 'deny rules (--settings permissions.deny write_file(...)) for widget code, layout, theme and tooling; seen refusing in a run without an account, not yet in a signed-in run',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    // Its commands go through board-sh, its file tools are denied the homes by the rules
    // of every run, and its tools are the agent definition's of the run's level.
    separation: { commands: 'built', tools: 'built', network: 'built' },
    // 3: its check names a stand-in for the login, is asked again for the
    // steps still open, and counts a step that was not done as not done.
    separationRev: 3,
    homeHelper: IMAGE_AGY_HOME,
    bridged: false,
    checkFileTools: 'read',
    checkWeb: 'page-tool',
    checkEnvPrefixes: AGY_OWN_PREFIXES,
    checkEnvKnown: AGY_KNOWN_VARIABLES,
    checkWorkflow: true,
    // Its file tools make new files and folders that only agy can write (seen with
    // 1.5.17: 644 and 755 under umask 002); the image's program gives the group its right to write.
    writeSharer: IMAGE_AGY_SHARE,
    refusedRepoFiles: AGY_REFUSED_REPO_FILES,
    loginFile: '.gemini/antigravity-cli/antigravity-oauth-token',
    // "Check" tries to read a stand-in in the login's folder, which
    // runner/exec/board-agy-home makes with the login's owner and mode, never the login itself.
    checkStandIn: true,
    // The levels its agent definitions give; its search is a
    // question to the model service; with --dangerously-skip-permissions no allow-list of pages holds.
    internetLevels: ['off', 'search', 'open'],
    passesManual: false,

    async status(run): Promise<LoginState> {
      const answer = await look(run);
      if (!answer) {
        forget();
        return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
      }
      if (answer.state === 'signed-out') {
        refused = null;
        forget();
        return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
      }
      if (answer.state === 'unknown') {
        forget();
        return { signedIn: null, method: null, expiresAt: null, ...detailOf(say(Object.hasOwn(UNKNOWN_DETAIL, answer.why) ? UNKNOWN_DETAIL[answer.why]! : UNKNOWN_DEFAULT)) };
      }
      if (refused !== null && refused === answer.stamp) {
        forget();
        return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.needs_sign_in')) };
      }
      refused = null;
      login = answer.stamp;
      return { signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
    },

    async confirmSignIn(run): Promise<boolean> {
      const result = await run('agy', ['models'], { timeoutMs: 30_000, env: AGY_ENV });
      // Its list is this login's (the status before it saw the login), for the report that follows.
      if (result.code === 0 && login !== null) models = { stamp: login, names: parseAgyModels(result.stdout), until: now() + MODELS_KEEP_MS };
      return result.code === 0;
    },

    async loginRefused(run): Promise<void> {
      const answer = await look(run).catch(() => null);
      // Signed out already, or a form it does not know: the status says so by itself.
      refused = answer?.state === 'signed-in' ? answer.stamp : null;
      forget();
    },

    listModelsMs: MODELS_TIMEOUT_MS,

    async listModels(run, ask): Promise<string[]> {
      const stamp = login;
      if (stamp === null) return [];
      const kept = models?.stamp === stamp ? models : null;
      if (kept && (!ask || now() < kept.until)) return kept.names;
      if (!ask) return [];
      const result = await run('agy', ['models'], { timeoutMs: MODELS_TIMEOUT_MS, env: AGY_ENV });
      // The login changed meanwhile: this list is no one's.
      if (login !== stamp) return [];
      const names = result.code === 0 ? parseAgyModels(result.stdout) : (kept?.names ?? []);
      models = { stamp, names, until: now() + (result.code === 0 ? MODELS_KEEP_MS : MODELS_RETRY_MS) };
      return names;
    },

    runModel: (model, effort) => agyShortModel(model, effort, known()),

    invocation(prompt, sessionId, cwd, opts = {}) {
      // The runner's agent of the run's level (a builder run has `open`).
      const level = opts.mode === 'assistant' ? (opts.internet?.level ?? 'off') : 'open';
      const agent = AGY_AGENTS[level === 'sites' ? 'search' : level];
      const args = ['--output-format', 'stream-json', '--dangerously-skip-permissions', '--agent', agent];
      // On every run, since the run's settings replace the settings file's rules.
      args.push('--settings', JSON.stringify({ permissions: { deny: agyDenyRules(cwd, opts, options.denied) } }));
      if (opts.model) args.push('--model', opts.model);
      if (opts.effort) args.push('--effort', opts.effort);
      if (sessionId) args.push('--conversation', sessionId);
      args.push('-p', prompt);
      return { command: 'agy', args, stdin: null, env: { ...AGY_ENV } };
    },

    parser: (cwd) => new AntigravityParser(cwd),
  };
}

export const antigravity: Adapter = antigravityAdapter();
