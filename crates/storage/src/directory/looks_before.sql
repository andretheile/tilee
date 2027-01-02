-- The look "Coloured tiles" became the standard, and every board that was there by then gets it once, whatever it had
-- (crates/boards/src/standard_look.rs). waits: that has not happened yet. theme: what the board's theme.json said before; a
-- board that had the look already has no row.
CREATE TABLE looks_before (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  waits   INTEGER NOT NULL DEFAULT 1 CHECK (waits IN (0, 1)),
  theme   TEXT
) STRICT;
CREATE INDEX looks_before_waiting ON looks_before (user_id) WHERE waits = 1;
INSERT INTO looks_before (user_id) SELECT id FROM users;
