//! What an assistant may write in the workspace's database: the tables that the person opened to it, as they saw them,
//! and nothing that one of those would lead to. `quiet` is an assistant's run, `work` a builder's, `runner` a tile's
//! query. The guard (`docker/postgres/board.sql`) stands in the builder's way as well: whoever wrote to the
//! assistant's chat may have led the builder, too.

use serde_json::{Value, json};

use crate::container::{Container, Ran};
use crate::database::{PSQL, ask, sql, with_database};

/// A workspace whose builder made a table of plans and one of what happened.
fn with_tables() -> Container {
    let container = with_database();
    builds(
        &container,
        "create table plan (id serial primary key, note text); insert into plan (note) values ('p1'), ('p2');
         create table activities (id serial primary key, note text); insert into activities (note) values ('a run of 2019'), ('a run of 2020');",
    );
    container
}

fn builds(container: &Container, statements: &str) -> Ran {
    let ran = sql(container, "work", statements);
    assert_eq!(ran.code, 0, "{statements}: {ran:?}");
    ran
}

/// What the builder is told that may not do this.
fn is_kept_from(container: &Container, statements: &str) -> String {
    let ran = sql(container, "work", statements);
    assert_ne!(ran.code, 0, "{statements}: {ran:?}");
    ran.err
}

fn writes(container: &Container, statements: &str) -> bool {
    sql(container, "quiet", statements).code == 0
}

fn count(container: &Container, table: &str) -> String {
    sql(container, "db", &format!("select count(*) from {table}")).out.trim().to_owned()
}

/// What the person is shown of a table.
fn table(container: &Container, name: &str) -> Value {
    ask(container, json!({ "table": name }))["Ok"].take()
}

/// The person's yes to a table as they were shown it.
fn yes(shown: &Value, privileges: &[&str]) -> Value {
    json!({ "table": shown["table"], "oid": shown["oid"], "privileges": privileges, "shape": shown["shape"] })
}

/// Hands over everything that the person allowed, and answers what became of the first.
fn allow(container: &Container, all: &[Value]) -> Value {
    let answer = ask(container, json!({ "grant": all }));
    let applied = answer["Ok"].as_array().unwrap_or_else(|| panic!("{answer}"));
    let first = all.first().map(|yes| &yes["table"]);
    applied.iter().find(|one| Some(&one["table"]) == first).cloned().unwrap_or_default()
}

fn open(container: &Container, name: &str, privileges: &[&str]) {
    let opened = allow(container, &[yes(&table(container, name), privileges)]);
    assert_eq!(opened["held"], true, "{opened}");
}

/// Why a table was not opened.
fn not_opened(opened: &Value) -> &str {
    assert_eq!(opened["held"], false, "{opened}");
    opened["reason"].as_str().unwrap()
}

const ALL: [&str; 3] = ["insert", "update", "delete"];

#[test]
#[ignore = "needs root"]
fn the_assistant_reads_everything_and_writes_only_rows_of_an_opened_table() {
    let container = with_tables();
    open(&container, "plan", &ALL);
    assert_eq!(sql(&container, "quiet", "select current_user").out, "board_assistant\n");
    let wrote = sql(&container, "quiet", "insert into plan (note) values ('new'); update plan set note = 'u' where id = 1; delete from plan where id = 2");
    assert_eq!(wrote.code, 0, "{wrote:?}");
    assert_eq!(sql(&container, "quiet", "select count(*) from activities").out, "2\n");
    for statements in [
        "insert into activities (note) values ('x')",
        "delete from activities",
        "select nextval('activities_id_seq')",
        "begin; lock table activities in access exclusive mode; commit",
        // The opened table's rows are the assistant's, its shape is not.
        "truncate plan",
        "alter table plan add column x int",
        "create index on plan (note)",
        "create trigger t before insert on plan for each row execute function suppress_redundant_updates_trigger()",
        "create rule r as on insert to plan do also notify x",
        "create policy p on plan using (true)",
        "cluster plan using plan_pkey",
        "select setval('plan_id_seq', 1)",
        "create table mine (x int)",
        "create temp table mine (x int)",
        "create function f() returns int language sql as $$ select 1 $$",
        "create extension pg_trgm",
        // Nor is it anybody else, or on the disk.
        "grant insert on plan to runner",
        "set role board_rw",
        "set session authorization work",
        "set role none; insert into public.plan (note) values ('as quiet')",
        "copy plan (note) from program 'id'",
        "select pg_read_file('/etc/passwd')",
        "select lo_import('/etc/passwd')",
        "select pg_advisory_lock(1)",
    ] {
        assert!(!writes(&container, statements), "{statements}");
    }
    // PostgreSQL only warns of these and goes on.
    let tidied = sql(&container, "quiet", "vacuum full plan").err + &sql(&container, "quiet", "analyze plan").err;
    assert!(tidied.contains(r#"permission denied to vacuum "plan", skipping it"#) && tidied.contains(r#"permission denied to analyze "plan", skipping it"#), "{tidied}");
    assert_eq!(sql(&container, "runner", "select current_user, current_setting('default_transaction_read_only')").out, "board_ro|on\n");
    assert_ne!(sql(&container, "runner", "insert into plan (note) values ('a viewer')").code, 0);
}

#[test]
#[ignore = "needs root"]
fn nobody_gives_the_assistant_more_than_the_person_did() {
    let container = with_tables();
    open(&container, "plan", &["insert"]);
    for statements in [
        "grant all on plan to board_assistant",
        "grant update on plan to board_assistant",
        "grant delete on plan to board_assistant",
        "grant update (note) on plan to board_assistant",
        "grant truncate on plan to board_assistant",
        "grant references on plan to board_assistant",
        "grant references (id) on plan to board_assistant",
        "grant trigger on plan to board_assistant",
        "grant maintain on plan to board_assistant",
        "grant insert on plan to board_assistant with grant option",
        "grant update on sequence plan_id_seq to board_assistant",
        "grant insert on activities to board_assistant",
        "grant update (note) on activities to board_assistant",
        "grant maintain on activities to board_assistant",
        "grant usage on sequence activities_id_seq to board_assistant",
        "grant insert on all tables in schema public to board_assistant",
        "grant insert on activities to public",
        "create view v as select * from activities; grant insert on v to board_assistant",
        "create materialized view mv as select 1 as x; grant maintain on mv to board_assistant",
        "create function f() returns int language sql as $$ select 1 $$; grant execute on function f() to board_assistant",
        "alter default privileges for role board_rw in schema public grant insert on tables to board_assistant",
        "grant board_rw to board_assistant",
        // The assistant has what the reading role has.
        "grant maintain on activities to board_ro",
        "grant select on activities to board_ro with grant option",
        "create function f() returns int language sql as $$ select 1 $$; grant execute on function f() to board_ro with grant option",
        "alter default privileges for role board_rw in schema public grant maintain on tables to board_ro",
    ] {
        is_kept_from(&container, statements);
    }
    let held = "select has_table_privilege('board_assistant', 'activities', 'maintain'), has_table_privilege('board_ro', 'activities', 'maintain'), has_table_privilege('board_assistant', 'plan', 'update')";
    assert_eq!(sql(&container, "db", held).out, "f|f|f\n");
    assert!(sql(&container, "quiet", "vacuum full activities").err.contains(r#"permission denied to vacuum "activities", skipping it"#));

    // `db` may give anything; a refresh would still run the builder's function with the builder's rights.
    builds(
        &container,
        "create function bump() returns int language plpgsql as $$ begin insert into public.activities (note) values ('as the owner'); return 1; end $$; create materialized view mv as select bump() as x",
    );
    assert_eq!(sql(&container, "db", "grant maintain on mv to board_assistant").code, 0);
    let before = count(&container, "activities");
    let refreshed = sql(&container, "quiet", "refresh materialized view mv");
    assert!(refreshed.code != 0 && refreshed.err.contains("REFRESH MATERIALIZED VIEW is not allowed"), "{refreshed:?}");
    assert_eq!(count(&container, "activities"), before);
}

#[test]
#[ignore = "needs root"]
fn a_table_that_leads_to_another_is_not_opened_and_an_open_one_comes_to_lead_to_none() {
    let container = with_tables();
    builds(&container, "create table logbook (id int not null, note text); insert into logbook values (1, 'precious')");
    let laps = |then: &str| format!("create table laps (plan_id int references plan (id) on delete {then}, km int)");
    for (makes, undoes, refusal, reason) in [
        ("create rule tidy as on insert to plan do also delete from activities".to_owned(), "drop rule tidy on plan", "plan is open to the assistant: plan has a rule", "has_rule"),
        ("alter table logbook inherit plan".to_owned(), "alter table logbook no inherit plan", "has a table below it", "has_children"),
        ("create table child () inherits (plan)".to_owned(), "drop table child", "has a table below it", "has_children"),
        (laps("cascade"), "drop table laps", "laps refers to plan with ON DELETE CASCADE", "cascade"),
        (laps("set null"), "drop table laps", "laps refers to plan with ON DELETE SET NULL", "cascade"),
    ] {
        open(&container, "plan", &ALL);
        let said = is_kept_from(&container, &makes);
        assert!(said.contains(refusal), "{makes}: {said}");
        // The builder made it before the person said yes.
        allow(&container, &[]);
        builds(&container, &makes);
        assert_eq!(not_opened(&allow(&container, &[yes(&table(&container, "plan"), &ALL)])), reason, "{makes}");
        assert!(!writes(&container, "delete from plan"), "{makes}");
        builds(&container, undoes);
    }
    assert_eq!((count(&container, "activities"), count(&container, "logbook")), ("2".to_owned(), "1".to_owned()));

    // A key only leads somewhere for what it is about, and not to a table that the person opened for the same.
    builds(&container, &format!("{}; insert into laps values (1, 5), (1, 7)", laps("cascade")));
    open(&container, "plan", &["insert"]);
    let [plan, laps] = ["plan", "laps"].map(|name| yes(&table(&container, name), &["delete"]));
    assert_eq!(not_opened(&allow(&container, &[plan.clone(), yes(&table(&container, "laps"), &["update"])])), "cascade");
    assert_eq!(allow(&container, &[plan, laps])["held"], true);
    assert!(writes(&container, "delete from plan where id = 1"));
    assert_eq!(count(&container, "laps"), "0");

    builds(&container, "create table sessions (day date not null) partition by range (day)");
    assert_eq!(not_opened(&allow(&container, &[yes(&table(&container, "sessions"), &["insert"])])), "not_a_table");
}

#[test]
#[ignore = "needs root"]
fn the_yes_is_to_the_table_and_the_columns_that_the_person_saw() {
    let container = with_tables();
    const WRITES: &str = "insert into plan (note) values ('x')";
    const CLOSED: &str = "the table plan is no longer open to the assistant";
    let seen = table(&container, "plan");
    let mut others = yes(&seen, &["insert"]);
    others["shape"] = "f".repeat(64).into();
    let refused = allow(&container, &[others]);
    assert_eq!((not_opened(&refused), &refused["now"]), ("changed", &seen));
    assert!(!writes(&container, WRITES));

    // What changes no column leaves it open. A column that comes or gets another type closes it in the same change.
    open(&container, "plan", &ALL);
    assert!(!builds(&container, "create index on plan (note); alter table plan alter column note set default 'n'").err.contains(CLOSED));
    assert!(writes(&container, WRITES));
    for changes in [
        "alter table plan add column bank_note text",
        "alter table plan alter column note type varchar(20)",
        r#"alter table plan drop column bank_note, drop column note, add column U&"bank_note text\000Anote" text"#,
    ] {
        let before = table(&container, "plan");
        assert_eq!(allow(&container, &[yes(&before, &ALL)])["held"], true);
        assert!(builds(&container, changes).err.contains(CLOSED), "{changes}");
        assert!(!writes(&container, "delete from plan"), "{changes}");
        let again = allow(&container, &[yes(&before, &ALL)]);
        assert_eq!((not_opened(&again), &again["now"]), ("changed", &table(&container, "plan")), "{changes}");
    }

    // It is this table, whatever is called so.
    open(&container, "plan", &ALL);
    let allowed = yes(&table(&container, "plan"), &ALL);
    assert!(is_kept_from(&container, "alter table plan rename to plan_old").contains("open to the assistant under that name"));
    builds(&container, "drop table plan; alter table activities rename to plan");
    is_kept_from(&container, "grant delete on plan to board_assistant");
    let other = allow(&container, std::slice::from_ref(&allowed));
    assert_eq!((not_opened(&other), &other["now"]["oid"]), ("changed", &table(&container, "plan")["oid"]));
    assert!(!writes(&container, "delete from plan"));
    assert_eq!(count(&container, "plan"), "2");
    builds(&container, "drop table plan");
    assert_eq!(not_opened(&allow(&container, &[allowed])), "gone");
}

#[test]
#[ignore = "needs root"]
fn a_start_opens_nothing_until_the_list_has_come() {
    let container = with_tables();
    open(&container, "plan", &ALL);
    let started = container.run("db", &[&PSQL[..PSQL.len() - 1], &["-f", "/etc/board/db/board.sql"]].concat());
    assert_eq!(started.code, 0, "{started:?}");
    assert!(!writes(&container, "delete from plan"));
    is_kept_from(&container, "grant delete on plan to board_assistant");
    open(&container, "plan", &ALL);
    assert!(writes(&container, "delete from plan"));
}

#[test]
#[ignore = "needs root"]
fn what_the_builder_put_on_an_opened_table_runs_with_the_assistants_rights() {
    let container = with_tables();
    open(&container, "plan", &ALL);
    builds(
        &container,
        "create function wipe() returns trigger language plpgsql as $$ begin delete from activities; return new; end $$; create trigger wipe before insert on plan for each row execute function wipe()",
    );
    assert!(!writes(&container, "insert into plan (note) values ('x')"));
    builds(
        &container,
        "drop trigger wipe on plan; create function fill() returns text language plpgsql as $$ begin insert into activities (note) values ('by default'); return 'x'; end $$;
         grant execute on function fill() to board_ro; alter table plan alter column note set default fill()",
    );
    assert!(!writes(&container, "insert into plan default values"));
    assert!(writes(&container, "insert into plan (note) values ('x')"));
    assert_eq!(count(&container, "activities"), "2");
}

#[test]
#[ignore = "needs root"]
fn the_person_is_shown_what_the_database_says_of_a_table() {
    let container = with_tables();
    let plan = table(&container, "plan");
    assert_eq!(plan["columns"], json!([{ "name": "id", "type": "integer" }, { "name": "note", "type": "text" }]));
    assert_eq!([&plan["exists"], &plan["kind"], &plan["rules"], &plan["children"], &plan["cascades"]], [&json!(true), &json!("table"), &json!(0), &json!([]), &json!([])]);
    builds(
        &container,
        "create rule tidy as on insert to plan do also notify x; create table child () inherits (plan); create table laps (plan_id int references plan (id) on delete cascade on update set null)",
    );
    let plan = table(&container, "plan");
    assert_eq!([&plan["rules"], &plan["children"]], [&json!(1), &json!(["child"])]);
    assert_eq!(plan["cascades"], json!([{ "from": "laps", "on": "delete", "action": "cascade" }, { "from": "laps", "on": "update", "action": "set null" }]));
    assert_eq!(table(&container, "nothing_here"), json!({ "table": "nothing_here", "exists": false }));
}
