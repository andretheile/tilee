-- The computer that has this server's model, mostly at home, which an administrator connected with a code from the
-- page. There is one at most, and none where a program of the operator's has the model (MODEL_URL).
-- code: the hash of the newest code that was made for one, until it is used; made_by: whoever made it, and code_ends.
-- token: the hash of what the computer shows; null while none is connected. model and context: what it said last that it
-- has, which its server goes on offering while it is switched off.
CREATE TABLE model_computer (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  code         TEXT,
  code_ends    TEXT,
  made_by      TEXT REFERENCES users (id) ON DELETE SET NULL,
  token        TEXT,
  name         TEXT,
  connected_at TEXT,
  model        TEXT,
  context      INTEGER
) STRICT;
INSERT INTO model_computer (id) VALUES (1);
