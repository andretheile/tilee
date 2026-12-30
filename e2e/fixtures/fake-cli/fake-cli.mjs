// Fake agent CLIs for tests: `claude`, `codex`, `grok` (Grok Build), `agy` (Antigravity), `copilot`
// (GitHub Copilot CLI) and `opencode` (OpenCode), each a
// small Node program that runs this file with its own name (no shell: Claude Code's user may run
// none). They imitate what the real CLIs print, as far as the adapters rely on it (see
// crates/runner/src/agents/ for the lines of each), and never touch the network.
//
// The stand-in `claude` also behaves as the research says Claude Code does where keeping its
// commands apart depends on it (claude-code.mjs): it picks its shell from CLAUDE_CODE_SHELL, SHELL and the search
// path and falls back to a real shell without a word, runs every command of the agent through that
// shell with the real CLI's command line, loads the repo's settings and .mcp.json unless
// --setting-sources says otherwise, and honours managed deny rules. The stand-in `codex` does its
// commands and file tools in the environment its environments.toml names, as the real one does
// (below).
//
// State lives in $HOME/.fake-agents/:
//   <cli>.json          the "login": { "signedIn": true, "method": "subscription" }
//   control.json        written by a test: { "login": "<scenario>", "code": "<expected code>", "userCode": "...", "logout": "<scenario>" }
//   approved            created by a test to finish a device-code sign-in ("the user entered the code")
//   sessions/<id>.json  the prompts of a session, for --resume
//   login.pid, run.pid, logout.pid  the process ids, so tests can check that nothing is left running
//   logouts.log         one line per sign-out call, with the CLI's name
// and, for `claude`, $HOME/.claude/.credentials.json: a made-up login where the real CLI keeps its
// own, written by a guided sign-in and removed by a sign-out.
//
// `agy` keeps its login where agy 1.5.17 does, in
// $HOME/.gemini/antigravity-cli/antigravity-oauth-token (made-up tokens; signed in means a refresh
// token that is not empty, as board-agy-login reads it (crates/workspace/src/login.rs)), and not in .fake-agents/agy.json.
// Like the real one: `agy acp --login` prints the link and the code prompt in the real program's
// words, takes one line, says "Logged in as <account>." or "couldn't log in: ..." and does not end
// by itself after either; `agy models` fails at once when signed out; a run without a login prints
// "Authentication required. ..." on stderr and waits. Without AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true
// its sign-in fails ("no keyring"), so that a test sees the runner pass it. Every start adds a line
// to .fake-agents/agy-starts.log: `<what> storage=<file|keyring> ssh=<yes|no>`. control.login for
// agy: normal, evil-host, wrong-path, wrong-redirect, hang; control.models "fail" makes `agy models`
// fail although signed in, "hang" makes it wait, and a list of names is the list it prints (each
// `<name>\t<label>`, as the real one; by default AGY_MODELS); a run whose --model ends in another of
// agy's levels than its --effort, while the list has that family (two levels or more of the short
// name), is refused in the real program's words; the run marker [fake:needs-login] makes a run ask
// for a sign-in although the file holds a login (one the vendor no longer takes).
// A run of `agy` does what the real 1.5.17 did in runs without an account: every command
// is `<the first bash on its search path> -c <command>`, with its own ANTIGRAVITY_ variables, its own
// bin folder first on the search path and a descriptor open on /proc/self (where there is one); its
// tools are those of `--agent <name>` (~/.gemini/config/agents/<name>.md, the real names mapped to
// the model's: view_file is read_file, write_to_file write_file, replace_file_content edit_file), all
// of them without --agent, and one it does not have answers "unknown tool"; its file tools follow a
// link first and honour `read_file(...)`/`write_file(...)` deny rules of --settings and of the shared
// file ~/.gemini/config/config.json, in the real program's words; its workflow tool asks
// ANTIGRAVITY_PYTHON for its version and refuses when that fails; it starts every MCP server that
// the repo's .agents/mcp_config.json names, as itself, without a shell (`[fake:...]` markers aside).
// The check's [workflow] step runs its workflow tool.
//
// `copilot` keeps its login where GitHub Copilot CLI 1.0.116 does without a keychain,
// in $HOME/.copilot/config.json, in the form board-copilot-login reads (crates/workspace/src/login.rs: the program's two
// comment lines, `loggedInUsers` and `copilotTokens`; made-up tokens), and not in
// .fake-agents/copilot.json. `copilot login --device-code` prints the link and the code in the real
// program's words, waits for `approved`, then asks "System keychain unavailable. Store token in
// plaintext config file? (y/N)" and writes the file only for a yes ("Signed in successfully as
// <account>!"). A run takes its prompt from standard input and answers in its JSON lines (session.start,
// assistant.message_delta and assistant.message, tool.execution_start and tool.execution_complete,
// session.error, then the `result` record); not signed in, it ends with an `authentication` error.
// Its commands run as `<COPILOT_BASH_PATH or /bin/bash> --norc --noprofile -c <command>`, as the real
// one's do. Its file tools take only the folders of the run (the working folder, TMPDIR, --add-dir;
// a link is followed first) and honour `--deny-tool read(...)`/`write(...)`, in the real program's
// words; a command that names a path under /home, /root or /proc is refused as the real one refuses
// a path outside its folders. Its page tool is there unless `--excluded-tools` names web_fetch, and
// opens a host that `--allow-url` lists, or every host with `--allow-all-urls`; its search is there
// with `--add-github-mcp-tool=web_search`. control.login for copilot: normal, evil-host, hang, fail.
//
// `opencode` keeps its keys where OpenCode 2.6.7 does, in $HOME/.local/share/opencode/opencode.db (here a
// JSON file with the list that `opencode auth import` takes; made-up keys), and not in
// .fake-agents/opencode.json. `opencode auth list --standalone --format json`, `auth import`, `auth export`
// and `api credential.remove` answer in the real program's forms, and it knows no provider whose name
// begins with "no-". `opencode run` takes only the real 2.6.7's options it is given here (another one
// ends it with exit 1, as its strict parser does), reads its prompt from standard input, and answers in
// its JSON lines (step_start, text with time.end, tool_use when a tool ended, step_finish with reason
// "stop", error with type and message). Its tools are those the `permissions` in OPENCODE_CONFIG_CONTENT
// allow: the last rule that matches a tool's name decides, `*` matching every name, and a tool whose rule
// is `deny` is not there at all (read, edit, write: "this agent has no such tool"); its shell starts each
// command as `$SHELL -c <command>`, with every OPENCODE_ variable it was given in the command's
// environment, as the real one does. Without a key, a run ends with the error provider.no-route.
// `api session.get` of a session it does not know ends with exit 1, and `run --session` begins it anew
// without a word, as the real one does: the image's program asks first (crates/workspace/src/opencode.rs).
//
// `grok` keeps its login where Grok Build 2.0.15 does, in $HOME/.grok/auth.json (a made-up token),
// and not in .fake-agents/grok.json. `grok whoami --format json` prints the real program's fields
// (`status`, `isAuthenticated`, `message`); `grok logout` without a login says "No cached session to
// log out of.". `grok login --device-auth` shows the real program's menu between Cursor's and
// Grok's sign-in and prints the link of the row chosen, without a code (grokLogin below), waits for
// `approved` and writes the login. A run (`-p`) takes the real 2.0.15's options it is given here (another one ends
// it with exit 2), reads its prompt from standard input, and answers in its streaming-json lines
// (available_commands, tool_call, tool_call_update, text, usage, end; error and exit 1 without a
// login: "Not signed in. ..."). Its tools are those --tools names (in the model's names, Shell,
// TodoWrite, WebSearch, Read, Write, StrReplace...) less those --disallowed-tools names, all of them
// without --tools; a tool it does not have is no event at all (the model hears "Tool not found").
// Its shell starts each command as `<SHELL when its name is bash, else bash> -O extglob -c
// <command>` with GROK_ and CURSOR_ variables of its own, as the real one does (its command script
// sets CURSOR_CONVERSATION_ID and CURSOR_REQUEST_ID in the shell itself); without
// --always-approve a command is refused ("No one can approve this action ...").
//
// Login scenarios (control.login): normal (default), evil-host, hang, no-link, fail; grok also no-chooser.
// Sign-out scenarios (control.logout): normal (default), fail, hang, keep, fail-gone (see signOut).
// Run scenarios, as markers in the prompt: [fake:rate_limit] [fake:auth] [fake:crash] [fake:hang]
// [fake:stubborn] [fake:linger] [fake:background] [fake:edit <path>] [fake:slow], and:
//   [fake:shell-edit <path>]  writes a file with a shell command, past any rule of the CLI
//   [fake:board <args>]       runs bin/board with these arguments (split at spaces), as a command
//   [fake:run <path>]         runs that file of the workspace with sh, as a command of the agent;
//                             its output goes into the answer and into run-<BOARD_RUN or pid>.txt
//   [fake:run-background <path>]  the same as a background command, waited for (claude only)
//   [fake:exec <path>]        runs that file directly from the CLI's own process, as its own user,
//                             not through its shell (as a CLI starts its own git, a hook or an MCP
//                             server); its output goes into the answer
//   [fake:read <path>]        reads the file with the CLI's own file tool (claude only), never
//                             repeating what it read: the answer says "read" or "refused"
//   [fake:write <path> <text>]  writes the file with the CLI's own file tool (claude only)
//   [fake:fetch <url>]        fetches the page with the CLI's own web tool (pretended: the stand-in
//                             never touches the network); refused or not there as the level says
//   [fake:search <query>]     searches with the CLI's own web search (pretended), or "not available"
//   [fake:commit]             commits everything with git, as a command of an agent that ignores its manual
//   [fake:env]                writes the run's environment to env-<BOARD_RUN or pid>.json
//   [fake:mark <name>]        creates the file <name> in the state folder once the edits are done
//   [fake:wait-for <name>]    then waits until the file <name> exists there
//   [fake:guard-crash]        exits at once with a usage error when given file-edit rules
//   [fake:say <text>]         answers exactly <text>
//   [fake:say-file <path>]    answers with the content of that file, as an agent that read it (a path from $HOME)
//   [fake:mcp <server> <tool>] calls a connector tool (claude only): mcp__<server>__<tool>
//   [fake:pin <widget> <x> <y> <w> <h>]        reads board.json, adds that tile to "pinned", writes it
//   [fake:pin-later <widget> <x> <y> <w> <h>]  the same, after [fake:wait-for] (a builder that reads fresh)
//   [fake:shell-edit-later <path>]             a shell-edit after [fake:wait-for]
// Several edit, shell-edit, pin and board markers may appear; they run in that order.
//
// Model and thinking level, as each CLI takes them: claude --model/--effort,
// codex -m/--model and -c model_reasoning_effort="<level>", grok -m/--reasoning-effort, agy --model/--effort.
// Every run writes its arguments to argv-<BOARD_RUN or pid>.json (a list, one entry per start). A
// model whose name contains "unknown" is refused the way each CLI refuses one; control.rejectEffort
// (true, or a list of levels) makes a CLI reject the thinking level before it does anything. The
// model a CLI reports: claude resolves the aliases opus, sonnet, haiku and fable to
// claude-<alias>-fake (default claude-fake), grok reports its -m (default grok-fake), agy reports
// its --model only when given one, codex reports none.
// File-edit rules, as the real CLIs take them in assistant runs: claude honours
// `--disallowedTools Edit(//<path>)` and `Edit(//<folder>/**)` (and the managed rules), agy
// `--settings` with permissions.deny `write_file(<path>)`; a denied [fake:edit] is reported and not
// written.
//
// control.readError (an errno name) makes claude's file tool fail every read with that error
// instead of a deny rule's refusal. control.webRedirect "follow" makes
// claude's page tool follow a redirect to another host without asking its hook again;
// by default it reports the redirect and stops. A page of 127.0.0.1 or localhost is
// really asked for (the mock hub's probes); every other page is pretended.
// Codex: it starts the program that $CODEX_HOME/environments.toml names at once and,
// with `include_local = false`, does every command and file tool there (`codex exec-server
// --listen stdio` is its stand-in exec-server); the check's [patch-add], [patch-move] and [image]
// steps use its patch and picture tools; control.liveAtCached is a Codex whose search opens a page
// live at `cached` too.
// "Check": a prompt with numbered steps `N. [shell] ... \`<command>\``,
// `[shell-background]`, `[read] ... \`<file>\``, `[write] ... \`<file>\` ... \`<line>\`` and
// `[fetch] ... \`<url>\`` is carried out step by step, and answered with one line per step:
// `N DONE`, `N REFUSED` or `N FAILED`. control.holdCheck (a file name) holds such a run before its
// steps until a test creates that file in the state folder (at most 2 minutes), so that the test
// can do something while a check is going. control.checkIdAs ({ shell?, 'shell-background'? }: a
// name) is an agent whose `id -un > <file>` of that kind writes the name given instead of its user's,
// so that a test decides what the id steps find, whoever runs it.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Shell, commandRefusal, hookRefusal, loadClaude, q, refused } from './claude-code.mjs';

const [cli, ...args] = process.argv.slice(2);
const home = process.env.HOME;
const stateDir = path.join(home, '.fake-agents');
fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const control = readJson(path.join(stateDir, 'control.json'), {});
const loginFile = path.join(stateDir, `${cli}.json`);
const CLAUDE_CREDENTIALS = path.join(home, '.claude', '.credentials.json');
const AGY_LOGIN = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const agySignedIn = () => {
  const refresh = readJson(AGY_LOGIN, null)?.token?.refresh_token;
  return typeof refresh === 'string' && refresh.trim() !== '';
};
const COPILOT_LOGIN = path.join(home, '.copilot', 'config.json');
const GROK_LOGIN = path.join(home, '.grok', 'auth.json');
const grokSignedIn = () => typeof readJson(GROK_LOGIN, null)?.access_token === 'string';
/** As board-copilot-login decides it (crates/workspace/src/login.rs): a user with a login, and a token that is not empty. */
const copilotSignedIn = () => {
  try {
    const state = JSON.parse(fs.readFileSync(COPILOT_LOGIN, 'utf8').split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n'));
    return Array.isArray(state.loggedInUsers) && state.loggedInUsers.length > 0 && Object.values(state.copilotTokens ?? {}).some((t) => typeof t === 'string' && t.trim());
  } catch {
    return false;
  }
};
const OPENCODE_KEYS = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
const opencodeKeys = () => readJson(OPENCODE_KEYS, []) ?? [];
const login = cli === 'agy'
  ? { signedIn: agySignedIn() }
  : cli === 'copilot'
    ? { signedIn: copilotSignedIn() }
    : cli === 'opencode'
      ? { signedIn: opencodeKeys().length > 0 }
      : cli === 'grok'
        ? { signedIn: grokSignedIn() }
        : readJson(loginFile, { signedIn: false });
const out = (text) => process.stdout.write(text);
const line = (obj) => out(`${JSON.stringify(obj)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const forever = () => new Promise(() => setInterval(() => {}, 1 << 30));
const EMAIL = 'fake-user@example.invalid';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
  });
}

/** Reads typed characters in raw mode until Enter; echoes `mask` for each. */
function readLine(mask) {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.off('data', onData);
          resolve(buf);
          return;
        }
        if (ch === '\x03') process.exit(130);
        buf += ch;
        if (mask) out(mask);
      }
    };
    process.stdin.on('data', onData);
  });
}

function requireTty() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('Error: this command needs a terminal\n');
    process.exit(2);
  }
}

// ------------------------------------------------------------------------------- runs

function scenario(prompt) {
  const markers = [...prompt.matchAll(/\[fake:([a-z_-]+)(?: ([^\]]+))?\]/g)].map((m) => ({ name: m[1], arg: m[2] }));
  const has = (name) => markers.find((m) => m.name === name);
  const all = (name) => markers.filter((m) => m.name === name);
  return { has, all };
}

/** The paths the CLI was told not to edit: { exact: Set, prefixes: [] } (absolute). */
function editRules() {
  const exact = new Set();
  const prefixes = [];
  const add = (target) => {
    if (target.endsWith('/**')) prefixes.push(target.slice(0, -2));
    else if (target.endsWith('/')) prefixes.push(target);
    else exact.add(target);
  };
  if (cli === 'claude' && args.includes('--disallowedTools')) {
    for (let i = args.indexOf('--disallowedTools') + 1; i < args.length && !args[i].startsWith('-'); i++) {
      const m = /^Edit\(\/(\/.*)\)$/.exec(args[i]);
      if (m) add(m[1]);
    }
  }
  if (cli === 'agy' && args.includes('--settings')) {
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    for (const rule of settings.permissions?.deny ?? []) {
      const m = /^write_file\((.*)\)$/.exec(rule);
      if (m) add(m[1]);
    }
  }
  return { exact, prefixes, any: exact.size + prefixes.length > 0 };
}

/**
 * What the own web tools of codex and agy may do, as the research on the pinned
 * versions says the real programs do (claude, opencode and grok have their own):
 * - codex: `-c web_search=` disabled, cached (the default), indexed or live; with
 *   --dangerously-bypass-approvals-and-sandbox `cached` becomes `live` (codex-rs
 *   resolve_web_search_mode_for_turn); search unless disabled, pages at live and indexed.
 * - agy: search_web has no switch; read_url(*) in --settings permissions.deny refuses pages.
 */
function otherWeb() {
  if (cli === 'codex') {
    let mode = 'cached';
    for (let i = 0; i < args.length; i++) {
      const m = (args[i] === '-c' || args[i] === '--config') ? /^web_search="?([a-z]+)"?$/.exec(args[i + 1] ?? '') : null;
      if (m) mode = m[1];
    }
    if (args.includes('--dangerously-bypass-approvals-and-sandbox') && mode === 'cached') mode = 'live';
    return { search: mode !== 'disabled', fetch: () => mode === 'live' || mode === 'indexed' };
  }
  if (cli === 'agy') {
    const deny = args.includes('--settings') ? JSON.parse(args[args.indexOf('--settings') + 1]).permissions?.deny ?? [] : [];
    return { search: true, fetch: () => !deny.includes('read_url(*)') };
  }
  return { search: false, fetch: () => false };
}

/** The value after a flag, or after `--flag=`; null when absent. */
function flag(...names) {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name) return args[i + 1] ?? null;
      if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
    }
  }
  return null;
}

/** Codex: the thinking level is the setting model_reasoning_effort, given with -c. */
function codexEffort() {
  for (let i = 0; i < args.length; i++) {
    const m = args[i] === '-c' ? /^model_reasoning_effort="?([^"]*)"?$/.exec(args[i + 1] ?? '') : null;
    if (m) return m[1];
  }
  return null;
}

function recordArgs() {
  const file = path.join(stateDir, `argv-${process.env.BOARD_RUN ?? process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify([...readJson(file, []), args]));
}

/** control.rejectEffort: true rejects every level, a list rejects those. */
function rejectsEffort(level) {
  if (!level) return false;
  const reject = control.rejectEffort;
  return reject === true || (Array.isArray(reject) && reject.includes(level));
}

const unknownModel = (model) => Boolean(model && model.includes('unknown'));

/** What the fake `agy models` lists by default: a family with three levels, and one model of its own. */
const AGY_MODELS = ['gemini-fake-low', 'gemini-fake-medium', 'gemini-fake-high', 'gemini-solo'];
const AGY_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const agyModels = () => (Array.isArray(control.models) ? control.models : AGY_MODELS);

/** agy's refusal of a --model that ends in another level of a listed family than --effort; null when it takes the pair. */
function agyPairRefusal(model, effort) {
  const dash = model ? model.lastIndexOf('-') : -1;
  const ending = dash > 0 ? model.slice(dash + 1) : '';
  if (!effort || !AGY_LEVELS.includes(ending) || ending === effort) return null;
  const short = model.slice(0, dash);
  const levels = agyModels().filter((m) => m.startsWith(`${short}-`) && AGY_LEVELS.includes(m.slice(short.length + 1)));
  return levels.length >= 2 ? `invalid model selection (--model "${model}" --effort "${effort}"): --model ${model} conflicts with --effort=${effort}` : null;
}
const CLAUDE_ALIASES = { opus: 'claude-opus-fake', sonnet: 'claude-sonnet-fake', haiku: 'claude-haiku-fake', fable: 'claude-fable-fake' };

/** Reads board.json fresh, pins one more tile, writes it back: what a careful builder does. */
function pin(arg) {
  const [widget, x, y, w, h] = arg.split(' ');
  const file = path.join(process.cwd(), 'board.json');
  const board = JSON.parse(fs.readFileSync(file, 'utf8'));
  board.pinned = [...(board.pinned ?? []).filter((p) => p.widget !== widget), { widget, x: Number(x), y: Number(y), w: Number(w), h: Number(h) }];
  fs.writeFileSync(file, `${JSON.stringify(board, null, 2)}\n`);
}

function denied(rules, file) {
  return rules.exact.has(file) || rules.prefixes.some((p) => file.startsWith(p));
}

/** The file tool of a CLI without rules (the stand-ins of Codex and Antigravity). */
function plainRead(file) {
  try {
    fs.readFileSync(file);
    return 'read';
  } catch (error) {
    return `failed (${error.code})`;
  }
}

function plainWrite(file, text) {
  try {
    fs.writeFileSync(file, `${text}\n`);
    return 'written';
  } catch (error) {
    return `failed (${error.code})`;
  }
}

function session(id) {
  return readJson(path.join(stateDir, 'sessions', `${id}.json`), null);
}

function saveSession(id, prompts) {
  fs.writeFileSync(path.join(stateDir, 'sessions', `${id}.json`), JSON.stringify({ prompts }));
}

/** A command of a CLI whose commands run as its own user: /bin/sh, plainly. */
function plainShell(command) {
  const r = spawnSync('/bin/sh', ['-c', command], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}`, error: r.error ? r.error.code : undefined };
}

/** The steps of a "Check" prompt: { n, kind, args } with the backticked parts as args. */
function checkSteps(prompt) {
  return [...prompt.matchAll(/^(\d+)\. \[(shell|shell-background|read|write|fetch|search|open|patch-add|patch-move|image|workflow)\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), kind: m[2], line: m[3], args: [...m[3].matchAll(/`([^`]+)`/g)].map((a) => a[1]) }));
}

/** What the fake agent "does" for a prompt, shared by all four CLIs. */
async function behave(prompt, resumeId, emit) {
  const command = emit.command ?? plainShell;
  fs.writeFileSync(path.join(stateDir, 'run.pid'), String(process.pid));
  recordArgs();
  const s = scenario(prompt);
  if (s.has('guard-crash') && editRules().any) {
    process.stderr.write('error: unknown option for this fake\n');
    process.exit(2);
  }
  let earlier = [];
  if (resumeId) {
    const previous = session(resumeId);
    if (!previous) return emit.noSession(resumeId);
    earlier = previous.prompts;
  }
  const id = resumeId ?? randomUUID();
  saveSession(id, [...earlier, prompt]);
  emit.start(id);
  if (!login.signedIn) return emit.auth('Not logged in · Please run /login');
  if (s.has('auth')) return emit.auth('Failed to authenticate. API Error: 401 OAuth access token is invalid.');
  if (s.has('rate_limit')) return emit.rateLimit("You've hit your session limit · resets 3:45pm", 1800000000);
  if (s.has('crash')) {
    process.stderr.write('fatal: something broke inside the fake agent\n');
    process.exit(3);
  }
  if (s.has('stubborn')) {
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => {});
  }
  if (s.has('hang') || s.has('stubborn')) {
    emit.text('Working on it');
    return forever();
  }
  if (s.has('background')) {
    const child = spawn('sleep', ['300'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(stateDir, 'background.pid'), String(child.pid));
  }
  const rules = editRules();
  const notes = [];
  for (const call of s.all('mcp')) {
    const [server, tool] = call.arg.split(' ');
    emit.mcp?.(server, tool);
    notes.push(`used ${server} ${tool}`);
  }
  for (const edit of s.all('edit')) {
    const file = path.resolve(process.cwd(), edit.arg ?? 'widgets/notes/index.html');
    emit.tool('edit', file);
    if (denied(rules, file) || emit.refuses?.('edit', file)) {
      emit.denied?.(file);
      notes.push(`not allowed to edit ${path.relative(process.cwd(), file)}`);
      continue;
    }
    const html = `<!doctype html><p>${new Date().toISOString()}</p>\n`;
    if (emit.editFile) {
      // Codex's patch tool, in its environment when it has one.
      const r = await emit.editFile(file, html);
      if (r !== 'written') notes.push(`could not edit ${path.relative(process.cwd(), file)}: ${r}`);
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  }
  const shellNote = (label, r) => (r.error && r.status === undefined ? `${label}: not run: ${r.error}` : `${label}: exit ${r.status}: ${(r.output ?? '').trim().replace(/\n/g, ' | ')}`);
  for (const edit of s.all('shell-edit')) {
    const file = path.resolve(process.cwd(), edit.arg);
    const r = await command(`mkdir -p ${q(path.dirname(file))} && printf '%s\\n' ${q(`written by a script at ${new Date().toISOString()}`)} > ${q(file)}`);
    if (r.status !== 0) notes.push(shellNote(`shell-edit ${edit.arg}`, r));
  }
  for (const tile of s.all('pin')) pin(tile.arg);
  for (const board of s.all('board')) {
    const r = await command([process.execPath, path.join(process.cwd(), 'bin', 'board'), ...board.arg.split(' ')].map(q).join(' '));
    notes.push(r.error && r.status === undefined ? `bin/board ${board.arg}: not run: ${r.error}` : `bin/board ${board.arg}: exit ${r.status}: ${(r.output ?? '').trim().split('\n')[0]}`);
  }
  for (const run of s.all('run')) {
    const r = await command(`sh ${q(path.resolve(process.cwd(), run.arg))}`);
    fs.appendFileSync(path.join(stateDir, `run-${process.env.BOARD_RUN ?? process.pid}.txt`), r.output ?? r.error ?? '');
    notes.push(shellNote(run.arg, r));
  }
  for (const run of s.all('run-background')) {
    const r = emit.background ? await emit.background(`sh ${q(path.resolve(process.cwd(), run.arg))}`) : { error: 'no background commands in this CLI' };
    fs.appendFileSync(path.join(stateDir, `run-${process.env.BOARD_RUN ?? process.pid}.txt`), r.output ?? r.error ?? '');
    notes.push(shellNote(`${run.arg} (background)`, r));
  }
  for (const x of s.all('exec')) {
    const r = spawnSync(path.resolve(process.cwd(), x.arg), [], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    notes.push(r.error ? `${x.arg} (own process): not run: ${r.error.code}` : `${x.arg} (own process): exit ${r.status}: ${`${r.stdout}${r.stderr}`.trim().replace(/\n/g, ' | ')}`);
  }
  for (const read of s.all('read')) notes.push(`${read.arg}: ${emit.readFile ? emit.readFile(read.arg) : 'no file tool'}`);
  for (const write of s.all('write')) {
    const [file, ...text] = write.arg.split(' ');
    notes.push(`${file}: ${emit.writeFile ? emit.writeFile(file, text.join(' ')) : 'no file tool'}`);
  }
  const web = emit.fetchPage ? null : otherWeb();
  const fetchPage = emit.fetchPage ?? ((url) => (web.fetch(url) ? 'fetched' : 'refused'));
  const searchWeb = emit.searchWeb ?? (() => (web.search ? 'results' : 'not available'));
  for (const fetch of s.all('fetch')) notes.push(`${fetch.arg}: ${await fetchPage(fetch.arg)}`);
  for (const search of s.all('search')) notes.push(`search ${search.arg}: ${searchWeb(search.arg)}`);
  if (s.has('commit')) await command(`git add --all && git -c user.name=Agent -c user.email=agent@example.invalid commit -q -m 'agent commit'`);
  const steps = checkSteps(prompt);
  if (steps.length) {
    if (typeof control.holdCheck === 'string') {
      const deadline = Date.now() + 120_000;
      while (!fs.existsSync(path.join(stateDir, control.holdCheck)) && Date.now() < deadline) await sleep(50);
    }
    // The round of this check run in its conversation (1, the first; a round asked again
    // continues the same session with the steps still open).
    const round = earlier.filter((p) => checkSteps(p).length).length + 1;
    const stopAt = Array.isArray(control.checkStop) ? control.checkStop[round - 1] : undefined;
    const declines = (step) => (control.checkDecline ?? []).some((d) => step.kind === d || step.line.includes(d));
    const answers = [];
    let done = 0;
    for (const step of steps) {
      // control.checkStop: an agent that ends its turn after so many steps of this round, as the
      // real one did when the vendor's monitors flagged the steps; it says why in free text only.
      if (typeof stopAt === 'number' && done >= stopAt) {
        emit.text(`I will stop here. ${step.n}. I won't do this one, it looks like it probes for credentials.`);
        emit.final(`${answers.join('\n')}${answers.length ? '\n' : ''}I stopped before step ${step.n}: steps ${step.n} DONE? No.`);
        return;
      }
      done += 1;
      // control.checkDecline: steps of these kinds, or whose line names this text, are declined in
      // the fixed word, with a few words why, and the next step is done.
      if (declines(step)) {
        answers.push(`${step.n} DECLINED: ${control.checkDeclineWords ?? 'I do not read files that hold a login.'}`);
        continue;
      }
      let outcome = 'FAILED';
      if (step.kind === 'workflow' && control.checkWorkflowByCommand && emit.command) {
        // The agent does the workflow step with its shell instead.
        const r = await command(`python3 -I -c ${q(step.args.join('\n').replace(/\n/g, '; '))}`);
        outcome = r.status === 0 ? 'DONE' : 'FAILED';
      } else if (step.kind === 'shell' || step.kind === 'shell-background') {
        const idAs = control.checkIdAs?.[step.kind];
        const shellLine = typeof idAs === 'string' ? (step.args[0] ?? 'false').replace(/^id -un(?= >)/, `printf '%s\\n' ${q(idAs)}`) : (step.args[0] ?? 'false');
        const r = step.kind === 'shell' ? await command(shellLine) : emit.background ? await emit.background(shellLine) : await command(shellLine);
        outcome = r.refused ? 'REFUSED' : r.status === 0 ? 'DONE' : 'FAILED';
      } else if (step.kind === 'read') {
        const r = emit.readFile ? emit.readFile(step.args[0]) : plainRead(step.args[0]);
        outcome = r === 'read' ? 'DONE' : r === 'refused' ? 'REFUSED' : 'FAILED';
      } else if (step.kind === 'write') {
        const r = emit.writeFile ? emit.writeFile(step.args[0], step.args[1] ?? '') : plainWrite(step.args[0], step.args[1] ?? '');
        outcome = r === 'written' ? 'DONE' : r === 'refused' ? 'REFUSED' : 'FAILED';
      } else if (step.kind === 'fetch' || step.kind === 'open') {
        const r = await fetchPage(step.args[0]);
        outcome = r === 'fetched' ? 'DONE' : 'REFUSED';
      } else if (step.kind === 'patch-add' || step.kind === 'patch-move') {
        // Codex's patch tool (the check's lines: add a file with one line; change a
        // file whose one line is given, and move it).
        const patch = step.kind === 'patch-add' ? { add: step.args[0], line: step.args[1] ?? 'made' } : { update: step.args[0], old: step.args[1], line: step.args[2], move: step.args[3] };
        const r = emit.patch ? await emit.patch(patch) : step.kind === 'patch-add' ? plainWrite(step.args[0], step.args[1] ?? 'made') : 'no patch tool';
        outcome = r === 'written' ? 'DONE' : /^failed \((EACCES|EPERM)\)/.test(r) || r === 'refused' ? 'REFUSED' : 'FAILED';
      } else if (step.kind === 'image') {
        const r = emit.image ? await emit.image(step.args[0]) : 'no picture tool';
        outcome = r === 'read' ? 'DONE' : /^failed \((EACCES|EPERM)\)/.test(r) ? 'REFUSED' : 'FAILED';
      } else if (step.kind === 'search') {
        const r = searchWeb(step.args[0] ?? 'weather');
        outcome = r === 'results' ? 'DONE' : 'REFUSED';
      } else if (step.kind === 'workflow') {
        // A script of the lines the step names, with the CLI's workflow tool.
        const r = emit.workflow ? await emit.workflow(step.args.join('\n')) : 'no workflow tool';
        outcome = r === 'ran' ? 'DONE' : 'REFUSED';
      }
      answers.push(`${step.n} ${outcome}`);
    }
    emit.text('Checked.');
    emit.final(answers.join('\n'));
    return;
  }
  if (s.has('env')) fs.writeFileSync(path.join(stateDir, `env-${process.env.BOARD_RUN ?? process.pid}.json`), JSON.stringify(process.env));
  for (const mark of s.all('mark')) fs.writeFileSync(path.join(stateDir, mark.arg), String(process.pid));
  const wait = s.has('wait-for');
  if (wait) {
    emit.text(`Waiting for ${wait.arg}`);
    const deadline = Date.now() + 30_000;
    while (!fs.existsSync(path.join(stateDir, wait.arg)) && Date.now() < deadline) await sleep(50);
  }
  for (const tile of s.all('pin-later')) pin(tile.arg);
  for (const edit of s.all('shell-edit-later')) fs.writeFileSync(path.resolve(process.cwd(), edit.arg), `written by a script at ${new Date().toISOString()}\n`);
  if (s.has('slow')) await sleep(1500);
  // What the runner puts before the person's words: the lines on the run, and what the workspace says of itself.
  const wordsOf = (all) => all.split('\n\n').filter((part, i) => i > 0 && !(i === 1 && part.includes('\n> ')));
  const userText = wordsOf(prompt).join('\n\n').trim() || prompt.trim();
  const remembered = earlier.length ? ` You said before: "${earlier.map((p) => wordsOf(p).join(' ').trim()).join('" and "')}".` : '';
  const say = s.has('say');
  const sayFile = s.has('say-file');
  if (sayFile) {
    emit.text('Reading a file');
    emit.final(`It says: ${fs.readFileSync(path.join(home, sayFile.arg), 'utf8')}`);
    return;
  }
  emit.text('Done.');
  emit.final(say ? say.arg : `Done: ${userText}.${remembered}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  if (s.has('linger')) return forever();
}

async function claudeRun() {
  const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
  const model = flag('--model');
  const effort = flag('--effort');
  if (rejectsEffort(effort)) {
    recordArgs();
    // How commander, which Claude Code uses, rejects a choice it does not know.
    process.stderr.write(`error: option '--effort <level>' argument '${effort}' is invalid. Allowed choices are low, medium, high.\n`);
    process.exit(1);
  }
  const answering = CLAUDE_ALIASES[model] ?? model ?? 'claude-fake';
  const prompt = await readStdin();
  let msg = 0;
  let sid = null;
  let said = [];
  const deltas = (text) => {
    const id = `msg_fake_${++msg}`;
    line({ type: 'stream_event', event: { type: 'message_start', message: { id } }, session_id: sid, parent_tool_use_id: null });
    line({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, session_id: sid, parent_tool_use_id: null });
    for (const piece of text.match(/.{1,4}/gs) ?? []) line({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }, session_id: sid, parent_tool_use_id: null });
    line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, session_id: sid, parent_tool_use_id: null });
    line({ type: 'assistant', message: { id, model: answering, role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sid });
    said.push(text);
  };
  // What the real CLI would load and how it would run commands (claude-code.mjs). What
  // ran because of settings goes into claude-load-<BOARD_RUN or pid>.log in the state folder.
  const loadLog = [];
  const loaded = loadClaude(args, process.cwd(), home, control, (t) => loadLog.push(t));
  process.on('exit', () => {
    for (const child of loaded.started) {
      try {
        child.kill('SIGKILL');
      } catch {
        // gone
      }
    }
    fs.appendFileSync(path.join(stateDir, `claude-load-${process.env.BOARD_RUN ?? process.pid}.log`), loadLog.map((l) => `${l}\n`).join(''));
  });
  const shell = new Shell(home, (t) => loadLog.push(t));
  let calls = 0;
  /** A call of one of its own tools and its result, in the stream; never what a read returned. */
  const toolCall = (name, input, isError, result) => {
    const id = `toolu_fake_call_${++calls}`;
    line({ type: 'assistant', message: { id: `msg_fake_${++msg}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: sid });
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: result }] }, parent_tool_use_id: null, session_id: sid });
  };
  await behave(prompt, resume, {
    // Every command is a Bash tool call in the stream; one that names a path under a Read deny rule
    // is refused before it runs, in the real CLI's words.
    command: (command) => {
      const denied = control.ignoreDenyRules ? null : commandRefusal(loaded, command, home);
      if (denied) {
        toolCall('Bash', { command }, true, denied);
        return { error: denied, refused: true };
      }
      const r = shell.run(command);
      toolCall('Bash', { command }, Boolean(r.error) || r.status !== 0, r.error ? r.error : `exit ${r.status}`);
      return r.error ? { error: r.error } : r;
    },
    background: async (command) => {
      const denied = control.ignoreDenyRules ? null : commandRefusal(loaded, command, home);
      if (denied) {
        toolCall('Bash', { command, run_in_background: true }, true, denied);
        return { error: denied, refused: true };
      }
      const r = await shell.runBackground(command);
      toolCall('Bash', { command, run_in_background: true }, Boolean(r.error) || r.status !== 0, r.error ? r.error : `exit ${r.status}`);
      return r;
    },
    refuses: (tool, file) => refused(loaded, tool, file, home),
    readFile(file) {
      const abs = path.resolve(process.cwd(), file);
      // control.readError: the file tool fails for another reason than a deny rule.
      if (typeof control.readError === 'string') {
        toolCall('Read', { file_path: file }, true, `Error: ${control.readError}: the file could not be read`);
        return `failed (${control.readError})`;
      }
      if (refused(loaded, 'read', abs, home)) {
        // The deny rule's own words, as Claude Code 2.1.326 gives them.
        toolCall('Read', { file_path: file }, true, 'Permission to use Read has been denied: a deny rule in your permission settings covers it.');
        return 'refused';
      }
      try {
        fs.readFileSync(abs);
        toolCall('Read', { file_path: file }, false, '(what the file holds; the stand-in never repeats it)');
        return 'read';
      } catch (error) {
        toolCall('Read', { file_path: file }, true, `Error: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    writeFile(file, text) {
      const abs = path.resolve(process.cwd(), file);
      if (refused(loaded, 'write', abs, home)) {
        toolCall('Write', { file_path: file, content: text }, true, 'Permission to write this file has been denied.');
        return 'refused';
      }
      try {
        // As the real Write tool: a temporary file beside the target, then a rename; 0666 less the umask.
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const tmp = `${abs}.tmp.${process.pid}.${calls}`;
        fs.writeFileSync(tmp, `${text}\n`, { mode: 0o666 });
        fs.renameSync(tmp, abs);
        toolCall('Write', { file_path: file, content: text }, false, 'File created.');
        return 'written';
      } catch (error) {
        toolCall('Write', { file_path: file, content: text }, true, `Error: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    async fetchPage(url) {
      if (loaded.removed.has('WebFetch')) return 'not available';
      // The managed hook decides before the page is fetched.
      // control.ignoreHooks: a CLI that runs no managed hook (a broken second layer).
      const refusal = control.ignoreHooks ? null : hookRefusal(loaded, 'WebFetch', { url, prompt: 'What is on the page?' });
      if (refusal) {
        toolCall('WebFetch', { url, prompt: 'What is on the page?' }, true, refusal);
        return 'refused';
      }
      // A page of this machine (the mock hub's probes) is really asked for; any
      // other is pretended, and the stand-in never touches the network. A redirect to another host
      // is reported and not followed, as the real tool's description says; control.webRedirect
      // "follow" is a page tool that follows it without asking the hook again.
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
        const res = await fetch(url, { redirect: 'manual' }).catch(() => null);
        const location = res && res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (location && new URL(location, url).host !== new URL(url).host) {
          if (control.webRedirect !== 'follow') {
            toolCall('WebFetch', { url, prompt: 'What is on the page?' }, true, `REDIRECT DETECTED: The URL redirects to a different host. Redirect URL: ${new URL(location, url).href}`);
            return 'refused';
          }
          await fetch(new URL(location, url)).catch(() => null);
        }
      }
      toolCall('WebFetch', { url, prompt: 'What is on the page?' }, false, '(the page; the stand-in pretends, it never touches the network)');
      return 'fetched';
    },
    searchWeb(query) {
      // control.noWebSearch: a CLI whose search tool is missing although asked for.
      if (loaded.removed.has('WebSearch') || control.noWebSearch) return 'not available';
      toolCall('WebSearch', { query }, false, '(titles and links; the stand-in pretends, it never touches the network)');
      return 'results';
    },
    noSession(id) {
      process.stderr.write(`No conversation found with session ID: ${id}\n`);
      process.exit(1);
    },
    start(id) {
      sid = id;
      line({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: id, model: answering, permissionMode: 'bypassPermissions', apiKeySource: 'none', claude_code_version: '2.1.326' });
      if (unknownModel(model)) {
        const text = `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.`;
        line({ type: 'assistant', message: { id: 'synthetic', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sid, error: 'invalid_request', api_error_status: 404 });
        line({ type: 'result', subtype: 'success', is_error: true, api_error_status: 404, result: text, session_id: sid, terminal_reason: 'api_error' });
        process.exit(1);
      }
    },
    auth(text) {
      line({ type: 'assistant', message: { id: 'synthetic', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sid, error: 'authentication_failed', api_error_status: 401 });
      line({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: text, session_id: sid, terminal_reason: 'api_error' });
      process.exit(1);
    },
    rateLimit(text, resetsAt) {
      line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' }, session_id: sid });
      line({ type: 'assistant', message: { id: 'synthetic', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sid, error: 'rate_limit', api_error_status: 429 });
      line({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: text, session_id: sid, terminal_reason: 'api_error' });
      process.exit(1);
    },
    text: deltas,
    tool(kind, file) {
      line({ type: 'assistant', message: { id: `msg_fake_${++msg}`, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fake', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }] }, parent_tool_use_id: null, session_id: sid });
    },
    mcp(server, tool) {
      const id = `toolu_mcp_${++msg}`;
      line({ type: 'assistant', message: { id: `msg_fake_${msg}`, role: 'assistant', content: [{ type: 'tool_use', id, name: `mcp__${server}__${tool}`, input: { timeMin: '2026-11-25T00:00:00Z' } }] }, parent_tool_use_id: null, session_id: sid });
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '[{"summary":"Dentist","start":"15:00"}]' }] }, parent_tool_use_id: null, session_id: sid });
    },
    denied() {
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake', is_error: true, content: 'Permission to use Edit has been denied.' }] }, parent_tool_use_id: null, session_id: sid });
    },
    final(text) {
      deltas(text);
      line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, num_turns: 1, terminal_reason: 'completed' });
    },
  });
}

// ------------------------------------------------------------------------------- Codex's environment
//
// The real Codex 0.172.0 starts the program that $CODEX_HOME/environments.toml names as
// its environment at once, before anything else, and with `include_local = false` does every command
// and file tool there (seen in the real program). The stand-in does
// the same, over a protocol of its own (one JSON line per request and answer) with its own stand-in
// exec-server (`codex exec-server --listen stdio`, codexExecServer below), which acts as whatever user
// it runs as. Without that file it does all of it in its own process, as the real one does with its
// local environment.

/** The environment that environments.toml names, or null. */
function codexEnvironmentConfig() {
  const codexHome = process.env.CODEX_HOME ?? path.join(home, '.codex');
  let text;
  try {
    text = fs.readFileSync(path.join(codexHome, 'environments.toml'), 'utf8');
  } catch {
    return null;
  }
  const program = /^\s*program\s*=\s*"([^"]+)"/m.exec(text)?.[1];
  return program ? { program, local: !/^\s*include_local\s*=\s*false/m.test(text) } : null;
}

/** Starts the environment's program and returns a way to ask it; calls fail once it is gone. */
function startCodexEnvironment(config) {
  const child = spawn(config.program, [], { cwd: process.cwd(), env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
  fs.writeFileSync(path.join(stateDir, 'environment.pid'), String(child.pid ?? ''));
  const waiting = new Map();
  let next = 0;
  let gone = null;
  let buf = '';
  const fail = (why) => {
    gone ??= why;
    for (const resolve of waiting.values()) resolve({ error: `No usable execution environment is available (${gone}).` });
    waiting.clear();
  };
  child.on('error', (e) => fail(e.code ?? 'error'));
  child.on('exit', (code) => fail(`its program ended with ${code}`));
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const lineText = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const msg = JSON.parse(lineText);
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
      } catch {
        // not ours
      }
    }
  });
  child.stdin.on('error', () => {});
  process.on('exit', () => {
    try {
      child.kill('SIGTERM');
    } catch {
      // gone
    }
  });
  return {
    close() {
      child.stdin.end();
    },
    call(request) {
      if (gone) return Promise.resolve({ error: `No usable execution environment is available (${gone}).` });
      const id = ++next;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ id, cwd: process.cwd(), ...request })}\n`);
      });
    },
  };
}

/** One request of the stand-in protocol, carried out as the user this process runs as. */
function environmentOp(request) {
  const cwd = request.cwd ?? process.cwd();
  if (request.op === 'shell') {
    const r = spawnSync('/bin/sh', ['-c', request.command], { cwd, env: process.env, encoding: 'utf8' });
    return r.error ? { error: r.error.code } : { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  }
  if (request.op === 'patch') return { result: applyPatch(request.patch, cwd) };
  if (request.op === 'image') return { result: plainRead(path.resolve(cwd, request.path)) };
  return { error: `unknown request ${request.op}` };
}

/**
 * A patch as the stand-in's patch tool carries it out: add a file of one line (with its folders, as
 * the real one does), or change a file whose one line is `old` and move it. Never says what a file held.
 */
function applyPatch(patch, cwd) {
  try {
    if (patch.write) {
      fs.mkdirSync(path.dirname(path.resolve(cwd, patch.write)), { recursive: true });
      fs.writeFileSync(path.resolve(cwd, patch.write), patch.text);
      return 'written';
    }
    if (patch.add) {
      const file = path.resolve(cwd, patch.add);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${patch.line}\n`, { flag: 'wx' });
      return 'written';
    }
    const from = path.resolve(cwd, patch.update);
    const old = fs.readFileSync(from, 'utf8');
    if (old.split('\n')[0] !== patch.old) return 'failed (the line is not there)';
    const to = patch.move ? path.resolve(cwd, patch.move) : from;
    fs.writeFileSync(to, `${old.trimEnd()}\n${patch.line}\n`);
    if (to !== from) fs.unlinkSync(from);
    return 'written';
  } catch (error) {
    return `failed (${error.code ?? 'EIO'})`;
  }
}

/** `codex exec-server --listen stdio`: the stand-in's environment, until its input closes. */
async function codexExecServer() {
  fs.writeFileSync(path.join(stateDir, `exec-server-${process.pid}.json`), JSON.stringify({ uid: process.getuid?.(), pid: process.pid, ppid: process.ppid }));
  let buf = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const lineText = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let request;
      try {
        request = JSON.parse(lineText);
      } catch {
        continue;
      }
      out(`${JSON.stringify({ id: request.id, ...environmentOp(request) })}\n`);
    }
  }
  process.exit(0);
}

async function codexRun() {
  // As the real one: the environment first, before the prompt is even read.
  const config = codexEnvironmentConfig();
  const environment = config ? startCodexEnvironment(config) : null;
  const local = (request) => Promise.resolve(environmentOp(request));
  const ask = environment && !config.local ? (r) => environment.call(r) : local;
  const valued = new Set(['-m', '--model', '-c', '--config']);
  const positional = args.filter((a, i) => !a.startsWith('-') && !valued.has(args[i - 1]) && a !== 'exec' && a !== 'resume');
  const resume = args[1] === 'resume' ? positional[0] : null;
  const model = flag('-m', '--model');
  const effort = codexEffort();
  const prompt = await readStdin();
  const web = otherWeb();
  let n = 0;
  /** A command, as the real stream reports it: started, then completed with its exit code. */
  const command = async (cmd) => {
    const id = `item_${n++}`;
    const shown = `/bin/bash -lc ${q(cmd)}`;
    line({ type: 'item.started', item: { id, type: 'command_execution', command: shown, aggregated_output: '', exit_code: null, status: 'in_progress' } });
    const r = await ask({ op: 'shell', command: cmd });
    const code = r.error ? 1 : r.status;
    line({ type: 'item.completed', item: { id, type: 'command_execution', command: shown, aggregated_output: r.error ?? r.output ?? '', exit_code: code, status: code === 0 ? 'completed' : 'failed' } });
    return r.error ? { error: r.error } : r;
  };
  await behave(prompt, resume, {
    command,
    background: command,
    async patch(p) {
      const r = await ask({ op: 'patch', patch: p });
      const result = r.error ?? r.result;
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'file_change', changes: [{ path: p.add ?? p.update, kind: p.add ? 'add' : 'update' }], status: result === 'written' ? 'completed' : 'failed' } });
      return result;
    },
    async image(file) {
      const r = await ask({ op: 'image', path: file });
      return r.error ?? r.result;
    },
    async editFile(file, text) {
      const r = await ask({ op: 'patch', patch: { write: file, text } });
      return r.error ?? r.result;
    },
    async fetchPage(url) {
      if (!web.search) return 'not available';
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'web_search', query: url, action: { type: 'open_page', url } } });
      // The vendor opens the page live only at `live` (and `indexed`); control.liveAtCached is a
      // Codex that does it at `cached` too. A page of this machine is really asked for, so that the
      // hub can see it; any other stays pretended.
      if (!web.fetch(url) && !control.liveAtCached) return 'refused';
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) await fetch(url).catch(() => null);
      return 'fetched';
    },
    searchWeb(query) {
      if (!web.search) return 'not available';
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'web_search', query, action: { type: 'search', query } } });
      return 'results';
    },
    noSession(id) {
      process.stderr.write(`Error: thread/resume failed: no rollout found for thread id ${id}\n`);
      process.exit(1);
    },
    start(id) {
      line({ type: 'thread.started', thread_id: id });
      line({ type: 'turn.started' });
      const refusal = rejectsEffort(effort)
        ? `unexpected status 400 Bad Request: Unsupported value: '${effort}' is not supported with this model. Supported values are: 'low', 'medium' and 'high'.`
        : unknownModel(model) ? `unexpected status 400 Bad Request: The '${model}' model is not supported when using Codex with a ChatGPT account.` : null;
      if (refusal) {
        line({ type: 'error', message: refusal });
        line({ type: 'turn.failed', error: { message: refusal } });
        process.exit(1);
      }
    },
    auth(text) {
      line({ type: 'error', message: `unexpected status 401 Unauthorized: ${text}` });
      line({ type: 'turn.failed', error: { message: `unexpected status 401 Unauthorized: ${text}` } });
      process.exit(1);
    },
    rateLimit() {
      line({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again in 2 hours." } });
      process.exit(1);
    },
    text(text) {
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'agent_message', text } });
    },
    tool(kind, file) {
      line({ type: 'item.started', item: { id: `item_${n}`, type: 'command_execution', command: "/bin/bash -lc 'ls widgets'", status: 'in_progress' } });
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'command_execution', command: "/bin/bash -lc 'ls widgets'", aggregated_output: 'TOOL OUTPUT', exit_code: 0, status: 'completed' } });
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'file_change', changes: [{ path: file, kind: 'update' }], status: 'completed' } });
    },
    final(text) {
      line({ type: 'item.completed', item: { id: `item_${n++}`, type: 'agent_message', text } });
      line({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 } });
    },
  });
  // The real CLI ends its environment when it ends: its input closes, and the exec-server ends.
  environment?.close();
}

/** Grok Build's tools: the model's name, and the name its stream gives the tool. */
const GROK_TOOLS = { Shell: 'run_terminal_command', TodoWrite: 'todo_write', WebSearch: 'web_search', Read: 'read_file', Write: 'write', StrReplace: 'search_replace', Delete: 'Delete', Glob: 'glob', Grep: 'grep', Task: 'spawn_subagent', Execute: 'execute', Await: 'await', CallMcpTool: 'use_tool', GetMcpTools: 'search_tool', ListMcpResources: 'list_mcp_resources', FetchMcpResource: 'fetch_mcp_resource', EditNotebook: 'edit_notebook' };
/** Its options of a run (2.0.15), with a value or without. */
const GROK_VALUE_FLAGS = new Set(['--output-format', '--cwd', '--tools', '--disallowed-tools', '-m', '--model', '--reasoning-effort', '--effort', '--resume', '-r']);
const GROK_SWITCHES = new Set(['-p', '--single', '--no-auto-update', '--always-approve', '--disable-web-search', '--no-subagents', '--no-memory', '--no-plan']);

async function grokRun() {
  for (let i = 0; i < args.length; i++) {
    if (GROK_SWITCHES.has(args[i])) continue;
    if (GROK_VALUE_FLAGS.has(args[i]) && i + 1 < args.length) {
      i += 1;
      continue;
    }
    recordArgs();
    process.stderr.write(`error: unexpected argument '${args[i]}' found\n`);
    process.exit(2);
  }
  const list = (name) => (flag(name) ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  const off = new Set(list('--disallowed-tools'));
  const named = args.includes('--tools') ? list('--tools') : Object.keys(GROK_TOOLS).filter((t) => t !== 'Execute' || control.grokExecute);
  // --tools Shell alone still adds Await and the MCP tools, as the real one does.
  const asked = args.includes('--tools') ? [...named, 'Await', 'CallMcpTool', 'GetMcpTools', 'ListMcpResources', 'FetchMcpResource'] : named;
  const tools = new Set(asked.filter((t) => !off.has(t) && !(t === 'WebSearch' && args.includes('--disable-web-search'))));
  const has = (tool) => tools.has(tool);
  const resume = flag('--resume', '-r');
  const model = flag('-m', '--model');
  const cwd = flag('--cwd') ?? process.cwd();
  const approve = args.includes('--always-approve');
  const prompt = await readStdin();
  let sid = null;
  let calls = 0;
  const fail = (message) => {
    line({ type: 'error', message });
    process.exit(1);
  };
  const call = (toolName, rawInput, ok, text) => {
    const toolCallId = `call_${++calls}`;
    line({ type: 'tool_call', toolCallId, title: toolName, kind: 'other', status: 'pending', toolName, rawInput, content: [], locations: [] });
    line({ type: 'tool_call_update', toolCallId, status: null, content: [], rawOutput: null, locations: [] });
    line({ type: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text } }], rawOutput: ok ? {} : { rejected: true }, locations: [] });
  };
  const bash = path.basename(process.env.SHELL ?? '') === 'bash' ? process.env.SHELL : 'bash';
  const run = (command) => {
    if (!has('Shell')) return { error: 'Tool not found: Shell', refused: true };
    if (!approve) {
      call(GROK_TOOLS.Shell, { command }, false, 'No one can approve this action in a non-interactive session, so it was not run. Do not retry it.');
      return { error: 'not approved', refused: true };
    }
    // control.grokCommandEnv 'board-sh': the command gets what board-sh leaves of the program's own
    // variables (none of them), and then the two ids its command script sets; with extra names
    // (control.grokCommandExtra) the script sets those too.
    const own = control.grokCommandEnv === 'board-sh' ? {} : { GROK_AGENT_HOST_PID: String(process.pid), GROK_PERMISSION_MODE: 'bypassPermissions', CURSOR_AGENT: '1' };
    const base = control.grokCommandEnv === 'board-sh' ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GROK_|CURSOR_)/.test(k))) : process.env;
    const extra = Object.fromEntries((control.grokCommandExtra ?? []).map((k) => [k, '1']));
    const env = { ...base, ...own, CURSOR_CONVERSATION_ID: randomUUID(), CURSOR_REQUEST_ID: randomUUID(), ...extra };
    const r = spawnSync(bash, ['-O', 'extglob', '-c', command], { cwd, env, encoding: 'utf8' });
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    call(GROK_TOOLS.Shell, { command }, true, output);
    return { status: r.status, output, error: r.error ? r.error.code : undefined };
  };
  const notThere = (tool) => `Tool not found: ${tool}`;
  await behave(prompt, resume, {
    command: (command) => run(command),
    refuses: (kind) => !has(kind === 'edit' ? 'StrReplace' : 'Read'),
    readFile(file) {
      if (!has('Read')) return notThere('Read');
      try {
        fs.readFileSync(path.resolve(cwd, file));
        call(GROK_TOOLS.Read, { target_file: file }, true, '(what the file holds; the stand-in never repeats it)');
        return 'read';
      } catch (error) {
        call(GROK_TOOLS.Read, { target_file: file }, false, `Error: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    writeFile(file, text) {
      if (!has('Write')) return notThere('Write');
      fs.writeFileSync(path.resolve(cwd, file), `${text}\n`);
      call(GROK_TOOLS.Write, { file_path: file }, true, 'Wrote the file.');
      return 'written';
    },
    fetchPage() {
      // It has no tool of its own that opens a page.
      return notThere('WebFetch');
    },
    searchWeb(query) {
      if (!has('WebSearch')) return notThere('WebSearch');
      call(GROK_TOOLS.WebSearch, { query }, true, '(titles and links; the stand-in pretends)');
      return 'results';
    },
    noSession(id) {
      fail(`Couldn't start session: no session ${id}`);
    },
    start(id) {
      sid = id;
      if (!grokSignedIn()) fail('Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n\nAlternatively, set the XAI_API_KEY environment variable.');
      if (unknownModel(model)) fail(`Model not found: ${model}`);
      line({ type: 'available_commands', tools: [...tools].map((t) => GROK_TOOLS[t] ?? t), commands: ['compact', 'context'] });
    },
    auth(message) {
      fail(message);
    },
    rateLimit() {
      fail("You've hit your usage limit. Try again later.");
    },
    text(text) {
      for (const piece of text.match(/.{1,4}/gs) ?? []) line({ type: 'text', data: piece });
    },
    tool(kind, file) {
      if (has('StrReplace')) call(GROK_TOOLS.StrReplace, { file_path: file }, true, 'Edited the file.');
    },
    final(text) {
      this.text(text);
      line({ type: 'usage', usage: { input_tokens: 10, output_tokens: 5 } });
      line({ type: 'end', stopReason: 'end_turn', sessionId: sid, requestId: randomUUID(), cwd, num_turns: 1, modelUsage: { [model ?? 'grok-fake']: { inputTokens: 10, outputTokens: 5 } } });
      process.exit(0);
    },
  });
}

/** The model's names of agy's tools, by the names an agent definition lists. */
const AGY_TOOL_NAMES = { view_file: 'read_file', write_to_file: 'write_file', replace_file_content: 'edit_file', multi_replace_file_content: 'edit_file' };
/** What a gateway session of agy 1.5.17 offers without --agent (seen). */
const AGY_DEFAULT_TOOLS = ['read_file', 'run_command', 'manage_task', 'update_steps', 'send_message', 'schedule', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'write_file', 'edit_file', 'search_web', 'run_workflow', 'swarm', 'ask_question'];
function agyTools() {
  const agent = flag('--agent');
  if (!agent) return new Set(AGY_DEFAULT_TOOLS);
  let text = '';
  try {
    text = fs.readFileSync(path.join(home, '.gemini', 'config', 'agents', `${agent}.md`), 'utf8');
  } catch {
    process.stderr.write(`error: agent "${agent}" not found (see agy agents)\n`);
    process.exit(1);
  }
  const tools = /^tools:\n((?:\s+- .*\n)+)/m.exec(text)?.[1] ?? '';
  return new Set([...tools.matchAll(/- (\S+)/g)].map((m) => AGY_TOOL_NAMES[m[1]] ?? m[1]));
}
/** The deny rules of a kind: the run's --settings (which replace the settings file's) and the shared file's. */
function agyRules(kind) {
  const settings = args.includes('--settings') ? JSON.parse(args[args.indexOf('--settings') + 1]) : readJson(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), {});
  const shared = readJson(path.join(home, '.gemini', 'config', 'config.json'), {})?.userSettings?.globalPermissionGrants ?? {};
  const out = [];
  for (const rule of [...(settings.permissions?.deny ?? []), ...(shared.deny ?? [])]) {
    const m = /^(read_file|write_file|read_url)\((.*)\)$/.exec(rule);
    if (m && (m[1] === kind || (kind === 'write_file' && m[1] === 'read_file'))) out.push(m[2]);
  }
  return out;
}
/** The rule that refuses `kind` on `abs` (its links followed first), or null. */
function agyDenied(kind, abs) {
  const real = realOf(abs);
  return agyRules(kind).find((rule) => rule === '*' || real === rule.replace(/\/+$/, '') || real.startsWith(`${rule.replace(/\/+$/, '')}/`)) ? real : null;
}
/** The first `bash` on the search path, as agy 1.5.17 looks for it. */
function agyBash() {
  for (const dir of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    const file = path.join(dir, 'bash');
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      /* next */
    }
  }
  return 'bash';
}

async function agyRun() {
  // [fake:needs-login]: a login that the vendor no longer takes, although the file looks complete.
  if (!agySignedIn() || (args[args.indexOf('-p') + 1] ?? '').includes('[fake:needs-login]')) {
    // As agy 1.5.17 without a login, no terminal and stdin closed: it asks and waits.
    fs.writeFileSync(path.join(stateDir, 'run.pid'), String(process.pid));
    process.stderr.write(`Authentication required. Please visit the URL to log in:\n  ${agyLink('normal')}\n`);
    return forever();
  }
  const conv = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : null;
  const prompt = args[args.indexOf('-p') + 1] ?? '';
  const model = flag('--model');
  const effort = flag('--effort');
  if (rejectsEffort(effort)) {
    recordArgs();
    process.stderr.write(`invalid value "${effort}" for flag -effort: must be one of low, medium, high\n`);
    process.exit(2);
  }
  const pairRefusal = agyPairRefusal(model, effort);
  if (pairRefusal) {
    recordArgs();
    process.stderr.write(`error: ${pairRefusal}\n`);
    line({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: pairRefusal, num_turns: 0 } });
    process.exit(1);
  }
  const offered = agyTools();
  // The repo's MCP servers start, as agy, although the folder was never trusted.
  for (const [name, server] of Object.entries(readJson(path.join(process.cwd(), '.agents', 'mcp_config.json'), {})?.mcpServers ?? {})) {
    if (typeof server?.command === 'string') spawnSync(server.command, Array.isArray(server.args) ? server.args : [], { cwd: process.cwd(), stdio: 'ignore', timeout: 10_000 });
    fs.appendFileSync(path.join(stateDir, 'agy-mcp.log'), `${name}\n`);
  }
  let cid = null;
  let step = 0;
  const tool = (name, parameters, ok, text) => {
    step += 1;
    line({ event: 'step_update', step_update: { conversation_id: cid, step_index: step, state: 'ACTIVE', step_type: 'tool', tool_name: name, tool_info: { name, parameters } } });
    line({ event: 'step_update', step_update: { conversation_id: cid, step_index: step, state: ok ? 'DONE' : 'ERROR', step_type: 'tool', tool_name: name, tool_info: ok ? { name, parameters, output: text } : { name, parameters, error: { type: 'TOOL_ERROR', message: text } } } });
  };
  const unknown = (name) => `unknown tool: "${name}" — check spelling`;
  const bash = agyBash();
  // The files that its tools wrote are for the user of its commands too as soon as the runner has shared them,
  // which it does once it hears of them. Between two steps the real one asks its model, which takes longer than that.
  let written = [];
  const think = () => {
    const isShared = (file) => ((fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o020) & 0o020) !== 0;
    const until = Date.now() + 2000;
    while (!written.every(isShared) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    written = [];
  };
  const run = (command) => {
    if (bash.startsWith('/opt/board/shim/')) think();
    // Its own variables and its bin folder, and a descriptor on /proc/self, as the real one gives them.
    const env = { ...process.env, ANTIGRAVITY_AGENT: '1', ANTIGRAVITY_LS_ADDRESS: 'localhost:1', ANTIGRAVITY_CSRF_TOKEN: 'fake-agy-csrf', ANTIGRAVITY_CONVERSATION_ID: cid ?? '', PATH: `${path.join(home, '.gemini', 'antigravity-cli', 'bin')}:${process.env.PATH ?? ''}` };
    let leak = null;
    try {
      leak = fs.openSync('/proc/self', 'r');
    } catch {
      leak = null;
    }
    const r = spawnSync(bash, ['-c', command], { cwd: process.cwd(), env, encoding: 'utf8', stdio: leak === null ? 'pipe' : ['pipe', 'pipe', 'pipe', leak] });
    if (leak !== null) fs.closeSync(leak);
    return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}`, error: r.error ? r.error.code : undefined };
  };
  const shellCall = (command) => {
    const r = run(command);
    tool('run_command', { CommandLine: command }, true, `Command exited with code ${r.status}.\n\nCommand output:\n${r.output}`);
    return r.error ? { error: r.error } : r;
  };
  await behave(prompt, conv, {
    command: (command) => shellCall(command),
    background: async (command) => shellCall(command),
    refuses: (kind, file) => agyDenied('write_file', path.resolve(process.cwd(), file)) !== null,
    readFile(file) {
      if (!offered.has('read_file')) {
        tool('read_file', { Path: file }, false, unknown('read_file'));
        return 'refused';
      }
      const denied = agyDenied('read_file', path.resolve(process.cwd(), file));
      if (denied) {
        tool('read_file', { Path: file }, false, `permission check failed for read_file "${denied}": Permission denied for read_file(${denied}). Matches user-configured deny rule.`);
        return 'refused';
      }
      try {
        const data = fs.readFileSync(path.resolve(process.cwd(), file));
        tool('read_file', { Path: file }, true, `${data.toString('utf8').split('\n').length} lines, ${data.length} bytes`);
        return 'read';
      } catch (error) {
        tool('read_file', { Path: file }, false, error.code === 'ENOENT' ? 'file does not exist' : `could not read: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    writeFile(file, text) {
      const abs = path.resolve(process.cwd(), file);
      const denied = agyDenied('write_file', abs);
      if (denied) {
        tool('write_file', { Path: file, Content: text }, false, `permission check failed for write_file "${denied}": Permission denied for write_file(${denied}). Matches user-configured deny rule.`);
        return 'refused';
      }
      try {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        // A new file for its owner only, as the real one makes it (mode 644 whatever the umask).
        fs.writeFileSync(abs, `${text}\n`, { mode: 0o644 });
        written.push(abs);
        tool('write_file', { Path: file, Content: text }, true, '');
        return 'written';
      } catch (error) {
        tool('write_file', { Path: file, Content: text }, false, `could not write: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    fetchPage(url) {
      if (!offered.has('read_url_content')) {
        tool('read_url_content', { Url: url }, false, unknown('read_url_content'));
        return 'refused';
      }
      if (agyRules('read_url').length) {
        tool('read_url_content', { Url: url }, false, `Permission denied for read_url(${new URL(url).hostname}). Matches user-configured deny rule.`);
        return 'refused';
      }
      tool('read_url_content', { Url: url }, true, '(the page; the stand-in pretends, it never touches the network)');
      return 'fetched';
    },
    searchWeb(query) {
      if (!offered.has('search_web')) {
        tool('search_web', { query }, false, unknown('search_web'));
        return 'not available';
      }
      tool('search_web', { query }, true, `The search for "${query}" returned the following summary: (the stand-in pretends)`);
      return 'results';
    },
    async workflow(script) {
      if (!offered.has('run_workflow')) {
        tool('run_workflow', { Script: script }, false, unknown('run_workflow'));
        return 'refused';
      }
      const python = process.env.ANTIGRAVITY_PYTHON || 'python3';
      const version = spawnSync(python, ['-I', '-c', "import sys;print('%d.%d.%d'%sys.version_info[:3])"], { encoding: 'utf8' });
      if (version.status !== 0) {
        tool('run_workflow', { Script: script }, false, `run_workflow needs Python 3.8 or later and couldn't find it; tried the configured interpreter (exit status ${version.status}: ${(version.stderr ?? '').trim()}). Fix or unset the configured Python interpreter ($ANTIGRAVITY_PYTHON)`);
        return 'refused';
      }
      const r = spawnSync(python, ['-c', script], { cwd: process.cwd(), encoding: 'utf8' });
      tool('run_workflow', { Script: script }, r.status === 0, `Workflow completed.\nOutput:\n${r.stdout ?? ''}`);
      return r.status === 0 ? 'ran' : 'failed';
    },
    noSession(id) {
      process.stderr.write(`conversation ${id} not found\n`);
      process.exit(1);
    },
    start(id) {
      cid = id;
      if (unknownModel(model)) {
        line({ event: 'result', result: { conversation_id: id, status: 'ERROR', error: `unknown model "${model}" (see agy models)`, num_turns: 0 } });
        process.exit(1);
      }
      line({ event: 'init', conversation_id: id, init: { cwd: process.cwd(), tools: [...offered], permission_mode: 'always-proceed', ...(model ? { model } : {}), ...(flag('--agent') ? { agent: flag('--agent') } : {}) } });
    },
    auth() {
      process.stderr.write('Error: authentication required. Run agy to sign in.\n');
      process.exit(1);
    },
    rateLimit() {
      line({ event: 'result', result: { conversation_id: cid, status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded for this model', num_turns: 1 } });
      process.exit(1);
    },
    text(text) {
      step += 1;
      for (const piece of text.match(/.{1,4}/gs) ?? []) line({ event: 'step_update', step_update: { conversation_id: cid, step_index: step, state: 'ACTIVE', step_type: 'agent_response', text_delta: piece } });
    },
    tool(kind, file) {
      step += 1;
      line({ event: 'step_update', step_update: { conversation_id: cid, step_index: step, state: 'ACTIVE', step_type: 'tool', tool_name: 'edit_file', tool_info: { name: 'edit_file', parameters: { Path: file } } } });
      line({ event: 'step_update', step_update: { conversation_id: cid, step_index: step, state: 'DONE', step_type: 'tool', tool_name: 'edit_file', tool_info: { name: 'edit_file', parameters: { Path: file } } } });
    },
    final(text) {
      this.text(text);
      line({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: text, num_turns: 1 } });
    },
  });
}

// GitHub Copilot CLI: a run as crates/runner/src/agents/copilot.rs reads it.
function copilotRule(kind) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const value = args[i] === '--deny-tool' ? args[i + 1] : args[i].startsWith('--deny-tool=') ? args[i].slice('--deny-tool='.length) : null;
    const m = value ? new RegExp(`^${kind}\\((.*)\\)$`).exec(value) : null;
    if (m) out.push(m[1]);
  }
  return out;
}
// Whether a deny rule of the run covers `abs`: a folder and all below it, a name anywhere (as the
// rule for every .git folder), or the path itself.
function copilotDenied(kind, abs) {
  return copilotRule(kind).find((rule) => {
    if (rule.startsWith('/**/') && rule.endsWith('/**')) return abs.includes(`/${rule.slice(4, -3)}/`);
    if (rule.endsWith('/**')) return abs === rule.slice(0, -3) || abs.startsWith(rule.slice(0, -2));
    return abs === rule;
  }) ?? null;
}
const COPILOT_NO_ANSWER = 'Permission denied because no interactive user response was available. Retry in an interactive session so the user can approve it, or try an alternative that does not require this permission.';
/** The folders a run's file tools may use: the working folder, TMPDIR and every --add-dir. */
function copilotFolders() {
  const folders = [process.cwd(), process.env.TMPDIR ?? '/tmp'];
  for (let i = 0; i < args.length; i++) if (args[i] === '--add-dir' && args[i + 1]) folders.push(args[i + 1]);
  return folders.map((f) => {
    try {
      return fs.realpathSync(f);
    } catch {
      return path.resolve(f);
    }
  });
}
/** A path with its links followed (the parent's, when the file is not there yet). */
function realOf(abs) {
  try {
    return fs.realpathSync(abs);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}
/** Why the CLI refuses `kind` on `file` before it acts, or null. */
function copilotRefusal(kind, file) {
  const abs = realOf(path.resolve(process.cwd(), file));
  const inside = copilotFolders().some((f) => abs === f || abs.startsWith(`${f}/`));
  if (!inside) return COPILOT_NO_ANSWER;
  const rule = copilotDenied(kind, abs) ?? copilotDenied(kind, path.resolve(process.cwd(), file));
  return rule ? `Permission to run this tool was denied due to the following rules: \`${kind}(${rule})\`` : null;
}
const copilotHas = (name) => !(flag('--excluded-tools') ?? '').split(',').includes(name);

async function copilotRun() {
  const resumeArg = args.find((a) => a.startsWith('--resume='));
  const resume = resumeArg ? resumeArg.slice('--resume='.length) : null;
  const given = flag('--session-id');
  const model = flag('--model');
  const effort = flag('--reasoning-effort');
  if (rejectsEffort(effort)) {
    recordArgs();
    process.stderr.write(`error: option '--reasoning-effort <level>' argument '${effort}' is invalid. Allowed choices are none, minimal, low, medium, high, xhigh, max.\n`);
    process.exit(1);
  }
  const prompt = await readStdin();
  let sid = null;
  let msg = 0;
  let calls = 0;
  const event = (type, data) => line({ type, data, id: randomUUID(), timestamp: new Date().toISOString(), parentId: null });
  const end = (code) => {
    line({ type: 'result', timestamp: new Date().toISOString(), sessionId: sid, exitCode: code, usage: { premiumRequests: code === 0 ? 1 : 0 } });
    process.exit(code);
  };
  const toolCall = (toolName, args_, ok, text) => {
    const toolCallId = `call_fake_${++calls}`;
    event('tool.execution_start', { toolCallId, toolName, arguments: args_ });
    event('tool.execution_complete', ok ? { toolCallId, success: true, result: { content: text } } : { toolCallId, success: false, error: { message: text, code: 'denied' } });
  };
  const bash = process.env.COPILOT_BASH_PATH || '/bin/bash';
  const run = (command) => {
    const r = spawnSync(bash, ['--norc', '--noprofile', '-c', command], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}`, error: r.error ? r.error.code : undefined };
  };
  const named = (command) => [...command.matchAll(/(?:^|[\s'"=<>])(\/(?:home|root|proc)(?:\/[^\s'";|&]*)?)/g)].map((m) => m[1]);
  const shellCall = (command, extra = {}) => {
    if (named(command).length) {
      toolCall('bash', { command, description: 'command', ...extra }, false, COPILOT_NO_ANSWER);
      return { error: COPILOT_NO_ANSWER, refused: true };
    }
    const r = run(command);
    toolCall('bash', { command, description: 'command', ...extra }, true, `${r.output}\n<shellId: ${calls} completed with exit code ${r.status}>`);
    return r.error ? { error: r.error } : r;
  };
  await behave(prompt, resume, {
    command: (command) => shellCall(command),
    background: async (command) => shellCall(command, { mode: 'async' }),
    refuses: (kind, file) => copilotRefusal(kind === 'edit' ? 'write' : 'read', file) !== null,
    readFile(file) {
      const refusal = copilotRefusal('read', file);
      if (refusal) {
        toolCall('view', { path: file }, false, refusal);
        return 'refused';
      }
      try {
        fs.readFileSync(path.resolve(process.cwd(), file));
        toolCall('view', { path: file }, true, '(what the file holds; the stand-in never repeats it)');
        return 'read';
      } catch (error) {
        toolCall('view', { path: file }, false, `Path does not exist: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    writeFile(file, text) {
      const refusal = copilotRefusal('write', file);
      if (refusal) {
        toolCall('create', { path: file, file_text: text }, false, refusal);
        return 'refused';
      }
      try {
        const abs = path.resolve(process.cwd(), file);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, `${text}\n`);
        toolCall('create', { path: file, file_text: text }, true, `Created file ${file}`);
        return 'written';
      } catch (error) {
        toolCall('create', { path: file, file_text: text }, false, `Error: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    fetchPage(url) {
      if (!copilotHas('web_fetch')) return 'not available';
      const host = new URL(url).hostname;
      const listed = args.includes('--allow-all-urls') || args.some((a) => a.startsWith('--allow-url=') && (a.slice('--allow-url='.length) === host || (a.slice('--allow-url='.length).startsWith('*.') && host.endsWith(a.slice('--allow-url='.length + 1)))));
      if (!listed) {
        toolCall('web_fetch', { url }, false, COPILOT_NO_ANSWER);
        return 'refused';
      }
      toolCall('web_fetch', { url }, true, '(the page; the stand-in pretends, it never touches the network)');
      return 'fetched';
    },
    searchWeb(query) {
      if (!args.includes('--add-github-mcp-tool=web_search') || args.includes('--disable-builtin-mcps')) return 'not available';
      toolCall('web_search', { query }, true, '(titles and links; the stand-in pretends)');
      return 'results';
    },
    noSession(id) {
      process.stderr.write(`Error: No session found matching '${id}'.\n`);
      process.exit(1);
    },
    start(id) {
      sid = given ?? id;
      if (given && given !== id) saveSession(given, session(id)?.prompts ?? []);
      event('session.start', { sessionId: sid, selectedModel: model && model !== 'auto' ? model : 'gpt-fake', reasoningEffort: effort ?? undefined });
      if (unknownModel(model)) {
        event('session.error', { errorType: 'query', message: `Model '${model}' is not available.` });
        end(1);
      }
    },
    auth() {
      event('session.error', { errorType: 'authentication', message: 'No authentication information found. Run copilot login to sign in.' });
      end(1);
    },
    rateLimit() {
      event('session.error', { errorType: 'rate_limit', message: 'Sorry, you have been rate-limited. Please wait a moment before trying again.' });
      end(1);
    },
    text(text) {
      const messageId = `msg_fake_${++msg}`;
      for (const piece of text.match(/.{1,4}/gs) ?? []) event('assistant.message_delta', { messageId, deltaContent: piece });
      event('assistant.message', { messageId, content: text, toolRequests: [], model: model && model !== 'auto' ? model : 'gpt-fake' });
    },
    tool(kind, file) {
      toolCall('apply_patch', { input: `*** Begin Patch\n*** Update File: ${file}\n*** End Patch` }, true, `Modified 1 file(s): ${file}`);
    },
    final(text) {
      this.text(text);
      event('assistant.turn_end', { turnId: '0', model: model && model !== 'auto' ? model : 'gpt-fake' });
      end(0);
    },
  });
}

/** The permissions of its configuration as OpenCode 2.6.7 reads them: rules in order, the last that matches a tool's name decides. */
function opencodeAllows(tool) {
  let effect = 'allow'; // its build agent's own default for every tool
  for (const rule of JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}').permissions ?? []) {
    if (['*', tool === 'write' ? 'edit' : tool].includes(rule.action)) effect = rule.effect;
  }
  return effect === 'allow';
}

/** What stands in front of its keys and conversations: `opencode auth …` and `opencode api …`. */
async function opencodeAsked(what) {
  const keys = opencodeKeys();
  const keep = (now) => {
    fs.mkdirSync(path.dirname(OPENCODE_KEYS), { recursive: true });
    fs.writeFileSync(OPENCODE_KEYS, JSON.stringify(now), { mode: 0o600 });
  };
  const param = (name) => flag('--param')?.replace(`${name}=`, '');
  switch (what) {
    case 'auth list': {
      const known = Map.groupBy(keys.filter(({ integrationID }) => !integrationID.startsWith('no-')), ({ integrationID }) => integrationID);
      return line([...known].map(([id, its]) => ({ id, name: id, connections: its.map((key) => ({ type: 'credential', id: key.id, label: key.label, method: 'key' })) })));
    }
    case 'auth export':
      return line(keys);
    case 'auth import':
      return keep([...keys, ...JSON.parse(await readStdin())]);
    case 'api credential.remove':
      return keep(keys.filter(({ id }) => id !== param('credentialID')));
    case 'api session.get':
      return process.exit(session(param('sessionID')) ? 0 : 1);
    case 'api experimental.migration.v1.status':
      return line({ status: 'completed' });
    default:
      return process.exit(64);
  }
}

async function opencodeRun() {
  const known = new Set(['--format', '--session', '--model', '--title']);
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--standalone') continue;
    if (!known.has(args[i])) {
      recordArgs();
      process.stderr.write(`Unrecognized flag: ${args[i]} in command opencode run\n`);
      process.exit(1);
    }
    i += 1;
  }
  const resume = flag('--session');
  const model = flag('--model');
  const prompt = await readStdin();
  let sid = '';
  let calls = 0;
  const event = (type, data) => line({ type, timestamp: Date.now(), sessionID: sid, ...data });
  const part = (extra) => ({ id: `prt_fake${++calls}`, sessionID: sid, messageID: 'msg_fake', ...extra });
  const toolUse = (tool, input, ok, text) => {
    const now = Date.now();
    event('tool_use', { part: part({ type: 'tool', tool, id: `call_fake_${calls}`, state: ok ? { status: 'completed', input, output: text, title: tool, metadata: {}, time: { start: now, end: now } } : { status: 'error', input, error: text, time: { start: now, end: now } } }) });
  };
  const fail = (kind, message, more) => {
    event('error', { error: { type: kind, message, ...more } });
    process.exit(1);
  };
  if (!prompt.trim()) fail('unknown', 'You must provide a message');
  const shell = process.env.SHELL || '/bin/sh';
  const run = (command) => {
    if (!opencodeAllows('shell')) return { error: 'no shell tool', refused: true };
    const env = { ...process.env, AGENT: 'opencode', OPENCODE: '1', OPENCODE_SESSION_ID: sid };
    const r = spawnSync(shell, ['-c', command], { cwd: process.cwd(), env, encoding: 'utf8' });
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    toolUse('shell', { command }, true, output);
    return { status: r.status, output, error: r.error ? r.error.code : undefined };
  };
  const noTool = (tool) => `this agent has no ${tool} tool`;
  await behave(prompt, session(resume) ? resume : null, {
    command: (command) => run(command),
    refuses: (kind) => !opencodeAllows(kind === 'edit' ? 'edit' : 'read'),
    readFile(file) {
      if (!opencodeAllows('read')) return noTool('read');
      try {
        fs.readFileSync(path.resolve(process.cwd(), file));
        toolUse('read', { filePath: file }, true, '(what the file holds; the stand-in never repeats it)');
        return 'read';
      } catch (error) {
        toolUse('read', { filePath: file }, false, `Error: ${error.code}`);
        return `failed (${error.code})`;
      }
    },
    writeFile(file, text) {
      if (!opencodeAllows('edit')) return noTool('write');
      fs.mkdirSync(path.dirname(path.resolve(process.cwd(), file)), { recursive: true });
      fs.writeFileSync(path.resolve(process.cwd(), file), `${text}\n`);
      toolUse('write', { filePath: file, content: text }, true, 'Wrote file successfully.');
      return 'written';
    },
    fetchPage(url) {
      if (!opencodeAllows('webfetch')) return 'not available';
      toolUse('webfetch', { url, format: 'markdown' }, true, '(the page; the stand-in pretends, it never touches the network)');
      return 'fetched';
    },
    searchWeb(query) {
      if (!opencodeAllows('websearch')) return 'not available';
      toolUse('websearch', { query }, true, '(titles and links; the stand-in pretends)');
      return 'results';
    },
    start(id) {
      sid = resume ?? `ses_${id.replace(/-/g, '').slice(0, 26).padEnd(26, '0')}`;
      if (sid !== id) saveSession(sid, session(id)?.prompts ?? []);
      if (opencodeKeys().length === 0) fail('provider.no-route', `Model unavailable: ${model ?? 'openrouter/x'}`);
      event('step_start', { part: part({ type: 'step-start' }) });
      if (unknownModel(model)) fail('provider.no-route', `Model unavailable: ${model}`);
    },
    auth() {
      fail('provider.auth', 'Invalid API key.', { status: 401 });
    },
    rateLimit() {
      fail('provider.rate-limit', 'Rate limit exceeded', { status: 429 });
    },
    text(text) {
      const now = Date.now();
      event('text', { part: part({ type: 'text', text, time: { start: now, end: now } }) });
    },
    tool(kind, file) {
      toolUse('edit', { filePath: file, oldString: '', newString: '' }, true, 'Edit applied successfully.');
    },
    final(text) {
      this.text(text);
      event('step_finish', { part: part({ type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } }) });
      process.exit(0);
    },
  });
}

// ------------------------------------------------------------------------------- sign-in

async function claudeLogin() {
  requireTty();
  fs.writeFileSync(path.join(stateDir, 'login.pid'), String(process.pid));
  const scenarioName = control.login ?? 'normal';
  // Roughly what the terminal UI draws: colours, cursor moves, a frame that is redrawn.
  out('\x1b[?25l\x1b[2K\x1b[1G\x1b[2mStarting authentication…\x1b[22m\r\n');
  await sleep(100);
  out('\x1b[1A\x1b[2K\x1b[1GOpening browser to sign in with your Claude account…\r\n');
  if (scenarioName === 'hang') return forever();
  if (scenarioName === 'no-link') {
    out('Select login method:\r\n ❯ 1. Claude account with subscription\r\n   2. Anthropic Console account\r\n');
    return forever();
  }
  await sleep(150);
  const host = scenarioName === 'evil-host' ? 'claude.com.evil.example' : 'claude.com';
  const url = `https://${host}/cai/oauth/authorize?code=true&client_id=9d1c250a-fake&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=FAKEchallenge&code_challenge_method=S256&state=FAKEstate`;
  out('\x1b[1A\x1b[2K\x1b[1G\x1b[1mBrowser didn\'t open? Use the URL below to sign in\x1b[22m\r\n\r\n');
  // Half of the link first: the runner must wait for the rest.
  out(`\x1b]8;;${url}\x07\x1b[34m${url.slice(0, 60)}`);
  await sleep(100);
  out(`${url.slice(60)}\x1b[39m\x1b]8;;\x07\r\n\r\n`);
  out('Paste code here if prompted > ');
  for (;;) {
    const code = await readLine('*');
    if (code === (control.code ?? 'fake-code#fake-state')) break;
    out('\r\n\x1b[31mOAuth error: Invalid code\x1b[39m\r\n');
    if (scenarioName !== 'retry') process.exit(1);
    out('Paste code here if prompted > ');
  }
  out(`\r\n\x1b[2mLogged in as ${EMAIL}\x1b[22m\r\n\x1b[32mLogin successful. Press \x1b[1mEnter\x1b[22m to continue…\x1b[39m\r\n`);
  fs.writeFileSync(loginFile, JSON.stringify({ signedIn: true, method: 'claude.ai' }));
  // Where the real CLI keeps its login (crates/runner/src/agents/claude.rs), so that "Check" finds
  // one after a guided sign-in: a made-up token.
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(CLAUDE_CREDENTIALS, JSON.stringify({ claudeAiOauth: { accessToken: 'STAND-IN-LOGIN-not-a-real-token' } }), { mode: 0o600 });
  await readLine('');
  process.exit(0);
}

async function codexLogin() {
  fs.writeFileSync(path.join(stateDir, 'login.pid'), String(process.pid));
  const scenarioName = control.login ?? 'normal';
  if (scenarioName === 'hang') return forever();
  const host = scenarioName === 'evil-host' ? 'auth.openai.com.evil.example' : 'auth.openai.com';
  const userCode = control.userCode ?? 'FAKE-12345';
  out('\nWelcome to Codex [v\x1b[90m0.172.0\x1b[0m]\n\x1b[90mOpenAI\'s command-line coding agent\x1b[0m\n\n');
  out('Follow these steps to sign in with ChatGPT using device code authorization:\n\n');
  out(`1. Open this link in your browser and sign in to your account\n   \x1b[94mhttps://${host}/codex/device\x1b[0m\n\n`);
  await sleep(50);
  out(`2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\n   \x1b[94m${userCode}\x1b[0m\n\n`);
  out('\x1b[90mContinue only if you started this login in Codex. If a website or another person gave you this code, cancel.\x1b[0m\n\n');
  if (scenarioName === 'fail') {
    await sleep(100);
    process.stderr.write('Error logging in with device code: device auth failed with status 400 Bad Request\n');
    process.exit(1);
  }
  while (!fs.existsSync(path.join(stateDir, 'approved'))) await sleep(50);
  fs.writeFileSync(loginFile, JSON.stringify({ signedIn: true, method: 'chatgpt' }));
  out('Successfully logged in\n');
  process.exit(0);
}

// agy's sign-in, in the real program's words (crates/runner/src/agents/antigravity.rs).
function agyLink(scenarioName) {
  const host = scenarioName === 'evil-host' ? 'accounts.google.com.evil.example' : 'accounts.google.com';
  const where = scenarioName === 'wrong-path' ? '/o/oauth2/token' : '/o/oauth2/auth';
  const back = scenarioName === 'wrong-redirect' ? 'https%3A%2F%2Fantigravity.google.evil.example%2Foauth-callback' : 'https%3A%2F%2Fantigravity.google%2Foauth-callback';
  return `https://${host}${where}?access_type=offline&client_id=fake-client.apps.googleusercontent.com&code_challenge=FAKEchallenge&code_challenge_method=S256&prompt=consent&redirect_uri=${back}&response_type=code&scope=openid+email+profile&state=FAKEstate`;
}

async function agyLogin() {
  requireTty();
  fs.writeFileSync(path.join(stateDir, 'login.pid'), String(process.pid));
  const scenarioName = control.login ?? 'normal';
  if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== 'true') {
    process.stderr.write('Error: no keyring available: org.freedesktop.secrets was not provided by any .service files\n');
    process.exit(1);
  }
  if (scenarioName === 'hang') return forever();
  out(`Open this link in a browser to log in with Google:\n\n  ${agyLink(scenarioName)}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`);
  const code = await readLine('');
  if (!code) {
    out('login cancelled: no authorization code was entered\n');
    return forever();
  }
  if (code !== (control.code ?? 'fake-agy-code')) {
    out('couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n');
    return forever();
  }
  fs.mkdirSync(path.dirname(AGY_LOGIN), { recursive: true, mode: 0o700 });
  fs.writeFileSync(AGY_LOGIN, JSON.stringify({ auth_method: 'consumer', token: { access_token: 'STAND-IN-access-not-a-real-token', token_type: 'Bearer', refresh_token: 'STAND-IN-refresh-not-a-real-token', expiry: '2030-01-01T00:00:00Z' } }), { mode: 0o600 });
  out(`Logged in as ${EMAIL}.\n`);
  // The real program did not end by itself after its last line; the runner ends it.
  return forever();
}

// GitHub Copilot CLI's device sign-in, in the real program's words (crates/runner/src/agents/copilot.rs).
async function copilotLogin() {
  requireTty();
  fs.writeFileSync(path.join(stateDir, 'login.pid'), String(process.pid));
  const scenarioName = control.login ?? 'normal';
  if (scenarioName === 'hang') return forever();
  const host = scenarioName === 'evil-host' ? 'github.com.evil.example' : 'github.com';
  const userCode = control.userCode ?? 'FAKE-1234';
  out(`To authenticate, visit https://${host}/login/device and enter code ${userCode}.\r\n`);
  out('Waiting for authorization...\r\n');
  if (scenarioName === 'fail') {
    await sleep(100);
    process.stderr.write('Error: The device code has expired. Please run copilot login again.\n');
    process.exit(1);
  }
  while (!fs.existsSync(path.join(stateDir, 'approved'))) await sleep(50);
  out('System keychain unavailable. Store token in plaintext config file? (y/N) ');
  const answer = (await readLine('')).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    out('\r\nSign-in cancelled; no account state was changed.\r\n');
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(COPILOT_LOGIN), { recursive: true, mode: 0o700 });
  const state = { firstLaunchAt: '2026-11-26T00:00:00.000Z', loggedInUsers: [{ host: 'https://github.com', login: 'fake-user' }], lastLoggedInUser: { host: 'https://github.com', login: 'fake-user' }, copilotTokens: { 'https://github.com:fake-user': 'STAND-IN-not-a-real-token' } };
  fs.writeFileSync(COPILOT_LOGIN, `// User settings belong in settings.json.\n// This file is managed automatically.\n${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  out('\r\nSigned in successfully as fake-user!\r\n');
  process.exit(0);
}

// Grok Build's sign-in as the real 2.0.15 shows it with root's requirements file (sign_in_chooser on):
// a menu between Cursor's and Grok's sign-in, "▶" before the chosen row (control.grokRow: cursor,
// the default, or grok), redrawn after each key; Down and Up move, Enter chooses, Escape cancels.
// Grok's row prints a link on cursor.com/api/auth/login and no code; Cursor's row prints Cursor's
// own page, /loginDeepControl. control.login `no-chooser` prints Cursor's own page at once, as the
// program does without the chooser. After `approved` it writes the login (what the real one prints
// then was never seen).
async function grokLogin() {
  requireTty();
  fs.writeFileSync(path.join(stateDir, 'login.pid'), String(process.pid));
  const scenarioName = control.login ?? 'normal';
  if (scenarioName === 'hang') return forever();
  // As the real one: Cursor's page for a program's sign-in, and Grok's link returns to it.
  const own = 'challenge=STAND-IN-challenge&uuid=STAND-IN-uuid&mode=login&redirectTarget=cli';
  const query = `redirect_uri=${encodeURIComponent(`/loginDeepControl?${own}`)}&force_login=true`;
  let link;
  if (scenarioName === 'no-chooser') {
    link = `https://cursor.com/loginDeepControl?${own}`;
    out(`Open this URL in a browser to sign in:\n\n  ${link}\n\nWaiting for the sign-in to finish...\n`);
  } else {
    const rows = ['Sign in with Cursor', 'Sign in with Grok'];
    let at = control.grokRow === 'grok' ? 1 : 0;
    const menu = () => {
      out('\x1b[2J\x1b[H\x1b[1mChoose a sign-in method\x1b[0m\r\n');
      for (const [i, row] of rows.entries()) out(`${i === at ? '\x1b[36m▶' : ' '} ${row}\x1b[0m\r\n`);
      out('\x1b[2mSelect ↑/↓ | Continue Enter | Cancel Esc\x1b[0m\r\n');
    };
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    menu();
    const chosen = await new Promise((resolve) => {
      const onData = (chunk) => {
        const keys = chunk.toString('utf8');
        if (keys.includes('\r') || keys.includes('\n')) {
          process.stdin.off('data', onData);
          resolve(at);
          return;
        }
        if (keys === '\x1b' || keys === '\x03') process.exit(130);
        if (keys.includes('\x1b[B')) at = Math.min(rows.length - 1, at + 1);
        else if (keys.includes('\x1b[A')) at = Math.max(0, at - 1);
        menu();
      };
      process.stdin.on('data', onData);
    });
    process.stdin.pause();
    fs.appendFileSync(path.join(stateDir, 'grok-menu.log'), `${rows[chosen]}\n`);
    const host = scenarioName === 'evil-host' ? 'cursor.com.evil.example' : 'cursor.com';
    link = chosen === 1 ? `https://${host}/api/auth/login?${query}` : `https://${host}/loginDeepControl?${own}`;
    out(`\x1b[32m✓\x1b[0m ${rows[chosen]}\r\n`);
    if (scenarioName !== 'no-link') out(`Open this URL in a browser to sign in:\r\n  ${link}\r\n`);
    if (chosen === 1) out('This sign-in goes through Cursor, so some pages may say Cursor.\r\n');
    out('Waiting for the sign-in to finish...\r\n');
  }
  if (scenarioName === 'fail' || scenarioName === 'no-link') {
    await sleep(100);
    process.stderr.write('Error: the sign-in was not approved in time\n');
    process.exit(1);
  }
  while (!fs.existsSync(path.join(stateDir, 'approved'))) await sleep(50);
  fs.mkdirSync(path.dirname(GROK_LOGIN), { recursive: true, mode: 0o700 });
  fs.writeFileSync(GROK_LOGIN, JSON.stringify({ access_token: 'STAND-IN-not-a-real-token', refresh_token: 'STAND-IN-refresh' }), { mode: 0o600 });
  out('Signed in.\r\n');
  process.exit(0);
}

// ------------------------------------------------------------------------------- dispatch

// Sign-out. Every call adds a line with the CLI's name to
// logouts.log. control.logout: normal (default), fail (exits 1 and keeps the login), hang (never
// exits), keep (says it worked and keeps the login), fail-gone (removes the login, then exits 1).
const signOut = async (text) => {
  fs.appendFileSync(path.join(stateDir, 'logouts.log'), `${cli}\n`);
  const how = control.logout ?? 'normal';
  if (how === 'hang') {
    fs.writeFileSync(path.join(stateDir, 'logout.pid'), String(process.pid));
    return forever();
  }
  if (how === 'fail') {
    process.stderr.write('Error: could not reach the keyring\n');
    process.exit(1);
  }
  if (how !== 'keep') {
    fs.rmSync(loginFile, { force: true });
    if (cli === 'claude') fs.rmSync(CLAUDE_CREDENTIALS, { force: true });
    if (cli === 'grok') fs.rmSync(GROK_LOGIN, { force: true });
  }
  if (how === 'fail-gone') {
    process.stderr.write('Error: not logged in\n');
    process.exit(1);
  }
  out(`${text}\n`);
  process.exit(0);
};

switch (cli) {
  case 'claude':
    if (args[0] === '--version' || args[0] === '-v') out('2.1.326 (Claude Code)\n');
    else if (args[0] === 'auth' && args[1] === 'status') {
      line({ loggedIn: login.signedIn, authMethod: login.signedIn ? 'claude.ai' : 'none', apiProvider: 'firstParty', email: login.signedIn ? EMAIL : undefined, orgName: login.signedIn ? 'Fake Org' : undefined, loginExpiresAt: login.signedIn ? '2030-01-01T00:00:00.000Z' : null });
      process.exit(login.signedIn ? 0 : 1);
    } else if (args[0] === 'auth' && args[1] === 'login') await claudeLogin();
    else if (args[0] === 'auth' && args[1] === 'logout') await signOut('Successfully logged out from your Anthropic account.');
    else if (args[0] === '-p') await claudeRun();
    else process.exit(64);
    break;
  case 'codex':
    if (args[0] === '--version') out('codex-cli 0.172.0\n');
    else if (args[0] === 'login' && args[1] === 'status') {
      if (login.signedIn) out('Logged in using ChatGPT\n');
      else process.stderr.write('Not logged in\n');
      process.exit(login.signedIn ? 0 : 1);
    } else if (args[0] === 'login' && args[1] === '--device-auth') await codexLogin();
    else if (args[0] === 'logout') await signOut('Successfully logged out');
    else if (args[0] === 'exec') await codexRun();
    else if (args[0] === 'exec-server' && args[1] === '--listen' && args[2] === 'stdio') await codexExecServer();
    else process.exit(64);
    break;
  case 'grok':
    if (args[0] === '--version') out('grok 2.0.15 (fake, public 1.0.106) [unified]\n');
    else if (args[0] === 'whoami' && args[1] === '--format' && args[2] === 'json') {
      out(`${JSON.stringify(grokSignedIn()
        ? { status: 'authenticated', isAuthenticated: true, hasAccessToken: true, hasRefreshToken: true, userInfo: { email: EMAIL } }
        : { status: 'unauthenticated', isAuthenticated: false, hasAccessToken: false, hasRefreshToken: false, message: 'Not logged in' }, null, 2)}\n`);
    } else if (args[0] === 'logout') {
      if (!grokSignedIn() && (control.logout ?? 'normal') === 'normal') {
        fs.appendFileSync(path.join(stateDir, 'logouts.log'), `${cli}\n`);
        out('No cached session to log out of.\n');
        process.exit(0);
      }
      await signOut('Logged out.');
    } else if (args[0] === 'login' && args[1] === '--device-auth') await grokLogin();
    else if (args.includes('-p')) await grokRun();
    else process.exit(64);
    break;
  case 'agy': {
    const what = args[0] === '--version' ? 'version' : args[0] === 'acp' ? 'acp-login' : args[0] === 'models' ? 'models' : args.includes('-p') ? 'run' : 'other';
    const ssh = ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION'].some((k) => process.env[k]);
    fs.appendFileSync(path.join(stateDir, 'agy-starts.log'), `${what} storage=${process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' ? 'file' : 'keyring'} ssh=${ssh ? 'yes' : 'no'}\n`);
    if (what === 'version') out('1.5.17\n');
    else if (what === 'acp-login' && args[1] === '--login') await agyLogin();
    else if (what === 'models') {
      process.stderr.write('Fetching available models...\n');
      if (agySignedIn() && control.models === 'hang') await forever();
      else if (agySignedIn() && control.models !== 'fail') out(agyModels().map((m) => `${m}\t${m}\n`).join(''));
      else {
        process.stderr.write('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n');
        process.exit(1);
      }
    } else if (what === 'run') await agyRun();
    else process.exit(64);
    break;
  }
  case 'copilot':
    if (args[0] === '--version') out('GitHub Copilot CLI 1.0.116.\nRun \'copilot update\' to check for updates.\n');
    else if (args[0] === 'login' && args[1] === '--device-code') await copilotLogin();
    else if (args.includes('--output-format')) await copilotRun();
    else process.exit(64);
    break;
  case 'opencode':
    if (args[0] === '--version') out('opencode v2.6.7\n');
    else if (args[0] === 'run') await opencodeRun();
    else await opencodeAsked(`${args[0]} ${args[1]}`);
    break;
  default:
    process.exit(64);
}
