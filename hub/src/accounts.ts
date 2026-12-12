// Accounts in server mode, kept in {DATA_DIR}/hub.sqlite. Invite
// codes, reset codes, session ids and workspace tokens are stored only as SHA-256 hashes, and
// passwords only as scrypt hashes. The admin CLI opens the same file from another process, so
// every multi-step change runs in an IMMEDIATE transaction.
//
// The schema has a version (`PRAGMA user_version`). A new database is made with SCHEMA, which is
// version LOWEST_SCHEMA_VERSION, and then takes the steps in MIGRATIONS as a database at that
// version or later does: each step once, in order, in its own transaction, so that both end up the
// same. A database older than LOWEST_SCHEMA_VERSION is refused.
//
// A change to the schema is a step: append it to MIGRATIONS (SCHEMA stays as it is) and bring the
// kept text of the schema in line (hub/test/fixtures/hub-schema.sql, which migration.test.ts
// compares a new database with; `vitest run -u` on that test writes it).

import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LOCAL_USER, USER_ID_PATTERN } from './config.ts';
import { hashPassword, hashSecret, randomSecret } from './secrets.ts';
import { checkDisplayName } from './shared/names.ts';
import {
  isLanguage,
  isReservedHandle,
  isServerHandle,
  type AccountCame,
  type AccountUser,
  type AdminAccount,
  type InvitationState,
  type Language,
  type Places,
  type Registration,
  type SleepState,
  type UserWorkspaceMode,
} from './shared/types.ts';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Records of ended invitations are deleted this long after they ended. */
export const INVITATION_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** The administrators' list shows at most this many ended invitations, newest first. */
const ENDED_INVITATIONS_SHOWN = 50;
export const RESET_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session's last use is written at most this often; the cookie is renewed at the same time. */
const SESSION_TOUCH_MS = 60 * 60 * 1000;
export const TOKEN_PREFIX = 'bw_';
const TOKEN_PATTERN = /^bw_[A-Za-z0-9_-]{43}$/;

/** The version SCHEMA makes, and the oldest database this hub reads. */
export const LOWEST_SCHEMA_VERSION = 47;

/**
 * The tables of a tile's libraries, which the hub fetches from the two code hosts and serves from
 * the tiles' origin; part of SCHEMA, and the whole of a local hub's tile-libraries.sqlite
 * (tile-libraries.ts). `tile_library_names` is what an account's stored pages name at a host, by
 * view: `draft` and `published` are replaced whole whenever that view is stored, `shown` is what a
 * preview of the library showed the account (and in local mode what the folder's pages name), each
 * kept for a week after it was last shown. `tile_library_views` is the snapshot's digest whose
 * pages the names were read from. `tile_library_files` is every file the hub fetches or tried to:
 * being fetched (`fetching`, until `retry_at`, so that every process of the hub waits for it and
 * none fetches it twice), kept for good (`kept`, its bytes under DATA_DIR/tile-libraries/ by their
 * SHA-256), `failed` with why and when it may be tried again, or `blocked` by an administrator
 * (never served, claimed or fetched again; it keeps the SHA-256 of the bytes it had, which the hub
 * then keeps under no other path); `parts_left` holds what it names in turn beyond the room of the
 * account it was fetched for, one path a line, taken into its parts by the next account with room,
 * and `parts_more` says that it names more than MAX_PARTS. `tile_library_parts` is what a kept file
 * names in turn. `tile_library_days` counts what was fetched for an account in a day, for its own
 * tiles and apart for the previews it was shown; `tile_library_hub_days` counts the hub's day,
 * which an account's deletion does not lower. The three tables that name an account go with it
 * (ON DELETE CASCADE); the other three hold nothing of anyone.
 */
export const TILE_LIBRARY_TABLES = `
  CREATE TABLE tile_library_names (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    view     TEXT NOT NULL CHECK (view IN ('draft', 'published', 'shown')),
    path     TEXT NOT NULL,
    named_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, view, path)
  ) STRICT;
  CREATE INDEX tile_library_names_by_path ON tile_library_names (path);
  CREATE INDEX tile_library_names_by_time ON tile_library_names (view, named_at);
  CREATE TABLE tile_library_views (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    view    TEXT NOT NULL CHECK (view IN ('draft', 'published')),
    digest  TEXT NOT NULL,
    PRIMARY KEY (user_id, view)
  ) STRICT;
  CREATE TABLE tile_library_files (
    path     TEXT PRIMARY KEY,
    state      TEXT NOT NULL CHECK (state IN ('fetching', 'kept', 'failed', 'blocked')),
    bytes      INTEGER NOT NULL,
    sha256     TEXT NOT NULL,
    reason     TEXT NOT NULL,
    at         INTEGER NOT NULL,
    retry_at   INTEGER NOT NULL,
    parts_left TEXT NOT NULL DEFAULT '',
    parts_more INTEGER NOT NULL DEFAULT 0 CHECK (parts_more IN (0, 1))
  ) STRICT;
  CREATE INDEX tile_library_files_by_hash ON tile_library_files (sha256);
  CREATE TABLE tile_library_parts (
    parent TEXT NOT NULL REFERENCES tile_library_files (path) ON DELETE CASCADE,
    path   TEXT NOT NULL,
    PRIMARY KEY (parent, path)
  ) STRICT;
  CREATE INDEX tile_library_parts_by_path ON tile_library_parts (path);
  CREATE TABLE tile_library_days (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day           TEXT NOT NULL,
    fetches       INTEGER NOT NULL DEFAULT 0,
    bytes         INTEGER NOT NULL DEFAULT 0,
    shown_fetches INTEGER NOT NULL DEFAULT 0,
    shown_bytes   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  ) STRICT;
  CREATE TABLE tile_library_hub_days (
    day     TEXT PRIMARY KEY,
    fetches INTEGER NOT NULL DEFAULT 0,
    bytes   INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`;

/**
 * The tables at version LOWEST_SCHEMA_VERSION, letter for letter as every database at this version
 * holds them in sqlite_master (which is why a few columns stand at the end of a line or before the
 * closing parenthesis), so that a new database and an older one have the same schema. A new
 * database takes the steps of MIGRATIONS after it, as an older one does.
 */
export const SCHEMA = `
  -- Accounts: a person, or a page account (kind 'page', no password, acted for by its managers).
  -- timezone and language are null until the account chose them. workspace_mode is where the
  -- account's board lives: on the hub ('hub'), in a workspace the server made ('provisioned') or in
  -- one the person runs ('byo'). suspended_at is the administrator's suspension; nothing else of the
  -- account changes. board_handover is the id of the hand-over of the board the hub holds to the
  -- account's workspace; null when there is nothing to hand over. terms_hash and terms_accepted_at
  -- are what the hub keeps of the person's acceptance of the terms of use: the SHA-256 of the terms
  -- file's bytes as they were when the person accepted (hex), and when; the newest acceptance only,
  -- on the account's own row so that it goes with the account; null for an account that accepted
  -- none (a page account, an account the admin CLI made).
  CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    password   TEXT NOT NULL,
    created_at TEXT NOT NULL,
    timezone   TEXT,
    kind       TEXT NOT NULL DEFAULT 'person',
    language   TEXT,
    workspace_mode    TEXT NOT NULL DEFAULT 'provisioned',
    suspended_at      TEXT,
    board_handover    TEXT,
    terms_hash        TEXT,
    terms_accepted_at TEXT
  ) STRICT;

  -- acting_as: the page account a session acts for; null for the user's own board.
  CREATE TABLE sessions (
    hash         TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    acting_as    TEXT REFERENCES users (id) ON DELETE SET NULL
  ) STRICT;
  CREATE INDEX sessions_by_user ON sessions (user_id);

  -- An invitation: its code as a hash, its id (iv_ and 12 url-safe characters) by which the page
  -- names it, a note and who made it (null for one made in the admin CLI), and its end.
  CREATE TABLE invites (
    hash         TEXT PRIMARY KEY,
    handle       TEXT,
    created_at   TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    used_at      TEXT,
    used_by      TEXT,
    id           TEXT,
    note         TEXT,
    made_by      TEXT,
    withdrawn_at TEXT
  ) STRICT;
  CREATE UNIQUE INDEX invites_by_id ON invites (id);
  CREATE INDEX invites_by_account ON invites (used_by) WHERE used_by IS NOT NULL;

  CREATE TABLE password_resets (
    hash       TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT
  ) STRICT;

  -- own: 1 for a token the person made on the page, which a new password ends and whose first use
  -- the person is told of; first_used_at, when it was first used.
  CREATE TABLE workspace_tokens (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    own           INTEGER NOT NULL DEFAULT 0,
    first_used_at TEXT
  ) STRICT;

  CREATE TABLE workspace_state (
    user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    last_seen_at TEXT,
    history      TEXT
  ) STRICT;

  CREATE TABLE refresh_status (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget  TEXT NOT NULL,
    status  TEXT NOT NULL,
    PRIMARY KEY (user_id, widget)
  ) STRICT;

  -- Sharing. See sharing.ts. A list's or everyone's access to a widget is 'view' or 'edit'.
  CREATE TABLE lists (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (owner_id, name COLLATE NOCASE),
    UNIQUE (id, owner_id)
  ) STRICT;

  CREATE TABLE list_members (
    list_id  TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, user_id)
  ) STRICT;
  CREATE INDEX list_members_by_user ON list_members (user_id);

  -- A list can only be in an audience of the user who owns it: the key includes the owner.
  CREATE TABLE audience_lists (
    owner_id TEXT NOT NULL,
    widget   TEXT NOT NULL,
    list_id  TEXT NOT NULL,
    access   TEXT NOT NULL DEFAULT 'view' CHECK (access IN ('view', 'edit')),
    PRIMARY KEY (owner_id, widget, list_id),
    FOREIGN KEY (list_id, owner_id) REFERENCES lists (id, owner_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX audience_lists_by_list ON audience_lists (list_id);

  CREATE TABLE instance_shares (
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget   TEXT NOT NULL,
    access   TEXT NOT NULL DEFAULT 'view' CHECK (access IN ('view', 'edit')),
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

  -- The token is kept so the owner can copy the link again; it is looked up by its hash.
  CREATE TABLE public_links (
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    token      TEXT NOT NULL,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

  -- said: the code of a line the hub wrote, so that it reads in the page's language (said.ts); a
  -- line without one is shown as it was written. The same holds for every said column below.
  CREATE TABLE share_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at       TEXT NOT NULL,
    widget   TEXT NOT NULL,
    change   TEXT NOT NULL,
    said     TEXT
  ) STRICT;
  CREATE INDEX share_log_by_owner ON share_log (owner_id, id);

  -- Agents: the runner's last report, the agent that answers the chat and who chose it (chosen_by;
  -- null while no agent is chosen), the model and thinking level per agent and kind of run (models, JSON
  -- { "<agent>": { "builder": { "model", "effort" }, ... } }; null is the default), and the user's
  -- levels of internet and sites (internet, JSON; null is the defaults). A guided sign-in is kept in
  -- memory only, and nothing of its content anywhere.
  CREATE TABLE agent_state (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    report      TEXT,
    reported_at TEXT,
    active      TEXT,
    models      TEXT,
    internet    TEXT,
    chosen_by   TEXT
  ) STRICT;

  -- Chat. See chat.ts. Conversations: 'assistant', 'builder' and the tile chats (MIGRATIONS, 48),
  -- each with its own agent session (chat_sessions). A message keeps the routine it came from, a build suggestion, the
  -- model that answered, the key a page sent it with (so that a message sent again is stored
  -- once), what the chat shows of its files (attachments), up to 3 suggestions, the code of what
  -- the hub said (said, JSON { "text", "suggestions" }), its offer cards, and the channel a
  -- person's message came from or a notice is about.
  CREATE TABLE chat_messages (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    id            TEXT NOT NULL UNIQUE,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role          TEXT NOT NULL,
    text          TEXT NOT NULL,
    at            TEXT NOT NULL,
    run           TEXT,
    notice        TEXT,
    conversation  TEXT NOT NULL DEFAULT 'builder',
    routine_id    TEXT,
    routine_title TEXT,
    suggestion    TEXT,
    model         TEXT,
    client_key    TEXT,
    attachments   TEXT,
    suggestions   TEXT,
    said          TEXT,
    offers        TEXT,
    channel       TEXT
  ) STRICT;
  CREATE INDEX chat_messages_by_user ON chat_messages (user_id, seq);
  CREATE INDEX chat_messages_by_conversation ON chat_messages (user_id, conversation, seq);
  CREATE UNIQUE INDEX chat_messages_by_key ON chat_messages (user_id, client_key) WHERE client_key IS NOT NULL;

  -- A run: session is the agent's session id, origin 'chat' or a routine's, prompt the prompt of a
  -- routine run until it starts (it has no message of the user), model and effort what it was
  -- started with, raw a message starting with "/" sent to the agent as it is, internet the level it
  -- was started with and internet_given what the runner could give, with a note; the codes of its
  -- error and note, and the offer cards of its answer.
  CREATE TABLE chat_runs (
    seq                INTEGER PRIMARY KEY AUTOINCREMENT,
    id                 TEXT NOT NULL UNIQUE,
    user_id            TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    status             TEXT NOT NULL,
    agent              TEXT NOT NULL,
    message_id         TEXT NOT NULL,
    session            TEXT NOT NULL,
    new_conversation   INTEGER NOT NULL,
    created_at         TEXT NOT NULL,
    started_at         TEXT,
    ended_at           TEXT,
    last_event_at      TEXT,
    heard              INTEGER NOT NULL DEFAULT 0,
    error_kind         TEXT,
    error_message      TEXT,
    conversation       TEXT NOT NULL DEFAULT 'builder',
    origin             TEXT NOT NULL DEFAULT 'chat',
    prompt             TEXT,
    routine_id         TEXT,
    routine_title      TEXT,
    quiet              INTEGER NOT NULL DEFAULT 0,
    suggestion         TEXT,
    model              TEXT,
    effort             TEXT,
    raw                INTEGER NOT NULL DEFAULT 0,
    internet           TEXT,
    internet_given     TEXT,
    internet_note      TEXT,
    error_said         TEXT,
    internet_note_said TEXT,
    offers             TEXT
  ) STRICT;
  CREATE INDEX chat_runs_by_user ON chat_runs (user_id, status, seq);
  CREATE INDEX chat_runs_by_conversation ON chat_runs (user_id, conversation, status, seq);

  CREATE TABLE chat_sessions (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    conversation TEXT NOT NULL,
    session      TEXT NOT NULL,
    fresh        INTEGER NOT NULL,
    PRIMARY KEY (user_id, conversation)
  ) STRICT;

  -- Run tokens: one per run, valid while the run is running. Only the SHA-256 of a token is stored.
  CREATE TABLE run_tokens (
    hash       TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    run_id     TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  ) STRICT;

  -- Routines. See routines.ts. A routine may belong to a widget (at most one per widget) and write
  -- the widgets in writes (JSON list) once its user consented to wants_writes. It runs only when
  -- approved; proposed_run is the run during which a token made it or last changed what it does,
  -- and allowed what its user allowed last (JSON of its title, prompt, schedule, quiet flag,
  -- widget and internet). internet is its own level, null for the user's level for routines. A
  -- widget's refresh script or job may ask for a run when on_event (the user's; wants_on_event is
  -- a builder's question), at most max_event_runs a day; recent_runs holds its last five runs with
  -- what asked for each (JSON); waiting_since is when it came due and found another routine's run
  -- going or waiting. tell and wants_tell are JSON lists of channels.
  CREATE TABLE routines (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    prompt         TEXT NOT NULL,
    schedule       TEXT NOT NULL,
    enabled        INTEGER NOT NULL,
    quiet          INTEGER NOT NULL,
    next_run       TEXT,
    last_run       TEXT,
    created_at     TEXT NOT NULL,
    widget         TEXT,
    writes         TEXT NOT NULL DEFAULT '[]',
    wants_writes   TEXT NOT NULL DEFAULT '[]',
    orphaned       INTEGER NOT NULL DEFAULT 0,
    approved       INTEGER NOT NULL DEFAULT 0,
    proposed_run   TEXT,
    allowed        TEXT,
    internet       TEXT,
    on_event       INTEGER NOT NULL DEFAULT 0,
    wants_on_event INTEGER NOT NULL DEFAULT 0,
    max_event_runs INTEGER NOT NULL DEFAULT 6,
    recent_runs    TEXT NOT NULL DEFAULT '[]',
    waiting_since  TEXT,
    tell           TEXT NOT NULL DEFAULT '[]',
    wants_tell     TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
  CREATE INDEX routines_by_user ON routines (user_id, created_at);
  CREATE INDEX routines_due ON routines (enabled, next_run);
  CREATE UNIQUE INDEX routines_by_widget ON routines (user_id, widget) WHERE widget IS NOT NULL;

  -- Routine runs started on the user's current day, for the daily limit.
  CREATE TABLE routine_days (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    runs    INTEGER NOT NULL
  ) STRICT;

  -- Every run a widget asked for, with its key, its day in the user's time zone and its time, kept
  -- 30 days: a key starts nothing twice, and the day's count and the time between two are counted
  -- from here. ended_at is when such a run ended.
  CREATE TABLE routine_events (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    routine_id TEXT NOT NULL REFERENCES routines (id) ON DELETE CASCADE,
    at         TEXT NOT NULL,
    day        TEXT NOT NULL,
    asked_by   TEXT NOT NULL,
    event_key  TEXT,
    run_id     TEXT NOT NULL,
    ended_at   TEXT
  ) STRICT;
  CREATE INDEX routine_events_by_routine ON routine_events (user_id, routine_id, at);
  CREATE UNIQUE INDEX routine_events_by_key ON routine_events (user_id, routine_id, event_key) WHERE event_key IS NOT NULL;

  -- Pages. "On my page" is a part of an audience (page_shares). A page's settings are one row per
  -- account in pages; an account without a row has no page. A page account's managers are in
  -- page_managers, and the hosts an account allows embeds from in embed_hosts.
  CREATE TABLE page_shares (
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget   TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

  CREATE TABLE pages (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    enabled    INTEGER NOT NULL,
    about      TEXT NOT NULL,
    indexing   INTEGER NOT NULL,
    background INTEGER NOT NULL,
    listed     INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE page_managers (
    account_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    manager_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    added_at   TEXT NOT NULL,
    PRIMARY KEY (account_id, manager_id)
  ) STRICT;
  CREATE INDEX page_managers_by_manager ON page_managers (manager_id);

  CREATE TABLE embed_hosts (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    host     TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (user_id, host)
  ) STRICT;

  -- How long an agent is available, per user and agent: the user's "Stay signed in" choice
  -- ('always' or a number of hours), when the runner signs the agent out (null for always), whether
  -- that time is counting, and a pause with its end (null: until resumed). An agent without a row
  -- is available always and not paused.
  CREATE TABLE agent_access (
    user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    agent           TEXT NOT NULL,
    stay            TEXT NOT NULL DEFAULT 'always',
    signed_in_until TEXT,
    counting        INTEGER NOT NULL DEFAULT 0,
    paused          INTEGER NOT NULL DEFAULT 0,
    paused_until    TEXT,
    PRIMARY KEY (user_id, agent)
  ) STRICT;

  -- What the runner reported about its secrets: names and times only, never a value, one row per
  -- user, the list as JSON. A push address keeps its token readable, as a public link does, so that
  -- the owner can copy it again, and is looked up by its hash.
  CREATE TABLE secret_reports (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    names       TEXT NOT NULL,
    reported_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE push_addresses (
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    token      TEXT NOT NULL,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used  TEXT,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

  -- The last result of "Check" per user and agent: the CLI version it was made with, its steps
  -- (JSON) for the page's details, the level of internet it was made at, and the way of running the
  -- CLI it was made with (separation_rev). A check that is going is kept in memory (checks.ts).
  CREATE TABLE agent_checks (
    user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    agent          TEXT NOT NULL,
    commands       TEXT NOT NULL,
    tools          TEXT NOT NULL,
    network        TEXT NOT NULL,
    version        TEXT,
    checked_at     TEXT NOT NULL,
    steps          TEXT NOT NULL,
    internet       TEXT,
    separation_rev INTEGER,
    PRIMARY KEY (user_id, agent)
  ) STRICT;

  -- The administrator's mark that a workspace runs with separate users (admin CLI separate-users).
  CREATE TABLE separate_users (
    user_id   TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    marked_at TEXT NOT NULL
  ) STRICT;

  -- The runner's last report of the file space and the database (and whether the workspace has its
  -- database, database_present), the jobs with their last runs, and a builder's requests to start
  -- one: what the request showed the user (the digest of the job's definition, and the definition),
  -- and why the workspace did not start a job (code). A job may ask the person one thing at its
  -- start: jobs.input is the answer the run was started with, job_requests.input the one a builder
  -- proposed; NULL for a job that asks nothing.
  CREATE TABLE workspace_usage (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    files       INTEGER NOT NULL,
    database    INTEGER NOT NULL,
    limit_bytes INTEGER NOT NULL,
    over        INTEGER NOT NULL,
    reported_at TEXT NOT NULL,
    database_present INTEGER NOT NULL DEFAULT 1
  ) STRICT;

  CREATE TABLE jobs (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget         TEXT NOT NULL,
    job            TEXT NOT NULL,
    state          TEXT NOT NULL,
    progress       REAL,
    note           TEXT,
    message        TEXT,
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    last_event_at  TEXT,
    stop_requested INTEGER NOT NULL DEFAULT 0,
    limit_ms       INTEGER NOT NULL,
    code           TEXT,
    message_said   TEXT
  , input TEXT) STRICT;
  CREATE INDEX jobs_by_user ON jobs (user_id, widget, job, started_at);
  CREATE INDEX jobs_running ON jobs (state) WHERE state = 'running';

  CREATE TABLE job_requests (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    run_id     TEXT NOT NULL,
    widget     TEXT NOT NULL,
    job        TEXT NOT NULL,
    state      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    digest     TEXT,
    definition TEXT
  , input TEXT) STRICT;
  CREATE INDEX job_requests_by_user ON job_requests (user_id, created_at);

  -- Files attached to a chat message. The hub keeps each file outside its database (uploads.ts)
  -- and here only its name, size and type, and which message named it.
  CREATE TABLE chat_uploads (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    type       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT
  ) STRICT;
  CREATE INDEX chat_uploads_by_user ON chat_uploads (user_id, created_at);

  -- The first visit of an account; connected_at is when a guided sign-in first ended well or its
  -- runner first reported an agent as signed in. An account without a row counts as done.
  CREATE TABLE onboarding (
    user_id          TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    state            TEXT NOT NULL,
    agent            TEXT,
    skipped          INTEGER NOT NULL DEFAULT 0,
    greeted          INTEGER NOT NULL DEFAULT 0,
    first_message_at TEXT,
    reminded_at      TEXT,
    warned_at        TEXT,
    created_at       TEXT NOT NULL,
    connected_at     TEXT
  ) STRICT;

  -- The jobs the hub gives the provisioner, and the provisioners with the hashes of their tokens and
  -- their last inventory. token_hash is the SHA-256 of the workspace token a job made, so that a
  -- create that fails for good revokes that token and no other; ready_at is when the account's
  -- runner first connected after the job.
  CREATE TABLE workspace_jobs (
    id TEXT PRIMARY KEY, handle TEXT NOT NULL,
    type TEXT NOT NULL,
    state TEXT NOT NULL,
    step TEXT, code TEXT, message TEXT, image TEXT, machine TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, held_until TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    token_hash TEXT, ready_at TEXT
  ) STRICT;
  CREATE UNIQUE INDEX workspace_jobs_open ON workspace_jobs (handle) WHERE state NOT IN ('done', 'failed');
  CREATE INDEX workspace_jobs_by_handle ON workspace_jobs (handle, created_at);

  CREATE TABLE provisioners (
    machine TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
    inventory TEXT, reported_at TEXT
  ) STRICT;

  -- The vectors of every account's published widgets, going with the account and the widget (embed.ts).
  CREATE TABLE widget_vectors (
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    part        INTEGER NOT NULL,
    text_hash   TEXT NOT NULL,
    model       TEXT NOT NULL,
    vector      BLOB NOT NULL,
    embedded_at TEXT NOT NULL,
    PRIMARY KEY (user_id, widget, part)
  ) STRICT;

  -- The confirmed address of an account, stored once it is proven: address is what is looked up,
  -- display what mails go to. A page account never has one.
  CREATE TABLE account_addresses (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    address     TEXT NOT NULL UNIQUE,
    display     TEXT NOT NULL,
    verified_at TEXT NOT NULL
  ) STRICT;

  -- The widget library. An entry belongs to the account that offered it and goes with it. Each
  -- offer is a version with the consent the person saw; only the newest version keeps its files.
  -- library_versions.project is the hub's copy of its owner's record of a project of packages the
  -- version goes with, at the offer (JSON: name, package, lock, lockSha256, hosts, purpose), NULL for
  -- a version without one.
  -- A prepared copy is what the runner uploaded from offers/<widget>/ of the latest commit.
  -- library_starters holds what an administrator hid and how often each starter was taken. The
  -- vectors of entries and starters are kept apart from the widgets'; an entry's are linked to it
  -- (entry_ref) and go with it. library_log counts offers and takes for the limits of an hour, and
  -- a withdrawal does not delete it.
  CREATE TABLE library_entries (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    version     INTEGER NOT NULL,
    created_at  TEXT NOT NULL,
    removed_at  TEXT,
    taken       INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, widget)
  ) STRICT;
  CREATE TABLE library_versions (
    entry_id      TEXT NOT NULL REFERENCES library_entries (id) ON DELETE CASCADE,
    version       INTEGER NOT NULL,
    title         TEXT NOT NULL,
    description   TEXT NOT NULL,
    files         TEXT NOT NULL,
    example       TEXT NOT NULL,
    contacts      TEXT NOT NULL,
    wants_secrets TEXT NOT NULL,
    has_script    INTEGER NOT NULL,
    size          INTEGER NOT NULL,
    shown         TEXT NOT NULL,
    consent       TEXT NOT NULL,
    offered_by    TEXT NOT NULL,
    offered_at    TEXT NOT NULL, project TEXT,
    PRIMARY KEY (entry_id, version)
  ) STRICT;
  CREATE INDEX library_versions_by_time ON library_versions (offered_at);
  CREATE TABLE library_prepared (
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    commit_sha  TEXT NOT NULL,
    files       TEXT NOT NULL,
    problems    TEXT NOT NULL,
    hash        TEXT NOT NULL,
    uploaded_at TEXT NOT NULL,
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  CREATE TABLE library_starters (
    name      TEXT PRIMARY KEY,
    hidden_at TEXT,
    taken     INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE library_vectors (
    entry_id    TEXT NOT NULL,
    lang        TEXT NOT NULL,
    text_hash   TEXT NOT NULL,
    model       TEXT NOT NULL,
    vector      BLOB NOT NULL,
    embedded_at TEXT NOT NULL,
    entry_ref   TEXT REFERENCES library_entries (id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, lang)
  ) STRICT;
  CREATE TABLE library_log (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind    TEXT NOT NULL,
    at      TEXT NOT NULL
  ) STRICT;
  CREATE INDEX library_log_by_user ON library_log (user_id, kind, at);

  -- The mails that wait to be sent (mail.ts), kept until each is sent, given up or dropped, with no
  -- more of it than is needed to send it. recipient is null for a turn (a login without a message);
  -- ref is what the log names the address by; queued_at is the mail's Date and the start of its
  -- tries, in milliseconds; delivering is 1 while the relay may have the message, its end sent and
  -- its answer not come.
  CREATE TABLE mail_waiting (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL,
    code       INTEGER NOT NULL,
    recipient  TEXT,
    ref        TEXT NOT NULL,
    subject    TEXT NOT NULL,
    body       TEXT NOT NULL,
    queued_at  INTEGER NOT NULL,
    tries      INTEGER NOT NULL,
    delivering INTEGER NOT NULL
  ) STRICT;

  -- Workspaces that sleep. One row per account whose workspace the hub has kept a state for:
  -- 'awake', 'falling_asleep', 'asleep' or 'waking', since when, why it last woke, the failure of
  -- its last wake ('start' or 'full') until the next one, the open 'start' or 'stop' job, since when
  -- the current wake waits, when the account's last page closed, the last wake for a viewer, the
  -- account's own choice, what the admin CLI asked (from its own process) with the hub's answer,
  -- when the administrators were mailed about a failed wake (until its runner connected again), and
  -- the last wake for a source's publish. And every wake, for the admin CLI's workspaces, kept a day.
  CREATE TABLE workspace_sleep (
    user_id         TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    state           TEXT NOT NULL,
    since           TEXT NOT NULL,
    woke_for        TEXT,
    woke_at         TEXT,
    failed          TEXT,
    job             TEXT,
    wake_started    TEXT,
    page_closed_at  TEXT,
    viewer_wake_at  TEXT,
    allowed         INTEGER NOT NULL DEFAULT 1,
    asked           TEXT,
    asked_at        TEXT,
    answer          TEXT,
    mailed_at       TEXT,
    publish_wake_at TEXT
  ) STRICT;
  CREATE TABLE workspace_wakes (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at      TEXT NOT NULL,
    reason  TEXT NOT NULL
  ) STRICT;
  CREATE INDEX workspace_wakes_by_user ON workspace_wakes (user_id, at);

  -- Sources that publish into an account from outside, going with the account. Of a token only its
  -- SHA-256 is kept. widgets and sites are the names it may publish (JSON lists); place whether
  -- what it publishes for the first time is put on the board; ends the last day it may publish
  -- (YYYY-MM-DD in the account's time zone) with ends_at, the moment after that day; created_by the
  -- person who made it (a manager, for a page account); the last_* columns what Settings shows of
  -- its last publish. Ending a source deletes its row. Two sources of one account never have the
  -- same name. publish_log counts the publishes for the limits (kind 'widget' for a widget and its
  -- data, 'site', and 'bytes' with the bytes as they arrived), kept a day, going with the account
  -- and not with a source.
  CREATE TABLE publish_sources (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    widgets      TEXT NOT NULL,
    sites        TEXT NOT NULL,
    place        INTEGER NOT NULL,
    ends         TEXT,
    ends_at      TEXT,
    created_at   TEXT NOT NULL,
    created_by   TEXT,
    last_at      TEXT,
    last_kind    TEXT,
    last_name    TEXT,
    last_version TEXT,
    last_outcome TEXT,
    last_commit  TEXT,
    last_message TEXT,
    UNIQUE (user_id, name)
  ) STRICT;
  CREATE TABLE publish_log (
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    kind      TEXT NOT NULL,
    at        TEXT NOT NULL,
    bytes     INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX publish_log_by_source ON publish_log (source_id, kind, at);
  CREATE INDEX publish_log_by_user ON publish_log (user_id, kind, at);

  -- Channels. channel_links is what an account switched on, one row per account and channel: for
  -- Telegram the chat's number (chat_id, the one thing the hub keeps of Telegram; unique, so that
  -- one chat belongs to one account), for mail nothing (it goes to the account's confirmed
  -- address); assistant whether bin/board tell goes there. channel_pairings holds an account's one
  -- open code as a keyed hash, never the code. channel_days counts the messages out per account and
  -- channel on the account's day. telegram_offset is the next update the hub asks Telegram for;
  -- telegram_inbox what a paired chat wrote, from the moment the offset passed it until it is a
  -- message of the chat (so a restart neither loses nor repeats one); telegram_outbox what waits to
  -- be sent, sending set while Telegram may have it (a hub that ended then does not send it again),
  -- notify whether the board is told when it could not be sent, file the given file a row sends (a
  -- message's text and each of its files are rows of their own, so that a file refused or tried
  -- again never sends the text twice, and each counts toward the day), follows the row of the text
  -- a file belongs to, which goes first (a file waits while it is in the outbox, and goes with it
  -- when it is not sent).
  CREATE TABLE channel_links (
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel   TEXT NOT NULL CHECK (channel IN ('telegram', 'mail')),
    chat_id   TEXT,
    assistant INTEGER NOT NULL DEFAULT 0,
    since     TEXT NOT NULL,
    PRIMARY KEY (user_id, channel)
  ) STRICT;
  CREATE UNIQUE INDEX channel_links_by_chat ON channel_links (channel, chat_id) WHERE chat_id IS NOT NULL;
  CREATE TABLE channel_pairings (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    code_hash  BLOB NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE channel_days (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    day     TEXT NOT NULL,
    sent    INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel)
  ) STRICT;
  CREATE TABLE telegram_offset (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    next INTEGER NOT NULL
  ) STRICT;
  INSERT INTO telegram_offset (id, next) VALUES (1, 0);
  CREATE TABLE telegram_inbox (
    update_id   INTEGER PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chat_id     TEXT NOT NULL,
    message     TEXT NOT NULL,
    received_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE telegram_outbox (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chat_id   TEXT NOT NULL,
    body      TEXT NOT NULL,
    queued_at INTEGER NOT NULL,
    tries     INTEGER NOT NULL DEFAULT 0,
    due_at    INTEGER NOT NULL,
    sending   INTEGER NOT NULL DEFAULT 0,
    notify    INTEGER NOT NULL DEFAULT 1,
    file      TEXT,
    follows   INTEGER
  ) STRICT;

  -- Open sign-ups: every open sign-up's code request of the last day, by when, the HMAC of the client
  -- address and the HMAC of the address (never either in clear), for the limits on open sign-up
  -- codes, so that they hold across a restart and across the hub's processes. managed_requests: a
  -- person's request for a managed workspace, until its workspace is ready or the request ends.
  CREATE TABLE open_signups (
    at      TEXT NOT NULL,
    client  TEXT NOT NULL,
    address TEXT NOT NULL
  ) STRICT;
  CREATE INDEX open_signups_by_time ON open_signups (at);
  CREATE TABLE managed_requests (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    requested_at TEXT NOT NULL,
    ends_at      TEXT NOT NULL
  ) STRICT;

  -- A tile that knows its people. people_switches is the owner's switch per tile, kept with its
  -- share: author is whose page it was switched on for ('' for the owner's own builder,
  -- entry:<id> or starter:<id> for a copy taken from the gallery, source:<source id> for a widget a
  -- source publishes, unknown:… where the hub has no record of what the page says), so that a page
  -- of someone else's under the same name never inherits it. people_answers is each person's answer
  -- whether the tile may know them, with tile_id, the id by which the tile knows a person who said
  -- yes (random, never the handle; gone with a no, new with a later yes); people_marks each person's
  -- mark, which the hub vouches for, under a key the tile chose, its value as JSON. Both go with the
  -- switch (switched off, unshared, its page changed hands) and with the person's account.
  -- widget_origins is the hub's own record of where a widget's page came from: the last take of a
  -- gallery entry or starter into that name, or the last publish of a source (by its id, never its
  -- name), with the name the step shows for its author and, for a take of an entry, the account
  -- whose entry it was (author_id; NULL for a starter, an idea of a gallery and a source).
  CREATE TABLE people_switches (
    owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    author      TEXT NOT NULL,
    switched_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

  CREATE TABLE people_answers (
    owner_id  TEXT NOT NULL,
    widget    TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    answer    TEXT NOT NULL CHECK (answer IN ('yes', 'no')),
    at        TEXT NOT NULL,
    tile_id   TEXT,
    PRIMARY KEY (owner_id, widget, person_id),
    UNIQUE (owner_id, widget, tile_id),
    FOREIGN KEY (owner_id, widget) REFERENCES people_switches (owner_id, widget) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX people_answers_by_person ON people_answers (person_id);

  CREATE TABLE people_marks (
    owner_id  TEXT NOT NULL,
    widget    TEXT NOT NULL,
    key       TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    value     TEXT NOT NULL,
    at        TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget, key, person_id),
    FOREIGN KEY (owner_id, widget) REFERENCES people_switches (owner_id, widget) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX people_marks_by_person ON people_marks (person_id);

  CREATE TABLE widget_origins (
    owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('entry', 'starter', 'source')),
    ref         TEXT NOT NULL,
    author_name TEXT,
    at          TEXT NOT NULL, author_id TEXT,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;
  CREATE INDEX widget_origins_by_author ON widget_origins (author_id);

  -- Passkeys. passkeys: one row per credential, of a person (a page account has none: the routes add
  -- only to the person who signed in). credential_id is the browser's base64url and unique on the
  -- server; public_key the COSE key as the authenticator gave it; algorithm its COSE number; counter
  -- the authenticator's last signature counter; rp_id and origin the address it was made for; name
  -- the person's; device_type singleDevice or multiDevice; backed_up the authenticator's last word on
  -- it. They go with the account (ON DELETE CASCADE), and a password reset deletes them.
  -- passkey_users: the random user handle of an account (32 bytes, base64url). passkey_server:
  -- rp_id, the address the hub last started under with passkeys on.
  CREATE TABLE passkeys (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL UNIQUE,
    public_key    BLOB NOT NULL,
    algorithm     INTEGER NOT NULL,
    counter       INTEGER NOT NULL DEFAULT 0,
    rp_id         TEXT NOT NULL,
    origin        TEXT NOT NULL,
    name          TEXT NOT NULL,
    transports    TEXT NOT NULL DEFAULT '[]',
    device_type   TEXT NOT NULL,
    backed_up     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    last_used_at  TEXT
  ) STRICT;
  CREATE INDEX passkeys_by_user ON passkeys (user_id);
  CREATE TABLE passkey_users (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    user_handle TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE passkey_server (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  -- Files and pictures given from a workspace to its person. given_files is one row per file: a
  -- file of the chat (kind 'chat', kept until expires_at, then its bytes go and expired says so,
  -- for the chat's line) or a picture of a widget (kind 'widget', under its pic_key, one per key).
  -- picture is 1 for a picture the hub encoded anew, with the type, width, height and frames the
  -- decoding gave; everything else is a download. Going with its account. given_log counts what an
  -- account gave as it arrived, a day long. telegram_outbox.file is the given file a row sends.
  CREATE TABLE given_files (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('chat', 'widget')),
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    picture    INTEGER NOT NULL,
    type       TEXT NOT NULL,
    width      INTEGER,
    height     INTEGER,
    frames     INTEGER,
    widget     TEXT,
    pic_key    TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    expired    INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX given_files_by_user ON given_files (user_id, kind);
  CREATE UNIQUE INDEX given_files_by_key ON given_files (user_id, widget, pic_key) WHERE kind = 'widget';
  CREATE TABLE given_log (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at      INTEGER NOT NULL,
    bytes   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX given_log_by_user ON given_log (user_id, at);

  -- The tables an assistant's run may write. Per table what the person allowed (privileges on the
  -- table of identity table_oid with the columns of table_shape, and what was shown then,
  -- allowed_facts), what the builder asks (wants on wants_oid, with what the workspace said of that
  -- table, wants_facts, and what had been allowed before when the table changed since,
  -- previous_facts), and what the workspace last reported holds for the current list (held, with a
  -- reason when not). Per account the list's version and the last one the workspace confirmed.
  CREATE TABLE assistant_db_grants (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    table_name   TEXT NOT NULL,
    table_oid    INTEGER,
    privileges   TEXT NOT NULL DEFAULT '[]',
    wants        TEXT,
    wants_oid    INTEGER,
    wants_facts  TEXT,
    table_shape  TEXT,
    allowed_facts TEXT,
    previous_facts TEXT,
    requested_at TEXT,
    decided_at   TEXT,
    held         INTEGER,
    held_reason  TEXT,
    held_detail  TEXT,
    PRIMARY KEY (user_id, table_name)
  ) STRICT;
  CREATE TABLE assistant_db_versions (
    user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    confirmed    INTEGER NOT NULL DEFAULT -1,
    confirmed_at TEXT
  ) STRICT;

  -- Projects: a repository at a commit, or packages from PyPI named by a lock (source), each with its
  -- own columns and none of the other's. workspace_projects is the record of what the person agreed
  -- to (the runner follows it and nothing else): a repository's url, commit_id, the one secret that
  -- may read it and for which host (fetch_secret, fetch_host), licence and committed_at; packages'
  -- package (the main one, as the lock names it), lock (its text) and lock_sha256; the hosts and the
  -- purpose; with the runner's last word on its state (state_commit, a repository's checkout;
  -- state_lock, the lock a project of packages has its environment built from). offered_by and
  -- offered_by_id are the display name and the account of who offered the tile whose take made the
  -- project, NULL for every other. project_requests are what a runner asked, with what it fetched
  -- and checked (body, as the page shows it, with a lock's text; body.take.user is the account that
  -- offered the take that asked for it), and the person's answer: a repository's commit_id and
  -- from_commit, packages' lock_sha256 and from_lock_sha256. Both go with their account.
  CREATE TABLE workspace_projects (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    source        TEXT NOT NULL CHECK (source IN ('repository', 'packages')),
    url           TEXT,
    commit_id     TEXT,
    fetch_secret  TEXT,
    fetch_host    TEXT,
    licence       TEXT,
    committed_at  TEXT,
    package       TEXT,
    lock          TEXT,
    lock_sha256   TEXT,
    hosts         TEXT NOT NULL,
    purpose       TEXT NOT NULL,
    agreed_at     INTEGER NOT NULL,
    state         TEXT NOT NULL DEFAULT 'missing',
    state_commit  TEXT,
    state_lock    TEXT,
    state_env     TEXT,
    state_message TEXT,
    state_at      INTEGER, offered_by TEXT, offered_by_id TEXT,
    PRIMARY KEY (user_id, name),
    CHECK (CASE source
      WHEN 'repository' THEN url IS NOT NULL AND commit_id IS NOT NULL AND package IS NULL AND lock IS NULL AND lock_sha256 IS NULL AND state_lock IS NULL
      ELSE package IS NOT NULL AND lock IS NOT NULL AND lock_sha256 IS NOT NULL AND url IS NULL AND commit_id IS NULL AND fetch_secret IS NULL
        AND fetch_host IS NULL AND licence IS NULL AND committed_at IS NULL AND state_commit IS NULL END)
  ) STRICT;
  CREATE TABLE project_requests (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind             TEXT NOT NULL CHECK (kind IN ('add', 'update')),
    name             TEXT NOT NULL,
    source           TEXT NOT NULL CHECK (source IN ('repository', 'packages')),
    commit_id        TEXT,
    from_commit      TEXT,
    lock_sha256      TEXT,
    from_lock_sha256 TEXT,
    body             TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('pending', 'applying', 'applied', 'declined', 'failed', 'expired')),
    message          TEXT,
    requested_at     INTEGER NOT NULL,
    answered_at      INTEGER,
    CHECK (CASE source
      WHEN 'repository' THEN commit_id IS NOT NULL AND lock_sha256 IS NULL AND from_lock_sha256 IS NULL
      ELSE lock_sha256 IS NOT NULL AND commit_id IS NULL AND from_commit IS NULL END)
  ) STRICT;
  CREATE INDEX project_requests_user ON project_requests (user_id, status, requested_at);

  -- Ideas shared through galleries. gallery_ideas holds every idea the hub lists of a gallery it
  -- follows, from its build's copy (build) and from a fetch (fetch), each judged, with its files.
  -- gallery_refusals holds what it did not take, apart, with the faults (an idea that failed, a
  -- newer version that failed beside a listed one, a version lower than the one listed, one not
  -- judged in its time). gallery_marks is what an administrator hid (an idea, or with the name '' a
  -- whole gallery) and how often an idea was taken; it outlives fetches and builds. gallery_sources
  -- is each followed gallery's address and last round: when it was asked, when it last answered,
  -- why not, and when an administrator asked for a round. gallery_contributions records a person's
  -- consent to make their entry an idea of the product's gallery, as an offer's consent is
  -- recorded, and goes with the account. gallery_ideas.project is the project an idea names, NULL
  -- for none.
  -- Proposing a tile to the gallery through the hub's account at its host. gallery_proposals holds
  -- each proposal: the files exactly as the person saw them (files, their hash), whose entry and
  -- which version, the handle named with it, the consent's version, and where it stands; sent ones
  -- also its branch, its pull request and when the gallery last answered for it (checked_at,
  -- check_failed_at; asked_at bounds the asking to once a minute); project is the project its tile
  -- names, as it stood against the gallery, with its files (JSON), NULL for none. A sent one outlives
  -- its account with user_id, entry_id, made_by and files emptied. gallery_account is the one row of
  -- what the host last said of the account: the login its token belongs to, or why it does not work.
  -- A gallery's projects of packages, in projects/<name>/ beside the tiles that name them:
  -- gallery_projects holds every project the hub lists of a gallery it follows, by source, judged,
  -- with its project.json (card), its lock's text and sha256 and its main package as the lock names
  -- it; gallery_project_refusals what it did not take, with the faults; gallery_project_marks what
  -- an administrator hid.
  CREATE TABLE gallery_ideas (
    gallery       TEXT NOT NULL,
    name          TEXT NOT NULL,
    source        TEXT NOT NULL CHECK (source IN ('build', 'fetch')),
    version       INTEGER NOT NULL,
    digest        TEXT NOT NULL,
    judged_by     INTEGER NOT NULL,
    entry         TEXT NOT NULL,
    card          TEXT NOT NULL,
    files         TEXT NOT NULL,
    has_script    INTEGER NOT NULL,
    contacts      TEXT NOT NULL,
    wants_secrets TEXT NOT NULL,
    size          INTEGER NOT NULL,
    bytes         INTEGER NOT NULL,
    judged_at     TEXT NOT NULL, project TEXT,
    PRIMARY KEY (gallery, name, source)
  ) STRICT;
  CREATE TABLE gallery_refusals (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    source    TEXT NOT NULL CHECK (source IN ('build', 'fetch')),
    version   INTEGER NOT NULL,
    digest    TEXT NOT NULL,
    judged_by INTEGER NOT NULL,
    title     TEXT NOT NULL,
    problems  TEXT NOT NULL,
    judged_at TEXT NOT NULL,
    PRIMARY KEY (gallery, name, source)
  ) STRICT;
  CREATE TABLE gallery_marks (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    hidden_at TEXT,
    taken     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (gallery, name)
  ) STRICT;
  CREATE TABLE gallery_sources (
    gallery      TEXT PRIMARY KEY,
    url          TEXT NOT NULL,
    asked_at     TEXT,
    answered_at  TEXT,
    failed_at    TEXT,
    failure      TEXT,
    requested_at TEXT
  ) STRICT;
  CREATE TABLE gallery_contributions (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    entry_id      TEXT NOT NULL,
    entry_version INTEGER NOT NULL,
    name          TEXT NOT NULL,
    idea_version  INTEGER NOT NULL,
    consent       TEXT NOT NULL,
    made_by       TEXT NOT NULL,
    made_at       TEXT NOT NULL,
    hash          TEXT NOT NULL
  ) STRICT;
  CREATE INDEX gallery_contributions_by_user ON gallery_contributions (user_id, made_at);
  CREATE TABLE gallery_proposals (
    id              TEXT PRIMARY KEY,
    user_id         TEXT,
    handle          TEXT NOT NULL,
    entry_id        TEXT,
    entry_version   INTEGER NOT NULL,
    name            TEXT NOT NULL,
    idea_version    INTEGER NOT NULL,
    title           TEXT NOT NULL,
    files           TEXT NOT NULL,
    hash            TEXT NOT NULL,
    consent         TEXT NOT NULL,
    made_by         TEXT NOT NULL,
    made_at         TEXT NOT NULL,
    state           TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'sent', 'merged', 'closed', 'declined', 'refused')),
    sending_at      TEXT,
    reason          TEXT,
    problems        TEXT,
    failure         TEXT,
    replaces        INTEGER,
    branch          TEXT,
    pull            INTEGER,
    sent_at         TEXT,
    ended_at        TEXT,
    asked_at        TEXT,
    checked_at      TEXT,
    check_failed_at TEXT
  , project TEXT) STRICT;
  CREATE INDEX gallery_proposals_by_user ON gallery_proposals (user_id, made_at);
  CREATE INDEX gallery_proposals_by_entry ON gallery_proposals (entry_id);
  CREATE INDEX gallery_proposals_by_state ON gallery_proposals (state);
  CREATE TABLE gallery_account (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    login      TEXT,
    asked_at   TEXT,
    checked_at TEXT,
    failure    TEXT
  ) STRICT;
  CREATE TABLE gallery_projects (
    gallery     TEXT NOT NULL,
    name        TEXT NOT NULL,
    source      TEXT NOT NULL CHECK (source IN ('build', 'fetch')),
    version     INTEGER NOT NULL,
    digest      TEXT NOT NULL,
    judged_by   INTEGER NOT NULL,
    entry       TEXT NOT NULL,
    card        TEXT NOT NULL,
    package     TEXT NOT NULL,
    lock        TEXT NOT NULL,
    lock_sha256 TEXT NOT NULL,
    project_json TEXT NOT NULL,
    bytes       INTEGER NOT NULL,
    judged_at   TEXT NOT NULL,
    PRIMARY KEY (gallery, name, source)
  ) STRICT;
  CREATE TABLE gallery_project_refusals (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    source    TEXT NOT NULL CHECK (source IN ('build', 'fetch')),
    version   INTEGER NOT NULL,
    digest    TEXT NOT NULL,
    judged_by INTEGER NOT NULL,
    problems  TEXT NOT NULL,
    judged_at TEXT NOT NULL,
    PRIMARY KEY (gallery, name, source)
  ) STRICT;
  CREATE TABLE gallery_project_marks (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (gallery, name)
  ) STRICT;

  -- Deleting an account. retired_handles holds each deleted account's handle as an HMAC (key from
  -- {DATA_DIR}/secret) with the day it was retired, for 12 months. account_deletions is the mark
  -- that an account is being deleted and the record of what is done: one row for each account that
  -- is being deleted, from the step that marks it to the end of the deletion's steps and the mail
  -- that tells the person; it has no foreign key, as it outlives the account's own row by that much.
  -- mail_to and language are what that mail needs once the address is gone; job is the remove
  -- queued, or none (nothing to remove) or no_provisioner; days is how many days that mail promises
  -- for the workspace's removal; lease_owner and lease_until are the one process that carries out a
  -- mark at a time. workspace_removals is the administrators' entry for a workspace the server made
  -- that waits for them, until an administrator says it is removed; the one place a deleted handle
  -- stays readable. page_accounts_made counts the page accounts a person made in the last 24 hours.
  -- A page account's owner is read from page_managers.added_at alone.
  CREATE TABLE retired_handles (hash TEXT PRIMARY KEY, retired_at TEXT NOT NULL) STRICT;
  CREATE TABLE account_deletions (
    user_id     TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('person', 'page')),
    workspace   TEXT NOT NULL CHECK (workspace IN ('hub', 'byo', 'provisioned')),
    by_whom     TEXT NOT NULL CHECK (by_whom IN ('person', 'admin')),
    started_at  TEXT NOT NULL,
    step        TEXT NOT NULL,
    step_at     TEXT NOT NULL,
    mail_to     TEXT,
    language    TEXT,
    job         TEXT,
    days        INTEGER,
    lease_owner TEXT,
    lease_until INTEGER
  ) STRICT;
  CREATE TABLE workspace_removals (
    handle     TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL,
    since      TEXT NOT NULL,
    until      TEXT NOT NULL,
    reason     TEXT NOT NULL
  ) STRICT;
  CREATE TABLE page_accounts_made (
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    made_at   TEXT NOT NULL
  ) STRICT;
  CREATE INDEX page_accounts_made_by_person ON page_accounts_made (person_id, made_at);

${TILE_LIBRARY_TABLES}`;

/** An invitation's id: `iv_` and 12 url-safe characters. */
function newInvitationId(): string {
  return `iv_${randomBytes(9).toString('base64url')}`;
}

const INVITATION_ID_PATTERN = /^iv_[A-Za-z0-9_-]{12}$/;

/**
 * MIGRATIONS[i] takes the schema from version LOWEST_SCHEMA_VERSION + i to the next. None is ever
 * empty: a database that once ran an empty one as its number never runs the real one of that number
 * (a test holds it).
 */
export const MIGRATIONS: readonly string[] = [
  // 48: tile chats. A tile chat is a conversation of the assistant's mode for one tile (or a main
  // tile and its topic), `assistant:<widget>` in chat_messages, chat_runs and chat_sessions; its row
  // here holds its title, a fresh id per opening, the agent session that was told which tile it is
  // about (introduced_session), and, when the server's bot has topics on, the topic of the paired
  // Telegram chat it has (topic_after: no try to make one before then). telegram_topic_ends: topics
  // that wait to be marked as removed (renamed to `name`), or, without a name, deleted because they
  // were made for a tile chat that was gone by then and hold nothing. telegram_outbox: the
  // tile chat a row belongs to (its topic is looked up when it is sent) or the topic a reply goes
  // to. telegram_offset.topics: whether the bot said it has topics on, the last time it was asked.
  `
  CREATE TABLE tile_chats (
    user_id            TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget             TEXT NOT NULL,
    id                 TEXT NOT NULL UNIQUE,
    title              TEXT NOT NULL,
    created_at         TEXT NOT NULL,
    telegram_thread_id INTEGER,
    topic_after        INTEGER NOT NULL DEFAULT 0,
    introduced_session TEXT,
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  CREATE UNIQUE INDEX tile_chats_by_thread ON tile_chats (user_id, telegram_thread_id) WHERE telegram_thread_id IS NOT NULL;
  CREATE TABLE telegram_topic_ends (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chat_id   TEXT NOT NULL,
    thread_id INTEGER NOT NULL,
    name      TEXT,
    queued_at INTEGER NOT NULL,
    due_at    INTEGER NOT NULL
  ) STRICT;
  ALTER TABLE telegram_outbox ADD COLUMN tile TEXT;
  ALTER TABLE telegram_outbox ADD COLUMN thread_id INTEGER;
  ALTER TABLE telegram_offset ADD COLUMN topics INTEGER NOT NULL DEFAULT 0;
  `,
  // 49: Grok Build takes the place of Cursor (agent id `cursor`), which leaves every table. An
  // account whose chat Cursor answered has no agent chosen afterwards and finds one notice in its
  // assistant's conversation (chat.agent_gone, with the hub's English text beside its code, as every
  // notice); its models and thinking levels, the runner's report, the stay-signed-in and pause
  // settings, the check results and the first visit's choice lose Cursor's entry; a run of Cursor's
  // that waits or runs ends as failed (chat.agent_not_offered). Finished runs keep their history.
  `
  INSERT INTO chat_messages (id, user_id, conversation, role, text, at, notice, said)
    SELECT 'msg_' || lower(hex(randomblob(12))), user_id, 'assistant', 'notice',
      'Grok Build takes the place of Cursor here: sign in to it in Settings, Agent sign-in, to choose it.',
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'agent',
      json_object('text', json_object('code', 'chat.agent_gone', 'values', json_object('agent', 'Cursor', 'next', 'Grok Build')))
    FROM agent_state WHERE active = 'cursor';
  UPDATE agent_state SET active = NULL, chosen_by = NULL WHERE active = 'cursor';
  UPDATE agent_state SET models = json_remove(models, '$.cursor') WHERE json_valid(models) AND json_type(models, '$.cursor') IS NOT NULL;
  UPDATE agent_state SET report = json_remove(report, '$.cursor') WHERE json_valid(report) AND json_type(report, '$.cursor') IS NOT NULL;
  DELETE FROM agent_access WHERE agent = 'cursor';
  DELETE FROM agent_checks WHERE agent = 'cursor';
  UPDATE onboarding SET agent = NULL WHERE agent = 'cursor';
  UPDATE chat_runs SET status = 'failed', ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), error_kind = 'unavailable',
      error_message = 'Cursor is not offered here, so this run did not finish. Choose another agent and send your message again.',
      error_said = json_object('code', 'chat.agent_not_offered', 'values', json_object('agent', 'Cursor'))
    WHERE agent = 'cursor' AND status IN ('queued', 'running');
  `,
  // 50: connectors (connectors.ts). A connector is a box of the person's own that runs the refresh
  // scripts of the tiles whose widget.json names it; its token is kept as a hash (NULL once a new
  // password ended it). tile_runs: what the workspace last sent of such a tile's files, by digest.
  // tile_run_approvals: the person's latest yes per tile, to which files and with which address for
  // each place the tile declares (a JSON object). connector_secret_reports: the names and times of
  // the connector's secrets, never a value.
  `
  CREATE TABLE connectors (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    hash          TEXT UNIQUE,
    created_at    TEXT NOT NULL,
    first_used_at TEXT,
    last_seen_at  TEXT,
    UNIQUE (user_id, name)
  ) STRICT;
  CREATE TABLE tile_runs (
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    connector   TEXT NOT NULL,
    digest      TEXT NOT NULL,
    commit_sha  TEXT,
    bytes       INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL,
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  CREATE TABLE tile_run_approvals (
    connector_id TEXT NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    widget       TEXT NOT NULL,
    digest       TEXT NOT NULL,
    reaches      TEXT NOT NULL,
    approved_at  TEXT NOT NULL,
    approved_by  TEXT NOT NULL,
    PRIMARY KEY (connector_id, widget)
  ) STRICT;
  CREATE TABLE connector_secret_reports (
    connector_id TEXT PRIMARY KEY REFERENCES connectors (id) ON DELETE CASCADE,
    names        TEXT NOT NULL,
    reported_at  TEXT NOT NULL
  ) STRICT;
  `,
];

/** The schema version this code works with. */
export const SCHEMA_VERSION = LOWEST_SCHEMA_VERSION + MIGRATIONS.length;

export function hubDbPath(dataDir: string): string {
  return path.join(dataDir, 'hub.sqlite');
}

export function openHubDb(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(hubDbPath(dataDir));
  // secure_delete: what is deleted is overwritten in its page, such as a mail that waited.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = FAST;');
  migrate(db);
  return db;
}

function schemaVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/**
 * Brings the database to SCHEMA_VERSION. A database without tables at version 0 is new: SCHEMA
 * makes it at LOWEST_SCHEMA_VERSION. Each step runs once, in an IMMEDIATE transaction that also sets
 * the new version, so a step either happens completely or not at all, and a second process (the
 * admin CLI) that opens the file at the same moment waits and then finds it done. Running it again
 * on a migrated database does nothing. A database from newer code, and one older than
 * LOWEST_SCHEMA_VERSION, are refused, and nothing in them is changed. `steps` is MIGRATIONS but in
 * the tests of the mechanism, which give made-up steps.
 */
export function migrate(db: DatabaseSync, steps: readonly string[] = MIGRATIONS): void {
  const target = LOWEST_SCHEMA_VERSION + steps.length;
  const found = schemaVersion(db);
  if (found > target) {
    throw new Error(`hub.sqlite has schema version ${found}, newer than this hub (${target}); update the hub`);
  }
  if (found === target) return;
  transaction(db, () => {
    let version = schemaVersion(db);
    if (version === 0 && !hasTables(db)) {
      db.exec(SCHEMA);
      version = LOWEST_SCHEMA_VERSION;
      db.exec(`PRAGMA user_version = ${version}`);
    }
    if (version < LOWEST_SCHEMA_VERSION) {
      throw new Error(`hub.sqlite has schema version ${version}, older than this hub reads (${LOWEST_SCHEMA_VERSION} and later); nothing in it was changed. No version of Tilee reads it: move it out of the data folder, and the hub starts with a new one`);
    }
    for (; version < target; version++) {
      db.exec(steps[version - LOWEST_SCHEMA_VERSION]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }
  });
}

function hasTables(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1").get() !== undefined;
}

/** Runs `fn` in an IMMEDIATE transaction, so a second process cannot interleave. */
/**
 * What `fn` deletes is overwritten with
 * zeros, also where a whole page is freed (the connection's `secure_delete` is FAST otherwise, which
 * leaves freed pages as they were). For the deletion's own writes; the setting is the connection's,
 * and `fn` runs synchronously, so nothing else of the hub writes meanwhile.
 */
export function secureDelete<T>(db: DatabaseSync, fn: () => T): T {
  const before = (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete;
  db.exec('PRAGMA secure_delete = ON');
  try {
    return fn();
  } finally {
    db.exec(`PRAGMA secure_delete = ${before === 1 ? 'ON' : before === 2 ? 'FAST' : 'OFF'}`);
  }
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** A person signs in; a page account stands for a thing and never signs in. */
export type AccountKind = 'person' | 'page';

/**
 * What one change of an account's workspace mode did: `toHub` when the
 * board came (back) to the hub, with whether a workspace had taken the hub's board over before
 * (`handedOver`; false when the hand-over still waited, so that the board and its history are the
 * hub's as they were). The caller then awaits `boardCameToHub` (hub-board.ts).
 */
/** A hand-over's id in `users.board_handover`. */
const HANDOVER_ID = /^[0-9a-f]{40}$/;
/** The other two values of the column: the board came back and is still to be brought back. */
const BACK_TAKEN = 'back';
const BACK_WAITED = 'back-waited';

export interface WorkspaceMove {
  from: UserWorkspaceMode;
  to: UserWorkspaceMode;
  toHub: { handedOver: boolean } | null;
}

export interface UserRecord {
  id: string;
  name: string;
  createdAt: string;
  kind: AccountKind;
  workspaceMode: UserWorkspaceMode;
}

/** A session, and the page account it acts for, if any. */
interface SessionRecord {
  user: UserRecord;
  /** The page account this session acts for, while its user still manages it. */
  actingAs: UserRecord | null;
  renewed: boolean;
}

type PageAccountResult =
  | { ok: true; account: UserRecord }
  | { ok: false; reason: HandleProblem | 'too_many' | 'not_a_person' | 'accounts_full' }
  | { ok: false; reason: 'too_many_today'; retryAt: string };

/**
 * How many page accounts a person makes in 24 hours from the page, so that nobody retires handles in
 * a loop of making page accounts and deleting them. The admin CLI's are not counted.
 */
export const PAGE_ACCOUNTS_PER_DAY = 5;

/**
 * The refusal `not_owner` (403) of a manager who is not the page account's owner and removes another
 * manager or deletes it.
 */
export const NOT_OWNER_MESSAGE = 'only the owner of this page account, its longest-standing manager, can remove other managers or delete it';

/** A row of adminAccounts' query. */
interface AdminAccountRow {
  id: string;
  name: string;
  created_at: string;
  kind: string;
  workspace_mode: string;
  suspended_at: string | null;
  address: string | null;
  verified_at: string | null;
  invited: number | null;
  made_by: string | null;
  onboarded: number;
  managers: string | null;
  runner_seen: string | null;
  sleep: string | null;
  person_seen: string | null;
  page_seen: string | null;
  deleting: number;
}

interface UserListing extends UserRecord {
  hasToken: boolean;
  lastSeen: string | null;
}

export type HandleProblem = 'invalid' | 'reserved' | 'taken';

type AcceptResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: 'invalid_invite' | 'handle_mismatch' | 'registration_closed' | 'no_places_left' | 'address_taken' | HandleProblem };

type OpenSignupResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: 'registration_closed' | 'accounts_full' | 'address_taken' | HandleProblem };

/**
 * What an open sign-up is held to: REGISTRATION, MAX_ACCOUNTS (and MAX_PEOPLE), and the proven
 * address. The account it makes is always a board on the hub (`hub`): no open sign-up queues a
 * workspace on the server.
 */
interface OpenSignupRules {
  registration: Registration;
  maxAccounts: number;
  /** MAX_PEOPLE; null or left out: no such limit. */
  maxPeople?: number | null;
  address: { lookup: string; display: string };
  /** The hash of the terms the person accepted, kept with the account; null or left out on a server without terms. */
  terms?: string | null;
}

/** `AccountStore.accountCounts()`: every account, and the persons among them. */
export interface AccountCounts {
  accounts: number;
  persons: number;
}

/** What a new person's account is held to: MAX_ACCOUNTS, and MAX_PEOPLE where it is set. */
export interface AccountLimits {
  maxAccounts: number;
  maxPeople: number | null;
}

/**
 * How many more persons the server takes now: the smaller of MAX_PEOPLE
 * less the persons (where it is set) and MAX_ACCOUNTS less every account, never below 0.
 */
export function peopleLeft(counts: AccountCounts, limits: AccountLimits): number {
  const byAccounts = limits.maxAccounts - counts.accounts;
  const byPeople = limits.maxPeople === null ? byAccounts : limits.maxPeople - counts.persons;
  return Math.max(0, Math.min(byAccounts, byPeople));
}

/** The limit a new person's account meets now, MAX_ACCOUNTS before MAX_PEOPLE, or null while there is room. */
export function personLimitMet(counts: AccountCounts, limits: AccountLimits): 'MAX_ACCOUNTS' | 'MAX_PEOPLE' | null {
  if (counts.accounts >= limits.maxAccounts) return 'MAX_ACCOUNTS';
  if (limits.maxPeople !== null && counts.persons >= limits.maxPeople) return 'MAX_PEOPLE';
  return null;
}

/** An account's confirmed address. */
interface StoredAddress {
  /** Lower case, domain in ASCII: what is looked up. */
  lookup: string;
  /** As typed, domain in lower case: what mails go to. */
  display: string;
  verifiedAt: string;
}

/**
 * What accepting an invitation is held to. The hub passes all three;
 * left out, there is no limit of places, registration is open, and no onboarding record is made (the
 * tests' accounts, made without these checks).
 */
interface AcceptRules {
  /** MAX_WORKSPACES. */
  total?: number;
  registration?: Registration;
  /** Make the account's onboarding record with it. */
  onboarding?: boolean;
  /**
   * With PROVISIONER_SOCKET set: queues the `create` job of the new account, in
   * the transaction that makes it (provisioning.ts, insertCreateJob).
   */
  queue?: (db: DatabaseSync, handle: string, now: string) => void;
  /**
   * The proven address of the new account, stored with it as confirmed. Refused
   * with `address_taken` when an account has it already.
   */
  address?: { lookup: string; display: string };
  /**
   * What the account is. `provisioned` (the default) on a server that
   * makes workspaces; `hub` where WORKSPACE_MODE is byo: a board on the hub, which uses no place, has no
   * onboarding record and gets no create job, whatever `onboarding` and `queue` say.
   */
  workspaceMode?: 'hub' | 'provisioned';
  /** The hash of the terms the person accepted, kept with the account; null or left out on a server without terms. */
  terms?: string | null;
}

/** An invitation as stored, with the account it made. */
export interface InvitationRecord {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
  endedAt: string | null;
  madeBy: string | null;
  handle: string | null;
  /** The handle of the account it made, once used. */
  usedBy: string | null;
  /** That account, while it exists. */
  account: AccountUser | null;
}

type CreateInvitationResult =
  | { ok: true; code: string; invitation: InvitationRecord }
  | { ok: false; reason: 'no_places_left' | 'registration_closed' | HandleProblem };

interface InviteRow {
  id: string;
  handle: string | null;
  note: string | null;
  made_by: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  withdrawn_at: string | null;
  account_name: string | null;
}

const INVITE_COLUMNS = 'i.id, i.handle, i.note, i.made_by, i.created_at, i.expires_at, i.used_at, i.used_by, i.withdrawn_at, u.name AS account_name';

/** Whether an invite is open: not used, not withdrawn, not run out (`?` is now). */
const OPEN_INVITE = 'i.used_at IS NULL AND i.withdrawn_at IS NULL AND i.expires_at > ?';

interface UserRow {
  id: string;
  name: string;
  password: string;
  created_at: string;
  kind: string;
  workspace_mode: string;
}

interface DeletionRow {
  user_id: string;
  kind: string;
  workspace: string;
  by_whom: string;
  started_at: string;
  step: string;
  step_at: string;
  mail_to: string | null;
  language: string | null;
  job: string | null;
  days: number | null;
}

function deletionRecord(row: DeletionRow): DeletionRecord {
  return {
    user: row.user_id,
    kind: kindOf(row.kind),
    workspace: workspaceModeOf(row.workspace),
    by: row.by_whom === 'admin' ? 'admin' : 'person',
    startedAt: row.started_at,
    step: row.step,
    stepAt: row.step_at,
    mailTo: row.mail_to,
    language: isLanguage(row.language) ? row.language : null,
    job: row.job,
    days: row.days,
  };
}

const kindOf = (value: string): AccountKind => (value === 'page' ? 'page' : 'person');
const workspaceModeOf = (value: string): UserWorkspaceMode => (value === 'hub' || value === 'byo' ? value : 'provisioned');

/**
 * SQL that holds for the account `alias` (a row of `users`) while it is not suspended: neither by its
 * own mark nor, for a page account, by having no manager left who is not, so that a suspended person's
 * page accounts do not stay public.
 */
export function notSuspended(alias: string): string {
  // An account marked as being deleted is for everyone what a suspended
  // one is, and so is a manager that is being deleted for its page accounts.
  const going = (a: string) => `NOT EXISTS (SELECT 1 FROM account_deletions dd WHERE dd.user_id = ${a}.id)`;
  return `(${alias}.suspended_at IS NULL AND ${going(alias)} AND (${alias}.kind != 'page' OR EXISTS (SELECT 1 FROM page_managers sm JOIN users sp ON sp.id = sm.manager_id WHERE sm.account_id = ${alias}.id AND sp.suspended_at IS NULL AND ${going('sp')})))`;
}

/** A retired handle is kept this long, and no new account takes it meanwhile. */
export const RETIRED_KEEP_MS = 365 * 24 * 60 * 60 * 1000;

/** The key of the retired handles' HMAC, derived from the hub's secret ({DATA_DIR}/secret). */
export function retiredHandleKey(secret: Buffer): Buffer {
  return createHmac('sha256', secret).update('retired handles v1').digest();
}

/** A retired handle as `retired_handles` keeps it. */
function retiredHash(key: Buffer, handle: string): string {
  return createHmac('sha256', key).update(handle).digest('hex');
}

/** What an account is, at the moment it is marked as being deleted. */
export interface DeletionRecord {
  user: string;
  kind: AccountKind;
  /** The account's workspace mode then: `provisioned` is a workspace the server made. */
  workspace: UserWorkspaceMode;
  by: 'person' | 'admin';
  startedAt: string;
  /** The last step done (deletions.ts, DELETION_STEPS). */
  step: string;
  stepAt: string;
  /** For the mail that tells the person: the confirmed address, as mails go to it, and the language; null without one. */
  mailTo: string | null;
  language: Language | null;
  /**
   * The `remove` job queued for the workspace, once queued; `none` when there is
   * nothing to remove, `no_provisioner` when no provisioner can.
   */
  job: string | null;
  /** The days that mail promises until a workspace the server made is removed, once known. */
  days: number | null;
}

/** A workspace the server made that waits for the administrator to remove it. */
export interface WorkspaceRemoval {
  handle: string;
  deletedAt: string;
  since: string;
  /** The day the person's mail promised (7 days after the deletion where the administrator removes). */
  until: string;
  /** Why it waits: `no_provisioner`, or the code the `remove` ended with (`invalid_job` while removals are off). */
  reason: string;
}

/**
 * A page account with other managers that a person being deleted is taken off when the deletion
 * begins; `sources` are those the person made for it, which end.
 */
export interface TakenOff {
  account: string;
  sources: { id: string; name: string }[];
}

type DeletionRefusal = { ok: false; reason: 'not_found' | 'acting_as_page' | 'deleting' } | { ok: false; reason: 'last_manager'; pageAccounts: string[] };

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

export class AccountStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  /** The key of the retired handles' HMAC; null in tests that make no deletion. */
  readonly #retiredKey: Buffer | null;
  #unknownUserHash: Promise<string> | null = null;
  /** What removes a folder an account to be made would take over (set by the hub and the admin CLI). */
  #beforeMade: ((user: string) => void) | null = null;

  /**
   * `retiredKey` (retiredHandleKey of the hub's secret) is given by the hub and the admin CLI, so that a
   * retired handle is taken for every way an account is made.
   */
  constructor(db: DatabaseSync, now: () => number = Date.now, retiredKey: Buffer | null = null) {
    this.#db = db;
    this.#now = now;
    this.#retiredKey = retiredKey;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  /**
   * `fn` runs for every account about to be made, after every check said yes and before its row is
   * written, and removes what is in its folders.
   */
  beforeMade(fn: (user: string) => void): void {
    this.#beforeMade = fn;
  }

  /** A moment and its end `ttlMs` later, from one reading of the clock: the end is exactly `ttlMs` after it. */
  #isoSpan(ttlMs: number): [string, string] {
    const now = this.#now();
    return [new Date(now).toISOString(), new Date(now + ttlMs).toISOString()];
  }

  /**
   * A real hash of a random password, made once. Checking a password for an unknown handle against
   * it takes as long as for a real account, so the answer time does not reveal which handles exist.
   */
  unknownUserHash(): Promise<string> {
    this.#unknownUserHash ??= hashPassword(randomSecret());
    return this.#unknownUserHash;
  }

  // --- users -------------------------------------------------------------------------------

  /**
   * Why a handle cannot be used for a new account, or null when it can. The names that pass for the
   * server or its operator are reserved too, and the fixed handle of an open invitation counts as
   * taken, except for that invitation itself (`exceptInvite`, its code). `allowServerHandles`: the tests'
   * accounts, which may have those names.
   */
  handleProblem(handle: string, options: { exceptInvite?: string | null; allowServerHandles?: boolean; takeListed?: boolean } = {}): HandleProblem | null {
    if (!USER_ID_PATTERN.test(handle)) return 'invalid';
    // Paths of the shell, and short handles; an account that has one keeps it.
    if (handle === LOCAL_USER || isReservedHandle(handle)) return 'reserved';
    if (!options.allowServerHandles && isServerHandle(handle)) return 'reserved';
    if (this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(handle)) return 'taken';
    // A retired handle is taken for 12 months, and so is one whose deletion
    // is not done or whose workspace still waits for the administrator: a new account must
    // never meet what the old one left on the machine.
    if (this.handleRetired(handle)) return 'taken';
    if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(handle)) return 'taken';
    if (this.#db.prepare('SELECT 1 FROM workspace_removals WHERE handle = ?').get(handle)) return 'taken';
    // A workspace that a provisioner still reports on its machine keeps its handle taken, also after
    // the 12 months, so that no new account's `create` meets its volumes. But not for the
    // administrator's explicit word (the admin CLI's --take-listed: the workspace is this person's,
    // the hub's database older than it), nor for an invitation made for exactly this handle, which was
    // made with that word or before the workspace was reported.
    const except = options.exceptInvite ? hashSecret(options.exceptInvite) : '';
    const ownInvite = except !== '' && Boolean(this.#db.prepare(`SELECT 1 FROM invites i WHERE i.hash = ? AND i.handle = ? AND ${OPEN_INVITE}`).get(except, handle, this.#iso()));
    if (!options.takeListed && !ownInvite && this.inventoryNames(handle) !== null) return 'taken';
    const held = this.#db.prepare(`SELECT 1 FROM invites i WHERE i.handle = ? AND i.hash != ? AND ${OPEN_INVITE}`).get(handle, except, this.#iso());
    return held ? 'taken' : null;
  }

  /**
   * The user with its password hash, for signing in. A page account has no
   * password and can never sign in, so it is not found here.
   */
  userWithPassword(id: string): (UserRecord & { password: string }) | null {
    const user = this.#row(id);
    if (!user || user.kind !== 'person') return null;
    return { id: user.id, name: user.name, password: user.password, createdAt: user.created_at, kind: 'person', workspaceMode: workspaceModeOf(user.workspace_mode) };
  }

  #row(id: string): UserRow | null {
    if (!USER_ID_PATTERN.test(id)) return null;
    return (this.#db.prepare('SELECT id, name, password, created_at, kind, workspace_mode FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
  }

  user(id: string): UserRecord | null {
    const row = this.#row(id);
    return row ? { id: row.id, name: row.name, createdAt: row.created_at, kind: kindOf(row.kind), workspaceMode: workspaceModeOf(row.workspace_mode) } : null;
  }

  /** A person, never a page account: who may sign in, manage page accounts and be on lists. */
  person(id: string): UserRecord | null {
    const user = this.user(id);
    return user?.kind === 'person' ? user : null;
  }

  /**
   * The one count of accounts: how many exist on this server, persons and page accounts
   * (MAX_ACCOUNTS), and how many of them are persons (MAX_PEOPLE). Whatever leaves an account out of
   * the one leaves it out of the other: an account that is being deleted is in neither (its place is
   * free from the moment it is marked).
   */
  accountCounts(): AccountCounts {
    return this.#db
      .prepare(
        "SELECT COUNT(*) AS accounts, COUNT(CASE WHEN kind != 'page' THEN 1 END) AS persons FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)",
      )
      .get() as unknown as AccountCounts;
  }

  /** How many accounts exist on this server, persons and page accounts (MAX_ACCOUNTS). */
  accountCount(): number {
    return this.accountCounts().accounts;
  }

  /**
   * The one way an account's workspace mode changes: everything that moves an account between a
   * board on the hub, a workspace of its own and a managed one comes here, and nothing else writes
   * the mode. Leaving the hub marks the hub's board for the hand-over; coming (back) to the hub
   * clears the mark and reports whether a workspace had taken the board over, so that the caller
   * awaits `boardCameToHub`. Between a workspace of its own and a managed one the mark stays as it
   * is. Null for an account that does not exist.
   */
  moveWorkspace(id: string, to: UserWorkspaceMode): WorkspaceMove | null {
    return transaction(this.#db, () => this.#move(id, to));
  }

  /** `moveWorkspace` for tests and the admin CLI's setup: the same one way. */
  setWorkspaceMode(id: string, mode: UserWorkspaceMode): WorkspaceMove | null {
    return this.moveWorkspace(id, mode);
  }

  /** `moveWorkspace` inside the caller's transaction. */
  #move(id: string, to: UserWorkspaceMode): WorkspaceMove | null {
    const row = this.#db.prepare('SELECT workspace_mode, board_handover FROM users WHERE id = ?').get(id) as { workspace_mode: string; board_handover: string | null } | undefined;
    if (!row) return null;
    const from = workspaceModeOf(row.workspace_mode);
    if (from === to) return { from, to, toHub: null };
    if (to === 'hub') {
      // That the board came back and is still to be brought back is kept here, in the same step,
      // until boardCameToHub has done it (`boardBrought`).
      const handedOver = !HANDOVER_ID.test(row.board_handover ?? '') && row.board_handover !== BACK_WAITED;
      this.#db.prepare("UPDATE users SET workspace_mode = 'hub', board_handover = ? WHERE id = ?").run(handedOver ? BACK_TAKEN : BACK_WAITED, id);
      return { from, to, toHub: { handedOver } };
    }
    this.#db.prepare('UPDATE users SET workspace_mode = ? WHERE id = ?').run(to, id);
    if (from === 'hub') this.markBoardHandover(id);
    return { from, to, toHub: null };
  }

  /** Display names for a set of user ids; unknown ids are left out. */
  names(ids: Iterable<string>): Map<string, string> {
    const out = new Map<string, string>();
    const statement = this.#db.prepare('SELECT name FROM users WHERE id = ?');
    for (const id of new Set(ids)) {
      const row = statement.get(id) as { name: string } | undefined;
      if (row) out.set(id, row.name);
    }
    return out;
  }

  /** The user's IANA time zone, or null while it is not set. */
  timezone(id: string): string | null {
    const row = this.#db.prepare('SELECT timezone FROM users WHERE id = ?').get(id) as { timezone: string | null } | undefined;
    return row?.timezone ?? null;
  }

  /** The account's language, or null while the person has not chosen one. */
  language(id: string): Language | null {
    const row = this.#db.prepare('SELECT language FROM users WHERE id = ?').get(id) as { language: string | null } | undefined;
    return isLanguage(row?.language) ? row.language : null;
  }

  setLanguage(id: string, language: Language): void {
    this.#db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, id);
  }

  /**
   * The person's newest acceptance of the terms of use, the hash of the
   * text they accepted and when; null for a page account and for a person who never accepted any.
   */
  termsAccepted(person: string): { hash: string; at: string } | null {
    const row = this.#db.prepare("SELECT terms_hash, terms_accepted_at FROM users WHERE id = ? AND kind != 'page'").get(person) as { terms_hash: string | null; terms_accepted_at: string | null } | undefined;
    return row?.terms_hash && row.terms_accepted_at ? { hash: row.terms_hash, at: row.terms_accepted_at } : null;
  }

  /** The person accepts the text whose hash is `hash`, now; false for an account that is not a person's. */
  acceptTerms(person: string, hash: string): boolean {
    return this.#db.prepare("UPDATE users SET terms_hash = ?, terms_accepted_at = ? WHERE id = ? AND kind != 'page'").run(hash, this.#iso(), person).changes > 0;
  }

  /**
   * For the administrators' list: the persons who have not accepted the text whose hash is `hash`,
   * how many, and the first `limit` of them by handle; suspended persons are left out, and so are those
   * being deleted (`notSuspended`).
   */
  personsWithoutTerms(hash: string, limit: number): { count: number; people: AccountUser[] } {
    const where = `u.kind != 'page' AND u.terms_hash IS NOT ? AND ${notSuspended('u')}`;
    const { n } = this.#db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`).get(hash) as { n: number };
    const people = this.#db.prepare(`SELECT u.id, u.name FROM users u WHERE ${where} ORDER BY u.id LIMIT ?`).all(hash, limit) as unknown as AccountUser[];
    return { count: n, people: people.map((p) => ({ id: p.id, name: p.name })) };
  }

  /** Sets the time zone; the caller has checked the name. Returns false when nothing changed. */
  setTimezone(id: string, timezone: string): boolean {
    return this.#db.prepare('UPDATE users SET timezone = ? WHERE id = ? AND timezone IS NOT ?').run(timezone, id, timezone).changes > 0;
  }

  users(): UserListing[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, t.user_id IS NOT NULL AS has_token, s.last_seen_at
         FROM users u
         LEFT JOIN workspace_tokens t ON t.user_id = u.id
         LEFT JOIN workspace_state s ON s.user_id = u.id
         ORDER BY u.id`,
      )
      .all() as { id: string; name: string; created_at: string; kind: string; workspace_mode: string; has_token: number; last_seen_at: string | null }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      kind: kindOf(r.kind),
      workspaceMode: workspaceModeOf(r.workspace_mode),
      hasToken: r.has_token === 1,
      lastSeen: r.last_seen_at,
    }));
  }

  /**
   * Every account for the administrators' list "Accounts", newest first, in one query: its address,
   * how it came, its managers, its workspace and runner, its last session and its state. `sleep`:
   * whether the hub knows the workspaces' sleep (a provisioner); `admins`: ADMINS.
   */
  adminAccounts(options: { sleep: boolean; admins: readonly string[] }): AdminAccount[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, u.suspended_at,
                a.display AS address, a.verified_at,
                inv.n AS invited, inv.made_by, o.user_id IS NOT NULL AS onboarded,
                pm.managers, ws.last_seen_at AS runner_seen, sl.state AS sleep,
                s.seen AS person_seen, sp.seen AS page_seen, d.user_id IS NOT NULL AS deleting
         FROM users u
         LEFT JOIN account_addresses a ON a.user_id = u.id
         LEFT JOIN (SELECT used_by, COUNT(*) AS n, MAX(made_by) AS made_by FROM invites WHERE used_by IS NOT NULL AND used_at IS NOT NULL GROUP BY used_by) inv ON inv.used_by = u.id
         LEFT JOIN onboarding o ON o.user_id = u.id
         LEFT JOIN (SELECT account_id, json_group_array(manager_id) AS managers
                    FROM (SELECT account_id, manager_id FROM page_managers ORDER BY account_id, added_at, rowid) GROUP BY account_id) pm ON pm.account_id = u.id
         LEFT JOIN workspace_state ws ON ws.user_id = u.id
         LEFT JOIN workspace_sleep sl ON sl.user_id = u.id
         LEFT JOIN (SELECT user_id, MAX(last_used_at) AS seen FROM sessions GROUP BY user_id) s ON s.user_id = u.id
         LEFT JOIN (SELECT acting_as, MAX(last_used_at) AS seen FROM sessions WHERE acting_as IS NOT NULL GROUP BY acting_as) sp ON sp.acting_as = u.id
         LEFT JOIN account_deletions d ON d.user_id = u.id
         ORDER BY u.created_at DESC, u.id`,
      )
      .all() as unknown as AdminAccountRow[];
    return rows.map((r) => {
      const kind = kindOf(r.kind);
      const mode = workspaceModeOf(r.workspace_mode);
      const came: AccountCame =
        kind === 'page' ? { how: 'page' } : r.invited ? { how: 'invitation', by: r.made_by, recorded: true } : r.onboarded ? { how: 'invitation', by: null, recorded: false } : { how: 'registration' };
      return {
        handle: r.id,
        name: r.name,
        kind,
        managers: kind === 'page' && r.managers ? (JSON.parse(r.managers) as string[]) : [],
        address: r.address !== null && r.verified_at !== null ? { display: r.address, confirmedAt: r.verified_at } : null,
        came,
        createdAt: r.created_at,
        workspace: { mode, sleep: options.sleep && mode === 'provisioned' && r.sleep ? (r.sleep as SleepState) : null, runnerSeen: r.runner_seen },
        lastSeen: kind === 'page' ? r.page_seen : r.person_seen,
        state: r.deleting ? 'deleting' : r.suspended_at !== null ? 'suspended' : 'active',
        admin: kind === 'person' && options.admins.includes(r.id),
      };
    });
  }

  /**
   * How many tiles of these accounts are shared with others: with a list, with everyone on the
   * server, on a page or by a public link (each tile once).
   */
  sharedTileCount(owners: readonly string[]): number {
    if (owners.length === 0) return 0;
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT owner_id, widget FROM audience_lists UNION SELECT owner_id, widget FROM instance_shares
           UNION SELECT owner_id, widget FROM page_shares UNION SELECT owner_id, widget FROM public_links
         ) WHERE owner_id IN (SELECT value FROM json_each(?))`,
      )
      .get(JSON.stringify(owners)) as { n: number };
    return row.n;
  }

  // --- invites -----------------------------------------------

  /**
   * A one-time invite code, valid for 7 days, without the checks of an invitation (places, REGISTRATION):
   * for the tests' accounts. The hub and the admin CLI make invitations with createInvitation. A fixed
   * handle must be free and valid.
   */
  createInvite(handle: string | null): string {
    if (handle !== null) {
      const problem = this.handleProblem(handle, { allowServerHandles: true });
      if (problem) throw new Error(handleProblemMessage(handle, problem));
    }
    return this.#insertInvite(handle, null, null).code;
  }

  #insertInvite(handle: string | null, note: string | null, madeBy: string | null): { code: string; id: string } {
    const code = randomSecret();
    const id = newInvitationId();
    this.#db
      .prepare('INSERT INTO invites (id, hash, handle, note, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, hashSecret(code), handle, note, madeBy, ...this.#isoSpan(INVITE_TTL_MS));
    return { code, id };
  }

  /**
   * Makes an invitation, from the page (`madeBy`, the administrator) or the
   * admin CLI (null): refused while REGISTRATION is closed, for a fixed handle that cannot be had,
   * and when no place is left. The code is returned once and only its hash is kept. The caller has
   * checked the note.
   */
  createInvitation(options: { handle: string | null; note: string | null; madeBy: string | null; total: number; registration: Registration; takeListed?: boolean }): CreateInvitationResult {
    return transaction(this.#db, () => {
      if (options.registration === 'closed') return { ok: false, reason: 'registration_closed' };
      if (options.handle !== null) {
        const problem = this.handleProblem(options.handle, { takeListed: options.takeListed === true });
        if (problem) return { ok: false, reason: problem };
      }
      if (this.places(options.total).left < 1) return { ok: false, reason: 'no_places_left' };
      const { code, id } = this.#insertInvite(options.handle, options.note, options.madeBy);
      return { ok: true, code, invitation: this.invitation(id)! };
    });
  }

  /**
   * The places of the server. A place is used by every managed
   * (`provisioned`) account that has a workspace token, was made by an invitation, or has a
   * managed create job, until the account is deleted; it is held by every open invitation.
   * Hub-native (`hub`) and bring-your-own (`byo`) accounts do not take a managed workspace slot.
   */
  places(total: number): Places {
    const now = this.#iso();
    // A workspace that waits to be removed uses its place until it is removed, also where the
    // provisioner's removals are off and its container goes on running. That is a mark whose workspace
    // the server made, from its `remove` step (`job` set) until that `remove` ended well (`removed`),
    // and the administrators' entry until an administrator says "Removed". One place per handle.
    const used = (
      this.#db
        .prepare(
          `SELECT COUNT(*) AS n FROM (
             SELECT u.id AS handle FROM users u
             WHERE u.workspace_mode = 'provisioned'
               AND (
                 EXISTS (SELECT 1 FROM workspace_tokens t WHERE t.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM onboarding o WHERE o.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM invites i WHERE i.used_by = u.id AND i.used_at IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM workspace_jobs j WHERE j.handle = u.id AND j.type = 'create' AND j.state != 'failed')
               )
             UNION
             SELECT d.user_id FROM account_deletions d WHERE d.workspace = 'provisioned' AND d.job IS NOT NULL AND d.job NOT IN ('none', 'removed')
             UNION
             SELECT r.handle FROM workspace_removals r
           )`,
        )
        .get() as { n: number }
    ).n;
    const held = (this.#db.prepare(`SELECT COUNT(*) AS n FROM invites i WHERE ${OPEN_INVITE}`).get(now) as { n: number }).n;
    return { total, used, held, left: Math.max(0, total - used - held) };
  }

  /** Whether the account was made by an invitation: it takes a place for that alone. */
  madeByInvitation(user: string): boolean {
    return Boolean(
      this.#db.prepare('SELECT 1 FROM onboarding WHERE user_id = ?').get(user) ||
        this.#db.prepare('SELECT 1 FROM invites WHERE used_by = ? AND used_at IS NOT NULL').get(user),
    );
  }

  #record(row: InviteRow): InvitationRecord {
    const now = this.#iso();
    const state: InvitationState =
      row.used_at !== null ? 'used' : row.withdrawn_at !== null ? 'withdrawn' : row.expires_at <= now ? 'expired' : 'open';
    return {
      id: row.id,
      note: row.note,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      state,
      endedAt: state === 'used' ? row.used_at : state === 'withdrawn' ? row.withdrawn_at : state === 'expired' ? row.expires_at : null,
      madeBy: row.made_by,
      handle: row.handle,
      usedBy: row.used_at !== null ? row.used_by : null,
      account: row.used_at !== null && row.used_by !== null && row.account_name !== null ? { id: row.used_by, name: row.account_name } : null,
    };
  }

  /** One invitation by its id, or null. */
  invitation(id: string): InvitationRecord | null {
    if (!INVITATION_ID_PATTERN.test(id)) return null;
    const row = this.#db.prepare(`SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE i.id = ?`).get(id) as InviteRow | undefined;
    return row ? this.#record(row) : null;
  }

  /**
   * The administrators' list: every open invitation, oldest first, then at most
   * 50 ended ones, newest first. Records that ended more than 90 days ago are deleted first.
   */
  invitations(): InvitationRecord[] {
    this.pruneInvitations();
    const now = this.#iso();
    const open = this.#db
      .prepare(`SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE ${OPEN_INVITE} ORDER BY i.created_at, i.id`)
      .all(now) as unknown as InviteRow[];
    const ended = this.#db
      .prepare(
        `SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE NOT (${OPEN_INVITE})
         ORDER BY COALESCE(i.used_at, i.withdrawn_at, i.expires_at) DESC, i.id LIMIT ?`,
      )
      .all(now, ENDED_INVITATIONS_SHOWN) as unknown as InviteRow[];
    return [...open, ...ended].map((row) => this.#record(row));
  }

  /** Withdraws an open invitation: its link stops working at once and its place is free. */
  withdrawInvitation(id: string): InvitationRecord | 'unknown' | 'ended' {
    return transaction(this.#db, () => {
      const invitation = this.invitation(id);
      if (!invitation) return 'unknown';
      if (invitation.state !== 'open') return 'ended';
      this.#db.prepare('UPDATE invites SET withdrawn_at = ? WHERE id = ? AND used_at IS NULL AND withdrawn_at IS NULL').run(this.#iso(), id);
      return this.invitation(id)!;
    });
  }

  /** When the next open invitation runs out, or null when none is open. */
  nextExpiry(): string | null {
    const row = this.#db.prepare(`SELECT MIN(i.expires_at) AS at FROM invites i WHERE ${OPEN_INVITE}`).get(this.#iso()) as { at: string | null };
    return row.at;
  }

  /** How many invitations ran out after `from` and up to now, without being used or withdrawn. */
  expiredSince(from: string): number {
    const row = this.#db
      .prepare('SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ? AND expires_at <= ?')
      .get(from, this.#iso()) as { n: number };
    return row.n;
  }

  /** Deletes the records of invitations that ended more than 90 days ago. */
  pruneInvitations(): void {
    this.#db.prepare('DELETE FROM invites WHERE COALESCE(used_at, withdrawn_at, expires_at) <= ?').run(this.#iso(-INVITATION_KEEP_MS));
  }

  /** The invite behind a code, or null when it is unknown, used, withdrawn or expired. */
  invite(code: string): { id: string; handle: string | null } | null {
    const row = this.#db
      .prepare('SELECT id, handle FROM invites WHERE hash = ? AND used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ?')
      .get(hashSecret(code), this.#iso()) as { id: string; handle: string | null } | undefined;
    return row ? { id: row.id, handle: row.handle } : null;
  }

  /**
   * Creates the account and uses up the invite, both or neither.
   * Refused while REGISTRATION is closed, and for lack of places only when MAX_WORKSPACES was
   * lowered below what is used: the open invitation held the place it uses now. With
   * `rules.onboarding`, the account gets its onboarding record in the same transaction. The caller
   * has checked the name.
   */
  acceptInvite(code: string, account: { id: string; name: string; password: string; language?: Language | null; timezone?: string | null }, rules: AcceptRules = {}): AcceptResult {
    assertDisplayName(account.name);
    return transaction(this.#db, () => {
      const invite = this.invite(code);
      if (!invite) return { ok: false, reason: 'invalid_invite' };
      if (rules.registration === 'closed') return { ok: false, reason: 'registration_closed' };
      if (invite.handle !== null && invite.handle !== account.id) return { ok: false, reason: 'handle_mismatch' };
      // The invitation's own fixed handle is its own; the hub's paths always pass
      // `registration`, and without it these are the tests' accounts.
      const problem = this.handleProblem(account.id, { exceptInvite: code, allowServerHandles: rules.registration === undefined });
      if (problem) return { ok: false, reason: problem };
      const mode = rules.workspaceMode ?? 'provisioned';
      if (mode === 'provisioned' && rules.total !== undefined && this.places(rules.total).used + 1 > rules.total) return { ok: false, reason: 'no_places_left' };
      if (rules.address && this.#db.prepare('SELECT 1 FROM account_addresses WHERE address = ?').get(rules.address.lookup)) return { ok: false, reason: 'address_taken' };
      const now = this.#iso();
      this.#beforeMade?.(account.id);
      const terms = rules.terms ?? null;
      this.#db
        .prepare('INSERT INTO users (id, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(account.id, account.name, account.password, now, account.language ?? null, account.timezone ?? null, mode, terms, terms === null ? null : now);
      if (rules.address) {
        this.#db.prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)').run(account.id, rules.address.lookup, rules.address.display, now);
      }
      this.#db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE hash = ?').run(now, account.id, hashSecret(code));
      if (mode === 'provisioned') {
        if (rules.onboarding) this.#db.prepare("INSERT INTO onboarding (user_id, state, created_at) VALUES (?, 'agent', ?)").run(account.id, now);
        rules.queue?.(this.#db, account.id, now);
      }
      return { ok: true, user: { id: account.id, name: account.name, createdAt: now, kind: 'person', workspaceMode: mode } };
    });
  }

  /**
   * Creates an account by open registration (REGISTRATION=open), a board on the
   * hub (`hub`), within MAX_ACCOUNTS, which counts every account, persons and page accounts, and within
   * MAX_PEOPLE where it is set, which counts persons only.
   */
  createOpenAccount(
    account: { id: string; name: string; password: string; language?: Language | null; timezone?: string | null },
    rules: OpenSignupRules,
  ): OpenSignupResult {
    assertDisplayName(account.name);
    return transaction(this.#db, () => {
      if (rules.registration !== 'open') return { ok: false, reason: 'registration_closed' };
      const problem = this.handleProblem(account.id);
      if (problem) return { ok: false, reason: problem };
      if (personLimitMet(this.accountCounts(), { maxAccounts: rules.maxAccounts, maxPeople: rules.maxPeople ?? null })) return { ok: false, reason: 'accounts_full' };
      if (this.#db.prepare('SELECT 1 FROM account_addresses WHERE address = ?').get(rules.address.lookup)) {
        return { ok: false, reason: 'address_taken' };
      }
      const now = this.#iso();
      this.#beforeMade?.(account.id);
      const terms = rules.terms ?? null;
      this.#db
        .prepare("INSERT INTO users (id, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at) VALUES (?, ?, ?, ?, ?, ?, 'hub', ?, ?)")
        .run(account.id, account.name, account.password, now, account.language ?? null, account.timezone ?? null, terms, terms === null ? null : now);
      this.#db
        .prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)')
        .run(account.id, rules.address.lookup, rules.address.display, now);
      return { ok: true, user: { id: account.id, name: account.name, createdAt: now, kind: 'person', workspaceMode: 'hub' } };
    });
  }

  /**
   * Upgrades a Hub-native (`hub`) account to a managed (`provisioned`) workspace when a slot is free
   * (hybrid mode). Runs atomically in one transaction with the create job.
   */
  requestManagedWorkspace(
    userId: string,
    options: { total: number; queue: (db: DatabaseSync, handle: string, now: string) => void; ttlMs: number; now?: number },
  ): { ok: true } | { ok: false; reason: 'not_found' | 'not_hub' | 'no_places_left' } {
    return transaction(this.#db, () => {
      const user = this.user(userId);
      if (!user || user.kind !== 'person') return { ok: false, reason: 'not_found' };
      if (user.workspaceMode !== 'hub') return { ok: false, reason: 'not_hub' };
      if (this.places(options.total).left < 1) return { ok: false, reason: 'no_places_left' };
      const at = options.now ?? this.#now();
      const [now, ends] = [new Date(at).toISOString(), new Date(at + options.ttlMs).toISOString()];
      // The board the hub holds is the new workspace's to take (#move marks it).
      this.#move(userId, 'provisioned');
      // The request, until its workspace is ready or it ends.
      this.#db
        .prepare('INSERT INTO managed_requests (user_id, requested_at, ends_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET requested_at = excluded.requested_at, ends_at = excluded.ends_at')
        .run(userId, now, ends);
      options.queue(this.#db, userId, now);
      return { ok: true };
    });
  }

  /** The person's request for a managed workspace, while it waits, or null. */
  managedRequest(userId: string): { requestedAt: string; endsAt: string } | null {
    const row = this.#db.prepare('SELECT requested_at, ends_at FROM managed_requests WHERE user_id = ?').get(userId) as { requested_at: string; ends_at: string } | undefined;
    return row ? { requestedAt: row.requested_at, endsAt: row.ends_at } : null;
  }

  /** Every request whose time is over, oldest first. */
  endedManagedRequests(now = this.#now()): string[] {
    return (this.#db.prepare('SELECT user_id FROM managed_requests WHERE ends_at <= ? ORDER BY ends_at').all(new Date(now).toISOString()) as { user_id: string }[]).map((r) => r.user_id);
  }

  /** When the next request ends that has not ended yet, or null. */
  nextManagedRequestEnd(now = this.#now()): string | null {
    return (this.#db.prepare('SELECT MIN(ends_at) AS at FROM managed_requests WHERE ends_at > ?').get(new Date(now).toISOString()) as { at: string | null }).at;
  }

  /** The request's workspace is ready: the request is over, and the account is managed like any other. */
  fulfilManagedRequest(userId: string): boolean {
    return this.#db.prepare('DELETE FROM managed_requests WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * The request ends without a workspace (its time is over, or its create failed for good): the
   * account is a board on the hub again, in the same step. False when there was none.
   */
  endManagedRequest(userId: string): WorkspaceMove | null {
    return transaction(this.#db, () => {
      if (this.#db.prepare('DELETE FROM managed_requests WHERE user_id = ?').run(userId).changes === 0) return null;
      // Back on the hub, the mark cleared; the caller awaits boardCameToHub.
      const mode = this.user(userId)?.workspaceMode;
      return (mode === 'provisioned' ? this.#move(userId, 'hub') : null) ?? { from: mode ?? 'hub', to: mode ?? 'hub', toHub: null };
    });
  }

  // --- addresses ----------------------------------------------

  /** The account's confirmed address, or null. */
  address(userId: string): StoredAddress | null {
    const row = this.#db.prepare('SELECT address, display, verified_at FROM account_addresses WHERE user_id = ?').get(userId) as
      | { address: string; display: string; verified_at: string }
      | undefined;
    return row ? { lookup: row.address, display: row.display, verifiedAt: row.verified_at } : null;
  }

  /** The person whose confirmed address this is (its lower-case form), or null. */
  userByAddress(lookup: string): string | null {
    const row = this.#db
      .prepare("SELECT a.user_id FROM account_addresses a JOIN users u ON u.id = a.user_id AND u.kind = 'person' WHERE a.address = ?")
      .get(lookup) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  /** Whether some account has an address (`GET /api/signin/options`). */
  hasAddresses(): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM account_addresses LIMIT 1').get());
  }

  /** `accountCounts()` as last taken, and the database's state then (`accountCountsNow`). */
  #accountsCounted: { version: number; changes: number; counts: AccountCounts } | null = null;

  /**
   * `accountCounts()`, taken again only when the database changed since they were last taken (the
   * sign-in options are anyone's and asked at every load of a page without a session). A write of
   * this connection changes `total_changes()`; another connection's commit, of another process of
   * the hub or the admin CLI, changes `data_version`. So the numbers are never older than the
   * database, and a stream of requests between two writes counts once.
   */
  accountCountsNow(): AccountCounts {
    const state = this.#db.prepare('SELECT data_version AS version, total_changes() AS changes FROM pragma_data_version').get() as { version: number; changes: number };
    const kept = this.#accountsCounted;
    if (kept && kept.version === state.version && kept.changes === state.changes) return kept.counts;
    const counts = this.accountCounts();
    this.#accountsCounted = { version: state.version, changes: state.changes, counts };
    return counts;
  }

  /**
   * Stores a proven address as the person's confirmed one, in place of an earlier one.
   * Refused when another account has it, and for a page account, which never has one.
   */
  setAddress(userId: string, address: { lookup: string; display: string }): { ok: true; previous: StoredAddress | null } | { ok: false; reason: 'address_taken' | 'not_a_person' } {
    return transaction(this.#db, () => {
      if (!this.person(userId)) return { ok: false, reason: 'not_a_person' };
      const owner = this.#db.prepare('SELECT user_id FROM account_addresses WHERE address = ?').get(address.lookup) as { user_id: string } | undefined;
      if (owner && owner.user_id !== userId) return { ok: false, reason: 'address_taken' };
      const previous = this.address(userId);
      this.#db
        .prepare(
          `INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET address = excluded.address, display = excluded.display, verified_at = excluded.verified_at`,
        )
        .run(userId, address.lookup, address.display, this.#iso());
      return { ok: true, previous };
    });
  }

  /** The admin CLI's `remove-address`. Returns whether there was one. */
  removeAddress(userId: string): boolean {
    return this.#db.prepare('DELETE FROM account_addresses WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * Sets a new password and signs the person out everywhere, as a reset link does; earlier reset
   * links stop working, and the account's passkeys are removed. Null for an account that is not a person.
   */
  setPassword(userId: string, passwordHash: string): { user: UserRecord; move: WorkspaceMove | null; passkeysRemoved: number } | null {
    return transaction(this.#db, () => {
      if (!this.person(userId)) return null;
      this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, userId);
      this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
      // A new password ends the workspace token the person made; the board comes back to the hub,
      // and the caller awaits boardCameToHub.
      const move = this.#endOwnToken(userId);
      // And the tokens of its connectors; each keeps its tiles' yes, and gets a new token in its settings.
      this.#db.prepare('UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?').run(userId);
      // A reset ends the passkeys with the sessions.
      const passkeysRemoved = Number(this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId).changes);
      const user = this.user(userId);
      return user ? { user, move, passkeysRemoved } : null;
    });
  }

  // --- password resets ---------------------------------------------------------------------

  /** A one-time code to set a new password, valid for 24 hours. Earlier codes for the user stop working. */
  createPasswordReset(userId: string): string {
    const user = this.user(userId);
    if (!user) throw new Error(`there is no user "${userId}"`);
    if (user.kind !== 'person') throw new Error(`"${userId}" is a page account: it has no password, and its managers sign in as themselves`);
    const code = randomSecret();
    transaction(this.#db, () => {
      this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
      this.#db
        .prepare('INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(hashSecret(code), userId, ...this.#isoSpan(RESET_TTL_MS));
    });
    return code;
  }

  passwordReset(code: string): { userId: string } | null {
    const row = this.#db
      .prepare('SELECT user_id FROM password_resets WHERE hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(hashSecret(code), this.#iso()) as { user_id: string } | undefined;
    return row ? { userId: row.user_id } : null;
  }

  /** Sets the new password, uses up the code, signs the user out everywhere and removes their passkeys. Null for a bad code. */
  completePasswordReset(code: string, passwordHash: string): { user: UserRecord; move: WorkspaceMove | null; passkeysRemoved: number } | null {
    return transaction(this.#db, () => {
      const reset = this.passwordReset(code);
      if (!reset) return null;
      this.#db.prepare('UPDATE password_resets SET used_at = ? WHERE hash = ?').run(this.#iso(), hashSecret(code));
      this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, reset.userId);
      this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(reset.userId);
      const move = this.#endOwnToken(reset.userId);
      this.#db.prepare('UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?').run(reset.userId);
      // A reset ends the passkeys with the sessions.
      const passkeysRemoved = Number(this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(reset.userId).changes);
      const user = this.user(reset.userId);
      return user ? { user, move, passkeysRemoved } : null;
    });
  }

  // --- sessions ----------------------------------------------------------------------------

  createSession(userId: string): string {
    // A page account never signs in: its managers act for it. Nor does a
    // suspended account.
    if (!this.person(userId) || this.suspended(userId)) throw new Error(`"${userId}" cannot sign in`);
    const id = randomSecret();
    const now = this.#iso();
    this.#db.prepare('INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)').run(hashSecret(id), userId, now, now);
    return id;
  }

  /**
   * The user of a session that was used in the last 30 days. Records the use (at most hourly);
   * `renewed` tells the caller to send the cookie again so the browser keeps it as long.
   */
  session(id: string): SessionRecord | null {
    if (!id || id.length > 128) return null;
    const hash = hashSecret(id);
    const row = this.#db
      .prepare(
        `SELECT u.id, u.name, u.created_at, u.kind, u.workspace_mode, u.suspended_at, s.last_used_at, s.acting_as,
           EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) AS deleting
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.hash = ?`,
      )
      .get(hash) as { id: string; name: string; created_at: string; kind: string; workspace_mode: string; suspended_at: string | null; last_used_at: string; acting_as: string | null; deleting: number } | undefined;
    // A session of a page account cannot exist; if one did, it would count for nothing. Nor does one of
    // a suspended account, which suspending ended already, or of one
    // that is being deleted, whose mark ended them.
    if (!row || row.kind !== 'person' || row.suspended_at !== null || row.deleting === 1) return null;
    const lastUsed = Date.parse(row.last_used_at);
    const now = this.#now();
    if (!(lastUsed + SESSION_TTL_MS > now)) {
      this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash);
      return null;
    }
    const renewed = now - lastUsed >= SESSION_TOUCH_MS;
    if (renewed) this.#db.prepare('UPDATE sessions SET last_used_at = ? WHERE hash = ?').run(this.#iso(), hash);
    // Acting for a page account lasts only while the user manages it: checked on every request.
    let actingAs: UserRecord | null = null;
    if (row.acting_as !== null) {
      actingAs = this.manages(row.id, row.acting_as) && !this.suspended(row.acting_as) ? this.user(row.acting_as) : null;
      if (!actingAs) this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE hash = ?').run(hash);
    }
    return { user: { id: row.id, name: row.name, createdAt: row.created_at, kind: 'person', workspaceMode: workspaceModeOf(row.workspace_mode) }, actingAs, renewed };
  }

  /**
   * Who the session stored under `hash` acts for right now, without recording a use: the person and
   * the account (the person, or the page account it acts for while the person still manages it).
   * Null when the session ended or expired. The hub's event streams ask this (session-streams.ts),
   * and every write asks it again at the moment it writes.
   */
  sessionActs(hash: string): { person: string; account: string } | null {
    const row = this.#db
      .prepare(
        `SELECT u.id, u.kind, u.suspended_at, s.last_used_at, s.acting_as, EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) AS deleting
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?`,
      )
      .get(hash) as { id: string; kind: string; suspended_at: string | null; last_used_at: string; acting_as: string | null; deleting: number } | undefined;
    if (!row || row.kind !== 'person' || row.suspended_at !== null || row.deleting === 1) return null;
    if (!(Date.parse(row.last_used_at) + SESSION_TTL_MS > this.#now())) return null;
    const account = row.acting_as !== null && this.manages(row.id, row.acting_as) && !this.suspended(row.acting_as) ? row.acting_as : row.id;
    return { person: row.id, account };
  }

  /** Makes the session act for `account` (a page account the user manages), or for the user again. */
  setActingAs(sessionId: string, account: string | null): void {
    this.#db.prepare('UPDATE sessions SET acting_as = ? WHERE hash = ?').run(account, hashSecret(sessionId));
  }

  // --- page accounts -------------------------------------------------

  /** True when `user` is a person who manages the page account `account`. */
  manages(user: string, account: string): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
           JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
           WHERE m.account_id = ? AND m.manager_id = ?`,
        )
        .get(account, user),
    );
  }

  /** The page accounts `user` manages, by name. */
  managedBy(user: string): UserRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT a.id, a.name, a.created_at, a.workspace_mode FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
         WHERE m.manager_id = ? ORDER BY a.name COLLATE NOCASE, a.id`,
      )
      .all(user) as { id: string; name: string; created_at: string; workspace_mode: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, kind: 'page', workspaceMode: workspaceModeOf(r.workspace_mode) }));
  }

  /** The managers of a page account, the longest-standing first (its owner). */
  managers(account: string): UserRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT p.id, p.name, p.created_at, p.workspace_mode FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
         WHERE m.account_id = ? ORDER BY m.added_at, m.rowid`,
      )
      .all(account) as { id: string; name: string; created_at: string; workspace_mode: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, kind: 'person', workspaceMode: workspaceModeOf(r.workspace_mode) }));
  }

  /**
   * Creates a page account with `manager` as its first manager, when the handle is free and the
   * manager has fewer than `max` page accounts. It has no password: nobody can sign in to it.
   */
  createPageAccount(handle: string, name: string, manager: string, max: number, maxAccounts?: number, options: { perDay?: number; takeListed?: boolean } = {}): PageAccountResult {
    assertDisplayName(name);
    return transaction(this.#db, () => {
      const problem = this.handleProblem(handle, { takeListed: options.takeListed === true });
      if (problem) return { ok: false, reason: problem };
      if (!this.person(manager)) return { ok: false, reason: 'not_a_person' };
      if (this.managedBy(manager).length >= max) return { ok: false, reason: 'too_many' };
      // From the page, at most `perDay` in 24 hours, counted here so that a restart does not begin
      // it again.
      if (options.perDay !== undefined) {
        const since = this.#iso(-24 * 60 * 60 * 1000);
        this.#db.prepare('DELETE FROM page_accounts_made WHERE person_id = ? AND made_at <= ?').run(manager, since);
        const made = this.#db.prepare('SELECT made_at FROM page_accounts_made WHERE person_id = ? ORDER BY made_at').all(manager) as { made_at: string }[];
        if (made.length >= options.perDay) {
          const retryAt = new Date(Date.parse(made[made.length - options.perDay]!.made_at) + 24 * 60 * 60 * 1000).toISOString();
          return { ok: false, reason: 'too_many_today', retryAt };
        }
      }
      // MAX_ACCOUNTS counts page accounts too.
      if (maxAccounts !== undefined && this.accountCount() >= maxAccounts) return { ok: false, reason: 'accounts_full' };
      const now = this.#iso();
      this.#beforeMade?.(handle);
      this.#db.prepare("INSERT INTO users (id, name, password, created_at, kind) VALUES (?, ?, '', ?, 'page')").run(handle, name, now);
      // Its maker is its first manager, and so its owner while they manage it.
      this.#db.prepare('INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)').run(handle, manager, now);
      if (options.perDay !== undefined) this.#db.prepare('INSERT INTO page_accounts_made (person_id, made_at) VALUES (?, ?)').run(manager, now);
      return { ok: true, account: { id: handle, name, createdAt: now, kind: 'page', workspaceMode: 'provisioned' } };
    });
  }

  /**
   * Adds a manager to a page account. Any manager may; one who managed it before counts from now,
   * behind every manager there now.
   */
  addManager(account: string, manager: string, max: number): 'added' | 'already' | 'unknown_user' | 'too_many' {
    return transaction(this.#db, () => {
      if (!this.person(manager)) return 'unknown_user';
      if (this.manages(manager, account)) return 'already';
      if (this.managedBy(manager).length >= max) return 'too_many';
      this.#db.prepare('INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)').run(account, manager, this.#iso());
      return 'added';
    });
  }

  /**
   * A page account's owner is its longest-standing manager, the one whose managing began first (the
   * person who made it, for as long as they manage it); a tie goes to the earlier row. A manager
   * being deleted is none (they are taken off when the deletion begins); a suspended one stays the
   * owner. Null for an account with no manager.
   */
  ownerOf(account: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT m.manager_id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
         WHERE m.account_id = ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)
         ORDER BY m.added_at, m.rowid LIMIT 1`,
      )
      .get(account) as { manager_id: string } | undefined;
    return row?.manager_id ?? null;
  }

  /**
   * Removes a manager. The last one stays: a page account always has someone who can act for it.
   * `ended` hears, in the same transaction once the manager is removed, which sources that manager
   * made for the account: they end with it. `by`, the person who asks: any manager may leave, but only
   * the owner may remove another (`not_owner`); without `by` (a deletion's own step) nobody is asked.
   */
  removeManager(
    account: string,
    manager: string,
    ended?: (sources: { id: string; name: string }[]) => void,
    by?: string,
  ): 'removed' | 'not_found' | 'last' | 'not_owner' {
    return transaction(this.#db, () => {
      if (!this.manages(manager, account)) return 'not_found';
      if (by !== undefined && by !== manager && this.ownerOf(account) !== by) return 'not_owner';
      // Only a manager who is not being deleted counts, or the account would be left with nobody to
      // manage or delete it.
      if (this.#otherManagers(account, manager) < 1) return 'last';
      const sources = this.#takeOff(account, manager);
      // `ended` hears which sources ended (to drop what they have on their way, and to say so).
      ended?.(sources);
      return 'removed';
    });
  }

  /**
   * Takes `manager` off `account`, inside the caller's transaction: their place among its managers,
   * their sessions' acting for it, and the sources they made for it,
   * which end in the same step by whatever path the manager goes. Returns those sources.
   */
  #takeOff(account: string, manager: string): { id: string; name: string }[] {
    this.#db.prepare('DELETE FROM page_managers WHERE account_id = ? AND manager_id = ?').run(account, manager);
    // Sessions of that manager stop acting for the account at once.
    this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE user_id = ? AND acting_as = ?').run(manager, account);
    const sources = this.#db.prepare('SELECT id, name FROM publish_sources WHERE user_id = ? AND created_by = ? ORDER BY created_at, id').all(account, manager) as { id: string; name: string }[];
    this.#db.prepare('DELETE FROM publish_sources WHERE user_id = ? AND created_by = ?').run(account, manager);
    return sources.map((s) => ({ id: s.id, name: s.name }));
  }

  /** Managers of `account` other than `manager` who are persons and not being deleted. */
  #otherManagers(account: string, manager: string): number {
    return (
      this.#db
        .prepare(
          `SELECT COUNT(*) AS n FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
           WHERE m.account_id = ? AND m.manager_id != ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)`,
        )
        .get(account, manager) as { n: number }
    ).n;
  }

  /** Renames an account (a page account's name is set by its managers). The caller has checked the name. */
  rename(id: string, name: string): void {
    assertDisplayName(name);
    this.#db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  }

  deleteSession(id: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE hash = ?').run(hashSecret(id));
  }

  /**
   * Forgets expired sessions and reset codes, and invitations that ended more than 90 days ago: an
   * invitation that ran out stays listed for its administrators until then.
   */
  prune(): void {
    const now = this.#iso();
    this.#db.prepare('DELETE FROM sessions WHERE last_used_at <= ?').run(new Date(this.#now() - SESSION_TTL_MS).toISOString());
    this.pruneInvitations();
    this.#db.prepare('DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL').run(now);
    // A retired handle is free again after 12 months.
    this.#db.prepare('DELETE FROM retired_handles WHERE retired_at <= ?').run(this.#iso(-RETIRED_KEEP_MS));
  }

  // --- the board between the hub and a workspace ----------------------

  /** The id of the hand-over that waits for the account's workspace, or null. */
  boardHandover(userId: string): string | null {
    const row = this.#db.prepare('SELECT board_handover FROM users WHERE id = ?').get(userId) as { board_handover: string | null } | undefined;
    return row && HANDOVER_ID.test(row.board_handover ?? '') ? row.board_handover : null;
  }

  /**
   * The board came back to the hub and is not brought back yet: `taken` when
   * a workspace had taken it over (the published view becomes the board), `waited` when the hand-over
   * still waited (the draft becomes the published view again); null when nothing waits.
   */
  boardBack(userId: string): 'taken' | 'waited' | null {
    const row = this.#db.prepare('SELECT board_handover FROM users WHERE id = ?').get(userId) as { board_handover: string | null } | undefined;
    return row?.board_handover === BACK_TAKEN ? 'taken' : row?.board_handover === BACK_WAITED ? 'waited' : null;
  }

  /** Every account whose board waits to be brought back, for the hub's start. */
  boardsBack(): { user: string; back: 'taken' | 'waited' }[] {
    const rows = this.#db.prepare('SELECT id, board_handover FROM users WHERE board_handover IN (?, ?)').all(BACK_TAKEN, BACK_WAITED) as { id: string; board_handover: string }[];
    return rows.map((r) => ({ user: r.id, back: r.board_handover === BACK_TAKEN ? 'taken' : 'waited' }));
  }

  /** The board is brought back (boardCameToHub did it): nothing waits any more, if it is still that. */
  boardBrought(userId: string, back: 'taken' | 'waited'): void {
    this.#db.prepare("UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ? AND workspace_mode = 'hub'").run(userId, back === 'taken' ? BACK_TAKEN : BACK_WAITED);
  }

  /**
   * The board the hub holds is to be handed over to the account's workspace, which is coming.
   * A mark that is set stays as it is (a new token of the same workspace hands over the same board); a
   * board that was still to be brought back is handed over as the hub holds it.
   */
  markBoardHandover(userId: string): void {
    this.#db
      .prepare('UPDATE users SET board_handover = ? WHERE id = ? AND (board_handover IS NULL OR board_handover IN (?, ?))')
      .run(randomBytes(20).toString('hex'), userId, BACK_TAKEN, BACK_WAITED);
  }

  /** The hand-over `id` is done (or there was nothing to hand over): the mark goes. False when it was another's or none. */
  boardHandedOver(userId: string, id: string): boolean {
    return this.#db.prepare('UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ?').run(userId, id).changes > 0;
  }

  // --- workspace tokens --------------------------------------------------------------------

  /** Whether the user has a workspace token, when it was made, and whether the person made it. */
  workspaceTokenInfo(userId: string): { hasToken: boolean; createdAt: string | null; own: boolean; firstUsedAt: string | null } {
    const row = this.#db.prepare('SELECT created_at, own, first_used_at FROM workspace_tokens WHERE user_id = ?').get(userId) as
      | { created_at: string; own: number; first_used_at: string | null }
      | undefined;
    return row ? { hasToken: true, createdAt: row.created_at, own: row.own === 1, firstUsedAt: row.first_used_at } : { hasToken: false, createdAt: null, own: false, firstUsedAt: null };
  }

  /**
   * A new workspace token for the user; the previous one stops working at once. `own`: the person made
   * it on the page; a token of the provisioner or the admin CLI is not.
   */
  createWorkspaceToken(userId: string, options: { own?: boolean } = {}): string {
    if (!this.user(userId)) throw new Error(`there is no user "${userId}"`);
    const token = `${TOKEN_PREFIX}${randomSecret()}`;
    this.#db
      .prepare(
        `INSERT INTO workspace_tokens (user_id, hash, created_at, own, first_used_at) VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT (user_id) DO UPDATE SET hash = excluded.hash, created_at = excluded.created_at, own = excluded.own, first_used_at = NULL`,
      )
      .run(userId, hashSecret(token), this.#iso(), options.own ? 1 : 0);
    return token;
  }

  /**
   * Ends the token the person made, and the account is a board on the hub again.
   * Runs inside the caller's transaction. Returns whether there was one.
   */
  #endOwnToken(userId: string): WorkspaceMove | null {
    if (this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ? AND own = 1').run(userId).changes === 0) return null;
    return this.user(userId)?.workspaceMode === 'byo' ? this.#move(userId, 'hub') : null;
  }

  /**
   * The first use of a token the person made, noted once. True only for the one
   * request that noted it, across processes: that request tells the person.
   */
  noteFirstUse(userId: string, tokenHash: string): boolean {
    return this.#db.prepare('UPDATE workspace_tokens SET first_used_at = ? WHERE user_id = ? AND hash = ? AND own = 1 AND first_used_at IS NULL').run(this.#iso(), userId, tokenHash).changes > 0;
  }

  /**
   * Revokes the user's workspace token without creating a new one. Returns false when the user had
   * none. A connected runner notices within seconds (see TOKEN_CHECK_MS).
   */
  revokeWorkspaceToken(userId: string): boolean {
    if (!this.user(userId)) throw new Error(`there is no user "${userId}"`);
    return this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * Revokes the user's workspace token only while it is the one stored under `tokenHash` (a create
   * that fails for good revokes the token it made, and not one the administrator made since). Returns
   * whether it did.
   */
  revokeWorkspaceTokenIf(userId: string, tokenHash: string): boolean {
    return this.#db.prepare('DELETE FROM workspace_tokens WHERE user_id = ? AND hash = ?').run(userId, tokenHash).changes > 0;
  }

  /**
   * True while `tokenHash` is the user's current workspace token, for runners that stay connected; false
   * while the account is suspended.
   */
  hasWorkspaceToken(userId: string, tokenHash: string): boolean {
    return Boolean(
      this.#db.prepare(`SELECT 1 FROM workspace_tokens t JOIN users u ON u.id = t.user_id WHERE t.user_id = ? AND t.hash = ? AND ${notSuspended('u')}`).get(userId, tokenHash),
    );
  }

  /** The user a workspace token acts for, or null; null too while that account is suspended. */
  tokenUser(token: string): string | null {
    return this.tokenLookup(token)?.user ?? null;
  }

  /** The user a workspace token acts for, and whether it is the person's own token not used before. */
  tokenLookup(token: string): { user: string; firstUse: boolean } | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = this.#db
      .prepare(`SELECT t.user_id, t.own, t.first_used_at FROM workspace_tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ? AND ${notSuspended('u')}`)
      .get(hashSecret(token)) as { user_id: string; own: number; first_used_at: string | null } | undefined;
    return row ? { user: row.user_id, firstUse: row.own === 1 && row.first_used_at === null } : null;
  }

  // --- suspension -------------------------------------------

  /**
   * Whether the account is suspended: the administrator suspended it, or it is a page account whose
   * managers are all suspended. Unknown accounts are not.
   */
  suspended(userId: string): boolean {
    // An account being deleted is suspended until its mark goes, also once its row is gone, so that
    // nothing a process still holds of it is served meanwhile.
    if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(userId)) return true;
    return Boolean(this.#db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND NOT ${notSuspended('u')}`).get(userId));
  }

  /**
   * Suspends the account (true) or lifts it (false): suspending ends its sessions and every session's
   * acting for it, in the same step; nothing else is deleted. Returns whether anything changed.
   */
  setSuspended(userId: string, suspended: boolean): boolean {
    return transaction(this.#db, () => {
      if (!suspended) return this.#db.prepare('UPDATE users SET suspended_at = NULL WHERE id = ? AND suspended_at IS NOT NULL').run(userId).changes > 0;
      const changed = this.#db.prepare('UPDATE users SET suspended_at = ? WHERE id = ? AND suspended_at IS NULL').run(this.#iso(), userId).changes > 0;
      this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE acting_as = ?').run(userId);
      return changed;
    });
  }

  // --- deleting an account --------------------------------------------

  /** Whether `handle` was retired within the last 12 months. */
  handleRetired(handle: string): boolean {
    if (!this.#retiredKey) return false;
    return Boolean(this.#db.prepare('SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ?').get(retiredHash(this.#retiredKey, handle), this.#iso(-RETIRED_KEEP_MS)));
  }

  /**
   * The page accounts whose last manager `person` is: those it manages that have no other
   * manager who is not being deleted.
   */
  lastManagerOf(person: string): string[] {
    const rows = this.#db
      .prepare(
        `SELECT m.account_id FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page'
         WHERE m.manager_id = ?
           AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = a.id)
           AND NOT EXISTS (
             SELECT 1 FROM page_managers o JOIN users p ON p.id = o.manager_id AND p.kind = 'person'
             WHERE o.account_id = m.account_id AND o.manager_id != m.manager_id
               AND NOT EXISTS (SELECT 1 FROM account_deletions d2 WHERE d2.user_id = p.id))
         ORDER BY m.account_id`,
      )
      .all(person) as { account_id: string }[];
    return rows.map((r) => r.account_id);
  }

  /**
   * In one transaction, marks `user` as being deleted and retires its handle; for a person also the
   * page accounts whose last manager it is, only when `pageAccounts` names exactly those (or is `all`:
   * the admin CLI's --with-page-accounts). The person's sessions end, and every session's acting for
   * an account that goes. A page account alone is the deletion its owner asks for where page accounts
   * are made. Nothing is deleted here: deletions.ts carries out the deletion's steps from this mark on.
   *
   * Nothing holds a person's own deletion and nothing is handed to anyone. A page account the
   * person manages with others is taken off in this transaction (an owner being deleted is no owner
   * from the start), whoever deletes them; the next longest-standing manager is its owner then.
   */
  beginDeletion(
    user: string,
    options: { by: 'person' | 'admin'; pageAccounts: readonly string[] | 'all' },
  ): { ok: true; accounts: string[]; takenOff: TakenOff[] } | DeletionRefusal {
    const key = this.#retiredKey;
    if (!key) throw new Error('the account store has no key for retired handles (retiredHandleKey)');
    return secureDelete(this.#db, () => transaction(this.#db, (): { ok: true; accounts: string[]; takenOff: TakenOff[] } | DeletionRefusal => {
      const account = this.user(user);
      if (!account) return { ok: false, reason: 'not_found' };
      if (this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(user)) return { ok: false, reason: 'deleting' };
      const going = [user];
      const takenOff: TakenOff[] = [];
      if (account.kind === 'person') {
        const last = this.lastManagerOf(user);
        const named = options.pageAccounts === 'all' ? last : [...new Set(options.pageAccounts.map(normalizeHandle))].sort();
        if (named.length !== last.length || named.some((handle, i) => handle !== last[i])) return { ok: false, reason: 'last_manager', pageAccounts: last };
        going.push(...last);
        // Off every page account it manages with others, at once.
        for (const other of this.managedBy(user)) {
          if (last.includes(other.id) || this.beingDeleted(other.id)) continue;
          takenOff.push({ account: other.id, sources: this.#takeOff(other.id, user) });
        }
      }
      const now = this.#iso();
      const mark = this.#db.prepare(
        'INSERT INTO account_deletions (user_id, kind, workspace, by_whom, started_at, step, step_at, mail_to, language) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const retire = this.#db.prepare('INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT (hash) DO UPDATE SET retired_at = excluded.retired_at');
      for (const id of going) {
        const one = this.user(id)!;
        const address = one.kind === 'person' ? this.address(id) : null;
        mark.run(id, one.kind, one.workspaceMode, options.by, now, 'marked', now, address?.display ?? null, address ? this.language(id) : null);
        retire.run(retiredHash(key, id), now);
        // Its sessions end, and so does every session's acting for it; a link for a new password too.
        this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        this.#db.prepare('UPDATE sessions SET acting_as = NULL WHERE acting_as = ?').run(id);
        this.#db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(id);
      }
      return { ok: true, accounts: going, takenOff };
    }));
  }

  /** Every account that is being deleted, oldest first. */
  deletions(): DeletionRecord[] {
    return (this.#db.prepare('SELECT * FROM account_deletions ORDER BY started_at, user_id').all() as unknown as DeletionRow[]).map(deletionRecord);
  }

  /** The account's deletion, while it is being deleted; null otherwise. */
  deletion(user: string): DeletionRecord | null {
    const row = this.#db.prepare('SELECT * FROM account_deletions WHERE user_id = ?').get(user) as unknown as DeletionRow | undefined;
    return row ? deletionRecord(row) : null;
  }

  /** Whether the account is being deleted. */
  beingDeleted(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').get(user));
  }

  /**
   * Whether the account's folders may be written: its row is there and it is not being deleted.
   */
  stands(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM users u WHERE u.id = ? AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)').get(user));
  }

  /** Whether the account's row is there (being deleted or not). */
  exists(user: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(user));
  }

  /**
   * Whether what the account keeps may be served at an address made for it: it exists and is not
   * suspended. Once a mark has ended, `suspended` knows the handle no more, and a process that
   * missed the forgetting would have served what it kept in memory or as compressed copies.
   */
  servable(user: string): boolean {
    return this.exists(user) && !this.suspended(user);
  }

  /**
   * The one process that carries out a mark holds its lease, so that no two processes of the hub carry
   * out one mark and a slower one never sets the step back.
   * Takes it, or renews this owner's, until `now + ttlMs` (real time, ms); false while another owner's
   * lease has not ended.
   */
  takeDeletionLease(user: string, owner: string, now: number, ttlMs: number): boolean {
    return (
      this.#db
        .prepare('UPDATE account_deletions SET lease_owner = ?, lease_until = ? WHERE user_id = ? AND (lease_owner IS NULL OR lease_owner = ? OR lease_until <= ?)')
        .run(owner, now + ttlMs, user, owner, now).changes > 0
    );
  }

  /** Gives the lease up, when it is still `owner`'s, so that any process may go on at its next look. */
  releaseDeletionLease(user: string, owner: string): void {
    this.#db.prepare('UPDATE account_deletions SET lease_owner = NULL, lease_until = NULL WHERE user_id = ? AND lease_owner = ?').run(user, owner);
  }

  /**
   * The step `to` is done, only when `from` is the step recorded and `owner` holds the lease: whether
   * this call recorded it. No row means another process holds the mark, or went on: this one stops
   * (a step recorded without that condition could go back, from `mailed` to `logout`).
   */
  deletionStepIf(user: string, from: string, to: string, owner: string): boolean {
    return this.#db.prepare('UPDATE account_deletions SET step = ?, step_at = ? WHERE user_id = ? AND step = ? AND lease_owner = ?').run(to, this.#iso(), user, from, owner).changes > 0;
  }

  /** What became of the workspace: the `remove` queued, `none` or `no_provisioner`. */
  deletionJob(user: string, job: string): void {
    this.#db.prepare('UPDATE account_deletions SET job = ? WHERE user_id = ?').run(job, user);
  }

  /** The days the person's mail promises until the workspace is removed. */
  deletionDays(user: string, days: number): void {
    this.#db.prepare('UPDATE account_deletions SET days = ? WHERE user_id = ?').run(days, user);
  }

  /** The deletion is done: the mark goes (its retired handle stays); only by the lease's owner, after `mailed`. */
  endDeletion(user: string, owner: string): boolean {
    return secureDelete(this.#db, () => this.#db.prepare("DELETE FROM account_deletions WHERE user_id = ? AND step = 'mailed' AND lease_owner = ?").run(user, owner).changes > 0);
  }

  /**
   * The deletion's first step: while the deletion is marked or sends its `logout` triggers, the runner that
   * was connected keeps its stream and may answer them (auth.ts), and nothing else; the account is not
   * one the administrator suspended, whose runner was refused already. The user, or null.
   */
  leavingTokenUser(token: string): string | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = this.#db
      .prepare(
        `SELECT t.user_id FROM workspace_tokens t JOIN users u ON u.id = t.user_id JOIN account_deletions d ON d.user_id = u.id
         WHERE t.hash = ? AND u.suspended_at IS NULL AND d.step IN ('marked', 'logout')`,
      )
      .get(hashSecret(token)) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  /** hasWorkspaceToken, or the stream of a runner that may still answer the deletion's `logout` triggers. */
  holdsStream(userId: string, tokenHash: string): boolean {
    if (this.hasWorkspaceToken(userId, tokenHash)) return true;
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM workspace_tokens t JOIN users u ON u.id = t.user_id JOIN account_deletions d ON d.user_id = u.id
           WHERE t.user_id = ? AND t.hash = ? AND u.suspended_at IS NULL AND d.step IN ('marked', 'logout')`,
        )
        .get(userId, tokenHash),
    );
  }

  /**
   * The retired handles of the last 12 months, and those `kept` lists that the table lacks
   * taken into it: a copy outside the database (deletions.ts, the file `retired-handles`), so that a
   * database restored from a backup older than a deletion still knows the handle and the start
   * deletes the account it brought back. Returns what the table holds then, for the copy.
   */
  mergeRetired(kept: readonly { hash: string; retiredAt: string }[]): { hash: string; retiredAt: string }[] {
    const since = this.#iso(-RETIRED_KEEP_MS);
    return transaction(this.#db, () => {
      const add = this.#db.prepare('INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT (hash) DO UPDATE SET retired_at = MAX(retired_at, excluded.retired_at)');
      for (const row of kept) if (/^[0-9a-f]{64}$/.test(row.hash) && row.retiredAt > since) add.run(row.hash, row.retiredAt);
      const rows = this.#db.prepare('SELECT hash, retired_at FROM retired_handles WHERE retired_at > ? ORDER BY hash').all(since) as { hash: string; retired_at: string }[];
      return rows.map((r) => ({ hash: r.hash, retiredAt: r.retired_at }));
    });
  }

  /**
   * Accounts whose handle is retired and that are not being deleted: a backup brought them back. The
   * hub's start deletes them again: only an account made before its handle was retired (one made
   * after is a new person's: a line of a file from another server with the same secret, or an old
   * line, deletes nothing), and only by a retirement of the last 12 months.
   */
  restoredAccounts(): string[] {
    const key = this.#retiredKey;
    if (!key) return [];
    const since = this.#iso(-RETIRED_KEEP_MS);
    const retired = this.#db.prepare('SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ? AND retired_at > ?');
    const users = this.#db
      .prepare('SELECT u.id, u.created_at FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) ORDER BY u.id')
      .all() as { id: string; created_at: string }[];
    return users.filter((u) => retired.get(retiredHash(key, u.id), since, u.created_at)).map((u) => u.id);
  }

  /**
   * At the start: marks an account a restored backup brought back as being deleted, without a
   * mail (its person asked once already), and with its page accounts that have no other manager.
   */
  markRestored(user: string): string[] {
    const result = this.beginDeletion(user, { by: 'admin', pageAccounts: 'all' });
    if (!result.ok) return [];
    for (const id of result.accounts) this.#db.prepare('UPDATE account_deletions SET mail_to = NULL, language = NULL WHERE user_id = ?').run(id);
    return result.accounts;
  }

  /**
   * The machine whose provisioner's last inventory names a workspace of `handle` (running,
   * stopped, or volumes waiting for their day); null when none does.
   */
  inventoryNames(handle: string): string | null {
    return this.inventoryListing(handle)?.machine ?? null;
  }

  /**
   * Which machine's last inventory names a workspace of
   * `handle`, and when that inventory came; null when none does.
   */
  inventoryListing(handle: string): { machine: string; reportedAt: string | null } | null {
    const row = this.#db
      .prepare(
        `SELECT p.machine, p.reported_at FROM provisioners p, json_each(CASE WHEN p.inventory IS NOT NULL AND json_valid(p.inventory) THEN p.inventory ELSE '{}' END, '$.workspaces') w
         WHERE json_extract(w.value, '$.handle') = ? ORDER BY p.machine LIMIT 1`,
      )
      .get(handle) as { machine: string; reported_at: string | null } | undefined;
    return row ? { machine: row.machine, reportedAt: row.reported_at } : null;
  }

  /**
   * The machine (and its last report) whose inventory is the only reason that `handle` is taken: a
   * workspace of that name is listed, and no account, deletion, entry or invitation holds it. Null
   * otherwise.
   */
  listedOnly(handle: string): { machine: string; reportedAt: string | null } | null {
    if (this.handleProblem(handle) !== 'taken' || this.handleProblem(handle, { takeListed: true }) !== null) return null;
    return this.inventoryListing(handle);
  }

  /** The workspaces that wait for the administrator to remove them, oldest first. */
  workspaceRemovals(): WorkspaceRemoval[] {
    const rows = this.#db.prepare('SELECT handle, deleted_at, since, until, reason FROM workspace_removals ORDER BY since, handle').all() as {
      handle: string;
      deleted_at: string;
      since: string;
      until: string;
      reason: string;
    }[];
    return rows.map((r) => ({ handle: r.handle, deletedAt: r.deleted_at, since: r.since, until: r.until, reason: r.reason }));
  }

  /** The workspace waits for the administrator to remove it. False when it waited already. */
  addWorkspaceRemoval(removal: Omit<WorkspaceRemoval, 'since'>): boolean {
    return (
      this.#db
        .prepare('INSERT INTO workspace_removals (handle, deleted_at, since, until, reason) VALUES (?, ?, ?, ?, ?) ON CONFLICT (handle) DO NOTHING')
        .run(removal.handle, removal.deletedAt, this.#iso(), removal.until, removal.reason).changes > 0
    );
  }

  /** An administrator says the workspace is removed (or the provisioner removed it after all). */
  endWorkspaceRemoval(handle: string): boolean {
    return this.#db.prepare('DELETE FROM workspace_removals WHERE handle = ?').run(handle).changes > 0;
  }

  // --- open sign-ups -----------------------------------------

  /**
   * What the open sign-ups of the last day hold against one more from `client` to `address` (both
   * HMACs): null when it may go, or which limit refuses it, with when it opens.
   */
  openSignupRefusal(client: string, address: string, limits: { perDay: number; perClient: number; againAfterMs: number }, now = this.#now()): { limit: 'day' | 'client' | 'address'; retryAfterMs: number } | null {
    const day = new Date(now - 24 * 60 * 60_000).toISOString();
    this.#db.prepare('DELETE FROM open_signups WHERE at <= ?').run(day);
    const recent = this.#db.prepare('SELECT MAX(at) AS at FROM open_signups WHERE address = ? AND at > ?').get(address, new Date(now - limits.againAfterMs).toISOString()) as { at: string | null };
    if (recent.at) return { limit: 'address', retryAfterMs: Date.parse(recent.at) + limits.againAfterMs - now };
    const opens = (rows: { at: string }[], max: number): number | null => (rows.length >= max ? Date.parse(rows[rows.length - max]!.at) + 24 * 60 * 60_000 - now : null);
    const fromClient = this.#db.prepare('SELECT at FROM open_signups WHERE client = ? ORDER BY at').all(client) as { at: string }[];
    const clientWait = opens(fromClient, limits.perClient);
    if (clientWait !== null) return { limit: 'client', retryAfterMs: clientWait };
    const all = this.#db.prepare('SELECT at FROM open_signups ORDER BY at').all() as { at: string }[];
    const dayWait = opens(all, limits.perDay);
    if (dayWait !== null) return { limit: 'day', retryAfterMs: dayWait };
    return null;
  }

  /** Counts one open sign-up's code request. */
  countOpenSignup(client: string, address: string, now = this.#now()): void {
    this.#db.prepare('INSERT INTO open_signups (at, client, address) VALUES (?, ?, ?)').run(new Date(now).toISOString(), client, address);
  }
}

/** A second check where a name is stored: a name that breaks the rules for names never gets in. */
function assertDisplayName(name: string): void {
  const check = checkDisplayName(name);
  if (!check.ok || check.name !== name) throw new Error(`not a valid display name: ${check.ok ? 'not tidied' : check.message}`);
}

export function handleProblemMessage(handle: string, problem: HandleProblem): string {
  switch (problem) {
    case 'invalid':
      return `"${handle}" is not a valid handle: use 1 to 40 lowercase letters, digits, "_" and "-", starting with a letter or digit`;
    case 'reserved':
      return `"${handle}" is reserved`;
    case 'taken':
      return `the handle "${handle}" is already taken`;
  }
}
