-- Who may use the model that the server itself has. model_given_at: since when an administrator lets this account
-- use it; null where nobody did. It counts while hub_settings.model_for_chosen is 1; with 0 every account may.
ALTER TABLE users ADD COLUMN model_given_at TEXT;
ALTER TABLE hub_settings ADD COLUMN model_for_chosen INTEGER NOT NULL DEFAULT 0 CHECK (model_for_chosen IN (0, 1));
