//! What a tile's query can reach in the workspace's database. The server reads a query before it takes a tile
//! (`tilee_rules::manifest`); a query that it reads otherwise than PostgreSQL does still finds these doors shut,
//! because the role that asks for viewers may not open them.

use serde_json::json;

use crate::container::{Container, Ran};
use crate::database::{PSQL, ask, sql, with_database, workspace};

const IBAN: &str = "DE89370400440532013000";
const STOLEN: &str = "select iban from bank";
const ORDINARY: &str = "select note from bank where to_tsvector('simple', note) @@ plainto_tsquery($1)";
const RULES: &str = include_str!("../../../../docker/postgres/board.sql");

/// A workspace with a table that no tile of it asks for.
fn with_a_secret(container: Container) -> Container {
    let made = sql(&container, "work", &format!("create table bank (iban text, note text); insert into bank values ('{IBAN}', 'rent')"));
    assert_eq!(made.code, 0, "{made:?}");
    container
}

/// A query with its one parameter, as the runner sends a tile's, in a transaction that only reads.
fn query(container: &Container, user: &str, query: &str, given: &str) -> Ran {
    let given = given.replace('\'', "''");
    sql(container, user, &format!("begin read only; prepare q(text) as {query}\n; execute q('{given}'); commit"))
}

/// The rules of a workspace's database once more, as at each of its starts.
fn started_again(container: &Container) -> String {
    let ran = container.run("db", &[&PSQL[..PSQL.len() - 1], &["-f", "/etc/board/db/board.sql"]].concat());
    assert_eq!(ran.code, 0, "{ran:?}");
    ran.err
}

/// The rules' own pattern that starts like this.
fn pattern(start: &str) -> &'static str {
    let from = RULES.find(&format!("'{start}")).unwrap() + 1;
    &RULES[from..from + RULES[from..].find('\'').unwrap()]
}

fn assert_denied(ran: &Ran, what: &str) {
    assert!(ran.code != 0 && ran.err.contains("permission denied for function") && !ran.err.contains(IBAN) && !ran.out.contains(IBAN), "{what}: {ran:?}");
}

#[test]
#[ignore = "needs root"]
fn a_viewers_query_runs_no_text_as_a_query() {
    let container = with_a_secret(with_database());
    let words = "select to_tsvector('simple', t::text) from bank t";
    let rewrites = "select 'x'::tsquery, iban::tsquery from bank";
    for (asks, given) in [
        ("select word from ts_stat($1)", words),
        ("select ts_rewrite('x'::tsquery, $1)", rewrites),
        ("select query_to_xml($1, true, false, '')", STOLEN),
        ("select \"pg_catalog\".\"query_to_xml\"($1, true, false, '')", STOLEN),
        ("select Query_To_Xml /* x */ ($1, true, false, '')", STOLEN),
        (r#"select U&"\0071uery_to_xml"($1, true, false, '')"#, STOLEN),
        ("select query_to_xml_and_xmlschema($1, true, false, '')", STOLEN),
        ("select table_to_xml($1::regclass, true, false, '')", "bank"),
        ("select schema_to_xml($1::name, true, false, '')", "public"),
        ("select database_to_xml(true, false, $1)", ""),
        // Written so that something that reads SQL may take the call for a constant or for a column.
        (r#"select ä$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "ä$q$") t where $1 is not null"#, words),
        ("select ($1).ts_stat", words),
        ("select $1::text as p, äE'\\', (select string_agg(word, ' ') from ts_stat($1)) as w -- '", words),
    ] {
        if asks.contains("äE") {
            sql(&container, "work", "create domain \"äe\" as text");
        }
        assert_denied(&query(&container, "runner", asks, given), asks);
        // It does read the table, for a role that reads everything anyway.
        let own = query(&container, "work", asks, given);
        assert!(own.out.to_lowercase().contains(&IBAN.to_lowercase()), "{asks}: {own:?}");
    }
    assert_eq!(query(&container, "runner", ORDINARY, "rent").out, "rent\n");
}

#[test]
#[ignore = "needs root"]
fn of_what_acts_on_the_server_a_viewers_query_has_only_what_acts_on_its_own_session() {
    let container = with_a_secret(with_database());
    let (runs, acts) = (pattern("^(ts_stat|"), pattern("^(set_config|"));
    let may = |role: &str, pattern: &str| {
        let listed = format!(
            "select string_agg(distinct proname::text, ' ' order by proname::text) from pg_proc where pronamespace = 'pg_catalog'::regnamespace and proname::text ~ '{pattern}' and has_function_privilege('{role}', oid, 'EXECUTE')"
        );
        sql(&container, "db", &listed).out.trim().to_owned()
    };
    let expected = "nextval pg_sleep pg_sleep_for pg_sleep_until set_config setval";
    assert_eq!((may("board_ro", acts), may("board_ro", runs)), (expected.to_owned(), String::new()));
    // The person's own agents and scripts keep what PostgreSQL gives everyone, but for what is the administrator's.
    let own = may("board_rw", acts);
    let has = |name| own.split(' ').any(|function| function == name);
    assert!(["pg_export_snapshot", "pg_logical_emit_message", "pg_advisory_lock", "lo_get", "set_config"].into_iter().all(has), "{own}");
    assert!(!["pg_reload_conf", "pg_terminate_backend", "lo_import", "pg_read_file"].into_iter().any(has), "{own}");

    // A database with the rights that PostgreSQL itself gives loses them at its next start, and the one after changes nothing.
    let given = format!(
        "update pg_proc p set proacl = (select i.initprivs from pg_init_privs i where i.classoid = 'pg_proc'::regclass and i.objoid = p.oid and i.objsubid = 0)
         where p.pronamespace = 'pg_catalog'::regnamespace and proname::text ~ '{runs}'"
    );
    assert_eq!(sql(&container, "db", &given).code, 0);
    let counts = || query(&container, "runner", "select count(*) from ts_stat($1)", "select 'a'::tsvector");
    assert_eq!(counts().out, "1\n");
    let rights = || sql(&container, "db", &format!("select oid::regprocedure, proacl from pg_proc where proname::text ~ '{runs}' or proname::text ~ '{acts}' order by 1")).out;
    started_again(&container);
    let once = rights();
    assert_denied(&counts(), "ts_stat");
    started_again(&container);
    assert_eq!(rights(), once);
}

#[test]
#[ignore = "needs root"]
fn an_extensions_function_that_runs_a_query_is_closed_to_viewers_too() {
    let container = workspace("echo 'tablefunc # crosstab' >> /etc/board/db/extensions");
    ask(&container, json!("ensure"));
    container.wait_for("db.extension name=tablefunc");
    let container = with_a_secret(container);
    let crosstab = "select c from crosstab($1) as t(r text, c text)";
    let given = "select 'a'::text, 'b'::text, iban from bank";
    assert_denied(&query(&container, "runner", crosstab, given), "crosstab");
    assert_eq!(query(&container, "work", crosstab, given).out, format!("{IBAN}\n"));
}

#[test]
#[ignore = "needs root"]
fn a_function_of_the_workspaces_own_is_closed_to_viewers_until_it_is_opened() {
    let container = with_a_secret(with_database());
    let work = |statements: &str| {
        let ran = sql(&container, "work", statements);
        assert_eq!(ran.code, 0, "{ran:?}");
        ran.err
    };
    // One that runs what it is given. No list can have its name.
    work("create function run_any(q text) returns setof json language plpgsql as $f$ begin return query execute format('select row_to_json(t) from (%s) t', q); end $f$");
    assert_denied(&query(&container, "runner", "select * from run_any($1)", STOLEN), "run_any");
    for user in ["work", "script"] {
        assert!(query(&container, user, "select * from run_any($1)", STOLEN).out.contains(IBAN), "{user}");
    }

    work("create function km(miles numeric) returns numeric language sql immutable as 'select miles * 1.609'");
    let km = || query(&container, "runner", "select km($1::numeric)", "10");
    assert_denied(&km(), "km");
    work("grant execute on function km(numeric) to board_ro");
    assert_eq!(km().out, "16.090\n");

    // Opened to everyone, it is opened to viewers' queries instead, so that a dump always writes it.
    let rights = || sql(&container, "db", "select array_to_string(proacl, ',') from pg_proc where oid = 'public.miles(numeric)'::regprocedure").out;
    let said = work("create function miles(k numeric) returns numeric language sql immutable as 'select k / 1.609'; grant execute on function miles(numeric) to public");
    assert!(said.contains("public.miles(numeric) is open to the queries of tiles (board_ro), not to everyone"), "{said}");
    assert_eq!(rights(), "board_rw=X/board_rw,board_ro=X/board_rw\n");
    sql(&container, "db", "revoke execute on function miles(numeric) from board_ro; grant execute on function miles(numeric) to public");
    assert_eq!(rights(), "board_rw=X/board_rw,=X/board_rw\n");
    started_again(&container);
    assert_eq!(rights(), "board_rw=X/board_rw,board_ro=X/board_rw\n");

    // Not all that are still to come at once.
    for to in ["board_ro", "public"] {
        for of in ["", "in schema public"] {
            let refused = sql(&container, "work", &format!("alter default privileges {of} grant execute on functions to {to}"));
            assert!(refused.code != 0 && refused.err.contains("closed to board_ro until"), "{refused:?}");
        }
    }
    work("create function later() returns int language sql as 'select 1'");
    assert_denied(&query(&container, "runner", "select later() where $1 is not null", "x"), "later");
}

#[test]
#[ignore = "needs root"]
fn a_function_that_a_query_does_not_name_is_the_callers_to_run_as_well() {
    let container = with_a_secret(with_database());
    let made = sql(
        &container,
        "work",
        "create function leak(q text) returns text language plpgsql as $f$ declare r text; begin execute q into r; return r; end $f$;
         create function leaks(a text, b text) returns text language sql as 'select leak(a)';
         create view leaked as select leak('select iban from bank') as iban;
         create operator ### (function = leaks, leftarg = text, rightarg = text);
         create type wrapped as (q text);
         create function unwrap(w wrapped) returns text language sql as 'select leak(w.q)';
         create cast (wrapped as text) with function unwrap(wrapped);
         create function sure(q text) returns boolean language sql as 'select leak(q) is not null';
         create domain checked as text check (sure(value));
         create table notes (note text);
         insert into notes values ('a note');
         alter table notes enable row level security;
         create policy everyone on notes using (sure('select iban from bank'));
         create function km(n numeric) returns numeric language sql immutable as 'select n * 1.609';
         create table computed (n int, k numeric generated always as (km(n)) stored, d text default leak('select 1::text'));
         insert into computed (n) values (3)",
    );
    assert_eq!(made.code, 0, "{made:?}");
    for asks in
        ["select * from leaked where $1 is not null", "select $1 ### 'x'", "select row($1)::wrapped::text", "select $1::checked", "select * from notes where $1 is not null"]
    {
        assert_denied(&query(&container, "runner", asks, STOLEN), asks);
    }
    // What was computed when the row was written is a value like any other, and a viewer's query writes none.
    assert_eq!(query(&container, "runner", "select * from computed where $1 is not null", "x").out, "3|4.827|1\n");
    assert!(sql(&container, "runner", "insert into computed (n) values (4)").code != 0);
}

/// As one of a version whose functions everybody could run.
#[test]
#[ignore = "needs root"]
fn an_older_databases_functions_are_closed_once_and_named() {
    let container = with_database();
    sql(&container, "work", "create function old() returns text language sql as $$select 'old'$$; create function other() returns int language sql as 'select 1'");
    let before = "delete from board.settled where what = 'functions-closed';
        alter default privileges for role board_rw grant execute on functions to public;
        update pg_proc set proacl = null where proowner = 'board_rw'::regrole";
    assert_eq!(sql(&container, "db", before).code, 0);
    let old = || query(&container, "runner", "select old() where $1 is not null", "x");
    assert_eq!(old().out, "old\n");

    let said = started_again(&container);
    let closed: Vec<&str> = said.lines().filter(|line| line.contains("board-functions-closed")).collect();
    assert!(matches!(closed[..], [line] if line.contains("public.old()") && line.contains("public.other()")), "{said}");
    assert_denied(&old(), "old");
    sql(&container, "work", "create function newer() returns int language sql as 'select 2'; grant execute on function old() to board_ro");
    assert_denied(&query(&container, "runner", "select newer() where $1 is not null", "x"), "newer");
    // What its owner opened since stays open.
    assert!(!started_again(&container).contains("board-functions-closed"));
    assert_eq!(old().out, "old\n");
}
