-- The rights inside a workspace's database "board", run by
-- runner/exec/board-db as the server's own role (db) at every start, after roles.sql. Running it
-- again changes nothing that is right and puts right what is not.

-- What db runs here finds no function, operator or table that a workspace made: only pg_catalog is searched, and every name below is written with its schema.
SET search_path = pg_catalog, pg_temp;

-- The database belongs to db; the login roles may connect, and board_rw and the projects' owner
-- roles (through board_project) may make temporary tables.
-- Nobody but db may create schemas or extensions in it (CREATE on the database).
REVOKE ALL ON DATABASE board FROM PUBLIC;
GRANT CONNECT ON DATABASE board TO work, script, job, quiet, runner, backup, restore;
-- The projects' users (they act as their project's owner role, which never logs in itself).
GRANT CONNECT ON DATABASE board TO project1, project2, project3, project4;
REVOKE TEMPORARY ON DATABASE board FROM project1, project2, project3, project4;
-- The projects' command users: connect, never a temporary table, never anything of their own.
GRANT CONNECT ON DATABASE board TO projcmd1, projcmd2, projcmd3, projcmd4;
-- (and the roles they act as: the size of the database is asked as board_ro)
GRANT CONNECT ON DATABASE board TO board_rw, board_ro, board_assistant;
GRANT TEMPORARY ON DATABASE board TO board_rw, board_project;
REVOKE CREATE ON DATABASE board FROM board_rw, board_ro, board_assistant;
REVOKE TEMPORARY ON DATABASE board FROM board_ro, board_assistant, quiet, runner;

-- Everything of the workspace is in the schema public, which board_rw may fill and board_ro read.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO board_rw;
GRANT USAGE ON SCHEMA public TO board_ro, board_assistant;
REVOKE CREATE ON SCHEMA public FROM board_ro, board_assistant;

-- board_ro reads what is there and what board_rw makes later.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO board_ro;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO board_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE board_rw IN SCHEMA public GRANT SELECT ON TABLES TO board_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE board_rw IN SCHEMA public GRANT SELECT ON SEQUENCES TO board_ro;

-- Functions everyone may call by default that do more than compute a value: they write large
-- objects, hold locks that other sessions wait for, send notifications, or end other sessions.
-- Only board_rw may call those that write or lock; nobody but db may end another session, or move
-- a large object from or to a file of the server (lo_import and lo_export with a file name). The
-- projects' command users and owner roles (board_project) take advisory locks too: a package's own
-- lock (busy while its sync runs, or while it migrates).
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, p.proname
    FROM pg_catalog.pg_proc p
    WHERE p.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
      AND (p.proname::text OPERATOR(pg_catalog.~~) 'lo\_%' OR p.proname::text OPERATOR(pg_catalog.=) ANY (ARRAY['loread', 'lowrite'])
           OR p.proname::text OPERATOR(pg_catalog.~~) 'pg\_advisory\_%' OR p.proname::text OPERATOR(pg_catalog.~~) 'pg\_try\_advisory\_%'
           OR p.proname::text OPERATOR(pg_catalog.=) ANY (ARRAY['pg_notify', 'pg_cancel_backend', 'pg_terminate_backend']))
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM board_ro, board_assistant', f.sig);
    -- lo_import and lo_export read and write files as the server's own user, and nobody may reach
    -- the server's files, nor another user's through them: nobody but db.
    IF f.proname::text OPERATOR(pg_catalog.=) ANY (ARRAY['pg_cancel_backend', 'pg_terminate_backend', 'lo_import', 'lo_export']) THEN
      EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM board_rw', f.sig);
    ELSE
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO board_rw', f.sig);
    END IF;
    IF f.proname::text OPERATOR(pg_catalog.~~) 'pg\_advisory\_%' OR f.proname::text OPERATOR(pg_catalog.~~) 'pg\_try\_advisory\_%' THEN
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO projcmd1, projcmd2, projcmd3, projcmd4, board_project', f.sig);
    ELSE
      EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM projcmd1, projcmd2, projcmd3, projcmd4, board_project', f.sig);
    END IF;
  END LOOP;
END
$$;

-- The functions that run a query given to them as text, or read a table given
-- to them by name (ts_stat, ts_rewrite, query_to_xml and its kin), are refused by the hub's shape
-- check of a widget's query (crates/rules/src/manifest/sql.rs, QUERY_RUNNING_FUNCTIONS: the pattern below is
-- the same, and a test keeps it so). So that a query the check reads otherwise than PostgreSQL still
-- runs none of them, the role that runs widgets' queries for viewers cannot execute them: EXECUTE
-- goes from PUBLIC (which every role has, board_ro too) and from board_ro, and back to board_rw,
-- which reads everything anyway, so the owner's agent, scripts and jobs keep them. Built-in ones,
-- and those of an extension that db made (tablefunc's crosstab and connectby, xml2's xpath_table,
-- pg_background); board-db applies this file again after it made an extension. One of an extension
-- that is not there is not there to revoke. A function board_rw made is not touched: it runs with the
-- rights of the role that calls it, and so finds these closed to board_ro as well.
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::pg_catalog.regprocedure AS sig
    FROM pg_catalog.pg_proc p
    WHERE p.proname::text OPERATOR(pg_catalog.~) '^(ts_stat|ts_rewrite|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|crosstab\w*|connectby|xpath_table|pg_background\w*)$'
      AND (p.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
           OR EXISTS (SELECT FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) p.oid
                        AND d.deptype OPERATOR(pg_catalog.=) 'e'::"char"))
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM board_ro, board_assistant', f.sig);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO board_rw', f.sig);
  END LOOP;
END
$$;

-- The same for the check's other list (SIDE_EFFECT_FUNCTION, the same pattern below): the built-in
-- functions, and those of an extension db made (dblink's), that act on the server, its files,
-- replication or other sessions are not board_ro's either, those that PostgreSQL leaves to everyone (the replication slots' and logical messages'
-- among them) as well. board_ro keeps only what acts on its own session, which its read-only
-- transaction and the watchdog hold: set_config, pg_sleep, pg_sleep_for and pg_sleep_until, and
-- nextval and setval, which need rights on a sequence it does not have. board_rw keeps what
-- PostgreSQL gave everyone from the start (by pg_init_privs), except what the block above keeps
-- for db alone; what PostgreSQL gave its superusers alone stays so.
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::pg_catalog.regprocedure AS sig, p.proname::text AS name,
           NOT EXISTS (SELECT FROM pg_catalog.pg_init_privs i
                       WHERE i.classoid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                         AND i.objoid OPERATOR(pg_catalog.=) p.oid AND i.objsubid OPERATOR(pg_catalog.=) 0
                         AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(i.initprivs) a
                                         WHERE a.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid
                                           AND a.privilege_type OPERATOR(pg_catalog.=) 'EXECUTE')) AS everyones
    FROM pg_catalog.pg_proc p
    WHERE (p.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
           OR EXISTS (SELECT FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) p.oid
                        AND d.deptype OPERATOR(pg_catalog.=) 'e'::"char"))
      AND p.proname::text OPERATOR(pg_catalog.~) '^(set_config|setval|nextval|pg_sleep|pg_sleep_for|pg_sleep_until|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_switch_wal|pg_promote|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_\w+|pg_advisory\w*|pg_try_advisory\w*|pg_create_\w+|pg_drop_\w+|pg_logical_\w+|pg_replication_\w+|pg_backup_\w+|pg_start_backup|pg_stop_backup|pg_export_snapshot|pg_import_\w+|pg_file_\w+|pg_logdir_ls|pg_stat_reset\w*|pg_log_\w+|pg_wal_replay_\w+|lo_\w+|dblink\w*)$'
      AND p.proname::text OPERATOR(pg_catalog.<>) ALL (ARRAY['set_config', 'pg_sleep', 'pg_sleep_for', 'pg_sleep_until', 'nextval', 'setval'])
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM board_ro, board_assistant', f.sig);
    IF f.everyones AND f.name OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_cancel_backend', 'pg_terminate_backend', 'lo_import', 'lo_export']) THEN
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO board_rw', f.sig);
    END IF;
  END LOOP;
END
$$;

-- The guard: a check after every schema change, which no role but db can switch off. It keeps
-- board_ro a reader and board_assistant a reader with the person's tables,
-- also against board_rw, which owns the tables and could otherwise give them more, or make a
-- function that runs with board_rw's rights for whoever calls it:
--   - quiet and runner change no schema and no right at all, not even a comment;
--   - a project's schema keeps the projects' model (below: board.project_hold, board.project_problem,
--     board.project_outside), which runs first, so that what a project's statement gave too much is
--     taken back rather than refused;
--   - no function but db's, and a project's own in its schema, runs with its owner's rights
--     (SECURITY DEFINER);
--   - no function of board_rw's is open to everyone: a GRANT EXECUTE ... TO PUBLIC (how a package
--     that also runs on a plain PostgreSQL opens its functions) becomes the grant to board_ro, the
--     one role that reads (board_assistant inherits it; the login roles act as board_rw, board_ro or
--     board_assistant and are nothing on their own), so that what is open is always written in a
--     dump and comes back with a restore (pg_dump writes no rights for a function open to everyone);
--   - board_ro has nothing but SELECT on any table, view or sequence, and no default privilege
--     that would give it more on a later one;
--   - neither board_ro nor board_assistant holds MAINTAIN (PostgreSQL 17: it would let them lock,
--     vacuum and rewrite a table) or any right it could pass on (WITH GRANT OPTION);
--   - board_assistant holds, beyond board_ro's, exactly what board.assistant_grants names: INSERT,
--     UPDATE, DELETE on the tables there, each by its identity and by the name it had when the person
--     allowed it, and USAGE on the sequences those tables own for INSERT; never a table's shape, never
--     TRUNCATE, REFERENCES, TRIGGER, never a function, a default privilege or another role;
--   - a table open to the assistant has no rule, no table below it (inheritance or partition), and
--     no foreign key of another table that changes that table's rows when the assistant deletes or
--     updates one, unless that table is open to it for the same (board.assistant_problem).
CREATE SCHEMA IF NOT EXISTS board AUTHORIZATION db;
REVOKE ALL ON SCHEMA board FROM PUBLIC;

-- What the assistant may write now. Only
-- board.apply_assistant_grants below fills it, with what the runner hands over from the hub; a start
-- of the database empties it and takes every right of board_assistant's away, so that nothing of an
-- earlier start holds before the hub's list has come (a right the person took back while the
-- workspace was away is gone at the start, not applied again).
DROP TABLE IF EXISTS board.assistant_grants;
CREATE TABLE board.assistant_grants (
  table_oid oid PRIMARY KEY,
  table_name text NOT NULL,
  privileges text[] NOT NULL,
  -- The columns and their types the person saw, as board.assistant_shape says them.
  shape text NOT NULL
);
REVOKE ALL ON TABLE board.assistant_grants FROM PUBLIC;

-- The columns of a table and their types, in their order, as one digest: what the person's yes is to
-- besides the table's identity. A column added, dropped, renamed or given another type
-- makes another digest. What is hashed is a JSON list of [name, type] pairs, so that no name, whatever
-- it holds (a space, a newline), can stand for two columns.
CREATE OR REPLACE FUNCTION board.assistant_shape(t oid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_array(a.attname::text, pg_catalog.format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum), '[]'::jsonb)::text, 'UTF8')), 'hex')
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = t AND a.attnum > 0 AND NOT a.attisdropped
$$;
REVOKE ALL ON FUNCTION board.assistant_shape(oid) FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM board_assistant;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM board_assistant;

-- What a table of the schema public is, for the question the person is shown: whether it
-- is there, its identity, its kind, its columns (at most 200) and the server's estimate of its rows,
-- and what it carries that the assistant would reach through it: rules, tables below it, and the
-- foreign keys of other tables that change their rows when one of its rows is deleted or updated.
CREATE OR REPLACE FUNCTION board.assistant_table(t text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  c record;
BEGIN
  SELECT r.oid, r.relkind, r.reltuples INTO c FROM pg_catalog.pg_class r
  WHERE r.relnamespace = 'public'::regnamespace AND r.relname = t;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('table', t, 'exists', false);
  END IF;
  RETURN jsonb_build_object(
    'table', t,
    'exists', true,
    'oid', c.oid::bigint,
    'shape', board.assistant_shape(c.oid),
    'kind', CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view'
                 WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' WHEN 'S' THEN 'sequence' ELSE 'other' END,
    'rows', CASE WHEN c.reltuples < 0 THEN -1 ELSE c.reltuples::bigint END,
    'columns', coalesce((SELECT jsonb_agg(jsonb_build_object('name', a.attname, 'type', pg_catalog.format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum)
                         FROM (SELECT * FROM pg_catalog.pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped ORDER BY attnum LIMIT 200) a), '[]'::jsonb),
    'rules', (SELECT count(*) FROM pg_catalog.pg_rewrite w WHERE w.ev_class = c.oid AND w.rulename <> '_RETURN'),
    'children', coalesce((SELECT jsonb_agg(ch.relname ORDER BY ch.relname) FROM (SELECT r.relname FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class r ON r.oid = i.inhrelid WHERE i.inhparent = c.oid LIMIT 20) ch), '[]'::jsonb),
    'cascades', coalesce((SELECT jsonb_agg(jsonb_build_object('from', (SELECT r.relname FROM pg_catalog.pg_class r WHERE r.oid = k.conrelid), 'on', k.what, 'action', k.action) ORDER BY k.conrelid, k.what)
                          FROM (SELECT f.conrelid, 'delete' AS what, CASE f.confdeltype WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' ELSE 'set default' END AS action
                                FROM pg_catalog.pg_constraint f WHERE f.contype = 'f' AND f.confrelid = c.oid AND f.confdeltype IN ('c', 'n', 'd')
                                UNION ALL
                                SELECT f.conrelid, 'update', CASE f.confupdtype WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' ELSE 'set default' END
                                FROM pg_catalog.pg_constraint f WHERE f.contype = 'f' AND f.confrelid = c.oid AND f.confupdtype IN ('c', 'n', 'd')
                                LIMIT 20) k), '[]'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION board.assistant_table(text) FROM PUBLIC;

-- Why the table `t` cannot be open to the assistant with `privs`, while the tables in `open` (its
-- identity as text: the privileges it is open with) are; null when nothing keeps it.
--   - It must be a plain table of the schema public: PostgreSQL checks a right on a partitioned table,
--     and on a table that others inherit from, for that table only, so its partitions and children
--     would be written without the person having seen them.
--   - It has no rule: a rule's action runs with the rights of the table's owner, so the assistant's
--     insert could change any table.
--   - A foreign key of another table that deletes or changes that table's rows when a row of `t` is
--     deleted (ON DELETE CASCADE needs DELETE there, SET NULL and SET DEFAULT need UPDATE) or updated
--     (ON UPDATE CASCADE, SET NULL, SET DEFAULT need UPDATE) runs with that table's owner's rights:
--     the person opens that table for the same too, or the assistant gets neither.
CREATE OR REPLACE FUNCTION board.assistant_problem(t oid, privs text[], opened jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  c record;
  k record;
  there jsonb;
  child text;
BEGIN
  SELECT r.relkind, r.relnamespace, r.relname INTO c FROM pg_catalog.pg_class r WHERE r.oid = t;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reason', 'gone', 'detail', 'the table is no longer there');
  END IF;
  IF c.relnamespace <> 'public'::regnamespace OR c.relkind <> 'r' THEN
    RETURN jsonb_build_object('reason', 'not_a_table', 'detail', pg_catalog.format('%s is not a plain table (a partitioned table, a view or the like); only a plain table can be opened', c.relname));
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_rewrite w WHERE w.ev_class = t AND w.rulename <> '_RETURN') THEN
    RETURN jsonb_build_object('reason', 'has_rule', 'detail', pg_catalog.format('%s has a rule (CREATE RULE), whose action would run with its owner''s rights', c.relname));
  END IF;
  SELECT r.relname INTO child FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class r ON r.oid = i.inhrelid WHERE i.inhparent = t LIMIT 1;
  IF child IS NOT NULL THEN
    RETURN jsonb_build_object('reason', 'has_children', 'detail', pg_catalog.format('%s has a table below it (%s, by inheritance or as a partition), which would be written through it', c.relname, child));
  END IF;
  FOR k IN SELECT f.conrelid, r.relname AS other, f.confdeltype, f.confupdtype FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_class r ON r.oid = f.conrelid
           WHERE f.contype = 'f' AND f.confrelid = t LOOP
    there := opened -> (k.conrelid::text);
    IF 'DELETE' = ANY (privs) AND k.confdeltype = 'c' AND NOT coalesce(there ? 'DELETE', false) THEN
      RETURN jsonb_build_object('reason', 'cascade', 'detail', pg_catalog.format('%s refers to %s with ON DELETE CASCADE: open %s for delete too, or change that key', k.other, c.relname, k.other), 'other', k.other);
    END IF;
    IF 'DELETE' = ANY (privs) AND k.confdeltype IN ('n', 'd') AND NOT coalesce(there ? 'UPDATE', false) THEN
      RETURN jsonb_build_object('reason', 'cascade', 'detail', pg_catalog.format('%s refers to %s with ON DELETE SET NULL or SET DEFAULT: open %s for update too, or change that key', k.other, c.relname, k.other), 'other', k.other);
    END IF;
    IF 'UPDATE' = ANY (privs) AND k.confupdtype IN ('c', 'n', 'd') AND NOT coalesce(there ? 'UPDATE', false) THEN
      RETURN jsonb_build_object('reason', 'cascade', 'detail', pg_catalog.format('%s refers to %s with ON UPDATE CASCADE, SET NULL or SET DEFAULT: open %s for update too, or change that key', k.other, c.relname, k.other), 'other', k.other);
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION board.assistant_problem(oid, text[], jsonb) FROM PUBLIC;

-- Applies the person's list, as the hub sent it through the runner (`wanted`: [{"table", "oid",
-- "privileges": ["insert" | "update" | "delete", …]}]), and nothing else: every right of
-- board_assistant's is taken first, then each table is opened that is still the one the person
-- allowed (the same identity under the same name), is a plain table, and has nothing that reaches
-- further (board.assistant_problem, until no table of the list keeps another from it). The answer
-- says for each entry whether it holds and, when not, why; when the name is carried by another
-- table now (dropped and made again, or another renamed into its place), what that table is, so that
-- the person is asked again. `tookBack`: whether a right that held before holds no more (board-db
-- then ends the assistant's sessions, which keep a right they had while a statement runs).
CREATE OR REPLACE FUNCTION board.apply_assistant_grants(wanted jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  before jsonb;
  cand jsonb := '{}'::jsonb;
  names jsonb := '{}'::jsonb;
  shapes jsonb := '{}'::jsonb;
  results jsonb := '[]'::jsonb;
  g jsonb;
  t text;
  o oid;
  ps text[];
  c record;
  p jsonb;
  key text;
  val jsonb;
  changed boolean;
  s record;
  took boolean;
BEGIN
  SELECT coalesce(jsonb_object_agg(table_oid::text, to_jsonb(privileges)), '{}'::jsonb) INTO before FROM board.assistant_grants;
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM board_assistant;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM board_assistant;
  DELETE FROM board.assistant_grants;
  IF jsonb_typeof(wanted) IS DISTINCT FROM 'array' OR jsonb_array_length(wanted) > 200 THEN
    RAISE EXCEPTION 'the list of tables for the assistant must be a list of at most 200';
  END IF;
  FOR g IN SELECT * FROM jsonb_array_elements(wanted) LOOP
    t := CASE WHEN jsonb_typeof(g) = 'object' THEN g ->> 'table' END;
    IF t IS NULL OR t !~ '^[A-Za-z_][A-Za-z0-9_]{0,62}$' OR coalesce(g ->> 'oid', '') !~ '^[1-9][0-9]{0,9}$'
       OR jsonb_typeof(g -> 'privileges') IS DISTINCT FROM 'array' OR coalesce(g ->> 'shape', '') !~ '^[0-9a-f]{64}$' THEN
      results := results || jsonb_build_array(jsonb_build_object('table', left(coalesce(t, ''), 63), 'held', false, 'reason', 'invalid', 'detail', 'not a table, identity and rights'));
      CONTINUE;
    END IF;
    IF (g ->> 'oid')::bigint > 4294967295 THEN
      results := results || jsonb_build_array(jsonb_build_object('table', t, 'held', false, 'reason', 'invalid', 'detail', 'not an identity'));
      CONTINUE;
    END IF;
    o := (g ->> 'oid')::bigint::oid;
    ps := ARRAY(SELECT x FROM unnest(ARRAY['INSERT', 'UPDATE', 'DELETE']) x
                WHERE lower(x) IN (SELECT jsonb_array_elements_text(g -> 'privileges')));
    IF cardinality(ps) = 0 OR cand ? o::text THEN
      results := results || jsonb_build_array(jsonb_build_object('table', t, 'oid', o::bigint, 'held', false, 'reason', 'invalid', 'detail', 'no right named, or the table twice'));
      CONTINUE;
    END IF;
    SELECT r.relname, r.relnamespace INTO c FROM pg_catalog.pg_class r WHERE r.oid = o;
    IF NOT FOUND OR c.relnamespace <> 'public'::regnamespace OR c.relname <> t THEN
      IF EXISTS (SELECT FROM pg_catalog.pg_class r WHERE r.relnamespace = 'public'::regnamespace AND r.relname = t) THEN
        results := results || jsonb_build_array(jsonb_build_object('table', t, 'oid', o::bigint, 'held', false, 'reason', 'changed',
          'detail', pg_catalog.format('%s is another table now than the one that was allowed (dropped and made again, or another renamed into its place)', t), 'now', board.assistant_table(t)));
      ELSE
        results := results || jsonb_build_array(jsonb_build_object('table', t, 'oid', o::bigint, 'held', false, 'reason', 'gone', 'detail', pg_catalog.format('there is no table %s any more', t)));
      END IF;
      CONTINUE;
    END IF;
    IF board.assistant_shape(o) <> g ->> 'shape' THEN
      results := results || jsonb_build_array(jsonb_build_object('table', t, 'oid', o::bigint, 'held', false, 'reason', 'changed',
        'detail', pg_catalog.format('the columns of %s are not the ones that were allowed (one added, dropped, renamed or of another type)', t), 'now', board.assistant_table(t)));
      CONTINUE;
    END IF;
    cand := cand || jsonb_build_object(o::text, to_jsonb(ps));
    shapes := shapes || jsonb_build_object(o::text, g ->> 'shape');
    names := names || jsonb_build_object(o::text, t);
  END LOOP;
  -- What keeps a table from being opened, also because of another that is not: until nothing changes.
  LOOP
    changed := false;
    FOR key IN SELECT jsonb_object_keys(cand) LOOP
      IF NOT cand ? key THEN
        CONTINUE;
      END IF;
      p := board.assistant_problem(key::oid, ARRAY(SELECT jsonb_array_elements_text(cand -> key)), cand);
      IF p IS NOT NULL THEN
        results := results || jsonb_build_array(jsonb_build_object('table', names ->> key, 'oid', key::bigint, 'held', false) || p);
        cand := cand - key;
        changed := true;
      END IF;
    END LOOP;
    EXIT WHEN NOT changed;
  END LOOP;
  FOR key, val IN SELECT * FROM jsonb_each(cand) LOOP
    ps := ARRAY(SELECT jsonb_array_elements_text(val));
    t := names ->> key;
    INSERT INTO board.assistant_grants (table_oid, table_name, privileges, shape) VALUES (key::oid, t, ps, shapes ->> key);
    EXECUTE pg_catalog.format('GRANT %s ON TABLE public.%I TO board_assistant', array_to_string(ps, ', '), t);
    IF 'INSERT' = ANY (ps) THEN
      FOR s IN SELECT seq.oid FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class seq ON seq.oid = d.objid
               WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.refclassid = 'pg_catalog.pg_class'::regclass
                 AND d.refobjid = key::oid AND d.deptype IN ('a', 'i') AND seq.relkind = 'S' AND seq.relnamespace = 'public'::regnamespace LOOP
        EXECUTE pg_catalog.format('GRANT USAGE ON SEQUENCE %s TO board_assistant', s.oid::regclass);
      END LOOP;
    END IF;
    results := results || jsonb_build_array(jsonb_build_object('table', t, 'oid', key::bigint, 'held', true));
  END LOOP;
  SELECT EXISTS (SELECT FROM jsonb_each(before) b, jsonb_array_elements_text(b.value) x WHERE NOT coalesce((cand -> b.key) ? x, false)) INTO took;
  RETURN jsonb_build_object('results', results, 'tookBack', took);
END
$$;
REVOKE ALL ON FUNCTION board.apply_assistant_grants(jsonb) FROM PUBLIC;

-- The projects. A project's schema is named as the project; every schema of the database but
-- public, board, information_schema and pg_* is one (nobody but db makes a schema, and db makes one
-- only for a project: runner/exec/board-db, project_schema). Each belongs to an owner role of its
-- own, proj_<name>, which owns the schema and everything in it and nothing else, for as long as the
-- schema exists; it never logs in. A project slot's users act for the project the slot holds:
--   - project<n> (its refresh, connect script and jobs) logs in and acts as proj_<name>: a member of
--     it WITH SET TRUE, INHERIT FALSE and the setting "role" in the database board, and of nothing
--     else, so it cannot SET ROLE anywhere else, also not from code of the package's that runs in
--     its session; a project's own runs therefore reach their schema and nothing else;
--   - projcmd<n> (the commands the assistant runs) holds, by name, the rows of that schema's base
--     tables, its sequences and its functions, never their shape.
-- board.slots says which schema each slot holds; only board.bind_slot fills it, as the runner asks
-- (board-db's request "slot"), and it is kept over starts: at every start each binding is put on
-- again (board.slot_settings), so that a project's run just after a start finds its rights.
--
-- What every project's schema keeps (board.project_hold, at a binding, at every start, and in the
-- guard after every change of a project's schema or of rights):
--   - proj_<name> owns the schema and everything in it, and every function and procedure of its runs
--     with its rights whoever calls it (SECURITY DEFINER: inside one PostgreSQL refuses SET ROLE), so
--     that the package's code that a reader reaches through a view, or a write through a trigger, runs
--     as the project and never as the reader; and it finds names in the project's schema whoever calls
--     it (SET search_path = <name>, pg_temp: an unqualified name means the project's own for every
--     caller, and no temporary table of a caller's stands in for one of the project's);
--   - board_ro and board_rw use the schema, read every table, view and sequence, and call every
--     function (backups, the tiles' queries, the builder and the assistant read a project's tables
--     and never write them or change their shape); the bound command user holds what its binding
--     gives; nobody else, PUBLIC included, holds anything there;
--   - proj_<name> holds nothing outside its schema but what board_project holds (temporary tables,
--     advisory locks), and no other role of the workspace's slots holds anything outside what its
--     binding gives (board.project_outside);
--   - proj_<name> changes the shape of anything, temporary or not, only in the project's own runs,
--     db's and a restore's, never in the session of a caller of its functions
--     (board.project_shape_here).
-- And what the guard refuses there (board.project_problem): row-level security and policies (a
-- policy runs as the reader, and a backup reads every row); a foreign key, inheritance or a partition
-- between a project's schema and another schema (a key's action runs with the other table's owner's
-- rights); and a view, rule, default, check or trigger condition, an aggregate or an operator that
-- calls one of the functions below, which would run with the rights of whoever reads or writes it.

-- Left by the first form of the command roles: taken out of a database that has them. This block
-- goes again in one piece once no database has them.
DROP FUNCTION IF EXISTS board.rebind_command_roles(text);
DROP FUNCTION IF EXISTS board.bind_command_role(integer, text);
DROP FUNCTION IF EXISTS board.command_role_hold_some(integer, oid[], oid[]);
DROP FUNCTION IF EXISTS board.command_role_hold(integer);
DROP TABLE IF EXISTS board.command_roles;
-- (end of what the first form of the command roles left)

CREATE TABLE IF NOT EXISTS board.slots (
  slot integer PRIMARY KEY CHECK (slot BETWEEN 1 AND 4),
  schema text NOT NULL UNIQUE
);
REVOKE ALL ON TABLE board.slots FROM PUBLIC;

-- The functions that a project's view, rule, default, check or trigger condition must not call: the
-- two lists above (those that run a query given as text or read a table given by name, and those
-- that act on the server, its files, other sessions or the session's own settings), with set_config,
-- nextval and setval, but without pg_sleep and its kin. Made again at every start (and after an
-- extension was made, when board-db applies this file again).
CREATE TABLE IF NOT EXISTS board.reader_side_functions (fn oid PRIMARY KEY);
REVOKE ALL ON TABLE board.reader_side_functions FROM PUBLIC;
DELETE FROM board.reader_side_functions;
INSERT INTO board.reader_side_functions (fn)
SELECT p.oid FROM pg_catalog.pg_proc p
WHERE (p.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
       OR EXISTS (SELECT FROM pg_catalog.pg_depend d
                  WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                    AND d.objid OPERATOR(pg_catalog.=) p.oid
                    AND d.deptype OPERATOR(pg_catalog.=) 'e'::"char"))
  AND (p.proname::text OPERATOR(pg_catalog.~) '^(ts_stat|ts_rewrite|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|crosstab\w*|connectby|xpath_table|pg_background\w*)$'
       OR p.proname::text OPERATOR(pg_catalog.~) '^(set_config|setval|nextval|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_switch_wal|pg_promote|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_\w+|pg_advisory\w*|pg_try_advisory\w*|pg_create_\w+|pg_drop_\w+|pg_logical_\w+|pg_replication_\w+|pg_backup_\w+|pg_start_backup|pg_stop_backup|pg_export_snapshot|pg_import_\w+|pg_file_\w+|pg_logdir_ls|pg_stat_reset\w*|pg_log_\w+|pg_wal_replay_\w+|lo_\w+|dblink\w*)$');

-- Whether a schema's name is a project's (board-db's rule, runner/exec/board-db PROJECT_SCHEMA).
CREATE OR REPLACE FUNCTION board.project_name(name text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT name ~ '^[a-z][a-z0-9_]{0,31}$' AND name !~ '^pg_' AND name NOT IN ('public', 'board', 'information_schema')
$$;
REVOKE ALL ON FUNCTION board.project_name(text) FROM PUBLIC;

-- What the guard refuses in the project's schema `sid`, looked at for the objects `touched` (all when
-- null): the sentence of the first thing found, or null.
CREATE OR REPLACE FUNCTION board.project_problem(sid oid, touched oid[]) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  nsp_name text := (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = sid);
  bad record;
BEGIN
  SELECT c.oid::regclass AS rel INTO bad FROM pg_catalog.pg_class c
  WHERE c.relnamespace = sid AND (touched IS NULL OR c.oid = ANY (touched))
    AND (c.relrowsecurity OR c.relforcerowsecurity OR EXISTS (SELECT FROM pg_catalog.pg_policy y WHERE y.polrelid = c.oid))
  LIMIT 1;
  IF FOUND THEN
    RETURN 'not allowed in this workspace: the tables of a project''s schema have no row-level security; they stay readable to the workspace''s backups, tiles and builder';
  END IF;
  SELECT o.relnamespace::regnamespace AS other INTO bad
  FROM (SELECT k.conrelid AS a, k.confrelid AS b FROM pg_catalog.pg_constraint k WHERE k.contype = 'f'
        UNION ALL SELECT i.inhrelid, i.inhparent FROM pg_catalog.pg_inherits i) l
  JOIN pg_catalog.pg_class ca ON ca.oid = l.a JOIN pg_catalog.pg_class cb ON cb.oid = l.b
  JOIN pg_catalog.pg_class o ON o.oid = CASE WHEN ca.relnamespace = sid THEN l.b ELSE l.a END
  WHERE (ca.relnamespace = sid) <> (cb.relnamespace = sid)
    AND (touched IS NULL OR l.a = ANY (touched) OR l.b = ANY (touched))
  LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.format('not allowed in this workspace: a foreign key or a table family between the project''s schema %s and %s', nsp_name, bad.other);
  END IF;
  -- What runs as the reader or the writer: a view's query and a rule's action, a column's default or
  -- generated expression, a domain's default, a check (also a domain's), a trigger's condition. A materialized view's
  -- query runs as its owner. The functions an expression calls are read from its stored tree (a call,
  -- an operator's function, an aggregate or a window function): PostgreSQL records no dependency on a
  -- built-in function. A default may name nextval only with a sequence written out.
  SELECT x.what, c.fn::regprocedure AS fn INTO bad
  FROM (
    SELECT CASE WHEN w.rulename = '_RETURN' THEN pg_catalog.format('the view %s', r.oid::regclass) ELSE pg_catalog.format('the rule %I of %s', w.rulename, r.oid::regclass) END AS what,
           w.ev_action::text || coalesce(w.ev_qual::text, '') AS tree, NULL::text AS expr
    FROM pg_catalog.pg_rewrite w JOIN pg_catalog.pg_class r ON r.oid = w.ev_class
    WHERE r.relnamespace = sid AND (touched IS NULL OR r.oid = ANY (touched)) AND NOT (w.rulename = '_RETURN' AND r.relkind = 'm')
    UNION ALL
    SELECT pg_catalog.format('a default of %s', r.oid::regclass), a.adbin::text, pg_catalog.pg_get_expr(a.adbin, a.adrelid)
    FROM pg_catalog.pg_attrdef a JOIN pg_catalog.pg_class r ON r.oid = a.adrelid
    WHERE r.relnamespace = sid AND (touched IS NULL OR r.oid = ANY (touched))
    UNION ALL
    SELECT pg_catalog.format('the default of the domain %s', t.oid::regtype), t.typdefaultbin::text, pg_catalog.pg_get_expr(t.typdefaultbin, 0)
    FROM pg_catalog.pg_type t
    WHERE t.typnamespace = sid AND t.typdefaultbin IS NOT NULL AND (touched IS NULL OR t.oid = ANY (touched))
    UNION ALL
    SELECT pg_catalog.format('the check %I of %s', k.conname, CASE WHEN k.conrelid <> 0 THEN k.conrelid::regclass::text ELSE 'the domain ' || k.contypid::regtype::text END), k.conbin::text, NULL
    FROM pg_catalog.pg_constraint k
    WHERE k.connamespace = sid AND k.conbin IS NOT NULL AND (touched IS NULL OR k.conrelid = ANY (touched) OR k.contypid = ANY (touched))
    UNION ALL
    SELECT pg_catalog.format('the condition of the trigger %I of %s', g.tgname, r.oid::regclass), g.tgqual::text, NULL
    FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class r ON r.oid = g.tgrelid
    WHERE r.relnamespace = sid AND NOT g.tgisinternal AND g.tgqual IS NOT NULL AND (touched IS NULL OR r.oid = ANY (touched))
  ) x
  CROSS JOIN LATERAL (
    SELECT m[2]::oid AS fn FROM pg_catalog.regexp_matches(x.tree, ':(funcid|opfuncid|aggfnoid|winfnoid) ([0-9]+)', 'g') m
    UNION
    SELECT o.oprcode::oid FROM pg_catalog.regexp_matches(x.tree, ':opno ([0-9]+)', 'g') m JOIN pg_catalog.pg_operator o ON o.oid = m[1]::oid
  ) c
  JOIN board.reader_side_functions f ON f.fn = c.fn
  WHERE NOT (x.expr IS NOT NULL AND (SELECT p.proname FROM pg_catalog.pg_proc p WHERE p.oid = c.fn) = 'nextval'
             AND pg_catalog.regexp_replace(x.expr, $r$nextval\('([^']|'')*'::regclass\)$r$, '', 'g') !~ 'nextval\(')
  LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.format('not allowed in this workspace: %s of the project''s schema %s calls %s, which would run with the rights of whoever reads or writes it', bad.what, nsp_name, bad.fn);
  END IF;
  -- An aggregate's or an operator's function runs as whoever uses it.
  SELECT pg_catalog.format('the aggregate %s', p.oid::regprocedure) AS what, f.fn::regprocedure AS fn INTO bad
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_aggregate g ON g.aggfnoid = p.oid
  JOIN board.reader_side_functions f ON f.fn IN (g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.aggserialfn, g.aggdeserialfn, g.aggmtransfn, g.aggminvtransfn, g.aggmfinalfn)
  WHERE p.pronamespace = sid AND (touched IS NULL OR p.oid = ANY (touched))
  LIMIT 1;
  IF NOT FOUND THEN
    SELECT pg_catalog.format('the operator %s', o.oid::regoperator) AS what, f.fn::regprocedure AS fn INTO bad
    FROM pg_catalog.pg_operator o JOIN board.reader_side_functions f ON f.fn = o.oprcode::oid
    WHERE o.oprnamespace = sid AND (touched IS NULL OR o.oid = ANY (touched))
    LIMIT 1;
  END IF;
  IF FOUND THEN
    RETURN pg_catalog.format('not allowed in this workspace: %s of the project''s schema %s calls %s, which would run with the rights of whoever reads or writes it', bad.what, nsp_name, bad.fn);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION board.project_problem(oid, oid[]) FROM PUBLIC;

-- The search path every function of the project's schema `name` runs with: the schema, then pg_temp
-- (pg_catalog, not named, comes first). As PostgreSQL keeps it in pg_proc.proconfig when `setting`.
CREATE OR REPLACE FUNCTION board.project_path(name text, setting boolean) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN setting THEN 'search_path=' ELSE '' END || pg_catalog.quote_ident(name) || ', pg_temp'
$$;
REVOKE ALL ON FUNCTION board.project_path(text, boolean) FROM PUBLIC;

-- Keeps the rights on the project's schema `sid` to the model above, for the objects `touched`
-- (relations, functions and types; all of them when null, and then also the schema's own rights and
-- the default privileges): what is more is taken back, what the readers miss is given back, and the
-- project's functions are made to run with its rights; each is said in a notice. A schema that does
-- not belong to its owner role (yet: board.project_put_right moves it) is left.
CREATE OR REPLACE FUNCTION board.project_hold(sid oid, touched oid[]) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  nsp_name text := (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = sid);
  rid oid;
  ro oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_ro');
  rw oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_rw');
  cmds oid[];
  readers oid[];
  x record;
  role_name text;
  kind text;
BEGIN
  IF nsp_name IS NULL OR NOT board.project_name(nsp_name) THEN
    RETURN;
  END IF;
  rid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'proj_' || nsp_name);
  IF rid IS NULL OR rid <> (SELECT nspowner FROM pg_catalog.pg_namespace WHERE oid = sid) THEN
    RETURN;
  END IF;
  -- The bound command user, when the schema's project has a slot (none or one).
  cmds := ARRAY(SELECT r.oid FROM board.slots s JOIN pg_catalog.pg_roles r ON r.rolname = 'projcmd' || s.slot WHERE s.schema = nsp_name);
  readers := ARRAY[ro, rw];
  -- The project's functions and procedures run with its rights, whoever calls them, and find names
  -- in its schema alone, whatever the caller's search path (pg_temp last, so that no temporary table
  -- of a caller's stands in for one of the project's).
  FOR x IN SELECT p.oid::regprocedure AS sig, p.prosecdef AS was FROM pg_catalog.pg_proc p
           WHERE p.pronamespace = sid AND p.proowner = rid AND p.prokind IN ('f', 'p')
             AND (NOT p.prosecdef OR NOT coalesce(board.project_path(nsp_name, true) = ANY (p.proconfig), false))
             AND (touched IS NULL OR p.oid = ANY (touched))
           ORDER BY p.oid LOOP
    EXECUTE pg_catalog.format('ALTER ROUTINE %s SECURITY DEFINER SET search_path = %s', x.sig, board.project_path(nsp_name, false));
    IF x.was THEN
      RAISE NOTICE '% finds names in the project''s schema, whoever calls it (search_path %)', x.sig, board.project_path(nsp_name, false);
    ELSE
      RAISE NOTICE '% is the project''s own: it runs with the project''s rights, whoever calls it, and finds names in the project''s schema (search_path %)', x.sig, board.project_path(nsp_name, false);
    END IF;
  END LOOP;
  -- Relations and sequences: whoever holds more than the model gives it, also on a column or with
  -- the right to pass it on, loses what is more (only that: a right the model gives is never taken
  -- in between).
  FOR x IN
    SELECT h.grantee, h.kind, pg_catalog.string_agg(h.rel::regclass::text, ', ' ORDER BY h.rel) AS rels,
           pg_catalog.string_agg(h.rel::regclass::text, ', ' ORDER BY h.rel) FILTER (WHERE h.more) AS more,
           pg_catalog.string_agg(h.rel::regclass::text, ', ' ORDER BY h.rel) FILTER (WHERE h.passes) AS passes
    FROM (
      SELECT c.oid AS rel, a.grantee,
             CASE WHEN c.relkind = 'S' THEN 'S' WHEN c.relkind IN ('r', 'p', 'v') THEN 'w' ELSE 'm' END AS kind,
             bool_or(NOT (a.privilege_type = ANY (
               CASE WHEN a.grantee = ANY (readers) THEN ARRAY['SELECT']
                    WHEN a.grantee = ANY (cmds) AND c.relkind IN ('r', 'p', 'v') THEN ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']
                    WHEN a.grantee = ANY (cmds) AND c.relkind = 'S' THEN ARRAY['SELECT', 'USAGE']
                    WHEN a.grantee = ANY (cmds) THEN ARRAY['SELECT']
                    ELSE ARRAY[]::text[] END))) AS more,
             bool_or(a.is_grantable) AS passes
      FROM pg_catalog.pg_class c
      CROSS JOIN LATERAL (
        SELECT e.grantee, e.privilege_type, e.is_grantable FROM pg_catalog.aclexplode(c.relacl) e
        UNION ALL
        SELECT e.grantee, e.privilege_type, e.is_grantable FROM pg_catalog.pg_attribute t, pg_catalog.aclexplode(t.attacl) e
        WHERE t.attrelid = c.oid AND t.attacl IS NOT NULL
      ) a
      WHERE c.relnamespace = sid AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND (touched IS NULL OR c.oid = ANY (touched))
        AND a.grantee <> c.relowner
      GROUP BY c.oid, c.relkind, a.grantee
      HAVING bool_or(a.is_grantable OR NOT (a.privilege_type = ANY (
               CASE WHEN a.grantee = ANY (readers) THEN ARRAY['SELECT']
                    WHEN a.grantee = ANY (cmds) AND c.relkind IN ('r', 'p', 'v') THEN ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']
                    WHEN a.grantee = ANY (cmds) AND c.relkind = 'S' THEN ARRAY['SELECT', 'USAGE']
                    WHEN a.grantee = ANY (cmds) THEN ARRAY['SELECT']
                    ELSE ARRAY[]::text[] END)))
    ) h
    GROUP BY h.grantee, h.kind
  LOOP
    role_name := CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(x.grantee)) END;
    IF NOT (x.grantee = ANY (readers) OR x.grantee = ANY (cmds)) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE %s FROM %s', x.rels, role_name);
      RAISE NOTICE '% holds nothing on the project''s schema %: taken back on %', role_name, nsp_name, x.rels;
      CONTINUE;
    END IF;
    -- Each statement mends what it looks at whole: the guard runs again after it, and finds the rest.
    IF x.more IS NOT NULL THEN
      EXECUTE pg_catalog.format('REVOKE %s ON %s %s FROM %s',
        CASE WHEN x.kind = 'S' AND x.grantee = ANY (cmds) THEN 'UPDATE'
             WHEN x.kind = 'S' THEN 'USAGE, UPDATE'
             WHEN x.kind = 'w' AND x.grantee = ANY (cmds) THEN 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN'
             ELSE 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN' END,
        CASE WHEN x.kind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, x.more, role_name);
    END IF;
    IF x.passes IS NOT NULL THEN
      EXECUTE pg_catalog.format('REVOKE GRANT OPTION FOR ALL ON %s %s FROM %s', CASE WHEN x.kind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, x.passes, role_name);
    END IF;
    IF x.grantee = ANY (cmds) THEN
      RAISE NOTICE '% only reads and writes rows in the project''s schema %: what was more taken back on %', role_name, nsp_name, x.rels;
    ELSE
      RAISE NOTICE '% only reads in the project''s schema %: what was more taken back on %', role_name, nsp_name, x.rels;
    END IF;
  END LOOP;
  FOR x IN SELECT r.grantee, pg_catalog.string_agg(c.oid::regclass::text, ', ' ORDER BY c.oid) AS rels
           FROM pg_catalog.pg_class c, unnest(readers) r(grantee)
           WHERE c.relnamespace = sid AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND (touched IS NULL OR c.oid = ANY (touched))
             AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = r.grantee AND a.privilege_type = 'SELECT')
           GROUP BY r.grantee LOOP
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE %s TO %I', x.rels, pg_catalog.pg_get_userbyid(x.grantee));
    RAISE NOTICE 'the tables of a project stay readable to the workspace (backups, tiles, the builder): SELECT given back to % on %', pg_catalog.pg_get_userbyid(x.grantee), x.rels;
  END LOOP;
  -- Functions: the readers and the bound command user call them, nobody else (everyone's EXECUTE
  -- becomes the readers').
  FOR x IN
    SELECT h.grantee, pg_catalog.string_agg(h.fn::regprocedure::text, ', ' ORDER BY h.fn) AS fns
    FROM (
      SELECT p.oid AS fn, a.grantee
      FROM pg_catalog.pg_proc p, pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE p.pronamespace = sid AND (touched IS NULL OR p.oid = ANY (touched)) AND a.grantee <> p.proowner
      GROUP BY p.oid, a.grantee
      HAVING bool_or(a.is_grantable OR NOT (a.grantee = ANY (readers) OR a.grantee = ANY (cmds)))
    ) h
    GROUP BY h.grantee
  LOOP
    role_name := CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(x.grantee)) END;
    IF x.grantee = ANY (readers) OR x.grantee = ANY (cmds) THEN
      EXECUTE pg_catalog.format('REVOKE GRANT OPTION FOR EXECUTE ON ROUTINE %s FROM %s', x.fns, role_name);
    ELSE
      EXECUTE pg_catalog.format('REVOKE ALL ON ROUTINE %s FROM %s', x.fns, role_name);
    END IF;
    IF x.grantee <> 0 AND NOT (x.grantee = ANY (readers) OR x.grantee = ANY (cmds)) THEN
      RAISE NOTICE '% holds nothing on the project''s schema %: taken back on %', role_name, nsp_name, x.fns;
    END IF;
  END LOOP;
  FOR x IN SELECT r.grantee, pg_catalog.string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid) AS fns
           FROM pg_catalog.pg_proc p, unnest(readers) r(grantee)
           WHERE p.pronamespace = sid AND (touched IS NULL OR p.oid = ANY (touched))
             AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                             WHERE a.grantee = r.grantee AND a.privilege_type = 'EXECUTE')
           GROUP BY r.grantee LOOP
    EXECUTE pg_catalog.format('GRANT EXECUTE ON ROUTINE %s TO %I', x.fns, pg_catalog.pg_get_userbyid(x.grantee));
  END LOOP;
  -- Types: nobody but the readers and the bound command user holds a right named for it (what
  -- PostgreSQL gives everyone on a type stays: it lets nobody into the schema).
  FOR x IN SELECT a.grantee, pg_catalog.string_agg(DISTINCT t.oid::regtype::text, ', ') AS types
           FROM pg_catalog.pg_type t, pg_catalog.aclexplode(t.typacl) a
           WHERE t.typnamespace = sid AND t.typacl IS NOT NULL AND (touched IS NULL OR t.oid = ANY (touched))
             AND a.grantee NOT IN (0, t.typowner) AND NOT (a.grantee = ANY (readers) OR a.grantee = ANY (cmds))
           GROUP BY a.grantee LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON TYPE %s FROM %I', x.types, pg_catalog.pg_get_userbyid(x.grantee));
    RAISE NOTICE '% holds nothing on the project''s schema %: taken back on %', pg_catalog.pg_get_userbyid(x.grantee), nsp_name, x.types;
  END LOOP;
  IF touched IS NOT NULL THEN
    RETURN;
  END IF;
  -- The schema: the readers and the bound command user use it, nobody else.
  FOR x IN SELECT a.grantee, bool_or(a.privilege_type <> 'USAGE') AS more, bool_or(a.is_grantable) AS passes
           FROM pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
           WHERE n.oid = sid AND a.grantee <> rid
           GROUP BY a.grantee
           HAVING bool_or(a.is_grantable OR a.privilege_type <> 'USAGE' OR NOT (a.grantee = ANY (readers) OR a.grantee = ANY (cmds))) LOOP
    role_name := CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(x.grantee)) END;
    IF x.grantee = ANY (readers) OR x.grantee = ANY (cmds) THEN
      IF x.more THEN
        EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA %I FROM %s', nsp_name, role_name);
      END IF;
      IF x.passes THEN
        EXECUTE pg_catalog.format('REVOKE GRANT OPTION FOR USAGE ON SCHEMA %I FROM %s', nsp_name, role_name);
      END IF;
    ELSE
      EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA %I FROM %s', nsp_name, role_name);
    END IF;
    RAISE NOTICE '% holds no more than USAGE on the project''s schema %: taken back', role_name, nsp_name;
  END LOOP;
  FOR x IN SELECT r.grantee FROM unnest(readers || cmds) r(grantee)
           WHERE r.grantee IS NOT NULL AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
                                                       WHERE n.oid = sid AND a.grantee = r.grantee AND a.privilege_type = 'USAGE') LOOP
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA %I TO %I', nsp_name, pg_catalog.pg_get_userbyid(x.grantee));
    IF NOT (x.grantee = ANY (cmds)) THEN
      RAISE NOTICE 'the project''s schema % stays readable to the workspace (backups, tiles, the builder): USAGE given back to %', nsp_name, pg_catalog.pg_get_userbyid(x.grantee);
    END IF;
  END LOOP;
  -- Default privileges: only the owner role's own, which give the readers and the bound command
  -- user their rights on what the project makes later in its schema, and keep its functions from
  -- everyone. Any other is taken back; one that is missing is set again.
  FOR x IN
    SELECT DISTINCT d.defaclrole, d.defaclnamespace, d.defaclobjtype, a.grantee
    FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
    WHERE (d.defaclrole = rid OR d.defaclnamespace = sid)
      AND NOT (d.defaclrole = rid AND a.grantee = rid)
      AND NOT (d.defaclrole = rid AND d.defaclnamespace = 0 AND d.defaclobjtype = 'T' AND a.grantee = 0 AND a.privilege_type = 'USAGE' AND NOT a.is_grantable)
      AND NOT (d.defaclrole = rid AND d.defaclnamespace = sid AND NOT a.is_grantable AND (
             (a.grantee = ANY (readers) AND a.privilege_type = CASE d.defaclobjtype WHEN 'r' THEN 'SELECT' WHEN 'S' THEN 'SELECT' WHEN 'f' THEN 'EXECUTE' WHEN 'T' THEN 'USAGE' END)
          OR (a.grantee = ANY (cmds) AND a.privilege_type = ANY (CASE d.defaclobjtype WHEN 'r' THEN ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] WHEN 'S' THEN ARRAY['SELECT', 'USAGE']
                                                                              WHEN 'f' THEN ARRAY['EXECUTE'] WHEN 'T' THEN ARRAY['USAGE'] END))))
  LOOP
    kind := CASE x.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' ELSE 'SCHEMAS' END;
    role_name := CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(x.grantee)) END;
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s REVOKE ALL ON %s FROM %s',
      pg_catalog.pg_get_userbyid(x.defaclrole),
      CASE WHEN x.defaclnamespace = 0 THEN '' ELSE 'IN SCHEMA ' || pg_catalog.quote_ident((SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = x.defaclnamespace)) END,
      kind, role_name);
    RAISE NOTICE 'what the project makes in its schema % is the workspace''s readers'' to read and nobody else''s: a default privilege of % for % taken back', nsp_name, pg_catalog.pg_get_userbyid(x.defaclrole), role_name;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_default_acl d WHERE d.defaclrole = rid AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f'
                 AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = 0)) THEN
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', 'proj_' || nsp_name);
  END IF;
  FOR x IN SELECT k.objtype, k.privs, r.grantee
           FROM (VALUES ('r', 'SELECT', false), ('S', 'SELECT', false), ('f', 'EXECUTE', false),
                        ('r', 'SELECT, INSERT, UPDATE, DELETE', true), ('S', 'USAGE, SELECT', true), ('f', 'EXECUTE', true)) k(objtype, privs, forcmd),
                unnest(CASE WHEN k.forcmd THEN cmds ELSE readers END) r(grantee)
           WHERE r.grantee IS NOT NULL
             AND EXISTS (SELECT FROM unnest(pg_catalog.string_to_array(k.privs, ', ')) w(priv)
                         WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
                                           WHERE d.defaclrole = rid AND d.defaclnamespace = sid AND d.defaclobjtype = k.objtype::"char"
                                             AND a.grantee = r.grantee AND a.privilege_type = w.priv)) LOOP
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT %s ON %s TO %I', 'proj_' || nsp_name, nsp_name, x.privs,
      CASE x.objtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' ELSE 'FUNCTIONS' END, pg_catalog.pg_get_userbyid(x.grantee));
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION board.project_hold(oid, oid[]) FROM PUBLIC;

-- Takes back every right that a project's owner role, a project slot's user, board_project or
-- restore holds outside what the model gives it: proj_<name> outside its schema, projcmd<n> outside
-- the schema its slot holds, project<n>, board_project and restore anywhere (what this file grants
-- them on the database and on pg_catalog's functions is not looked at); also a default privilege
-- that would give them something later. An owner's own entry on what it owns is no right given to
-- it (the objects of a project's schema that scripts/restore-database --project set aside keep their
-- owner; the schema is db's meanwhile). Says each in a notice.
CREATE OR REPLACE FUNCTION board.project_outside() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  x record;
BEGIN
  FOR x IN
    WITH who AS (
      SELECT r.oid, r.rolname,
             CASE WHEN r.rolname ~ '^proj_' THEN (SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = substr(r.rolname, 6))
                  WHEN r.rolname ~ '^projcmd[1-4]$' THEN (SELECT n.oid FROM board.slots s JOIN pg_catalog.pg_namespace n ON n.nspname = s.schema WHERE s.slot = substr(r.rolname, 8)::integer)
             END AS place
      FROM pg_catalog.pg_roles r WHERE r.rolname ~ '^(proj_|projcmd[1-4]$|project[1-4]$|board_project$|restore$)'
    ), held AS (
      SELECT 'TABLE' AS kind, c.oid::regclass::text AS what, c.relnamespace AS nsp, a.grantee
      FROM pg_catalog.pg_class c, pg_catalog.aclexplode(c.relacl) a WHERE c.relacl IS NOT NULL AND a.grantee <> c.relowner
      UNION
      SELECT 'TABLE', c.oid::regclass::text, c.relnamespace, a.grantee
      FROM pg_catalog.pg_attribute t JOIN pg_catalog.pg_class c ON c.oid = t.attrelid, pg_catalog.aclexplode(t.attacl) a WHERE t.attacl IS NOT NULL AND a.grantee <> c.relowner
      UNION
      SELECT 'ROUTINE', p.oid::regprocedure::text, p.pronamespace, a.grantee
      FROM pg_catalog.pg_proc p, pg_catalog.aclexplode(p.proacl) a WHERE p.proacl IS NOT NULL AND p.pronamespace <> 'pg_catalog'::regnamespace AND a.grantee <> p.proowner
      UNION
      SELECT 'SCHEMA', pg_catalog.quote_ident(n.nspname), n.oid, a.grantee
      FROM pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a WHERE n.nspacl IS NOT NULL AND a.grantee <> n.nspowner
      UNION
      SELECT 'TYPE', t.oid::regtype::text, t.typnamespace, a.grantee
      FROM pg_catalog.pg_type t, pg_catalog.aclexplode(t.typacl) a WHERE t.typacl IS NOT NULL AND t.typnamespace <> 'pg_catalog'::regnamespace AND a.grantee <> t.typowner
      UNION
      SELECT 'LARGE OBJECT', l.oid::text, NULL, a.grantee
      FROM pg_catalog.pg_largeobject_metadata l, pg_catalog.aclexplode(l.lomacl) a WHERE l.lomacl IS NOT NULL AND a.grantee <> l.lomowner
    )
    SELECT h.kind, w.rolname, pg_catalog.string_agg(h.what, ', ' ORDER BY h.what) AS list
    FROM held h JOIN who w ON w.oid = h.grantee
    WHERE h.nsp IS DISTINCT FROM w.place
    GROUP BY h.kind, w.rolname
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON %s %s FROM %I', x.kind, x.list, x.rolname);
    RAISE NOTICE '% holds nothing outside its project''s schema: taken back on %', x.rolname, x.list;
  END LOOP;
  FOR x IN
    SELECT DISTINCT d.defaclrole, d.defaclnamespace, d.defaclobjtype, r.rolname
    FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a, pg_catalog.pg_roles r
    WHERE r.oid = a.grantee AND r.rolname ~ '^(proj_|projcmd[1-4]$|project[1-4]$|board_project$|restore$)'
      AND a.grantee <> d.defaclrole
      AND NOT (r.rolname ~ '^projcmd[1-4]$' AND d.defaclnamespace <> 0
               AND EXISTS (SELECT FROM board.slots s JOIN pg_catalog.pg_namespace n ON n.nspname = s.schema
                           WHERE s.slot = substr(r.rolname, 8)::integer AND n.oid = d.defaclnamespace AND d.defaclrole = n.nspowner))
  LOOP
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s REVOKE ALL ON %s FROM %I',
      pg_catalog.pg_get_userbyid(x.defaclrole),
      CASE WHEN x.defaclnamespace = 0 THEN '' ELSE 'IN SCHEMA ' || pg_catalog.quote_ident((SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = x.defaclnamespace)) END,
      CASE x.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' ELSE 'SCHEMAS' END,
      x.rolname);
    RAISE NOTICE '% gets nothing by a default privilege outside its project''s schema: one of % taken back', x.rolname, pg_catalog.pg_get_userbyid(x.defaclrole);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION board.project_outside() FROM PUBLIC;

-- Puts the settings of slot `n`'s users on as board.slots says: project<n> is a member of the owner
-- role of the project the slot holds (WITH SET TRUE, INHERIT FALSE) and of nothing else, and acts as
-- it from its login on; what either user set for itself in this database is gone. board-db runs it
-- whenever it ended the sessions of one of them (after roles.sql), and every start for each slot.
CREATE OR REPLACE FUNCTION board.slot_settings(n integer) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  who text := 'project' || n;
  owner_role text;
  m record;
BEGIN
  IF n IS NULL OR n < 1 OR n > 4 THEN
    RAISE EXCEPTION 'there is no project slot %', n;
  END IF;
  SELECT r.rolname INTO owner_role FROM board.slots s
  JOIN pg_catalog.pg_namespace ns ON ns.nspname = s.schema JOIN pg_catalog.pg_roles r ON r.oid = ns.nspowner AND r.rolname = 'proj_' || s.schema
  WHERE s.slot = n;
  EXECUTE pg_catalog.format('ALTER ROLE %I IN DATABASE board RESET ALL', who);
  EXECUTE pg_catalog.format('ALTER ROLE %I IN DATABASE board RESET ALL', 'projcmd' || n);
  FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = who)
             AND (g.rolname IS DISTINCT FROM owner_role OR a.inherit_option OR NOT a.set_option OR a.admin_option) LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM %I GRANTED BY %I', m.granted, who, m.grantor);
  END LOOP;
  IF owner_role IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members a WHERE a.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = who)
                   AND a.roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owner_role)) THEN
      EXECUTE pg_catalog.format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE, ADMIN FALSE', owner_role, who);
    END IF;
    EXECUTE pg_catalog.format('ALTER ROLE %I IN DATABASE board SET role = %L', who, owner_role);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION board.slot_settings(integer) FROM PUBLIC;

-- Binds slot `n` to the project's schema `target`, or to none (null), as the runner asks (board-db's
-- request "slot"): project<n> acts as the schema's owner role (board.slot_settings), projcmd<n> holds
-- the rows of its base tables, its sequences and its functions, and what the project makes there
-- later (default privileges of the owner role's). Everything either held before is taken first. A
-- schema is held by one slot at a time: another slot that held it holds none afterwards ("moved").
-- A name that is no project's schema that belongs to its owner role leaves the slot bound to none,
-- and the answer says so.
CREATE OR REPLACE FUNCTION board.bind_slot(n integer, target text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  who text := 'projcmd' || n;
  rid oid;
  sid oid;
  moved integer;
  list text;
  def record;
BEGIN
  IF n IS NULL OR n < 1 OR n > 4 THEN
    RAISE EXCEPTION 'there is no project slot %', n;
  END IF;
  rid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = who);
  IF rid IS NULL OR NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'project' || n) THEN
    RAISE EXCEPTION 'the roles of slot % are missing (roles.sql makes them)', n;
  END IF;
  DELETE FROM board.slots WHERE slot = n;
  SELECT string_agg(c.oid::regclass::text, ', ') INTO list FROM pg_catalog.pg_class c
  WHERE EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = rid)
     OR EXISTS (SELECT FROM pg_catalog.pg_attribute t, pg_catalog.aclexplode(t.attacl) a WHERE t.attrelid = c.oid AND t.attacl IS NOT NULL AND a.grantee = rid);
  IF list IS NOT NULL THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE %s FROM %I', list, who);
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO list FROM pg_catalog.pg_proc p
  WHERE p.pronamespace <> 'pg_catalog'::regnamespace AND EXISTS (SELECT FROM pg_catalog.aclexplode(p.proacl) a WHERE a.grantee = rid);
  IF list IS NOT NULL THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON ROUTINE %s FROM %I', list, who);
  END IF;
  SELECT string_agg(pg_catalog.quote_ident(ns.nspname), ', ') INTO list FROM pg_catalog.pg_namespace ns
  WHERE EXISTS (SELECT FROM pg_catalog.aclexplode(ns.nspacl) a WHERE a.grantee = rid);
  IF list IS NOT NULL THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA %s FROM %I', list, who);
  END IF;
  SELECT string_agg(t.oid::regtype::text, ', ') INTO list FROM pg_catalog.pg_type t
  WHERE t.typnamespace <> 'pg_catalog'::regnamespace AND EXISTS (SELECT FROM pg_catalog.aclexplode(t.typacl) a WHERE a.grantee = rid);
  IF list IS NOT NULL THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON TYPE %s FROM %I', list, who);
  END IF;
  SELECT string_agg(l.oid::text, ', ') INTO list FROM pg_catalog.pg_largeobject_metadata l
  WHERE EXISTS (SELECT FROM pg_catalog.aclexplode(l.lomacl) a WHERE a.grantee = rid);
  IF list IS NOT NULL THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON LARGE OBJECT %s FROM %I', list, who);
  END IF;
  FOR def IN SELECT x.defaclrole, x.defaclnamespace, x.defaclobjtype FROM pg_catalog.pg_default_acl x
           WHERE EXISTS (SELECT FROM pg_catalog.aclexplode(x.defaclacl) a WHERE a.grantee = rid) LOOP
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s REVOKE ALL ON %s FROM %I',
      pg_catalog.pg_get_userbyid(def.defaclrole),
      CASE WHEN def.defaclnamespace = 0 THEN '' ELSE 'IN SCHEMA ' || pg_catalog.quote_ident((SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = def.defaclnamespace)) END,
      CASE def.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' ELSE 'SCHEMAS' END,
      who);
  END LOOP;
  IF target IS NOT NULL AND board.project_name(target) THEN
    SELECT ns.oid INTO sid FROM pg_catalog.pg_namespace ns JOIN pg_catalog.pg_roles o ON o.oid = ns.nspowner
    WHERE ns.nspname = target AND o.rolname = 'proj_' || target;
  END IF;
  IF sid IS NOT NULL THEN
    DELETE FROM board.slots WHERE schema = target RETURNING slot INTO moved;
    IF moved IS NOT NULL THEN
      PERFORM board.bind_slot(moved, NULL);
    END IF;
    INSERT INTO board.slots (slot, schema) VALUES (n, target);
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA %I TO %I', target, who);
    EXECUTE pg_catalog.format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I', target, who);
    SELECT string_agg(c.oid::regclass::text, ', ') INTO list FROM pg_catalog.pg_class c WHERE c.relnamespace = sid AND c.relkind IN ('r', 'p');
    IF list IS NOT NULL THEN
      EXECUTE pg_catalog.format('GRANT INSERT, UPDATE, DELETE ON TABLE %s TO %I', list, who);
    END IF;
    EXECUTE pg_catalog.format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', target, who);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON ALL ROUTINES IN SCHEMA %I TO %I', target, who);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', 'proj_' || target, target, who);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO %I', 'proj_' || target, target, who);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT EXECUTE ON FUNCTIONS TO %I', 'proj_' || target, target, who);
  END IF;
  PERFORM board.slot_settings(n);
  IF sid IS NOT NULL THEN
    PERFORM board.project_hold(sid, NULL);
    RETURN jsonb_build_object('slot', n, 'schema', target, 'bound', true, 'moved', moved);
  END IF;
  IF target IS NULL THEN
    RETURN jsonb_build_object('slot', n, 'schema', NULL, 'bound', false);
  END IF;
  RETURN jsonb_build_object('slot', n, 'schema', target, 'bound', false, 'reason', 'there is no project schema of that name');
END
$$;
REVOKE ALL ON FUNCTION board.bind_slot(integer, text) FROM PUBLIC;

-- Puts the project's schema `sid` into the model: its owner role made when it is missing (a member of
-- board_project and of nothing else), the schema and every object in it given to that role, its
-- functions made to run with the role's rights, row-level security switched off and policies
-- dropped, and its rights held (board.project_hold). Runs at every start for every project's schema
-- (a database of the form before, whose schemas and objects belong to board_rw, is put right so at
-- its first start, and a later start finds nothing to do), and whenever board-db makes or puts right
-- a project's schema. What it cannot mend (a foreign key or family across schemas, a view or the like
-- that calls one of the reader-side functions) it says, and leaves. An object of a kind it does not
-- know how to give fails the whole schema. Says what it did in a notice that board-db writes into the
-- workspace's log (db.project-owner), and returns it.
CREATE OR REPLACE FUNCTION board.project_put_right(sid oid) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  nsp_name text := (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = sid);
  owner_name text;
  rid oid;
  bp oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_project');
  x record;
  given integer := 0;
  definer integer := 0;
  secured integer := 0;
  problem text;
  said text := '';
BEGIN
  IF nsp_name IS NULL OR NOT board.project_name(nsp_name) THEN
    RAISE EXCEPTION 'there is no project''s schema of the identity %', sid;
  END IF;
  owner_name := 'proj_' || nsp_name;
  rid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owner_name);
  IF rid IS NULL THEN
    EXECUTE pg_catalog.format('CREATE ROLE %I NOLOGIN NOINHERIT CONNECTION LIMIT 0', owner_name);
    rid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owner_name);
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_authid a WHERE a.oid = rid
             AND (a.rolcanlogin OR a.rolsuper OR a.rolcreatedb OR a.rolcreaterole OR a.rolreplication OR a.rolbypassrls OR a.rolinherit
                  OR a.rolconnlimit <> 0 OR a.rolpassword IS NOT NULL)) THEN
    EXECUTE pg_catalog.format('ALTER ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 0 PASSWORD NULL', owner_name);
  END IF;
  FOR x IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = rid AND (a.roleid <> bp OR NOT a.inherit_option OR a.set_option OR a.admin_option) LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM %I GRANTED BY %I', x.granted, owner_name, x.grantor);
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members a WHERE a.member = rid AND a.roleid = bp) THEN
    EXECUTE pg_catalog.format('GRANT board_project TO %I WITH INHERIT TRUE, SET FALSE, ADMIN FALSE', owner_name);
  END IF;
  -- An extension's objects are never a project's (db makes extensions in public only).
  SELECT e.extname INTO x FROM pg_catalog.pg_extension e
  WHERE e.extnamespace = sid
     OR EXISTS (SELECT FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class c ON d.classid = 'pg_catalog.pg_class'::regclass AND c.oid = d.objid
                WHERE d.refobjid = e.oid AND d.refclassid = 'pg_catalog.pg_extension'::regclass AND d.deptype = 'e' AND c.relnamespace = sid)
     OR EXISTS (SELECT FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_proc p ON d.classid = 'pg_catalog.pg_proc'::regclass AND p.oid = d.objid
                WHERE d.refobjid = e.oid AND d.refclassid = 'pg_catalog.pg_extension'::regclass AND d.deptype = 'e' AND p.pronamespace = sid)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the extension % has objects in the schema %, and an extension''s objects are never a project''s', x.extname, nsp_name;
  END IF;
  -- The schema and everything in it. A relation's indexes, the sequences its columns own and its row
  -- type go with it; a type's array type and a range's multirange with the type.
  IF (SELECT nspowner FROM pg_catalog.pg_namespace WHERE oid = sid) <> rid THEN
    EXECUTE pg_catalog.format('ALTER SCHEMA %I OWNER TO %I', nsp_name, owner_name);
  END IF;
  FOR x IN
    SELECT 1 AS ord, c.oid AS obj, pg_catalog.format('ALTER %s %s OWNER TO %I',
             CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'c' THEN 'TYPE' ELSE 'TABLE' END,
             CASE WHEN c.relkind = 'c' THEN c.reltype::regtype::text ELSE c.oid::regclass::text END, owner_name) AS stmt
    FROM pg_catalog.pg_class c WHERE c.relnamespace = sid AND c.relowner <> rid AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'c')
    UNION ALL
    SELECT 2, c.oid, pg_catalog.format('ALTER SEQUENCE %s OWNER TO %I', c.oid::regclass, owner_name)
    FROM pg_catalog.pg_class c WHERE c.relnamespace = sid AND c.relowner <> rid AND c.relkind = 'S'
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid
                        AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.deptype IN ('a', 'i'))
    UNION ALL
    SELECT 3, p.oid, pg_catalog.format('ALTER ROUTINE %s OWNER TO %I', p.oid::regprocedure, owner_name)
    FROM pg_catalog.pg_proc p WHERE p.pronamespace = sid AND p.proowner <> rid
    UNION ALL
    SELECT 4, t.oid, pg_catalog.format('ALTER %s %s OWNER TO %I', CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, t.oid::regtype, owner_name)
    FROM pg_catalog.pg_type t WHERE t.typnamespace = sid AND t.typowner <> rid AND t.typtype IN ('b', 'd', 'e', 'r') AND t.typrelid = 0
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_type e WHERE e.typarray = t.oid)
    UNION ALL
    SELECT 5, o.oid, pg_catalog.format('ALTER OPERATOR %s OWNER TO %I', o.oid::regoperator, owner_name)
    FROM pg_catalog.pg_operator o WHERE o.oprnamespace = sid AND o.oprowner <> rid
    UNION ALL
    SELECT 6, f.oid, pg_catalog.format('ALTER OPERATOR FAMILY %I.%I USING %I OWNER TO %I', nsp_name, f.opfname, (SELECT amname FROM pg_catalog.pg_am WHERE oid = f.opfmethod), owner_name)
    FROM pg_catalog.pg_opfamily f WHERE f.opfnamespace = sid AND f.opfowner <> rid
    UNION ALL
    SELECT 7, k.oid, pg_catalog.format('ALTER OPERATOR CLASS %I.%I USING %I OWNER TO %I', nsp_name, k.opcname, (SELECT amname FROM pg_catalog.pg_am WHERE oid = k.opcmethod), owner_name)
    FROM pg_catalog.pg_opclass k WHERE k.opcnamespace = sid AND k.opcowner <> rid
    UNION ALL
    SELECT 8, k.oid, pg_catalog.format('ALTER COLLATION %I.%I OWNER TO %I', nsp_name, k.collname, owner_name)
    FROM pg_catalog.pg_collation k WHERE k.collnamespace = sid AND k.collowner <> rid
    UNION ALL
    SELECT 9, k.oid, pg_catalog.format('ALTER CONVERSION %I.%I OWNER TO %I', nsp_name, k.conname, owner_name)
    FROM pg_catalog.pg_conversion k WHERE k.connamespace = sid AND k.conowner <> rid
    UNION ALL
    SELECT 10, k.oid, pg_catalog.format('ALTER TEXT SEARCH CONFIGURATION %I.%I OWNER TO %I', nsp_name, k.cfgname, owner_name)
    FROM pg_catalog.pg_ts_config k WHERE k.cfgnamespace = sid AND k.cfgowner <> rid
    UNION ALL
    SELECT 11, k.oid, pg_catalog.format('ALTER TEXT SEARCH DICTIONARY %I.%I OWNER TO %I', nsp_name, k.dictname, owner_name)
    FROM pg_catalog.pg_ts_dict k WHERE k.dictnamespace = sid AND k.dictowner <> rid
    UNION ALL
    SELECT 12, k.oid, pg_catalog.format('ALTER STATISTICS %I.%I OWNER TO %I', nsp_name, k.stxname, owner_name)
    FROM pg_catalog.pg_statistic_ext k WHERE k.stxnamespace = sid AND k.stxowner <> rid
    ORDER BY 1, 2
  LOOP
    EXECUTE x.stmt;
    given := given + 1;
  END LOOP;
  -- Whatever is left of another owner (a kind not named above) fails the schema.
  SELECT pg_catalog.pg_describe_object(s.classid, s.objid, 0) AS what INTO x
  FROM pg_catalog.pg_shdepend s
  JOIN LATERAL pg_catalog.pg_identify_object(s.classid, s.objid, 0) i ON true
  WHERE s.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
    AND s.deptype = 'o' AND s.refclassid = 'pg_catalog.pg_authid'::regclass AND s.refobjid <> rid
    AND i.schema = nsp_name
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% cannot be given to %: an object of a kind this workspace does not move', x.what, owner_name;
  END IF;
  FOR x IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p
           WHERE p.pronamespace = sid AND p.prokind IN ('f', 'p')
             AND (NOT p.prosecdef OR NOT coalesce(board.project_path(nsp_name, true) = ANY (p.proconfig), false)) ORDER BY p.oid LOOP
    EXECUTE pg_catalog.format('ALTER ROUTINE %s SECURITY DEFINER SET search_path = %s', x.sig, board.project_path(nsp_name, false));
    definer := definer + 1;
  END LOOP;
  FOR x IN SELECT c.oid::regclass AS rel, c.relrowsecurity OR c.relforcerowsecurity AS secured FROM pg_catalog.pg_class c
           WHERE c.relnamespace = sid AND (c.relrowsecurity OR c.relforcerowsecurity OR EXISTS (SELECT FROM pg_catalog.pg_policy y WHERE y.polrelid = c.oid)) LOOP
    IF x.secured THEN
      EXECUTE pg_catalog.format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY', x.rel);
    END IF;
    FOR problem IN SELECT y.polname FROM pg_catalog.pg_policy y WHERE y.polrelid = x.rel LOOP
      EXECUTE pg_catalog.format('DROP POLICY %I ON %s', problem, x.rel);
    END LOOP;
    secured := secured + 1;
  END LOOP;
  PERFORM board.project_hold(sid, NULL);
  IF given > 0 THEN
    said := pg_catalog.format('%s objects given to %s', given, owner_name);
  END IF;
  IF definer > 0 THEN
    said := said || CASE WHEN said = '' THEN '' ELSE '; ' END || pg_catalog.format('%s functions made to run with the project''s rights and to find names in its schema', definer);
  END IF;
  IF secured > 0 THEN
    said := said || CASE WHEN said = '' THEN '' ELSE '; ' END || pg_catalog.format('row-level security switched off and policies dropped on %s tables (a project''s tables stay readable to the workspace)', secured);
  END IF;
  problem := board.project_problem(sid, NULL);
  IF problem IS NOT NULL THEN
    said := said || CASE WHEN said = '' THEN '' ELSE '; ' END || 'left as it is: ' || problem;
  END IF;
  IF said <> '' THEN
    RAISE NOTICE 'board-project-owner %|%', nsp_name, said;
  END IF;
  RETURN nullif(said, '');
END
$$;
REVOKE ALL ON FUNCTION board.project_put_right(oid) FROM PUBLIC;

-- Lends the login role restore the owner role of the project's schema `target` (WITH SET TRUE,
-- INHERIT FALSE), or nothing (null), for one pg_restore of that schema by scripts/restore-database:
-- `pg_restore --role=proj_<name>` then acts as the project, so that whatever the dump makes run (a
-- check, a default, a generated column, an index's expression, a materialized view, a trigger, a
-- function) runs with the project's rights and nothing else; restore, a member of nothing else,
-- cannot become another role from inside it. Every other membership of restore is taken, and what it
-- set for itself is gone. Taken back (null) after each pg_restore and at every start.
CREATE OR REPLACE FUNCTION board.lend_restore(target text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  rid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'restore');
  owner_role text;
  m record;
BEGIN
  IF rid IS NULL THEN
    RAISE EXCEPTION 'the role restore is missing (roles.sql makes it)';
  END IF;
  IF target IS NOT NULL THEN
    SELECT r.rolname INTO owner_role FROM pg_catalog.pg_namespace ns JOIN pg_catalog.pg_roles r ON r.oid = ns.nspowner
    WHERE ns.nspname = target AND board.project_name(target) AND r.rolname = 'proj_' || target;
    IF owner_role IS NULL THEN
      RAISE EXCEPTION 'there is no project''s schema % that belongs to its owner role', target;
    END IF;
  END IF;
  ALTER ROLE restore RESET ALL;
  ALTER ROLE restore IN DATABASE board RESET ALL;
  FOR m IN SELECT g.rolname AS granted, w.rolname AS grantor FROM pg_catalog.pg_auth_members a
           JOIN pg_catalog.pg_roles g ON g.oid = a.roleid JOIN pg_catalog.pg_roles w ON w.oid = a.grantor
           WHERE a.member = rid LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM restore GRANTED BY %I', m.granted, m.grantor);
  END LOOP;
  IF owner_role IS NOT NULL THEN
    EXECUTE pg_catalog.format('GRANT %I TO restore WITH INHERIT FALSE, SET TRUE, ADMIN FALSE', owner_role);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION board.lend_restore(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION board.guard() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  bad text;
  ro oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_ro');
  ast oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_assistant');
  rw oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'board_rw');
  owner oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'db');
  opened jsonb;
  open_row record;
  problem jsonb;
  cmd record;
  s record;
  everything boolean := false;
  revoked boolean := false;
  rels oid[] := '{}';
  others oid[] := '{}';
  spaces oid[] := '{}';
  linked oid[];
BEGIN
  IF session_user = 'db' THEN
    RETURN;
  END IF;
  IF session_user IN ('quiet', 'runner') OR session_user::text ~ '^projcmd[0-9]+$'
     OR pg_catalog.pg_has_role(session_user, 'board_ro', 'MEMBER')
     OR pg_catalog.pg_has_role(session_user, 'board_assistant', 'MEMBER') THEN
    RAISE EXCEPTION 'this role cannot change the schema or rights: % is not allowed', tg_tag USING ERRCODE = '42501';
  END IF;
  -- What the statement touched: a REVOKE gives nobody anything, but may take from the readers what a
  -- project's schema keeps for them (all projects' schemas are looked at then); a GRANT, an ALTER
  -- DEFAULT PRIVILEGES, a statement on an object outside every schema (schema_name is null) or on a
  -- kind of object not named here concerns everything. Otherwise the relations it made or changed
  -- (also through a constraint, rule, trigger, default or policy of theirs), the functions, types and
  -- operators, and the schemas they are in.
  FOR cmd IN SELECT * FROM pg_catalog.pg_event_trigger_ddl_commands() LOOP
    IF cmd.command_tag = 'REVOKE' THEN
      revoked := true;
      CONTINUE;
    END IF;
    IF cmd.command_tag IN ('GRANT', 'ALTER DEFAULT PRIVILEGES') OR cmd.schema_name IS NULL THEN
      everything := true;
      EXIT;
    END IF;
    spaces := spaces || (SELECT ns.oid FROM pg_catalog.pg_namespace ns WHERE ns.nspname = cmd.schema_name);
    IF cmd.classid = 'pg_catalog.pg_class'::regclass THEN
      rels := rels || cmd.objid;
    ELSIF cmd.classid = 'pg_catalog.pg_constraint'::regclass THEN
      rels := rels || ARRAY(SELECT x FROM pg_catalog.pg_constraint k, unnest(ARRAY[k.conrelid, k.confrelid]) x WHERE k.oid = cmd.objid AND x <> 0);
    ELSIF cmd.classid = 'pg_catalog.pg_rewrite'::regclass THEN
      rels := rels || ARRAY(SELECT w.ev_class FROM pg_catalog.pg_rewrite w WHERE w.oid = cmd.objid);
    ELSIF cmd.classid = 'pg_catalog.pg_trigger'::regclass THEN
      rels := rels || ARRAY(SELECT g.tgrelid FROM pg_catalog.pg_trigger g WHERE g.oid = cmd.objid);
    ELSIF cmd.classid = 'pg_catalog.pg_attrdef'::regclass THEN
      rels := rels || ARRAY(SELECT d.adrelid FROM pg_catalog.pg_attrdef d WHERE d.oid = cmd.objid);
    ELSIF cmd.classid = 'pg_catalog.pg_policy'::regclass THEN
      rels := rels || ARRAY(SELECT y.polrelid FROM pg_catalog.pg_policy y WHERE y.oid = cmd.objid);
    ELSIF cmd.classid IN ('pg_catalog.pg_proc'::regclass, 'pg_catalog.pg_type'::regclass, 'pg_catalog.pg_operator'::regclass) THEN
      others := others || cmd.objid;
    ELSIF cmd.classid NOT IN ('pg_catalog.pg_statistic_ext'::regclass, 'pg_catalog.pg_opclass'::regclass,
                              'pg_catalog.pg_opfamily'::regclass, 'pg_catalog.pg_collation'::regclass, 'pg_catalog.pg_conversion'::regclass,
                              'pg_catalog.pg_ts_config'::regclass, 'pg_catalog.pg_ts_dict'::regclass) THEN
      everything := true;
      EXIT;
    END IF;
  END LOOP;
  -- The projects' schemas first, so that what a project's statement gave too much is taken back
  -- (with a notice) before the checks below would refuse it: each touched project's schema held for
  -- what the statement touched, every one whole when it concerns everything or took a right; and what
  -- the projects' roles hold elsewhere taken back when it concerns everything.
  IF everything OR revoked THEN
    FOR s IN SELECT ns.oid FROM pg_catalog.pg_namespace ns WHERE board.project_name(ns.nspname) ORDER BY ns.oid LOOP
      PERFORM board.project_hold(s.oid, NULL);
    END LOOP;
    IF everything THEN
      PERFORM board.project_outside();
    END IF;
  ELSIF spaces <> '{}' THEN
    FOR s IN SELECT ns.oid FROM pg_catalog.pg_namespace ns WHERE ns.oid = ANY (spaces) AND board.project_name(ns.nspname) LOOP
      PERFORM board.project_hold(s.oid, rels || others);
    END LOOP;
  END IF;
  -- What is refused in a project's schema: in each that the statement touched, or that a touched
  -- relation is linked to by a foreign key or a family; in all when it concerns everything.
  IF everything THEN
    linked := NULL;
  ELSE
    linked := spaces || ARRAY(
      SELECT c.relnamespace FROM pg_catalog.pg_class c
      WHERE c.oid IN (SELECT k.confrelid FROM pg_catalog.pg_constraint k WHERE k.contype = 'f' AND k.conrelid = ANY (rels))
         OR c.oid IN (SELECT k.conrelid FROM pg_catalog.pg_constraint k WHERE k.contype = 'f' AND k.confrelid = ANY (rels))
         OR c.oid IN (SELECT i.inhparent FROM pg_catalog.pg_inherits i WHERE i.inhrelid = ANY (rels))
         OR c.oid IN (SELECT i.inhrelid FROM pg_catalog.pg_inherits i WHERE i.inhparent = ANY (rels)));
  END IF;
  IF everything OR linked <> '{}' THEN
    FOR s IN SELECT ns.oid FROM pg_catalog.pg_namespace ns WHERE (linked IS NULL OR ns.oid = ANY (linked)) AND board.project_name(ns.nspname) LOOP
      bad := board.project_problem(s.oid, CASE WHEN everything THEN NULL ELSE rels || others END);
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION '%', bad USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;
  -- No function runs with its owner's rights but db's and a project's own in its schema.
  SELECT p.oid::regprocedure::text INTO bad FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
  WHERE p.prosecdef AND p.proowner <> owner
    AND NOT (board.project_name(ns.nspname) AND p.proowner = ns.nspowner AND pg_catalog.pg_get_userbyid(p.proowner) = 'proj_' || ns.nspname)
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed in this workspace: % would run with its owner''s rights (SECURITY DEFINER)', bad USING ERRCODE = '42501';
  END IF;
  -- Open to everyone becomes open to board_ro, as board_rw's own grant (db's acts as the owner's).
  -- Each statement brings this guard back once, and it then finds nothing open to everyone.
  FOR open_row IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p
                  WHERE p.proowner = rw
                    AND EXISTS (SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
                  ORDER BY p.oid LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', open_row.sig);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON ROUTINE %s TO board_ro', open_row.sig);
    RAISE NOTICE '% is open to the queries of tiles (board_ro), not to everyone', open_row.sig;
  END LOOP;
  SELECT c.oid::regclass::text INTO bad FROM pg_catalog.pg_class c
  WHERE c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace, 'board'::regnamespace)
    AND ((c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND (pg_catalog.has_table_privilege(ro, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
               OR pg_catalog.has_any_column_privilege(ro, c.oid, 'INSERT, UPDATE, REFERENCES')))
         OR (c.relkind = 'S' AND pg_catalog.has_sequence_privilege(ro, c.oid, 'USAGE, UPDATE')))
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed in this workspace: board_ro may only read, but would get more on %', bad USING ERRCODE = '42501';
  END IF;
  SELECT d.defaclobjtype::text INTO bad FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
  WHERE a.grantee = ro AND d.defaclobjtype IN ('r', 'S') AND a.privilege_type <> 'SELECT'
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed in this workspace: board_ro may only read, but a default privilege would give it more' USING ERRCODE = '42501';
  END IF;
  -- Nothing that board_ro or board_assistant holds may be passed on by them.
  SELECT x.what INTO bad FROM (
    SELECT c.oid::regclass::text AS what, a.grantee, a.is_grantable FROM pg_catalog.pg_class c, pg_catalog.aclexplode(c.relacl) a
    UNION ALL SELECT pg_catalog.format('%s.%I', at.attrelid::regclass, at.attname), a.grantee, a.is_grantable FROM pg_catalog.pg_attribute at, pg_catalog.aclexplode(at.attacl) a WHERE at.attacl IS NOT NULL
    UNION ALL SELECT p.oid::regprocedure::text, a.grantee, a.is_grantable FROM pg_catalog.pg_proc p, pg_catalog.aclexplode(p.proacl) a
    UNION ALL SELECT n.nspname::text, a.grantee, a.is_grantable FROM pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
    UNION ALL SELECT ty.oid::regtype::text, a.grantee, a.is_grantable FROM pg_catalog.pg_type ty, pg_catalog.aclexplode(ty.typacl) a
    UNION ALL SELECT 'a large object', a.grantee, a.is_grantable FROM pg_catalog.pg_largeobject_metadata l, pg_catalog.aclexplode(l.lomacl) a
    UNION ALL SELECT 'a default privilege', a.grantee, a.is_grantable FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
  ) x WHERE x.grantee IN (ro, ast) AND x.is_grantable
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed in this workspace: board_ro and board_assistant may pass nothing on, but would get a right WITH GRANT OPTION on %', bad USING ERRCODE = '42501';
  END IF;
  -- board_assistant writes exactly the tables the person
  -- allowed, each by its identity and the name it was allowed under.
  IF ast IS NOT NULL THEN
    SELECT g.table_name INTO bad FROM board.assistant_grants g JOIN pg_catalog.pg_class c ON c.oid = g.table_oid
    WHERE c.relname <> g.table_name OR c.relnamespace <> 'public'::regnamespace
    LIMIT 1;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'not allowed in this workspace: the table % is open to the assistant under that name; the person takes that back on the page before it is renamed', bad USING ERRCODE = '42501';
    END IF;
    -- A table whose columns are no longer the ones the person saw is closed to
    -- the assistant at once, in this very change; the runner's next look asks the person again.
    FOR open_row IN SELECT a.table_oid, a.table_name FROM board.assistant_grants a
                    WHERE EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.oid = a.table_oid)
                      AND board.assistant_shape(a.table_oid) <> a.shape LOOP
      -- The table and the sequences it owns in one statement: this guard runs again at that
      -- statement's end (as `work`, not `db`) and must find the table closed whole, never a right on
      -- one of its sequences without the table's.
      DELETE FROM board.assistant_grants WHERE table_oid = open_row.table_oid;
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE %s FROM board_assistant', (
        SELECT pg_catalog.string_agg(r.rel::regclass::text, ', ') FROM (
          SELECT open_row.table_oid AS rel
          UNION
          SELECT seq.oid FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class seq ON seq.oid = d.objid
          WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.refclassid = 'pg_catalog.pg_class'::regclass
            AND d.refobjid = open_row.table_oid AND d.deptype IN ('a', 'i') AND seq.relkind = 'S') r));
      RAISE NOTICE 'the table % is no longer open to the assistant: its columns changed, so the person is asked again', open_row.table_name;
    END LOOP;
    SELECT c.oid::regclass::text INTO bad FROM pg_catalog.pg_class c
    LEFT JOIN board.assistant_grants g ON g.table_oid = c.oid AND g.table_name = c.relname AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    WHERE c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace, 'board'::regnamespace)
      AND (
        (c.relkind IN ('r', 'p', 'v', 'm', 'f') AND (
          pg_catalog.has_table_privilege(ast, c.oid, 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
          OR pg_catalog.has_any_column_privilege(ast, c.oid, 'REFERENCES')
          OR ((pg_catalog.has_table_privilege(ast, c.oid, 'INSERT') OR pg_catalog.has_any_column_privilege(ast, c.oid, 'INSERT')) AND NOT coalesce('INSERT' = ANY (g.privileges), false))
          OR ((pg_catalog.has_table_privilege(ast, c.oid, 'UPDATE') OR pg_catalog.has_any_column_privilege(ast, c.oid, 'UPDATE')) AND NOT coalesce('UPDATE' = ANY (g.privileges), false))
          OR (pg_catalog.has_table_privilege(ast, c.oid, 'DELETE') AND NOT coalesce('DELETE' = ANY (g.privileges), false))))
        OR (c.relkind = 'S' AND (
          pg_catalog.has_sequence_privilege(ast, c.oid, 'UPDATE')
          OR (pg_catalog.has_sequence_privilege(ast, c.oid, 'USAGE')
              AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d JOIN board.assistant_grants og ON og.table_oid = d.refobjid
                              WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass
                                AND d.deptype IN ('a', 'i') AND 'INSERT' = ANY (og.privileges))))))
    LIMIT 1;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'not allowed in this workspace: board_assistant may hold only what the person allowed on the page (bin/board db assistant-may asks), not this on %', bad USING ERRCODE = '42501';
    END IF;
    SELECT p.oid::regprocedure::text INTO bad FROM pg_catalog.pg_proc p, pg_catalog.aclexplode(p.proacl) a WHERE a.grantee = ast LIMIT 1;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'not allowed in this workspace: board_assistant cannot be given the function %; open it to board_ro if a widget''s query needs it', bad USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = ast) THEN
      RAISE EXCEPTION 'not allowed in this workspace: a default privilege cannot give board_assistant anything' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_namespace n WHERE pg_catalog.has_schema_privilege(ast, n.oid, 'CREATE'))
       OR pg_catalog.has_database_privilege(ast, pg_catalog.current_database(), 'CREATE, TEMPORARY') THEN
      RAISE EXCEPTION 'not allowed in this workspace: board_assistant makes nothing' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = ast AND m.roleid <> ro) THEN
      RAISE EXCEPTION 'not allowed in this workspace: board_assistant cannot be given another role' USING ERRCODE = '42501';
    END IF;
    -- An open table stays one the assistant reaches nothing further through.
    SELECT coalesce(jsonb_object_agg(table_oid::text, to_jsonb(privileges)), '{}'::jsonb) INTO opened FROM board.assistant_grants;
    FOR open_row IN SELECT a.table_oid, a.table_name, a.privileges FROM board.assistant_grants a
                    WHERE EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.oid = a.table_oid) LOOP
      problem := board.assistant_problem(open_row.table_oid, open_row.privileges, opened);
      IF problem IS NOT NULL THEN
        RAISE EXCEPTION 'not allowed in this workspace while % is open to the assistant: %', open_row.table_name, problem ->> 'detail' USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;
  -- A function is closed to board_ro until its owner opens that one. No default
  -- privilege may open the ones to come, to board_ro, board_assistant or everyone, and board_rw's closing stays;
  -- but a project's owner role opens what it makes in its schema to the readers (board.project_hold
  -- keeps that so).
  IF EXISTS (SELECT FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
             WHERE d.defaclobjtype = 'f' AND a.privilege_type = 'EXECUTE' AND a.grantee IN (0, ro, ast)
               AND NOT (a.grantee = ro AND d.defaclnamespace <> 0
                        AND d.defaclrole = (SELECT ns.nspowner FROM pg_catalog.pg_namespace ns WHERE ns.oid = d.defaclnamespace)
                        AND pg_catalog.pg_get_userbyid(d.defaclrole) = 'proj_' || (SELECT ns.nspname FROM pg_catalog.pg_namespace ns WHERE ns.oid = d.defaclnamespace)))
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_default_acl d
                    WHERE d.defaclrole = rw AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f') THEN
    RAISE EXCEPTION 'not allowed in this workspace: a function is closed to board_ro until each one is opened with GRANT EXECUTE ON FUNCTION … TO board_ro; a default privilege cannot open the ones to come' USING ERRCODE = '42501';
  END IF;
  -- No schema, table or sequence is open to everyone (the projects' command users would reach it;
  -- an extension's keep theirs, in the schema public they cannot use). Only a GRANT opens a schema to
  -- everyone (db alone makes schemas); a relation is open to everyone by a GRANT, or by a default
  -- privilege when it is made, so a statement that concerns less looks only at what it touched.
  IF everything THEN
    SELECT string_agg(pg_catalog.quote_ident(ns.nspname), ', ') INTO bad FROM pg_catalog.pg_namespace ns
    WHERE ns.nspname !~ '^pg_' AND ns.nspname <> 'information_schema'
      AND EXISTS (SELECT FROM pg_catalog.aclexplode(ns.nspacl) a WHERE a.grantee = 0);
    IF bad IS NOT NULL THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA %s FROM PUBLIC', bad);
      RAISE NOTICE 'no schema is open to everyone: taken back on %', bad;
    END IF;
  END IF;
  IF everything OR rels <> '{}' THEN
    SELECT string_agg(c.oid::regclass::text, ', ') INTO bad FROM pg_catalog.pg_class c
    WHERE (everything OR c.oid = ANY (rels))
      AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) AND c.relnamespace::regnamespace::text !~ '^pg_'
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
      AND ((c.relacl IS NOT NULL AND EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = 0))
           OR EXISTS (SELECT FROM pg_catalog.pg_attribute t, pg_catalog.aclexplode(t.attacl) a WHERE t.attrelid = c.oid AND t.attacl IS NOT NULL AND a.grantee = 0));
    IF bad IS NOT NULL THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE %s FROM PUBLIC', bad);
      RAISE NOTICE 'no table or sequence is open to everyone: taken back on %', bad;
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION board.guard() FROM PUBLIC;

DROP EVENT TRIGGER IF EXISTS board_guard;
CREATE EVENT TRIGGER board_guard ON ddl_command_end EXECUTE FUNCTION board.guard();

-- A project's owner role changes the database's shape only in the project's own runs (project<n>),
-- in db's and in a restore's (pg_restore --role=proj_<name>). Its functions run with its rights in
-- the session of whoever calls them; there, a temporary table, view or function it made would stand
-- before the caller's own names (the temporary schema is searched first), and what such an object
-- runs, it runs with the caller's rights: so it makes nothing there, temporary or not. The guard runs
-- as db and sees only who logged in; this one runs with the rights of the role that makes the change,
-- also inside a project's function, a view or a DO block, and refuses before anything is made. A
-- superuser is a member of every role, so membership is read in pg_auth_members.
CREATE OR REPLACE FUNCTION board.project_shape_here() RETURNS event_trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user IN ('db', 'restore') OR session_user::text ~ '^project[1-4]$' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_auth_members m
             WHERE m.member = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)
               AND m.roleid = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = 'board_project')) THEN
    RAISE EXCEPTION 'a project''s code changes the database only in its own runs: % as % is not allowed in a session of %', tg_tag, current_user, session_user
      USING ERRCODE = '42501';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION board.project_shape_here() FROM PUBLIC;

DROP EVENT TRIGGER IF EXISTS board_project_shape;
CREATE EVENT TRIGGER board_project_shape ON ddl_command_start EXECUTE FUNCTION board.project_shape_here();

-- A function made in this database is closed to board_ro until its owner
-- opens that one (GRANT EXECUTE ON FUNCTION … TO board_ro; manual/storage.md says when, and never
-- for one that runs text it is given). A function of board_rw's, which a widget's query names or
-- reaches through a view, an operator, a cast, a domain or a policy, runs with the rights of the
-- role that asks, so a function that runs a query it is given would hand that role every table.
-- board_rw makes every function of the workspace (its login roles act as it and can make nothing
-- of their own, board_ro and the read-only login roles none): what it makes from now on is closed by
-- its default privileges, which the guard above keeps so. db makes only its own (board.guard, closed
-- above) and an extension's, from the administrator's list (docker/postgres/extensions): those keep
-- what PostgreSQL gives them, but for the patterns above, since their owner is not the workspace's
-- and so nobody could open them; an extension is added to that list only after a look at what it has.
ALTER DEFAULT PRIVILEGES FOR ROLE board_rw REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- What a database had before the rule is closed the same way, once: at the first start with this
-- file, every function of board_rw's that board_ro could run then. The notice names them, and
-- board-db writes it into the workspace's log (db.functions-closed); a widget's query that calls one
-- fails from then on until the builder opens it. board.settled says that it was done, so that a
-- later start does not close again what the owner opened since.
CREATE TABLE IF NOT EXISTS board.settled (what text PRIMARY KEY, at timestamptz NOT NULL DEFAULT pg_catalog.now());
REVOKE ALL ON TABLE board.settled FROM PUBLIC;

DO $$
DECLARE
  f record;
  closed text := '';
  n integer := 0;
BEGIN
  IF EXISTS (SELECT FROM board.settled WHERE what OPERATOR(pg_catalog.=) 'functions-closed') THEN
    RETURN;
  END IF;
  FOR f IN
    SELECT p.oid::pg_catalog.regprocedure AS sig
    FROM pg_catalog.pg_proc p
    WHERE p.proowner OPERATOR(pg_catalog.=) (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname OPERATOR(pg_catalog.=) 'board_rw')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) p.oid
                        AND d.deptype OPERATOR(pg_catalog.=) 'e'::"char")
      AND pg_catalog.has_function_privilege('board_ro', p.oid, 'EXECUTE')
    ORDER BY p.oid::pg_catalog.regprocedure::text
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM board_ro', f.sig);
    n := n OPERATOR(pg_catalog.+) 1;
    IF n OPERATOR(pg_catalog.<=) 200 THEN
      closed := closed OPERATOR(pg_catalog.||) CASE WHEN n OPERATOR(pg_catalog.>) 1 THEN ', ' ELSE '' END OPERATOR(pg_catalog.||) f.sig::text;
    END IF;
  END LOOP;
  INSERT INTO board.settled (what) VALUES ('functions-closed');
  IF n OPERATOR(pg_catalog.>) 0 THEN
    RAISE NOTICE 'board-functions-closed %|%', n, closed OPERATOR(pg_catalog.||) CASE WHEN n OPERATOR(pg_catalog.>) 200 THEN ', …' ELSE '' END;
  END IF;
END
$$;

-- A function of board_rw's that is open to everyone (opened so before the guard turned such a grant
-- into the grant to board_ro, or by db) is open to board_ro instead, at every start: what is open is
-- then always written in a dump (pg_dump writes no rights for a function open to everyone, so a
-- restore would bring it back closed).
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::pg_catalog.regprocedure AS sig
    FROM pg_catalog.pg_proc p
    WHERE p.proowner OPERATOR(pg_catalog.=) (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname OPERATOR(pg_catalog.=) 'board_rw')
      AND EXISTS (SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                  WHERE a.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid AND a.privilege_type OPERATOR(pg_catalog.=) 'EXECUTE')
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', f.sig);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON ROUTINE %s TO board_ro', f.sig);
  END LOOP;
END
$$;

-- At every start: every project's schema put right (each on its own: one that cannot be is left as
-- it was, with a notice, and the others are done; its project is not bound until it is mended), an
-- owner role whose schema is gone dropped, each slot's binding put on again (one whose schema is no
-- project's any more is bound to none), what the projects' roles hold outside their places taken
-- back, and restore's loan taken back.
DO $$
DECLARE
  s record;
  n integer;
BEGIN
  FOR s IN SELECT ns.oid, ns.nspname FROM pg_catalog.pg_namespace ns WHERE board.project_name(ns.nspname::text) ORDER BY ns.nspname LOOP
    BEGIN
      PERFORM board.project_put_right(s.oid);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'board-project-owner %|left as it was, and its project is not bound until this is mended: %', s.nspname, SQLERRM;
    END;
  END LOOP;
  FOR s IN SELECT r.rolname FROM pg_catalog.pg_roles r
           WHERE r.rolname::text ~ '^proj_'
             AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace ns WHERE ns.nspname::text = pg_catalog.substr(r.rolname::text, 6)) LOOP
    EXECUTE pg_catalog.format('DROP OWNED BY %I', s.rolname);
    EXECUTE pg_catalog.format('DROP ROLE %I', s.rolname);
  END LOOP;
  FOR n IN 1..4 LOOP
    IF EXISTS (SELECT FROM board.slots b WHERE b.slot = n
               AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace ns JOIN pg_catalog.pg_roles o ON o.oid = ns.nspowner
                               WHERE ns.nspname::text = b.schema AND o.rolname::text = 'proj_' || b.schema)) THEN
      PERFORM board.bind_slot(n, NULL);
    ELSE
      PERFORM board.slot_settings(n);
    END IF;
  END LOOP;
  PERFORM board.project_outside();
  -- Nothing is lent to restore outside a restore, which a start ends.
  PERFORM board.lend_restore(NULL);
END
$$;
