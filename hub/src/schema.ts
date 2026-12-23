// The hub's database: the tables a new hub.sqlite is made with and the steps that bring every
// database from there to the version this code works with; migrate() in accounts.ts takes them.
//
// The schema has a version (`PRAGMA user_version`). A new database is made with SCHEMA, which is
// version LOWEST_SCHEMA_VERSION, and then takes the steps in MIGRATIONS as a database at that
// version or later does: each step once, in order, in its own transaction, so that both end up the
// same. A database older than LOWEST_SCHEMA_VERSION is refused.
//
// A change to the schema is a step: append it to MIGRATIONS (SCHEMA stays as it is) and bring the
// kept text of the schema in line (hub/test/fixtures/hub-schema.sql, which migration.test.ts
// compares a new database with; `vitest run -u` on that test writes it).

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
  // 51: a job's result that its owner put away on the tile (jobs.put_away_at, when), so that it
  // stays away on every page of the account. Runs from before keep showing as they did.
  `
  ALTER TABLE jobs ADD COLUMN put_away_at TEXT;
  `,
  // 52: sign-in through an identity provider (oidc.ts). account_identities: one row per identity an
  // account added, tied to it by the provider's issuer and its subject for the person and by nothing
  // else; provider is the id in OIDC_FILE it came through, which names it in the settings and says
  // whether it is available. An account has at most one per provider. They go with the account
  // (ON DELETE CASCADE), and a new password deletes them.
  `
  CREATE TABLE account_identities (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider     TEXT NOT NULL,
    issuer       TEXT NOT NULL,
    subject      TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT,
    UNIQUE (issuer, subject),
    UNIQUE (user_id, provider)
  ) STRICT;
  `,
  // 53: the mailbox a person connected for their assistant (mailboxes.ts): the server's name, when
  // the runner took it, and when the server last refused its user name or password. Never the user
  // name or the password, which only the runner holds. It goes with the account (ON DELETE CASCADE).
  `
  CREATE TABLE mailboxes (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    server     TEXT NOT NULL,
    set_at     TEXT NOT NULL,
    refused_at TEXT
  ) STRICT;
  `,
  // 54: the notices panel (notices.ts). notice_seen: per account the entries it saw in the open panel
  // and those it dismissed, by the entry's key; it goes with the account (ON DELETE CASCADE), and the
  // rows of entries that are listed no more go 30 days after they were written. audience_lists and
  // instance_shares: when the share began (shared_at); a share from before has none and is no news.
  `
  CREATE TABLE notice_seen (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key          TEXT NOT NULL,
    seen_at      TEXT,
    dismissed_at TEXT,
    PRIMARY KEY (user_id, key)
  ) STRICT;
  ALTER TABLE audience_lists ADD COLUMN shared_at TEXT;
  ALTER TABLE instance_shares ADD COLUMN shared_at TEXT;
  `,
  // 55: the boards that live on the hub whose board.json may still hold the shape from before folders
  // (a main tile with `subTiles`): every account of the mode `hub` at this step. The hub's start writes
  // each such board with folders (hub-board.ts, foldersOnHub) and takes its row away once that is
  // done, so that a start after an interrupted one goes on with the rest and a later start reads none.
  `
  CREATE TABLE board_folders_due (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE
  ) STRICT;
  INSERT INTO board_folders_due (user_id) SELECT id FROM users WHERE workspace_mode = 'hub';
  `,
  // 56: a tile's lines on the phone (line-tells.ts). tile_phone: one row per person and tile they
  // switched on (`widget` is a name of their own or `@owner/name`), since when; when the hub looks
  // at the tile's lines next (`next_at`, ms, NULL while nothing is ahead), the lines it handled while
  // they live (`seen`, a JSON list of { text, from, until }, sent or not), how many it sent on the
  // person's day `day`, and the day a cap held a line back (`held`). The hub keeps no line here: it
  // reads them when they are due. It goes with the account (ON DELETE CASCADE).
  `
  CREATE TABLE tile_phone (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget  TEXT NOT NULL,
    since   TEXT NOT NULL,
    next_at INTEGER,
    seen    TEXT NOT NULL DEFAULT '[]',
    day     TEXT NOT NULL DEFAULT '',
    sent    INTEGER NOT NULL DEFAULT 0,
    held    TEXT,
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  CREATE INDEX tile_phone_due ON tile_phone (next_at) WHERE next_at IS NOT NULL;
  CREATE INDEX tile_phone_by_widget ON tile_phone (widget);
  `,
  // 57: a daily routine's schedule has a list of times (routines.ts): its one `time` becomes `times`
  // with that one time, in the schedule and in what the user allowed (`allowed`, JSON with a
  // schedule). Every other value stays as it was.
  `
  UPDATE routines SET schedule = json_remove(json_set(schedule, '$.times', json_array(schedule ->> '$.time')), '$.time')
    WHERE json_valid(schedule) AND schedule ->> '$.kind' = 'daily' AND json_type(schedule, '$.time') = 'text';
  UPDATE routines SET allowed = json_remove(json_set(allowed, '$.schedule.times', json_array(allowed ->> '$.schedule.time')), '$.schedule.time')
    WHERE json_valid(allowed) AND allowed ->> '$.schedule.kind' = 'daily' AND json_type(allowed, '$.schedule.time') = 'text';
  `,
  // 58: accounts without the builder. users.builder_off_at: since when an administrator switched the
  // builder off for this person (NULL: on, every account until now). hub_settings: the one row of
  // what administrators set in the page; new_builder_off = 1 starts every new person without it.
  // chat_runs.sent_by: the person who sent a run's message while acting for a page account (NULL:
  // the account's own person, or no message), so that switching that person's builder off finds it.
  `
  ALTER TABLE users ADD COLUMN builder_off_at TEXT;
  ALTER TABLE chat_runs ADD COLUMN sent_by TEXT;
  CREATE TABLE hub_settings (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    new_builder_off INTEGER NOT NULL DEFAULT 0 CHECK (new_builder_off IN (0, 1))
  ) STRICT;
  INSERT INTO hub_settings (id) VALUES (1);
  `,
  // 59: a tile is shared with everyone only by a proposal through the hub's account at the gallery's
  // host. gallery_proposals.replaced_by: the proposal that replaced a sent one, whose pull request the hub
  // closed when it sent the new one (NULL for every other, every one until now). gallery_contributions,
  // the record of the consents given with the download there was before, is written no more; its rows
  // stay, as the record of those consents.
  `
  ALTER TABLE gallery_proposals ADD COLUMN replaced_by TEXT;
  `,
  // 60: a tile's instructions for the assistant that the person switched off (playbooks.ts): one row
  // per person and tile, with the text they read and its SHA-256, so that they can read it while it is
  // off and switch exactly that on again; `pending` is 1 while the workspace still holds the file (the
  // switch is on its way, or waits for the workspace), and the assistant starts no run meanwhile;
  // `rewritten` is 1 once the builder wrote the file again while it was off. A tile's instructions
  // that are on have no row. The row goes with its tile and with the account (ON DELETE CASCADE).
  `
  CREATE TABLE playbook_consents (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    sha256     TEXT NOT NULL,
    text       TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    pending    INTEGER NOT NULL CHECK (pending IN (0, 1)),
    rewritten  INTEGER NOT NULL DEFAULT 0 CHECK (rewritten IN (0, 1)),
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  `,
  // 61: a tile's instructions for the assistant that came with a take or an update of an idea of the
  // product's gallery (playbooks.ts): one row per person and tile, with the idea and its version they
  // came from, the text the person was shown and its SHA-256, and when the person said yes to it (NULL
  // while they said no and have not switched it on since). Whether it is followed stays as step 60
  // keeps it: a row there is a playbook that is off. `stopped` says why the hub switched it off by
  // itself ('dropped': the gallery no longer lists the idea; 'hidden': an administrator hid it), at
  // `stopped_at`; NULL otherwise. The row goes with its tile and with the account.
  `
  CREATE TABLE taken_playbooks (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    entry      TEXT NOT NULL,
    version    INTEGER NOT NULL,
    sha256     TEXT NOT NULL,
    text       TEXT NOT NULL,
    agreed_at  TEXT,
    stopped    TEXT CHECK (stopped IN ('dropped', 'hidden')),
    stopped_at TEXT,
    PRIMARY KEY (user_id, widget)
  ) STRICT;
  CREATE INDEX taken_playbooks_by_entry ON taken_playbooks (entry);
  `,
  // 62: what a project of packages' contract declares, as the runner read it from the installed
  // package and the hub checked it again with the same rules (rules/project-settings.ts,
  // rules/project-commands.ts). contract_json: the reading itself, for the lock it was read from
  // ({ lock, found, problem, settingsProblem, commandsProblem }); settings_json: the
  // declared [settings] in the rules' form, NULL when none are declared or they were refused;
  // commands_offered_json: the [assistant] commands the package offers, each with its digest, and
  // what its exit codes mean, NULL when none. All NULL until a runner reports a reading, for a
  // repository, and again when the record moves to another lock.
  `
  ALTER TABLE workspace_projects ADD COLUMN contract_json TEXT;
  ALTER TABLE workspace_projects ADD COLUMN settings_json TEXT;
  ALTER TABLE workspace_projects ADD COLUMN commands_offered_json TEXT;
  `,
  // 63: a project's settings, the values (project-settings.ts). project_settings: what the person set
  // for each setting its package's contract declares (value, as the environment gets it), the entry as
  // it was declared then (declared, JSON: a consent switch whose entry changed starts off again), how
  // and when (how: 'person', a proposal the person set, or 'reset' with value NULL when an update of
  // the package sent it back to its default, reset_for naming that package and version). A setting
  // without a row has its default. project_setting_proposals: what a builder's or an assistant's run
  // suggests for one setting, at most one waiting per setting (made here; nothing proposes yet).
  // Both go with their project, and with it with the account. project_settings_versions: the version
  // of the list the runner is sent, up with every change. workspace_projects.settings_saved_at: when
  // the person first saved the settings, NULL while never.
  `
  CREATE TABLE project_settings (
    user_id   TEXT NOT NULL,
    project   TEXT NOT NULL,
    name      TEXT NOT NULL,
    value     TEXT,
    declared  TEXT NOT NULL,
    how       TEXT NOT NULL CHECK (how IN ('person', 'proposal:builder', 'proposal:assistant', 'reset')),
    set_at    TEXT NOT NULL,
    reset_for TEXT,
    PRIMARY KEY (user_id, project, name),
    FOREIGN KEY (user_id, project) REFERENCES workspace_projects (user_id, name) ON DELETE CASCADE,
    CHECK ((how = 'reset') = (value IS NULL))
  ) STRICT;
  CREATE TABLE project_setting_proposals (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    project     TEXT NOT NULL,
    name        TEXT NOT NULL,
    value       TEXT NOT NULL,
    by_whom     TEXT NOT NULL CHECK (by_whom IN ('builder', 'assistant')),
    run         TEXT,
    proposed_at TEXT NOT NULL,
    UNIQUE (user_id, project, name),
    FOREIGN KEY (user_id, project) REFERENCES workspace_projects (user_id, name) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE project_settings_versions (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    version INTEGER NOT NULL
  ) STRICT;
  ALTER TABLE workspace_projects ADD COLUMN settings_saved_at TEXT;
  `,
  // 64: the routine that arranges its person's board each morning (arranged.ts). routines.arranges: 1
  // for at most one routine of a person, which only a session marks (routines-api.ts); marking one takes
  // the mark off the others. 0 for every other, every one until now. The day's order it makes is kept in
  // the person's data.sqlite, not here.
  `
  ALTER TABLE routines ADD COLUMN arranges INTEGER NOT NULL DEFAULT 0 CHECK (arranges IN (0, 1));
  `,
  // 65: notifications on a person's own devices, the channel `device` (devices.ts, web-push.ts).
  // devices: one row per browser on a device that the person allowed notifications on: the push
  // service's address for it (`endpoint`, unique) and its keys (`p256dh`, `auth`), which never go
  // back to the page; a label of its browser and system, when it was allowed, and when a message last
  // reached its push service. device_outbox: a message that waits to go to one device (`body`, JSON
  // of what it says; the number on the icon is read when it goes), with the account's Topic for its
  // kind, its tries, when it is due, and `sending` while a push service may have it; `notify` 1 when
  // the board is told that it could not go. channel_links takes `device` too, for the account's
  // switch of what the assistant tells (its row is there while the account has a device). All go
  // with the account (ON DELETE CASCADE), the outbox's rows with their device.
  `
  CREATE TABLE channel_links_65 (
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel   TEXT NOT NULL CHECK (channel IN ('telegram', 'mail', 'device')),
    chat_id   TEXT,
    assistant INTEGER NOT NULL DEFAULT 0,
    since     TEXT NOT NULL,
    PRIMARY KEY (user_id, channel)
  ) STRICT;
  INSERT INTO channel_links_65 (user_id, channel, chat_id, assistant, since) SELECT user_id, channel, chat_id, assistant, since FROM channel_links;
  DROP TABLE channel_links;
  ALTER TABLE channel_links_65 RENAME TO channel_links;
  CREATE UNIQUE INDEX channel_links_by_chat ON channel_links (channel, chat_id) WHERE chat_id IS NOT NULL;
  CREATE TABLE devices (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    label      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_ok    TEXT
  ) STRICT;
  CREATE INDEX devices_by_user ON devices (user_id);
  CREATE TABLE device_outbox (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device    TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
    topic     TEXT NOT NULL,
    body      TEXT NOT NULL,
    notify    INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1)),
    queued_at INTEGER NOT NULL,
    tries     INTEGER NOT NULL DEFAULT 0,
    due_at    INTEGER NOT NULL,
    sending   INTEGER NOT NULL DEFAULT 0 CHECK (sending IN (0, 1))
  ) STRICT;
  CREATE INDEX device_outbox_due ON device_outbox (due_at) WHERE sending = 0;
  CREATE INDEX device_outbox_by_device ON device_outbox (device);
  `,
  // 66: a notification when something starts to wait for the person (device-waits.ts).
  // channel_links.waits: on the row of `device` only, the account's switch "When something waits for
  // me": 0 off; 1 on, and what waits now is old news (not yet looked at: the next look keeps it as
  // told, without a notification); 2 on. 1 for every row (the switch is on with the first device).
  // device_waits: per account the keys of the bell's Waiting entries the hub saw, since when
  // (began_at, ms) and whether its devices were told (told); a key that no longer waits goes at the next
  // look. They go with the account (ON DELETE CASCADE).
  `
  ALTER TABLE channel_links ADD COLUMN waits INTEGER NOT NULL DEFAULT 1 CHECK (waits IN (0, 1, 2));
  CREATE TABLE device_waits (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key      TEXT NOT NULL,
    began_at INTEGER NOT NULL,
    told     INTEGER NOT NULL CHECK (told IN (0, 1)),
    PRIMARY KEY (user_id, key)
  ) STRICT;
  `,
  // 67: apps with access (oauth-store.ts, mcp-api.ts): the hub as the authorization server of its own
  // MCP endpoint. oauth_clients: an app as it identified itself, by a metadata document at its
  // https address (`metadata`, kept an hour, fetched_at) or by registering (`registered`; a public
  // one's id follows from its metadata, metadata_hash, so that the same registration makes nothing
  // new; one with a secret keeps the secret's SHA-256); it names no account. oauth_grants: what a
  // person allowed an app, with the app's name and the host it returns to as the person saw them, the
  // scope, and whether its refresh token rotates (1 for an app without a secret). oauth_codes: an
  // authorization code as its SHA-256, with the challenge it must be redeemed with; kept until it
  // expires with the grant it made (grant_id), so that a second use ends that grant. oauth_tokens:
  // access and refresh tokens as their SHA-256; used_at is when a rotating refresh token was
  // exchanged. Grants and codes go with the account, tokens with their grant (ON DELETE CASCADE); a
  // new password deletes the account's grants and codes. No table names oauth_clients by a foreign
  // key: a client goes when no grant names it. chat_messages.app: the name of the app a person's
  // message came through, NULL for every other.
  `
  CREATE TABLE oauth_clients (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('metadata', 'registered')),
    name          TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,
    auth_method   TEXT NOT NULL CHECK (auth_method IN ('none', 'client_secret_basic', 'client_secret_post')),
    secret_hash   TEXT,
    metadata_hash TEXT,
    fetched_at    INTEGER,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER NOT NULL,
    CHECK ((auth_method = 'none') = (secret_hash IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX oauth_clients_by_metadata ON oauth_clients (metadata_hash) WHERE metadata_hash IS NOT NULL;
  CREATE TABLE oauth_grants (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_id     TEXT NOT NULL,
    client_name   TEXT NOT NULL,
    redirect_host TEXT NOT NULL,
    scope         TEXT NOT NULL,
    rotates       INTEGER NOT NULL CHECK (rotates IN (0, 1)),
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
  ) STRICT;
  CREATE INDEX oauth_grants_by_user ON oauth_grants (user_id);
  CREATE INDEX oauth_grants_by_client ON oauth_grants (client_id);
  CREATE TABLE oauth_codes (
    hash          TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_id     TEXT NOT NULL,
    client_name   TEXT NOT NULL,
    redirect_uri  TEXT NOT NULL,
    redirect_host TEXT NOT NULL,
    challenge     TEXT NOT NULL,
    scope         TEXT NOT NULL,
    rotates       INTEGER NOT NULL CHECK (rotates IN (0, 1)),
    expires_at    INTEGER NOT NULL,
    grant_id      TEXT
  ) STRICT;
  CREATE INDEX oauth_codes_by_user ON oauth_codes (user_id);
  CREATE TABLE oauth_tokens (
    hash       TEXT PRIMARY KEY,
    grant_id   TEXT NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  ) STRICT;
  CREATE INDEX oauth_tokens_by_grant ON oauth_tokens (grant_id);
  ALTER TABLE chat_messages ADD COLUMN app TEXT;
  `,
  // 68: a tile shared with one person (sharing.ts). person_shares: whom the owner shares a widget with
  // by handle, without a list, and what that person may do; it goes with either account. A hub that
  // does not know the table admits nobody by it. shared_titles: for each tile of another account on a
  // person's board, the title it had when the board last showed it (JSON: the manifest's `title`, and
  // that of `en` and `de`), so that the board can still name a tile whose share ended. It is written
  // only while the person may see the tile, and goes when the tile leaves their board, and with
  // either account.
  `
  CREATE TABLE person_shares (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    access    TEXT NOT NULL CHECK (access IN ('view', 'edit')),
    shared_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;
  CREATE INDEX person_shares_by_person ON person_shares (person_id);
  CREATE TABLE shared_titles (
    viewer_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    title     TEXT NOT NULL,
    PRIMARY KEY (viewer_id, owner_id, widget)
  ) STRICT;
  CREATE INDEX shared_titles_by_owner ON shared_titles (owner_id);
  `,
  // 69: questions to the people who have a tile (asks.ts). asks: a question about one tile, by the one
  // who asked it: its text and answers (JSON, the first is the yes), after how many of them it is
  // settled (`need`; 0: once everyone has answered), when it ends by itself (`until_at`; `timed`: the
  // asker gave that time), and how it ended; `gone` counts those who cannot answer any more, without a
  // name. With a change of the tile's contents: the change (JSON, rules/item-change.ts), what stood in
  // its place when the question was sent, and what became of it. ask_people: whom it was sent to, how
  // often, and their answer. Both go with the tile's owner and with the asker, a person's row with their
  // account. ask_sent: who was asked by whom within the last day, for the limits, without the question.
  // ask_tile_stops and ask_person_stops: the tiles and the people a person wants no more questions from.
  `
  CREATE TABLE asks (
    id        TEXT PRIMARY KEY,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    asker_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    text      TEXT NOT NULL,
    answers   TEXT NOT NULL,
    need      INTEGER NOT NULL CHECK (need >= 0),
    asked_at  TEXT NOT NULL,
    until_at  TEXT NOT NULL,
    timed     INTEGER NOT NULL CHECK (timed IN (0, 1)),
    ended_at  TEXT,
    ending    TEXT CHECK (ending IN ('settled', 'short', 'time', 'closed')),
    gone      INTEGER NOT NULL DEFAULT 0,
    change    TEXT,
    place     TEXT,
    entered   TEXT,
    CHECK ((ended_at IS NULL) = (ending IS NULL))
  ) STRICT;
  CREATE INDEX asks_by_tile ON asks (owner_id, widget);
  CREATE INDEX asks_by_asker ON asks (asker_id);
  CREATE INDEX asks_open ON asks (until_at) WHERE ended_at IS NULL;
  CREATE INDEX asks_ended ON asks (ended_at) WHERE ended_at IS NOT NULL;
  CREATE TABLE ask_people (
    ask_id      TEXT NOT NULL REFERENCES asks (id) ON DELETE CASCADE,
    person_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    times       INTEGER NOT NULL DEFAULT 1,
    asked_at    TEXT NOT NULL,
    answer      INTEGER,
    answered_at TEXT,
    PRIMARY KEY (ask_id, person_id)
  ) STRICT;
  CREATE INDEX ask_people_by_person ON ask_people (person_id);
  CREATE TABLE ask_sent (
    send      TEXT NOT NULL,
    asker_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at        TEXT NOT NULL,
    PRIMARY KEY (send, person_id)
  ) STRICT;
  CREATE INDEX ask_sent_by_asker ON ask_sent (asker_id, at);
  CREATE INDEX ask_sent_by_person ON ask_sent (person_id);
  CREATE TABLE ask_tile_stops (
    id        TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    at        TEXT NOT NULL,
    UNIQUE (person_id, owner_id, widget)
  ) STRICT;
  CREATE INDEX ask_tile_stops_by_tile ON ask_tile_stops (owner_id, widget);
  CREATE TABLE ask_person_stops (
    id        TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asker_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at        TEXT NOT NULL,
    UNIQUE (person_id, asker_id)
  ) STRICT;
  CREATE INDEX ask_person_stops_by_asker ON ask_person_stops (asker_id);
  `,
  // 70: when a person last looked at a tile that others may change (tile-news.ts), their own or one
  // shared with them, so that the tile can say what others changed since; `quiet`: they do not want it
  // to. Shown to nobody, the tile's owner included. It goes with the share, the tile and either account.
  `
  CREATE TABLE tile_looks (
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    looked_at TEXT NOT NULL,
    quiet     INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1)),
    PRIMARY KEY (person_id, owner_id, widget)
  ) STRICT;
  CREATE INDEX tile_looks_by_tile ON tile_looks (owner_id, widget);
  `,
  // 71: what must fit, a person's rules (fits.ts). `rule`: the rule as JSON (rules/fits.ts). `tiles`: for
  // each tile it reads, its title, its owner's name and the `dataVersion` it had when the rule was made
  // (JSON). `watched` 0: an assistant's proposal, which the person has not allowed. `result`: what its last
  // check found (JSON, null before the first and while it is off). `known`: the day of the last check that
  // could be made, and the hashes of the entries that did not fit then (JSON). `hidden`: the hashes of those
  // the person hid (JSON). `later`: until when they put its line off. `news`: since when its line has
  // something new to tell. They are the account's alone and go with it.
  `
  CREATE TABLE fit_rules (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    rule         TEXT NOT NULL,
    tiles        TEXT NOT NULL,
    watched      INTEGER NOT NULL CHECK (watched IN (0, 1)),
    enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    proposed_run TEXT,
    replaces     TEXT,
    created_at   TEXT NOT NULL,
    result       TEXT,
    known        TEXT,
    hidden       TEXT NOT NULL DEFAULT '[]',
    later        TEXT,
    news         TEXT
  ) STRICT;
  CREATE INDEX fit_rules_by_user ON fit_rules (user_id);
  `,
  // 72: questions prepared by an assistant, the one reminder, and questions in Telegram (asks.ts,
  // channels.ts). ask_prepared: a question a run wrote for its person (`asker_id`), about the tile
  // `widget` of `owner_id`, sent to nobody; ask_prepared_people: whom it would go to. `run`, and
  // `routine_id` and `routine_title` for a routine's: where it came from. `ask_id`: the question it
  // became, once the person pressed for that; before, it is null, and a prepared question the person
  // does not want is deleted. ask_people.remind_at: when whoever has not answered is reminded, null
  // when never (or no more); `reminded_at`: when they were. channel_links.asks: the switch "Questions
  // from people I share tiles with", for `telegram` 0 or 1, for `device` with the values of `waits`,
  // whose choice it takes over; nothing reads it for `mail`. telegram_outbox.ask: the row is a question
  // to be answered there, or a prepared one, whose words are made when it is sent. All of it goes with
  // the accounts.
  `
  CREATE TABLE ask_prepared (
    id            TEXT PRIMARY KEY,
    asker_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget        TEXT NOT NULL,
    text          TEXT NOT NULL,
    answers       TEXT NOT NULL,
    need          INTEGER NOT NULL,
    until_at      TEXT,
    change        TEXT,
    run           TEXT NOT NULL,
    routine_id    TEXT,
    routine_title TEXT,
    made_at       TEXT NOT NULL,
    ask_id        TEXT UNIQUE REFERENCES asks (id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX ask_prepared_by_asker ON ask_prepared (asker_id);
  CREATE INDEX ask_prepared_by_tile ON ask_prepared (owner_id, widget);
  CREATE TABLE ask_prepared_people (
    prepared_id TEXT NOT NULL REFERENCES ask_prepared (id) ON DELETE CASCADE,
    person_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (prepared_id, person_id)
  ) STRICT;
  CREATE INDEX ask_prepared_people_by_person ON ask_prepared_people (person_id);
  ALTER TABLE ask_people ADD COLUMN remind_at TEXT;
  ALTER TABLE ask_people ADD COLUMN reminded_at TEXT;
  CREATE INDEX ask_people_to_remind ON ask_people (remind_at) WHERE remind_at IS NOT NULL;
  ALTER TABLE channel_links ADD COLUMN asks INTEGER NOT NULL DEFAULT 1 CHECK (asks IN (0, 1, 2));
  UPDATE channel_links SET asks = waits WHERE channel = 'device';
  ALTER TABLE telegram_outbox ADD COLUMN ask TEXT;
  `,
  // 73: how each of a person's assistants should be, in the person's own words (notes-api.ts). notes_set
  // is the key of the tile or folder whose chat it is, as that chat's notes have it, and '' the board's.
  // The assistants' notes themselves are files of the workspace and never here.
  `
  CREATE TABLE assistant_wishes (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    notes_set  TEXT NOT NULL,
    text       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, notes_set)
  ) STRICT;
  `,
  // 74: the routine that goes through its person's assistants' notes and suggests what to tidy
  // (chat.ts, TIDY_PARAGRAPH). routines.tidies: 1 for that one routine, 0 for every other; only a
  // session sets it.
  `
  ALTER TABLE routines ADD COLUMN tidies INTEGER NOT NULL DEFAULT 0 CHECK (tidies IN (0, 1));
  `,
  // 75: single notes that a person shows to others (entry-shares.ts). entry_shares: that `person_id` may
  // see the entry `entry` of `owner_id`'s notes, a page's head (`p-…`) or a fact (`f-…`), in the words whose
  // hash is `sha`, and since when. The words are no part of it: a copy of them stands in the owner's
  // data.sqlite (shown_notes), and a right without its copy shows nothing. entry_share_people: what a
  // person answered to being shown notes by this owner: `asked` (not yet), `yes`, or `never` (nothing from
  // this person). Both go with either account. A hub that does not know the tables shows nobody anything.
  `
  CREATE TABLE entry_shares (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    entry     TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    sha       TEXT NOT NULL,
    since     TEXT NOT NULL,
    PRIMARY KEY (owner_id, entry, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;
  CREATE INDEX entry_shares_by_person ON entry_shares (person_id, owner_id);
  CREATE TABLE entry_share_people (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    answer    TEXT NOT NULL CHECK (answer IN ('asked', 'yes', 'never')),
    asked_at  TEXT NOT NULL,
    PRIMARY KEY (owner_id, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;
  CREATE INDEX entry_share_people_by_person ON entry_share_people (person_id);
  `,
  // 76: indexes of the rows that are live, for the statements that run on a timer or for one account.
  // Those rows are few whatever the server holds, while the tables grow with every account. All but one
  // are partial: SQLite takes such an index only for a statement that says the same in its own WHERE.
  // routines_due takes the place of the one on (enabled, next_run), by which SQLite also answered every
  // question about one account's enabled routines, reading those of all accounts for it.
  // query-plans.test.ts holds the hub's timers to such indexes.
  // routines_due: the routines that come due. routines_waiting: those that wait behind another one's run.
  // chat_runs_running: the runs that go on, by when their runner was last heard. chat_runs_going: these and
  // those that wait, in their order. project_requests_applying: the changes of projects being carried out.
  // users_suspended: whom an administrator suspended. sessions_acting: the sessions that act for a page
  // account, for when that account goes (the foreign key looks them up too). share_log_by_handle: the lines
  // that name a person, which go with that person's account. workspace_jobs_live: the jobs that go on, and
  // the creates whose runner has not come yet. ask_sent_by_time: what is older than a day. asks_to_enter:
  // the settled questions whose change is still to be entered. given_files_to_expire: the chat's files that
  // are still kept.
  `
  DROP INDEX routines_due;
  CREATE INDEX routines_due ON routines (next_run) WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL;
  CREATE INDEX routines_waiting ON routines (user_id) WHERE waiting_since IS NOT NULL;
  CREATE INDEX chat_runs_running ON chat_runs (last_event_at) WHERE status = 'running';
  CREATE INDEX chat_runs_going ON chat_runs (seq) WHERE status IN ('queued', 'running');
  CREATE INDEX project_requests_applying ON project_requests (user_id) WHERE status = 'applying';
  CREATE INDEX users_suspended ON users (suspended_at) WHERE suspended_at IS NOT NULL;
  CREATE INDEX sessions_acting ON sessions (acting_as) WHERE acting_as IS NOT NULL;
  CREATE INDEX share_log_by_handle ON share_log (CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END)
    WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END IS NOT NULL;
  CREATE INDEX workspace_jobs_live ON workspace_jobs (created_at) WHERE state NOT IN ('done', 'failed') OR (state = 'done' AND type = 'create' AND ready_at IS NULL);
  CREATE INDEX ask_sent_by_time ON ask_sent (at);
  CREATE INDEX asks_to_enter ON asks (id) WHERE ending = 'settled' AND change IS NOT NULL AND entered IS NULL;
  CREATE INDEX given_files_to_expire ON given_files (expires_at) WHERE kind = 'chat' AND expired = 0 AND expires_at IS NOT NULL;
  `,
];

/** The schema version this code works with. */
export const SCHEMA_VERSION = LOWEST_SCHEMA_VERSION + MIGRATIONS.length;
