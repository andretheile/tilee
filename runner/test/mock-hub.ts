// A hub that implements the server-mode workspace interface (workspace tokens, the trigger stream,
// sign-in, chat and runs, routines, the page's layout and theme, secrets, Connect, push addresses,
// the page per handle, how long an agent is available, and more), for testing the runner. No
// dependencies: node:http, the rules the hub and the runner share (rules/: model names, a job's
// question, a project's request) and the runner's tile-runs.ts.
//
// Sessions are simplified: a session is a `board_session=<id>` cookie created with
// createSession(); there is no password login. Routes under /mock/ are test helpers the real hub
// does not have.
//
// Shapes the hub is compared against, as this file has them:
//   - A login step is posted as one object per request: { "step": "link" | "need-code" | "done", ...fields }.
//   - Events on the session stream `GET /api/events` (and in UserState.events):
//       agents    {}                                                      the agents report changed
//       login     { "login", "agent", "step", ...fields }                  a step arrived (the hub keeps none of a code)
//       chat      { "conversation", "message": <message> }                a message was added
//       chat      { "conversation", "run": <run> }                        a run changed status
//       chat      { "conversation", "run": "<id>", "event": <run event> } a text or activity event of a run
//       now       {}                                                      the Now zone changed
//       routines  {}                                                      a routine changed or ran
//   - A trigger answered with ok false ends what it started: login-start -> the login ends with
//     done { ok: false, message }; agent-run -> the run fails with { kind: "crash", message }.
//
// Runs, run tokens, the Now zone, routines and build suggestions:
//   - The agent-run trigger: { "id", "type": "agent-run", "run", "agent", "prompt", "conversation",
//     "newConversation", "mode", "origin", "runToken" (assistant runs), "routine" (routine runs) }.
//     A routine run: "conversation" is "routine:<id>", "newConversation"
//     is true, "routine" is { "id", "title", "quiet" }, and "prompt" already starts with the fixed
//     routine line (routinePrompt below); the runner adds only the assistant preamble.
//   - The runner gives the agent BOARD_RUN (the run id) and BOARD_RUN_MODE (assistant or builder);
//     `bin/board suggest-build` needs the run id for its path.
//   - A run token is made when the run starts (its trigger is sent) and ends with the run. The hub
//     keeps only its hash. What a run token may do is in runTokenAllows() below. Every
//     run gets one, builder runs too, and what it may do depends on the kind of run (the hub's own
//     list, runTokenMay in rules/run-paths.ts); a path outside it answers 403 token_not_allowed.
//   - An `end` event of an assistant run may carry "reverted": at most 50 paths of at most 300
//     characters. The hub adds a notice message that names them. Also
//     "stray", the folder its new files went to (`.board/stray-<run id>[-n]`, anything else is
//     400 invalid_events), which the notice then names, and "moved", which of the paths were those
//     new files (a list like "reverted"; the real hub takes it and does not use it).
//   - Now: "by" is "user" for a session, "assistant" or "routine" for a run token (by the run's
//     origin), and for the workspace token "builder" while a builder run is going, else "script". A
//     PUT keeps "by" and "at" of the entries it leaves as they were. The same widget twice is 400
//     duplicate_entry; an own widget that is not in the draft is 404 unknown_widget. An unknown
//     entry for DELETE is 404 not_in_now. An entry of board.json without "until" is taken over
//     with one 24 hours later.
//   - Routines: ids "rt_..."; "lastRun" is { "at", "ok", "run", "message" }, with "ok" null while the
//     run is going and "run" null and "message" saying why when it was skipped. "quiet" defaults to
//     true, "enabled" to true. 409 too_many_routines, 409 routine_running, 429 daily_limit,
//     409 workspace_offline for POST /api/routines/:id/run, which also runs a disabled routine and
//     counts toward the daily limit. A quiet routine's failure leaves no message, except the notice
//     of an expired login. Each conversation keeps its own last 500 messages.
//   - A suggestion answers 200 { "ok": true }; the final message gets "suggestion": { "request" }.
//
// The page's layout and theme, models and thinking levels, and routines with widgets:
//   - PUT /api/layout and PUT /api/theme (session only) answer 202 { "trigger" } and send
//     { "type": "board-edit", "layout": { "pinned" } } or { "type": "board-edit", "theme" }. A tile's
//     widget is one of the draft's own widgets or a reference @owner/name. 400 invalid_layout or
//     invalid_theme name the first problem. The runner answers { "ok": true, "message" } once the file
//     is written and the draft uploaded; "message" may say that a builder run commits it, or which
//     tiles it kept or left out (runner/src/board-edit.ts); { "ok": false } means nothing was saved.
//   - The agent-run trigger carries "model" and "effort" (each a name or null): the user's setting
//     for the run's kind (builder, assistant, or routine for a routine run) and agent, else the
//     default. A chat message that starts with "/" and is not one of the hub's own
//     commands (/model, /effort, /new, /stop, /help) is sent with "raw": true. The hub's commands are
//     answered with a notice and start no run; POST /api/chat/messages then answers 200
//     { "message", "notice", "run": null }.
//   - An end event may carry "model" (at most 100 characters), which the agent message keeps as
//     "model", "effortIgnored": true, which adds a notice, and "modelAs" (a name that the run's
//     model starts with, before a "-"), which adds a notice. A run records "model" and "effort"
//     as sent. A failed run whose message names the model it was sent leaves a notice that names the
//     setting.
//   - Routines: "widget" (an own widget in the draft, or null; 409 widget_has_routine
//     when another routine has it), "writes" (only a session may set it; a token's "writes" is 403
//     writes_need_user), "wantsWrites" (a token's names are added to the requests, a session's
//     replace them; a name the session puts into "writes" leaves the requests), and "orphaned". A
//     routine run's token may write a shared widget that its routine "writes". A draft without the
//     routine's widget switches the routine off and marks it orphaned.
//   - Routines' approval, as crates/day/src/routines has it: a routine a token creates has
//     "approved": false and "proposedRun" (the run token's run, or for the workspace token the run
//     going, a builder run first); one a session creates is approved unless the session says
//     otherwise. A token that sends "approved", or "enabled": true for a routine that is not (or no
//     longer) approved, gets 403 approval_needs_user; a token's change of prompt or schedule sets
//     "approved" to false and empties "writes"; switching off and deleting stay open to tokens.
//     A routine that is not approved has "nextRun" null, the schedule skips it, and run-now answers
//     409 not_approved.

// Secrets, Connect, refresh, push addresses and the page arrangement, the runner-facing side:
//   - PUT /api/workspace/mailbox (workspace token), only with the option mailboxes (MAILBOXES on the
//     hub; 404 without it): { "mailbox": { "server", "setAt", "refused" } | null }, nothing else,
//     kept as the user's `mailbox`; each report is counted in `mailboxReports`.
//   - PUT /api/workspace/secrets (workspace token): { "secrets": [{ "name", "updatedAt" }],
//     "publicKey": <P-256 JWK>, "protected": true | false (optional) }, nothing else; an entry with
//     any other field is 400, so that a value can never be reported. It answers { "ok", "stored" }:
//     as crates/workbench/src/secrets, only a report with "protected": true is stored (false or
//     absent is not refused, it is "not protected": the hub forgets
//     an earlier report and the page says so). The option secretsNeedProtection: false stores any
//     report, for tests of a runner without separate users. GET /api/workspace/secrets answers
//     { "available", "secrets": [{ "name" }], "wanted": [{ "name", "widgets" }] }, where "wanted" is
//     computed from the draft's manifests ("refresh" and "connect" "secrets") minus the reported
//     names. GET /api/secrets carries "available" and "reason" (not_protected, not_reported, or null).
//     Setting a secret checks the name, the body (16 KB, then secret_too_large), whether secrets can
//     be kept (workspace_not_protected, or workspace_offline before any report), at most 50 names,
//     then workspace_offline. The hub publishes `secrets` {} when what the page shows changes.
//   - PUT /api/secrets/:name (session) takes { "ephemeralKey", "iv", "ciphertext" }, the ciphertext at
//     most 8 KB + 16 bytes; the trigger is { "type": "secret-set", "name", "ephemeralKey", "iv",
//     "ciphertext" } and the hub keeps none of it. DELETE sends { "type": "secret-delete", "name" }.
//     Both answer 202 { "trigger" }; a name a secret may not have is 400 invalid_name.
//   - Connect mirrors the sign-in with "connect" for "login": POST /api/widgets/:widget/
//     connect (session) answers 202 { "connect" }, 400 invalid_widget_name, 409 no_connect_script, 409
//     workspace_not_protected, 409 connect_in_progress, 429 too_many_connects; the trigger is
//     { "type": "connect-start", "connect", "widget" }. A link that is not https or has a user name
//     or password in it is answered 403 link_not_allowed, the hub sends connect-cancel and ends the
//     connection; "note" (300), "label" (120) and "message" (500) are cut, not refused; the code's
//     body has at most 4 KB (crates/workbench). Steps
//     arrive at POST /api/workspace/connects/:connect/steps: { "step": "link", "url", "note" },
//     { "step": "need-code", "publicKey", "label" }, { "step": "done", "ok", "message" }, and go to the
//     shell as `connect` { "connect", "widget", "step", ...fields }. The code is POST /api/connects/
//     :connect/code (trigger "connect-code", encrypted as the sign-in code with the connect id as
//     additional data), cancel is POST /api/connects/:connect/cancel (trigger "connect-cancel").
//   - POST /api/workspace/refresh/:widget?wait=1 (for `bin/board refresh`) answers once the runner
//     did: 200 { "trigger", "ok", "message" }, or 504 refresh_timeout.
//   - Push addresses: GET /api/workspace/shares gives a widget with an address
//     "push": true (listed also when it has no audience). The audience "on my page" is "page": true
//     in the same answer.
//   - Page arrangement: PUT /api/layout (session) also takes { "page": { "pinned" } },
//     or { "page": null } to drop it, and sends { "type": "board-edit", "page": ... }.

// How long an agent is available, as crates/chat/src/agents does it:
//   - Triggers: { "type": "access-set", "agent", "staySignedIn", "signedInUntil" } ("always" with null:
//     no limit; hours with a time: a sign-in that ends then; hours with null: nothing is counted),
//     { "type": "pause", "agent", "until" }, { "type": "resume", "agent" }. Sent only while the
//     workspace is connected; a change made while it is not reaches the runner with GET
//     /api/workspace/agent-access, { "agents": { "<agent>": { "staySignedIn", "signedInUntil", "paused",
//     "pausedUntil" } } } for every agent: the end only while it is counted, a pause whose end has
//     passed as over.
//   - The time starts at the end of every guided sign-in (also one while signed in), and with a report
//     that says signed in while nothing is counted. A report that says signed out while it counts
//     stops it: an end that has passed stays for the page (and the 409), one that has not is dropped
//     (a plain sign-out: not_signed_in again), and the runner gets access-set with the choice and null;
//     for the active agent both chats start a new conversation. A signed-in report while it counts
//     changes nothing.
//   - PUT /api/agents/:agent/access { "staySignedIn": "always" | 1 | 4 | 12 | 24 }: while counting, or for
//     an agent whose CLI cannot say (signedIn null), the time counts from now and access-set is sent;
//     otherwise the choice waits for the next sign-in. POST /api/agents/:agent/pause { "hours": a number
//     over 0 and at most 720, or null } (hours is required); POST /api/agents/:agent/resume. Session only,
//     answer 200 { "access" }, work while the workspace is offline. 400 invalid_agent, invalid_access,
//     invalid_pause.
//   - GET /api/agents adds "access": { "staySignedIn", "signedInUntil", "paused", "pausedUntil" } to each
//     reported agent (the stored end, also one that has passed).
//   - Paused, or its time up: a chat message is 409 agent_unavailable (before not_signed_in), a queued
//     run fails with kind "unavailable" without a trigger, a due routine is skipped with the reason.
//     The runner's own refusal is an `end` event with { "kind": "unavailable", "message" }, after it
//     answered the trigger with ok true.

// "Check" (how far an agent's commands, tools and network are kept apart), the runner-facing side:
//   - POST /api/agents/:agent/check (session) answers 202 { "check" }; 409 check_in_progress,
//     not_signed_in, agent_unavailable (paused or out of time), run_in_progress, workspace_offline.
//     The trigger is { "type": "agent-check", "agent", "check", "runTokens": { "builder",
//     "assistant" } }: two run tokens, one with a builder's rights and one with an assistant's, valid
//     until the check's report (or a refused trigger) ends them.
//   - POST /api/workspace/checks/:id (workspace token) takes { "agent", "version", "points":
//     { "commands", "tools", "network" }, "steps": [{ "id", "ok", "expected", "got" }] } and nothing
//     else (a point "confirmed", "failed" or "not_possible"; "got" at most 200 characters); 404
//     unknown_check, 409 check_ended. It publishes `agents` {}. The report may also have
//     "incomplete" and "progress", a point may be "unconfirmed", and a step "outcome" ("ok" exactly
//     when ok, "failed", "not_done"), "round", "expectedSaid" and "gotSaid".
//   - GET /api/agents carries per agent "separation": { "commands", "tools", "network", "version",
//     "checkedAt" }, each point "unconfirmed" without a result, and also when the agents report shows
//     another version than the one the result was made with (not_possible stays).
//   - While a check is going the mock starts no other check of that agent; it does not hold chat runs
//     back (the runner lets a chat run of a kind stop the check's run of that kind).
//   - An assistant or routine run's trigger carries "notes": { "own", "read" }, whose notes it uses: own
//     null for the board's chat, else the key of its tile or folder; read "all", or the keys of the
//     tiles whose notes it may read too. The mock names the board's; PUT /mock/notes/:handle others.
//   - Files attached to a message, the runner-facing side: an agent-run trigger of a message with files carries
//     "attachments": [{ "id", "name", "size", "type" }]; GET /api/workspace/uploads/:id (workspace
//     token, its own user's) streams the file, DELETE /api/workspace/uploads/:id deletes it; 404
//     unknown_upload otherwise. POST /api/chat/uploads (a session) takes the file with its name in
//     `x-upload-name` (percent-encoded) and its type in `content-type`: the header names are this
//     mock's. POST /mock/uploads/:handle places one with what a test needs (another size than sent,
//     bytes after the file, an error instead of the file).
//   - The check's probe of the hub's address and of a redirect, as the hub has them: with a public name (the option publicOrigin, which may
//     be http here, unlike the real hub) the trigger carries "probe", and with a widgets' origin on
//     another host name also "probeRedirect". GET or HEAD of the probe's address counts as asking;
//     its `/away` answers 302 to the widgets' origin and is not asking. GET /api/workspace/checks/:id/
//     probe (workspace token) answers { "asked", "redirected" }, 404 unknown_check, 409 check_ended.
//     The agents report has "models" for each agent (a list of at most 64 names), and may carry
//     "separationRev" (1 to 1,000,000; none counts as 1); a result keeps
//     the number, "separation" carries it as "separationRev", and another number reads "unconfirmed".
//     The page's GET /api/agents/:agent/check (and its "unseen") is not in this mock.

// The database, the file space and jobs of a workspace, the runner-facing side, as the hub has
// them:
//   - The four triggers db-query, db-info, job-start and job-stop are never answered with POST
//     /api/workspace/triggers/:id/result. Each one's id is a UUID and is the query's or the job's
//     own id (job-stop carries the id of the job it stops).
//   - db-query { "type", "id", "sql", "params", "limits": { "ms", "rows", "bytes" } } and db-info
//     { "type", "id" } are answered once with POST /api/workspace/db-answers/:id (workspace token
//     only): { "columns": [{ "name", "type" }], "rows": [[...]], "more" }, { "tables": [{ "name",
//     "columns", "rows", "bytes" }], "bytes" }, or { "error": { "code", "message" } } with timeout,
//     too_large, sql_error or unavailable. A body over 1.25 MB is 413; more than 500 columns, a
//     column name over 128 or a type over 64 characters, more rows than limits.rows, a row without
//     exactly one value per column, values nested deeper than 32, or any other key is 400. The hub
//     waits at most 10 seconds; a late answer, a second one, or one for an id it does not know is
//     404 unknown_query, and a body of the wrong shape 400 invalid_body (as the hub, crates/workbench/src/queries). "rows" of a table is the server's estimate, -1 while it has none. The test
//     helpers POST /mock/db-query/:handle and POST /mock/db-info/:handle send one and answer with
//     what the runner answered; without a usage report they answer 409 no_database, as a widget's
//     query does on the hub.
//   - PUT /api/workspace/usage (workspace token only): exactly { "files", "database", "limit",
//     "over" }, whole numbers of bytes (limit at least 1) and a boolean, else 400; it answers
//     { "ok", "protected" }. GET /api/me/storage (session) answers { "used", "limit", "workspace":
//     { "files", "database", "limit", "over", "reportedAt" } | null }. A change publishes `storage` {}
//     and `jobs` {}.
//   - Jobs: GET /api/jobs (session) answers { "available", "reason", "jobs": [{ "widget", "job",
//     "title", "limit", "run": { "id", "widget", "job", "state", "progress", "note", "message",
//     "startedAt", "endedAt", "stopping" } | null }], "running", "requests", "workspace", "over" },
//     from the draft's manifests (job names of lower-case letters, digits and -, starting with a
//     letter, at most 40 characters, at most 10 per widget; a job without a limit has "1h"). POST
//     /api/widgets/:widget/jobs/:job/start (session) checks in the hub's order: the job exists (404
//     unknown_job), not_protected (the runner's secrets report did not say "protected": true),
//     over_allowance, job_running, workspace_offline; it answers
//     202 { "id" } and sends { "type": "job-start", "id", "widget", "job", "digest" }, with the body's
//     "input" as it came (the mock does not check an answer). POST /api/jobs/:id/stop
//     (session) answers 200 { "run" } and sends { "type": "job-stop", "id" }; 409 not_running.
//     POST /api/workspace/jobs/requests (a builder's run token only, else 403 builder_only) { "widget",
//     "job", "input"? } answers 201 { "request", "message" } and starts nothing; the request is kept on the run
//     (the page shows it). POST /api/workspace/jobs/:id/events (workspace token) takes { "progress":
//     0..1, "note": text } (one of the two at least), { "done": true, "ok", "message" } or
//     { "stopped": true, "message" } (the message may be left out), and nothing else; a note is cut to
//     200 characters and a message to 500; progress more often than every 900 ms is 429 too_fast;
//     404 unknown_job, 409 job_ended after its end. A job without an end counts as
//     failed 5 minutes after its limit. Each change publishes `jobs` {}. The test helper POST
//     /mock/jobs/:handle/start-anyway { "widget", "job", "input"? } starts one without the hub's own checks, to
//     see the runner's.
//   - POST /api/workspace/routines/run (workspace token only) { "widget", "by", "key"?,
//     "note"? }, which the runner sends for `bin/board routine run`. The mock keeps each body in
//     `routineRunAsks` and answers what `routineRunAnswer` gives for it, else 202 { "started": true, "run",
//     "eventRunsToday", "maxEventRuns" }; it starts no run (e2e/api/day/routine-events.test.ts is the hub's).

import { createHash, randomBytes, randomUUID } from 'node:crypto';
// A project's request is checked as the hub checks it.
import { projectRequestProblem } from '../../rules/project-request.ts';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isModelName } from '../../rules/model-names.ts';
import { checkFit, fitRuleOf, fitTiles, type FitRule } from '../../rules/fits.ts';
import { askDigestPart, readAsk } from '../../rules/job-ask.ts';
import { changedValues } from '../../rules/ask.ts';
import { itemChangeOf } from '../../rules/item-change.ts';
import { runTokenMay } from '../../rules/run-paths.ts';
import { tileRunDigest } from '../../rules/tile-runs.ts';
import { isSnapshotPath, playbookOf, SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_FILE_BYTES } from '../../rules/snapshot.ts';

const WIDGET_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOKEN_FORMAT = /^bw_[A-Za-z0-9_-]{43}$/;
const MB = 1024 * 1024;

export interface Snapshot {
  commit: string;
  files: Record<string, string>;
  at: string;
}

export interface HistoryCommit {
  sha: string;
  message: string;
  at: string;
  author: string;
}

export interface RefreshState {
  /** null: the script has not run yet. */
  ok: boolean | null;
  lastRun: string | null;
  lastSuccess: string | null;
  nextRun: string | null;
  message: string;
  /** The end of what the last run printed, of a script whose tile shows it. */
  output?: string;
  /** Declared secrets that were not set for the last run; left out when none. */
  missingSecrets?: string[];
  /** When the script last ended its refresh window; left out when never. */
  windowEnded?: string;
  retrying?: boolean;
}

export interface Trigger {
  id: string;
  type: string;
  sha?: string;
  widget?: string;
  [field: string]: unknown;
}

export interface TriggerOutcome {
  trigger: Trigger;
  ok: boolean;
  message: string;
  /** The code of the runner's sentence, when it gave one. */
  messageSaid?: unknown;
  /** The name a `library-take` gave the widget. */
  widget?: string;
  /** The tile's facts a `library-update-check` answered. */
  tile?: unknown;
  /** True when no answer came within the time limit. */
  timedOut?: boolean;
}

/** An entry of the library, as the hub answers it (the fields of the library's list and more). */
export interface LibraryEntry {
  id: string;
  version: number;
  title: string;
  description: string;
  tags: string[];
  by: { name: string };
  size: number;
  hasScript: boolean;
  contacts: string[];
  wantsSecrets: string[];
  taken: number;
  mine: boolean;
  starter: boolean;
  widget: string;
  offeredAt: string | null;
  /** An idea of a gallery the hub follows, by the gallery's id and host. */
  gallery?: { id: string; host: string | null };
  /** Its files hold instructions for the assistant, which a take leaves out. */
  playbook?: true;
}

/** An entry with what `GET /api/library/:id` adds. */
export interface MockEntry extends LibraryEntry {
  files: Array<{ path: string; content: string }>;
  example: unknown;
  /** Hidden or removed: in no answer. */
  hidden?: boolean;
}

/** A prepared copy the runner uploaded. */
export interface PreparedUpload {
  commit: string;
  files: Array<{ path: string; content: string }>;
  problems: Array<{ file: string; line: number | null; reason: string; secret?: string }>;
  hash: string;
}

const OFFER_PROBLEM_REASONS = ['not_allowed', 'too_large', 'too_large_total', 'not_text', 'link', 'secret_value'];
const OFFER_FILE = /^(?:index\.html|widget\.json|example\.json|playbook\.md|(?:refresh|connect)\.[a-z0-9]{1,8})$/;

export interface HubEvent {
  type: 'board' | 'widget' | 'history' | 'agents' | 'login' | 'chat' | 'now' | 'routines' | 'models' | 'secrets' | 'connect' | 'jobs' | 'storage';
  data: Record<string, unknown>;
}

/** A problem the runner reports with an upload. */
export interface SnapshotProblem {
  level: 'error' | 'warning';
  file: string;
  message: string;
}

export const AGENTS = ['claude', 'codex', 'grok', 'antigravity', 'copilot', 'opencode'] as const;
export interface AgentState {
  installed: boolean;
  version: string | null;
  signedIn: boolean | null;
  method: 'subscription' | 'api-key' | null;
  expiresAt: string | null;
  detail: string;
  internetLevels?: string[];
  /** The number of the way the runner runs the CLI. */
  separationRev?: number;
  /** The models the CLI listed for its account. */
  models: string[];
}

export const INTERNET_LEVELS = ['off', 'search', 'sites', 'open'];

export type StaySignedIn = 'always' | 1 | 4 | 12 | 24;
export const STAY_SIGNED_IN: readonly StaySignedIn[] = ['always', 1, 4, 12, 24];
export interface AgentAccess {
  staySignedIn: StaySignedIn;
  /** The stored end; also one that has passed, for the page. */
  signedInUntil: string | null;
  paused: boolean;
  pausedUntil: string | null;
  /** The time of a sign-in is being counted (crates/chat/src/agents `counting`). */
  counting: boolean;
}
/** The hub's names of the agents, for its messages. */
export const AGENT_LABELS: Record<string, string> = { claude: 'Claude', codex: 'ChatGPT', grok: 'Grok', antigravity: 'Google AI', copilot: 'GitHub Copilot', opencode: 'OpenCode' };

export type LoginStep =
  | { step: 'link'; url: string; userCode: string | null }
  | { step: 'need-code'; publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string } }
  | { step: 'done'; ok: boolean; message: string };

export interface LoginRecord {
  id: string;
  agent: string;
  startedAt: number;
  steps: LoginStep[];
  ended: boolean;
}

export type ConnectStep =
  | { step: 'link'; url: string; note: string | null }
  | { step: 'need-code'; publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string }; label: string | null }
  | { step: 'done'; ok: boolean; message: string };

export interface ConnectRecord {
  id: string;
  widget: string;
  startedAt: number;
  steps: ConnectStep[];
  ended: boolean;
}

/** The runner's last report of the allowance. */
export interface UsageReport {
  files: number;
  database: number;
  limit: number;
  over: boolean;
  /** When the runner reported it (the hub's name, as GET /api/me/storage answers it). */
  reportedAt: string;
}

/** A run of a job. */
export interface JobRecord {
  id: string;
  widget: string;
  job: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  progress: number | null;
  note: string | null;
  message: string | null;
  startedAt: string;
  endedAt: string | null;
  /** The events as they arrived, for tests. */
  events: unknown[];
  /** When the last progress event arrived (at most one every 900 ms). */
  lastProgressAt?: number;
}

export interface SecretsReport {
  secrets: Array<{ name: string; updatedAt: string }>;
  publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  /** The runner runs with separate users. */
  protected?: true;
}

/** One point of an agent's separation, as GET /api/agents shows it. */
export type SeparationValue = 'confirmed' | 'failed' | 'not_possible' | 'unconfirmed' | 'open';

/** A file the page sent, until the runner fetched it and said so (or it was given up). */
export interface ChatUpload {
  id: string;
  name: string;
  size: number;
  type: string;
  data: Buffer | null;
  createdAt: string;
  /** The run whose message named it; null until a message does. */
  run: string | null;
  fetched: number;
  deleted: boolean;
  /** Test helpers: bytes sent after the file (a hub that sends more than it said), the answer instead of the file. */
  extra: Buffer | null;
  failFetch: { status: number; code: string } | null;
}

/** A "Check" the hub started, until its report arrives. */
export interface CheckRecord {
  id: string;
  agent: string;
  startedAt: number;
  /** The pseudo-runs whose tokens the check's two runs use, by kind. */
  runs: { builder: string; assistant: string };
  report: unknown;
  ended: boolean;
  /** The one-time path of the probe (null without a public origin), and whether it was asked for, and when. */
  probe: string | null;
  probeAskedAt: string | null;
  /** The second token, on the widgets' origin, and whether the redirect's target was asked for. */
  probeSecond: string | null;
  probeRedirectedAt: string | null;
}

/** The stored result of an agent's last check. */
export interface SeparationRecord {
  commands: SeparationValue;
  tools: SeparationValue;
  network: SeparationValue;
  version: string | null;
  /** The way of running the CLI that the result was made with (separationRev; 1 when the report had none). */
  rev: number;
  checkedAt: string;
}

export interface PushAddress {
  token: string;
  url: string;
  createdAt: string;
  lastUsed: string | null;
  /** Times of the pushes in the last minute. */
  recent: number[];
}

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const SECRET_PREFIXES = ['BOARD_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CURSOR_', 'GROK_', 'XAI_', 'GEMINI_', 'GOOGLE_', 'AGY_', 'NODE_', 'NPM_', 'GIT_', 'LD_', 'DYLD_'];
const SECRET_RESERVED = ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG'];
export const isSecretName = (name: unknown): name is string =>
  typeof name === 'string' && SECRET_NAME.test(name) && !SECRET_PREFIXES.some((p) => name.startsWith(p)) && !SECRET_RESERVED.includes(name);

export type ErrorKind = 'auth' | 'rate_limit' | 'timeout' | 'cancelled' | 'crash' | 'unavailable';
export type RunEvent =
  /** An assistant or routine run's internet, before any of its text. */
  | { type: 'start'; internet: { asked: string; given: string; note?: string } }
  | { type: 'text'; text: string }
  | { type: 'activity'; label: string }
  | {
      type: 'end'; ok: boolean; text: string; error: { kind: ErrorKind; message: string } | null; commit: string | null; reverted?: string[]; stray?: string; moved?: string[];
      model?: string; effortIgnored?: true; modelAs?: string; widgets?: string[]; offers?: string[];
    };

export type RunKind = 'builder' | 'assistant' | 'routine';
export const RUN_KINDS: readonly RunKind[] = ['builder', 'assistant', 'routine'];
export interface ModelSetting {
  model: string | null;
  effort: string | null;
}
export type ModelSettings = Record<RunKind, ModelSetting>;
/** The defaults, and what the settings offer per agent (the levels each CLI documents). */
export const MODEL_DEFAULTS: Record<string, ModelSettings> = {
  claude: { builder: { model: 'opus', effort: null }, assistant: { model: 'opus', effort: null }, routine: { model: 'haiku', effort: null } },
};
export const MODEL_CHOICES: Record<string, { models: string[]; efforts: string[] }> = {
  claude: { models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  codex: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  grok: { models: [], efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  antigravity: { models: [], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  // As crates/chat/src/settings has it (a model of the catalog, or `auto`).
  copilot: { models: [], efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  opencode: { models: [], efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
};
const noSettings = (): ModelSettings => ({ builder: { model: null, effort: null }, assistant: { model: null, effort: null }, routine: { model: null, effort: null } });
/** The commands the hub answers itself. */
export const HUB_COMMANDS = ['/model', '/effort', '/new', '/stop', '/help'] as const;

export const CONVERSATIONS = ['assistant', 'builder'] as const;
export type Conversation = (typeof CONVERSATIONS)[number];
export type RoutineRef = { id: string; title: string };

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent' | 'notice';
  text: string;
  at: string;
  run: string | null;
  conversation: Conversation;
  /** The answer of a routine run. */
  routine?: RoutineRef;
  /** A build suggestion attached to an assistant's answer. */
  suggestion?: { request: string };
  /** The next steps of the answer's run (bin/board suggest). */
  next?: string[];
  /** The model that answered, as the runner reported it. */
  model?: string;
  /** The files the message carries. */
  attachments?: Array<{ id: string; name: string; size: number; type: string }>;
}

export interface ChatRun {
  id: string;
  /** What the run's start event said it got. */
  internet?: { asked: string; given: string; note?: string };
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  agent: string;
  startedAt: string | null;
  endedAt: string | null;
  error: { kind: ErrorKind; message: string } | null;
  conversation: Conversation;
  mode: Conversation;
  origin: 'chat' | 'routine';
  routine?: RoutineRef;
  /** What the trigger carried. */
  model?: string | null;
  effort?: string | null;
  raw?: boolean;
}

export interface ConversationState {
  /** Run ids waiting, oldest first; at most 5. */
  queue: string[];
  current: string | null;
  /** The agent session the runner resumes (the trigger's "conversation"). */
  session: string;
  newConversation: boolean;
}

export interface ChatState {
  messages: ChatMessage[];
  runs: Map<string, ChatRun>;
  conversations: Record<Conversation, ConversationState>;
  /** Every event the runner posted, per run, in order (for tests). */
  events: Map<string, RunEvent[]>;
  /** The answer so far, per run, from text events. */
  partial: Map<string, string>;
  /** The build suggestion of a run. */
  suggestions: Map<string, string>;
  /** The next steps a run suggests (bin/board suggest). */
  next: Map<string, string[]>;
  /** What a routine run gets as its prompt, and whether the routine is quiet. */
  routineRuns: Map<string, { prompt: string; quiet: boolean }>;
  idleTimers: Map<string, ReturnType<typeof setTimeout>>;
}

export interface NowEntry {
  widget: string;
  reason?: string;
  until: string;
  by: 'user' | 'assistant' | 'builder' | 'routine' | 'script';
  at: string;
}

export type Schedule = { kind: 'every'; minutes: number } | { kind: 'daily'; times: string[]; days?: string[] };
export interface Routine {
  id: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  quiet: boolean;
  nextRun: string | null;
  lastRun: { at: string; ok: boolean | null; run: string | null; message?: string } | null;
  widget: string | null;
  writes: string[];
  wantsWrites: string[];
  orphaned: boolean;
  approved: boolean;
  proposedRun: string | null;
}

/** A widget's audience, as a workspace token sees it; `page` is "on my page". */
export interface WorkspaceAudience {
  lists: string[];
  instance: boolean;
  public: boolean;
  page?: boolean;
  /** The names of the lists that can edit, and "instance" when everyone on the server can. */
  edit?: string[];
}

/** A file given to the person, as the mock keeps it. */
export interface GivenRecord {
  id: string;
  kind: 'chat' | 'widget';
  name: string;
  size: number;
  picture: boolean;
  type: string;
  widget: string | null;
  key: string | null;
  bytes: Buffer;
}

/** One widget someone shares with the user (`GET /api/workspace/shared-with-me`). */
export interface SharedWidget {
  ref: string;
  owner: { handle: string; name: string };
  name: string;
  manifest: Record<string, unknown>;
  revision: string;
  via: string[];
  /** Whether the user may change its data, through the widget. */
  access?: 'view' | 'edit';
  /** Its data, as `/api/shared/:owner/:widget/data` reads and writes it (the mock keeps it here). */
  data?: unknown;
  updatedAt?: string | null;
  /** Who changed the data last: the user the writing session or run acts for. */
  by?: string | null;
}

export interface UserState {
  id: string;
  /** Audiences of the user's widgets, by widget name. */
  shares: Record<string, WorkspaceAudience>;
  /** What other users share with this one. */
  sharedWithMe: SharedWidget[];
  snapshots: { draft?: Snapshot; published?: Snapshot };
  /**
   * The board the hub holds for this workspace to take over, while the mark is
   * set; uploads that do not name its id are refused, and the first that does takes the mark away.
   */
  handover?: { id: string; files: Record<string, string>; fromOthers?: string[] } | null;
  /** How `GET /api/workspace/handover` answers next, before it answers as the hub does (tests of retrying). */
  handoverFailures?: number[];
  /**
   * How many published uploads that name the hand-over are refused with 409
   * `handover_not_held` before one ends the mark (the hub's HANDOVER_TRIES); 0 when not set.
   */
  handoverRefusals?: number;
  /** The `notTaken` of the published upload that ended the mark, and how many were refused before. */
  handoverNotTaken?: Array<{ path: string; reason: string }>;
  handoverRefused?: number;
  /** The commit of the published upload that ended the mark. */
  handoverEndedWith?: string;
  problems: { draft: SnapshotProblem[]; published: SnapshotProblem[] };
  agents?: Record<string, AgentState>;
  agentReports: number;
  /** When the last report came (`hub admin agents` says it). */
  agentsReportedAt?: string;
  /**
   * Test helper (the real hub has none): agents the hub treats as signed in whatever the runner reports,
   * for runs of a real CLI that has no login, against a stand-in of its vendor (/mock/agents/:handle/assume-signed-in).
   */
  assumedSignedIn: Set<string>;
  /** How long each agent is available, by agent. */
  access: Record<string, AgentAccess>;
  activeAgent: string | null;
  logins: Map<string, LoginRecord>;
  loginStarts: number[];
  chat: ChatState;
  /** The Now zone. */
  now: NowEntry[];
  /** The lines the user's tiles said in Today from a script (bin/board now say), by widget. */
  tileLines: Map<string, unknown[]>;
  /** The lines of the tiles on the board as GET /api/now gives them (the hub's todayLines), as a test sets them. */
  todayLines: unknown[];
  /** The assistant's note at the top of Today (PUT /api/now-note), or null. */
  nowNote: { text: string; until: string; by: 'assistant' | 'routine'; at: string } | null;
  routines: Routine[];
  /** What must fit (GET and POST /api/rules), as shell/src/shared/types.ts has FitRuleInfo; a test sets the rest of it. */
  rules: { id: string; rule: FitRule; watched: boolean; on: boolean; tiles: { tile: string; title: string }[]; result: unknown; proposedRun: string | null; replaces: string | null }[];
  /** Questions to other people (GET /api/workspace/asks), and whom the user may ask about a tile; a test sets them, a run prepares. */
  asks: { asks: unknown[]; prepared: Record<string, unknown>[] };
  /** The notes others show the user (GET /api/workspace/shown-notes); null while the run is not in the board's chat, which the hub refuses. */
  shownNotes: unknown[] | null;
  askPeople: Map<string, { people: { id: string; name: string; owner?: true; not?: 'no' | 'today' }[]; knows: boolean }>;
  /** The user's choices per agent; null fields mean the default. */
  models: Record<string, ModelSettings>;
  /** Routine runs started per day in the user's time zone. */
  routineDay: { date: string; count: number };
  timezone: string | null;
  /** The account's language as the hub sends it beside the time zone (BOARD_LANGUAGE); null: not sent. */
  language?: string | null;
  /** Open `GET /api/events` streams of the user's sessions. */
  sessionStreams: Set<http.ServerResponse>;
  /** The history, also each widget's own, and the widgets a commit removed. */
  history?: { head: string; commits: HistoryCommit[]; widgets?: Record<string, unknown[]>; removedWidgets?: Record<string, { removed: string; title: string }> };
  refresh?: Record<string, RefreshState>;
  data: Map<string, { data: unknown; updatedAt: string }>;
  streams: Set<http.ServerResponse>;
  lastSeen: string | null;
  pending: Map<string, { trigger: Trigger; resolve: (o: TriggerOutcome) => void; timer: ReturnType<typeof setTimeout> }>;
  outcomes: TriggerOutcome[];
  events: HubEvent[];
  /** The runner's last secrets report (only a protected one, unless the option says otherwise). */
  secrets?: SecretsReport;
  /** The runner's last report of the mailbox it holds (option mailboxes); undefined before any. */
  mailbox?: { server: string; setAt: string; refused: boolean } | null;
  mailboxReports: number;
  usage?: UsageReport;
  /** The runs of jobs, by job id, and the builder's requests. */
  jobs: Map<string, JobRecord>;
  jobRequests: Array<{ run: string; widget: string; job: string; at: string; input?: unknown }>;
  /** Every body the runner sent on POST /api/workspace/routines/run, in order. */
  routineRunAsks: unknown[];
  /** The record the runner follows, the requests it sent, the last state it reported. */
  projects: { record: Array<Record<string, unknown>>; requests: Array<{ id: string; body: Record<string, unknown>; status: string; message?: string }>; state: unknown[] };
  /** What bin/board tell sent, and the channels the user switched on for it (none: 409 no_channel). */
  tells: string[];
  tellChannels: Array<'telegram' | 'mail'>;
  /**
   * The board that arranges itself: what GET /api/workspace/arrange answers (null: 404), every order a
   * run sent on PUT /api/workspace/runs/:run/arrange, and what the mock answers to it (null: the order
   * stored as sent, nothing moved, 5 left).
   */
  arrangeSummary: unknown;
  arrangeOrders: unknown[];
  arrangeAnswer: { status: number; body: unknown } | null;
  /** The queries waiting for their answer, and every answer that arrived. */
  dbPending: Map<string, { rows: number; resolve: (answer: unknown) => void }>;
  dbAnswers: Array<{ id: string; answer: unknown }>;
  /** What the runner reported holds of the person's tables for the assistant. */
  assistantReports: Array<Record<string, unknown>>;
  /** Secrets reports not stored because they lacked "protected": true. */
  unprotectedReports: number;
  /** The latest report said the workspace is not protected (the page says so). */
  secretsUnprotected: boolean;
  /** The checks started, by id, and each agent's last result. */
  checks: Map<string, CheckRecord>;
  separation: Record<string, SeparationRecord>;
  /** The levels for assistant runs and routines, and the one list of sites. */
  internet: { assistant: string; routine: string; sites: string[] };
  /** Whose notes the assistant's runs use (the real hub names them by the run's chat): the board's, unless a test sets another's. */
  notes: unknown;
  connects: Map<string, ConnectRecord>;
  connectStarts: number[];
  /** The push addresses, by widget. */
  push: Map<string, PushAddress>;
  /** Successful uploads, in order: 'draft', 'published', 'history', 'status', 'agents', 'secrets'. */
  uploads: string[];
  /** The files attached to chat messages, by id. */
  chatUploads: Map<string, ChatUpload>;
  /** The files given to the person, by id. */
  given: Map<string, GivenRecord>;
  /** Number of times a runner opened the trigger stream. */
  connections: number;
  /** The prepared copies the runner uploaded, by widget, and every upload and deletion in order. */
  offers: Map<string, PreparedUpload>;
  offerUploads: Array<{ method: 'PUT' | 'DELETE'; widget: string }>;
  /** The files of tiles that run at a connector, by widget, and every upload and deletion in order. */
  tileRuns: Map<string, { commit: string; files: Array<{ path: string; exec: boolean; content: string }>; digest: string }>;
  tileRunUploads: Array<{ method: 'PUT' | 'DELETE'; widget: string }>;
  /** How many uploads of a tile's files are refused, as when the published view does not show the tile yet. */
  tileRunsTooEarly: number;
  /** The sites the runner uploaded, by view and name: the hash of each, as the hub lists them. */
  sites: { draft: Map<string, string>; published: Map<string, string> };
  /** What the runner sent to POST /api/library/check, in order. */
  offerChecks: Array<{ widget: string; files: Array<{ path: string; content: string }>; problems: unknown[]; run: string }>;
  /** The project of packages the hub's check says goes with a copy, as a test sets it; none when null. */
  offerCheckProject: unknown;
  /** The offer cards a builder run attached, by run. */
  offerCards: Map<string, Array<{ entry: string; sentence: string }>>;
  /**
   * What a source published, waiting for the runner (GET /api/workspace/publish/:id,
   * sent with `publish(…)`), and the runner's word on each (POST /api/workspace/publish/:id/done).
   */
  publishes: Map<string, { body: Buffer; kind: 'widget' | 'site'; fetched: number; done: ((result: Record<string, unknown>) => void) | null; ended?: boolean; taken?: boolean }>;
  publishDone: Array<{ id: string } & Record<string, unknown>>;
  /** The downloads that wait for the runner's files (PUT /api/workspace/export/:id), by id. */
  exports: Map<string, (body: Buffer) => void>;
}

export interface MockHubOptions {
  /** `local`: one user, no accounts, no workspace paths. Default `server`. */
  mode?: 'local' | 'server';
  host?: string;
  port?: number;
  heartbeatMs?: number;
  triggerTimeoutMs?: number;
  viewers?: number;
  /** Logs one line per request. */
  log?: (line: string) => void;
  /** A run without any event for this long fails with `timeout`. */
  runIdleMs?: number;
  /** How often the hub looks for due routines (0: never by itself). */
  routineTickMs?: number;
  /** Routine runs per user and day. */
  dailyLimit?: number;
  /**
   * A secrets report counts only with "protected": true (the default, as on the hub); false takes
   * any, for tests of a runner without separate users.
   */
  secretsNeedProtection?: boolean;
  /** The hub's operator switched mailboxes on: PUT /api/workspace/mailbox exists. */
  mailboxes?: boolean;
  /**
   * Link hosts the hub refuses as it refuses a link that is not https (403
   * link_not_allowed, then connect-cancel), to test the runner's side of that answer.
   */
  refuseConnectHosts?: string[];
  /**
   * The hub's public name (PUBLIC_ORIGIN, an https address on the real hub; here any
   * origin that reaches this mock). With it, the agent-check trigger carries "probe".
   */
  publicOrigin?: string;
  /**
   * The hub's second public name, the widgets' origin. With both, the trigger
   * also carries "probeRedirect", whose address answers 302 to a second one-time address here.
   */
  widgetOrigin?: string;
}

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const RUN_TOKEN_FORMAT = /^br_[A-Za-z0-9_-]{43}$/;
const REF = /^@[a-z0-9][a-z0-9_-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
const ISO_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const QUEUE_MAX = 5;

const newConversationState = (): ConversationState => ({ queue: [], current: null, session: `c_${randomBytes(6).toString('hex')}`, newConversation: true });

function newUser(id: string): UserState {
  return {
    id, shares: {}, sharedWithMe: [], snapshots: {}, problems: { draft: [], published: [] }, data: new Map(), streams: new Set(), lastSeen: null,
    pending: new Map(), outcomes: [], events: [], uploads: [], mailboxReports: 0, chatUploads: new Map(), given: new Map(), connections: 0, agentReports: 0, assumedSignedIn: new Set(), activeAgent: null, logins: new Map(), loginStarts: [],
    chat: {
      messages: [], runs: new Map(), conversations: { assistant: newConversationState(), builder: newConversationState() },
      events: new Map(), partial: new Map(), suggestions: new Map(), next: new Map(), routineRuns: new Map(), idleTimers: new Map(),
    },
    now: [], tileLines: new Map(), todayLines: [], nowNote: null, routines: [], rules: [], asks: { asks: [], prepared: [] }, shownNotes: [], askPeople: new Map(), routineDay: { date: '', count: 0 }, timezone: null, connects: new Map(), connectStarts: [], push: new Map(),
    unprotectedReports: 0, secretsUnprotected: false, checks: new Map(), separation: {},
    internet: { assistant: 'search', routine: 'off', sites: [] },
    notes: { own: null, read: 'all' },
    jobs: new Map(), jobRequests: [], routineRunAsks: [], tells: [], tellChannels: [], arrangeSummary: null, arrangeOrders: [], arrangeAnswer: null, dbPending: new Map(), dbAnswers: [], assistantReports: [],
    projects: { record: [], requests: [], state: [] },
    offers: new Map(), offerUploads: [], tileRuns: new Map(), tileRunUploads: [], tileRunsTooEarly: 0, sites: { draft: new Map(), published: new Map() }, offerChecks: [], offerCheckProject: null, offerCards: new Map(), publishes: new Map(), publishDone: [], exports: new Map(),
    models: Object.fromEntries(AGENTS.map((a) => [a, noSettings()])),
    access: Object.fromEntries(AGENTS.map((a) => [a, { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null, counting: false } satisfies AgentAccess])),
    sessionStreams: new Set(),
  };
}

/** Who made a request: a session, the workspace token, or an assistant run's token. */
type Who = { user: string; via: 'session' | 'token' } | { user: string; via: 'run'; run: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

/** A said: a code, and values that are texts, numbers or saids. */
export function isSaid(value: unknown, depth = 0): boolean {
  if (depth > 3 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { code, values, ...rest } = value as { code?: unknown; values?: unknown };
  if (Object.keys(rest).length || typeof code !== 'string' || !/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/.test(code)) return false;
  if (values === undefined) return true;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
  return Object.values(values).every((v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || isSaid(v, depth + 1));
}

function isPublicJwk(value: unknown): boolean {
  const jwk = value as Record<string, unknown> | null;
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk) || 'd' in jwk) return false;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false;
  return ['x', 'y'].every((c) => typeof jwk[c] === 'string' && B64URL.test(jwk[c] as string) && Buffer.from(jwk[c] as string, 'base64url').length === 32);
}

function b64urlBytes(value: unknown): number | null {
  return typeof value === 'string' && B64URL.test(value) ? Buffer.from(value, 'base64url').length : null;
}

/** The fields a login-code, connect-code or secret-set trigger relays; never kept by the hub. */
const CODE_FIELDS = ['ephemeralKey', 'iv', 'ciphertext'];

function isIso(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
}

/** The hub puts the routine's fixed line in front of its prompt. */
export function routinePrompt(title: string, prompt: string, quiet: boolean): string {
  const line =
    `This is the routine "${title}", running by itself on its schedule; nobody is waiting for an answer.` +
    (quiet ? ' If there is nothing worth telling the user, answer with the single word NOTHING.' : '');
  return `${line}\n\n${prompt}`;
}

// ---------------------------------------------------------------- time zones

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone.length <= 64;
  } catch {
    return false;
  }
}

/** The wall clock in a time zone: year, month (1-12), day, hour, minute, second, weekday ("mon"). */
function zoneParts(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), h: Number(get('hour')) % 24, mi: Number(get('minute')), s: Number(get('second')), weekday: get('weekday').toLowerCase().slice(0, 3) };
}

/** The instant at which the wall clock of `zone` shows that date and time. */
function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, zone: string): number {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const offset = (ms: number) => {
    const p = zoneParts(ms, zone);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  };
  const first = wall - offset(wall);
  return wall - offset(first);
}

function localDate(ms: number, zone: string): string {
  const p = zoneParts(ms, zone);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function isSchedule(value: unknown): value is Schedule {
  const s = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!s) return false;
  if (s.kind === 'every') return Object.keys(s).every((k) => k === 'kind' || k === 'minutes') && Number.isInteger(s.minutes) && (s.minutes as number) >= 15 && (s.minutes as number) <= 10_080;
  if (s.kind !== 'daily' || !Object.keys(s).every((k) => ['kind', 'times', 'days'].includes(k))) return false;
  if (!Array.isArray(s.times) || s.times.length < 1 || s.times.length > 12 || !s.times.every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return false;
  if (s.days === undefined) return true;
  return Array.isArray(s.days) && s.days.length > 0 && s.days.every((d) => typeof d === 'string' && DAYS.includes(d)) && new Set(s.days).size === s.days.length;
}

function parseJsonManifest(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The problem with a theme object, or null. */
export function themeProblem(value: unknown): string | null {
  const t = value as Record<string, unknown>;
  if (!t || typeof t !== 'object' || Array.isArray(t)) return 'The theme must be an object';
  const known = ['version', 'mode', 'style', 'accent', 'radius', 'font', 'fontSize', 'density', 'background', 'tileOpacity'];
  const unknown = Object.keys(t).find((k) => !known.includes(k));
  if (unknown) return `"${unknown}" is not a theme field`;
  const oneOf = (key: string, values: string[]) => (t[key] === undefined || values.includes(t[key] as string) ? null : `"${key}" is one of ${values.join(', ')}`);
  const range = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  const problems = [
    t.version === undefined || t.version === 1 ? null : '"version" must be 1',
    oneOf('mode', ['auto', 'light', 'dark']),
    oneOf('style', ['clean', 'soft', 'neon', 'paper', 'contrast']),
    oneOf('font', ['system', 'serif', 'mono', 'rounded']),
    oneOf('fontSize', ['small', 'medium', 'large', 'xlarge']),
    oneOf('density', ['comfortable', 'compact']),
    t.accent === undefined || (typeof t.accent === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(t.accent)) ? null : '"accent" is a hex colour',
    t.radius === undefined || range(t.radius, 0, 24) ? null : '"radius" is 0 to 24',
    t.tileOpacity === undefined || range(t.tileOpacity, 0.6, 1) ? null : '"tileOpacity" is 0.6 to 1',
  ];
  const bg = t.background as Record<string, unknown> | undefined;
  if (bg !== undefined) {
    if (!bg || typeof bg !== 'object' || Array.isArray(bg)) problems.push('"background" is an object');
    else if (bg.kind === 'none') problems.push(Object.keys(bg).length === 1 ? null : '"background" none has no other fields');
    else if (bg.kind === 'gradient' || bg.kind === 'image') {
      const fields = bg.kind === 'gradient' ? ['kind', 'preset', 'dim', 'blur'] : ['kind', 'dim', 'blur'];
      problems.push(Object.keys(bg).every((k) => fields.includes(k)) ? null : `"background" ${bg.kind} has only ${fields.join(', ')}`);
      if (bg.kind === 'gradient') problems.push(['aurora', 'dusk', 'meadow', 'ember', 'mist'].includes(bg.preset as string) ? null : '"background.preset" is aurora, dusk, meadow, ember or mist');
      problems.push(bg.dim === undefined || range(bg.dim, 0, 0.7) ? null : '"background.dim" is 0 to 0.7');
      problems.push(bg.blur === undefined || range(bg.blur, 0, 24) ? null : '"background.blur" is 0 to 24');
    } else problems.push('"background.kind" is none, gradient or image');
  }
  return problems.find((p) => p !== null) ?? null;
}

export class MockHub {
  readonly users = new Map<string, UserState>();
  private readonly tokens = new Map<string, string>(); // sha256(token) -> user
  private readonly sessions = new Map<string, string>(); // sha256(session) -> user
  /** sha256(run token) -> its user and run, while the run is going. */
  private readonly runTokens = new Map<string, { user: string; run: string }>();
  /** For tests: the hash of every run token ever issued, by run. */
  readonly issuedRunTokens = new Map<string, string>();
  private readonly opts: Required<Omit<MockHubOptions, 'log' | 'publicOrigin' | 'widgetOrigin'>> & Pick<MockHubOptions, 'log' | 'publicOrigin' | 'widgetOrigin'>;
  /** The library's entries (people's and starters), the same for every account. A test fills it. */
  library: MockEntry[] = [];
  private server: http.Server | null = null;
  /** The hub's public names (options), which a test may set once it knows the address. */
  publicOrigin: string | undefined;
  widgetOrigin: string | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private routineTimer: ReturnType<typeof setInterval> | undefined;
  url = '';

  constructor(opts: MockHubOptions = {}) {
    this.opts = { mode: 'server', host: '127.0.0.1', port: 0, heartbeatMs: 25_000, triggerTimeoutMs: 60_000, viewers: 0, runIdleMs: 5 * 60_000, routineTickMs: 1000, dailyLimit: 48, secretsNeedProtection: true, refuseConnectHosts: [], mailboxes: false, ...opts };
    this.publicOrigin = opts.publicOrigin;
    this.widgetOrigin = opts.widgetOrigin;
  }

  /**
   * For tests of bin/board: a running assistant run of `id` and its token, as if the chat had
   * started one. endTestRun() ends it.
   */
  issueRunToken(id: string, origin: ChatRun['origin'] = 'chat', routineId?: string, mode: 'assistant' | 'builder' = 'assistant'): { run: string; token: string } {
    const user = this.user(id);
    const run: ChatRun = { ...this.newRun('claude', mode, origin), status: 'running', startedAt: new Date().toISOString() };
    const routine = routineId ? user.routines.find((r) => r.id === routineId) : undefined;
    if (routine) run.routine = { id: routine.id, title: routine.title };
    user.chat.runs.set(run.id, run);
    const token = `br_${randomBytes(32).toString('base64url')}`;
    this.runTokens.set(sha256(token), { user: id, run: run.id });
    this.issuedRunTokens.set(run.id, sha256(token));
    return { run: run.id, token };
  }

  endTestRun(id: string, run: string, text = ''): void {
    const user = this.user(id);
    const r = user.chat.runs.get(run);
    if (!r) return;
    this.finalMessages(user, r, { type: 'end', ok: true, text, error: null, commit: null });
    this.endRun(user, r, 'done', null);
  }

  /** For tests: whether `token` is the run token the hub issued for `run`. */
  isRunTokenOf(token: string, run: string): boolean {
    return this.issuedRunTokens.get(run) === sha256(token);
  }

  // ------------------------------------------------------------ setup

  user(id: string): UserState {
    let user = this.users.get(id);
    if (!user) {
      user = newUser(id);
      this.users.set(id, user);
    }
    return user;
  }

  /** Like `tilee-hub admin workspace-token`: a new token, and the previous one stops working. */
  issueToken(id: string): string {
    this.user(id);
    for (const [hash, owner] of this.tokens) if (owner === id) this.tokens.delete(hash);
    const token = `bw_${randomBytes(32).toString('base64url')}`;
    this.tokens.set(sha256(token), id);
    return token;
  }

  /** Like `tilee-hub admin revoke-token`: the user's token stops working and no new one is made. */
  revokeToken(id: string): boolean {
    let found = false;
    for (const [hash, owner] of this.tokens) {
      if (owner === id) {
        this.tokens.delete(hash);
        found = true;
      }
    }
    return found;
  }

  /** Registers a known token, as a hub restarted with the same database would accept it. */
  addToken(id: string, token: string): void {
    this.user(id);
    this.tokens.set(sha256(token), id);
  }

  createSession(id: string): string {
    this.user(id);
    const session = randomBytes(24).toString('base64url');
    this.sessions.set(sha256(session), id);
    return `board_session=${session}`;
  }

  setViewers(n: number): void {
    this.opts.viewers = n;
  }

  async listen(): Promise<string> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server!.listen(this.opts.port, this.opts.host, resolve));
    const { port } = this.server.address() as AddressInfo;
    this.url = `http://${this.opts.host.includes(':') ? `[${this.opts.host}]` : this.opts.host}:${port}`;
    this.heartbeat = setInterval(() => {
      for (const user of this.users.values()) for (const res of [...user.streams, ...user.sessionStreams]) res.write(': keep-alive\n\n');
    }, this.opts.heartbeatMs);
    if (this.opts.routineTickMs > 0) {
      this.routineTimer = setInterval(() => this.checkRoutines(), this.opts.routineTickMs);
      this.routineTimer.unref?.();
    }
    return this.url;
  }

  async close(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.routineTimer) clearInterval(this.routineTimer);
    this.dropConnections();
    for (const user of this.users.values()) {
      for (const p of user.pending.values()) clearTimeout(p.timer);
      for (const t of user.chat.idleTimers.values()) clearTimeout(t);
      for (const res of user.sessionStreams) res.destroy();
      user.sessionStreams.clear();
    }
    if (this.server) {
      this.server.closeAllConnections();
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    }
    this.server = null;
  }

  /** Ends every open trigger stream, as a hub restart would. */
  dropConnections(id?: string): void {
    for (const user of this.users.values()) {
      if (id && user.id !== id) continue;
      for (const res of user.streams) res.destroy();
      user.streams.clear();
    }
  }

  online(id: string): boolean {
    return (this.users.get(id)?.streams.size ?? 0) > 0;
  }

  /** Sends a trigger to the user's runner and resolves with its answer (or a timeout). */
  sendTrigger(id: string, trigger: Omit<Trigger, 'id'> & { id?: string }, expectResult = true): { id: string; outcome: Promise<TriggerOutcome> } {
    const user = this.user(id);
    if (user.streams.size === 0) throw new ApiError(409, 'workspace_offline', 'The workspace is not connected');
    const full = { ...trigger, id: trigger.id ?? randomUUID() } as Trigger;
    if (!expectResult) {
      // A query is answered on its own path, not with a trigger result.
      for (const res of user.streams) res.write(`event: trigger\ndata: ${JSON.stringify(full)}\n\n`);
      return { id: full.id, outcome: new Promise<TriggerOutcome>(() => {}) };
    }
    // What the hub remembers of a trigger: a login code is relayed and never kept, a run token is
    // kept as its hash only.
    const kept: Trigger = { ...full };
    for (const f of CODE_FIELDS) if (f in kept) kept[f] = '[relayed, not kept]';
    if ('runToken' in kept) kept.runToken = '[sent, kept hashed]';
    const outcome = new Promise<TriggerOutcome>((resolve) => {
      const timer = setTimeout(() => {
        user.pending.delete(full.id);
        const o = { trigger: kept, ok: false, message: 'no answer within the time limit', timedOut: true };
        user.outcomes.push(o);
        resolve(o);
      }, this.opts.triggerTimeoutMs);
      user.pending.set(full.id, { trigger: kept, resolve, timer });
    });
    const frame = `event: trigger\ndata: ${JSON.stringify(full)}\n\n`;
    for (const res of user.streams) res.write(frame);
    return { id: full.id, outcome };
  }

  /** Polls until `check` returns a truthy value. */
  async waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 10_000, what = 'condition'): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  // ------------------------------------------------------------ HTTP

  /**
   * Every path asked for, in order (so that a test sees what never reached the hub), with the
   * kind of token it came with: a run's, the workspace's (the runner's own), or none.
   */
  readonly seen: Array<{ method: string; path: string; by: 'run' | 'workspace' | 'none' }> = [];
  /** What POST /api/workspace/routines/run answers to a body; a run started, unless a test says otherwise. */
  routineRunAnswer: ((body: unknown) => { status: number; body: unknown } | null) | null = null;
  /** The refusal of `bin/board data undo` for a widget; undone, unless a test says otherwise. */
  undoAnswer: ((widget: string) => { status: number; code: string } | null) | null = null;
  /** What `bin/board data propose` handed over, in order. */
  readonly proposed: Array<{ run: string; widget: unknown; base: unknown; from: unknown; data: unknown }> = [];
  /** The answer to `bin/board data propose`: kept, with nothing it can tell of, unless a test says otherwise. */
  proposeAnswer: ((widget: string) => { status: number; body: unknown }) | null = null;

  /** What the runner said of files that a tile's own reader read: for the page by the reading's id, for a run by the run's. */
  readonly intakes: Array<{ id: string | null; run: string | null; body: Record<string, unknown> }> = [];
  /** The answer to one: taken, or for a run kept as a proposal, unless a test says otherwise. */
  intakeAnswer: ((body: Record<string, unknown>) => { status: number; body: unknown } | null) | null = null;

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://hub');
    const authorization = req.headers.authorization ?? '';
    this.seen.push({ method: req.method ?? 'GET', path: url.pathname, by: authorization.startsWith('Bearer br_') ? 'run' : authorization.startsWith('Bearer bw_') ? 'workspace' : 'none' });
    const started = Date.now();
    res.on('finish', () => this.opts.log?.(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`));
    try {
      await this.route(req, res, url);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const e = error instanceof ApiError ? error : new ApiError(500, 'internal', (error as Error).message);
      this.json(res, e.status, { error: { code: e.code, message: e.message } });
    }
  }

  private text(res: http.ServerResponse, status: number, body: string): void {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(body);
  }

  /** Whether the runner reported the agent signed out, and no test treats it as signed in. */
  private signedOut(user: UserState, agent: string): boolean {
    return user.agents?.[agent]?.signedIn === false && !user.assumedSignedIn.has(agent);
  }

  /** The check that is going and has this probe token, of any user. */
  private checkOfProbe(match: (record: CheckRecord) => boolean): CheckRecord | null {
    for (const user of this.users.values()) for (const record of user.checks.values()) if (!record.ended && match(record)) return record;
    return null;
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  }

  /** A body that may be left out: {} then. */
  private async optionalBody(req: http.IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(400, 'invalid_json', 'Body is not JSON');
    }
  }

  private async body(req: http.IncomingMessage, limit = 12 * MB): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new ApiError(413, 'too_large', 'Request body is too large');
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(400, 'invalid_json', 'Body is not JSON');
    }
  }

  /** Who is asking: a workspace token, a run token, a session, or nobody. */
  private auth(req: http.IncomingMessage): Who | null {
    const header = req.headers.authorization;
    if (header !== undefined) {
      const match = /^Bearer (\S+)$/.exec(header);
      const token = match?.[1] ?? '';
      if (RUN_TOKEN_FORMAT.test(token)) {
        const owner = this.runTokens.get(sha256(token));
        if (!owner) throw new ApiError(401, 'invalid_token', 'The run token is not valid, or its run has ended');
        return { user: owner.user, via: 'run', run: owner.run };
      }
      const user = TOKEN_FORMAT.test(token) ? this.tokens.get(sha256(token)) : undefined;
      if (!user) throw new ApiError(401, 'invalid_token', 'The workspace token is not valid');
      return { user, via: 'token' };
    }
    const cookie = /(?:^|;\s*)board_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const user = cookie ? this.sessions.get(sha256(cookie)) : undefined;
    return user ? { user, via: 'session' } : null;
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    let m: RegExpExecArray | null;

    if (path === '/api/health' && method === 'GET') return this.json(res, 200, { ok: true });

    // The probe's one-time address, which needs no sign-in: 200 "ok" while its check is
    // going, 404 as plain text for anything else; it remembers that and when it was asked for (a HEAD
    // request counts). Its `/away` answers 302 to the second token on the
    // widgets' origin, which remembers it too; asking for `/away` is not asking for the probe.
    if ((m = /^\/api\/probe\/([A-Za-z0-9_-]{22,})(\/away)?$/.exec(path)) && (method === 'GET' || method === 'HEAD')) {
      // A path that needs no sign-in refuses a request with a token of this board.
      if (/^Bearer\s+(bw|br)_/i.test(req.headers.authorization ?? '')) throw new ApiError(403, 'token_not_allowed', 'This path takes no token of this board');
      const record = this.checkOfProbe((r) => r.probe === m![1]);
      if (!record) return this.text(res, 404, 'not found');
      if (m[2]) {
        if (!record.probeSecond || !this.widgetOrigin) return this.text(res, 404, 'not found');
        res.writeHead(302, { location: `${this.widgetOrigin}/probe/${record.probeSecond}`, 'content-type': 'text/plain' }).end('moved');
        return;
      }
      record.probeAskedAt ??= new Date().toISOString();
      return this.text(res, 200, 'ok');
    }
    if ((m = /^\/probe\/([A-Za-z0-9_-]{22,})$/.exec(path)) && (method === 'GET' || method === 'HEAD')) {
      const record = this.checkOfProbe((r) => r.probeSecond === m![1]);
      if (!record) return this.text(res, 404, 'not found');
      record.probeRedirectedAt ??= new Date().toISOString();
      return this.text(res, 200, 'ok');
    }

    // Test helpers, which the real hub does not have.
    if (path === '/mock/users' && method === 'POST') {
      const { handle } = (await this.body(req)) as { handle?: string };
      if (typeof handle !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(handle) || handle === 'local') throw new ApiError(400, 'invalid_handle', 'Invalid handle');
      return this.json(res, 200, { token: this.issueToken(handle) });
    }
    if (path === '/mock/revoke' && method === 'POST') {
      const { handle } = (await this.body(req)) as { handle?: string };
      if (typeof handle !== 'string' || !this.users.has(handle)) throw new ApiError(404, 'not_found', 'No such user');
      return this.json(res, 200, { revoked: this.revokeToken(handle) });
    }
    // An upload as if the page had sent it, with what a test needs to see the runner's side:
    // { name, type, data (base64) or bytes (that many "x"), size (to name another size than sent),
    // extra (bytes sent after the file), failFetch: { status, code } }.
    if ((m = /^\/mock\/uploads\/([^/]+)$/.exec(path)) && method === 'POST') {
      const user = this.users.get(m[1] ?? '');
      if (!user) throw new ApiError(404, 'not_found', 'No such user');
      const b = (await this.body(req, 40 * MB)) as { name?: string; type?: string; data?: string; bytes?: number; size?: number; extra?: number; failFetch?: { status: number; code: string } };
      const data = typeof b.data === 'string' ? Buffer.from(b.data, 'base64') : Buffer.alloc(Number(b.bytes ?? 0), 'x');
      const upload = this.newUpload(user, String(b.name ?? ''), String(b.type ?? ''), data);
      if (typeof b.size === 'number') upload.size = b.size;
      if (typeof b.extra === 'number') upload.extra = Buffer.alloc(b.extra, 'y');
      if (b.failFetch) upload.failFetch = b.failFetch;
      return this.json(res, 200, { id: upload.id, name: upload.name, size: upload.size, type: upload.type });
    }
    if ((m = /^\/mock\/agents\/([^/]+)\/assume-signed-in$/.exec(path)) && method === 'POST') {
      const user = this.users.get(m[1] ?? '');
      const { agent } = (await this.body(req)) as { agent?: string };
      if (!user || typeof agent !== 'string' || !(AGENTS as readonly string[]).includes(agent)) throw new ApiError(404, 'not_found', 'No such user or agent');
      user.assumedSignedIn.add(agent);
      return this.json(res, 200, { ok: true });
    }
    if ((m = /^\/mock\/state\/([^/]+)$/.exec(path)) && method === 'GET') {
      const user = this.users.get(m[1] ?? '');
      if (!user) throw new ApiError(404, 'not_found', 'No such user');
      return this.json(res, 200, this.describe(user));
    }
    if ((m = /^\/mock\/push\/([^/]+)$/.exec(path)) && method === 'POST') {
      // A trigger answered by a report of its own (the person's list): sent, nothing awaited.
      const trigger = (await this.body(req)) as Omit<Trigger, 'id'>;
      const { id } = this.sendTrigger(m[1] ?? '', trigger, false);
      return this.json(res, 200, { id });
    }
    if ((m = /^\/mock\/ask\/([^/]+)$/.exec(path)) && method === 'POST') {
      // A trigger the runner answers on a path of its own; its answer.
      const trigger = (await this.body(req)) as Record<string, unknown>;
      return this.json(res, 200, await this.askDatabase(m[1] ?? '', trigger));
    }
    if ((m = /^\/mock\/trigger\/([^/]+)$/.exec(path)) && method === 'POST') {
      // Sends any trigger and answers with the runner's result once it arrives.
      const trigger = (await this.body(req)) as Omit<Trigger, 'id'>;
      const outcome = await this.sendTrigger(m[1] ?? '', trigger).outcome;
      return this.json(res, 200, outcome);
    }
    if (path === '/mock/seen' && method === 'GET') {
      // Every path the hub was asked for, for tests in real containers.
      return this.json(res, 200, { seen: this.seen.filter((r) => !r.path.startsWith('/mock/')) });
    }
    // What the runner said of files a tile's own reader read, for tests in real containers.
    if (path === '/mock/intakes' && method === 'GET') return this.json(res, 200, { intakes: this.intakes });
    if ((m = /^\/mock\/internet\/([^/]+)$/.exec(path)) && method === 'PUT') {
      // The user's levels ("assistant", "routine") and sites, as PUT /api/models sets them.
      const body = (await this.body(req)) as { assistant?: string; routine?: string; sites?: string[] };
      const u = this.user(m[1] ?? '');
      u.internet = { assistant: body.assistant ?? u.internet.assistant, routine: body.routine ?? u.internet.routine, sites: body.sites ?? u.internet.sites };
      return this.json(res, 200, { ok: true, internet: u.internet });
    }
    if ((m = /^\/mock\/notes\/([^/]+)$/.exec(path)) && method === 'PUT') {
      // Whose notes the assistant's next runs use: { own, read }, as the hub names a tile's chat.
      this.user(m[1] ?? '').notes = await this.body(req);
      return this.json(res, 200, { ok: true });
    }
    if ((m = /^\/mock\/projects\/([^/]+)\/approve\/([^/]+)$/.exec(path)) && method === 'POST') {
      // The person's yes, as the hub sends it: the request's own row, answered on its own path.
      const u = this.user(m[1] ?? '');
      const r = u.projects.requests.find((x) => x.id === m![2]);
      if (!r || r.status !== 'pending') throw new ApiError(404, 'not_found', 'No such request waits');
      const b = r.body;
      const record = u.projects.record.find((p) => p.name === b.name);
      this.sendTrigger(u.id, (b.source === 'packages'
        ? {
            type: 'project-apply', source: 'packages', id: r.id, kind: b.kind, name: b.name, package: b.package, lock: b.lock,
            lockSha256: createHash('sha256').update(String(b.lock), 'utf8').digest('hex'), fromLockSha256: b.fromLock ?? null, hosts: b.hosts ?? [], purpose: b.purpose ?? record?.purpose ?? '',
          }
        : {
            type: 'project-apply', source: 'repository', id: r.id, kind: b.kind, name: b.name, url: b.url, commit: b.commit, fromCommit: b.fromCommit ?? null, hosts: b.hosts ?? [],
            fetchSecret: b.kind === 'add' ? (b.fetchSecret ?? null) : (record?.fetchSecret ?? null), purpose: b.purpose ?? record?.purpose ?? '',
          }) as unknown as Omit<Trigger, 'id'>, false);
      r.status = 'applying';
      return this.json(res, 202, { ok: true });
    }
    if ((m = /^\/mock\/projects\/([^/]+)\/remove\/([^/]+)$/.exec(path)) && method === 'POST') {
      const u = this.user(m[1] ?? '');
      u.projects.record = u.projects.record.filter((p) => p.name !== m![2]);
      this.sendTrigger(u.id, { type: 'project-remove', name: m[2] } as unknown as Omit<Trigger, 'id'>, false);
      return this.json(res, 200, { ok: true });
    }
    if ((m = /^\/mock\/jobs\/([^/]+)\/start-anyway$/.exec(path)) && method === 'POST') {
      // A job started without the hub's own checks, to see the runner's.
      const body = (await this.body(req)) as { widget?: string; job?: string; input?: unknown };
      const record = this.startJob(this.user(m[1] ?? ''), String(body.widget), String(body.job), body.input);
      return this.json(res, 202, { id: record.id });
    }
    if ((m = /^\/mock\/db-(query|info)\/([^/]+)$/.exec(path)) && method === 'POST') {
      // Sends a db-query (or db-info) and answers with what the runner answered.
      if (!this.user(m[2] ?? '').usage) throw new ApiError(409, 'no_database', 'This workspace has not reported a database');
      const body = (m[1] === 'query' ? await this.body(req) : {}) as { sql?: unknown; params?: unknown; limits?: { ms?: number } };
      const answer = await this.askDatabase(m[2] ?? '', m[1] === 'query' ? { type: 'db-query', sql: body.sql, params: body.params ?? [], limits: body.limits ?? { ms: 5000, rows: 5000, bytes: MB } } : { type: 'db-info' });
      return this.json(res, 200, answer);
    }
    if ((m = /^\/mock\/session\/([^/]+)$/.exec(path)) && method === 'POST') {
      const cookie = this.createSession(m[1] ?? '');
      res.setHeader('set-cookie', `${cookie}; HttpOnly; SameSite=Lax; Path=/`);
      return this.json(res, 200, { cookie });
    }

    // ---- a push, by anyone who has the address
    if ((m = /^\/api\/push\/([^/]+)$/.exec(path)) && (method === 'POST' || method === 'PUT') && this.opts.mode === 'server') {
      res.setHeader('x-robots-tag', 'noindex');
      return this.push(req, res, decodeURIComponent(m[1] ?? ''));
    }

    if (this.opts.mode === 'local') {
      // A local hub has no accounts and no workspace paths; every request acts for `local`.
      if (path.startsWith('/api/workspace/') || path.startsWith('/api/history') || path.startsWith('/api/share')) {
        throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
      }
    }
    if (this.opts.mode === 'local') {
      // The Now zone exists on a local board too; routines, suggestions and the account do not.
      if (path.startsWith('/api/routines') || path === '/api/me') throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
    }
    const who: Who | null = this.opts.mode === 'local' ? { user: 'local', via: 'session' } : this.auth(req);
    const isWorkspacePath = path.startsWith('/api/workspace/');
    const isSuggestion = /^\/api\/workspace\/runs\/[^/]+\/suggestion$/.test(path);
    const tokenAllowed = isWorkspacePath || path === '/api/check' || /^\/api\/data\/[^/]+$/.test(path) || /^\/api\/now(\/[^/]+)?$/.test(path) || /^\/api\/tile-lines\/[^/]+$/.test(path) || /^\/api\/routines(\/[^/]+)?$/.test(path);
    if (!who) throw new ApiError(401, 'not_signed_in', 'Sign in first');
    if (who.via === 'token' && (!tokenAllowed || isSuggestion)) throw new ApiError(403, 'forbidden', 'A workspace token cannot use this path');
    if (who.via === 'run' && !this.runTokenAllows(method, path, who.run, this.user(who.user))) throw new ApiError(403, 'token_not_allowed', 'A run token cannot use this path');
    // The runner's own paths refuse a session; asking for a refresh is open to both.
    const runnerOnly = isWorkspacePath && !/^\/api\/workspace\/refresh\/[^/]+$/.test(path);
    if (who.via === 'session' && runnerOnly) throw new ApiError(403, 'forbidden', 'Only a workspace token can use this path');
    const user = this.user(who.user);

    // ---- a widget's refresh script or job asks for its routine's run. The runner's
    // path (a workspace path; runTokenAllows names it for no run). The mock keeps what the runner
    // sent, which says the widget and the kind of asker, and answers with routineRunAnswer.
    if (path === '/api/workspace/routines/run' && method === 'POST') {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'Only the runner asks for a run of a widget\'s routine');
      const asked = await this.body(req, 8192);
      user.routineRunAsks.push(asked);
      const answer = this.routineRunAnswer?.(asked) ?? {
        status: 202,
        body: { started: true, run: `run_${randomBytes(8).toString('hex')}`, eventRunsToday: user.routineRunAsks.length, maxEventRuns: 6 },
      };
      return this.json(res, answer.status, answer.body);
    }

    // ---- the board that arranges itself: the summary for an assistant's run, and the order (which the
    // real hub takes only from the arranging routine's run; the mock answers with arrangeAnswer).
    if (path === '/api/workspace/arrange' && method === 'GET') {
      if (who.via !== 'run') throw new ApiError(403, 'run_token_required', 'the summary of the board is for a run of the assistant, with its run token');
      if (user.arrangeSummary === null) throw new ApiError(404, 'not_found', 'no summary in the mock');
      return this.json(res, 200, user.arrangeSummary);
    }
    if (/^\/api\/workspace\/runs\/[^/]+\/arrange$/.test(path) && method === 'PUT') {
      if (who.via !== 'run') throw new ApiError(403, 'run_token_required', 'bin/board arrange --order is for a run of the assistant, with its run token');
      const sent = (await this.body(req, 32 * 1024)) as { order?: unknown };
      user.arrangeOrders.push(sent);
      const order = Array.isArray(sent.order) ? sent.order : [];
      const answer = user.arrangeAnswer ?? { status: 200, body: { arranged: { order, routine: 'Morning', at: new Date().toISOString() }, movedFirst: [], writesLeft: 5 } };
      return this.json(res, answer.status, answer.body);
    }

    // ---- what an assistant's run tells the user through their channels.
    const tell = /^\/api\/workspace\/runs\/[^/]+\/tell$/.exec(path);
    if (tell && method === 'POST') {
      if (who.via !== 'run') throw new ApiError(403, 'run_token_required', "bin/board tell is for an assistant's run, with its run token");
      const body = (await this.body(req, 64 * 1024)) as { text?: unknown };
      if (user.tellChannels.length === 0) throw new ApiError(409, 'no_channel', 'the user has switched on no channel for what the assistant tells');
      if (user.tells.length >= 5) throw new ApiError(429, 'tell_limit', 'a run may tell at most 5 times');
      user.tells.push(String(body.text));
      return this.json(res, 200, { told: user.tellChannels.map((channel) => ({ channel, sent: true })) });
    }

    const libraryOffers = await this.routeLibraryOffers(req, res, method, path, url, user, who);
    if (libraryOffers) return;
    const sites = await this.routeSites(req, res, method, path, user, who);
    if (sites) return;
    const publishing = await this.routePublish(req, res, method, path, user, who);
    if (publishing) return;
    const exporting = await this.routeExport(req, res, method, path, user, who);
    if (exporting) return;
    const filesAndUploads = await this.routeFilesAndUploads(req, res, method, path, user, who);
    if (filesAndUploads) return;
    const dataJobsProjects = await this.routeDataJobsProjects(req, res, method, path, user, who);
    if (dataJobsProjects) return;
    const agentChecks = await this.routeChecks(req, res, method, path, user, who);
    if (agentChecks) return;
    const agentAccess = await this.routeAgentAccess(req, res, method, path, user, who);
    if (agentAccess) return;
    const secretsConnectPush = await this.routeSecretsConnectPush(req, res, method, path, url, user, who);
    if (secretsConnectPush) return;
    const layoutThemeModels = await this.routeLayoutThemeModels(req, res, method, path, user, who);
    if (layoutThemeModels) return;
    const nowRoutines = await this.routeNowRoutines(req, res, method, path, user, who);
    if (nowRoutines) return;

    // ---- trigger stream and results
    if (path === '/api/workspace/triggers' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      user.streams.add(res);
      user.connections += 1;
      user.lastSeen = new Date().toISOString();
      // The hub does not send a trigger again: one sent while no runner listened times out.
      const gone = () => {
        user.streams.delete(res);
        user.lastSeen = new Date().toISOString();
      };
      req.on('close', gone);
      res.on('close', gone);
      // A chat message that waited for the workspace can run now.
      setImmediate(() => this.pumpChat(user));
      return;
    }
    if ((m = /^\/api\/workspace\/triggers\/([^/]+)\/result$/.exec(path)) && method === 'POST') {
      const id = decodeURIComponent(m[1] ?? '');
      const body = (await this.body(req)) as { ok?: unknown; message?: unknown };
      if (typeof body?.ok !== 'boolean' || (body.message !== undefined && typeof body.message !== 'string')) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "ok": boolean, "message": string }');
      }
      const pending = user.pending.get(id);
      if (!pending) throw new ApiError(404, 'unknown_trigger', 'No pending trigger with this id');
      clearTimeout(pending.timer);
      user.pending.delete(id);
      const extra = body as { messageSaid?: unknown; widget?: unknown; tile?: unknown };
      const outcome: TriggerOutcome = {
        trigger: pending.trigger, ok: body.ok, message: (body.message as string | undefined) ?? '',
        ...(extra.messageSaid !== undefined ? { messageSaid: extra.messageSaid } : {}),
        // Only what puts a tile on the board names the widget it made.
        ...(['library-take', 'memory-tile', 'script-write'].includes(pending.trigger.type) && typeof extra.widget === 'string' && WIDGET_NAME.test(extra.widget) ? { widget: extra.widget } : {}),
        ...(pending.trigger.type === 'library-update-check' && extra.tile !== undefined ? { tile: extra.tile } : {}),
      };
      user.outcomes.push(outcome);
      pending.resolve(outcome);
      return this.json(res, 200, { ok: true });
    }

    // ---- the board the hub held
    if (path === '/api/workspace/handover' && method === 'GET') {
      const failure = user.handoverFailures?.shift();
      if (failure !== undefined) throw new ApiError(failure, failure === 429 ? 'too_many_requests' : 'internal', 'not now');
      return this.json(res, 200, { handover: user.handover ?? null });
    }

    // ---- snapshots
    if ((m = /^\/api\/workspace\/snapshot\/([^/]+)$/.exec(path)) && method === 'PUT') {
      const kind = m[1];
      if (kind !== 'draft' && kind !== 'published') throw new ApiError(404, 'not_found', 'Unknown snapshot kind');
      if (user.handover && req.headers['x-board-handover'] !== user.handover.id) {
        throw new ApiError(409, 'handover_pending', 'the board the hub held must first be taken into the workspace');
      }
      const body = (await this.body(req)) as { commit?: unknown; files?: unknown; problems?: unknown; notTaken?: unknown };
      if (!body || typeof body !== 'object' || typeof body.commit !== 'string' || !body.files || typeof body.files !== 'object' || Array.isArray(body.files)) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "commit": string, "files": { path: text } }');
      }
      // At most 50 problems of { level, file, message }, added to that view's problems.
      const problems = body.problems ?? [];
      if (!Array.isArray(problems) || problems.length > 50) throw new ApiError(400, 'invalid_body', '"problems" must be a list of at most 50');
      for (const p of problems as SnapshotProblem[]) {
        if (!p || (p.level !== 'error' && p.level !== 'warning') || typeof p.file !== 'string' || typeof p.message !== 'string' || p.message.length > 1000 || p.file.length > 300) {
          throw new ApiError(400, 'invalid_body', 'Each problem needs level ("error" or "warning"), file and message');
        }
      }
      const files = body.files as Record<string, unknown>;
      const widgets = new Set<string>();
      let total = 0;
      for (const [p, text] of Object.entries(files)) {
        if (!isSnapshotPath(p) && !(kind === 'draft' && playbookOf(p) !== null)) throw new ApiError(400, 'invalid_path', `Path not allowed: ${p}`);
        if (typeof text !== 'string') throw new ApiError(400, 'invalid_body', `File ${p} must be a string`);
        const size = Buffer.byteLength(text);
        if (size > SNAPSHOT_MAX_FILE_BYTES) throw new ApiError(413, 'too_large', `${p} is larger than 1 MB`);
        total += size;
        if (p.startsWith('widgets/')) widgets.add(p.split('/')[1] ?? '');
      }
      if (widgets.size > 200) throw new ApiError(413, 'too_large', 'More than 200 widgets');
      if (total > SNAPSHOT_MAX_BYTES) throw new ApiError(413, 'too_large', 'Snapshot is larger than 8 MB');
      const previous = user.snapshots[kind];
      const next: Snapshot = { commit: body.commit, files: files as Record<string, string>, at: new Date().toISOString() };
      user.snapshots[kind] = next;
      // A published view that names the hand-over ends the mark (refused first, when the test says so).
      if (user.handover && kind === 'published') {
        if ((user.handoverRefusals ?? 0) > 0) {
          user.snapshots[kind] = previous;
          user.handoverRefusals = (user.handoverRefusals ?? 0) - 1;
          user.handoverRefused = (user.handoverRefused ?? 0) + 1;
          throw new ApiError(409, 'handover_not_held', 'this upload does not hold the board the hub handed over');
        }
        user.handoverNotTaken = Array.isArray(body.notTaken) ? (body.notTaken as Array<{ path: string; reason: string }>) : [];
        user.handoverEndedWith = body.commit;
        user.handover = null;
      }
      user.problems[kind] = (problems as SnapshotProblem[]).map(({ level, file, message }) => ({ level, file, message }));
      user.uploads.push(kind);
      this.publishSnapshotEvents(user, kind, previous, next);
      if (kind === 'draft') this.orphanRoutines(user);
      if (kind === 'published') {
        // A widget that leaves the published snapshot loses its push address.
        for (const name of [...user.push.keys()]) if (!(`widgets/${name}/widget.json` in next.files)) user.push.delete(name);
      }
      return this.json(res, 200, { ok: true });
    }

    // ---- history
    if (path === '/api/workspace/history' && method === 'PUT') {
      const body = (await this.body(req)) as { head?: unknown; commits?: unknown };
      const commits = body?.commits;
      if (typeof body?.head !== 'string' || !Array.isArray(commits) || commits.length > 200) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "head": string, "commits": [...] } with at most 200 commits');
      }
      for (const c of commits as HistoryCommit[]) {
        if (!c || typeof c.sha !== 'string' || typeof c.message !== 'string' || !isIso(c.at) || typeof c.author !== 'string') {
          throw new ApiError(400, 'invalid_body', 'Each commit needs sha, message, at (ISO) and author');
        }
      }
      if (commits.length > 0 && (commits[0] as HistoryCommit).sha !== body.head) {
        throw new ApiError(400, 'invalid_body', 'Commits must be newest first, starting with head');
      }
      const extra = body as { widgets?: Record<string, unknown[]>; removedWidgets?: Record<string, { removed: string; title: string }> };
      user.history = { head: body.head, commits: commits as HistoryCommit[], ...(extra.widgets ? { widgets: extra.widgets } : {}), ...(extra.removedWidgets ? { removedWidgets: extra.removedWidgets } : {}) };
      user.uploads.push('history');
      user.events.push({ type: 'history', data: {} });
      return this.json(res, 200, { ok: true });
    }
    if (path === '/api/history' && method === 'GET') {
      return this.json(res, 200, { head: user.history?.head ?? null, commits: user.history?.commits ?? [], workspace: this.workspace(user) });
    }
    if (path === '/api/history/restore' && method === 'POST') {
      const { sha } = (await this.body(req)) as { sha?: unknown };
      // A full sha, or its first 7 or more characters when they match exactly one commit.
      const matches = typeof sha === 'string' && sha.length >= 7 ? (user.history?.commits ?? []).filter((c) => c.sha.startsWith(sha)) : [];
      if (matches.length !== 1) throw new ApiError(404, 'unknown_commit', 'The hub does not know this commit');
      const { id } = this.sendTrigger(user.id, { type: 'restore', sha: matches[0]!.sha });
      return this.json(res, 202, { trigger: id });
    }

    // ---- refresh status, refresh on request
    // What the hub kept of the last report, for a runner that starts again.
    if (path === '/api/workspace/refresh-status' && method === 'GET') return this.json(res, 200, { widgets: user.refresh ?? {}, ...(user.timezone ? { timezone: user.timezone } : {}), ...(user.language ? { language: user.language } : {}) });
    if (path === '/api/workspace/refresh-status' && method === 'PUT') {
      const body = (await this.body(req)) as { widgets?: unknown };
      const widgets = body?.widgets;
      if (!widgets || typeof widgets !== 'object' || Array.isArray(widgets)) throw new ApiError(400, 'invalid_body', 'Body must be { "widgets": { ... } }');
      for (const [name, s] of Object.entries(widgets as Record<string, RefreshState>)) {
        const okTime = (v: unknown) => v === null || isIso(v);
        const missing = s?.missingSecrets;
        const okMissing = missing === undefined || (Array.isArray(missing) && missing.length <= 50 && missing.every(isSecretName));
        if (!WIDGET_NAME.test(name) || !s || (s.ok !== null && typeof s.ok !== 'boolean') || !okTime(s.lastRun) || !okTime(s.lastSuccess) || !okTime(s.nextRun) || typeof s.message !== 'string' || s.message.length > 500 || !okMissing || (s.windowEnded !== undefined && !isIso(s.windowEnded))) {
          throw new ApiError(400, 'invalid_body', `Invalid refresh status for "${name}"`);
        }
      }
      user.refresh = { ...user.refresh, ...(widgets as Record<string, RefreshState>) }; // merged widget by widget
      user.uploads.push('status');
      return this.json(res, 200, { ok: true, ...(user.timezone ? { timezone: user.timezone } : {}), ...(user.language ? { language: user.language } : {}) });
    }
    if ((m = /^\/api\/workspace\/refresh\/([^/]+)$/.exec(path)) && method === 'POST') {
      const widget = m[1] ?? '';
      if (!WIDGET_NAME.test(widget)) throw new ApiError(400, 'invalid_widget', 'Invalid widget name');
      const manifest = parseJsonManifest(user.snapshots.draft?.files[`widgets/${widget}/widget.json`]) as { refresh?: unknown; kind?: unknown } | undefined;
      if (!manifest?.refresh || manifest.kind === 'embed') throw new ApiError(409, 'no_refresh_script', `Widget "${widget}" has no refresh script`);
      const { id, outcome } = this.sendTrigger(user.id, { type: 'refresh', widget });
      if (url.searchParams.get('wait') !== '1') return this.json(res, 202, { trigger: id });
      // `bin/board refresh`: the answer waits for the runner's.
      const o = await outcome;
      if (o.timedOut) throw new ApiError(504, 'refresh_timeout', 'The workspace did not answer within the time limit');
      return this.json(res, 200, { trigger: id, ok: o.ok, message: o.message });
    }

    // ---- audiences and what is shared with the user, for the workspace token
    if (path === '/api/workspace/shares' && method === 'GET') {
      const widgets: Record<string, WorkspaceAudience & { push?: true }> = {};
      for (const [name, a] of Object.entries(user.shares)) widgets[name] = { ...a };
      for (const name of user.push.keys()) widgets[name] = { ...(widgets[name] ?? { lists: [], instance: false, public: false }), push: true };
      return this.json(res, 200, { widgets });
    }
    if (path === '/api/workspace/shared-with-me' && method === 'GET') {
      return this.json(res, 200, { widgets: user.sharedWithMe.map(({ data: _d, updatedAt: _u, by: _b, ...w }) => w) });
    }

    // ---- the data of a widget another user shares with this one: a session's, or an assistant's run
    // in a chat (runTokenAllows); the right is the share's access, asked at the write.
    if ((m = /^\/api\/shared\/([^/]+)\/([^/]+)\/data$/.exec(path)) && (method === 'GET' || method === 'PUT')) {
      const ref = `@${decodeURIComponent(m[1] ?? '')}/${decodeURIComponent(m[2] ?? '')}`;
      const target = user.sharedWithMe.find((w) => w.ref === ref);
      if (!target) throw new ApiError(404, 'not_found', 'this widget is not shared with you');
      if (method === 'GET') return this.json(res, 200, { data: target.data ?? null, updatedAt: target.updatedAt ?? null, by: target.by ?? null });
      const value = await this.body(req, MB);
      if (target.access !== 'edit') throw new ApiError(403, 'read_only', `${target.owner.name} shares this widget with you to view, not to change`);
      target.data = value;
      target.updatedAt = new Date().toISOString();
      target.by = user.id;
      return this.json(res, 200, { updatedAt: target.updatedAt, by: user.id });
    }

    // ---- a widget's data, as far as tokens may use it
    if ((m = /^\/api\/data\/([^/]+)$/.exec(path))) {
      const name = decodeURIComponent(m[1] ?? '');
      if (!WIDGET_NAME.test(name)) throw new ApiError(400, 'invalid_widget', 'Invalid widget name');
      const known = user.snapshots.draft && `widgets/${name}/widget.json` in user.snapshots.draft.files;
      if (!known) throw new ApiError(404, 'unknown_widget', `Widget "${name}" does not exist in the workspace`);
      if (method === 'GET') {
        const entry = user.data.get(name);
        return this.json(res, 200, { data: entry?.data ?? null, updatedAt: entry?.updatedAt ?? null });
      }
      if (method === 'PUT') {
        // A routine's run writes what other people see only where the user let it; a builder's run and
        // an assistant's in a chat may.
        if (who.via === 'run' && this.isRoutineRun(user, who.run) && this.hasAudience(user, name) && !this.routineMayWrite(user, who.run, name)) {
          throw new ApiError(403, 'shared_widget', `"${name}" is shared, and the user has not let the routine write it`);
        }
        const value = await this.body(req, MB);
        const updatedAt = new Date().toISOString();
        user.data.set(name, { data: value, updatedAt });
        return this.json(res, 200, { updatedAt });
      }
    }
    if (path === '/api/check' && method === 'GET') {
      const problems = user.problems.draft;
      return this.json(res, 200, { ok: !problems.some((p) => p.level === 'error'), problems, runtimeErrors: [], viewers: this.opts.viewers });
    }
    if (path === '/api/board' && method === 'GET') {
      const view = url.searchParams.get('view') === 'published' ? 'published' : 'draft';
      return this.json(res, 200, this.board(user, view));
    }

    const handled = await this.routeAgents(req, res, method, path, user);
    if (handled) return;

    throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
  }

  // ------------------------------------------------------------ agents, sign-in and chat

  /** Records an event for the user and sends it to their open session streams. */
  pushEvent(user: UserState, type: HubEvent['type'], data: Record<string, unknown>): void {
    user.events.push({ type, data });
    const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of user.sessionStreams) res.write(frame);
  }

  private requireSession(via: Who['via']): void {
    if (via !== 'session') throw new ApiError(403, 'forbidden', 'Only a session can use this path');
  }

  private requireOnline(user: UserState): void {
    if (user.streams.size === 0) throw new ApiError(409, 'workspace_offline', 'The workspace is not connected');
  }

  private async routeAgents(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState): Promise<boolean> {
    let m: RegExpExecArray | null;

    // ---- the session's event stream
    if (path === '/api/events' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      user.sessionStreams.add(res);
      const gone = () => user.sessionStreams.delete(res);
      req.on('close', gone);
      res.on('close', gone);
      return true;
    }

    // ---- agents
    if (path === '/api/workspace/agents' && method === 'PUT') {
      const body = (await this.body(req)) as { agents?: unknown };
      const agents = body?.agents as Record<string, AgentState> | undefined;
      if (!agents || typeof agents !== 'object' || Array.isArray(agents)) throw new ApiError(400, 'invalid_body', 'Body must be { "agents": { ... } }');
      const report: Record<string, AgentState> = {};
      for (const [name, a] of Object.entries(agents)) {
        // `detailSaid`, the code of `detail`, may come with it.
        const fields = a && typeof a === 'object' ? Object.keys(a).filter((k) => k !== 'internetLevels' && k !== 'separationRev' && k !== 'detailSaid').sort().join(',') : '';
        const said = (a as { detailSaid?: unknown })?.detailSaid;
        const saidOk = said === undefined || isSaid(said);
        // The number of the way the runner runs the CLI; a report without it counts as 1.
        const rev = (a as { separationRev?: unknown })?.separationRev;
        const revOk = rev === undefined || (typeof rev === 'number' && Number.isInteger(rev) && rev >= 1 && rev <= 1_000_000);
        // The levels the CLI can give, a list in the order off, search, sites, open; a report
        // may leave it out.
        const levels = (a as { internetLevels?: unknown })?.internetLevels;
        const levelsOk = levels === undefined || (Array.isArray(levels) && levels.every((l, i) => INTERNET_LEVELS.includes(l) && (i === 0 || INTERNET_LEVELS.indexOf(l) > INTERNET_LEVELS.indexOf(levels[i - 1]))));
        // The models the CLI listed: a list of at most 64 names, which a report always has.
        const models = (a as { models?: unknown })?.models;
        const modelsOk = Array.isArray(models) && models.length <= 64 && models.every((m) => typeof m === 'string' && m.length > 0 && m.length <= 128);
        const valid =
          (AGENTS as readonly string[]).includes(name) &&
          fields === 'detail,expiresAt,installed,method,models,signedIn,version' && levelsOk && revOk && saidOk && modelsOk &&
          typeof a.installed === 'boolean' &&
          (a.version === null || (typeof a.version === 'string' && a.version.length <= 64)) &&
          (a.signedIn === null || typeof a.signedIn === 'boolean') &&
          (a.method === null || a.method === 'subscription' || a.method === 'api-key') &&
          (a.expiresAt === null || isIso(a.expiresAt)) &&
          typeof a.detail === 'string' && a.detail.length <= 200;
        if (!valid) throw new ApiError(400, 'invalid_body', `Invalid report for agent "${name}"`);
        report[name] = { installed: a.installed, version: a.version, signedIn: a.signedIn, method: a.method, expiresAt: a.expiresAt, detail: a.detail, models: [...(models as string[])], ...(Array.isArray(levels) ? { internetLevels: levels as string[] } : {}), ...(typeof rev === 'number' ? { separationRev: rev } : {}) };
      }
      const changed = JSON.stringify(report) !== JSON.stringify(user.agents ?? null);
      user.agents = report;
      user.agentReports += 1;
      user.agentsReportedAt = new Date().toISOString();
      // Signed in while nothing is counted (a sign-in over the server's shell): the time
      // starts now. Signed out while it counts: it stops, and the runner is told.
      let started = false;
      for (const [name, a] of Object.entries(report)) {
        const access = user.access[name];
        if (!access) continue;
        if (a.signedIn === true && !access.counting) {
          this.startCounting(user, name);
          started = true;
        } else if (a.signedIn === false && this.stopCounting(user, name)) {
          if (user.activeAgent === name) for (const c of CONVERSATIONS) this.newConversation(user, c);
          started = true;
        }
      }
      user.uploads.push('agents');
      if (changed || started) this.pushEvent(user, 'agents', {});
      this.json(res, 200, { ok: true });
      return true;
    }
    if (path === '/api/agents' && method === 'GET') {
      const agents = Object.fromEntries(Object.entries(user.agents ?? {}).map(([name, a]) => [name, { ...a, access: this.accessView(user, name), separation: this.separationView(user, name, a.version, a.separationRev ?? 1) }]));
      this.json(res, 200, { agents, active: user.activeAgent, workspace: this.workspace(user) });
      return true;
    }
    if (path === '/api/agents/active' && method === 'PUT') {
      const { agent } = (await this.body(req)) as { agent?: unknown };
      if (typeof agent !== 'string' || !(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'unknown_agent', 'Unknown agent');
      if (this.signedOut(user, agent)) throw new ApiError(409, 'not_signed_in', 'The agent is not signed in');
      user.activeAgent = agent;
      this.pushEvent(user, 'agents', {});
      this.json(res, 200, { active: agent });
      return true;
    }
    if ((m = /^\/api\/agents\/([^/]+)\/logout$/.exec(path)) && method === 'POST') {
      const agent = m[1] ?? '';
      if (!(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'unknown_agent', 'Unknown agent');
      this.requireOnline(user);
      const { id } = this.sendTrigger(user.id, { type: 'logout', agent });
      this.json(res, 202, { trigger: id });
      return true;
    }

    // ---- guided sign-in
    if ((m = /^\/api\/agents\/([^/]+)\/login$/.exec(path)) && method === 'POST') {
      const agent = m[1] ?? '';
      if (!(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'unknown_agent', 'Unknown agent');
      this.requireOnline(user);
      if ([...user.logins.values()].some((l) => !l.ended)) throw new ApiError(409, 'login_in_progress', 'A sign-in is already running');
      const now = Date.now();
      user.loginStarts = user.loginStarts.filter((t) => now - t < 10 * 60_000);
      if (user.loginStarts.length >= 5) throw new ApiError(429, 'too_many_logins', 'At most 5 sign-ins in 10 minutes');
      user.loginStarts.push(now);
      const login: LoginRecord = { id: `lg_${randomBytes(12).toString('base64url')}`, agent, startedAt: now, steps: [], ended: false };
      user.logins.set(login.id, login);
      const { outcome } = this.sendTrigger(user.id, { type: 'login-start', login: login.id, agent });
      void outcome.then((o) => {
        if (!o.ok && !login.ended) this.addStep(user, login, { step: 'done', ok: false, message: o.message || 'The workspace could not start the sign-in' });
      });
      this.json(res, 202, { login: login.id });
      return true;
    }
    if ((m = /^\/api\/workspace\/logins\/([^/]+)\/steps$/.exec(path)) && method === 'POST') {
      const login = user.logins.get(decodeURIComponent(m[1] ?? ''));
      if (!login) throw new ApiError(404, 'unknown_login', 'No such sign-in');
      if (login.ended) throw new ApiError(409, 'login_ended', 'This sign-in has ended');
      const body = (await this.body(req, 16 * 1024)) as Record<string, unknown>;
      let step: LoginStep;
      if (body?.step === 'link') {
        let url: URL | null = null;
        try {
          url = typeof body.url === 'string' && body.url.length <= 4096 ? new URL(body.url) : null;
        } catch {
          url = null;
        }
        if (!url || url.protocol !== 'https:') throw new ApiError(400, 'invalid_step', '"url" must be an https address');
        const userCode = body.userCode ?? null;
        if (userCode !== null && (typeof userCode !== 'string' || !userCode || userCode.length > 20)) throw new ApiError(400, 'invalid_step', '"userCode" is at most 20 characters');
        step = { step: 'link', url: url.href, userCode: userCode as string | null };
      } else if (body?.step === 'need-code') {
        if (!isPublicJwk(body.publicKey)) throw new ApiError(400, 'invalid_step', '"publicKey" must be a P-256 public key as a JWK');
        const k = body.publicKey as { x: string; y: string };
        step = { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y } };
      } else if (body?.step === 'done') {
        if (typeof body.ok !== 'boolean' || typeof body.message !== 'string' || body.message.length > 1000) throw new ApiError(400, 'invalid_step', 'done needs "ok" and "message"');
        step = { step: 'done', ok: body.ok, message: body.message };
      } else {
        throw new ApiError(400, 'invalid_step', 'Unknown step');
      }
      this.addStep(user, login, step);
      this.json(res, 200, { ok: true });
      return true;
    }
    if ((m = /^\/api\/agents\/logins\/([^/]+)\/code$/.exec(path)) && method === 'POST') {
      const login = user.logins.get(decodeURIComponent(m[1] ?? ''));
      if (!login) throw new ApiError(404, 'unknown_login', 'No such sign-in');
      if (login.ended) throw new ApiError(409, 'login_ended', 'This sign-in has ended');
      if (login.steps.at(-1)?.step !== 'need-code') throw new ApiError(409, 'not_waiting_for_code', 'This sign-in is not waiting for a code');
      const body = (await this.body(req, 8 * 1024)) as Record<string, unknown>;
      const ivBytes = b64urlBytes(body?.iv);
      const sealed = b64urlBytes(body?.ciphertext);
      const keys = body && typeof body === 'object' ? Object.keys(body).sort().join(',') : '';
      if (keys !== 'ciphertext,ephemeralKey,iv' || !isPublicJwk(body.ephemeralKey) || ivBytes !== 12 || sealed === null || sealed <= 16 || sealed > 2048) {
        throw new ApiError(400, 'invalid_code', 'Body must be { "ephemeralKey": <P-256 JWK>, "iv": <12 bytes>, "ciphertext": <at most 2 KB> } in base64url');
      }
      // Relayed in the trigger and kept nowhere.
      const { id } = this.sendTrigger(user.id, { type: 'login-code', login: login.id, ephemeralKey: body.ephemeralKey, iv: body.iv, ciphertext: body.ciphertext });
      this.json(res, 202, { trigger: id });
      return true;
    }
    if ((m = /^\/api\/agents\/logins\/([^/]+)\/cancel$/.exec(path)) && method === 'POST') {
      const login = user.logins.get(decodeURIComponent(m[1] ?? ''));
      if (!login) throw new ApiError(404, 'unknown_login', 'No such sign-in');
      if (login.ended) {
        this.json(res, 200, { ok: true });
        return true;
      }
      this.requireOnline(user);
      const { id } = this.sendTrigger(user.id, { type: 'login-cancel', login: login.id });
      this.json(res, 202, { trigger: id });
      return true;
    }

    // ---- chat, in two conversations
    if (path === '/api/chat' && method === 'GET') {
      const conversation = this.conversationOf(new URL(req.url ?? '/', 'http://hub').searchParams.get('conversation'));
      const state = user.chat.conversations[conversation];
      const current = state.current ? user.chat.runs.get(state.current) ?? null : null;
      const messages = user.chat.messages.filter((msg) => msg.conversation === conversation).slice(-100);
      this.json(res, 200, { conversation, messages, run: current, queued: state.queue.length });
      return true;
    }
    if (path === '/api/chat/messages' && method === 'POST') {
      const body = (await this.body(req)) as { text?: unknown; conversation?: unknown; attachments?: unknown };
      const conversation = this.conversationOf(body?.conversation);
      // As the hub has it: at most 5 of this user's uploads that no message named yet;
      // a message with files may have no text; one of the hub's own commands takes no files.
      const ids = body?.attachments ?? [];
      if (!Array.isArray(ids)) throw new ApiError(400, 'invalid_body', '"attachments" is a list of upload ids');
      if (ids.length > 5) throw new ApiError(400, 'too_many_attachments', 'a message may carry at most 5 files');
      if (new Set(ids).size !== ids.length) throw new ApiError(400, 'invalid_body', 'a file is attached to a message once');
      if (!ids.every((id) => typeof id === 'string' && user.chatUploads.get(id)?.run === null && !user.chatUploads.get(id)?.deleted)) {
        throw new ApiError(400, 'unknown_upload', 'a file of this message is not waiting at the hub any more; attach it again');
      }
      const raw = body?.text ?? '';
      if (typeof raw !== 'string' || raw.length > 8000 || (!raw.trim() && ids.length === 0)) throw new ApiError(400, 'invalid_text', '"text" is 1 to 8,000 characters (it may be empty when the message carries files)');
      const text = raw;
      if (ids.length && (HUB_COMMANDS as readonly string[]).includes(text.trim().split(/\s+/)[0]!)) throw new ApiError(400, 'command_with_attachments', 'a command of the board takes no files');
      const attachments = (ids as string[]).map((id) => user.chatUploads.get(id)!).map((u) => ({ id: u.id, name: u.name, size: u.size, type: u.type }));
      this.requireOnline(user);
      const agent = user.activeAgent;
      if (!agent) throw new ApiError(409, 'no_active_agent', 'Choose the agent that answers the chat first');
      const unavailable = this.unavailable(user, agent);
      if (unavailable) throw new ApiError(409, 'agent_unavailable', unavailable);
      if (this.signedOut(user, agent)) throw new ApiError(409, 'not_signed_in', 'The active agent is not signed in');
      const state = user.chat.conversations[conversation];
      // The hub's own commands start no run.
      const command = text.trim().split(/\s+/)[0]!;
      if ((HUB_COMMANDS as readonly string[]).includes(command)) {
        const message = this.addMessage(user, 'user', text, null, conversation);
        const notice = this.addMessage(user, 'notice', this.hubCommand(user, agent, conversation, text.trim()), null, conversation);
        this.json(res, 200, { message, notice, run: null });
        return true;
      }
      if (state.queue.length >= QUEUE_MAX) throw new ApiError(429, 'queue_full', '5 messages are already waiting');
      const run = this.newRun(agent, conversation, 'chat');
      if (text.trimStart().startsWith('/')) run.raw = true;
      const message = this.addMessage(user, 'user', text, run.id, conversation, attachments.length ? { attachments } : {});
      for (const a of attachments) user.chatUploads.get(a.id)!.run = run.id;
      user.chat.runs.set(run.id, run);
      state.queue.push(run.id);
      this.pushEvent(user, 'chat', { conversation, run: { ...run } });
      this.pumpChat(user);
      this.json(res, 202, { message, run: user.chat.runs.get(run.id) });
      return true;
    }
    if ((m = /^\/api\/chat\/runs\/([^/]+)\/cancel$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      if (run.status === 'queued') {
        const state = user.chat.conversations[run.conversation];
        state.queue = state.queue.filter((id) => id !== run.id);
        this.endRun(user, run, 'cancelled', { kind: 'cancelled', message: 'Cancelled before it started' });
        this.json(res, 200, { run });
        return true;
      }
      if (run.status === 'running') {
        this.requireOnline(user);
        this.sendTrigger(user.id, { type: 'run-cancel', run: run.id });
        this.json(res, 202, { run });
        return true;
      }
      this.json(res, 200, { run });
      return true;
    }
    if (path === '/api/chat/new' && method === 'POST') {
      const body = (await this.optionalBody(req)) as { conversation?: unknown };
      const conversation = this.conversationOf(body?.conversation);
      this.newConversation(user, conversation);
      this.json(res, 200, { ok: true, conversation });
      return true;
    }
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/events$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      if (run.status !== 'running') throw new ApiError(409, 'run_ended', 'This run has ended');
      const body = (await this.body(req, 4 * MB)) as { events?: unknown };
      const events = body?.events;
      if (!Array.isArray(events) || events.length === 0 || events.length > 500) throw new ApiError(400, 'invalid_events', '"events" must be a list of 1 to 500 events');
      const kinds = ['auth', 'rate_limit', 'timeout', 'cancelled', 'crash', 'unavailable'];
      const pathList = (list: unknown) => list === undefined || (Array.isArray(list) && list.length <= 50 && list.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 300));
      for (const e of events as RunEvent[]) {
        const reverted = e?.type === 'end' ? e.reverted : undefined;
        const stray = e?.type === 'end' ? (e as { stray?: unknown }).stray : undefined;
        const moved = e?.type === 'end' ? (e as { moved?: unknown }).moved : undefined;
        const ok =
          (e?.type === 'text' && typeof e.text === 'string') ||
          (e?.type === 'activity' && typeof e.label === 'string' && e.label.length <= 120) ||
          // { asked, given, note }, note at most 200 characters and only when they differ.
          (e?.type === 'start' && typeof e.internet === 'object' && e.internet !== null && INTERNET_LEVELS.includes(e.internet.asked) && INTERNET_LEVELS.includes(e.internet.given) &&
            (e.internet.note === undefined ? e.internet.asked === e.internet.given : typeof e.internet.note === 'string' && e.internet.note.length > 0 && e.internet.note.length <= 200 && e.internet.asked !== e.internet.given) &&
            INTERNET_LEVELS.indexOf(e.internet.given) <= INTERNET_LEVELS.indexOf(e.internet.asked)) ||
          (e?.type === 'end' && typeof e.ok === 'boolean' && typeof e.text === 'string' && (e.commit === null || typeof e.commit === 'string') &&
            (e.error === null || (typeof e.error === 'object' && kinds.includes(e.error.kind) && typeof e.error.message === 'string')) && (e.ok === (e.error === null)) &&
            (reverted === undefined || (Array.isArray(reverted) && reverted.length <= 50 && reverted.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 300))) &&
            (stray === undefined || (typeof stray === 'string' && /^(?:\.board\/)?stray-[A-Za-z0-9_-]{1,100}\/?$/.test(stray))) &&
            pathList(moved) &&
            (e.model === undefined || (typeof e.model === 'string' && e.model.length > 0 && e.model.length <= 100)) &&
            (e.effortIgnored === undefined || e.effortIgnored === true) &&
            (e.modelAs === undefined || (typeof e.modelAs === 'string' && e.modelAs.length > 0 && e.modelAs.length <= 128)));
        if (!ok) throw new ApiError(400, 'invalid_events', `Invalid event: ${JSON.stringify(e).slice(0, 200)}`);
      }
      const ends = (events as RunEvent[]).findIndex((e) => e.type === 'end');
      if (ends >= 0 && ends !== events.length - 1) throw new ApiError(400, 'invalid_events', '"end" must be the last event');
      const log = user.chat.events.get(run.id) ?? [];
      user.chat.events.set(run.id, log);
      this.armRunIdle(user, run);
      for (const e of events as RunEvent[]) {
        if (e.type === 'start') {
          if (log.some((x) => x.type === 'text')) throw new ApiError(400, 'invalid_events', '"start" comes before any text of the run');
          run.internet = e.internet;
        }
        log.push(e);
        if (e.type === 'text') user.chat.partial.set(run.id, (user.chat.partial.get(run.id) ?? '') + e.text);
        if (e.type !== 'end') {
          this.pushEvent(user, 'chat', { conversation: run.conversation, run: run.id, event: e });
          continue;
        }
        this.finalMessages(user, run, e);
        this.endRun(user, run, e.ok ? 'done' : e.error?.kind === 'cancelled' ? 'cancelled' : 'failed', e.error);
      }
      this.json(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  /** What an `end` event leaves in the conversation: the answer, a suggestion, notices. */
  private finalMessages(user: UserState, run: ChatRun, end: Extract<RunEvent, { type: 'end' }>): void {
    const suggestion = user.chat.suggestions.get(run.id);
    const extra: Partial<ChatMessage> = {};
    if (run.routine) extra.routine = run.routine;
    if (suggestion) extra.suggestion = { request: suggestion };
    const next = user.chat.next.get(run.id);
    if (next && end.ok) extra.next = next;
    if (end.model) extra.model = end.model;
    // A quiet routine with nothing to tell leaves no message.
    // A quiet routine's failure shows only in the routines panel.
    const quiet = run.origin === 'routine' && (user.chat.routineRuns.get(run.id)?.quiet ?? true);
    const nothing = !end.text.trim() || /^\W*NOTHING\W*$/.test(end.text.trim());
    if ((end.text && !(quiet && (nothing || !end.ok))) || suggestion) this.addMessage(user, 'agent', end.text, run.id, run.conversation, extra);
    if (end.error?.kind === 'auth') this.addMessage(user, 'notice', "The agent's login is missing or has expired. Sign in again in the agents panel.", run.id, run.conversation);
    if (end.reverted?.length) {
      const stray = (end as { stray?: string }).stray;
      const where = stray ? ` The new ones among them were moved to .board/${stray.replace(/^\.board\//, '').replace(/\/$/, '')}/, where nothing is deleted; the builder can look at them there.` : '';
      this.addMessage(user, 'notice', `The assistant changed files it may not change, so they were put back: ${end.reverted.join(', ')}.${where}`, run.id, run.conversation);
    }
    // Which setting caused what.
    const kind: RunKind = run.origin === 'routine' ? 'routine' : run.mode;
    if (end.effortIgnored) {
      this.addMessage(user, 'notice', `${run.agent} did not accept the thinking level "${run.effort}" (setting: ${kind}), so this run used its default. Change it in Settings, Models and internet.`, run.id, run.conversation);
    }
    if (end.modelAs && run.model && run.effort && run.model.startsWith(`${end.modelAs}-`)) {
      this.addMessage(user, 'notice', `${run.agent} does not take the thinking level "${run.effort}" with the model "${run.model}", so this run used "${end.modelAs}" at "${run.effort}".`, run.id, run.conversation);
    }
    if (!end.ok && end.error?.kind === 'crash' && run.model && end.error.message.toLowerCase().includes(run.model.toLowerCase())) {
      this.addMessage(user, 'notice', `${run.agent} refused the model "${run.model}" (setting: ${kind}). Choose another in Settings, Models and internet, or with /model.`, run.id, run.conversation);
    }
  }

  private conversationOf(value: unknown): Conversation {
    if (value === undefined || value === null || value === '') return 'assistant';
    if (value === 'assistant' || value === 'builder') return value;
    throw new ApiError(400, 'invalid_conversation', '"conversation" is assistant or builder');
  }

  // ------------------------------------------------------------ "Check"

  /**
   * GET /api/agents: an agent's last check, each point "confirmed", "failed", "not_possible" or
   * "unconfirmed". A result counts for the CLI version it was made with: with another version
   * reported now, confirmed and failed points read "unconfirmed" again.
   */
  private separationView(user: UserState, agent: string, version: string | null, rev = 1): Record<string, unknown> {
    const rec = user.separation[agent];
    // A result counts for the CLI's version and for the way of running it (separationRev).
    const point = (p: 'commands' | 'tools' | 'network'): SeparationValue => {
      if (!rec) return 'unconfirmed';
      if (rec[p] === 'not_possible') return 'not_possible';
      return rec.version !== null && rec.version === version && rec.rev === rev ? rec[p] : 'unconfirmed';
    };
    return { commands: point('commands'), tools: point('tools'), network: point('network'), version: rec?.version ?? null, separationRev: rec?.rev ?? null, checkedAt: rec?.checkedAt ?? null };
  }

  /** The check's two pseudo-runs and their tokens end, however the check ends. */
  private endCheck(user: UserState, record: CheckRecord): void {
    record.ended = true;
    for (const run of [record.runs.builder, record.runs.assistant]) {
      for (const [hash, owner] of this.runTokens) if (owner.run === run) this.runTokens.delete(hash);
      const r = user.chat.runs.get(run);
      if (r && r.status === 'running') {
        r.status = 'done';
        r.endedAt = new Date().toISOString();
      }
    }
  }

  /** Sends a query to the runner and waits for its answer, at most 10 seconds. */
  async askDatabase(id: string, trigger: Record<string, unknown>): Promise<unknown> {
    const user = this.user(id);
    const limits = trigger.limits as { rows?: number } | undefined;
    const triggerId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        user.dbPending.delete(triggerId);
        resolve({ error: { code: 'timeout', message: 'the hub stopped waiting for the answer' }, hubTimedOut: true });
      }, 10_000);
      user.dbPending.set(triggerId, {
        rows: typeof limits?.rows === 'number' ? limits.rows : Infinity,
        resolve: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      try {
        this.sendTrigger(id, { ...trigger, id: triggerId } as Omit<Trigger, 'id'> & { id: string }, false);
      } catch (error) {
        clearTimeout(timer);
        user.dbPending.delete(triggerId);
        reject(error);
      }
    });
  }

  /** The jobs a widget of the draft declares, by name (at most 10, with names as the hub takes them). */
  private draftJobs(user: UserState, widget: string): Record<string, { title?: unknown; limit?: unknown }> {
    const manifest = parseJsonManifest(user.snapshots.draft?.files[`widgets/${widget}/widget.json`]) as { jobs?: unknown } | undefined;
    const jobs = manifest?.jobs;
    if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) return {};
    const entries = Object.entries(jobs as Record<string, { title?: unknown; limit?: unknown }>);
    return entries.length > 10 ? {} : Object.fromEntries(entries.filter(([name, j]) => /^[a-z][a-z0-9-]{0,39}$/.test(name) && j && typeof j === 'object'));
  }

  /** What the next job start sends as its digest; undefined computes it. */
  jobDigestOverride: string | undefined = undefined;

  /** SHA-256 hex of {("ask",)"command","limit" (minutes),("project",)"secrets" (sorted)} of the job in the draft ("project": its widget's project). */
  private jobDigestFor(user: UserState, widget: string, job: string): string | null {
    if (this.jobDigestOverride !== undefined) return this.jobDigestOverride;
    const j = this.draftJobs(user, widget)[job] as { command?: unknown; limit?: unknown; secrets?: unknown; ask?: unknown } | undefined;
    if (!j) return null;
    const secrets = Array.isArray(j.secrets) ? [...new Set(j.secrets.filter((x): x is string => typeof x === 'string'))].sort() : [];
    const manifest = parseJsonManifest(user.snapshots.draft?.files[`widgets/${widget}/widget.json`]) as { project?: unknown } | undefined;
    const project = typeof manifest?.project === 'string' && manifest.project ? manifest.project : null;
    const command = typeof j.command === 'string' ? j.command.trim() : '';
    const limit = Math.round(this.jobLimitMs(j.limit) / 60_000);
    const asked = j.ask === undefined ? null : readAsk(j.ask);
    const ask = asked && 'ask' in asked ? askDigestPart(asked.ask) : null;
    const text = JSON.stringify({ ...(ask ? { ask } : {}), command, limit, ...(project ? { project } : {}), secrets });
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }

  /** A job's limit as the manifest says it (minutes or hours, at most 12 hours, 1 hour without one). */
  private jobLimitMs(limit: unknown): number {
    const m = typeof limit === 'string' ? /^(\d+)([mh])$/.exec(limit) : null;
    const ms = m ? Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000) : 3_600_000;
    return Math.min(ms, 12 * 3_600_000);
  }

  /** A job's run: the record, the trigger (no trigger result), and its failure when no end arrives. */
  private startJob(user: UserState, widget: string, job: string, input?: unknown): JobRecord {
    const record: JobRecord = { id: randomUUID(), widget, job, state: 'running', progress: null, note: null, message: null, startedAt: new Date().toISOString(), endedAt: null, events: [] };
    user.jobs.set(record.id, record);
    // The digest of what the page showed (the draft's manifest), unless a test asks for none or another.
    const digest = this.jobDigestFor(user, widget, job);
    this.sendTrigger(user.id, { type: 'job-start', id: record.id, widget, job, ...(digest ? { digest } : {}), ...(input !== undefined ? { input } : {}) } as Omit<Trigger, 'id'> & { id: string }, false);
    const timer = setTimeout(() => {
      if (record.state === 'running') this.endJob(user, record, 'failed', 'The workspace did not report the end of the job.');
    }, this.jobLimitMs(this.draftJobs(user, widget)[job]?.limit) + 5 * 60_000);
    timer.unref?.();
    this.pushEvent(user, 'jobs', {});
    return record;
  }

  private async routeDataJobsProjects(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;
    const isInt = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

    // ---- the runner's answer to a query
    if ((m = /^\/api\/workspace\/db-answers\/([^/]+)$/.exec(path)) && method === 'POST') {
      const id = decodeURIComponent(m[1] ?? '');
      const body = (await this.body(req, 1.25 * MB)) as Record<string, unknown>;
      const pendingFirst = user.dbPending.get(id);
      const error = body?.error as { code?: unknown; message?: unknown } | undefined;
      const validError = error && Object.keys(body).length === 1 && Object.keys(error).sort().join(',') === 'code,message' && ['timeout', 'too_large', 'sql_error', 'unavailable'].includes(error.code as string) && typeof error.message === 'string';
      const columnsOk = (cols: unknown) => Array.isArray(cols) && cols.length <= 500 && cols.every((c) => c && typeof c === 'object' && Object.keys(c).sort().join(',') === 'name,type' && typeof c.name === 'string' && c.name.length <= 128 && typeof c.type === 'string' && c.type.length <= 64);
      const depth = (v: unknown, d: number): boolean => d <= 32 && (v === null || typeof v !== 'object' || Object.values(v as object).every((x) => depth(x, d + 1)));
      const validQuery = body && Object.keys(body).sort().join(',') === 'columns,more,rows' && columnsOk(body.columns) && Array.isArray(body.rows) && typeof body.more === 'boolean' &&
        body.rows.length <= (pendingFirst?.rows ?? Infinity) && body.rows.every((r) => Array.isArray(r) && r.length === (body.columns as unknown[]).length) && depth(body.rows, 0);
      const validInfo = body && Object.keys(body).sort().join(',') === 'bytes,tables' && isInt(body.bytes) && Array.isArray(body.tables) &&
        (body.tables as Array<Record<string, unknown>>).every((t) => t && Object.keys(t).sort().join(',') === 'bytes,columns,name,rows' && typeof t.name === 'string' && columnsOk(t.columns) && (typeof t.rows === 'number' && Number.isSafeInteger(t.rows) && t.rows >= -1) && isInt(t.bytes));
      if (!validError && !validQuery && !validInfo) throw new ApiError(400, 'invalid_body', 'Body must be { "columns", "rows", "more" }, { "tables", "bytes" } or { "error": { "code", "message" } }');
      const pending = user.dbPending.get(id);
      if (!pending) throw new ApiError(404, 'unknown_query', 'No query with this id is waiting for an answer (the hub may have stopped waiting)');
      user.dbPending.delete(id);
      user.dbAnswers.push({ id, answer: body });
      pending.resolve(body);
      this.json(res, 200, { ok: true });
      return true;
    }

    // ---- projects (the record, requests, the runner's word on an apply, the state)
    if (path === '/api/workspace/projects' && method === 'GET') {
      this.json(res, 200, { projects: user.projects.record });
      return true;
    }
    if (path === '/api/workspace/projects/requests' && method === 'POST') {
      const body = (await this.body(req, 256 * 1024)) as Record<string, unknown>;
      const problem = projectRequestProblem(body);
      if (problem) throw new ApiError(400, 'invalid_body', problem);
      if (body.kind === 'add' && user.projects.record.some((p) => p.name === body.name)) throw new ApiError(409, 'project_exists', `A project named ${String(body.name)} exists`);
      if (body.kind === 'update' && !user.projects.record.some((p) => p.name === body.name && (body.source === 'packages' ? p.lockSha256 === body.fromLock : p.commit === body.fromCommit))) throw new ApiError(409, 'project_moved', 'Not at that commit or lock');
      const id = randomUUID();
      user.projects.requests.push({ id, body, status: 'pending' });
      this.json(res, 201, { id });
      return true;
    }
    if ((m = /^\/api\/workspace\/projects\/requests\/([^/]+)\/done$/.exec(path)) && method === 'POST') {
      const body = (await this.body(req, 80 * 1024)) as { ok?: boolean; message?: string };
      const r = user.projects.requests.find((x) => x.id === m![1] && x.status === 'applying');
      if (!r) throw new ApiError(404, 'not_found', 'No such request being carried out');
      r.status = body.ok ? 'applied' : 'failed';
      if (body.message) r.message = String(body.message).slice(0, 300);
      if (body.ok) {
        const b = r.body;
        const old = user.projects.record.find((p) => p.name === b.name);
        user.projects.record = user.projects.record.filter((p) => p.name !== b.name);
        user.projects.record.push(
          b.source === 'packages'
            ? { source: 'packages', name: b.name, package: b.package, lock: b.lock, lockSha256: createHash('sha256').update(String(b.lock), 'utf8').digest('hex'), hosts: b.hosts ?? [], purpose: b.purpose ?? old?.purpose ?? '' }
            : { source: 'repository', name: b.name, url: b.url, commit: b.commit, hosts: b.hosts ?? [], fetchSecret: b.kind === 'add' ? (b.fetchSecret ?? null) : (old?.fetchSecret ?? null), purpose: b.purpose ?? old?.purpose ?? '' },
        );
      }
      this.json(res, 200, { ok: true });
      return true;
    }
    if (path === '/api/workspace/projects/state' && method === 'PUT') {
      // With each project's contract, as the hub takes it.
      const body = (await this.body(req, 512 * 1024)) as { projects?: unknown[] };
      // As the hub: a state is kept only for a project of the record.
      const named = new Set(user.projects.record.map((p) => p.name));
      user.projects.state = Array.isArray(body.projects) ? body.projects.filter((p) => named.has(String((p as { name?: unknown })?.name))) : [];
      this.json(res, 200, { ok: true });
      return true;
    }
    // ---- the runner's answers about a table, the kept originals and the notes, and what holds
    if ((m = /^\/api\/workspace\/(kept-answers|assistant-answers|notes-answers)\/([^/]+)$/.exec(path)) && method === 'POST') {
      const id = decodeURIComponent(m[2] ?? '');
      const body = (await this.body(req, 256 * 1024)) as Record<string, unknown>;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_body', 'an answer is an object');
      const pending = user.dbPending.get(id);
      if (!pending) throw new ApiError(404, 'unknown_answer', 'No question with this id is waiting for an answer');
      user.dbPending.delete(id);
      user.dbAnswers.push({ id, answer: body });
      pending.resolve(body);
      this.json(res, 200, { ok: true });
      return true;
    }
    if (path === '/api/workspace/assistant-grants' && method === 'PUT') {
      const body = (await this.body(req, 256 * 1024)) as Record<string, unknown>;
      if (!body || !isInt(body.version) || !Array.isArray(body.results)) throw new ApiError(400, 'invalid_body', 'Body must be { "version", "results" }');
      user.assistantReports.push(body);
      this.json(res, 200, { ok: true });
      return true;
    }

    // ---- the allowance
    if (path === '/api/workspace/usage' && method === 'PUT') {
      const body = (await this.body(req, 4096)) as Record<string, unknown>;
      const keys = body ? Object.keys(body).filter((k) => k !== 'databasePresent').sort().join(',') : '';
      if (!body || keys !== 'database,files,limit,over' || !isInt(body.files) || !isInt(body.database) || !isInt(body.limit) || (body.limit as number) < 1 || typeof body.over !== 'boolean' || (body.databasePresent !== undefined && typeof body.databasePresent !== 'boolean')) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "files", "database", "limit", "over" }: bytes, and whether the two together are over the limit');
      }
      user.usage = { files: body.files as number, database: body.database as number, limit: body.limit as number, over: body.over, reportedAt: new Date().toISOString() };
      user.uploads.push('usage');
      // As the hub: `storage`, and `jobs`, since whether a job may start depends on it.
      this.pushEvent(user, 'storage', {});
      this.pushEvent(user, 'jobs', {});
      this.json(res, 200, { ok: true, protected: user.secrets?.protected === true });
      return true;
    }
    if (path === '/api/me/storage' && method === 'GET') {
      this.requireSession(who.via);
      const used = [...user.data.values()].reduce((sum, d) => sum + Buffer.byteLength(JSON.stringify(d.data)) + 100, 0);
      this.json(res, 200, { used, limit: 200 * MB, workspace: user.usage ?? null });
      return true;
    }

    // ---- jobs
    if (path === '/api/jobs' && method === 'GET') {
      // As the hub answers it (crates/workbench/src/jobs): every declared job of the draft, flat, with the
      // run that is going or the last one.
      this.requireSession(who.via);
      const files = user.snapshots.draft?.files ?? {};
      const widgets = Object.keys(files).map((f) => /^widgets\/([^/]+)\/widget\.json$/.exec(f)?.[1]).filter((w): w is string => Boolean(w)).sort();
      const shown = (r: JobRecord) => ({ id: r.id, widget: r.widget, job: r.job, state: r.state, progress: r.progress, note: r.note, message: r.message, startedAt: r.startedAt, endedAt: r.endedAt, stopping: false });
      const jobs = widgets.flatMap((widget) =>
        Object.entries(this.draftJobs(user, widget)).map(([job, d]) => {
          const runs = [...user.jobs.values()].filter((r) => r.widget === widget && r.job === job);
          const run = runs.find((r) => r.state === 'running') ?? runs[runs.length - 1] ?? null;
          return { widget, job, title: typeof d?.title === 'string' ? d.title : job, limit: typeof d?.limit === 'string' ? d.limit : '1h', run: run ? shown(run) : null };
        }),
      );
      const running = [...user.jobs.values()].find((r) => r.state === 'running')?.id ?? null;
      const available = user.secrets?.protected === true;
      this.json(res, 200, { available, reason: available ? null : 'not_protected', jobs, running, requests: user.jobRequests, workspace: this.workspace(user), over: user.usage?.over ?? false });
      return true;
    }
    if ((m = /^\/api\/widgets\/([^/]+)\/jobs\/([^/]+)\/start$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const widget = decodeURIComponent(m[1] ?? '');
      const job = decodeURIComponent(m[2] ?? '');
      // In the hub's order (unknown_job, not_protected, over_allowance, job_running, workspace_offline).
      if (!WIDGET_NAME.test(widget) || !(job in this.draftJobs(user, widget))) throw new ApiError(404, 'unknown_job', `Widget "${widget.slice(0, 40)}" has no job "${job.slice(0, 40)}"`);
      if (user.secrets?.protected !== true) throw new ApiError(409, 'not_protected', 'A workspace without separate users has no jobs');
      if (user.usage?.over) throw new ApiError(409, 'over_allowance', 'The workspace is over its allowance for files and database');
      if ([...user.jobs.values()].some((r) => r.state === 'running')) throw new ApiError(409, 'job_running', 'A job is running in this workspace; one runs at a time');
      this.requireOnline(user);
      const started = (await this.body(req).catch(() => null)) as { input?: unknown } | null;
      const record = this.startJob(user, widget, job, started && typeof started === 'object' ? started.input : undefined);
      this.json(res, 202, { id: record.id });
      return true;
    }
    if ((m = /^\/api\/jobs\/([^/]+)\/stop$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const record = user.jobs.get(decodeURIComponent(m[1] ?? ''));
      if (!record) throw new ApiError(404, 'unknown_job', 'No such job');
      if (record.state !== 'running') throw new ApiError(409, 'not_running', 'The job is not running');
      this.sendTrigger(user.id, { type: 'job-stop', id: record.id } as Omit<Trigger, 'id'> & { id: string }, false);
      const { events: _events, lastProgressAt: _at, ...run } = record;
      this.json(res, 200, { run });
      return true;
    }
    // The user's own published widgets that fit a request. This mock answers by words.
    if (path === '/api/widgets/search' && method === 'POST' && this.opts.mode === 'server') {
      const body = (await this.body(req, 8192)) as { q?: unknown };
      const q = typeof body?.q === 'string' ? body.q.trim() : '';
      if (!q || q.length > 500) throw new ApiError(400, 'invalid_body', 'q must be 1 to 500 characters');
      const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1);
      const files = user.snapshots.published?.files ?? {};
      const matches = [];
      for (const [rel, text] of Object.entries(files)) {
        const name = /^widgets\/([^/]+)\/widget\.json$/.exec(rel)?.[1];
        if (!name) continue;
        let manifest: { title?: unknown; description?: unknown } = {};
        try {
          manifest = JSON.parse(text) as typeof manifest;
        } catch {
          continue;
        }
        const title = typeof manifest.title === 'string' ? manifest.title : name;
        const description = typeof manifest.description === 'string' ? manifest.description : '';
        const all = `${name} ${title} ${description}`.toLowerCase();
        if (words.length > 0 && words.every((w) => all.includes(w))) matches.push({ kind: 'own', widget: name, title, description, score: null });
      }
      // The library's entries join, after the user's own widgets.
      const entries = this.matchEntries(words, user);
      this.json(res, 200, { by: 'words', matches: [...matches, ...entries.map((entry) => ({ kind: 'entry', entry, score: null }))].slice(0, 3) });
      return true;
    }
    if (path === '/api/workspace/jobs/requests' && method === 'POST') {
      if (who.via !== 'run' || user.chat.runs.get(who.run)?.mode !== 'builder') throw new ApiError(403, 'builder_only', 'Only a builder run asks for a job, with its own run token; the user starts it on the page');
      const body = (await this.body(req, 4096)) as { widget?: unknown; job?: unknown; input?: unknown };
      const widget = typeof body?.widget === 'string' ? body.widget : '';
      const job = typeof body?.job === 'string' ? body.job : '';
      if (!WIDGET_NAME.test(widget) || !(job in this.draftJobs(user, widget))) throw new ApiError(404, 'unknown_job', `Widget "${widget.slice(0, 40)}" has no job "${job.slice(0, 40)}"`);
      user.jobRequests.push({ run: who.run, widget, job, at: new Date().toISOString(), ...(body.input !== undefined ? { input: body.input } : {}) });
      this.pushEvent(user, 'jobs', {});
      this.json(res, 201, { request: randomUUID(), message: 'Asked. The user starts it on the page, under your answer; nothing runs before that.' });
      return true;
    }
    if ((m = /^\/api\/workspace\/jobs\/([^/]+)\/events$/.exec(path)) && method === 'POST') {
      const record = user.jobs.get(decodeURIComponent(m[1] ?? ''));
      if (!record) throw new ApiError(404, 'unknown_job', 'No such job');
      const body = (await this.body(req, 8192)) as Record<string, unknown>;
      // The code of a message of the runner's own may come beside it.
      if (body && typeof body === 'object' && 'messageSaid' in body && !isSaid(body.messageSaid)) throw new ApiError(400, 'invalid_body', 'messageSaid must be a code with its values');
      const keys = body && typeof body === 'object' ? Object.keys(body).filter((k) => k !== 'messageSaid').sort().join(',') : '';
      const progress = ['note', 'note,progress', 'progress'].includes(keys) && (body.progress === undefined || (typeof body.progress === 'number' && body.progress >= 0 && body.progress <= 1)) && (body.note === undefined || typeof body.note === 'string');
      // A refused start may say "code": "job_changed".
      const done = ['done,message,ok', 'done,ok', 'code,done,message,ok'].includes(keys) && body.done === true && typeof body.ok === 'boolean' && (body.message === undefined || typeof body.message === 'string') && (body.code === undefined || (body.code === 'job_changed' && body.ok === false));
      const stopped = ['message,stopped', 'stopped'].includes(keys) && body.stopped === true && (body.message === undefined || typeof body.message === 'string');
      if (!progress && !done && !stopped) throw new ApiError(400, 'invalid_body', 'Body must be { "progress", "note" }, { "done": true, "ok", "message" } or { "stopped": true, "message" }');
      if (record.state !== 'running') throw new ApiError(409, 'job_ended', 'This job has ended');
      if (progress && record.lastProgressAt !== undefined && Date.now() - record.lastProgressAt < 900) throw new ApiError(429, 'too_fast', 'progress at most once a second');
      record.events.push(body);
      if (progress) {
        record.lastProgressAt = Date.now();
        if (typeof body.progress === 'number') record.progress = body.progress;
        if (typeof body.note === 'string') record.note = body.note.slice(0, 200);
        this.pushEvent(user, 'jobs', {});
      } else if (done) this.endJob(user, record, body.ok ? 'done' : 'failed', typeof body.message === 'string' ? body.message.slice(0, 500) : null);
      else this.endJob(user, record, 'stopped', typeof body.message === 'string' ? body.message.slice(0, 500) : null);
      this.json(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  private endJob(user: UserState, record: JobRecord, state: JobRecord['state'], message: string | null): void {
    record.state = state;
    record.message = message;
    record.endedAt = new Date().toISOString();
    this.pushEvent(user, 'jobs', {});
  }

  /** A new upload of this user's, kept until the runner fetched it. */
  private newUpload(user: UserState, name: string, type: string, data: Buffer): ChatUpload {
    const upload: ChatUpload = {
      id: `up_${randomBytes(24).toString('base64url')}`, name, size: data.length, type, data, createdAt: new Date().toISOString(),
      run: null, fetched: 0, deleted: false, extra: null, failFetch: null,
    };
    user.chatUploads.set(upload.id, upload);
    return upload;
  }

  /**
   * Files attached to a message, as the hub (crates/chat) has them. POST /api/chat/uploads (a session
   * only): the body is the file (at most 25 MB, else 413 too_large), its name percent-encoded in
   * X-Upload-Name (control characters become spaces, trimmed, 1 to 255 characters, else 400
   * invalid_name), its type in Content-Type (type/subtype without parameters, else
   * application/octet-stream); 201 { id, name, size, type }, the id `up_` and 32 characters of
   * base64url; 409 not_protected, no_file_space (no usage report), over_allowance,
   * workspace_offline, uploads_full (more than 200 MB waiting). GET /api/workspace/uploads/:id (the
   * workspace token only, its own user's) answers the bytes as application/octet-stream with
   * Content-Length, X-Upload-Name and X-Upload-Type; DELETE answers { "ok": true } and deletes the
   * copy; 404 unknown_upload for anything else. Any other caller gets 403 token_not_allowed.
   */
  /** An entry as the answers of the library give it, for this user. */
  private entryOf(entry: MockEntry, user: UserState): LibraryEntry {
    const { files: _files, example: _example, hidden: _hidden, ...fields } = entry;
    return { ...fields, mine: entry.mine && user.id !== '' };
  }

  /** The visible entries every word of `words` is in (title, description or a tag), as a mock answers by words. */
  private matchEntries(words: string[], user: UserState): LibraryEntry[] {
    if (words.length === 0) return [];
    return this.library
      .filter((e) => !e.hidden)
      .filter((e) => {
        const all = `${e.title} ${e.description} ${e.tags.join(' ')}`.toLowerCase();
        return words.every((w) => all.includes(w));
      })
      .map((e) => this.entryOf(e, user));
  }

  /**
   * Publishing from a source, as the hub (crates/workbench) has it: a source's publish, checked by the
   * hub, reaches the runner as the trigger `{ "type": "publish", "id", "kind", "name", "source",
   * "version", "place" }`; GET /api/workspace/publish/:id (the workspace token, its own user's) answers
   * what was published, a widget as `{ "files": [{ "path", "content" }] }` (application/json) and a
   * site as a site's upload form with `version` as the source's word (application/octet-stream),
   * with Content-Length; POST /api/workspace/publish/:id/take, right before the commit, answers 200, or
   * 410 `ended` once the publish was ended (`endPublish`); POST /api/workspace/publish/:id/done takes
   * `{ "ok", "commit" }` or `{ "ok": false, "code", "message" }`; 404 unknown_publish for anything else.
   */
  publish(user: string, trigger: { id?: string; kind: 'widget' | 'site'; name: string; source: string; version: string; place: boolean }, body: Buffer): { id: string; done: Promise<Record<string, unknown>> } {
    const state = this.user(user);
    const id = trigger.id ?? `pb_${randomBytes(12).toString('base64url')}`;
    let resolve: (result: Record<string, unknown>) => void = () => {};
    const done = new Promise<Record<string, unknown>>((r) => (resolve = r));
    state.publishes.set(id, { body, kind: trigger.kind, fetched: 0, done: resolve });
    this.sendTrigger(user, { type: 'publish', ...trigger, id } as never, false);
    return { id, done };
  }

  /** For tests: the publish's source was ended; its `take` answers 410 from now on. */
  endPublish(user: string, id: string): void {
    const waiting = this.user(user).publishes.get(id);
    if (waiting) waiting.ended = true;
  }

  private async routePublish(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    const m = /^\/api\/workspace\/publish\/([^/]+)(\/done|\/take)?$/.exec(path);
    if (!m) return false;
    if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', "only the workspace's runner fetches and takes a publish");
    const waiting = user.publishes.get(decodeURIComponent(m[1] ?? ''));
    if (!waiting) throw new ApiError(404, 'unknown_publish', 'no publish with this id waits for this workspace');
    if (!m[2] && method === 'GET') {
      waiting.fetched++;
      res.writeHead(200, { 'content-type': waiting.kind === 'site' ? 'application/octet-stream' : 'application/json', 'content-length': String(waiting.body.length) });
      res.end(waiting.body);
      return true;
    }
    if (m[2] === '/take' && method === 'POST') {
      // A publish whose source was ended answers 410, and the runner commits nothing.
      if (waiting.ended) throw new ApiError(410, 'ended', 'this publish is not on its way any more');
      waiting.taken = true;
      this.json(res, 200, { ok: true });
      return true;
    }
    if (m[2] && method === 'POST') {
      const body = (await this.body(req, 16 * 1024)) as Record<string, unknown>;
      user.publishDone.push({ id: m[1] ?? '', ...body });
      user.publishes.delete(m[1] ?? '');
      waiting.done?.(body);
      this.json(res, 200, { ok: true });
      return true;
    }
    throw new ApiError(405, 'method_not_allowed', `No route for ${method} ${path}`);
  }

  /**
   * Downloading one's tiles, as the hub (crates/workbench) has it: a download of the person's tiles
   * reaches the runner as the trigger `{ "type": "export", "id" }`, answered on its own path: PUT
   * /api/workspace/export/:id (the workspace token, its own user's) takes the body runner/src/export.ts
   * makes, while the hub waits for that id; 404 unknown_export for anything else. The hub checks the
   * body; this mock hands it to the test as it came.
   */
  askExport(user: string, id: string = randomUUID()): { id: string; body: Promise<Buffer> } {
    const state = this.user(user);
    const body = new Promise<Buffer>((resolve) => state.exports.set(id, resolve));
    this.sendTrigger(user, { type: 'export', id } as never, false);
    return { id, body };
  }

  private async routeExport(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    const m = /^\/api\/workspace\/export\/([^/]+)$/.exec(path);
    if (!m) return false;
    if (method !== 'PUT') throw new ApiError(405, 'method_not_allowed', `No route for ${method} ${path}`);
    if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', "this path is the runner's own answer, with the workspace token");
    const id = decodeURIComponent(m[1] ?? '');
    const waiting = user.exports.get(id);
    if (!waiting) throw new ApiError(404, 'unknown_export', 'nothing waits for these files');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      // The hub's bound: the first line and 32 MB of files.
      if (size > 256 * 1024 + 32 * MB + 1) throw new ApiError(413, 'export_too_large', 'the files have more than 32 MB together');
      chunks.push(chunk as Buffer);
    }
    user.exports.delete(id);
    waiting(Buffer.concat(chunks));
    this.json(res, 200, { ok: true });
    return true;
  }

  /** The runner's uploads of the workspace's sites, with the workspace token. */
  private async routeSites(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    if (this.opts.mode !== 'server') return false;
    if (path === '/api/workspace/sites' && method === 'GET') {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', "this path is the runner's own upload, with the workspace token");
      this.json(res, 200, { draft: Object.fromEntries(user.sites.draft), published: Object.fromEntries(user.sites.published) });
      return true;
    }
    const m = /^\/api\/workspace\/sites\/(draft|published)\/([^/]+)$/.exec(path);
    if (!m || (method !== 'PUT' && method !== 'DELETE')) return false;
    if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', "this path is the runner's own upload, with the workspace token");
    const view = m[1] as 'draft' | 'published';
    const name = decodeURIComponent(m[2] ?? '');
    if (method === 'DELETE') {
      user.sites[view].delete(name);
      this.json(res, 200, { ok: true });
      return true;
    }
    // The body's first line is its header (runner/src/sites.ts), which names the site's hash.
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const end = body.indexOf(10);
    let hash: unknown;
    try {
      hash = (JSON.parse(body.subarray(0, end < 0 ? body.length : end).toString('utf8')) as { hash?: unknown }).hash;
    } catch {
      hash = undefined;
    }
    if (typeof hash !== 'string') throw new ApiError(400, 'invalid_site', 'the upload does not begin with its header');
    user.sites[view].set(name, hash);
    this.json(res, 200, { ok: true, version: 1 });
    return true;
  }

  private async routeLibraryOffers(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, url: URL, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;
    const library = this.opts.mode === 'server';
    // ---- the runner's prepared copies (the workspace token; the auth above refuses others)
    if (path === '/api/workspace/offers' && method === 'GET') {
      if (!library) throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'The runner lists its prepared offers with its workspace token');
      this.json(res, 200, { offers: [...user.offers].map(([widget, o]) => ({ widget, hash: o.hash })) });
      return true;
    }
    // ---- the files of tiles that run at a connector (the hub's checks are its own tests')
    if (path === '/api/workspace/tile-runs' && method === 'GET') {
      if (!library) throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
      this.json(res, 200, { tiles: Object.fromEntries([...user.tileRuns].map(([widget, t]) => [widget, t.digest])) });
      return true;
    }
    if ((m = /^\/api\/workspace\/tile-runs\/([^/]+)$/.exec(path)) && (method === 'PUT' || method === 'DELETE')) {
      if (!library) throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'The runner uploads a tile\'s files with its workspace token');
      const widget = decodeURIComponent(m[1] ?? '');
      if (!WIDGET_NAME.test(widget)) throw new ApiError(400, 'invalid_widget_name', 'Not a widget name');
      user.tileRunUploads.push({ method, widget });
      if (method === 'DELETE') {
        user.tileRuns.delete(widget);
        this.json(res, 200, { ok: true });
        return true;
      }
      const body = (await this.body(req, 8 * MB)) as { commit?: unknown; files?: Array<{ path: string; exec: boolean; content: string }> };
      if (user.tileRunsTooEarly > 0) {
        user.tileRunsTooEarly--;
        throw new ApiError(409, 'not_marked', 'The published view has no such tile that runs at a connector');
      }
      if (!body || typeof body.commit !== 'string' || !Array.isArray(body.files)) throw new ApiError(400, 'invalid_body', 'Body must be { "commit", "files" }');
      const digest = tileRunDigest(body.files.map((f) => ({ path: f.path, exec: f.exec, bytes: Buffer.from(f.content, 'base64') })));
      user.tileRuns.set(widget, { commit: body.commit, files: body.files, digest });
      this.json(res, 200, { ok: true, digest });
      return true;
    }
    if ((m = /^\/api\/workspace\/offers\/([^/]+)$/.exec(path)) && (method === 'PUT' || method === 'DELETE')) {
      if (!library) throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'The runner uploads its prepared offers with its workspace token');
      const widget = decodeURIComponent(m[1] ?? '');
      if (!WIDGET_NAME.test(widget)) throw new ApiError(400, 'invalid_widget_name', 'Not a widget name');
      if (method === 'DELETE') {
        user.offers.delete(widget);
        user.offerUploads.push({ method, widget });
        this.json(res, 200, { ok: true });
        return true;
      }
      const body = (await this.body(req, 2 * MB)) as Partial<PreparedUpload>;
      if (!body || typeof body.commit !== 'string' || typeof body.hash !== 'string' || !Array.isArray(body.files) || !Array.isArray(body.problems)) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "commit", "files", "problems", "hash" }');
      }
      let total = 0;
      for (const f of body.files) {
        if (!f || typeof f.path !== 'string' || !OFFER_FILE.test(f.path) || typeof f.content !== 'string') throw new ApiError(400, 'invalid_path', 'A prepared copy has only index.html, widget.json, example.json and its refresh and connect scripts');
        if (Buffer.byteLength(f.content) > 256 * 1024) throw new ApiError(413, 'too_large', `${f.path} is larger than 256 KB`);
        total += Buffer.byteLength(f.content);
      }
      if (total > 512 * 1024) throw new ApiError(413, 'too_large', 'A prepared copy has at most 512 KB');
      for (const p of body.problems) {
        if (!p || typeof p.file !== 'string' || !OFFER_PROBLEM_REASONS.includes(p.reason) || !(p.line === null || Number.isInteger(p.line))) throw new ApiError(400, 'invalid_body', 'A problem is { file, line, reason }');
      }
      user.offers.set(widget, { commit: body.commit, files: body.files, problems: body.problems, hash: body.hash });
      user.offerUploads.push({ method, widget });
      this.json(res, 200, { ok: true });
      return true;
    }
    if (!library && (path === '/api/library' || path.startsWith('/api/library/') || /^\/api\/workspace\/runs\/[^/]+\/offers$/.test(path))) {
      throw new ApiError(404, 'not_found', `No route for ${method} ${path}`);
    }
    // ---- a builder's check of a prepared copy (its run token only)
    if (path === '/api/library/check' && method === 'POST') {
      if (who.via !== 'run' || user.chat.runs.get(who.run)?.mode !== 'builder') throw new ApiError(403, 'token_not_allowed', 'Only a builder run checks a prepared copy');
      const body = (await this.body(req, 2 * MB)) as { widget?: unknown; files?: unknown; problems?: unknown };
      const widget = typeof body?.widget === 'string' ? body.widget : '';
      if (!WIDGET_NAME.test(widget) || !Array.isArray(body.files) || !Array.isArray(body.problems)) throw new ApiError(400, 'invalid_body', 'Body must be { "widget", "files", "problems" }');
      const files = body.files as Array<{ path: string; content: string }>;
      user.offerChecks.push({ widget, files, problems: body.problems, run: who.run });
      const problems: Array<{ file: string; line: number | null; reason: string; message: string }> = [];
      for (const p of body.problems as Array<{ file: string; line: number | null; reason: string; secret?: string }>) {
        if (!OFFER_PROBLEM_REASONS.includes(p?.reason)) continue;
        problems.push({ file: p.file, line: p.line, reason: p.reason, message: p.reason === 'secret_value' ? `the value of the secret ${p.secret ?? ''} is in this file` : `the runner left this out (${p.reason})` });
      }
      // Enough of the hub's check of the files to see the plumbing: an address is a fault, with its line.
      for (const f of files) {
        f.content.split('\n').forEach((text, i) => {
          if (/[^\s@]+@[^\s@/]+\.[a-z]{2,}/i.test(text)) problems.push({ file: f.path, line: i + 1, reason: 'email', message: 'an email address' });
        });
      }
      this.json(res, 200, { problems, project: user.offerCheckProject });
      return true;
    }
    // ---- the library's reading paths (a session, or a builder run's token: runTokenAllows)
    if (path === '/api/library' && method === 'GET') {
      if (who.via === 'token') throw new ApiError(403, 'token_not_allowed', 'A workspace token does not read the library');
      const q = url.searchParams.get('q');
      if (q === null) {
        this.json(res, 200, { entries: this.library.filter((e) => !e.hidden).map((e) => this.entryOf(e, user)) });
        return true;
      }
      if (!q.trim() || q.length > 500) throw new ApiError(400, 'invalid_body', 'q must be 1 to 500 characters');
      const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1);
      this.json(res, 200, { by: 'words', entries: this.matchEntries(words, user).slice(0, 24).map((e) => ({ ...e, score: null })) });
      return true;
    }
    if ((m = /^\/api\/library\/([^/]+)$/.exec(path)) && method === 'GET') {
      if (who.via === 'token') throw new ApiError(403, 'token_not_allowed', 'A workspace token does not read the library');
      const entry = this.library.find((e) => e.id === decodeURIComponent(m![1] ?? '') && !e.hidden);
      if (!entry) throw new ApiError(404, 'unknown_entry', 'There is no such entry in the library');
      this.json(res, 200, { ...this.entryOf(entry, user), files: entry.files, example: entry.example });
      return true;
    }
    // ---- the offer cards of a builder's answer (its own run's token)
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/offers$/.exec(path)) && method === 'POST') {
      const run = decodeURIComponent(m[1] ?? '');
      if (who.via !== 'run' || who.run !== run || user.chat.runs.get(run)?.mode !== 'builder') throw new ApiError(403, 'token_not_allowed', 'A builder run attaches offer cards to its own answer, with its run token');
      const body = (await this.body(req, 16 * 1024)) as { offers?: unknown };
      const offers = body?.offers;
      if (!Array.isArray(offers) || offers.length < 1 || offers.length > 3 || !offers.every((o) => o && typeof o.entry === 'string' && typeof o.sentence === 'string' && o.sentence.trim())) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "offers": [{ "entry", "sentence" }] }, 1 to 3');
      }
      for (const o of offers as Array<{ entry: string }>) {
        if (!this.library.some((e) => e.id === o.entry && !e.hidden)) throw new ApiError(404, 'unknown_entry', `There is no entry ${o.entry.slice(0, 60)} in the library`);
      }
      user.offerCards.set(run, (offers as Array<{ entry: string; sentence: string }>).map((o) => ({ entry: o.entry, sentence: o.sentence.slice(0, 300) })));
      this.json(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  private async routeFilesAndUploads(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;
    // ---- files given to the person (crates/tiles; a picture is told by
    // its first bytes here, where the hub decodes and encodes it anew, and nothing else is checked)
    if (path === '/api/workspace/files' && method === 'POST') {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'given files are uploaded through the workspace runner');
      if (req.headers['content-length'] === undefined) throw new ApiError(411, 'length_required', 'a given file declares its length (Content-Length)');
      if (Number(req.headers['content-length']) > 20 * MB) throw new ApiError(413, 'file_too_large', 'a given file has at most 20 MB');
      const widget = String(req.headers['x-file-widget'] ?? '');
      const key = String(req.headers['x-file-key'] ?? '');
      let name = 'file';
      try {
        name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file')) || 'file';
      } catch {
        name = 'file';
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const bytes = Buffer.concat(chunks);
      const kind = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg' : null;
      if (widget && !kind) throw new ApiError(400, 'unsupported_image', `not kept as a picture of "${widget}": it is not a PNG, JPEG, WebP or GIF picture`);
      const record: GivenRecord = { id: randomBytes(12).toString('hex'), kind: widget ? 'widget' : 'chat', name, size: bytes.length, picture: kind !== null, type: kind ?? 'application/octet-stream', widget: widget || null, key: key || null, bytes };
      for (const [id, old] of user.given) if (widget && old.widget === widget && old.key === key) user.given.delete(id);
      user.given.set(record.id, record);
      this.json(res, 201, { id: record.id, ref: widget ? null : `file:${record.id}`, name, size: record.size, picture: record.picture, type: record.type, ...(widget ? { widget, key, width: 1, height: 1, frames: 1 } : {}) });
      return true;
    }
    if (path === '/api/workspace/files' && method === 'GET') {
      const files = [...user.given.values()].map((f) => ({ id: f.id, ref: f.kind === 'chat' ? `file:${f.id}` : null, kind: f.kind, name: f.name, size: f.size, picture: f.picture, type: f.type, widget: f.widget, key: f.key, createdAt: '2026-12-03T10:00:00.000Z', expiresAt: f.kind === 'chat' ? '2027-01-02T10:00:00.000Z' : null, expired: false }));
      const used = files.reduce((n, f) => n + f.size, 0);
      this.json(res, 200, { used, kept: used + 2048, limit: 100 * MB, files });
      return true;
    }
    if ((m = /^\/api\/workspace\/files\/([^/]+)$/.exec(path)) && method === 'DELETE') {
      const id = decodeURIComponent(m[1] ?? '').replace(/^file:/, '');
      if (!user.given.delete(id)) throw new ApiError(404, 'not_found', 'there is no such file');
      this.json(res, 200, { ok: true });
      return true;
    }
    if (path === '/api/chat/uploads' && method === 'POST') {
      if (who.via !== 'session') throw new ApiError(403, 'token_not_allowed', 'Only the signed-in owner attaches files');
      if (user.secretsUnprotected || user.secrets?.protected !== true) throw new ApiError(409, 'not_protected', 'files can be attached once your workspace runs with separate users');
      if (!user.usage) throw new ApiError(409, 'no_file_space', 'your workspace has no file space yet, so files cannot be attached');
      if (user.usage.over) throw new ApiError(409, 'over_allowance', 'your workspace is over its allowance for files and the database');
      if (!this.online(user.id)) throw new ApiError(409, 'workspace_offline', 'your workspace is offline');
      let name = '';
      try {
        name = decodeURIComponent(String(req.headers['x-upload-name'] ?? ''));
      } catch {
        name = '';
      }
      name = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
      if (!name || [...name].length > 255) throw new ApiError(400, 'invalid_name', 'send the file\'s name, percent-encoded, in X-Upload-Name (at most 255 characters)');
      const raw = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const type = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(raw) && raw.length <= 100 ? raw : 'application/octet-stream';
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > 25 * MB) throw new ApiError(413, 'too_large', 'a file may have at most 25 MB');
        chunks.push(chunk as Buffer);
      }
      const waiting = [...user.chatUploads.values()].filter((u) => !u.deleted).reduce((sum, u) => sum + u.size, 0);
      if (waiting + size > 200 * MB) throw new ApiError(409, 'uploads_full', 'at most 200 MB of files may wait for your workspace at a time');
      const upload = this.newUpload(user, name, type, Buffer.concat(chunks));
      this.json(res, 201, { id: upload.id, name: upload.name, size: upload.size, type: upload.type });
      return true;
    }
    if ((m = /^\/api\/workspace\/uploads\/([^/]+)$/.exec(path)) && (method === 'GET' || method === 'DELETE')) {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'only the workspace runner fetches the files attached to a message');
      const upload = user.chatUploads.get(decodeURIComponent(m[1] ?? ''));
      if (!upload || upload.deleted) throw new ApiError(404, 'unknown_upload', 'there is no such file waiting for this workspace');
      if (method === 'DELETE') {
        upload.deleted = true;
        upload.data = null;
        this.json(res, 200, { ok: true });
        return true;
      }
      if (upload.failFetch) throw new ApiError(upload.failFetch.status, upload.failFetch.code, 'The test asked for this answer');
      upload.fetched += 1;
      const body = Buffer.concat([upload.data ?? Buffer.alloc(0), upload.extra ?? Buffer.alloc(0)]);
      // A test's bytes after the file go out without a length, so that only the runner's own limit stops them.
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        ...(upload.extra ? {} : { 'content-length': String(body.length) }),
        'x-upload-name': encodeURIComponent(upload.name),
        'x-upload-type': upload.type || 'application/octet-stream',
      });
      // In pieces, as a large file comes.
      for (let at = 0; at < body.length; at += 64 * 1024) {
        if (!res.write(body.subarray(at, at + 64 * 1024))) await new Promise((r) => (res.once('drain', r), res.once('close', r)));
        if (res.destroyed) return true;
      }
      res.end();
      return true;
    }
    return false;
  }

  private async routeChecks(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;
    // The page starts a check: two run tokens, one with a builder's rights and one with an
    // assistant's, which end with the check's report (or with a trigger the runner refused).
    if ((m = /^\/api\/agents\/([^/]+)\/check$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const agent = decodeURIComponent(m[1] ?? '');
      if (!(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'unknown_agent', 'Unknown agent');
      this.requireOnline(user);
      if ([...user.checks.values()].some((c) => !c.ended && c.agent === agent)) throw new ApiError(409, 'check_in_progress', 'A check of this agent is going');
      if (!user.agents?.[agent] || this.signedOut(user, agent)) throw new ApiError(409, 'not_signed_in', 'The agent is not signed in');
      const unavailable = this.unavailable(user, agent);
      if (unavailable) throw new ApiError(409, 'agent_unavailable', unavailable);
      if (CONVERSATIONS.some((c) => user.chat.conversations[c].current)) throw new ApiError(409, 'run_in_progress', 'A run is going; check when it has ended');
      // One-time tokens of 128 bits and more, only with a public name (two for the
      // redirect, whose second name counts only on another host name: a list of sites names hosts).
      const origin = this.publicOrigin ?? null;
      const widgetOrigin = origin && this.widgetOrigin && new URL(this.widgetOrigin).hostname !== new URL(origin).hostname ? this.widgetOrigin : null;
      const record: CheckRecord = {
        id: `ck_${randomBytes(9).toString('base64url')}`, agent, startedAt: Date.now(), runs: { builder: '', assistant: '' }, report: null, ended: false,
        probe: origin ? randomBytes(24).toString('base64url') : null, probeAskedAt: null,
        probeSecond: origin && widgetOrigin ? randomBytes(24).toString('base64url') : null, probeRedirectedAt: null,
      };
      const runTokens: Record<string, string> = {};
      for (const kind of ['builder', 'assistant'] as const) {
        const run: ChatRun = { ...this.newRun(agent, kind, 'chat'), status: 'running', startedAt: new Date().toISOString() };
        user.chat.runs.set(run.id, run);
        const token = `br_${randomBytes(32).toString('base64url')}`;
        this.runTokens.set(sha256(token), { user: user.id, run: run.id });
        this.issuedRunTokens.set(run.id, sha256(token));
        record.runs[kind] = run.id;
        runTokens[kind] = token;
      }
      user.checks.set(record.id, record);
      const level = user.internet.assistant;
      const probes = {
        ...(record.probe ? { probe: `${origin}/api/probe/${record.probe}` } : {}),
        ...(record.probe && record.probeSecond ? { probeRedirect: `${origin}/api/probe/${record.probe}/away` } : {}),
      };
      const { outcome } = this.sendTrigger(user.id, { type: 'agent-check', agent, check: record.id, runTokens, internet: level, ...(level === 'sites' ? { sites: [...user.internet.sites] } : {}), ...probes });
      void outcome.then((o) => {
        if (!o.ok && !record.ended) this.endCheck(user, record);
      });
      this.json(res, 202, { check: record.id });
      return true;
    }
    // Whether the probe, and the redirect's target, were asked for.
    if ((m = /^\/api\/workspace\/checks\/([^/]+)\/probe$/.exec(path)) && method === 'GET') {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'For the workspace token only');
      const record = user.checks.get(decodeURIComponent(m[1] ?? ''));
      if (!record) throw new ApiError(404, 'unknown_check', 'No such check');
      if (record.ended) throw new ApiError(409, 'check_ended', 'This check has ended');
      this.json(res, 200, { asked: record.probeAskedAt !== null, redirected: record.probeRedirectedAt !== null });
      return true;
    }
    // The runner's one report.
    if ((m = /^\/api\/workspace\/checks\/([^/]+)$/.exec(path)) && method === 'POST') {
      const record = user.checks.get(decodeURIComponent(m[1] ?? ''));
      if (!record) throw new ApiError(404, 'unknown_check', 'No such check');
      if (record.ended) throw new ApiError(409, 'check_ended', 'This check has ended');
      const body = (await this.body(req, 64 * 1024)) as Record<string, unknown>;
      const points = body?.points as Record<string, unknown> | undefined;
      const steps = body?.steps;
      // The network may be "open", the user's choice.
      const POINT = ['confirmed', 'failed', 'not_possible', 'open', 'unconfirmed'];
      const OUTCOME = ['ok', 'failed', 'not_done'];
      const STEP_KEYS = new Set(['expected', 'got', 'id', 'ok', 'outcome', 'round', 'expectedSaid', 'gotSaid']);
      const said = (v: unknown) => v === undefined || (!!v && typeof v === 'object' && typeof (v as { code?: unknown }).code === 'string' && /^check\./.test((v as { code: string }).code));
      const progress = body?.progress as Record<string, { done?: unknown; notDone?: unknown }> | undefined;
      const valid =
        body && Object.keys(body).every((k) => ['agent', 'points', 'steps', 'version', 'incomplete', 'progress'].includes(k)) && ['agent', 'points', 'steps', 'version'].every((k) => k in body) && body.agent === record.agent &&
        (body.version === null || (typeof body.version === 'string' && body.version.length <= 64)) &&
        points && typeof points === 'object' && Object.keys(points).sort().join(',') === 'commands,network,tools' && Object.values(points).every((v) => POINT.includes(v as string)) &&
        (body.incomplete === undefined || typeof body.incomplete === 'boolean') &&
        (progress === undefined || (Object.keys(progress).sort().join(',') === 'commands,network,tools' && Object.values(progress).every((c) => Number.isInteger(c.done) && Number.isInteger(c.notDone)))) &&
        Array.isArray(steps) && steps.length <= 50 &&
        steps.every((st) => st && typeof st === 'object' && Object.keys(st).every((k) => STEP_KEYS.has(k)) && 'expected' in st && 'got' in st && 'id' in st && 'ok' in st &&
          typeof st.id === 'string' && st.id.length <= 80 && typeof st.ok === 'boolean' &&
          (st.outcome === undefined || (OUTCOME.includes(st.outcome) && (st.outcome === 'ok') === st.ok)) &&
          (st.round === undefined || (Number.isInteger(st.round) && st.round >= 1 && st.round <= 4)) && said(st.expectedSaid) && said(st.gotSaid) &&
          typeof st.expected === 'string' && st.expected.length <= 200 && typeof st.got === 'string' && st.got.length <= 200) &&
        (body.incomplete === undefined || body.incomplete === steps.some((st) => st.outcome === 'not_done'));
      if (!valid) throw new ApiError(400, 'invalid_body', 'Body must be { "agent", "version", "points": { "commands", "tools", "network" }, "steps": [{ "id", "ok", "expected", "got" }] }');
      record.report = body;
      const p = points as Record<'commands' | 'tools' | 'network', SeparationValue>;
      user.separation[record.agent] = { commands: p.commands, tools: p.tools, network: p.network, version: body.version as string | null, rev: user.agents?.[record.agent]?.separationRev ?? 1, checkedAt: new Date().toISOString() };
      this.endCheck(user, record);
      this.pushEvent(user, 'agents', {});
      this.json(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  private newRun(agent: string, conversation: Conversation, origin: ChatRun['origin']): ChatRun {
    return { id: `run_${randomBytes(9).toString('base64url')}`, status: 'queued', agent, startedAt: null, endedAt: null, error: null, conversation, mode: conversation, origin };
  }

  private addStep(user: UserState, login: LoginRecord, step: LoginStep): void {
    login.steps.push(step);
    if (step.step === 'done') login.ended = true;
    // The time starts (again) at the end of every guided sign-in.
    if (step.step === 'done' && step.ok) {
      this.startCounting(user, login.agent);
      this.pushEvent(user, 'agents', {});
    }
    this.pushEvent(user, 'login', { login: login.id, agent: login.agent, ...step });
  }

  private addMessage(user: UserState, role: ChatMessage['role'], text: string, run: string | null, conversation: Conversation, extra: Partial<ChatMessage> = {}): ChatMessage {
    const message: ChatMessage = { id: `m_${randomBytes(9).toString('base64url')}`, role, text, at: new Date().toISOString(), run, conversation, ...extra };
    user.chat.messages.push(message);
    const mine = user.chat.messages.filter((msg) => msg.conversation === conversation);
    if (mine.length > 500) {
      const drop = new Set(mine.slice(0, mine.length - 500));
      user.chat.messages = user.chat.messages.filter((msg) => !drop.has(msg));
    }
    this.pushEvent(user, 'chat', { conversation, message });
    return message;
  }

  private armRunIdle(user: UserState, run: ChatRun): void {
    const timers = user.chat.idleTimers;
    const previous = timers.get(run.id);
    if (previous) clearTimeout(previous);
    timers.set(run.id, setTimeout(() => {
      if (run.status === 'running') this.endRun(user, run, 'failed', { kind: 'timeout', message: 'No sign of the run for 5 minutes' });
    }, this.opts.runIdleMs));
  }

  private endRun(user: UserState, run: ChatRun, status: ChatRun['status'], error: ChatRun['error']): void {
    run.status = status;
    run.error = error ?? null;
    run.endedAt = new Date().toISOString();
    const state = user.chat.conversations[run.conversation];
    if (state.current === run.id) state.current = null;
    const timer = user.chat.idleTimers.get(run.id);
    if (timer) clearTimeout(timer);
    user.chat.idleTimers.delete(run.id);
    // A run token is valid until its run ends.
    for (const [hash, owner] of this.runTokens) if (owner.run === run.id) this.runTokens.delete(hash);
    this.pushEvent(user, 'chat', { conversation: run.conversation, run: { ...run } });
    if (run.routine) this.routineEnded(user, run);
    this.pumpChat(user);
  }

  /** One run at a time per conversation; the next waits until the current one ended. */
  private pumpChat(user: UserState): void {
    for (const conversation of CONVERSATIONS) this.pumpConversation(user, conversation);
  }

  private pumpConversation(user: UserState, conversation: Conversation): void {
    const chat = user.chat;
    const state = chat.conversations[conversation];
    if (state.current || state.queue.length === 0 || user.streams.size === 0) return;
    const run = chat.runs.get(state.queue.shift() as string)!;
    // A run of an agent that is paused or whose time is up is refused before its trigger.
    const unavailable = this.unavailable(user, run.agent);
    if (unavailable) {
      this.endRun(user, run, 'failed', { kind: 'unavailable', message: unavailable });
      return;
    }
    const message = chat.messages.find((msg) => msg.run === run.id && msg.role === 'user');
    const routine = chat.routineRuns.get(run.id);
    state.current = run.id;
    run.status = 'running';
    run.startedAt = new Date().toISOString();
    // A routine run never resumes the chat's session: a fresh one each time, under its own name.
    const newConversation = run.routine ? true : state.newConversation;
    if (!run.routine) state.newConversation = false;
    this.pushEvent(user, 'chat', { conversation, run: { ...run } });
    this.armRunIdle(user, run);
    const trigger: Omit<Trigger, 'id'> = {
      type: 'agent-run', run: run.id, agent: run.agent,
      prompt: run.routine && routine ? routinePrompt(run.routine.title, routine.prompt, routine.quiet) : message?.text ?? '',
      conversation: run.routine ? `routine:${run.routine.id}` : state.session, newConversation, mode: run.mode, origin: run.origin,
    };
    // Only the files still at the hub, in their order; none leaves the field out.
    const kept = run.routine ? [] : (message?.attachments ?? []).filter((a) => user.chatUploads.get(a.id)?.deleted === false);
    if (kept.length) trigger.attachments = kept;
    // Every run gets a token of its own, builder runs too.
    const token = `br_${randomBytes(32).toString('base64url')}`;
    this.runTokens.set(sha256(token), { user: user.id, run: run.id });
    this.issuedRunTokens.set(run.id, sha256(token));
    trigger.runToken = token;
    if (run.routine) trigger.routine = { ...run.routine, quiet: routine?.quiet ?? true };
    // An assistant or routine run's level (a routine's own one first), and the sites at `sites`.
    if (run.mode === 'assistant') {
      const own = run.routine ? (routine as { internet?: string } | undefined)?.internet : undefined;
      const level = own ?? (run.origin === 'routine' ? user.internet.routine : user.internet.assistant);
      trigger.internet = level;
      if (level === 'sites') trigger.sites = [...user.internet.sites];
      trigger.notes = user.notes;
    }
    // The setting for this kind of run, else the default.
    const chosen = this.modelFor(user, run.agent, run.origin === 'routine' ? 'routine' : run.mode);
    run.model = chosen.model;
    run.effort = chosen.effort;
    trigger.model = chosen.model;
    trigger.effort = chosen.effort;
    if (run.raw) trigger.raw = true;
    const { outcome } = this.sendTrigger(user.id, trigger);
    void outcome.then((o) => {
      if (!o.ok && run.status === 'running') this.endRun(user, run, 'failed', { kind: 'crash', message: o.message || 'The workspace did not take the run' });
    });
  }

  // ------------------------------------------------------------ run tokens, Now and routines

  /**
   * What a run's token may do: the hub's list (runTokenMay, rules/run-paths.ts), and, standing in for
   * the hub's routes, a run's own paths (suggestion, next, tell, asks, arrange, undo, propose) only for that run.
   */
  private runTokenAllows(method: string, path: string, run: string, user: UserState): boolean {
    const kind = this.isRoutineRun(user, run) ? 'routine' : user.chat.runs.get(run)?.mode === 'builder' ? 'builder' : 'assistant';
    if (!runTokenMay(kind, method, path)) return false;
    const own = /^\/api\/workspace\/runs\/([^/]+)\/(?:suggestion|next|tell|asks|arrange|undo|propose)$/.exec(path);
    return !own || decodeURIComponent(own[1] ?? '') === run;
  }

  private hasAudience(user: UserState, widget: string): boolean {
    const a = user.shares[widget];
    return Boolean(a && (a.lists.length > 0 || a.instance || a.public || a.page));
  }

  private async routeNowRoutines(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;

    // ---- build suggestions, with the run's own token
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/suggestion$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      if (run.status !== 'running') throw new ApiError(409, 'run_ended', 'This run has ended');
      const { request } = (await this.body(req, 64 * 1024)) as { request?: unknown };
      if (typeof request !== 'string' || !request.trim() || request.length > 2000) throw new ApiError(400, 'invalid_request', '"request" is 1 to 2,000 characters');
      user.chat.suggestions.set(run.id, request.trim()); // one per run: a second replaces the first
      this.json(res, 200, { ok: true });
      return true;
    }

    // ---- the next steps under a run's answer (bin/board suggest), with the run's own token; for a routine's, where else its answer goes
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/next$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      if (run.status !== 'running') throw new ApiError(409, 'run_ended', 'This run has ended');
      const { texts } = (await this.body(req, 4096)) as { texts?: unknown };
      if (!Array.isArray(texts) || texts.length < 1 || texts.length > 3 || !texts.every((t) => typeof t === 'string' && t.length > 0 && [...t].length <= 80)) throw new ApiError(400, 'invalid_suggestion', 'one to three texts of at most 80 characters');
      user.chat.next.set(run.id, texts as string[]); // a second replaces the first
      this.json(res, 200, { shown: true, ...(run.origin === 'routine' && user.tellChannels.length > 0 ? { also: user.tellChannels } : {}) });
      return true;
    }

    // ---- "undo that" (bin/board data undo), an assistant's chat run only; the mock answers with undoAnswer
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/undo$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      if (run.origin === 'routine') throw new ApiError(403, 'token_not_allowed', 'A run token cannot use this path');
      const { widget } = (await this.body(req, 4096)) as { widget?: unknown };
      const refused = this.undoAnswer?.(String(widget));
      if (refused) throw new ApiError(refused.status, refused.code, 'nothing was undone');
      this.json(res, 200, { updatedAt: new Date().toISOString(), by: null });
      return true;
    }

    // ---- new contents for the person to take over (bin/board data propose), an assistant's run only; the mock answers with proposeAnswer
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/propose$/.exec(path)) && method === 'POST') {
      const run = user.chat.runs.get(decodeURIComponent(m[1] ?? ''));
      if (!run) throw new ApiError(404, 'unknown_run', 'No such run');
      const { widget, base, from, data } = (await this.body(req, 2 * 1024 * 1024)) as { widget?: unknown; base?: unknown; from?: unknown; data?: unknown };
      this.proposed.push({ run: run.id, widget, base, from, data });
      const answer = this.proposeAnswer?.(String(widget)) ?? { status: 201, body: { id: this.proposed.length, changes: null, replaced: 0, channel: null } };
      this.json(res, answer.status, answer.body);
      return true;
    }

    // ---- what a tile's own reader read (the runner's word, with the workspace token): for the page, or for a run
    if ((m = /^\/api\/workspace\/(?:intakes\/([^/]+)|runs\/([^/]+)\/intake)$/.exec(path)) && method === 'POST') {
      if (who.via !== 'token') throw new ApiError(403, 'token_not_allowed', 'Only the runner says what a tile read in a file');
      const body = (await this.body(req, 2 * 1024 * 1024)) as Record<string, unknown>;
      const [id, of] = [m[1] === undefined ? null : decodeURIComponent(m[1]), m[2] === undefined ? null : decodeURIComponent(m[2])];
      this.intakes.push({ id, run: of, body });
      const answer = this.intakeAnswer?.(body) ?? (of === null ? { status: 200, body: { ok: true } } : { status: 201, body: { id: this.intakes.length, changes: null, replaced: 0, channel: null } });
      this.json(res, answer.status, answer.body);
      return true;
    }

    // ---- Now
    if (path === '/api/now' && method === 'GET') {
      this.json(res, 200, { entries: this.nowOf(user), note: user.nowNote, lines: user.todayLines });
      return true;
    }
    // ---- the assistant's note: an assistant's or routine's run writes it (runTokenAllows); the mock
    // checks the shape only, the hub's nowNoteOf the rest.
    if (path === '/api/now-note' && method === 'PUT') {
      if (who.via !== 'run') throw new ApiError(403, 'assistant_only', "the note at the top of Today is the assistant's: a run of the assistant writes it (bin/board now note)");
      const { text, until } = (await this.body(req, 4096)) as { text?: unknown; until?: unknown };
      if (typeof text !== 'string' || !text.trim() || [...text.trim()].length > 120) throw new ApiError(400, 'invalid_note', 'text may have at most 120 characters');
      if (typeof until !== 'string' || !(Date.parse(until) > Date.now())) throw new ApiError(400, 'invalid_note', 'until is required, a date and time such as 2026-12-24T18:00:00Z');
      user.nowNote = { text: text.trim(), until, by: this.isRoutineRun(user, who.run) ? 'routine' : 'assistant', at: new Date().toISOString() };
      this.pushEvent(user, 'now', {});
      this.json(res, 200, { note: user.nowNote });
      return true;
    }
    if (path === '/api/now-note' && method === 'DELETE') {
      if (who.via !== 'run' && who.via !== 'session') throw new ApiError(403, 'assistant_only', 'the note is taken away by the person, or by a run of the assistant');
      if (!user.nowNote) throw new ApiError(404, 'no_note', 'there is no note in Today');
      user.nowNote = null;
      this.pushEvent(user, 'now', {});
      this.json(res, 200, {});
      return true;
    }
    if (path === '/api/now' && method === 'PUT') {
      const body = (await this.body(req, 64 * 1024)) as { entries?: unknown };
      const raw = body?.entries;
      if (!Array.isArray(raw)) throw new ApiError(400, 'invalid_body', 'Body must be { "entries": [...] }');
      if (raw.length > 4) throw new ApiError(400, 'too_many_entries', 'The Now zone holds at most 4 entries');
      const previous = this.nowOf(user);
      const by = this.nowBy(user, who);
      const at = new Date().toISOString();
      const seen = new Set<string>();
      const next: NowEntry[] = [];
      for (const e of raw) {
        const entry = this.nowEntry(user, e);
        if (seen.has(entry.widget)) throw new ApiError(400, 'duplicate_entry', `"${entry.widget}" is listed twice`);
        seen.add(entry.widget);
        if (Date.parse(entry.until) <= Date.now()) continue; // the hub drops entries whose time has passed
        const same = previous.find((p) => p.widget === entry.widget && (p.reason ?? '') === (entry.reason ?? '') && Date.parse(p.until) === Date.parse(entry.until));
        next.push(same ?? { ...entry, by, at });
      }
      user.now = next;
      this.pushEvent(user, 'now', {});
      this.json(res, 200, { entries: next });
      return true;
    }
    // ---- a tile's lines in Today from its script or job: the workspace token (local mode: anyone);
    // the mock checks the shape only, the hub's nowLinesOf the rest.
    if ((m = /^\/api\/tile-lines\/([^/]+)$/.exec(path)) && method === 'PUT') {
      if (who.via === 'session' && this.opts.mode !== 'local') throw new ApiError(403, 'script_only', "these are the lines a tile's script or job says");
      const widget = decodeURIComponent(m[1] ?? '');
      if (this.opts.mode !== 'local' && !(user.snapshots.draft && `widgets/${widget}/widget.json` in user.snapshots.draft.files)) {
        throw new ApiError(404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
      }
      const { lines } = (await this.body(req, 4096)) as { lines?: unknown };
      if (!Array.isArray(lines)) throw new ApiError(400, 'invalid_lines', 'lines are a list of { text, from, until }; an empty list clears them');
      if (lines.length > 3) throw new ApiError(400, 'invalid_lines', 'a tile says at most 3 lines');
      if (lines.some((l) => typeof (l as { text?: unknown })?.text !== 'string' || String((l as { text: string }).text).length > 80)) throw new ApiError(400, 'invalid_lines', 'line 1: text may have at most 80 characters');
      if (lines.length > 0) user.tileLines.set(widget, lines);
      else user.tileLines.delete(widget);
      this.pushEvent(user, 'now', {});
      this.json(res, 200, { lines });
      return true;
    }
    if ((m = /^\/api\/now\/([^/]+)$/.exec(path)) && method === 'DELETE') {
      const widget = decodeURIComponent(m[1] ?? '');
      const entries = this.nowOf(user);
      if (!entries.some((e) => e.widget === widget)) throw new ApiError(404, 'not_in_now', `"${widget}" is not in the Now zone`);
      user.now = entries.filter((e) => e.widget !== widget);
      this.pushEvent(user, 'now', {});
      this.json(res, 200, { entries: user.now });
      return true;
    }

    // ---- the account's time zone
    if (path === '/api/me' && (method === 'GET' || method === 'PUT')) {
      this.requireSession(who.via);
      if (method === 'PUT') {
        const { timezone } = (await this.body(req)) as { timezone?: unknown };
        if (typeof timezone !== 'string' || !validZone(timezone)) throw new ApiError(400, 'invalid_timezone', '"timezone" must be an IANA time zone such as Europe/Berlin');
        user.timezone = timezone;
        for (const r of user.routines) r.nextRun = r.enabled ? this.nextRunOf(user, r, Date.now()) : null;
        this.pushEvent(user, 'routines', {});
      }
      this.json(res, 200, { user: { handle: user.id, name: user.id, timezone: user.timezone } });
      return true;
    }

    // ---- what must fit: the hub's own check of a rule (rules/fits.ts) against the user's data
    if (path === '/api/rules' && method === 'GET') {
      this.json(res, 200, { rules: user.rules });
      return true;
    }
    if (path === '/api/rules' && method === 'POST') {
      const body = (await this.body(req, 8 * 1024)) as { rule?: unknown; replaces?: unknown };
      const read = fitRuleOf(body.rule);
      if ('error' in read) throw new ApiError(400, 'invalid_rule', read.error);
      const replaces = typeof body.replaces === 'string' ? body.replaces : null;
      if (replaces !== null && !user.rules.some((r) => r.id === replaces)) throw new ApiError(404, 'unknown_rule', 'there is no such rule');
      const { rule } = read;
      const found = checkFit(rule, (tile) => user.data.get(tile)?.data ?? null, Date.now(), this.zoneOf(user));
      if (!found.can) throw new ApiError(409, 'rule_unchecked', `this rule cannot be checked: ${found.why} "${found.name}" of "${found.tile}"`);
      const { keys: _, ...result } = found;
      const made = { id: `f_${randomUUID().slice(0, 8)}`, rule, watched: false, on: true, tiles: fitTiles(rule).map((tile) => ({ tile, title: tile })), result, proposedRun: null, replaces };
      user.rules.push(made);
      this.json(res, 201, made);
      return true;
    }

    // ---- questions to other people: read, and prepared by a run; nothing here sends one
    if (path === '/api/workspace/asks' && method === 'GET') {
      this.json(res, 200, user.asks);
      return true;
    }
    if (path === '/api/workspace/shown-notes' && method === 'GET') {
      if (user.shownNotes === null) throw new ApiError(403, 'board_chat_only', 'only the assistant in the chat of the board reads what others show of their notes');
      this.json(res, 200, { from: user.shownNotes });
      return true;
    }
    if ((m = /^\/api\/workspace\/asks\/people\/([^/]+(?:\/[^/]+)?)$/.exec(path)) && method === 'GET') {
      const whom = user.askPeople.get(m[1]!.includes('/') ? `@${m[1]}` : m[1]!);
      if (!whom) throw new ApiError(404, 'not_found', 'there is no such question or tile for you');
      this.json(res, 200, whom);
      return true;
    }
    if ((m = /^\/api\/workspace\/runs\/([^/]+)\/asks$/.exec(path)) && method === 'POST') {
      const body = (await this.body(req, 16 * 1024)) as { widget?: string; text?: string; answers?: string[]; to?: 'everyone' | string[]; need?: number; until?: string; change?: unknown };
      const whom = user.askPeople.get(body.widget ?? '');
      if (!whom) throw new ApiError(404, 'not_found', 'there is no such question or tile for you');
      if (/https?:|@\w/.test(body.text ?? '')) throw new ApiError(400, 'ask_link', 'a question and its answers may not hold a web or mail address, a @name or a /command');
      const people = body.to === 'everyone' ? whom.people.filter((one) => !one.not) : (body.to ?? []).map((who) => {
        const found = whom.people.find((one) => one.id === who || one.name.toLowerCase() === who.toLowerCase());
        if (!found) throw new ApiError(400, 'unknown_person', `nobody called ${JSON.stringify(who)} can be asked about this tile`);
        if (found.not === 'no') throw new ApiError(409, 'cannot_ask', `${JSON.stringify(who)} cannot be asked`);
        return found;
      });
      const read = body.change === undefined ? null : itemChangeOf(body.change, ['$name', '$person', '$today']);
      if (read && 'error' in read) throw new ApiError(400, 'ask_change', `what the first yes is to enter is not one small change of this tile: ${read.error}`);
      const made = {
        id: `pa_${randomUUID().slice(0, 16)}`, ref: body.widget, title: body.widget, text: body.text, answers: body.answers ?? ['Yes', 'No'], need: body.need ?? 1, until: body.until ?? null, people,
        ...(read ? { change: { list: read.change.list, id: read.change.id, item: read.change.id, values: changedValues(read.change) } } : {}),
        run: decodeURIComponent(m[1]!), routine: null, at: new Date().toISOString(), ask: null,
      };
      user.asks.prepared.push(made);
      this.json(res, 201, made);
      return true;
    }

    // ---- routines
    if (path === '/api/routines' && method === 'GET') {
      this.json(res, 200, { routines: user.routines, runsToday: this.runsToday(user), dailyLimit: this.opts.dailyLimit, timezone: this.zoneOf(user) });
      return true;
    }
    if (path === '/api/routines' && method === 'POST') {
      const body = await this.body(req, 64 * 1024);
      if (user.routines.length >= 20) throw new ApiError(409, 'too_many_routines', 'At most 20 routines');
      this.checkApproval(body, null, who);
      const routine = this.routineFrom(user, body, null, who);
      user.routines.push(routine);
      this.pushEvent(user, 'routines', {});
      this.json(res, 201, routine);
      return true;
    }
    if ((m = /^\/api\/routines\/([^/]+)$/.exec(path)) && (method === 'PATCH' || method === 'DELETE')) {
      const routine = user.routines.find((r) => r.id === decodeURIComponent(m![1] ?? ''));
      if (!routine) throw new ApiError(404, 'unknown_routine', 'No such routine');
      if (method === 'DELETE') {
        user.routines = user.routines.filter((r) => r !== routine);
        this.pushEvent(user, 'routines', {});
        this.json(res, 200, { ok: true });
        return true;
      }
      const body = await this.body(req, 64 * 1024);
      this.checkApproval(body, routine, who);
      Object.assign(routine, this.routineFrom(user, body, routine, who));
      this.pushEvent(user, 'routines', {});
      this.json(res, 200, routine);
      return true;
    }
    if ((m = /^\/api\/routines\/([^/]+)\/run$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const routine = user.routines.find((r) => r.id === decodeURIComponent(m![1] ?? ''));
      if (!routine) throw new ApiError(404, 'unknown_routine', 'No such routine');
      if (routine.approved === false) throw new ApiError(409, 'not_approved', 'this routine waits for you to allow it in the routines panel; it does not run before that');
      const started = this.startRoutine(user, routine, true);
      if ('error' in started) throw started.error;
      this.json(res, 202, { run: started.run });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ how long an agent is available

  /** A pause whose end has passed is over. */
  private pausedNow(a: AgentAccess): boolean {
    if (a.paused && a.pausedUntil && Date.parse(a.pausedUntil) <= Date.now()) {
      a.paused = false;
      a.pausedUntil = null;
    }
    return a.paused;
  }

  /** What the page sees (`GET /api/agents`): the stored end, also one that has passed. */
  accessView(user: UserState, agent: string): Omit<AgentAccess, 'counting'> {
    const a = user.access[agent];
    if (!a) return { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null };
    const paused = this.pausedNow(a);
    return { staySignedIn: a.staySignedIn, signedInUntil: a.signedInUntil, paused, pausedUntil: paused ? a.pausedUntil : null };
  }

  /** What the runner acts on (`GET /api/workspace/agent-access`): an end only while it is counted. */
  forRunner(user: UserState, agent: string): { staySignedIn: StaySignedIn; signedInUntil: string | null; paused: boolean; pausedUntil: string | null } {
    const view = this.accessView(user, agent);
    return { ...view, signedInUntil: user.access[agent]?.counting ? view.signedInUntil : null };
  }

  /** Why a run of the agent may not start (crates/chat/src/agents `unavailable`), or null. */
  unavailableInfo(user: UserState, agent: string): { message: string; skipped: string } | null {
    const a = user.access[agent];
    if (!a) return null;
    const label = AGENT_LABELS[agent] ?? agent;
    if (a.signedInUntil && Date.parse(a.signedInUntil) <= Date.now()) {
      return { message: `The time you chose for ${label} is up. Sign in again in Settings, Your AI, to use it.`, skipped: `Skipped: the time you chose for ${label} was up.` };
    }
    if (this.pausedNow(a)) return { message: `${label} is paused. Resume it in Settings, Your AI, to use it again.`, skipped: `Skipped: ${label} was paused.` };
    return null;
  }

  unavailable(user: UserState, agent: string): string | null {
    return this.unavailableInfo(user, agent)?.message ?? null;
  }

  /** Tells the runner the agent's choice and end, if it is connected; else it reads them when it connects. */
  sendAccess(user: UserState, agent: string): void {
    const { staySignedIn, signedInUntil } = this.forRunner(user, agent);
    if (user.streams.size > 0) this.sendTrigger(user.id, { type: 'access-set', agent, staySignedIn, signedInUntil });
  }

  /** The hub learnt that the agent is signed in: the time counts from now, and the runner is told. */
  private startCounting(user: UserState, agent: string): void {
    const a = user.access[agent];
    if (!a) return;
    a.signedInUntil = a.staySignedIn === 'always' ? null : new Date(Date.now() + a.staySignedIn * 3_600_000).toISOString();
    a.counting = true;
    this.sendAccess(user, agent);
  }

  /** Signed out: nothing counts. An end that has passed stays for the page; one that has not goes. */
  private stopCounting(user: UserState, agent: string): boolean {
    const a = user.access[agent];
    if (!a?.counting) return false;
    const passed = a.signedInUntil !== null && Date.parse(a.signedInUntil) <= Date.now();
    a.counting = false;
    if (!passed) a.signedInUntil = null;
    this.sendAccess(user, agent);
    return true;
  }

  /** For tests: an end set by hand, as if the hub had counted it (sent to a connected runner). */
  setSignedInUntil(user: UserState, agent: string, signedInUntil: string | null): void {
    const a = user.access[agent]!;
    a.signedInUntil = signedInUntil;
    a.counting = true;
    this.sendAccess(user, agent);
  }

  private newConversation(user: UserState, conversation: Conversation): void {
    const state = user.chat.conversations[conversation];
    state.session = `c_${randomBytes(6).toString('hex')}`;
    state.newConversation = true;
  }

  private async routeAgentAccess(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;
    if (path === '/api/workspace/agent-access' && method === 'GET') {
      this.json(res, 200, { agents: Object.fromEntries(AGENTS.map((agent) => [agent, this.forRunner(user, agent)])) });
      return true;
    }
    if ((m = /^\/api\/agents\/([^/]+)\/(access|pause|resume)$/.exec(path)) && (method === (m[2] === 'access' ? 'PUT' : 'POST'))) {
      this.requireSession(who.via);
      const agent = decodeURIComponent(m[1] ?? '');
      if (!(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'invalid_agent', 'agents are "claude", "codex", "grok", "antigravity", "copilot" and "opencode"');
      const a = user.access[agent]!;
      const online = user.streams.size > 0;
      if (m[2] === 'access') {
        const body = (await this.optionalBody(req)) as Record<string, unknown>;
        const keys = body && typeof body === 'object' ? Object.keys(body) : [];
        if (keys.length !== 1 || keys[0] !== 'staySignedIn' || !(STAY_SIGNED_IN as readonly unknown[]).includes(body.staySignedIn)) {
          throw new ApiError(400, 'invalid_access', 'staySignedIn is "always", 1, 4, 12, 24');
        }
        a.staySignedIn = body.staySignedIn as StaySignedIn;
        // While counting, and for an agent whose CLI cannot say, the time counts from now.
        const state = user.agents?.[agent];
        const signedIn = state?.installed ? state.signedIn : false;
        if (a.counting || signedIn === null) this.startCounting(user, agent);
      } else if (m[2] === 'pause') {
        const body = (await this.optionalBody(req)) as Record<string, unknown>;
        const keys = body && typeof body === 'object' ? Object.keys(body) : [];
        const h = body?.hours;
        if (keys.length !== 1 || keys[0] !== 'hours' || (h !== null && (typeof h !== 'number' || !Number.isFinite(h) || h <= 0 || h > 720))) {
          throw new ApiError(400, 'invalid_pause', 'hours is a number of hours over 0 and at most 720, or null for "until resumed"');
        }
        a.paused = true;
        a.pausedUntil = h === null ? null : new Date(Date.now() + Math.round((h as number) * 3_600_000)).toISOString();
        if (online) this.sendTrigger(user.id, { type: 'pause', agent, until: a.pausedUntil });
      } else {
        a.paused = false;
        a.pausedUntil = null;
        if (online) this.sendTrigger(user.id, { type: 'resume', agent });
      }
      this.pushEvent(user, 'agents', {});
      this.json(res, 200, { access: this.accessView(user, agent) });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ secrets, Connect and push addresses

  /** Declared secrets that are not set, from the draft's manifests. */
  private secretUse(user: UserState): { usedBy: Map<string, string[]> } {
    const usedBy = new Map<string, string[]>();
    for (const [p, text] of Object.entries(user.snapshots.draft?.files ?? {})) {
      const match = /^widgets\/([^/]+)\/widget\.json$/.exec(p);
      const manifest = match ? (parseJsonManifest(text) as { refresh?: { secrets?: unknown }; connect?: { secrets?: unknown } } | undefined) : undefined;
      if (!match || !manifest || typeof manifest !== 'object') continue;
      for (const list of [manifest.refresh?.secrets, manifest.connect?.secrets]) {
        for (const name of Array.isArray(list) ? list : []) {
          if (!isSecretName(name)) continue;
          const widgets = usedBy.get(name) ?? [];
          if (!widgets.includes(match[1]!)) widgets.push(match[1]!);
          usedBy.set(name, widgets);
        }
      }
    }
    return { usedBy };
  }

  private wanted(user: UserState): Array<{ name: string; widgets: string[] }> {
    const set = new Set((user.secrets?.secrets ?? []).map((s) => s.name));
    return [...this.secretUse(user).usedBy].filter(([name]) => !set.has(name)).map(([name, widgets]) => ({ name, widgets })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** The encrypted body of a sign-in code, a connect code or a secret value, checked for shape and size. */
  private encryptedBody(body: unknown, maxCiphertext: number, code: string, tooLarge?: string): { ephemeralKey: unknown; iv: unknown; ciphertext: unknown } {
    const b = body as Record<string, unknown> | null;
    const ivBytes = b64urlBytes(b?.iv);
    const sealed = b64urlBytes(b?.ciphertext);
    const keys = b && typeof b === 'object' ? Object.keys(b).sort().join(',') : '';
    if (tooLarge && sealed !== null && sealed > maxCiphertext) throw new ApiError(413, tooLarge, `the encrypted text may have at most ${maxCiphertext} bytes`);
    if (keys !== 'ciphertext,ephemeralKey,iv' || !isPublicJwk(b!.ephemeralKey) || ivBytes !== 12 || sealed === null || sealed <= 16 || sealed > maxCiphertext) {
      throw new ApiError(400, code, `Body must be { "ephemeralKey": <P-256 JWK>, "iv": <12 bytes>, "ciphertext": <at most ${maxCiphertext} bytes> } in base64url`);
    }
    return { ephemeralKey: b!.ephemeralKey, iv: b!.iv, ciphertext: b!.ciphertext };
  }

  /** Whether the workspace can keep secrets, as crates/workbench/src/secrets has it. */
  private secretsState(user: UserState): { available: true } | { available: false; reason: 'not_protected' | 'not_reported' } {
    if (user.secretsUnprotected) return { available: false, reason: 'not_protected' };
    if (!user.secrets) return { available: false, reason: 'not_reported' };
    return { available: true };
  }

  /** The 409 when the workspace may not be given secrets now (also for a connect script). */
  private secretsRefusal(user: UserState): void {
    const state = this.secretsState(user);
    if (state.available) return;
    if (state.reason === 'not_reported' && !this.online(user.id)) throw new ApiError(409, 'workspace_offline', 'the workspace is not connected; start it and try again');
    throw new ApiError(409, 'workspace_not_protected', 'your workspace does not run with separate users yet, so it cannot keep secrets; it needs an update by your administrator first');
  }

  private addConnectStep(user: UserState, connect: ConnectRecord, step: ConnectStep): void {
    connect.steps.push(step);
    if (step.step === 'done') connect.ended = true;
    this.pushEvent(user, 'connect', { connect: connect.id, widget: connect.widget, ...step });
  }

  private async routeSecretsConnectPush(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, url: URL, user: UserState, who: Who): Promise<boolean> {
    let m: RegExpExecArray | null;

    // ---- secrets (as crates/workbench/src/secrets has it)
    if (path === '/api/workspace/secrets' && method === 'PUT') {
      const body = (await this.body(req, 64 * 1024)) as Record<string, unknown>;
      const list = body?.secrets;
      const keys = body ? Object.keys(body).filter((k) => k !== 'protected').sort().join(',') : '';
      if (!body || keys !== 'publicKey,secrets' || !Array.isArray(list) || list.length > 50 || !isPublicJwk(body.publicKey) || (body.protected !== undefined && typeof body.protected !== 'boolean')) {
        throw new ApiError(400, 'invalid_body', 'Body must be { "secrets": [{ "name", "updatedAt" }], "publicKey": <P-256 JWK>, "protected": true or false }');
      }
      const seen = new Set<string>();
      for (const e of list as Array<Record<string, unknown>>) {
        // Names and times only: an entry with anything else in it could carry a value.
        if (!e || typeof e !== 'object' || Object.keys(e).sort().join(',') !== 'name,updatedAt' || !isSecretName(e.name) || !isIso(e.updatedAt) || seen.has(e.name)) {
          throw new ApiError(400, 'invalid_body', 'Each secret is { "name", "updatedAt" } and nothing else');
        }
        seen.add(e.name);
      }
      const k = body.publicKey as { x: string; y: string };
      const before = JSON.stringify(this.secretsState(user));
      // Only a report with "protected": true is stored (false
      // counts as not protected, and is not refused); for any other the hub forgets an earlier one
      // and remembers that this workspace cannot keep secrets.
      const stored = body.protected === true || !this.opts.secretsNeedProtection;
      if (!stored) {
        user.unprotectedReports += 1;
        user.secrets = undefined;
        user.secretsUnprotected = true;
      } else {
        user.secrets = { secrets: (list as SecretsReport['secrets']).map(({ name, updatedAt }) => ({ name, updatedAt })), publicKey: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, ...(body.protected === true ? { protected: true as const } : {}) };
        user.secretsUnprotected = false;
        user.uploads.push('secrets');
      }
      if (JSON.stringify(this.secretsState(user)) !== before) this.pushEvent(user, 'secrets', {});
      this.json(res, 200, { ok: true, stored });
      return true;
    }
    if (path === '/api/workspace/mailbox' && method === 'PUT' && this.opts.mailboxes) {
      const body = (await this.body(req, 1024)) as Record<string, unknown> | null;
      const m = body?.mailbox as Record<string, unknown> | null | undefined;
      const fine = body && Object.keys(body).join(',') === 'mailbox' && (m === null || (m && typeof m === 'object' && Object.keys(m).sort().join(',') === 'refused,server,setAt' && typeof m.server === 'string' && isIso(m.setAt) && typeof m.refused === 'boolean'));
      if (!fine) throw new ApiError(400, 'invalid_body', 'expected { "mailbox": { "server", "setAt", "refused" } | null } and nothing else');
      user.mailbox = m as UserState['mailbox'];
      user.mailboxReports += 1;
      this.json(res, 200, { ok: true });
      return true;
    }
    if (path === '/api/workspace/secrets' && method === 'GET') {
      const state = this.secretsState(user);
      this.json(res, 200, { available: state.available, secrets: state.available ? (user.secrets?.secrets ?? []).map(({ name }) => ({ name })) : [], wanted: this.wanted(user) });
      return true;
    }
    if (path === '/api/secrets' && method === 'GET') {
      this.requireSession(who.via);
      const state = this.secretsState(user);
      const { usedBy } = this.secretUse(user);
      if (!state.available) {
        this.json(res, 200, { available: false, reason: state.reason, secrets: [], wanted: this.wanted(user), publicKey: null, workspace: this.workspace(user) });
        return true;
      }
      const secrets = (user.secrets?.secrets ?? []).map(({ name, updatedAt }) => ({ name, updatedAt, usedBy: usedBy.get(name) ?? [] }));
      this.json(res, 200, { available: true, reason: null, secrets, wanted: this.wanted(user), publicKey: this.online(user.id) ? (user.secrets?.publicKey ?? null) : null, workspace: this.workspace(user) });
      return true;
    }
    if ((m = /^\/api\/secrets\/([^/]+)$/.exec(path)) && (method === 'PUT' || method === 'DELETE')) {
      this.requireSession(who.via);
      // The order of crates/workbench/src/secrets: the name, the body, whether secrets can be kept, the
      // number of names, the workspace being online.
      const name = decodeURIComponent(m[1] ?? '');
      if (!isSecretName(name)) throw new ApiError(400, 'invalid_name', 'Not a name a secret may have');
      if (method === 'PUT') {
        let raw: unknown;
        try {
          raw = await this.body(req, 16 * 1024);
        } catch (error) {
          if (error instanceof ApiError && error.status === 413) throw new ApiError(413, 'secret_too_large', "a secret's value may have at most 8 KB");
          throw error;
        }
        const sealed = this.encryptedBody(raw, 8 * 1024 + 16, 'invalid_secret', 'secret_too_large');
        this.secretsRefusal(user);
        const names = user.secrets?.secrets ?? [];
        if (!names.some((x) => x.name === name) && names.length >= 50) throw new ApiError(409, 'too_many_secrets', 'your workspace keeps at most 50 secrets; delete one first');
        this.requireOnline(user);
        const { id } = this.sendTrigger(user.id, { type: 'secret-set', name, ...sealed });
        this.json(res, 202, { trigger: id });
        return true;
      }
      this.secretsRefusal(user);
      this.requireOnline(user);
      const { id } = this.sendTrigger(user.id, { type: 'secret-delete', name });
      this.json(res, 202, { trigger: id });
      return true;
    }

    // ---- connecting a service (as crates/workbench has it)
    if ((m = /^\/api\/widgets\/([^/]+)\/connect$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const widget = decodeURIComponent(m[1] ?? '');
      if (!WIDGET_NAME.test(widget)) throw new ApiError(400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
      const manifest = parseJsonManifest(user.snapshots.draft?.files[`widgets/${widget}/widget.json`]) as { connect?: unknown } | undefined;
      if (!manifest) throw new ApiError(404, 'unknown_widget', `Widget "${widget}" does not exist in the workspace`);
      if (!manifest.connect) throw new ApiError(409, 'no_connect_script', `Widget "${widget}" has no connect script`);
      // A connect script exists to store secrets: none for a workspace that cannot keep them.
      this.secretsRefusal(user);
      this.requireOnline(user);
      if ([...user.connects.values()].some((c) => !c.ended)) throw new ApiError(409, 'connect_in_progress', 'A connection is already running');
      const now = Date.now();
      user.connectStarts = user.connectStarts.filter((t) => now - t < 10 * 60_000);
      if (user.connectStarts.length >= 5) throw new ApiError(429, 'too_many_connects', 'At most 5 connections in 10 minutes');
      user.connectStarts.push(now);
      const connect: ConnectRecord = { id: `cn_${randomBytes(12).toString('base64url')}`, widget, startedAt: now, steps: [], ended: false };
      user.connects.set(connect.id, connect);
      const { outcome } = this.sendTrigger(user.id, { type: 'connect-start', connect: connect.id, widget });
      void outcome.then((o) => {
        if (!o.ok && !connect.ended) this.addConnectStep(user, connect, { step: 'done', ok: false, message: o.message || 'The workspace could not start the connection' });
      });
      this.json(res, 202, { connect: connect.id });
      return true;
    }
    if ((m = /^\/api\/workspace\/connects\/([^/]+)\/steps$/.exec(path)) && method === 'POST') {
      const connect = user.connects.get(decodeURIComponent(m[1] ?? ''));
      if (!connect) throw new ApiError(404, 'unknown_connect', 'No such connection');
      if (connect.ended) throw new ApiError(409, 'connect_ended', 'This connection has ended');
      const body = (await this.body(req, 16 * 1024)) as Record<string, unknown>;
      // One line for the page: control characters become spaces, cut to `max` (not refused).
      const line = (v: unknown, max: number) => {
        if (v !== null && v !== undefined && typeof v !== 'string') throw new ApiError(400, 'invalid_step', 'a text field must be a string');
        const clean = [...String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');
        return clean || null;
      };
      let step: ConnectStep;
      if (body?.step === 'link') {
        if (typeof body.url !== 'string' || body.url.length > 4096) throw new ApiError(400, 'invalid_step', '"url" is required, at most 4096 characters');
        let link: URL | null = null;
        try {
          link = new URL(body.url);
        } catch {
          link = null;
        }
        if (!link || link.protocol !== 'https:' || link.username || link.password || !link.hostname || this.opts.refuseConnectHosts.includes(link.hostname)) {
          // Never shown: the script is stopped, and the page hears why.
          this.sendTrigger(user.id, { type: 'connect-cancel', connect: connect.id });
          this.addConnectStep(user, connect, { step: 'done', ok: false, message: 'The connect script showed a link that is not a plain https address, so the board does not show it. Ask your agent to fix the widget’s connect script.' });
          throw new ApiError(403, 'link_not_allowed', 'a connect link must be an https address without a user name or password; the connection has ended');
        }
        step = { step: 'link', url: body.url, note: line(body.note, 300) };
      } else if (body?.step === 'need-code') {
        if (!isPublicJwk(body.publicKey)) throw new ApiError(400, 'invalid_step', '"publicKey" must be a P-256 public key as a JWK');
        const k = body.publicKey as { x: string; y: string };
        step = { step: 'need-code', publicKey: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, label: line(body.label, 120) };
      } else if (body?.step === 'done') {
        if (typeof body.ok !== 'boolean') throw new ApiError(400, 'invalid_step', 'ok must be true or false');
        step = { step: 'done', ok: body.ok, message: line(body.message, 500) ?? '' };
      } else {
        throw new ApiError(400, 'invalid_step', 'step must be "link", "need-code" or "done"');
      }
      this.addConnectStep(user, connect, step);
      this.json(res, 200, { ok: true });
      return true;
    }
    if ((m = /^\/api\/connects\/([^/]+)\/(code|cancel)$/.exec(path)) && method === 'POST') {
      this.requireSession(who.via);
      const connect = user.connects.get(decodeURIComponent(m[1] ?? ''));
      if (!connect) throw new ApiError(404, 'unknown_connect', 'No such connection');
      if (m[2] === 'cancel') {
        if (connect.ended) {
          this.json(res, 200, { ok: true });
          return true;
        }
        this.requireOnline(user);
        const { id } = this.sendTrigger(user.id, { type: 'connect-cancel', connect: connect.id });
        this.json(res, 202, { trigger: id });
        return true;
      }
      let raw: unknown;
      try {
        raw = await this.body(req, 4096);
      } catch (error) {
        if (error instanceof ApiError && error.status === 413) throw new ApiError(413, 'code_too_large', 'the encrypted text may have at most 2048 bytes');
        throw error;
      }
      const sealed = this.encryptedBody(raw, 2048, 'invalid_code', 'code_too_large');
      if (connect.ended) throw new ApiError(409, 'connect_ended', 'This connection has ended');
      if (connect.steps.at(-1)?.step !== 'need-code') throw new ApiError(409, 'not_waiting_for_code', 'This connection is not waiting for a code');
      const { id } = this.sendTrigger(user.id, { type: 'connect-code', connect: connect.id, ...sealed });
      this.json(res, 202, { trigger: id });
      return true;
    }

    // ---- push addresses
    if ((m = /^\/api\/widgets\/([^/]+)\/push-address$/.exec(path)) && (method === 'POST' || method === 'DELETE')) {
      this.requireSession(who.via);
      const widget = decodeURIComponent(m[1] ?? '');
      if (method === 'DELETE') {
        user.push.delete(widget);
        this.json(res, 200, { ok: true });
        return true;
      }
      if (!WIDGET_NAME.test(widget) || !(user.snapshots.published && `widgets/${widget}/widget.json` in user.snapshots.published.files)) {
        throw new ApiError(409, 'not_published', `Widget "${widget}" is not in the published snapshot`);
      }
      const token = randomBytes(32).toString('base64url');
      const address: PushAddress = { token, url: `${this.url}/api/push/${token}`, createdAt: new Date().toISOString(), lastUsed: null, recent: [] };
      user.push.set(widget, address);
      this.json(res, 201, { url: address.url });
      return true;
    }
    if (path === '/api/push-addresses' && method === 'GET') {
      this.requireSession(who.via);
      this.json(res, 200, { widgets: Object.fromEntries([...user.push].map(([name, a]) => [name, { url: a.url, createdAt: a.createdAt, lastUsed: a.lastUsed }])) });
      return true;
    }
    void url;
    return false;
  }

  /** `POST /api/push/<token>`. The body becomes the widget's data, like any other write. */
  private async push(req: http.IncomingMessage, res: http.ServerResponse, token: string): Promise<void> {
    for (const user of this.users.values()) {
      for (const [widget, address] of user.push) {
        if (address.token !== token) continue;
        const now = Date.now();
        address.recent = address.recent.filter((t) => now - t < 60_000);
        if (address.recent.length >= 60) throw new ApiError(429, 'too_many_pushes', 'At most 60 pushes per minute');
        address.recent.push(now);
        const value = await this.body(req, MB);
        const updatedAt = new Date().toISOString();
        user.data.set(widget, { data: value, updatedAt });
        address.lastUsed = updatedAt;
        res.writeHead(204);
        res.end();
        return;
      }
    }
    throw new ApiError(404, 'unknown_push_address', 'No such push address');
  }

  // ------------------------------------------------------------ the page's layout and theme, and models

  private async routeLayoutThemeModels(req: http.IncomingMessage, res: http.ServerResponse, method: string, path: string, user: UserState, who: Who): Promise<boolean> {
    // ---- editing the board from the page
    if ((path === '/api/layout' || path === '/api/theme') && method === 'PUT') {
      this.requireSession(who.via);
      const body = await this.body(req, 256 * 1024);
      let trigger: Omit<Trigger, 'id'>;
      if (path === '/api/layout' && body && typeof body === 'object' && 'page' in body) {
        // The page's own arrangement, or null to drop it.
        const page = (body as { page: unknown }).page;
        if (Object.keys(body).length !== 1) throw new ApiError(400, 'invalid_layout', 'Body is { "pinned" } or { "page" }');
        if (page === null) trigger = { type: 'board-edit', page: null };
        else {
          const problem = this.layoutProblem(user, page);
          if (problem) throw new ApiError(400, 'invalid_layout', `page: ${problem}`);
          const pinned = ((page as { pinned: Array<Record<string, unknown>> }).pinned).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }));
          trigger = { type: 'board-edit', page: { pinned } };
        }
      } else if (path === '/api/layout') {
        const problem = this.layoutProblem(user, body);
        if (problem) throw new ApiError(400, 'invalid_layout', problem);
        const pinned = ((body as { pinned: Array<Record<string, unknown>> }).pinned).map(({ widget, x, y, w, h }) => ({ widget, x, y, w, h }));
        trigger = { type: 'board-edit', layout: { pinned } };
      } else {
        const problem = themeProblem(body);
        if (problem) throw new ApiError(400, 'invalid_theme', problem);
        trigger = { type: 'board-edit', theme: body };
      }
      this.requireOnline(user);
      const { id } = this.sendTrigger(user.id, trigger);
      this.json(res, 202, { trigger: id });
      return true;
    }

    // ---- model and thinking level per kind of run
    if (path === '/api/agents/models' && method === 'GET') {
      this.requireSession(who.via);
      const defaults = Object.fromEntries(AGENTS.map((a) => [a, MODEL_DEFAULTS[a] ?? noSettings()]));
      this.json(res, 200, { settings: user.models, defaults, choices: MODEL_CHOICES });
      return true;
    }
    if (path === '/api/agents/models' && method === 'PUT') {
      this.requireSession(who.via);
      const body = (await this.body(req)) as Record<string, unknown>;
      const agent = body?.agent;
      if (typeof agent !== 'string' || !(AGENTS as readonly string[]).includes(agent)) throw new ApiError(400, 'unknown_agent', 'Unknown agent');
      const next = { ...user.models[agent]! };
      for (const kind of RUN_KINDS) {
        const v = body[kind];
        if (v === undefined) continue;
        if (v === null) {
          next[kind] = { model: null, effort: null };
          continue;
        }
        const o = v as Record<string, unknown>;
        if (typeof o !== 'object' || Array.isArray(o)) throw new ApiError(400, 'invalid_setting', `"${kind}" is { "model", "effort" } or null`);
        const model = o.model ?? null;
        const effort = o.effort ?? null;
        if (model !== null && !isModelName(agent, model)) throw new ApiError(400, 'invalid_model', `"${kind}.model" is not a model name`);
        if (effort !== null && (typeof effort !== 'string' || !MODEL_CHOICES[agent]!.efforts.includes(effort))) {
          throw new ApiError(400, 'invalid_effort', `"${kind}.effort" is one of ${MODEL_CHOICES[agent]!.efforts.join(', ') || '(none: this agent has no thinking level)'}`);
        }
        next[kind] = { model: model as string | null, effort: effort as string | null };
      }
      user.models[agent] = next;
      this.pushEvent(user, 'models', {});
      this.json(res, 200, { settings: user.models });
      return true;
    }
    return false;
  }

  /** What a run of this kind gets: the user's choice, else the default. */
  modelFor(user: UserState, agent: string, kind: RunKind): ModelSetting {
    const chosen = user.models[agent]?.[kind] ?? { model: null, effort: null };
    const fallback = MODEL_DEFAULTS[agent]?.[kind] ?? { model: null, effort: null };
    return { model: chosen.model ?? fallback.model, effort: chosen.effort ?? fallback.effort };
  }

  /** /model, /effort, /new, /stop and /help, answered by the hub. */
  private hubCommand(user: UserState, agent: string, conversation: Conversation, text: string): string {
    const [command, value] = text.split(/\s+/);
    const state = user.chat.conversations[conversation];
    const choices = MODEL_CHOICES[agent] ?? { models: [], efforts: [] };
    const setting = this.modelFor(user, agent, conversation);
    if (command === '/new') {
      state.session = `c_${randomBytes(6).toString('hex')}`;
      state.newConversation = true;
      return 'The next message starts a new conversation.';
    }
    if (command === '/stop') {
      const run = state.current ? user.chat.runs.get(state.current) : undefined;
      if (!run) return 'No run is going in this conversation.';
      this.sendTrigger(user.id, { type: 'run-cancel', run: run.id });
      return 'Stopping the run.';
    }
    if (command === '/model') {
      if (!value) return `Model: ${setting.model ?? "the CLI's default"}. Choices: ${choices.models.join(', ') || 'any name'}.`;
      if (!isModelName(agent, value)) return `"${value}" is not a model name. Choices: ${choices.models.join(', ') || 'any name'}.`;
      user.models[agent]![conversation] = { ...user.models[agent]![conversation], model: value };
      return `Model for the ${conversation}: ${value}.`;
    }
    if (command === '/effort') {
      if (!value) return `Thinking level: ${setting.effort ?? "the CLI's default"}. Choices: ${choices.efforts.join(', ') || 'none for this agent'}.`;
      if (!choices.efforts.includes(value)) return `"${value}" is not a thinking level of ${agent}. Choices: ${choices.efforts.join(', ') || 'none for this agent'}.`;
      user.models[agent]![conversation] = { ...user.models[agent]![conversation], effort: value };
      return `Thinking level for the ${conversation}: ${value}.`;
    }
    return `Commands: ${HUB_COMMANDS.join(', ')}. Anything else that starts with / goes to the agent as it is.`;
  }

  /** The problem with a PUT /api/layout body, or null. */
  private layoutProblem(user: UserState, body: unknown): string | null {
    const pinned = (body as { pinned?: unknown } | null)?.pinned;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(pinned)) return 'Body must be { "pinned": [...] }';
    if (Object.keys(body).some((k) => k !== 'pinned')) return 'Body has only "pinned"';
    const tiles: Array<{ widget: string; x: number; y: number; w: number; h: number }> = [];
    for (const [i, raw] of pinned.entries()) {
      const t = raw as Record<string, unknown>;
      if (!t || typeof t !== 'object' || typeof t.widget !== 'string') return `pinned[${i}] needs "widget"`;
      if (WIDGET_NAME.test(t.widget)) {
        if (!(user.snapshots.draft && `widgets/${t.widget}/widget.json` in user.snapshots.draft.files)) return `pinned[${i}]: widget "${t.widget}" is not in the draft`;
      } else if (!REF.test(t.widget)) return `pinned[${i}]: "${t.widget}" is not a widget name or @owner/name`;
      if (!['x', 'y', 'w', 'h'].every((k) => Number.isInteger(t[k]))) return `pinned[${i}]: x, y, w and h must be integers`;
      const tile = t as { widget: string; x: number; y: number; w: number; h: number };
      if (tile.x < 0 || tile.y < 0 || tile.w < 1 || tile.h < 1 || tile.x + tile.w > 12) return `pinned[${i}] (${tile.widget}) is outside the grid`;
      if (tiles.some((o) => o.widget === tile.widget)) return `pinned[${i}]: "${tile.widget}" is pinned twice`;
      const other = tiles.find((o) => o.x < tile.x + tile.w && tile.x < o.x + o.w && o.y < tile.y + tile.h && tile.y < o.y + o.h);
      if (other) return `pinned[${i}]: "${tile.widget}" overlaps "${other.widget}"`;
      tiles.push(tile);
    }
    return null;
  }

  /** Whether `run` is a routine's run. */
  private isRoutineRun(user: UserState, run: string): boolean {
    const r = user.chat.runs.get(run);
    return r?.origin === 'routine' || r?.routine !== undefined;
  }

  /** A routine run's token may write a shared widget that its routine "writes". */
  private routineMayWrite(user: UserState, run: string, widget: string): boolean {
    const id = user.chat.runs.get(run)?.routine?.id;
    return Boolean(id && user.routines.find((r) => r.id === id)?.writes.includes(widget));
  }

  /** A routine whose widget left the draft is switched off and marked orphaned. */
  private orphanRoutines(user: UserState): void {
    const files = user.snapshots.draft?.files ?? {};
    let changed = false;
    for (const r of user.routines) {
      if (!r.widget || r.orphaned || `widgets/${r.widget}/widget.json` in files) continue;
      r.orphaned = true;
      r.enabled = false;
      r.nextRun = null;
      changed = true;
    }
    if (changed) this.pushEvent(user, 'routines', {});
  }

  /** One entry of a PUT, checked. */
  private nowEntry(user: UserState, e: unknown): { widget: string; reason?: string; until: string } {
    const o = e && typeof e === 'object' && !Array.isArray(e) ? (e as Record<string, unknown>) : null;
    if (!o) throw new ApiError(400, 'invalid_entry', 'Each entry is { "widget", "reason", "until" }');
    const widget = o.widget;
    if (typeof widget !== 'string' || !(WIDGET_NAME.test(widget) || REF.test(widget))) throw new ApiError(400, 'invalid_entry', '"widget" is a widget name or @owner/name');
    if (this.opts.mode === 'server' && WIDGET_NAME.test(widget) && !(user.snapshots.draft && `widgets/${widget}/widget.json` in user.snapshots.draft.files)) {
      throw new ApiError(404, 'unknown_widget', `Widget "${widget}" does not exist in the workspace`);
    }
    if (o.reason !== undefined && o.reason !== null && (typeof o.reason !== 'string' || o.reason.length > 80)) throw new ApiError(400, 'invalid_entry', '"reason" is at most 80 characters');
    if (typeof o.until !== 'string' || !ISO_TZ.test(o.until) || Number.isNaN(Date.parse(o.until))) {
      throw new ApiError(400, 'invalid_entry', '"until" is required: an ISO time with a time zone');
    }
    return { widget, ...(typeof o.reason === 'string' && o.reason ? { reason: o.reason } : {}), until: o.until };
  }

  /** The Now zone without expired entries. */
  nowOf(user: UserState): NowEntry[] {
    const live = user.now.filter((e) => Date.parse(e.until) > Date.now());
    if (live.length !== user.now.length) user.now = live;
    return user.now;
  }

  /** The run a token's change belongs to: the run token's, or the run going (a builder run first). */
  private proposingRun(user: UserState, who: Who): string | null {
    if (who.via === 'run') return who.run;
    const going = [...user.chat.runs.values()].filter((r) => r.status === 'running');
    return (going.find((r) => r.mode === 'builder') ?? going[0])?.id ?? null;
  }

  /** What only the user may do with a routine, checked before anything else of a token's request. */
  private checkApproval(body: unknown, existing: Routine | null, who: Who): void {
    if (who.via === 'session') return;
    const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const needsUser = (what: string) => new ApiError(403, 'approval_needs_user', `only the user ${what}, in the routines panel; a routine an agent makes or changes waits for that`);
    if (b.approved !== undefined) throw needsUser('allows a routine');
    if (!existing || b.enabled !== true) return;
    const normal = (x: Schedule) => (x.kind === 'every' ? { kind: 'every', minutes: x.minutes } : { kind: 'daily', times: [...new Set(x.times)].sort(), ...(x.days ? { days: DAYS.filter((d) => x.days!.includes(d)) } : {}) });
    const changesWhat = (typeof b.prompt === 'string' && b.prompt !== existing.prompt) ||
      (isSchedule(b.schedule) && JSON.stringify(normal(b.schedule)) !== JSON.stringify(existing.schedule));
    if (changesWhat || existing.approved === false) throw needsUser('switches on a routine it has not allowed yet');
  }

  private nowBy(user: UserState, who: Who): NowEntry['by'] {
    if (who.via === 'session') return 'user';
    if (who.via === 'run') {
      const run = user.chat.runs.get(who.run);
      return run?.mode === 'builder' ? 'builder' : run?.origin === 'routine' ? 'routine' : 'assistant';
    }
    return [...user.chat.runs.values()].some((r) => r.mode === 'builder' && r.status === 'running') ? 'builder' : 'script';
  }

  private zoneOf(user: UserState): string {
    return user.timezone ?? 'UTC';
  }

  private runsToday(user: UserState): number {
    return user.routineDay.date === localDate(Date.now(), this.zoneOf(user)) ? user.routineDay.count : 0;
  }

  /** A routine from a POST body, or an existing one changed by a PATCH body. */
  private routineFrom(user: UserState, body: unknown, existing: Routine | null, who: Who): Routine {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (!b) throw new ApiError(400, 'invalid_routine', 'Body must be an object');
    const fields = ['title', 'prompt', 'schedule', 'enabled', 'quiet', 'widget', 'writes', 'wantsWrites', 'approved'];
    const unknown = Object.keys(b).find((k) => !fields.includes(k));
    if (unknown) throw new ApiError(400, 'invalid_routine', `Unknown field "${unknown}"`);
    const pick = <T>(key: string, check: (v: unknown) => v is T, message: string, fallback: T | undefined): T => {
      const value = b[key] === undefined ? fallback : b[key];
      if (value === undefined || !check(value)) throw new ApiError(400, 'invalid_routine', message);
      return value;
    };
    const isText = (max: number) => (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
    const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
    const title = pick('title', isText(60), '"title" is 1 to 60 characters', existing?.title).trim();
    const prompt = pick('prompt', isText(4000), '"prompt" is 1 to 4,000 characters', existing?.prompt);
    const schedule = pick('schedule', isSchedule, '"schedule" is { "kind": "every", "minutes": 15 or more } or { "kind": "daily", "times": ["HH:MM", ...], "days": [...] }', existing?.schedule);
    const enabled = pick('enabled', isBool, '"enabled" is true or false', existing?.enabled ?? true);
    const quiet = pick('quiet', isBool, '"quiet" is true or false', existing?.quiet ?? true);
    const normal: Schedule = schedule.kind === 'every' ? { kind: 'every', minutes: schedule.minutes } : { kind: 'daily', times: [...new Set(schedule.times)].sort(), ...(schedule.days ? { days: DAYS.filter((d) => schedule.days!.includes(d)) } : {}) };
    const id = existing?.id ?? `rt_${randomBytes(6).toString('base64url')}`;
    const ownWidget = (v: unknown, what: string): string => {
      if (typeof v !== 'string' || !WIDGET_NAME.test(v)) throw new ApiError(400, 'invalid_routine', `${what} must be a widget name of this board`);
      if (!(user.snapshots.draft && `widgets/${v}/widget.json` in user.snapshots.draft.files)) throw new ApiError(404, 'unknown_widget', `Widget "${v}" does not exist in the workspace`);
      return v;
    };
    const names = (v: unknown, what: string): string[] => {
      if (!Array.isArray(v) || v.length > 20) throw new ApiError(400, 'invalid_routine', `"${what}" must be a list of at most 20 widget names`);
      return [...new Set(v.map((n) => ownWidget(n, `each of "${what}"`)))];
    };
    const widget = b.widget === undefined ? (existing?.widget ?? null) : b.widget === null ? null : ownWidget(b.widget, '"widget"');
    if (widget && user.routines.some((r) => r.id !== id && r.widget === widget)) throw new ApiError(409, 'widget_has_routine', `Widget "${widget}" already has a routine of its own`);
    let writes = existing?.writes ?? [];
    let wantsWrites = existing?.wantsWrites ?? [];
    if (b.writes !== undefined) {
      if (who.via !== 'session') throw new ApiError(403, 'writes_need_user', 'Only the user can let a routine write a shared widget; ask with "wantsWrites"');
      writes = names(b.writes, 'writes');
      wantsWrites = wantsWrites.filter((n) => !writes.includes(n));
    }
    if (b.wantsWrites !== undefined) {
      const asked = names(b.wantsWrites, 'wantsWrites');
      wantsWrites = who.via === 'session' ? asked : [...new Set([...wantsWrites, ...asked])];
      wantsWrites = wantsWrites.filter((n) => !writes.includes(n));
    }
    // A token's routine is a proposal; a token's change of prompt or schedule makes it one again.
    let approved: boolean;
    let proposedRun: string | null;
    if (b.approved !== undefined && typeof b.approved !== 'boolean') throw new ApiError(400, 'invalid_routine', '"approved" is true or false');
    if (who.via === 'session') {
      approved = typeof b.approved === 'boolean' ? b.approved : (existing?.approved ?? true);
      proposedRun = existing?.proposedRun ?? null;
    } else {
      const changed = !existing || prompt !== existing.prompt || JSON.stringify(normal) !== JSON.stringify(existing.schedule);
      approved = changed ? false : (existing?.approved ?? false);
      proposedRun = changed ? this.proposingRun(user, who) : (existing?.proposedRun ?? null);
      if (changed) writes = [];
    }
    if (approved) proposedRun = null;
    const routine: Routine = {
      id, title, prompt, schedule: normal, enabled, quiet, nextRun: null, lastRun: existing?.lastRun ?? null,
      widget, writes, wantsWrites, orphaned: widget === existing?.widget ? (existing?.orphaned ?? false) : false,
      approved, proposedRun,
    };
    routine.nextRun = enabled && approved ? this.nextRunOf(user, routine, Date.now()) : null;
    return routine;
  }

  private nextRunOf(user: UserState, routine: Routine, from: number): string | null {
    const s = routine.schedule;
    if (s.kind === 'every') return new Date(from + s.minutes * 60_000).toISOString();
    const zone = this.zoneOf(user);
    // The earliest of its times still to come.
    let next = Infinity;
    for (const time of s.times) {
      const [hh = 0, mm = 0] = time.split(':').map(Number);
      for (let day = 0; day <= 8; day++) {
        const local = zoneParts(from + day * 86_400_000, zone);
        if (s.days && !s.days.includes(local.weekday)) continue;
        const at = zonedToUtc(local.y, local.m, local.d, hh, mm, zone);
        if (at > from) {
          next = Math.min(next, at);
          break;
        }
      }
    }
    return Number.isFinite(next) ? new Date(next).toISOString() : null;
  }

  /** Starts every enabled routine that is due. The hub's own schedule; tests may call it. */
  checkRoutines(): void {
    const now = Date.now();
    for (const user of this.users.values()) {
      for (const routine of user.routines) {
        if (routine.enabled && routine.approved !== false && routine.nextRun && Date.parse(routine.nextRun) <= now) this.startRoutine(user, routine, false);
      }
    }
  }

  /**
   * An assistant run with origin routine, in the assistant conversation. A due routine
   * that cannot run is skipped, not queued, and lastRun says why; one run by hand answers an error.
   */
  startRoutine(user: UserState, routine: Routine, byHand: boolean): { run: ChatRun } | { error: ApiError } {
    const now = Date.now();
    if (!byHand) routine.nextRun = routine.enabled ? this.nextRunOf(user, routine, now) : null;
    const skip = (status: number, code: string, message: string) => {
      if (!byHand) {
        routine.lastRun = { at: new Date(now).toISOString(), ok: false, run: null, message };
        this.pushEvent(user, 'routines', {});
      }
      return { error: new ApiError(status, code, message) };
    };
    if (user.streams.size === 0) return skip(409, 'workspace_offline', 'The workspace was offline');
    if ([...user.chat.runs.values()].some((r) => r.origin === 'routine' && (r.status === 'queued' || r.status === 'running'))) {
      return skip(409, 'routine_running', 'A routine run was still going');
    }
    const today = localDate(now, this.zoneOf(user));
    if (user.routineDay.date !== today) user.routineDay = { date: today, count: 0 };
    if (user.routineDay.count >= this.opts.dailyLimit) return skip(429, 'daily_limit', 'The daily limit of routine runs was reached; routines wait for tomorrow');
    const agent = user.activeAgent;
    // Paused or out of time says so, also when the time-up has signed it out already.
    const unavailable = agent ? this.unavailableInfo(user, agent) : null;
    if (unavailable) return skip(409, 'agent_unavailable', unavailable.skipped);
    if (!agent || this.signedOut(user, agent)) return skip(409, 'no_active_agent', 'No signed-in agent answers the chat');
    const state = user.chat.conversations.assistant;
    if (state.queue.length >= QUEUE_MAX) return skip(429, 'queue_full', '5 messages were waiting for the assistant');
    const run = this.newRun(agent, 'assistant', 'routine');
    run.routine = { id: routine.id, title: routine.title };
    user.chat.runs.set(run.id, run);
    user.chat.routineRuns.set(run.id, { prompt: routine.prompt, quiet: routine.quiet });
    state.queue.push(run.id);
    user.routineDay.count += 1;
    routine.lastRun = { at: new Date(now).toISOString(), ok: null, run: run.id };
    this.pushEvent(user, 'chat', { conversation: 'assistant', run: { ...run } });
    this.pushEvent(user, 'routines', {});
    this.pumpChat(user);
    return { run };
  }

  private routineEnded(user: UserState, run: ChatRun): void {
    const routine = user.routines.find((r) => r.id === run.routine?.id);
    if (routine?.lastRun?.run === run.id) {
      routine.lastRun.ok = run.status === 'done';
      if (run.error) routine.lastRun.message = run.error.message;
      this.pushEvent(user, 'routines', {});
    }
  }

  private workspace(user: UserState) {
    return { online: user.streams.size > 0, lastSeen: user.streams.size > 0 ? new Date().toISOString() : user.lastSeen };
  }

  private board(user: UserState, view: 'draft' | 'published') {
    const snap = user.snapshots[view];
    const widgets: Record<string, unknown> = {};
    for (const p of Object.keys(snap?.files ?? {})) {
      const match = /^widgets\/([^/]+)\/widget\.json$/.exec(p);
      if (!match) continue;
      const name = match[1] ?? '';
      const manifest = parseJsonManifest(snap?.files[p]) as { refresh?: unknown } | undefined;
      const routine = user.routines.find((r) => r.widget === name);
      widgets[name] = {
        manifest,
        ...(manifest?.refresh && user.refresh?.[name] ? { refresh: user.refresh[name] } : {}),
        ...(routine ? { routine: { id: routine.id, title: routine.title, enabled: routine.enabled, approved: routine.approved, lastRun: routine.lastRun, nextRun: routine.nextRun } } : {}),
      };
    }
    const draft = user.snapshots.draft;
    const published = user.snapshots.published;
    const differs = JSON.stringify(draft?.files ?? {}) !== JSON.stringify(published?.files ?? {});
    // board.now has the shape of board.json's entries, filled from the Now data, with "by" added.
    const file = parseJsonManifest(snap?.files['board.json']);
    const board = file && typeof file === 'object' && !Array.isArray(file) ? { ...(file as Record<string, unknown>), now: this.nowOf(user).map(({ widget, reason, until, by }) => ({ widget, reason, until, by })) } : null;
    return { mode: this.opts.mode, view, hasUnpublishedChanges: differs, workspace: this.workspace(user), board, widgets, problems: user.problems[view] };
  }

  private publishSnapshotEvents(user: UserState, view: 'draft' | 'published', before: Snapshot | undefined, after: Snapshot): void {
    const a = before?.files ?? {};
    const b = after.files;
    const boardish = (p: string) => p === 'board.json' || p === 'theme.json' || p.endsWith('/widget.json');
    const paths = new Set([...Object.keys(a), ...Object.keys(b)]);
    let boardChanged = false;
    for (const p of paths) {
      if (a[p] === b[p]) continue;
      if (boardish(p) || !(p in a) || !(p in b)) boardChanged = true;
      const html = /^widgets\/([^/]+)\/index\.html$/.exec(p);
      if (html && p in b) {
        user.events.push({ type: 'widget', data: { name: html[1], revision: sha256(b[p] ?? '').slice(0, 12), view } });
      }
    }
    if (boardChanged) user.events.push({ type: 'board', data: { view } });
  }

  private describe(user: UserState) {
    return {
      online: user.streams.size > 0,
      connections: user.connections,
      lastSeen: user.lastSeen,
      uploads: user.uploads,
      draft: user.snapshots.draft ? { commit: user.snapshots.draft.commit, files: Object.keys(user.snapshots.draft.files), at: user.snapshots.draft.at } : null,
      published: user.snapshots.published ? { commit: user.snapshots.published.commit, files: Object.keys(user.snapshots.published.files), at: user.snapshots.published.at } : null,
      history: user.history ? { head: user.history.head, commits: user.history.commits, widgets: user.history.widgets ?? null, removedWidgets: user.history.removedWidgets ?? null } : null,
      refresh: user.refresh ?? null,
      data: Object.fromEntries([...user.data].map(([k, v]) => [k, v])),
      outcomes: user.outcomes,
      events: user.events.length,
      problems: user.problems,
      agents: user.agents ?? null,
      access: Object.fromEntries(AGENTS.map((a) => [a, this.accessView(user, a)])),
      activeAgent: user.activeAgent,
      logins: [...user.logins.values()],
      chat: { messages: user.chat.messages, runs: [...user.chat.runs.values()], events: Object.fromEntries(user.chat.events), suggestions: Object.fromEntries(user.chat.suggestions) },
      now: user.now,
      routines: user.routines,
      timezone: user.timezone,
      secrets: user.secrets ?? null,
      unprotectedReports: user.unprotectedReports,
      checks: [...user.checks.values()],
      separation: user.separation,
      chatUploads: [...user.chatUploads.values()].map(({ data, extra, ...rest }) => ({ ...rest, kept: data !== null })),
      connects: [...user.connects.values()],
      push: Object.fromEntries([...user.push].map(([name, a]) => [name, { createdAt: a.createdAt, lastUsed: a.lastUsed }])),
      usage: user.usage ?? null,
      jobs: [...user.jobs.values()],
      jobRequests: user.jobRequests,
      dbAnswers: user.dbAnswers,
      projects: user.projects,
      assistantReports: user.assistantReports,
    };
  }
}
