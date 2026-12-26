-- Looks that are shared. gallery_looks holds every look the hub lists of a gallery it follows, from its
-- build's copy (build) and from a fetch (fetch): look is its file as the gallery has it, judged anew each
-- time it is read. gallery_look_refusals holds what it did not take, with the faults, and gallery_look_marks
-- what an administrator hid and how often a look was taken; it outlives fetches and builds.
-- look_offers is what people share with this server: look is the file that the gallery would have of it, made
-- by the hub of the values of their look looks/<name>.json, of which only the newest version is kept.
-- offered_by is the person who said yes to the consent's text of this name.
CREATE TABLE gallery_looks (
  gallery   TEXT NOT NULL,
  name      TEXT NOT NULL,
  source    TEXT NOT NULL CHECK (source IN ('build', 'fetch')),
  version   INTEGER NOT NULL,
  look      TEXT NOT NULL,
  judged_at TEXT NOT NULL,
  PRIMARY KEY (gallery, name, source)
) STRICT;
CREATE TABLE gallery_look_refusals (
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
CREATE TABLE gallery_look_marks (
  gallery   TEXT NOT NULL,
  name      TEXT NOT NULL,
  hidden_at TEXT,
  taken     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (gallery, name)
) STRICT;
CREATE TABLE look_offers (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  look       TEXT NOT NULL,
  consent    TEXT NOT NULL,
  offered_by TEXT NOT NULL,
  offered_at TEXT NOT NULL,
  taken      INTEGER NOT NULL DEFAULT 0,
  removed_at TEXT,
  UNIQUE (user_id, name)
) STRICT;
-- What a proposal to the gallery is of: a tile with its files, or a look, whose one file it has.
ALTER TABLE gallery_proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'tile' CHECK (kind IN ('tile', 'look'));
