//! The workspace's database and what supervises it, with the image's PostgreSQL and rules.

use std::io::Write as _;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};

use crate::container::{Container, Ran, Start, eventually};

const VOLUME: &str = "mount -t tmpfs -o mode=0700 database /var/lib/board/db; chown db:db /var/lib/board/db\n";
/// A shell function for what is done before the start: a program as `db`, without a right.
const AS_DB: &str = "as_db() { setpriv --reuid=db --regid=db --init-groups --no-new-privs env \"$@\"; }\n";
const BOARD_DB: &str = "/opt/board/runner/exec/board-db";

pub fn workspace(before: &str) -> Container {
    Start { before: &[VOLUME, AS_DB, before].concat(), ..Start::default() }.container()
}

/// A workspace whose database is ready.
pub fn with_database() -> Container {
    let container = workspace("");
    assert_eq!(asks(&container, &[json!("ensure")]), [json!({ "Ok": { "created": true } })]);
    container
}

/// What the supervisor answers the runner, which asks all of this at once.
fn asks(container: &Container, asks: &[Value]) -> Vec<Value> {
    let lines: String = asks.iter().enumerate().map(|(id, ask)| format!("{}\n", json!({ "id": id, "ask": ask }))).collect();
    let mut pipe = container.command("work", &["/opt/board/runner/exec/board-pipe", "/run/board/runner/board.sock"]);
    let mut pipe = pipe.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    pipe.stdin.take().unwrap().write_all(lines.as_bytes()).unwrap();
    let said = String::from_utf8(pipe.wait_with_output().unwrap().stdout).unwrap();
    let mut answers: Vec<Value> = said.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    answers.sort_by_key(|answer| answer["id"].as_u64());
    answers.into_iter().map(|mut answer| answer["answer"].take()).collect()
}

pub fn ask(container: &Container, ask: Value) -> Value {
    asks(container, &[ask]).remove(0)
}

/// Why the supervisor did not do it.
fn refusal(container: &Container, what: Value) -> String {
    let answer = ask(container, what);
    answer["Err"]["message"].as_str().unwrap_or_else(|| panic!("{answer}")).to_owned()
}

pub const PSQL: [&str; 9] = ["/usr/lib/postgresql/17/bin/psql", "-h", "/run/board/db", "-d", "board", "-XAtq", "-v", "ON_ERROR_STOP=1", "-c"];

pub fn sql(container: &Container, user: &str, statements: &str) -> Ran {
    container.run(user, &[&PSQL[..], &[statements]].concat())
}

fn state(container: &Container) -> String {
    container.sh("cat /run/board/db/state.json")
}

#[test]
#[ignore = "needs root"]
fn a_workspace_gets_a_database_when_something_needs_one() {
    let container = workspace("");
    container.wait_for(r#"database says {"state":"absent","message":"no database yet"}"#);
    // The scripts look at these words.
    assert!(state(&container).starts_with(r#"{"state": "absent", "message": "no database yet", "at": "20"#), "{}", state(&container));
    assert_eq!(container.sh("ls -A /var/lib/board/db; pgrep -c postgres || true; ls -A /run/board/db"), "0\n.control.sock\nstate.json\n");
    assert_eq!(container.run("db", &[BOARD_DB, "dump"]).code, 3);

    // Somebody tries to connect all the time. The first session that there is acts as it should.
    let tries = format!("until {} \"select current_user || ' as ' || session_user\" 2>> /tmp/tries; do sleep 0.01; done", PSQL.join(" "));
    let first = container.command("script", &["sh", "-c", &tries]).stdout(Stdio::piped()).spawn().unwrap();
    // A drop that waited behind the making takes nothing away.
    let answers = asks(&container, &[json!("ensure"), json!("drop-empty"), json!("ensure")]);
    assert_eq!((&answers[0], &answers[2]), (&json!({ "Ok": { "created": true } }), &json!({ "Ok": { "created": false } })));
    assert!(answers[1]["Err"]["message"].as_str().unwrap().contains("was made just now for something that needs it"), "{}", answers[1]);
    assert_eq!(String::from_utf8(first.wait_with_output().unwrap().stdout).unwrap(), "board_rw as script\n");
    let refused = container.sh("grep -v 'No such file or directory\\|Connection refused\\|Is the server running\\|starting up' /tmp/tries || true");
    assert_eq!(refused, "");

    assert!(state(&container).contains(r#""state": "ready", "message": """#));
    for event in ["db.first-setup ", "db.first-setup-done ", "db.database-made name=board"] {
        assert!(container.log().contains(event), "{event}");
    }
    // It runs as its own user, on its socket alone, with its files to itself.
    assert_eq!(
        container.sh("ps -o user= -C postgres | sort -u; stat -c '%U %a' /var/lib/board/db /var/lib/board/db/17; stat -c '%U %G %a' /run/board/db/.s.PGSQL.5432"),
        "db\ndb 700\ndb 700\ndb ask-db 770\n"
    );
    assert_eq!(container.sh("ss -Hltn | wc -l"), "0\n");
    assert_eq!(container.run("db", &[BOARD_DB, "ensure"]).out, "database already ready\n");
    let ran = container.run("work", &[BOARD_DB, "ensure"]);
    assert!(ran.code == 1 && ran.err.starts_with("board-db: cannot reach the database supervisor: Permission denied"), "{ran:?}");
    let ran = container.run("root", &[BOARD_DB, "ensure"]);
    assert_eq!((ran.code, &*ran.err), (2, "board-db: runs as db, never as root\n"));
    let ran = container.run("db", &[BOARD_DB, "dump"]);
    assert_eq!((ran.code, &*ran.err), (2, "board-db: the workspace's own database server runs on this volume; it is not dumped from beside it\n"));
}

/// As a restore into a workspace that is not there yet, then an export of one that is stopped, then its start.
#[test]
#[ignore = "needs root"]
fn a_database_is_made_and_dumped_without_a_workspace_and_found_at_its_start() {
    let before = format!(
        "as_db {BOARD_DB} serve - 2>/tmp/log & for try in $(seq 500); do grep -qs '\"state\": \"absent\"' /run/board/db/state.json && break; sleep 0.02; done
         as_db {BOARD_DB} ensure >> /tmp/said; as_db {BOARD_DB} schema coach; as_db {BOARD_DB} schemas >> /tmp/said
         setpriv --reuid=work --regid=work --init-groups --no-new-privs {} \"create table days (day date); insert into days values ('2026-12-24')\"
         as_db {BOARD_DB} cluster >> /tmp/said; pkill -TERM -x board-db; wait; pgrep postgres >> /tmp/said || echo stopped >> /tmp/said
         as_db /usr/lib/postgresql/17/bin/pg_controldata /var/lib/board/db/17 | grep state >> /tmp/said
         as_db {BOARD_DB} dump > /tmp/dump 2>/tmp/dump-log; ls -A /run/board/db >> /tmp/said",
        PSQL.join(" ")
    );
    let container = workspace(&before);
    container.wait_for(r#"database says {"state":"ready""#);
    let cluster = r#"{"state": "cluster", "cluster": "/var/lib/board/db/17", "major": "17", "message": ""}"#;
    assert_eq!(
        container.sh("cat /tmp/said"),
        format!("created and started database\ncoach\n{cluster}\nstopped\nDatabase cluster state:               shut down\n.alone\nstate.json\n")
    );
    let listed = container.sh("/usr/lib/postgresql/17/bin/pg_restore --list /tmp/dump; grep -c '^board-db: database-bytes [0-9]*$' /tmp/dump-log");
    assert!(listed.contains("SCHEMA - coach") && listed.contains("TABLE DATA public days") && !listed.contains(" board ") && listed.ends_with("\n1\n"), "{listed}");
    assert_eq!(sql(&container, "quiet", "select * from days").out, "2026-12-24\n");
    assert!(!container.log().contains("db.first-setup"));
}

#[test]
#[ignore = "needs root"]
fn only_a_database_that_holds_nothing_is_removed() {
    // What an extension of the image's brings is nothing of the workspace's.
    let container = workspace("echo 'tablefunc # crosstab' >> /etc/board/db/extensions");
    ask(&container, json!("ensure"));
    container.wait_for("db.extension name=tablefunc");
    let mut session = container.command("work", &[&PSQL[..], &["select pg_sleep(1000)"]].concat()).spawn().unwrap();
    eventually("it runs", || sql(&container, "db", "select count(*) from pg_stat_activity where usename = 'work'").out == "1\n");
    for (user, makes, removes, held) in [
        ("work", "create table days (day date)", "drop table days", "refused: the database is not empty (holds: table public.days)"),
        ("work", "create function f() returns int language sql as 'select 1'", "drop function f()", "(holds: function public.f())"),
        // Of the administrator's, whom no role of the workspace stands for.
        ("db", "create view public.v as select 1", "drop view public.v", "(holds: view public.v)"),
        ("work", "select lo_create(4711)", "select lo_unlink(4711)", "(holds: large object 4711)"),
    ] {
        assert_eq!(sql(&container, user, makes).code, 0, "{makes}");
        let said = refusal(&container, json!("drop-empty"));
        assert!(said.contains(held), "{said}");
        assert_eq!(sql(&container, user, removes).code, 0, "{removes}");
    }
    // No session was ended for the look, and one that is there does not keep the database.
    assert!(session.try_wait().unwrap().is_none());
    let ran = container.run("db", &[BOARD_DB, "drop-empty"]);
    assert_eq!((ran.code, &*ran.out), (0, "removed empty database\n"), "{ran:?}");
    assert!(!session.wait().unwrap().success());
    assert_eq!(container.sh("ls -A /var/lib/board/db; pgrep -c postgres || true"), "0\n");
    container.wait_for(r#"database says {"state":"starting","message":"closed for a moment: looking whether it holds anything of its own"}"#);
    assert_eq!(ask(&container, json!("drop-empty")), json!({ "Ok": { "dropped": false, "message": "this workspace has no database yet" } }));
    // The next need makes another.
    assert_eq!(ask(&container, json!("ensure")), json!({ "Ok": { "created": true } }));
    ask(&container, json!({ "schema": "coach" }));
    assert!(refusal(&container, json!("drop-empty")).contains("schema coach"));
}

#[test]
#[ignore = "needs root"]
fn a_workspace_runs_without_a_database_that_cannot_start_and_says_why() {
    for (before, expected) in [
        ("umount /var/lib/board/db", "there is no database volume at /var/lib/board/db; scripts/add-workspace <handle> --recreate adds it"),
        ("chmod 0755 /var/lib/board/db", "/var/lib/board/db is not prepared for this image (it must belong to db, mode 700)"),
        ("cd /var/lib/board/db; mkdir 17; touch 17/base; chown -R db:db 17", "/var/lib/board/db/17 holds files but no PG_VERSION: it is damaged; see docs/running-a-server.md"),
        (
            "cd /var/lib/board/db; mkdir 17; echo 16 > 17/PG_VERSION; chown -R db:db 17",
            "/var/lib/board/db/17 was made by PostgreSQL 16, this image has 17; see docs/running-a-server.md",
        ),
        ("cd /var/lib/board/db; mkdir 17; echo 17 > 17/PG_VERSION; chown -R db:db 17; chmod 0700 17", "the database server did not start: "),
        ("cd /var/lib/board/db; ln -s /tmp 17", "/var/lib/board/db/17: "),
    ] {
        let container = workspace(before);
        container.wait_for(r#"database says {"state":"failed""#);
        assert!(container.log().contains(expected), "{before}");
        assert!(state(&container).contains(r#""state": "failed""#));
        assert!(refusal(&container, json!("ensure")).ends_with(" s at the earliest)"));
        assert_eq!(refusal(&container, json!({ "schema": "coach" })), "there is no database in this start");
        assert_eq!(container.sh("pgrep -c postgres || true"), "0\n");
    }
}

#[test]
#[ignore = "needs root"]
fn a_set_up_that_was_cut_off_is_none_and_leaves_nothing() {
    let initdb = "/usr/lib/postgresql/17/bin/initdb";
    let container = workspace(&format!(
        "cd /var/lib/board/db; mkdir -p 17 .17.init-99/base; chown -R db:db 17 .17.init-99
         cp {initdb} /tmp/initdb; rm {initdb}; printf '#!/bin/sh\\nmkdir \"$2\" \"$2/base\"\\necho \"No space left on device\" >&2\\nexit 1\\n' > {initdb}; chmod 0755 {initdb}"
    ));
    container.wait_for(r#"database says {"state":"absent""#);
    assert_eq!(container.sh("ls -A /var/lib/board/db"), "17\n");
    let why = "the first set-up of the database failed: No space left on device";
    assert_eq!(refusal(&container, json!("ensure")), why);
    assert_eq!(refusal(&container, json!("ensure")), format!("{why} (tried again in 60 s at the earliest)"));
    assert_eq!(container.sh("ls -A /var/lib/board/db"), "17\n");
}

#[test]
#[ignore = "needs root"]
fn the_runner_ends_sessions_and_what_they_changed_for_the_next() {
    let container = with_database();
    let mut sessions: Vec<_> = (0..2).map(|_| container.command("work", &[&PSQL[..], &["select pg_sleep(1000)"]].concat()).spawn().unwrap()).collect();
    eventually("they run", || sql(&container, "db", "select count(*) from pg_stat_activity where usename = 'work'").out == "2\n");
    assert_eq!(sql(&container, "work", "set role none; alter role work set work_mem = '1GB'").code, 0);
    assert_eq!(sql(&container, "work", "show work_mem").out, "1GB\n");
    assert_eq!(ask(&container, json!({ "end": "work" })), json!({ "Ok": { "ended": 2, "left": 0 } }));
    assert!(sessions.iter_mut().all(|session| !session.wait().unwrap().success()));
    assert_eq!(sql(&container, "work", "show work_mem").out, "4MB\n");
    assert_eq!(ask(&container, json!({ "end": "script" })), json!({ "Ok": { "ended": 0, "left": 0 } }));
    assert_eq!(refusal(&container, json!({ "end": "db" })), "db is not a role of the workspace");
}

#[test]
#[ignore = "needs root"]
fn a_projects_slot_acts_for_its_schema_and_for_no_other() {
    let container = with_database();
    assert_eq!(asks(&container, &[json!({ "schema": "coach" }), json!({ "schema": "tides" })]), [json!({ "Ok": null }), json!({ "Ok": null })]);
    for name in ["board", "public", "pg_x", "Coach", "a b", "x'y", ""] {
        assert_eq!(refusal(&container, json!({ "schema": name })), "not a project's name", "{name}");
    }
    assert_eq!(container.run("db", &[BOARD_DB, "schemas"]).out, "coach\ntides\n");
    let ran = container.run("db", &[BOARD_DB, "schema", "Coach"]);
    assert_eq!((ran.code, &*ran.err), (1, "board-db: not a project's name\n"));

    let bind = |slot: u8, schema: Option<&str>| ask(&container, json!({ "bind": { "slot": slot, "schema": schema } }))["Ok"].take();
    assert_eq!(bind(1, Some("coach"))["bound"], true);
    let made = sql(&container, "project1", "create table coach.runs (km int); insert into coach.runs values (12)");
    assert_eq!(made.code, 0, "{made:?}");
    assert!(sql(&container, "project1", "create table tides.t (x int)").err.contains("permission denied"));
    assert_eq!(sql(&container, "projcmd1", "select km from coach.runs").out, "12\n");
    let mut session = container.command("project1", &[&PSQL[..], &["select pg_sleep(1000)"]].concat()).spawn().unwrap();
    eventually("it runs", || sql(&container, "db", "select count(*) from pg_stat_activity where usename = 'project1'").out == "1\n");
    // The same again changes nothing, for its session either.
    bind(1, Some("coach"));
    assert!(session.try_wait().unwrap().is_none());
    // Another slot takes the schema, and the first one has none.
    assert_eq!(bind(2, Some("coach"))["moved"], 1);
    assert!(!session.wait().unwrap().success());
    assert!(sql(&container, "project1", "select km from coach.runs").code != 0);
    assert_eq!(sql(&container, "project2", "select km from coach.runs").out, "12\n");
    assert_eq!(bind(3, Some("nowhere"))["reason"], "there is no project schema of that name");
    assert_eq!(bind(2, None)["bound"], false);
    assert!(container.log().contains("db.slot slot=1 schema=none"));
}

#[test]
#[ignore = "needs root"]
fn the_assistant_changes_the_tables_that_the_person_allowed() {
    let container = with_database();
    sql(&container, "work", "create table days (day date, km int); insert into days values ('2026-12-24', 12)");
    let writes = || sql(&container, "quiet", "update days set km = 13");
    assert!(writes().err.contains("permission denied"));
    let table = ask(&container, json!({ "table": "days" }))["Ok"].take();
    assert_eq!((&table["exists"], &table["columns"][1]["name"]), (&json!(true), &json!("km")), "{table}");
    assert_eq!(ask(&container, json!({ "table": "x'; drop table days; --" }))["Ok"]["exists"], false);
    let grant = json!({ "table": "days", "oid": table["oid"], "privileges": ["update"], "shape": table["shape"] });
    let held = ask(&container, json!({ "grant": [grant, { "table": "gone", "oid": 1, "privileges": ["insert"], "shape": "0".repeat(64) }] }));
    assert_eq!((&held["Ok"][0]["reason"], &held["Ok"][1]["held"]), (&json!("gone"), &json!(true)), "{held}");
    assert_eq!(writes().code, 0);
    assert!(sql(&container, "quiet", "delete from days").err.contains("permission denied"));
    // Taken back, it ends the sessions that still had it.
    let mut session = container.command("quiet", &[&PSQL[..], &["select pg_sleep(1000)"]].concat()).spawn().unwrap();
    eventually("it runs", || sql(&container, "db", "select count(*) from pg_stat_activity where usename = 'quiet'").out == "1\n");
    assert_eq!(ask(&container, json!({ "grant": [] })), json!({ "Ok": [] }));
    assert!(!session.wait().unwrap().success());
    assert!(writes().err.contains("permission denied"));
}

#[test]
#[ignore = "needs root"]
fn the_server_stops_with_the_workspace_and_the_workspace_with_the_server() {
    let container = with_database();
    assert_eq!(ask(&container, json!("stop")), json!({ "Ok": null }));
    container.wait_for(r#"database says {"state":"ended","message":"stopped with the workspace"}"#);
    assert_eq!(
        container.sh("pgrep -c postgres || true; /usr/lib/postgresql/17/bin/pg_controldata /var/lib/board/db/17 | grep state"),
        "0\nDatabase cluster state:               shut down\n"
    );

    let container = with_database();
    container.sh("pkill -KILL -o -x postgres");
    container.wait_for(r#"database says {"state":"ended","message":"the database server ended: "#);
    eventually("the supervisor is gone", || !container.sh("ps -eo args").contains("tilee-workspace supervise"));
}

/// Whatever a session set for itself. This takes as long as the assistant's limit.
#[test]
#[ignore = "needs root"]
fn no_session_takes_longer_than_its_role_may() {
    let container = with_database();
    sql(&container, "work", "create table days (day date)");
    let table = ask(&container, json!({ "table": "days" }))["Ok"].take();
    ask(&container, json!({ "grant": [{ "table": "days", "oid": table["oid"], "privileges": ["insert"], "shape": table["shape"] }] }));
    let start = |statements: &str| {
        let mut psql = container.command("quiet", &PSQL[..PSQL.len() - 1]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().unwrap();
        writeln!(psql.stdin.as_mut().unwrap(), "set statement_timeout = 0; set idle_in_transaction_session_timeout = 0; {statements}").unwrap();
        psql
    };
    let sessions = [
        (start("select pg_sleep(1000);"), "canceling statement due to user request"),
        (start("begin; select 1;"), "terminating connection"),
        (start("begin; insert into days values (now()); do $$ begin loop perform pg_sleep(0.1); end loop; end $$;"), "terminating connection"),
        (start("do $$ begin loop begin perform pg_sleep(100); exception when query_canceled then null; end; end loop; end $$;"), "terminating connection"),
    ];
    let hers = container.command("script", &[&PSQL[..], &["select pg_sleep(41)"]].concat()).spawn().unwrap();
    // The last one is ended ten seconds after its statement was cancelled.
    std::thread::sleep(Duration::from_secs(40));
    container.wait_for("user=quiet seconds=4");
    for said in [" user=quiet idle=31 limit=30", " user=quiet holding=31 limit=30", " user=quiet seconds=31 limit=30"] {
        assert!(container.log().contains(said), "{said}");
    }
    for (mut session, expected) in sessions {
        // It hears what has become of its session when it asks for something more.
        let _ = writeln!(session.stdin.as_mut().unwrap(), "select 1;");
        let said = String::from_utf8(session.wait_with_output().unwrap().stderr).unwrap();
        assert!(said.contains(expected), "{said}");
    }
    assert!(hers.wait_with_output().unwrap().status.success());
}
