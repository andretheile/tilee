-- The test's table (e2e/tests/containers.spec.ts, the database), made as `work`, which acts as
-- board_rw. Analysed, so that the settings show the server's estimate of its rows.
\set ON_ERROR_STOP on
create table weekly (week date primary key, km numeric(6, 1) not null);
insert into weekly (week, km) values ('2025-12-29', 12.0), ('2026-11-09', 44.1), ('2026-11-16', 51.0), ('2026-11-23', 47.6);
analyze weekly;
