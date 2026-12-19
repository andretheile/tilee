// Codex (`codex`).
//
// Confirmed against codex-cli 0.172.0 in the board-workspace image (`--help` of codex, login,
// login status, logout, exec, exec resume; `codex login status` run while signed out: "Not logged
// in", exit 1), learn.chatgpt.com/docs/auth and /docs/non-interactive-mode, and
// the openai/codex sources (codex-rs/login/src/device_code_auth.rs, codex-rs/exec/src/exec_events.rs):
//
// - Status: `codex login status` ("Show login status"). Its lines, from the binary: "Logged in using
//   ChatGPT", "Logged in using an API key - ...", "Not logged in". The API key line carries part of
//   the key, so the runner never passes the output on.
// - Sign-in: `codex login --device-auth`. The CLI prints "1. Open this link in your browser and sign
//   in to your account", the link `{issuer}/codex/device` (issuer https://auth.openai.com), "2. Enter
//   this one-time code (expires in 15 minutes)" and the code, then polls for up to 15 minutes.
//   Nothing is pasted back. The docs: device code login must first be enabled in the ChatGPT
//   security settings.
// - Sign-out: `codex logout` ("Remove stored authentication credentials", --help of 0.172.0). What it
//   removes: learn.chatgpt.com/docs/auth keeps the login in ~/.codex/auth.json or
//   the OS credential store (setting cli_auth_credentials_store: file, keyring, auto, ephemeral);
//   openai/codex codex-rs/login/src/auth/manager.rs: `logout` deletes the credentials through the
//   selected storage, without a network call. Not confirmed: whether the CLI command revokes the
//   token at OpenAI (the source has a separate logout_with_revoke), and what it prints or exits with
//   when nothing was signed in; the runner asks `codex login status` afterwards either way. A key in
//   the environment (CODEX_API_KEY) stays. Never run here against a real login.
// - Runs: `codex exec --json --skip-git-repo-check -`, and `codex exec resume <same options> <id>
//   -`; the prompt on stdin ("If not provided as an argument (or if `-` is used), instructions are
//   read from stdin"). `resume` has no --cd, so the working directory is the process's.
//
// - Codex does all its tool work in its environment, the bridge (board-codex-env), which
//   the runner names as the only one in ~/.codex/environments.toml before every run (with
//   the fixed config.toml: runner/exec/board-codex-home, docker/codex/). The bridge has the work
//   service (builder run) or the quiet service (assistant or routine run) start `codex exec-server
//   --listen stdio`; every command, the patch tool (also a patch written as a shell command), the
//   picture tool and connector uploads act there (codex-rs at rust-v0.172.0: exec-server/src/
//   environment_toml.rs, core/src/tools/runtimes/apply_patch.rs, handlers/view_image.rs,
//   mcp_openai_file.rs). Seen in the real program in a test container (runner/test/
//   containers.test.ts, "the real Codex"): Codex starts the bridge within a second of its own start,
//   before its first request to the model, also for `exec resume`; `--exit-on-stdin-close` makes
//   the exec-server demand --remote, so the bridge does not pass it. The runner stops a run
//   whose bridge was not asked for within BRIDGE_DEADLINE_MS.
// - No --dangerously-bypass-approvals-and-sandbox. The fixed config's permission profile
//   `board` (":root" may be written, the network used) needs no sandbox (sandboxing/src/
//   policy_transforms.rs, should_require_platform_sandbox) and is a managed profile, not the
//   disabled one, so Codex keeps the web_search mode asked for (core/src/config/mod.rs,
//   resolve_web_search_mode_for_turn raises cached to live only for the disabled profile). `codex
//   exec` asks for no approval in any case (exec/src/lib.rs: approval_policy never).
// - Assistant runs: the file tools act as quiet, which may write only memory/; the
//   runner's check after the run stays, as for every CLI.
// - Code mode: most models of the bundled catalog are `code_mode_only` (seen: `codex debug models`
//   in the image); their JavaScript runs in `codex-code-mode-host`, a child of the CLI as codex, a V8
//   isolate without files, network or programs of its own, whose nested tools go through the
//   environment (seen in the test container).
// - The hub's own MCP endpoint (`denyMcpUrls`) is not passed: the account's connectors stay
//   (docker/codex/requirements.toml) and no setting that turns one off by its URL is documented
//   here, so only the hub's rule for apps while runs are going (hub/src/mcp-rights.ts) holds.
//
// - Model and thinking level, confirmed against `codex exec --help` and `codex exec
//   resume --help` of 0.172.0 in the board-workspace image: both list "-m, --model <MODEL> Model the
//   agent should use" and "-c, --config <key=value> Override a configuration value ... The `value`
//   portion is parsed as TOML". learn.chatgpt.com/codex/developer-commands:
//   "--model, -m: Override the configured model for this run". The thinking level has no flag of
//   its own; it is the setting `model_reasoning_effort`, passed as `-c model_reasoning_effort="<level>"`
//   (learn.chatgpt.com/docs/config-file/config-reference: "Reasoning effort advertised by the selected
//   model, such as `low`, `medium`, `high`, `xhigh`, `max`, or `ultra`. Available levels depend on
//   the model and client"). What Codex does with a level the model lacks is not documented; the
//   runner retries once without it when the run fails at once.
// - The model that answered: not reported. `codex exec --json` prints thread.started (thread_id),
//   turn.*, item.* and error (learn.chatgpt.com/docs/non-interactive-mode, codex-rs/exec/src/
//   exec_events.rs), none with a model.
//
// Not tried for real here: the sign-in and a signed-in run. Runs of the real program against a
// stand-in model, without account or network, are in runner/test/containers.test.ts.

import { IMAGE_CODEX_HOME } from '../exec.ts';
import { classifyText, failureFromExit, truncate, activityEvent, describeToolSaid, type Json, obj, str } from './common.ts';
import { detailOf, RUNNER_SAID, say, type Sentence } from '../said.ts';
import type { Adapter, LoginState, ParsedEvent, ParsedResult, ProcessEnd, RunParser, ToolUse } from './types.ts';

const LABEL = 'Codex';
/**
 * How long after the CLI started its environment must have been asked for. The
 * real 0.172.0 asked within a second in the test container; this leaves room for a slow start.
 */
export const BRIDGE_DEADLINE_MS = 20_000;


/** `/bin/bash -lc 'git status'` is shown as `git status`. */
function unwrapShell(command: string): string {
  const match = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(.+)$/s.exec(command.trim());
  if (!match) return command;
  const inner = match[1]!.trim();
  return inner.length >= 2 && inner[0] === inner.at(-1) && (inner[0] === "'" || inner[0] === '"') ? inner.slice(1, -1) : inner;
}

class CodexParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  /** `codex exec --json` does not say which model answered. */
  readonly model = null;
  private readonly cwd: string;
  private completed = false;
  private failed: string | null = null;
  private readonly errors: string[] = [];
  private readonly announced = new Set<string>();
  private lastText = '';
  private said = '';
  /**
   * For "Check": the tool calls the stream showed, by item id, each with whether it
   * failed. Only the command line, the paths, the search's query and address: never an output.
   */
  private readonly calls = new Map<string, ToolUse>();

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
    switch (event.type) {
      case 'thread.started':
        if (str(event.thread_id)) this.sessionId = str(event.thread_id);
        return [];
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.item(event.type, obj(event.item));
      case 'turn.completed':
        this.completed = true;
        this.finished = true;
        return [];
      case 'turn.failed':
        this.failed = str(obj(event.error).message) || 'the turn failed';
        this.finished = true;
        return [];
      case 'error':
        if (str(event.message)) this.errors.push(str(event.message));
        return [];
      default:
        return [];
    }
  }

  private item(kind: string, item: Json): ParsedEvent[] {
    const id = str(item.id);
    if (item.type === 'agent_message') {
      const text = str(item.text);
      if (kind !== 'item.completed' || !text.trim()) return [];
      const sep = this.said ? '\n\n' : '';
      this.said += sep + text;
      this.lastText = text;
      this.producedOutput = true;
      return [{ type: 'text', text: sep + text }];
    }
    if (item.type === 'error') {
      if (kind === 'item.completed' && str(item.message)) this.errors.push(str(item.message));
      return [];
    }
    this.record(kind, id, item);
    let label: Sentence | null = null;
    if (item.type === 'command_execution') label = describeToolSaid('shell', { command: unwrapShell(str(item.command)) }, this.cwd);
    else if (item.type === 'file_change') {
      const paths = (Array.isArray(item.changes) ? item.changes : []).map((c) => str(obj(c).path)).filter(Boolean);
      label = paths.length === 1 ? describeToolSaid('edit', { file_path: paths[0] }, this.cwd) : paths.length > 1 ? say('activity.editing_n', { n: paths.length }) : say('activity.editing_files');
    } else if (item.type === 'mcp_tool_call') label = describeToolSaid(`mcp__${str(item.server) || 'mcp'}__${str(item.tool) || 'tool'}`, {}, this.cwd);
    else if (item.type === 'web_search') label = describeToolSaid('web_search', { query: str(item.query) }, this.cwd);
    else if (item.type === 'collab_tool_call') label = say('activity.delegating_helper');
    if (!label || kind === 'item.updated' || (id && this.announced.has(id))) return [];
    if (id) this.announced.add(id);
    this.producedOutput = true;
    return [activityEvent(label)];
  }

  /**
   * A command (`shell`), a patch (`apply_patch`, a patch written as a shell command too), a search
   * (`web_search`) or a connector call, as the stream reports it; its outcome once it has completed.
   */
  private record(kind: string, id: string, item: Json): void {
    if (!id || (!this.calls.has(id) && this.calls.size >= 500)) return;
    const done = kind === 'item.completed';
    const status = str(item.status);
    let use: ToolUse | null = null;
    if (item.type === 'command_execution') {
      const code = typeof item.exit_code === 'number' ? item.exit_code : null;
      use = { name: 'shell', input: { command: unwrapShell(str(item.command)) }, error: done ? status !== 'completed' || code !== 0 : null };
    } else if (item.type === 'file_change') {
      const paths = (Array.isArray(item.changes) ? item.changes : []).map((c) => str(obj(c).path)).filter(Boolean);
      use = { name: 'apply_patch', input: { paths }, error: done ? status !== 'completed' : null };
    } else if (item.type === 'web_search') {
      const action = obj(item.action);
      use = { name: 'web_search', input: { query: str(item.query), action: str(action.type), url: str(action.url) }, error: done ? false : null };
    } else if (item.type === 'mcp_tool_call') {
      use = { name: `mcp__${str(item.server) || 'mcp'}__${str(item.tool) || 'tool'}`, input: {}, error: done ? status === 'failed' : null };
    }
    if (use) this.calls.set(id, use);
  }

  result(end: ProcessEnd): ParsedResult {
    if (this.failed !== null) {
      return { ok: false, text: this.said, error: { kind: classifyText(this.failed, ...this.errors) ?? 'crash', message: truncate(this.failed, 500) } };
    }
    if (this.completed) return { ok: true, text: this.lastText, error: null };
    const parsed = failureFromExit(LABEL, end, this.said);
    const last = this.errors.at(-1);
    if (last && parsed.error) {
      parsed.error.kind = classifyText(last, end.stderr) ?? parsed.error.kind;
      parsed.error.message = truncate(`${LABEL}: ${last}`, 500);
    }
    return parsed;
  }
}

export const codex: Adapter = {
  name: 'codex',
  label: LABEL,
  binary: 'codex',
  signIn: {
    kind: 'device-code',
    command: 'codex',
    args: ['login', '--device-auth'],
    hosts: ['auth.openai.com'],
    isLink: (url) => url.pathname.replace(/\/+$/, '').endsWith('/codex/device'),
    userCode(screen) {
      const match = /one-time code[^\n]*\n\s*([A-Za-z0-9][A-Za-z0-9-]{3,19})[ \t]*\n/i.exec(screen);
      return match ? match[1]! : null;
    },
    failureHint: RUNNER_SAID['login.hint.codex'],
  },
  signOut: { command: 'codex', args: ['logout'] },
  fileGuard: null,
  efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  // Commands and file tools in the bridge's environment, as work or quiet; its web
  // tools by web_search. "Check" confirms them with a signed-in run.
  separation: { commands: 'built', tools: 'built', network: 'built' },
  separationRev: 2,
  homeHelper: IMAGE_CODEX_HOME,
  bridged: true,
  checkFileTools: 'patch',
  checkWeb: 'outside',
  loginFile: '.codex/auth.json',
  internetLevels: ['off', 'search', 'open'],
  passesManual: false,

  async status(run): Promise<LoginState> {
    const result = await run('codex', ['login', 'status'], { timeoutMs: 20_000 });
    const text = `${result.stdout}\n${result.stderr}`;
    if (result.code === 0 && /logged in using/i.test(text)) {
      const method = /logged in using chatgpt/i.test(text) ? 'subscription' : /logged in using an api key/i.test(text) ? 'api-key' : null;
      return { signedIn: true, method, expiresAt: null, detail: '' };
    }
    if (/not logged in/i.test(text)) return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
    return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
  },

  invocation(prompt, sessionId, _cwd, opts = {}) {
    // The fixed config's profile `board` instead of the switch that bypasses
    // approvals and the sandbox (docker/codex/config.toml); `codex exec` asks for no approval.
    const options = ['--json', '--skip-git-repo-check'];
    // A local model of its own providers by its name, `ollama/<model>`
    // or `lmstudio/<model>` (the hub and the runner take a "/" for Codex only there).
    const resolved = resolveCodexModelAndOss(opts.model ?? null);
    if (resolved.ossProvider) options.push('--oss', '--local-provider', resolved.ossProvider);
    if (resolved.model) options.push('--model', resolved.model);
    // A TOML string, so that the value is never read as anything else; levels are plain words.
    if (opts.effort) options.push('-c', `model_reasoning_effort="${opts.effort}"`);
    // The internet level as the config key `web_search` (disabled, cached, indexed, live;
    // codex-rs protocol/src/config_types.rs, WebSearchMode). `off` is disabled, `search` cached (the
    // vendor's index, no live fetch), `open` live; with the profile `board` the mode asked for is
    // kept. A builder run has the internet by design: live.
    const mode = opts.mode === 'assistant' ? ({ off: 'disabled', search: 'cached', sites: 'cached', open: 'live' } as const)[opts.internet?.level ?? 'off'] : 'live';
    options.push('-c', `web_search="${mode}"`);
    // A check's runs leave the repo's AGENTS.md out (codex-rs core/src/agents_md.rs).
    if (opts.check) options.push('-c', 'project_doc_max_bytes=0');
    const args = sessionId ? ['exec', 'resume', ...options, sessionId, '-'] : ['exec', ...options, '-'];
    return { command: 'codex', args, stdin: prompt };
  },

  parser: (cwd) => new CodexParser(cwd),
};

type CodexOssProvider = 'ollama' | 'lmstudio';

/**
 * A Codex model choice against `--oss --local-provider`:
 * - `ollama/<model>` gives `{ ossProvider: 'ollama', model: '<model>' }`
 * - `lmstudio/<model>` gives `{ ossProvider: 'lmstudio', model: '<model>' }`
 * - any other name is passed as it is, without `--oss`.
 * Nothing in the runner's environment switches `--oss` on: a variable that did would make the
 * agent look signed in without any login.
 */
export function resolveCodexModelAndOss(rawModel: string | null): { ossProvider: CodexOssProvider | null; model: string | null } {
  if (rawModel) {
    const match = /^(ollama|lmstudio)\/(.+)$/.exec(rawModel);
    if (match) return { ossProvider: match[1] as CodexOssProvider, model: match[2]! };
  }
  return { ossProvider: null, model: rawModel };
}
