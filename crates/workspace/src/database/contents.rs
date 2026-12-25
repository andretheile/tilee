//! What is in the database: what the image puts there, the projects' schemas, and what is the workspace's own.
//!
//! The rules are the image's, in `docker/postgres/board.sql` and `roles.sql`. This calls them.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::client::{Session, json, literal, name};
use super::server::Reach;
use super::{IMAGES, say};
use crate::refusal::{About as _, Refusal, Result};

/// The rules may have much to put right in a large database.
const RULES: Duration = Duration::from_secs(60);
const CALL: Duration = Duration::from_secs(15);

fn of_the_image(file: &str) -> Result<String> {
    let path = Path::new(IMAGES).join(file);
    std::fs::read_to_string(&path).about(path.display())
}

/// The login roles, as they should be: what a session changed for the ones after it is gone.
pub fn put_roles_right(session: &mut Session) -> Result<()> {
    session.query(&of_the_image("roles.sql")?)?;
    Ok(())
}

/// Puts the roles, the database, its rules and the extensions there, or right. Nobody else may be able to connect.
pub fn set_up(reach: Reach) -> Result<()> {
    let mut server = reach.session("postgres", RULES)?;
    put_roles_right(&mut server)?;
    if server.query("select from pg_catalog.pg_database where datname = 'board'")?.is_empty() {
        server.query("create database board owner db template template0 encoding 'UTF8' locale 'C.UTF-8'")?;
        say("database-made", &[("name", &"board")]);
    }
    let rules = of_the_image("board.sql")?;
    let mut board = reach.session("board", RULES)?;
    board.query(&rules)?;
    if add_extensions(&mut board)? {
        // The rights that the rules take from the readers are to be taken on the extensions' functions, too.
        board.query(&rules)?;
    }
    report(&board);
    Ok(())
}

fn add_extensions(board: &mut Session) -> Result<bool> {
    /// Whether the schema public holds anything of the workspace's.
    const IN_USE: &str = "select exists (select from pg_catalog.pg_shdepend d join pg_catalog.pg_roles r on r.oid = d.refobjid \
        cross join lateral pg_catalog.pg_identify_object(d.classid, d.objid, 0) o \
        where d.dbid = (select oid from pg_catalog.pg_database where datname = 'board') and d.deptype = 'o' \
        and d.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass and r.rolname = 'board_rw' and o.schema = 'public')";
    let list = of_the_image("extensions")?;
    let mut added = false;
    for extension in list.lines().map(|line| line.split('#').next().unwrap_or_default().trim()).filter(|line| !line.is_empty()) {
        if !board.query(&format!("select from pg_catalog.pg_extension where extname = {}", literal(extension)))?.is_empty() {
            continue;
        }
        // Its script runs as `db` and finds names in the schema public, where a function of the workspace's could
        // stand for one that it calls.
        if board.value(IN_USE)? == "t" {
            say("extension-skipped", &[("name", &extension), ("reason", &"the schema public holds objects of the workspace; add it in a fresh workspace")]);
            continue;
        }
        board.query(&format!("create extension {} schema public", name(extension)))?;
        say("extension", &[("name", &extension)]);
        added = true;
    }
    Ok(added)
}

/// Writes into the log what the rules say they did, or could not do, that somebody has to know.
fn report(session: &Session) {
    for notice in &session.notices {
        let Some((what, did)) = notice.split_once('|') else { continue };
        if let Some(schema) = what.strip_prefix("board-project-owner ") {
            say("project-owner", &[("schema", &schema), ("did", &did)]);
        } else if let Some(count) = what.strip_prefix("board-functions-closed ") {
            const NOTE: &str = "closed to widgets' queries (board_ro) once; a widget whose query calls one fails until the builder opens it with \
                                GRANT EXECUTE ON FUNCTION ... TO board_ro";
            say("functions-closed", &[("count", &count), ("functions", &did), ("note", &NOTE)]);
        }
    }
}

/// Refuses when the database holds anything that the image has not put there.
pub fn must_hold_nothing(reach: Reach) -> Result<()> {
    const SHOWN: usize = 5;
    let rows = reach.session("board", CALL).and_then(|mut board| board.query(include_str!("holds.sql"))).about("could not look into the database")?;
    let mut held: Vec<String> = rows.into_iter().flatten().flatten().collect();
    if held.is_empty() {
        return Ok(());
    }
    let more = if held.len() > SHOWN { " ..." } else { "" };
    held.truncate(SHOWN);
    Err(Refusal::new("ENOTEMPTY", format!("refused: the database is not empty (holds: {}{more})", held.join(", "))))
}

/// The projects' schemas: every one with a project's name, whoever owns it. Nobody but `db` makes a schema.
pub fn schemas(board: &mut Session) -> Result<Vec<String>> {
    let rows = board.query("select nspname from pg_catalog.pg_namespace where board.project_name(nspname) order by nspname")?;
    Ok(rows.into_iter().flatten().flatten().collect())
}

/// Makes a project's schema, or puts one right that is there, whatever a restore has put back.
pub fn make_schema(project: &str) -> Result<()> {
    let mut board = Reach::Workspace.session("board", CALL)?;
    let called = literal(project);
    if board.value(&format!("select board.project_name({called})"))? != "t" {
        return Err(Refusal::new("EINVAL", "not a project's name"));
    }
    // In one transaction, so that no reader finds it half made. The slot that has it is bound again, for its
    // command's user to hold what is there now.
    board.query(&format!(
        "create schema if not exists {}; select board.project_put_right({called}::pg_catalog.regnamespace); \
         select board.bind_slot(slot, schema) from board.slots where schema = {called}",
        name(project)
    ))?;
    report(&board);
    say("schema", &[("name", &project)]);
    Ok(())
}

/// How a project's slot is bound now.
#[derive(Serialize, Deserialize)]
pub struct Bound {
    pub bound: bool,
    /// The slot that had the schema until now.
    pub moved: Option<u8>,
    pub reason: Option<String>,
    /// Whether anything is another way than before.
    #[serde(default)]
    pub changed: bool,
}

/// Binds a slot to a project's schema, or to none.
pub fn bind(slot: u8, schema: Option<&str>) -> Result<Bound> {
    let mut board = Reach::Workspace.session("board", CALL)?;
    let before = board.query(&format!("select schema from board.slots where slot = {slot}"))?.into_iter().flatten().flatten().next();
    let mut bound: Bound = json(&mut board, &format!("board.bind_slot({slot}, {})", schema.map_or("null".to_owned(), literal)))?;
    bound.changed = before.as_deref() != schema.filter(|_| bound.bound);
    Ok(bound)
}

/// Puts back what a slot's users are bound to, whatever one of their sessions set for the ones after it.
pub fn put_slot_right(slot: usize) -> Result<()> {
    Reach::Workspace.session("board", CALL)?.query(&format!("select board.slot_settings({slot})"))?;
    Ok(())
}

/// A table that the person lets the assistant change.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Grant {
    pub table: String,
    /// The server's number of it, by which another one of that name is told from it.
    pub oid: u32,
    /// `insert`, `update`, `delete`.
    pub privileges: Vec<String>,
    /// The digest of the columns that the person saw.
    pub shape: String,
}

#[derive(Deserialize)]
pub struct Granted {
    /// For each table whether the assistant holds it, or why not.
    pub results: Vec<Value>,
    #[serde(rename = "tookBack")]
    pub took_back: bool,
}

/// Lets the assistant change these tables, and no others.
pub fn grant(tables: &[Grant]) -> Result<Granted> {
    let list = serde_json::to_string(tables).map_err(|error| Refusal::new("EINVAL", error.to_string()))?;
    json(&mut Reach::Workspace.session("board", CALL)?, &format!("board.apply_assistant_grants({}::jsonb)", literal(&list)))
}

/// What a table is, for the question whether the assistant may change it.
pub fn table(called: &str) -> Result<Value> {
    json(&mut Reach::Workspace.session("board", CALL)?, &format!("board.assistant_table({})", literal(called)))
}
