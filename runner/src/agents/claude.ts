// Claude Code (`claude`).
//
// Confirmed against Claude Code 2.1.326 in the board-workspace image (`--help` of claude, claude
// auth, auth login/status/logout; `claude auth status --json` run while signed out) and
// code.claude.com/docs/en/cli-reference and /authentication:
//
// - Status: `claude auth status --json`, "Exits with code 0 if logged in, 1 if not"; `authMethod`
//   is one of none, claude.ai, oauth_token, api_key, api_key_helper, third_party; `loginExpiresAt`
//   from 2.1.318. No model usage.
// - Sign-in: `claude auth login --claudeai` ("Use Claude subscription (default)"). The docs: "If your
//   browser shows a login code instead of redirecting back after you sign in, paste it into the
//   terminal at the `Paste code here if prompted` prompt. When login completes, the terminal shows
//   `Login successful` and prompts you to press `Enter` to continue." The link's host comes from the
//   binary's own constants: CLAUDE_AI_AUTHORIZE_URL https://claude.com/cai/oauth/authorize,
//   CONSOLE_AUTHORIZE_URL https://platform.claude.com/oauth/authorize. The paste field is masked
//   with "*" by the CLI, so the code is not echoed.
// - Sign-out: `claude auth logout` ("Log out from your Anthropic account", --help of 2.1.326). What it
//   removes (code.claude.com/docs/en/authentication): on Linux the login is
//   ~/.claude/.credentials.json (mode 0600, or under CLAUDE_CONFIG_DIR), which "Claude Code manages
//   through /login and /logout"; /docs/en/troubleshoot-install says logging out removes all stored
//   credentials. Not documented: whether the subscription token is revoked at Anthropic (only the
//   keyless Console sign-in is said to be revoked). A key in the environment (ANTHROPIC_API_KEY,
//   CLAUDE_CODE_OAUTH_TOKEN) stays; `auth status` then still says logged in, which the runner checks
//   after every sign-out. Never run here against a real login.
// - Runs: `-p --output-format stream-json --verbose --include-partial-messages --permission-mode
//   bypassPermissions --permission-prompts none [--resume <id>]`, prompt on stdin. All in --help and
//   the CLI reference; the stream format was seen in recorded real runs of 2.1.327.
//
// - Assistant runs: `--disallowedTools` with one `Edit(//<absolute path>)` deny rule per
//   protected file and `Edit(//<absolute folder>/**)` per protected folder. Confirmed in `--help` of
//   2.1.326 ("--disallowedTools <tools...> Comma or space-separated list of tool names to deny (e.g.
//   "Bash(git *) Edit")") and code.claude.com/docs/en/permissions and /permission-modes:
//   "Edit rules apply to all built-in tools that edit files"; "//path: Absolute path
//   from filesystem root"; deny is checked before allow; "Deny rules block in every mode, including
//   bypassPermissions"; output redirects and recognised file commands in Bash (sed, tee) are
//   checked against Edit deny rules, while a script that opens files itself is not, which is what
//   the runner's check after the run is for. Path rules, not a bare `Edit`, so that the assistant
//   can still keep its notes in memory/ with the file tools.
//
// - Model and thinking level, confirmed against `claude --help` of 2.1.326 in the
//   board-workspace image and code.claude.com/docs/en/cli-reference and /model-config:
//   `--model <model>`, "Model for the current session. Use an alias for the latest
//   model (e.g. 'fable', 'opus', or 'sonnet') or a model's full name"; the docs' alias table lists
//   `opus`, `sonnet`, `haiku` and `fable` (also `best`, `opusplan`, `default`, and `sonnet[1m]`,
//   `opus[1m]`, which the model-name pattern allows too). `--effort <level>`, "Effort level
//   for the current session (low, medium, high, xhigh, max)"; the docs add `ultracode`, which is a
//   workflow toggle at `xhigh` rather than a level, and say: "If you set a level the active model
//   does not support, Claude Code falls back to the highest supported level at or below the one
//   you set." Both are passed on every run, a resumed one too (a resumed session otherwise keeps
//   its saved model).
// - The model that answered: `message.model` of the main thread's assistant messages (the Agent
//   SDK's SDKAssistantMessage carries the API's BetaMessage), else `model` of the `system` `init`
//   message (SDKSystemMessage, "model: string"). The synthetic error message says `<synthetic>`.
//
// - Its commands, its file tools and its web tools apart from its login. Read in the
//   docs (code.claude.com/docs/en: settings, settings-reference, permissions, permission-modes,
//   env-vars, managed-settings, managed-mcp, mcp, memory, cli-reference, headless, tools-reference,
//   agent-sdk/claude-code-features) and in the program of 2.1.326 (its bundled
//   JavaScript, and `--help` in the image):
//   - The shell: the first of CLAUDE_CODE_SHELL and SHELL that contains "bash" or "zsh" and passes an
//     execute check (access X_OK; only a relative path is asked for `--version`, within 1 s), else
//     `bash`/`zsh` from PATH and in /bin, /usr/bin, /usr/local/bin, /opt/homebrew/bin; none: "No
//     suitable shell found". The runner sets both to board-sh's bash and puts its folder first on
//     PATH (chat.ts); the image's managed settings set CLAUDE_CODE_SHELL too. The shell is called
//     `<shell> -c [-l] '<line>'` for every command, the snapshot (`-c -l <script>`, which fails as
//     work or quiet: they cannot write ~/.claude, so every command runs as a login shell) and the
//     environment probe (`-c env`); a background command's output goes to a descriptor it opened.
//     The line needs __CLAUDE_CC_BUN_OPTIONS in the environment (else exit 126) and writes the
//     working folder to $TMPDIR/claude-<id>-cwd, which is why each kind's TMPDIR is shared.
//   - `--setting-sources user`: no project or local settings (hooks, env, apiKeyHelper, permission
//     rules) and no project `.mcp.json` (its servers load only with the project source; seen in the
//     program). The same switch keeps the repo's CLAUDE.md out (docs: memory, agent-sdk features;
//     program), so the runner passes AGENTS.md with `--append-system-prompt` (`passesManual`).
//   - Not `--strict-mcp-config`: in 2.1.326 it also stops the connectors of
//     the claude.ai account from loading in `-p` runs (the program's headlessSyncsClaudeAiConnectors
//     is false under it), and the users rely on those. In its place the image's managed-mcp.json with
//     no servers stops every MCP server but those connectors, which managed-settings.json lets
//     through with allowAllClaudeAiMcps (docs: managed-mcp; program).
//   - Assistant and routine runs: `--disallowedTools` with the bare names of the tools that reach a
//     host of the agent's choosing from the CLI's own process, or hand work to something that does
//     (NETWORK_TOOLS). A bare name removes the tool (docs: permissions, "Match all uses of a tool").
//   - Rules for its file tools in /etc/claude-code/managed-settings.json (docker/claude-code/):
//     `Read(//home/**)`, `Read(//root/**)`, `Read(//proc/**)` and the same as Edit rules (for
//     NotebookEdit, which a Read rule does not stop). The whole of every home, Claude Code's own
//     included, not a list of the names in it: a name a later version starts to use is covered from
//     the start. Deny rules hold in bypassPermissions, a deny on a symlink's target denies the link,
//     a Read deny also stops Edit and Write (docs: permissions). What Claude Code loads from its home
//     by itself (settings, CLAUDE.md, the descriptions and bodies of skills, its sessions) it reads in
//     the program, not through these tools (program). What the agent itself then cannot open: a
//     skill's other files, and a tool output too large for the conversation, which the program saves
//     to ~/.claude/projects/<project>/<session>/tool-results/ for the Read tool (Bash past 30,000
//     characters, or bashOutputMaxChars; an MCP result past 50,000 characters), the transcript the
//     summary after a compaction points to, and a subagent's memory folder (program; docs: mcp,
//     tools-reference, settings-reference). Per run, the other kind's temporary folder is denied
//     with `--disallowedTools Read(//<folder>/**)`.
//   - The hub's own MCP endpoint, where the server has apps with access (MCP=on): a person who
//     added the board as a connector to the same claude.ai account would otherwise hand every run
//     the board with the person's assistant's rights, past the run's token. When the trigger names
//     the endpoint (`ownMcp`), every run but one of "Check" gets `--settings
//     '{"deniedMcpServers":[{"serverUrl":"<scheme>://<host>:*/*"}]}'`, any port and path of that
//     host, directly after `--setting-sources user` (`--disallowedTools` further on takes every
//     argument up to the next flag). The docs (managed-mcp, settings-reference): the deny list
//     also applies to claude.ai connectors and matches a `serverUrl` entry against the server's
//     URL, with `*` wildcards; `serverName` is a name and no security control, which is why it is
//     not used here (nor
//     `--disallowedTools mcp__<name>`, which depends on that same name). Not tried with a signed-in
//     run with such a connector. What holds either way is the hub's rule: while runs of the account
//     are going, a call through an app is held to the rights of each of those runs, and messaging
//     the assistant is refused (crates/apps, heldByRuns).
//   - Not confirmed by a signed-in run; that is what "Check" (check.ts) is for.
//
// Not tried for real here: the sign-in in a pseudo-terminal, and a run in this image.

import { detailOf, say } from '../said.ts';
import { classifyText, failureFromExit, kindFromStatus, reportedModel, truncate, activityEvent, describeTool, type Json, obj, str } from './common.ts';
import type { Adapter, ErrorKind, LoginState, ManualFile, ParsedEvent, ParsedResult, ProcessEnd, RunParser, ToolUse } from './types.ts';
import { manualFileOf } from './types.ts';

const LABEL = 'Claude';

/**
 * The tools of an assistant or routine run that are removed, because they reach a host
 * of the agent's choosing from the CLI's own process (WebFetch, WebSearch, Monitor's WebSocket), or
 * hand work to something that does (RemoteTrigger makes a cloud routine with the internet,
 * SendMessage writes to another session such as a builder run, ShareOnboardingGuide uploads a file
 * for a share link). The connectors of the claude.ai account (mcp__*) are not touched.
 */
export const NETWORK_TOOLS = ['WebFetch', 'WebSearch', 'Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide'] as const;

/**
 * The tools an assistant or routine run lacks at each internet level. The four that
 * are no web tools of the level table (Monitor's WebSocket, a cloud routine, another session, a
 * share link) stay removed at every level; WebSearch (Anthropic's search backend, titles and URLs
 * back) comes at `search`, WebFetch (pages, fetched by the CLI's own process) at `sites`, where
 * the image's managed PreToolUse hook (runner/exec/board-webfetch) refuses every host not on the
 * list, and at `open` without a limit.
 */
export function removedTools(level: 'off' | 'search' | 'sites' | 'open'): string[] {
  const always = ['Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide'];
  if (level === 'open' || level === 'sites') return always;
  if (level === 'search') return ['WebFetch', ...always];
  return ['WebFetch', 'WebSearch', ...always];
}

/** `/workspace/widgets/` -> `Edit(//workspace/widgets/**)`; `/workspace/board.json` -> `Edit(//workspace/board.json)`. */
function denyRule(absolute: string): string {
  const folder = absolute.endsWith('/');
  const bare = absolute.replace(/\/+$/, '');
  return `Edit(/${bare}${folder ? '/**' : ''})`;
}

/** In front of the manual in the system prompt, since `--setting-sources user` keeps CLAUDE.md (`@AGENTS.md`) out. */
export const manualHeading = (file: ManualFile): string =>
  file === 'ASSISTANT.md'
    ? "The workspace's manual, ASSISTANT.md (in full, so there is no need to open it):" // said-ignore: for the agent
    : "The workspace's manual, AGENTS.md (CLAUDE.md imports it):"; // said-ignore: for the agent

/** `/tmp/board/assistant` -> `Read(//tmp/board/assistant/**)`: the folder and everything in it. */
function readDenyRule(folder: string): string {
  return `Read(/${folder.replace(/\/+$/, '')}/**)`;
}

/**
 * The `deniedMcpServers` URL patterns for the hub's own MCP endpoints: scheme and host name, then
 * `:*` for any port and `/*` for any path (https://board.example.org/api/mcp becomes the pattern
 * for https://board.example.org on every port and path). Anything but an http(s) URL is left out;
 * duplicates once.
 */
function mcpDenyPatterns(urls: readonly string[]): string[] {
  const patterns = new Set<string>();
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    patterns.add(`${url.protocol}//${url.hostname}:*/*`);
  }
  return [...patterns];
}

/** Claude Code's file tools, whose refusal text "Check" reads. */
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** Claude Code's refusal of a shell command, before it runs (2.1.326, seen in a signed-in check). */
const COMMAND_REFUSAL = /^Permission to use Bash with command [\s\S]* has been denied|was blocked by a deny rule/;

/** The text of a tool result: a string, or the text blocks of a list. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join(' ');
  return '';
}

/** SDK error codes on a synthetic assistant message, and API error types, mapped to error kinds. */
const CODE_KIND: Record<string, 'auth' | 'rate_limit'> = {
  authentication_failed: 'auth', oauth_org_not_allowed: 'auth', account_on_hold: 'auth', cloud_credential_error: 'auth',
  rate_limit: 'rate_limit', overloaded: 'rate_limit', billing_error: 'rate_limit',
  authentication_error: 'auth', permission_error: 'auth', rate_limit_error: 'rate_limit', overloaded_error: 'rate_limit',
};


function resetTime(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value * (value < 1e12 ? 1000 : 1)).toISOString();
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

class ClaudeParser implements RunParser {
  sessionId: string | null = null;
  finished = false;
  producedOutput = false;
  private readonly cwd: string;
  private initModel: string | null = null;
  private answerModel: string | null = null;
  private result_: Json | null = null;
  private apiError = '';
  private apiErrorStatus: unknown = null;
  private apiErrorText = '';
  private retryError = '';
  private retryStatus: unknown = null;
  private rejectedReset: string | null = null;
  private lastText = '';
  private said = '';
  private messageId = '';
  /** Messages whose text already arrived as deltas. */
  private readonly streamed = new Set<string>();
  private lastBlock = '';
  /** The main thread's tool calls by id, and whether each one's result was an error. */
  private readonly calls = new Map<string, ToolUse>();

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  get model(): string | null {
    return this.answerModel ?? this.initModel;
  }

  get tools(): readonly ToolUse[] {
    return [...this.calls.values()];
  }

  private text(block: string, text: string): ParsedEvent[] {
    if (!text) return [];
    const sep = this.said && block !== this.lastBlock && !this.said.endsWith('\n\n') ? '\n\n' : '';
    this.lastBlock = block;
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
    switch (event.type) {
      case 'system':
        if (event.subtype === 'init' && str(event.session_id)) this.sessionId = str(event.session_id);
        if (event.subtype === 'init') this.initModel = reportedModel(event.model) ?? this.initModel;
        if (event.subtype === 'api_retry') {
          this.retryError = str(event.error);
          this.retryStatus = event.error_status;
        }
        return [];
      case 'stream_event': {
        if (event.parent_tool_use_id) return [];
        const e = obj(event.event);
        if (e.type === 'message_start') this.messageId = str(obj(e.message).id);
        if (e.type === 'content_block_delta' && obj(e.delta).type === 'text_delta') {
          this.streamed.add(this.messageId);
          return this.text(`${this.messageId}:${String(e.index ?? 0)}`, str(obj(e.delta).text));
        }
        return [];
      }
      case 'assistant': {
        if (event.parent_tool_use_id) return []; // a sub-agent; the main thread reports its Task call
        const message = obj(event.message);
        const content = Array.isArray(message.content) ? message.content : [];
        if (event.error) {
          // A synthetic message that carries an API error, not the agent's words.
          this.apiError = str(event.error);
          this.apiErrorStatus = event.api_error_status;
          this.apiErrorText = content.map((b) => str(obj(b).text)).join('\n').trim();
          return [];
        }
        const id = str(message.id);
        this.answerModel = reportedModel(message.model) ?? this.answerModel;
        const out: ParsedEvent[] = [];
        content.forEach((raw, i) => {
          const block = obj(raw);
          if (block.type === 'text') {
            const text = str(block.text);
            if (text.trim()) this.lastText = text;
            if (!this.streamed.has(id)) out.push(...this.text(`${id}:${i}`, text));
          } else if (block.type === 'tool_use' || block.type === 'server_tool_use') {
            this.producedOutput = true;
            if (str(block.id) && this.calls.size < 500) this.calls.set(str(block.id), { name: str(block.name), input: obj(block.input), error: null });
            out.push(activityEvent(describeTool(str(block.name) || 'a tool', obj(block.input), this.cwd)));
          }
        });
        return out;
      }
      case 'user': {
        // A tool's result: only whether it was an error is kept, never what it returned.
        if (event.parent_tool_use_id) return [];
        const content = obj(event.message).content;
        for (const raw of Array.isArray(content) ? content : []) {
          const block = obj(raw);
          const call = block.type === 'tool_result' ? this.calls.get(str(block.tool_use_id)) : undefined;
          if (call) {
            call.error = block.is_error === true;
            // Only a file tool's refusal, or the CLI's own refusal of a shell command, is kept; never
            // a command's output.
            const text = call.error ? resultText(block.content) : '';
            if (call.error && (FILE_TOOLS.has(call.name) || (call.name === 'Bash' && COMMAND_REFUSAL.test(text)))) call.message = text.slice(0, 1000);
          }
        }
        return [];
      }
      case 'rate_limit_event': {
        const info = obj(event.rate_limit_info);
        if (info.status === 'rejected') this.rejectedReset = resetTime(info.resetsAt) ?? this.rejectedReset ?? '';
        return [];
      }
      case 'result':
        this.result_ = event;
        this.finished = true;
        if (str(event.session_id)) this.sessionId = str(event.session_id);
        return [];
      default:
        return [];
    }
  }

  result(end: ProcessEnd): ParsedResult {
    const res = this.result_;
    if (!res) return failureFromExit(LABEL, end, this.said);
    const failed = Boolean(res.is_error) || res.subtype !== 'success';
    const resultText = str(res.result).trim();
    if (!failed) return { ok: true, text: resultText || this.lastText, error: null };
    const errors = Array.isArray(res.errors) ? res.errors.map(String) : [];
    const kind: ErrorKind =
      CODE_KIND[this.apiError] ??
      kindFromStatus(res.api_error_status) ??
      kindFromStatus(this.apiErrorStatus) ??
      CODE_KIND[str(res.api_error_type)] ??
      classifyText(resultText, ...errors, this.apiErrorText) ??
      (this.rejectedReset !== null ? 'rate_limit' : null) ??
      (res.terminal_reason === 'api_error' ? (CODE_KIND[this.retryError] ?? kindFromStatus(this.retryStatus)) : null) ??
      'crash';
    let message = [resultText || this.apiErrorText, ...errors].filter(Boolean).join(' ') || `${LABEL} reported an error`;
    if (kind === 'rate_limit' && this.rejectedReset) message += ` (resets at ${this.rejectedReset})`;
    return { ok: false, text: this.said, error: { kind, message: truncate(message, 500) } };
  }
}

export const claude: Adapter = {
  name: 'claude',
  label: LABEL,
  binary: 'claude',
  signIn: {
    kind: 'paste-code',
    command: 'claude',
    args: ['auth', 'login', '--claudeai'],
    hosts: ['claude.com', 'claude.ai', 'platform.claude.com'],
    isLink: (url) => url.pathname.endsWith('/oauth/authorize'),
    wantsCode: (screen) => /paste code here/i.test(screen),
    succeeded: (screen) => /login successful/i.test(screen),
    continueInput: '\r',
  },
  signOut: { command: 'claude', args: ['auth', 'logout'] },

  async status(run): Promise<LoginState> {
    const result = await run('claude', ['auth', 'status', '--json'], { timeoutMs: 20_000 });
    let data: Json | null = null;
    try {
      data = obj(JSON.parse(result.stdout));
    } catch {
      data = null;
    }
    if (!data || typeof data.loggedIn !== 'boolean') {
      return { signedIn: null, method: null, expiresAt: null, ...detailOf(say('agent.unreadable', { agent: LABEL })) };
    }
    const authMethod = str(data.authMethod);
    const method = authMethod === 'claude.ai' || authMethod === 'oauth_token' ? 'subscription' : authMethod === 'api_key' || authMethod === 'api_key_helper' ? 'api-key' : null;
    const expires = typeof data.loginExpiresAt === 'string' && !Number.isNaN(Date.parse(data.loginExpiresAt)) ? new Date(data.loginExpiresAt).toISOString() : null;
    if (!data.loggedIn) return { signedIn: false, method: null, expiresAt: null, ...detailOf(say('agent.not_signed_in')) };
    let detail = authMethod === 'oauth_token' ? detailOf(say('agent.long_lived_token')) : { detail: '' };
    if (expires && Date.parse(expires) <= Date.now()) detail = detailOf(say('agent.login_may_have_ended'));
    return { signedIn: true, method, expiresAt: expires, ...detail };
  },

  fileGuard: 'deny rules (--disallowedTools Edit(...)) for widget code, layout, theme and tooling',
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  separation: { commands: 'built', tools: 'built', network: 'built' },
  separationRev: 1,
  homeHelper: null,
  bridged: false,
  checkFileTools: 'read',
  checkWeb: 'page-tool',
  loginFile: '.claude/.credentials.json',
  internetLevels: ['off', 'search', 'sites', 'open'],
  passesManual: true,

  invocation(prompt, sessionId, _cwd, opts = {}) {
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-mode', 'bypassPermissions', '--permission-prompts', 'none',
      // Nothing from the repo's .claude/ or .mcp.json, which work can write.
      '--setting-sources', 'user',
    ];
    // Directly after `--setting-sources`: `--disallowedTools` further on takes every argument up to the next flag.
    const deniedMcp = mcpDenyPatterns(opts.denyMcpUrls ?? []);
    if (deniedMcp.length) args.push('--settings', JSON.stringify({ deniedMcpServers: deniedMcp.map((serverUrl) => ({ serverUrl })) }));
    if (opts.instructions) args.push('--append-system-prompt', `${manualHeading(manualFileOf(opts))}\n\n${opts.instructions}`);
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--effort', opts.effort);
    const deny = [
      ...(opts.protect ?? []).map(denyRule),
      ...(opts.denyRead ?? []).map(readDenyRule),
      ...(opts.mode === 'assistant' ? removedTools(opts.internet?.level ?? 'off') : []),
    ];
    if (deny.length) args.push('--disallowedTools', ...deny);
    if (sessionId) args.push('--resume', sessionId);
    // Its auto memory would be one more place where one kind of run leaves text for the
    // other; the assistant keeps its notes in memory/ (ASSISTANT.md).
    return { command: 'claude', args, stdin: prompt, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } };
  },

  parser: (cwd) => new ClaudeParser(cwd),
};
