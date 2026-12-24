-- The libraries of tiles, which the hub fetches from the two code hosts and serves from the tiles' origin.
-- tile_library_names is what an account's stored pages name at a host, by view: 'draft' and 'published'
-- are replaced whole whenever that view is stored, 'shown' is what a preview of the library showed the
-- account (on a person's own computer what the folder's pages name), each kept for a week after it was last
-- shown. tile_library_views is the snapshot's digest whose pages the names were read from.
-- tile_library_files is every file the hub fetches or tried to: being fetched ('fetching', until retry_at,
-- so that every process of the hub waits for it and none fetches it twice), kept for good ('kept', its bytes
-- under DATA_DIR/tile-libraries/ by their SHA-256), 'failed' with why and when it may be tried again, or
-- 'blocked' by an administrator (never served, claimed or fetched again; it keeps the SHA-256 of the bytes
-- it had, which the hub then keeps under no other path); parts_left holds what it names in turn beyond the
-- room of the account it was fetched for, one path a line, taken into its parts by the next account with
-- room, and parts_more says that it names more than MAX_PARTS. tile_library_parts is what a kept file names
-- in turn. tile_library_days counts what was fetched for an account in a day, for its own tiles and apart
-- for the previews it was shown; tile_library_hub_days counts the hub's day, which an account's deletion
-- does not lower. The three tables that name an account go with it; the other three hold nothing of anyone.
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
