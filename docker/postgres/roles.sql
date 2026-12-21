-- The roles of a workspace's database, run by runner/exec/board-db as
-- the server's own role (db) in the database "postgres" at every start, and again for a user whose
-- sessions it ends after a run. Running it again changes nothing that is right and puts right what
-- is not.
--
--   board_rw        owns everything in the database "board"; may do everything there: tables, indexes, data
--   board_ro        reads, also tables made later (viewers' queries and runner)
--   board_assistant reads everything board_ro reads, plus only the table write rights (INSERT, UPDATE,
--                   DELETE) the person explicitly opened for the assistant
--   work, script, job      log in (peer: the Unix user of that name) and act as board_rw
--   project1 to project4   the projects' users: log in and act as the owner role of the project
--                          their slot holds (proj_<name>, which owns that project's schema and
--                          nothing else), as board.sql's board.slot_settings binds them; members of
--                          nothing while their slot holds none, so they act as nobody then
--   projcmd1 to projcmd4   the projects' command users: log in as themselves, members of nothing;
--                          what each may do the runner binds to one project's schema (board.sql,
--                          board.bind_slot), and the guard keeps it there
--   board_project   what every project's owner role holds beyond its own schema: temporary
--                   tables and advisory locks (board.sql grants them); nobody logs in as it
--   quiet                  logs in and acts as board_assistant (reads, plus approved table writes)
--   runner                 logs in and acts as board_ro (viewers' queries: strictly read-only)
--   backup                 logs in only from the Unix user db (pg_ident.conf, map "backup") and acts
--                          as board_rw, without the watchdog's time limits: dumps are taken and the
--                          schema public is put back as it, never as db
--   restore                logs in only from the Unix user db (the same map), without the watchdog's
--                          time limits, and is a member of nothing at rest: for one pg_restore of a
--                          project's schema, db lends it that project's owner role (board.sql,
--                          board.lend_restore; WITH SET TRUE, INHERIT FALSE) and takes it back
--                          afterwards, so that whatever the dump makes run runs with the project's
--                          rights and nothing else
--
-- A login role does not inherit (NOINHERIT): every session starts with SET ROLE to board_rw,
-- board_ro, or board_assistant (the setting "role" below), so that whatever it makes belongs to
-- board_rw, whichever Unix user made it, and a session that resets its role to the login role can
-- do nothing at all. The login role keeps the Unix user's name, so that the server knows who is
-- asking: the watchdog's limits, and ending the sessions of a run's command user when the run ends.
--
-- An ordinary role may change its own session defaults (ALTER ROLE <itself> SET ..., also for one
-- database, which wins over the role's own). The settings below are therefore defaults, not
-- barriers: board-db's watchdog keeps the time limits, and this file is run again for a user
-- whenever its sessions are ended, so that what a run changed there, for every database or for
-- one, does not reach the next run. (Those of backup for one database are reset where a restore
-- starts, scripts/restore-database: a restore limits them while it runs; and those of the projects'
-- users and of restore in the database board by board.sql, board.slot_settings and lend_restore.)

-- Nothing here may find a function or an operator a workspace made.
SET search_path = pg_catalog, pg_temp;

DO $$
DECLARE
  r record;
  m record;
  d record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('board_rw', false), ('board_ro', false), ('board_assistant', true), ('board_project', false)) AS g(name, inherits) LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r.name) THEN
      EXECUTE pg_catalog.format('CREATE ROLE %I NOLOGIN', r.name);
    END IF;
    EXECUTE pg_catalog.format(
      'ALTER ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS %s CONNECTION LIMIT 0',
      r.name,
      CASE WHEN r.inherits THEN 'INHERIT' ELSE 'NOINHERIT' END
    );
    EXECUTE pg_catalog.format('ALTER ROLE %I RESET ALL', r.name);
  END LOOP;
  -- board_assistant inherits board_ro (and nothing else), without SET or ADMIN.
  FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_assistant') AND g.rolname <> 'board_ro' LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM board_assistant GRANTED BY %I', m.granted, m.grantor);
  END LOOP;
  GRANT board_ro TO board_assistant WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
  -- board_project is a member of nothing.
  FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_project') LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM board_project GRANTED BY %I', m.granted, m.grantor);
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
      ('work', 'board_rw', 6, '10min'),
      ('script', 'board_rw', 4, '10min'),
      ('job', 'board_rw', 4, '10min'),
      ('quiet', 'board_assistant', 4, '30s'),
      ('runner', 'board_ro', 5, '30s'),
      ('backup', 'board_rw', 2, '0')) AS u(name, acts, conns, timeout) LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r.name) THEN
      EXECUTE pg_catalog.format('CREATE ROLE %I LOGIN NOINHERIT', r.name);
    END IF;
    EXECUTE pg_catalog.format('ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT %s PASSWORD NULL', r.name, r.conns);
    -- Exactly one membership, the one it acts as, without the right to pass it on.
    FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
             JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
             WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = r.name) AND g.rolname <> r.acts LOOP
      EXECUTE pg_catalog.format('REVOKE %I FROM %I GRANTED BY %I', m.granted, r.name, m.grantor);
    END LOOP;
    EXECUTE pg_catalog.format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE, ADMIN FALSE', r.acts, r.name);
    EXECUTE pg_catalog.format('ALTER ROLE %I RESET ALL', r.name);
    IF r.name <> 'backup' THEN
      FOR d IN SELECT x.datname FROM pg_catalog.pg_db_role_setting y JOIN pg_catalog.pg_database x ON x.oid = y.setdatabase
               WHERE y.setrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = r.name) ORDER BY x.datname LOOP
        EXECUTE pg_catalog.format('ALTER ROLE %I IN DATABASE %I RESET ALL', r.name, d.datname);
      END LOOP;
    END IF;
    EXECUTE pg_catalog.format('ALTER ROLE %I SET role = %L', r.name, r.acts);
    EXECUTE pg_catalog.format('ALTER ROLE %I SET statement_timeout = %L', r.name, r.timeout);
    EXECUTE pg_catalog.format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L', r.name, r.timeout);
    EXECUTE pg_catalog.format('ALTER ROLE %I SET search_path = %L', r.name, 'public');
    IF r.acts = 'board_ro' THEN
      EXECUTE pg_catalog.format('ALTER ROLE %I SET default_transaction_read_only = on', r.name);
    END IF;
  END LOOP;
  -- The projects' users act as nobody here: the owner role of the project their slot holds is given
  -- to them by board.sql (board.slot_settings, in the database "board"), with the setting that makes
  -- a session act as it; a membership in any other role is taken. Four sessions each, and 10 minutes
  -- a statement and an idle transaction, as the workspace's own users.
  FOR r IN SELECT * FROM (VALUES ('project1'), ('project2'), ('project3'), ('project4')) AS u(name) LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r.name) THEN
      EXECUTE pg_catalog.format('CREATE ROLE %I LOGIN NOINHERIT', r.name);
    END IF;
    EXECUTE pg_catalog.format('ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 4 PASSWORD NULL', r.name);
    FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
             JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
             WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = r.name) AND g.rolname !~ '^proj_' LOOP
      EXECUTE pg_catalog.format('REVOKE %I FROM %I GRANTED BY %I', m.granted, r.name, m.grantor);
    END LOOP;
    EXECUTE pg_catalog.format('ALTER ROLE %I RESET ALL', r.name);
    EXECUTE pg_catalog.format('ALTER ROLE %I SET statement_timeout = %L', r.name, '10min');
    EXECUTE pg_catalog.format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L', r.name, '10min');
  END LOOP;
  -- restore acts as nobody: the owner role of the project whose schema is put back is lent to it by
  -- board.lend_restore (in the database "board") for that one pg_restore, and taken back afterwards
  -- and at every start; a membership in any other role is taken. Two sessions, no time limits (the
  -- restore's own watch bounds it, scripts/restore-database).
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'restore') THEN
    CREATE ROLE restore LOGIN NOINHERIT;
  END IF;
  ALTER ROLE restore LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 2 PASSWORD NULL;
  FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'restore') AND g.rolname !~ '^proj_' LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM restore GRANTED BY %I', m.granted, m.grantor);
  END LOOP;
  ALTER ROLE restore RESET ALL;
  -- The projects' command users act as nobody: what they hold is granted to them by name, on one
  -- project's schema. Two sessions each, 30 seconds a statement and an idle transaction, and a
  -- statement whose program has gone (its client ended with its call) ends within a second.
  FOR r IN SELECT * FROM (VALUES ('projcmd1'), ('projcmd2'), ('projcmd3'), ('projcmd4')) AS u(name) LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r.name) THEN
      EXECUTE pg_catalog.format('CREATE ROLE %I LOGIN NOINHERIT', r.name);
    END IF;
    EXECUTE pg_catalog.format('ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 2 PASSWORD NULL', r.name);
    FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
             JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
             WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = r.name) LOOP
      EXECUTE pg_catalog.format('REVOKE %I FROM %I GRANTED BY %I', m.granted, r.name, m.grantor);
    END LOOP;
    EXECUTE pg_catalog.format('ALTER ROLE %I RESET ALL', r.name);
    EXECUTE pg_catalog.format('ALTER ROLE %I SET statement_timeout = %L', r.name, '30s');
    EXECUTE pg_catalog.format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L', r.name, '30s');
    EXECUTE pg_catalog.format('ALTER ROLE %I SET client_connection_check_interval = %L', r.name, '1s');
  END LOOP;
END
$$;

-- Only "board" is open to them (pg_hba.conf says so too).
REVOKE CONNECT, TEMPORARY ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE template1 FROM PUBLIC;
