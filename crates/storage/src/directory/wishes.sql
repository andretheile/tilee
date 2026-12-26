-- What people wish for in a tile that somebody shares with them: wishes. text is in their words (person_id), and
-- state how far it is: open waits for the tile's owner, taken was given to the owner's AI, in is in the tile
-- for everybody, declined is what the owner will not do for now. at is when it was wished, state_at when it got its state.
-- A wish goes with the tile, with either account, and when the tile is no longer shared with whoever wished.
-- withheld_tiles: the tiles whose newest version only their owner (owner_id) has, until they give it to everybody: what
-- others see is what was published when that began (since). commit_sha is the state of the tile from then in the
-- workspace's history, null when none is known; goes_back: the owner asked for that state again.
CREATE TABLE wishes (
  id        TEXT PRIMARY KEY,
  owner_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  widget    TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text      TEXT NOT NULL,
  at        TEXT NOT NULL,
  state     TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'taken', 'in', 'declined')),
  state_at  TEXT NOT NULL,
  CHECK (person_id <> owner_id)
) STRICT;
CREATE INDEX wishes_by_tile ON wishes (owner_id, widget);
CREATE INDEX wishes_by_person ON wishes (person_id, at);
CREATE INDEX wishes_by_age ON wishes (state_at);
CREATE TABLE withheld_tiles (
  owner_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  widget     TEXT NOT NULL,
  since      TEXT NOT NULL,
  commit_sha TEXT,
  goes_back  INTEGER NOT NULL DEFAULT 0 CHECK (goes_back IN (0, 1)),
  PRIMARY KEY (owner_id, widget)
) STRICT;
