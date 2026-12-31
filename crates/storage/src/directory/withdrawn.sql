-- What people offered to this server and withdrew: of a tile (its folder's name) or a look (its name) only the id that it
-- had, its last version and how often it was taken, so that it goes on from there when it is offered again. Nothing of what
-- was in it stays.
CREATE TABLE withdrawn_offers (
  user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind     TEXT NOT NULL CHECK (kind IN ('tile', 'look')),
  name     TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  version  INTEGER NOT NULL,
  taken    INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, name)
) STRICT;
