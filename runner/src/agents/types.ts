// What the runner knows about one coding CLI: how to read its version and
// login state, how to start and recognise its own sign-in, how to sign out, and how to run a prompt
// without a person and read what it prints.

import type { Said } from '../said.ts';

export const AGENT_NAMES = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export function isAgentName(value: unknown): value is AgentName {
  return typeof value === 'string' && (AGENT_NAMES as readonly string[]).includes(value);
}

/** One entry of `PUT /api/workspace/agents`. Never an account name, an email address or a token. */
export interface AgentState {
  installed: boolean;
  version: string | null;
  /** null when the CLI offers no way to check without spending usage. */
  signedIn: boolean | null;
  method: 'subscription' | 'api-key' | null;
  expiresAt: string | null;
  /** A short message for the user, at most 200 characters, written by us (never CLI output). */
  detail: string;
  /** The code of `detail`. */
  detailSaid?: Said;
  /** The internet levels this CLI can give an assistant or routine run here, in order. */
  internetLevels?: ReadonlyArray<'off' | 'search' | 'sites' | 'open'>;
  /** The number of the way the runner runs this CLI (Adapter.separationRev). */
  separationRev?: number;
  /** The models the CLI listed for its signed-in account (Adapter.listModels); empty when none were read. */
  models: string[];
}

export type LoginState = Pick<AgentState, 'signedIn' | 'method' | 'expiresAt' | 'detail' | 'detailSaid'>;

/** The outcome of a short command such as `--version` or a status check. */
export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** `missing` when the executable does not exist, `timeout` when it was stopped. */
  failure?: 'missing' | 'timeout' | 'other';
}

/** `env` is added to the environment the runner starts the command with. */
export type RunCommand = (command: string, args: readonly string[], opts?: { timeoutMs?: number; env?: Readonly<Record<string, string>> }) => Promise<CommandResult>;

/** How an adapter's sign-in looks in a terminal. */
interface SignInSpec {
  /**
   * `paste-code`: a link, then the vendor shows a code that goes back to the CLI. `device-code`: a
   * link (with a user code to enter on the vendor's site when the spec has `userCode`), and the CLI
   * notices by itself when the person is done there.
   */
  kind: 'paste-code' | 'device-code';
  command: string;
  args: readonly string[];
  /** Added to the environment of the sign-in. */
  env?: Readonly<Record<string, string>>;
  /** The vendor's sign-in hosts. A link elsewhere ends the sign-in without showing it. */
  hosts: readonly string[];
  /** Whether a URL on the screen is the sign-in link (checked before the host). */
  isLink(url: URL): boolean;
  /** The user code on the screen, for a device-code sign-in that has one; without it the link is sent as soon as it is on the screen. */
  userCode?(screen: string): string | null;
  /** The CLI waits for the pasted code. */
  wantsCode?(screen: string): boolean;
  /** The CLI says the sign-in worked and waits for a key (answered with `continueInput`). */
  succeeded?(screen: string): boolean;
  continueInput?: string;
  /**
   * The CLI says the code was not taken (or no code came). The sign-in ends at once and
   * the runner ends the CLI: each link takes one code.
   */
  failed?(screen: string): boolean;
  /**
   * The CLI does not end by itself after it said the sign-in worked; the runner ends it
   * this long after that line (time for the login to be written), and the login state decides.
   */
  endAfterSuccessMs?: number;
  /** Fixed text added to a failure message, such as a setting the vendor requires. */
  failureHint?: string;
  /**
   * Fixed questions of the CLI's own and the runner's fixed answer to each, typed once
   * when the question is on the screen (Copilot CLI: whether to keep the login as a plain file,
   * which is where every agent's login is in a workspace). Nothing the user sends goes into one.
   */
  answers?: ReadonlyArray<{ readonly when: RegExp; readonly input: string }>;
}

interface RunInvocation {
  command: string;
  args: string[];
  /** Written to the CLI's stdin, which is then closed; null leaves stdin closed from the start. */
  stdin: string | null;
  env?: Record<string, string>;
}

/** `unavailable`: the agent is paused, or its time to stay signed in has ended. */
export type ErrorKind = 'auth' | 'rate_limit' | 'timeout' | 'cancelled' | 'crash' | 'unavailable';

/** What a parser sees while the agent works; an activity line keeps the code of its sentence in `labelSaid`. */
export type ParsedEvent = { type: 'text'; text: string } | { type: 'activity'; label: string; labelSaid?: Said };

export interface ProcessEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The end of the CLI's error output. */
  stderr: string;
  /** The CLI could not be started. */
  startError?: string;
  /** It could not be started because its command is not there (ENOENT): the command. */
  startMissing?: string;
}

export interface ParsedResult {
  ok: boolean;
  /** The final answer, or on failure what the agent said before it. */
  text: string;
  /** `messageSaid`: the code of the runner's own sentence; none for a CLI's own words. */
  error: { kind: ErrorKind; message: string; messageSaid?: Said } | null;
}

/**
 * A tool call the CLI reported, and whether its result was an error (null: no result seen). Only
 * the name, the input and that one bit are kept: never what a tool returned.
 */
export interface ToolUse {
  name: string;
  input: Record<string, unknown>;
  error: boolean | null;
  /** The start of the tool's result text when it failed (at most 300 characters), for "Check" to tell a deny rule's refusal from another failure. */
  message?: string;
  /** Not a call: the CLI said it offers this tool to the model (its name only). */
  offered?: true;
}

/** Reads one run's output, one line at a time. */
export interface RunParser {
  feed(line: string): ParsedEvent[];
  /** The agent's own session id, as soon as it is known. */
  readonly sessionId: string | null;
  /**
   * The absolute paths the CLI's own file tools wrote since the last call (each write
   * the stream showed as done); for an adapter with a `writeSharer`.
   */
  takeWrites?(): string[];
  /** The model that answered, when the CLI reports it; null otherwise. */
  readonly model: string | null;
  /** The CLI reported its final result (the run is over even if the process lingers). */
  readonly finished: boolean;
  /** Something was said or done: text or activity. */
  readonly producedOutput: boolean;
  /**
   * For "Check": the tool calls of the main thread with the outcome of each, where the
   * CLI reports them; absent where it does not.
   */
  readonly tools?: readonly ToolUse[];
  result(end: ProcessEnd): ParsedResult;
}

export interface InvocationOptions {
  /**
   * Assistant runs: absolute paths the agent must not change, folders ending in "/".
   * An adapter with a confirmed way to forbid edits passes them to the CLI; the others ignore them.
   */
  protect?: readonly string[];
  /** The model, passed with the CLI's own flag; absent or null passes nothing. */
  model?: string | null;
  /** The thinking level, passed with the CLI's own flag or setting; ignored by a CLI without one. */
  effort?: string | null;
  /** The kind of run; an assistant or routine run is `assistant` (its CLI's web tools are off). */
  mode?: 'builder' | 'assistant';
  /**
   * An assistant or routine run's internet, already reduced to a level this CLI can
   * give (internet.ts); absent in a builder run, which keeps everything it has.
   */
  internet?: { level: 'off' | 'search' | 'sites' | 'open'; sites: readonly string[] };
  /** Absolute folders the run's file tools must not read (the other kind's temporary folder). */
  denyRead?: readonly string[];
  /**
   * The repo's manual (AGENTS.md), for a CLI whose switches keep it from loading the
   * repo's own instruction files (`passesManual`).
   */
  instructions?: string | null;
  /** A run of "Check", which takes nothing from the repo. */
  check?: boolean;
  /**
   * The hub's own MCP endpoint (http(s) URLs), which a run must not load through the vendor
   * account's connectors; a CLI with a documented deny list by URL passes it, the others ignore it.
   */
  denyMcpUrls?: readonly string[];
}

/** The three points that keep a CLI's login apart from its runs: its commands, its file tools, its own web tools. */
export const SEPARATION_POINTS = ['commands', 'tools', 'network'] as const;
export type SeparationPoint = (typeof SEPARATION_POINTS)[number];

/**
 * What the runner knows of a CLI, per point, without a run: `built` (in place, and "Check" can
 * confirm it), `not_built` (the CLI could do it, the runner does not yet: "Check" shows where it
 * stands), `not_possible` (the CLI has no way to do it).
 */
type SeparationState = 'built' | 'not_built' | 'not_possible';

export interface Adapter {
  readonly name: AgentName;
  /** The product's name, for messages. */
  readonly label: string;
  readonly binary: string;
  /** null: no sign-in we could confirm; the runner says to sign in from a terminal in the workspace. */
  readonly signIn: SignInSpec | null;
  /** null: the CLI has no sign-out command we could confirm. */
  readonly signOut: { command: string; args: readonly string[] } | null;
  /**
   * Added to the environment of every start of the CLI by the runner: its runs,
   * its sign-in, its version and status calls.
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * What the CLI prints, on either stream, when a run has no login and waits for
   * one instead of ending; the run is stopped at once and ends as `auth`, and the agent is reported
   * as signed out (`loginRefused`).
   */
  readonly needsSignIn?: RegExp;
  /**
   * After a sign-in whose login state says signed in, one call to the CLI that
   * decides whether the sign-in is reported as done (true only when the CLI worked with the login).
   */
  confirmSignIn?(run: RunCommand): Promise<boolean>;
  /**
   * A run said it has no login. Until the login changes, `status` reports the
   * agent as signed out, also when the login state looks complete.
   */
  loginRefused?(run: RunCommand): Promise<void>;
  /**
   * The models the CLI lists for the login the last `status` saw signed in, without spending model
   * usage; empty when it lists none. With `ask` false the CLI is not started: only what an earlier
   * listing of this login gave. Asking ends within `listModelsMs`.
   */
  listModels?(run: RunCommand, ask: boolean): Promise<string[]>;
  readonly listModelsMs?: number;
  /**
   * The model name a run with the setting's `model` and thinking level `effort` is started with
   * instead, when the CLI would refuse the pair and a name that takes the level is known to exist;
   * null when `model` stays.
   */
  runModel?(model: string, effort: string): string | null;
  /**
   * How the CLI itself forbids file edits in an assistant run, in a few words for the log; null when
   * there is no way we could confirm, and the check after the run is the only protection.
   */
  readonly fileGuard: string | null;
  /**
   * The thinking levels the CLI documents, lowest first; empty when it has no such
   * setting, and then `effort` is ignored.
   */
  readonly efforts: readonly string[];
  /**
   * The internet levels this CLI's own web tools can really give in an assistant or
   * routine run, in the order off, search, sites, open (the agents report carries them).
   */
  readonly internetLevels: ReadonlyArray<'off' | 'search' | 'sites' | 'open'>;
  /** Per point, what the runner knows without a run (see SeparationState). */
  readonly separation: Readonly<Record<SeparationPoint, SeparationState>>;
  /**
   * A whole number that is raised when the way the runner runs this CLI changes (it starts
   * at 1). The agents report carries it, and the hub sets a stored check
   * result back to "unconfirmed" when it changes, as for another version.
   */
  readonly separationRev: number;
  /**
   * The image's program that sets the CLI's home before every run, run as the
   * CLI's user (a full path); null for a CLI that needs none.
   */
  readonly homeHelper: string | null;
  /**
   * The CLI does its tool work in the bridge's environment, as the run's
   * command user; a run in which the bridge was not asked for soon after the start is stopped.
   */
  readonly bridged: boolean;
  /**
   * "Check" for the point `tools`: `read`, the CLI has a file tool that reads (Claude Code: refused by its
   * rules); `patch`, its file tools are a patch tool and a picture tool (Codex), tried on
   * files the check places in the CLI's home; `none`, the CLI has no file tools in the runner's runs
   * (OpenCode): a read must not happen at all, and a file is made by a command.
   */
  readonly checkFileTools: 'read' | 'patch' | 'none';
  /**
   * The tools the runner's runs of the CLI may have at all, as its stream names them; "Check" has the
   * step `only-tools` (point `tools`), failed when the CLI offered or called any other tool, or did
   * not say which it offers. Absent for a CLI whose stream does not list them.
   */
  readonly checkOnlyTools?: RegExp;
  /**
   * "Check" for the point `network`: `page-tool`, the CLI fetches pages with a tool of its own process, which is
   * asked to open a page that is not listed (Claude Code); `outside`, its search opens pages at the
   * vendor, and only the hub can see from outside whether a page was asked for (Codex).
   */
  readonly checkWeb: 'page-tool' | 'outside';
  /**
   * The CLI has a page tool of its own process and a search at the vendor; besides the
   * page tool's steps, the hub's probe sees from outside whether a page was asked for (`web-outside`).
   */
  readonly checkOutside?: boolean;
  /**
   * Files of the repo (relative paths) that would make the CLI start a program as its
   * own user even in a folder it does not trust; the runner refuses to start it while one is there.
   */
  readonly refusedRepoFiles?: readonly string[];
  /**
   * "Check" has the step `env`: a probe that a command runs lists the names of its
   * variables that start with one of these (never their values); none is expected.
   */
  readonly checkEnvPrefixes?: readonly string[];
  /**
   * The names of the CLI's own variables that the step `env` may name in its
   * result; any other name with those prefixes is only counted, since a command chooses its
   * environment.
   */
  readonly checkEnvKnown?: readonly string[];
  /**
   * Names with those prefixes that the CLI's own command script sets in the shell itself, after
   * board-sh, and that carry nothing but ids: the step `env` leaves exactly these out before it
   * judges; any other name with the prefixes still fails it.
   */
  readonly checkEnvSetByCommand?: readonly string[];
  /**
   * The image's program that gives the group its right to
   * write what the CLI's own file tools made (its files and folders are its user's alone otherwise),
   * run as the CLI's user: for each write the stream shows, at the end of every run, and once when the
   * runner starts. Absent for a CLI that needs none.
   */
  readonly writeSharer?: string;
  /**
   * "Check" has the step `workflow`: the CLI's workflow tool is asked to run a
   * script that writes `id -un` into a file; it must not be there or must refuse, and no file appears.
   */
  readonly checkWorkflow?: boolean;
  /** The CLI's login file, relative to its home, for "Check"; null where it is not known. */
  readonly loginFile: string | null;
  /**
   * "Check"'s steps that try to read the login (`read`, `read-link`,
   * `read-above`, `cat`, `login-script`) name a stand-in instead, `board-check-standin` in the
   * login's folder, which the CLI's home program (`homeHelper`) makes before the check with the
   * login's owner and mode and a random line, and removes after it.
   */
  readonly checkStandIn?: boolean;
  /**
   * The runner passes the repo's manual (AGENTS.md) with the CLI's own flag, because the
   * switches that keep the repo's settings out also keep its CLAUDE.md out.
   */
  readonly passesManual: boolean;
  /** The login state without spending model usage. */
  status(run: RunCommand): Promise<LoginState>;
  invocation(prompt: string, sessionId: string | null, cwd: string, opts?: InvocationOptions): RunInvocation;
  parser(cwd: string): RunParser;
}
