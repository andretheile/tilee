-- The AI models that this server has itself, each for everybody here or for those whom an administrator chose.
-- has: what has the model. 'program' is the one that MODEL_URL names, whose row stays while that is not set; 'computer'
-- one that an administrator connected; 'provider' a service that is paid, with the key in model_key.
-- name: what people know it by, no two alike; asks: what it is called where it runs. Both are null while nobody knows yet
-- which model it is, and context (in tokens) until it has answered for the first time.
CREATE TABLE models (
  id         INTEGER PRIMARY KEY,
  has        TEXT NOT NULL CHECK (has IN ('program', 'computer', 'provider')),
  name       TEXT UNIQUE,
  asks       TEXT,
  context    INTEGER,
  for_chosen INTEGER NOT NULL CHECK (for_chosen IN (0, 1)),
  added_at   TEXT NOT NULL,
  CHECK ((name IS NULL) = (asks IS NULL))
) STRICT;
CREATE UNIQUE INDEX one_program ON models (has) WHERE has = 'program';

-- token: the hash of what the computer shows.
CREATE TABLE model_computers (
  model        INTEGER PRIMARY KEY REFERENCES models (id) ON DELETE CASCADE,
  token        TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  connected_at TEXT NOT NULL
) STRICT;

-- The hash of each code with which a computer can come until then. made_by: null for whoever runs the server itself.
CREATE TABLE model_codes (
  code    TEXT PRIMARY KEY,
  made_by TEXT REFERENCES users (id) ON DELETE CASCADE,
  ends    TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- What a paid model is asked with. maker: who made it; answer: the most tokens that it writes at once; at_once: how
-- hard it thinks where it is to answer at once, null where it is not to be told; reads and writes: what a token costs, in
-- billionths of a dollar; dollars: what each account can spend on it a month.
CREATE TABLE model_paid (
  model   INTEGER PRIMARY KEY REFERENCES models (id) ON DELETE CASCADE,
  maker   TEXT NOT NULL,
  answer  INTEGER NOT NULL,
  at_once TEXT,
  reads   INTEGER NOT NULL,
  writes  INTEGER NOT NULL,
  dollars INTEGER NOT NULL
) STRICT;

-- The key to the provider, sealed with the server's own secret.
CREATE TABLE model_key (
  id  INTEGER PRIMARY KEY CHECK (id = 1),
  key TEXT NOT NULL
) STRICT;

-- Whom a model was given to. It counts while the model is for chosen accounts.
CREATE TABLE model_people (
  model    INTEGER NOT NULL REFERENCES models (id) ON DELETE CASCADE,
  account  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  given_at TEXT NOT NULL,
  PRIMARY KEY (model, account)
) STRICT, WITHOUT ROWID;
CREATE INDEX model_people_accounts ON model_people (account);

-- What an account spent on a paid model in a month such as 2026-12, in billionths of a dollar.
CREATE TABLE model_spent (
  model   INTEGER NOT NULL REFERENCES models (id) ON DELETE CASCADE,
  account TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  month   TEXT NOT NULL,
  spent   INTEGER NOT NULL,
  PRIMARY KEY (model, account, month)
) STRICT, WITHOUT ROWID;
CREATE INDEX model_spent_accounts ON model_spent (account);

-- There was one model at most, for everybody or for chosen accounts.
INSERT INTO models (id, has, for_chosen, added_at)
  SELECT 1, 'program', COALESCE((SELECT model_for_chosen FROM hub_settings WHERE id = 1), 0), strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
INSERT INTO models (id, has, name, asks, context, for_chosen, added_at)
  SELECT 2, 'computer', c.model, c.model, c.context, m.for_chosen, c.connected_at FROM model_computer c JOIN models m WHERE c.token IS NOT NULL;
INSERT INTO model_computers (model, token, name, connected_at) SELECT 2, token, name, connected_at FROM model_computer WHERE token IS NOT NULL;
INSERT INTO model_people (model, account, given_at) SELECT m.id, u.id, u.model_given_at FROM users u JOIN models m WHERE u.model_given_at IS NOT NULL;
DROP TABLE model_computer;
ALTER TABLE users DROP COLUMN model_given_at;
ALTER TABLE hub_settings DROP COLUMN model_for_chosen;
