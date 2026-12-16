-- The rights inside a workspace's database "board", run by
-- runner/exec/board-db as the server's own role (db) at every start, after roles.sql. Running it
-- again changes nothing that is right and puts right what is not.

-- What db runs here finds no function, operator or table that a workspace made: only pg_catalog is searched, and every name below is written with its schema.
SET search_path = pg_catalog, pg_temp;

-- The database belongs to db; the login roles may connect, and board_rw may make temporary tables.
-- Nobody but db may create schemas or extensions in it (CREATE on the database).
REVOKE ALL ON DATABASE board FROM PUBLIC;
GRANT CONNECT ON DATABASE board TO work, script, job, quiet, runner, backup;
-- The projects' users.
GRANT CONNECT ON DATABASE board TO project1, project2, project3, project4;
-- (and the roles they act as: the size of the database is asked as board_ro)
GRANT CONNECT ON DATABASE board TO board_rw, board_ro, board_assistant;
GRANT TEMPORARY ON DATABASE board TO board_rw;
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
-- a large object from or to a file of the server (lo_import and lo_export with a file name).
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
  END LOOP;
END
$$;

-- The functions that run a query given to them as text, or read a table given
-- to them by name (ts_stat, ts_rewrite, query_to_xml and its kin), are refused by the hub's shape
-- check of a widget's query (hub/src/sql-shape.ts, QUERY_RUNNING_FUNCTIONS: the pattern below is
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
--   - no function but db's runs with its owner's rights (SECURITY DEFINER);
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
BEGIN
  IF session_user = 'db' THEN
    RETURN;
  END IF;
  IF session_user IN ('quiet', 'runner')
     OR pg_catalog.pg_has_role(session_user, 'board_ro', 'MEMBER')
     OR pg_catalog.pg_has_role(session_user, 'board_assistant', 'MEMBER') THEN
    RAISE EXCEPTION 'this role cannot change the schema or rights: % is not allowed', tg_tag USING ERRCODE = '42501';
  END IF;
  SELECT p.oid::regprocedure::text INTO bad FROM pg_catalog.pg_proc p WHERE p.prosecdef AND p.proowner <> owner LIMIT 1;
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
  -- privilege may open the ones to come, to board_ro, board_assistant or everyone, and board_rw's closing stays.
  IF EXISTS (SELECT FROM pg_catalog.pg_default_acl d, pg_catalog.aclexplode(d.defaclacl) a
             WHERE d.defaclobjtype = 'f' AND a.privilege_type = 'EXECUTE' AND a.grantee IN (0, ro, ast))
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_default_acl d
                    WHERE d.defaclrole = rw AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f') THEN
    RAISE EXCEPTION 'not allowed in this workspace: a function is closed to board_ro until each one is opened with GRANT EXECUTE ON FUNCTION … TO board_ro; a default privilege cannot open the ones to come' USING ERRCODE = '42501';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION board.guard() FROM PUBLIC;

DROP EVENT TRIGGER IF EXISTS board_guard;
CREATE EVENT TRIGGER board_guard ON ddl_command_end EXECUTE FUNCTION board.guard();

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
