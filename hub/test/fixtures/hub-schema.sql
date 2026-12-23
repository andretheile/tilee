-- user_version 76

-- index ask_people_by_person on ask_people
CREATE INDEX ask_people_by_person ON ask_people (person_id);

-- index ask_people_to_remind on ask_people
CREATE INDEX ask_people_to_remind ON ask_people (remind_at) WHERE remind_at IS NOT NULL;

-- index ask_person_stops_by_asker on ask_person_stops
CREATE INDEX ask_person_stops_by_asker ON ask_person_stops (asker_id);

-- index ask_prepared_by_asker on ask_prepared
CREATE INDEX ask_prepared_by_asker ON ask_prepared (asker_id);

-- index ask_prepared_by_tile on ask_prepared
CREATE INDEX ask_prepared_by_tile ON ask_prepared (owner_id, widget);

-- index ask_prepared_people_by_person on ask_prepared_people
CREATE INDEX ask_prepared_people_by_person ON ask_prepared_people (person_id);

-- index ask_sent_by_asker on ask_sent
CREATE INDEX ask_sent_by_asker ON ask_sent (asker_id, at);

-- index ask_sent_by_person on ask_sent
CREATE INDEX ask_sent_by_person ON ask_sent (person_id);

-- index ask_sent_by_time on ask_sent
CREATE INDEX ask_sent_by_time ON ask_sent (at);

-- index ask_tile_stops_by_tile on ask_tile_stops
CREATE INDEX ask_tile_stops_by_tile ON ask_tile_stops (owner_id, widget);

-- index asks_by_asker on asks
CREATE INDEX asks_by_asker ON asks (asker_id);

-- index asks_by_tile on asks
CREATE INDEX asks_by_tile ON asks (owner_id, widget);

-- index asks_ended on asks
CREATE INDEX asks_ended ON asks (ended_at) WHERE ended_at IS NOT NULL;

-- index asks_open on asks
CREATE INDEX asks_open ON asks (until_at) WHERE ended_at IS NULL;

-- index asks_to_enter on asks
CREATE INDEX asks_to_enter ON asks (id) WHERE ending = 'settled' AND change IS NOT NULL AND entered IS NULL;

-- index audience_lists_by_list on audience_lists
CREATE INDEX audience_lists_by_list ON audience_lists (list_id);

-- index channel_links_by_chat on channel_links
CREATE UNIQUE INDEX channel_links_by_chat ON channel_links (channel, chat_id) WHERE chat_id IS NOT NULL;

-- index chat_messages_by_conversation on chat_messages
CREATE INDEX chat_messages_by_conversation ON chat_messages (user_id, conversation, seq);

-- index chat_messages_by_key on chat_messages
CREATE UNIQUE INDEX chat_messages_by_key ON chat_messages (user_id, client_key) WHERE client_key IS NOT NULL;

-- index chat_messages_by_user on chat_messages
CREATE INDEX chat_messages_by_user ON chat_messages (user_id, seq);

-- index chat_runs_by_conversation on chat_runs
CREATE INDEX chat_runs_by_conversation ON chat_runs (user_id, conversation, status, seq);

-- index chat_runs_by_user on chat_runs
CREATE INDEX chat_runs_by_user ON chat_runs (user_id, status, seq);

-- index chat_runs_going on chat_runs
CREATE INDEX chat_runs_going ON chat_runs (seq) WHERE status IN ('queued', 'running');

-- index chat_runs_running on chat_runs
CREATE INDEX chat_runs_running ON chat_runs (last_event_at) WHERE status = 'running';

-- index chat_uploads_by_user on chat_uploads
CREATE INDEX chat_uploads_by_user ON chat_uploads (user_id, created_at);

-- index device_outbox_by_device on device_outbox
CREATE INDEX device_outbox_by_device ON device_outbox (device);

-- index device_outbox_due on device_outbox
CREATE INDEX device_outbox_due ON device_outbox (due_at) WHERE sending = 0;

-- index devices_by_user on devices
CREATE INDEX devices_by_user ON devices (user_id);

-- index entry_share_people_by_person on entry_share_people
CREATE INDEX entry_share_people_by_person ON entry_share_people (person_id);

-- index entry_shares_by_person on entry_shares
CREATE INDEX entry_shares_by_person ON entry_shares (person_id, owner_id);

-- index fit_rules_by_user on fit_rules
CREATE INDEX fit_rules_by_user ON fit_rules (user_id);

-- index gallery_contributions_by_user on gallery_contributions
CREATE INDEX gallery_contributions_by_user ON gallery_contributions (user_id, made_at);

-- index gallery_proposals_by_entry on gallery_proposals
CREATE INDEX gallery_proposals_by_entry ON gallery_proposals (entry_id);

-- index gallery_proposals_by_state on gallery_proposals
CREATE INDEX gallery_proposals_by_state ON gallery_proposals (state);

-- index gallery_proposals_by_user on gallery_proposals
CREATE INDEX gallery_proposals_by_user ON gallery_proposals (user_id, made_at);

-- index given_files_by_key on given_files
CREATE UNIQUE INDEX given_files_by_key ON given_files (user_id, widget, pic_key) WHERE kind = 'widget';

-- index given_files_by_user on given_files
CREATE INDEX given_files_by_user ON given_files (user_id, kind);

-- index given_files_to_expire on given_files
CREATE INDEX given_files_to_expire ON given_files (expires_at) WHERE kind = 'chat' AND expired = 0 AND expires_at IS NOT NULL;

-- index given_log_by_user on given_log
CREATE INDEX given_log_by_user ON given_log (user_id, at);

-- index invites_by_account on invites
CREATE INDEX invites_by_account ON invites (used_by) WHERE used_by IS NOT NULL;

-- index invites_by_id on invites
CREATE UNIQUE INDEX invites_by_id ON invites (id);

-- index job_requests_by_user on job_requests
CREATE INDEX job_requests_by_user ON job_requests (user_id, created_at);

-- index jobs_by_user on jobs
CREATE INDEX jobs_by_user ON jobs (user_id, widget, job, started_at);

-- index jobs_running on jobs
CREATE INDEX jobs_running ON jobs (state) WHERE state = 'running';

-- index library_log_by_user on library_log
CREATE INDEX library_log_by_user ON library_log (user_id, kind, at);

-- index library_versions_by_time on library_versions
CREATE INDEX library_versions_by_time ON library_versions (offered_at);

-- index list_members_by_user on list_members
CREATE INDEX list_members_by_user ON list_members (user_id);

-- index oauth_clients_by_metadata on oauth_clients
CREATE UNIQUE INDEX oauth_clients_by_metadata ON oauth_clients (metadata_hash) WHERE metadata_hash IS NOT NULL;

-- index oauth_codes_by_user on oauth_codes
CREATE INDEX oauth_codes_by_user ON oauth_codes (user_id);

-- index oauth_grants_by_client on oauth_grants
CREATE INDEX oauth_grants_by_client ON oauth_grants (client_id);

-- index oauth_grants_by_user on oauth_grants
CREATE INDEX oauth_grants_by_user ON oauth_grants (user_id);

-- index oauth_tokens_by_grant on oauth_tokens
CREATE INDEX oauth_tokens_by_grant ON oauth_tokens (grant_id);

-- index open_signups_by_time on open_signups
CREATE INDEX open_signups_by_time ON open_signups (at);

-- index page_accounts_made_by_person on page_accounts_made
CREATE INDEX page_accounts_made_by_person ON page_accounts_made (person_id, made_at);

-- index page_managers_by_manager on page_managers
CREATE INDEX page_managers_by_manager ON page_managers (manager_id);

-- index passkeys_by_user on passkeys
CREATE INDEX passkeys_by_user ON passkeys (user_id);

-- index people_answers_by_person on people_answers
CREATE INDEX people_answers_by_person ON people_answers (person_id);

-- index people_marks_by_person on people_marks
CREATE INDEX people_marks_by_person ON people_marks (person_id);

-- index person_shares_by_person on person_shares
CREATE INDEX person_shares_by_person ON person_shares (person_id);

-- index project_requests_applying on project_requests
CREATE INDEX project_requests_applying ON project_requests (user_id) WHERE status = 'applying';

-- index project_requests_user on project_requests
CREATE INDEX project_requests_user ON project_requests (user_id, status, requested_at);

-- index publish_log_by_source on publish_log
CREATE INDEX publish_log_by_source ON publish_log (source_id, kind, at);

-- index publish_log_by_user on publish_log
CREATE INDEX publish_log_by_user ON publish_log (user_id, kind, at);

-- index routine_events_by_key on routine_events
CREATE UNIQUE INDEX routine_events_by_key ON routine_events (user_id, routine_id, event_key) WHERE event_key IS NOT NULL;

-- index routine_events_by_routine on routine_events
CREATE INDEX routine_events_by_routine ON routine_events (user_id, routine_id, at);

-- index routines_by_user on routines
CREATE INDEX routines_by_user ON routines (user_id, created_at);

-- index routines_by_widget on routines
CREATE UNIQUE INDEX routines_by_widget ON routines (user_id, widget) WHERE widget IS NOT NULL;

-- index routines_due on routines
CREATE INDEX routines_due ON routines (next_run) WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL;

-- index routines_waiting on routines
CREATE INDEX routines_waiting ON routines (user_id) WHERE waiting_since IS NOT NULL;

-- index sessions_acting on sessions
CREATE INDEX sessions_acting ON sessions (acting_as) WHERE acting_as IS NOT NULL;

-- index sessions_by_user on sessions
CREATE INDEX sessions_by_user ON sessions (user_id);

-- index share_log_by_handle on share_log
CREATE INDEX share_log_by_handle ON share_log (CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END)
    WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END IS NOT NULL;

-- index share_log_by_owner on share_log
CREATE INDEX share_log_by_owner ON share_log (owner_id, id);

-- index shared_titles_by_owner on shared_titles
CREATE INDEX shared_titles_by_owner ON shared_titles (owner_id);

-- index sqlite_autoindex_account_addresses_1 on account_addresses

-- index sqlite_autoindex_account_addresses_2 on account_addresses

-- index sqlite_autoindex_account_deletions_1 on account_deletions

-- index sqlite_autoindex_account_identities_1 on account_identities

-- index sqlite_autoindex_account_identities_2 on account_identities

-- index sqlite_autoindex_account_identities_3 on account_identities

-- index sqlite_autoindex_agent_access_1 on agent_access

-- index sqlite_autoindex_agent_checks_1 on agent_checks

-- index sqlite_autoindex_agent_state_1 on agent_state

-- index sqlite_autoindex_ask_people_1 on ask_people

-- index sqlite_autoindex_ask_person_stops_1 on ask_person_stops

-- index sqlite_autoindex_ask_person_stops_2 on ask_person_stops

-- index sqlite_autoindex_ask_prepared_1 on ask_prepared

-- index sqlite_autoindex_ask_prepared_2 on ask_prepared

-- index sqlite_autoindex_ask_prepared_people_1 on ask_prepared_people

-- index sqlite_autoindex_ask_sent_1 on ask_sent

-- index sqlite_autoindex_ask_tile_stops_1 on ask_tile_stops

-- index sqlite_autoindex_ask_tile_stops_2 on ask_tile_stops

-- index sqlite_autoindex_asks_1 on asks

-- index sqlite_autoindex_assistant_db_grants_1 on assistant_db_grants

-- index sqlite_autoindex_assistant_db_versions_1 on assistant_db_versions

-- index sqlite_autoindex_assistant_wishes_1 on assistant_wishes

-- index sqlite_autoindex_audience_lists_1 on audience_lists

-- index sqlite_autoindex_board_folders_due_1 on board_folders_due

-- index sqlite_autoindex_channel_days_1 on channel_days

-- index sqlite_autoindex_channel_links_1 on channel_links

-- index sqlite_autoindex_channel_pairings_1 on channel_pairings

-- index sqlite_autoindex_chat_messages_1 on chat_messages

-- index sqlite_autoindex_chat_runs_1 on chat_runs

-- index sqlite_autoindex_chat_sessions_1 on chat_sessions

-- index sqlite_autoindex_chat_uploads_1 on chat_uploads

-- index sqlite_autoindex_connector_secret_reports_1 on connector_secret_reports

-- index sqlite_autoindex_connectors_1 on connectors

-- index sqlite_autoindex_connectors_2 on connectors

-- index sqlite_autoindex_connectors_3 on connectors

-- index sqlite_autoindex_device_waits_1 on device_waits

-- index sqlite_autoindex_devices_1 on devices

-- index sqlite_autoindex_devices_2 on devices

-- index sqlite_autoindex_embed_hosts_1 on embed_hosts

-- index sqlite_autoindex_entry_share_people_1 on entry_share_people

-- index sqlite_autoindex_entry_shares_1 on entry_shares

-- index sqlite_autoindex_fit_rules_1 on fit_rules

-- index sqlite_autoindex_gallery_ideas_1 on gallery_ideas

-- index sqlite_autoindex_gallery_marks_1 on gallery_marks

-- index sqlite_autoindex_gallery_project_marks_1 on gallery_project_marks

-- index sqlite_autoindex_gallery_project_refusals_1 on gallery_project_refusals

-- index sqlite_autoindex_gallery_projects_1 on gallery_projects

-- index sqlite_autoindex_gallery_proposals_1 on gallery_proposals

-- index sqlite_autoindex_gallery_refusals_1 on gallery_refusals

-- index sqlite_autoindex_gallery_sources_1 on gallery_sources

-- index sqlite_autoindex_given_files_1 on given_files

-- index sqlite_autoindex_instance_shares_1 on instance_shares

-- index sqlite_autoindex_invites_1 on invites

-- index sqlite_autoindex_job_requests_1 on job_requests

-- index sqlite_autoindex_jobs_1 on jobs

-- index sqlite_autoindex_library_entries_1 on library_entries

-- index sqlite_autoindex_library_entries_2 on library_entries

-- index sqlite_autoindex_library_prepared_1 on library_prepared

-- index sqlite_autoindex_library_starters_1 on library_starters

-- index sqlite_autoindex_library_vectors_1 on library_vectors

-- index sqlite_autoindex_library_versions_1 on library_versions

-- index sqlite_autoindex_list_members_1 on list_members

-- index sqlite_autoindex_lists_1 on lists

-- index sqlite_autoindex_lists_2 on lists

-- index sqlite_autoindex_lists_3 on lists

-- index sqlite_autoindex_mailboxes_1 on mailboxes

-- index sqlite_autoindex_managed_requests_1 on managed_requests

-- index sqlite_autoindex_notice_seen_1 on notice_seen

-- index sqlite_autoindex_oauth_clients_1 on oauth_clients

-- index sqlite_autoindex_oauth_codes_1 on oauth_codes

-- index sqlite_autoindex_oauth_grants_1 on oauth_grants

-- index sqlite_autoindex_oauth_tokens_1 on oauth_tokens

-- index sqlite_autoindex_onboarding_1 on onboarding

-- index sqlite_autoindex_page_managers_1 on page_managers

-- index sqlite_autoindex_page_shares_1 on page_shares

-- index sqlite_autoindex_pages_1 on pages

-- index sqlite_autoindex_passkey_server_1 on passkey_server

-- index sqlite_autoindex_passkey_users_1 on passkey_users

-- index sqlite_autoindex_passkey_users_2 on passkey_users

-- index sqlite_autoindex_passkeys_1 on passkeys

-- index sqlite_autoindex_passkeys_2 on passkeys

-- index sqlite_autoindex_password_resets_1 on password_resets

-- index sqlite_autoindex_people_answers_1 on people_answers

-- index sqlite_autoindex_people_answers_2 on people_answers

-- index sqlite_autoindex_people_marks_1 on people_marks

-- index sqlite_autoindex_people_switches_1 on people_switches

-- index sqlite_autoindex_person_shares_1 on person_shares

-- index sqlite_autoindex_playbook_consents_1 on playbook_consents

-- index sqlite_autoindex_project_requests_1 on project_requests

-- index sqlite_autoindex_project_setting_proposals_1 on project_setting_proposals

-- index sqlite_autoindex_project_setting_proposals_2 on project_setting_proposals

-- index sqlite_autoindex_project_settings_1 on project_settings

-- index sqlite_autoindex_project_settings_versions_1 on project_settings_versions

-- index sqlite_autoindex_provisioners_1 on provisioners

-- index sqlite_autoindex_provisioners_2 on provisioners

-- index sqlite_autoindex_public_links_1 on public_links

-- index sqlite_autoindex_public_links_2 on public_links

-- index sqlite_autoindex_publish_sources_1 on publish_sources

-- index sqlite_autoindex_publish_sources_2 on publish_sources

-- index sqlite_autoindex_publish_sources_3 on publish_sources

-- index sqlite_autoindex_push_addresses_1 on push_addresses

-- index sqlite_autoindex_push_addresses_2 on push_addresses

-- index sqlite_autoindex_refresh_status_1 on refresh_status

-- index sqlite_autoindex_retired_handles_1 on retired_handles

-- index sqlite_autoindex_routine_days_1 on routine_days

-- index sqlite_autoindex_routines_1 on routines

-- index sqlite_autoindex_run_tokens_1 on run_tokens

-- index sqlite_autoindex_run_tokens_2 on run_tokens

-- index sqlite_autoindex_secret_reports_1 on secret_reports

-- index sqlite_autoindex_separate_users_1 on separate_users

-- index sqlite_autoindex_sessions_1 on sessions

-- index sqlite_autoindex_shared_titles_1 on shared_titles

-- index sqlite_autoindex_taken_playbooks_1 on taken_playbooks

-- index sqlite_autoindex_tile_chats_1 on tile_chats

-- index sqlite_autoindex_tile_chats_2 on tile_chats

-- index sqlite_autoindex_tile_library_days_1 on tile_library_days

-- index sqlite_autoindex_tile_library_files_1 on tile_library_files

-- index sqlite_autoindex_tile_library_hub_days_1 on tile_library_hub_days

-- index sqlite_autoindex_tile_library_names_1 on tile_library_names

-- index sqlite_autoindex_tile_library_parts_1 on tile_library_parts

-- index sqlite_autoindex_tile_library_views_1 on tile_library_views

-- index sqlite_autoindex_tile_looks_1 on tile_looks

-- index sqlite_autoindex_tile_phone_1 on tile_phone

-- index sqlite_autoindex_tile_run_approvals_1 on tile_run_approvals

-- index sqlite_autoindex_tile_runs_1 on tile_runs

-- index sqlite_autoindex_users_1 on users

-- index sqlite_autoindex_widget_origins_1 on widget_origins

-- index sqlite_autoindex_widget_vectors_1 on widget_vectors

-- index sqlite_autoindex_workspace_jobs_1 on workspace_jobs

-- index sqlite_autoindex_workspace_projects_1 on workspace_projects

-- index sqlite_autoindex_workspace_removals_1 on workspace_removals

-- index sqlite_autoindex_workspace_sleep_1 on workspace_sleep

-- index sqlite_autoindex_workspace_state_1 on workspace_state

-- index sqlite_autoindex_workspace_tokens_1 on workspace_tokens

-- index sqlite_autoindex_workspace_tokens_2 on workspace_tokens

-- index sqlite_autoindex_workspace_usage_1 on workspace_usage

-- index taken_playbooks_by_entry on taken_playbooks
CREATE INDEX taken_playbooks_by_entry ON taken_playbooks (entry);

-- index tile_chats_by_thread on tile_chats
CREATE UNIQUE INDEX tile_chats_by_thread ON tile_chats (user_id, telegram_thread_id) WHERE telegram_thread_id IS NOT NULL;

-- index tile_library_files_by_hash on tile_library_files
CREATE INDEX tile_library_files_by_hash ON tile_library_files (sha256);

-- index tile_library_names_by_path on tile_library_names
CREATE INDEX tile_library_names_by_path ON tile_library_names (path);

-- index tile_library_names_by_time on tile_library_names
CREATE INDEX tile_library_names_by_time ON tile_library_names (view, named_at);

-- index tile_library_parts_by_path on tile_library_parts
CREATE INDEX tile_library_parts_by_path ON tile_library_parts (path);

-- index tile_looks_by_tile on tile_looks
CREATE INDEX tile_looks_by_tile ON tile_looks (owner_id, widget);

-- index tile_phone_by_widget on tile_phone
CREATE INDEX tile_phone_by_widget ON tile_phone (widget);

-- index tile_phone_due on tile_phone
CREATE INDEX tile_phone_due ON tile_phone (next_at) WHERE next_at IS NOT NULL;

-- index users_suspended on users
CREATE INDEX users_suspended ON users (suspended_at) WHERE suspended_at IS NOT NULL;

-- index widget_origins_by_author on widget_origins
CREATE INDEX widget_origins_by_author ON widget_origins (author_id);

-- index workspace_jobs_by_handle on workspace_jobs
CREATE INDEX workspace_jobs_by_handle ON workspace_jobs (handle, created_at);

-- index workspace_jobs_live on workspace_jobs
CREATE INDEX workspace_jobs_live ON workspace_jobs (created_at) WHERE state NOT IN ('done', 'failed') OR (state = 'done' AND type = 'create' AND ready_at IS NULL);

-- index workspace_jobs_open on workspace_jobs
CREATE UNIQUE INDEX workspace_jobs_open ON workspace_jobs (handle) WHERE state NOT IN ('done', 'failed');

-- index workspace_wakes_by_user on workspace_wakes
CREATE INDEX workspace_wakes_by_user ON workspace_wakes (user_id, at);

-- table account_addresses on account_addresses
CREATE TABLE account_addresses (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    address     TEXT NOT NULL UNIQUE,
    display     TEXT NOT NULL,
    verified_at TEXT NOT NULL
  ) STRICT;

-- table account_deletions on account_deletions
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

-- table account_identities on account_identities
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

-- table agent_access on agent_access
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

-- table agent_checks on agent_checks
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

-- table agent_state on agent_state
CREATE TABLE agent_state (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    report      TEXT,
    reported_at TEXT,
    active      TEXT,
    models      TEXT,
    internet    TEXT,
    chosen_by   TEXT
  ) STRICT;

-- table ask_people on ask_people
CREATE TABLE ask_people (
    ask_id      TEXT NOT NULL REFERENCES asks (id) ON DELETE CASCADE,
    person_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    times       INTEGER NOT NULL DEFAULT 1,
    asked_at    TEXT NOT NULL,
    answer      INTEGER,
    answered_at TEXT, remind_at TEXT, reminded_at TEXT,
    PRIMARY KEY (ask_id, person_id)
  ) STRICT;

-- table ask_person_stops on ask_person_stops
CREATE TABLE ask_person_stops (
    id        TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    asker_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at        TEXT NOT NULL,
    UNIQUE (person_id, asker_id)
  ) STRICT;

-- table ask_prepared on ask_prepared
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

-- table ask_prepared_people on ask_prepared_people
CREATE TABLE ask_prepared_people (
    prepared_id TEXT NOT NULL REFERENCES ask_prepared (id) ON DELETE CASCADE,
    person_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (prepared_id, person_id)
  ) STRICT;

-- table ask_sent on ask_sent
CREATE TABLE ask_sent (
    send      TEXT NOT NULL,
    asker_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at        TEXT NOT NULL,
    PRIMARY KEY (send, person_id)
  ) STRICT;

-- table ask_tile_stops on ask_tile_stops
CREATE TABLE ask_tile_stops (
    id        TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    at        TEXT NOT NULL,
    UNIQUE (person_id, owner_id, widget)
  ) STRICT;

-- table asks on asks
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

-- table assistant_db_grants on assistant_db_grants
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

-- table assistant_db_versions on assistant_db_versions
CREATE TABLE assistant_db_versions (
    user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    confirmed    INTEGER NOT NULL DEFAULT -1,
    confirmed_at TEXT
  ) STRICT;

-- table assistant_wishes on assistant_wishes
CREATE TABLE assistant_wishes (
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    notes_set  TEXT NOT NULL,
    text       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, notes_set)
  ) STRICT;

-- table audience_lists on audience_lists
CREATE TABLE audience_lists (
    owner_id TEXT NOT NULL,
    widget   TEXT NOT NULL,
    list_id  TEXT NOT NULL,
    access   TEXT NOT NULL DEFAULT 'view' CHECK (access IN ('view', 'edit')), shared_at TEXT,
    PRIMARY KEY (owner_id, widget, list_id),
    FOREIGN KEY (list_id, owner_id) REFERENCES lists (id, owner_id) ON DELETE CASCADE
  ) STRICT;

-- table board_folders_due on board_folders_due
CREATE TABLE board_folders_due (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE
  ) STRICT;

-- table channel_days on channel_days
CREATE TABLE channel_days (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    day     TEXT NOT NULL,
    sent    INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel)
  ) STRICT;

-- table channel_links on channel_links
CREATE TABLE "channel_links" (
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    channel   TEXT NOT NULL CHECK (channel IN ('telegram', 'mail', 'device')),
    chat_id   TEXT,
    assistant INTEGER NOT NULL DEFAULT 0,
    since     TEXT NOT NULL, waits INTEGER NOT NULL DEFAULT 1 CHECK (waits IN (0, 1, 2)), asks INTEGER NOT NULL DEFAULT 1 CHECK (asks IN (0, 1, 2)),
    PRIMARY KEY (user_id, channel)
  ) STRICT;

-- table channel_pairings on channel_pairings
CREATE TABLE channel_pairings (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    code_hash  BLOB NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

-- table chat_messages on chat_messages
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
  , app TEXT) STRICT;

-- table chat_runs on chat_runs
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
  , sent_by TEXT) STRICT;

-- table chat_sessions on chat_sessions
CREATE TABLE chat_sessions (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    conversation TEXT NOT NULL,
    session      TEXT NOT NULL,
    fresh        INTEGER NOT NULL,
    PRIMARY KEY (user_id, conversation)
  ) STRICT;

-- table chat_uploads on chat_uploads
CREATE TABLE chat_uploads (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    type       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT
  ) STRICT;

-- table connector_secret_reports on connector_secret_reports
CREATE TABLE connector_secret_reports (
    connector_id TEXT PRIMARY KEY REFERENCES connectors (id) ON DELETE CASCADE,
    names        TEXT NOT NULL,
    reported_at  TEXT NOT NULL
  ) STRICT;

-- table connectors on connectors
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

-- table device_outbox on device_outbox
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

-- table device_waits on device_waits
CREATE TABLE device_waits (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key      TEXT NOT NULL,
    began_at INTEGER NOT NULL,
    told     INTEGER NOT NULL CHECK (told IN (0, 1)),
    PRIMARY KEY (user_id, key)
  ) STRICT;

-- table devices on devices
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

-- table embed_hosts on embed_hosts
CREATE TABLE embed_hosts (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    host     TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (user_id, host)
  ) STRICT;

-- table entry_share_people on entry_share_people
CREATE TABLE entry_share_people (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    answer    TEXT NOT NULL CHECK (answer IN ('asked', 'yes', 'never')),
    asked_at  TEXT NOT NULL,
    PRIMARY KEY (owner_id, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;

-- table entry_shares on entry_shares
CREATE TABLE entry_shares (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    entry     TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    sha       TEXT NOT NULL,
    since     TEXT NOT NULL,
    PRIMARY KEY (owner_id, entry, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;

-- table fit_rules on fit_rules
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

-- table gallery_account on gallery_account
CREATE TABLE gallery_account (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    login      TEXT,
    asked_at   TEXT,
    checked_at TEXT,
    failure    TEXT
  ) STRICT;

-- table gallery_contributions on gallery_contributions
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

-- table gallery_ideas on gallery_ideas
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

-- table gallery_marks on gallery_marks
CREATE TABLE gallery_marks (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    hidden_at TEXT,
    taken     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (gallery, name)
  ) STRICT;

-- table gallery_project_marks on gallery_project_marks
CREATE TABLE gallery_project_marks (
    gallery   TEXT NOT NULL,
    name      TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (gallery, name)
  ) STRICT;

-- table gallery_project_refusals on gallery_project_refusals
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

-- table gallery_projects on gallery_projects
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

-- table gallery_proposals on gallery_proposals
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
  , project TEXT, replaced_by TEXT) STRICT;

-- table gallery_refusals on gallery_refusals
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

-- table gallery_sources on gallery_sources
CREATE TABLE gallery_sources (
    gallery      TEXT PRIMARY KEY,
    url          TEXT NOT NULL,
    asked_at     TEXT,
    answered_at  TEXT,
    failed_at    TEXT,
    failure      TEXT,
    requested_at TEXT
  ) STRICT;

-- table given_files on given_files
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

-- table given_log on given_log
CREATE TABLE given_log (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at      INTEGER NOT NULL,
    bytes   INTEGER NOT NULL
  ) STRICT;

-- table hub_settings on hub_settings
CREATE TABLE hub_settings (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    new_builder_off INTEGER NOT NULL DEFAULT 0 CHECK (new_builder_off IN (0, 1))
  ) STRICT;

-- table instance_shares on instance_shares
CREATE TABLE instance_shares (
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget   TEXT NOT NULL,
    access   TEXT NOT NULL DEFAULT 'view' CHECK (access IN ('view', 'edit')), shared_at TEXT,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table invites on invites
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

-- table job_requests on job_requests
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

-- table jobs on jobs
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
  , input TEXT, put_away_at TEXT) STRICT;

-- table library_entries on library_entries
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

-- table library_log on library_log
CREATE TABLE library_log (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind    TEXT NOT NULL,
    at      TEXT NOT NULL
  ) STRICT;

-- table library_prepared on library_prepared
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

-- table library_starters on library_starters
CREATE TABLE library_starters (
    name      TEXT PRIMARY KEY,
    hidden_at TEXT,
    taken     INTEGER NOT NULL DEFAULT 0
  ) STRICT;

-- table library_vectors on library_vectors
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

-- table library_versions on library_versions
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

-- table list_members on list_members
CREATE TABLE list_members (
    list_id  TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, user_id)
  ) STRICT;

-- table lists on lists
CREATE TABLE lists (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (owner_id, name COLLATE NOCASE),
    UNIQUE (id, owner_id)
  ) STRICT;

-- table mail_waiting on mail_waiting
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

-- table mailboxes on mailboxes
CREATE TABLE mailboxes (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    server     TEXT NOT NULL,
    set_at     TEXT NOT NULL,
    refused_at TEXT
  ) STRICT;

-- table managed_requests on managed_requests
CREATE TABLE managed_requests (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    requested_at TEXT NOT NULL,
    ends_at      TEXT NOT NULL
  ) STRICT;

-- table notice_seen on notice_seen
CREATE TABLE notice_seen (
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key          TEXT NOT NULL,
    seen_at      TEXT,
    dismissed_at TEXT,
    PRIMARY KEY (user_id, key)
  ) STRICT;

-- table oauth_clients on oauth_clients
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

-- table oauth_codes on oauth_codes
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

-- table oauth_grants on oauth_grants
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

-- table oauth_tokens on oauth_tokens
CREATE TABLE oauth_tokens (
    hash       TEXT PRIMARY KEY,
    grant_id   TEXT NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
  ) STRICT;

-- table onboarding on onboarding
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

-- table open_signups on open_signups
CREATE TABLE open_signups (
    at      TEXT NOT NULL,
    client  TEXT NOT NULL,
    address TEXT NOT NULL
  ) STRICT;

-- table page_accounts_made on page_accounts_made
CREATE TABLE page_accounts_made (
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    made_at   TEXT NOT NULL
  ) STRICT;

-- table page_managers on page_managers
CREATE TABLE page_managers (
    account_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    manager_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    added_at   TEXT NOT NULL,
    PRIMARY KEY (account_id, manager_id)
  ) STRICT;

-- table page_shares on page_shares
CREATE TABLE page_shares (
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget   TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table pages on pages
CREATE TABLE pages (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    enabled    INTEGER NOT NULL,
    about      TEXT NOT NULL,
    indexing   INTEGER NOT NULL,
    background INTEGER NOT NULL,
    listed     INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

-- table passkey_server on passkey_server
CREATE TABLE passkey_server (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

-- table passkey_users on passkey_users
CREATE TABLE passkey_users (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    user_handle TEXT NOT NULL UNIQUE
  ) STRICT;

-- table passkeys on passkeys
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

-- table password_resets on password_resets
CREATE TABLE password_resets (
    hash       TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT
  ) STRICT;

-- table people_answers on people_answers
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

-- table people_marks on people_marks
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

-- table people_switches on people_switches
CREATE TABLE people_switches (
    owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    author      TEXT NOT NULL,
    switched_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table person_shares on person_shares
CREATE TABLE person_shares (
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    access    TEXT NOT NULL CHECK (access IN ('view', 'edit')),
    shared_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget, person_id),
    CHECK (person_id <> owner_id)
  ) STRICT;

-- table playbook_consents on playbook_consents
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

-- table project_requests on project_requests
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

-- table project_setting_proposals on project_setting_proposals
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

-- table project_settings on project_settings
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

-- table project_settings_versions on project_settings_versions
CREATE TABLE project_settings_versions (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    version INTEGER NOT NULL
  ) STRICT;

-- table provisioners on provisioners
CREATE TABLE provisioners (
    machine TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
    inventory TEXT, reported_at TEXT
  ) STRICT;

-- table public_links on public_links
CREATE TABLE public_links (
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    token      TEXT NOT NULL,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table publish_log on publish_log
CREATE TABLE publish_log (
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    kind      TEXT NOT NULL,
    at        TEXT NOT NULL,
    bytes     INTEGER NOT NULL DEFAULT 0
  ) STRICT;

-- table publish_sources on publish_sources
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

-- table push_addresses on push_addresses
CREATE TABLE push_addresses (
    owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget     TEXT NOT NULL,
    token      TEXT NOT NULL,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used  TEXT,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table refresh_status on refresh_status
CREATE TABLE refresh_status (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget  TEXT NOT NULL,
    status  TEXT NOT NULL,
    PRIMARY KEY (user_id, widget)
  ) STRICT;

-- table retired_handles on retired_handles
CREATE TABLE retired_handles (hash TEXT PRIMARY KEY, retired_at TEXT NOT NULL) STRICT;

-- table routine_days on routine_days
CREATE TABLE routine_days (
    user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    runs    INTEGER NOT NULL
  ) STRICT;

-- table routine_events on routine_events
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

-- table routines on routines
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
  , arranges INTEGER NOT NULL DEFAULT 0 CHECK (arranges IN (0, 1)), tidies INTEGER NOT NULL DEFAULT 0 CHECK (tidies IN (0, 1))) STRICT;

-- table run_tokens on run_tokens
CREATE TABLE run_tokens (
    hash       TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    run_id     TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  ) STRICT;

-- table secret_reports on secret_reports
CREATE TABLE secret_reports (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    names       TEXT NOT NULL,
    reported_at TEXT NOT NULL
  ) STRICT;

-- table separate_users on separate_users
CREATE TABLE separate_users (
    user_id   TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    marked_at TEXT NOT NULL
  ) STRICT;

-- table sessions on sessions
CREATE TABLE sessions (
    hash         TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    acting_as    TEXT REFERENCES users (id) ON DELETE SET NULL
  ) STRICT;

-- table share_log on share_log
CREATE TABLE share_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at       TEXT NOT NULL,
    widget   TEXT NOT NULL,
    change   TEXT NOT NULL,
    said     TEXT
  ) STRICT;

-- table shared_titles on shared_titles
CREATE TABLE shared_titles (
    viewer_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    title     TEXT NOT NULL,
    PRIMARY KEY (viewer_id, owner_id, widget)
  ) STRICT;

-- table sqlite_sequence on sqlite_sequence
CREATE TABLE sqlite_sequence(name,seq);

-- table taken_playbooks on taken_playbooks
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

-- table telegram_inbox on telegram_inbox
CREATE TABLE telegram_inbox (
    update_id   INTEGER PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chat_id     TEXT NOT NULL,
    message     TEXT NOT NULL,
    received_at INTEGER NOT NULL
  ) STRICT;

-- table telegram_offset on telegram_offset
CREATE TABLE telegram_offset (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    next INTEGER NOT NULL
  , topics INTEGER NOT NULL DEFAULT 0) STRICT;

-- table telegram_outbox on telegram_outbox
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
  , tile TEXT, thread_id INTEGER, ask TEXT) STRICT;

-- table telegram_topic_ends on telegram_topic_ends
CREATE TABLE telegram_topic_ends (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    chat_id   TEXT NOT NULL,
    thread_id INTEGER NOT NULL,
    name      TEXT,
    queued_at INTEGER NOT NULL,
    due_at    INTEGER NOT NULL
  ) STRICT;

-- table tile_chats on tile_chats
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

-- table tile_library_days on tile_library_days
CREATE TABLE tile_library_days (
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day           TEXT NOT NULL,
    fetches       INTEGER NOT NULL DEFAULT 0,
    bytes         INTEGER NOT NULL DEFAULT 0,
    shown_fetches INTEGER NOT NULL DEFAULT 0,
    shown_bytes   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  ) STRICT;

-- table tile_library_files on tile_library_files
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

-- table tile_library_hub_days on tile_library_hub_days
CREATE TABLE tile_library_hub_days (
    day     TEXT PRIMARY KEY,
    fetches INTEGER NOT NULL DEFAULT 0,
    bytes   INTEGER NOT NULL DEFAULT 0
  ) STRICT;

-- table tile_library_names on tile_library_names
CREATE TABLE tile_library_names (
    user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    view     TEXT NOT NULL CHECK (view IN ('draft', 'published', 'shown')),
    path     TEXT NOT NULL,
    named_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, view, path)
  ) STRICT;

-- table tile_library_parts on tile_library_parts
CREATE TABLE tile_library_parts (
    parent TEXT NOT NULL REFERENCES tile_library_files (path) ON DELETE CASCADE,
    path   TEXT NOT NULL,
    PRIMARY KEY (parent, path)
  ) STRICT;

-- table tile_library_views on tile_library_views
CREATE TABLE tile_library_views (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    view    TEXT NOT NULL CHECK (view IN ('draft', 'published')),
    digest  TEXT NOT NULL,
    PRIMARY KEY (user_id, view)
  ) STRICT;

-- table tile_looks on tile_looks
CREATE TABLE tile_looks (
    person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget    TEXT NOT NULL,
    looked_at TEXT NOT NULL,
    quiet     INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1)),
    PRIMARY KEY (person_id, owner_id, widget)
  ) STRICT;

-- table tile_phone on tile_phone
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

-- table tile_run_approvals on tile_run_approvals
CREATE TABLE tile_run_approvals (
    connector_id TEXT NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    widget       TEXT NOT NULL,
    digest       TEXT NOT NULL,
    reaches      TEXT NOT NULL,
    approved_at  TEXT NOT NULL,
    approved_by  TEXT NOT NULL,
    PRIMARY KEY (connector_id, widget)
  ) STRICT;

-- table tile_runs on tile_runs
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

-- table users on users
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
  , builder_off_at TEXT) STRICT;

-- table widget_origins on widget_origins
CREATE TABLE widget_origins (
    owner_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    widget      TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('entry', 'starter', 'source')),
    ref         TEXT NOT NULL,
    author_name TEXT,
    at          TEXT NOT NULL, author_id TEXT,
    PRIMARY KEY (owner_id, widget)
  ) STRICT;

-- table widget_vectors on widget_vectors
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

-- table workspace_jobs on workspace_jobs
CREATE TABLE workspace_jobs (
    id TEXT PRIMARY KEY, handle TEXT NOT NULL,
    type TEXT NOT NULL,
    state TEXT NOT NULL,
    step TEXT, code TEXT, message TEXT, image TEXT, machine TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, held_until TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    token_hash TEXT, ready_at TEXT
  ) STRICT;

-- table workspace_projects on workspace_projects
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
    state_at      INTEGER, offered_by TEXT, offered_by_id TEXT, contract_json TEXT, settings_json TEXT, commands_offered_json TEXT, settings_saved_at TEXT,
    PRIMARY KEY (user_id, name),
    CHECK (CASE source
      WHEN 'repository' THEN url IS NOT NULL AND commit_id IS NOT NULL AND package IS NULL AND lock IS NULL AND lock_sha256 IS NULL AND state_lock IS NULL
      ELSE package IS NOT NULL AND lock IS NOT NULL AND lock_sha256 IS NOT NULL AND url IS NULL AND commit_id IS NULL AND fetch_secret IS NULL
        AND fetch_host IS NULL AND licence IS NULL AND committed_at IS NULL AND state_commit IS NULL END)
  ) STRICT;

-- table workspace_removals on workspace_removals
CREATE TABLE workspace_removals (
    handle     TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL,
    since      TEXT NOT NULL,
    until      TEXT NOT NULL,
    reason     TEXT NOT NULL
  ) STRICT;

-- table workspace_sleep on workspace_sleep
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

-- table workspace_state on workspace_state
CREATE TABLE workspace_state (
    user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    last_seen_at TEXT,
    history      TEXT
  ) STRICT;

-- table workspace_tokens on workspace_tokens
CREATE TABLE workspace_tokens (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    hash       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    own           INTEGER NOT NULL DEFAULT 0,
    first_used_at TEXT
  ) STRICT;

-- table workspace_usage on workspace_usage
CREATE TABLE workspace_usage (
    user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    files       INTEGER NOT NULL,
    database    INTEGER NOT NULL,
    limit_bytes INTEGER NOT NULL,
    over        INTEGER NOT NULL,
    reported_at TEXT NOT NULL,
    database_present INTEGER NOT NULL DEFAULT 1
  ) STRICT;

-- table workspace_wakes on workspace_wakes
CREATE TABLE workspace_wakes (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    at      TEXT NOT NULL,
    reason  TEXT NOT NULL
  ) STRICT;
