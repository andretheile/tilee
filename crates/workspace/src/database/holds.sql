-- What a workspace's database holds beside what the image puts there, by name: nothing at all of it may be there
-- when the database is removed as an empty one. The first few are enough to say so.
select what from (
  select 1 as n, 'database ' || datname as what from pg_catalog.pg_database
    where datname not in ('postgres', 'template0', 'template1', 'board')
  union all
  -- Whatever a role of the workspace's or a project's owns. Default privileges are the image's.
  select 2, pg_catalog.pg_describe_object(s.classid, s.objid, 0)
    from pg_catalog.pg_shdepend s join pg_catalog.pg_roles r on r.oid = s.refobjid
    where s.dbid = (select oid from pg_catalog.pg_database where datname = 'board')
      and s.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass and s.deptype = 'o'
      and s.classid <> 'pg_catalog.pg_default_acl'::pg_catalog.regclass
      and (r.rolname in ('board_rw', 'board_ro', 'work', 'script', 'job', 'quiet', 'runner', 'backup') or r.rolname like 'proj\_%')
  union all
  -- What is in the schema public, whoever owns it. An extension's is not, nor what only belongs to something else,
  -- as a table's type does.
  select 3, pg_catalog.pg_describe_object(o.class, o.oid, 0) from (
      select 'pg_catalog.pg_class'::pg_catalog.regclass as class, oid
        from pg_catalog.pg_class where relnamespace = 'public'::pg_catalog.regnamespace
      union all
      select 'pg_catalog.pg_proc'::pg_catalog.regclass, oid
        from pg_catalog.pg_proc where pronamespace = 'public'::pg_catalog.regnamespace
      union all
      select 'pg_catalog.pg_type'::pg_catalog.regclass, oid
        from pg_catalog.pg_type where typnamespace = 'public'::pg_catalog.regnamespace
      union all
      select 'pg_catalog.pg_operator'::pg_catalog.regclass, oid
        from pg_catalog.pg_operator where oprnamespace = 'public'::pg_catalog.regnamespace
    ) o
    where not exists (select from pg_catalog.pg_depend d where d.classid = o.class and d.objid = o.oid and d.deptype in ('e', 'i'))
  union all
  select 4, 'schema ' || nspname from pg_catalog.pg_namespace
    where nspname not in ('public', 'board', 'pg_catalog', 'information_schema', 'pg_toast')
      and nspname not like 'pg\_temp\_%' and nspname not like 'pg\_toast\_temp\_%'
  union all
  select 5, 'large object ' || oid from pg_catalog.pg_largeobject_metadata
) held group by what order by min(n), what limit 6
