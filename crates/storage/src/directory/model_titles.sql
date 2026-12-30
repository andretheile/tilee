-- title: what an administrator calls a model, in place of its own name, for everybody here. No two are alike.
ALTER TABLE models ADD COLUMN title TEXT;
CREATE UNIQUE INDEX model_titles ON models (title COLLATE NOCASE);
