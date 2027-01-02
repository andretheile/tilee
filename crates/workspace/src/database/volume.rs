//! The volume with the database's files. They lie in a folder for the server's major version, so that a later one
//! can be set up beside them. A volume that never had a database stays empty, by which the scripts know it
//! (`database_presence` in `scripts/lib.sh`).

use std::ffi::OsStr;
use std::os::fd::OwnedFd;
use std::process::{Command, Stdio};
use std::time::Instant;

use rustix::fs::{FlockOperation, Mode, OFlags, flock, open};
use rustix::io::Errno;

use super::say;
use crate::folder::{Folder, mounted};
use crate::refusal::{About as _, Refusal, Result};
use crate::volumes::DATABASE;

pub const MAJOR: &str = "17";
pub const CLUSTER: &str = "/var/lib/board/db/17";
pub const PROGRAMS: &str = "/usr/lib/postgresql/17/bin";
/// How the folder of a set-up begins that is not done.
const BEGUN: &str = ".17.init-";
const LOCK: &str = ".board-db.lock";

/// Whether the volume holds a database, and one that this image's server starts. The error says what is wrong.
pub fn has_one() -> Result<bool> {
    let no = |message: String| Err(Refusal::new("EINVAL", message));
    if !mounted(DATABASE) {
        return no(format!("there is no database volume at {DATABASE}; scripts/add-workspace <handle> --recreate adds it"));
    }
    let folder = Folder::open(DATABASE).about(DATABASE)?;
    let entry = folder.entry()?;
    if entry.uid() != rustix::process::getuid().as_raw() || entry.mode() & 0o077 != 0 {
        return no(format!("{DATABASE} is not prepared for this image (it must belong to db, mode 700); scripts/add-workspace <handle> --recreate prepares it"));
    }
    let cluster = match folder.enter(MAJOR) {
        Err(Errno::NOENT) => return Ok(false),
        cluster => cluster.about(CLUSTER)?,
    };
    if cluster.names()?.is_empty() {
        return Ok(false);
    }
    let damaged = |why: &str| no(format!("{CLUSTER} {why}: it is damaged; see docs/running-a-server.md, \"When the database does not start\""));
    let version = match cluster.open_file("PG_VERSION") {
        Err(Errno::NOENT) => return damaged("holds files but no PG_VERSION"),
        Err(error) => return damaged(&format!("has a PG_VERSION that cannot be opened ({})", Refusal::from(error))),
        Ok(mut file) => file.read(64).ok().flatten().and_then(|text| String::from_utf8(text).ok()),
    };
    match version.as_deref().map(str::trim) {
        Some(MAJOR) => Ok(true),
        Some(other) => no(format!(
            "{CLUSTER} was made by PostgreSQL {}, this image has {MAJOR}; see docs/running-a-server.md, \"A major upgrade\"",
            other.chars().take(20).collect::<String>()
        )),
        None => damaged("has a PG_VERSION that cannot be read"),
    }
}

/// Makes the files of a new database. They get their name when they are whole, so that a set-up that was cut off
/// is never taken for a database.
pub fn make() -> Result<()> {
    let folder = Folder::open(DATABASE).about(DATABASE)?;
    tidy()?;
    let begun = format!("{BEGUN}{}", std::process::id());
    say("first-setup", &[("cluster", &CLUSTER)]);
    let started = Instant::now();
    let done = Command::new(format!("{PROGRAMS}/initdb"))
        .args(["-D", &format!("{DATABASE}/{begun}"), "-U", "db", "--auth-local=peer", "--auth-host=reject", "--encoding=UTF8", "--locale=C.UTF-8", "--no-instructions"])
        .stdin(Stdio::null())
        .output()
        .about("initdb")?;
    if !done.status.success() {
        let _ = folder.remove(&begun);
        let said = if done.stderr.is_empty() { done.stdout } else { done.stderr };
        let last = super::last(String::from_utf8_lossy(&said).lines());
        return Err(Refusal::new("EIO", format!("the first set-up of the database failed: {last}")));
    }
    folder.rename(begun, &folder, MAJOR)?;
    say("first-setup-done", &[("seconds", &format_args!("{:.1}", started.elapsed().as_secs_f32()))]);
    Ok(())
}

/// Removes what a set-up that was cut off has left.
pub fn tidy() -> Result<()> {
    let folder = Folder::open(DATABASE)?;
    for name in folder.names()?.iter().filter(|name| name.as_encoded_bytes().starts_with(BEGUN.as_bytes())) {
        folder.remove(name)?;
    }
    Ok(())
}

pub fn remove() -> Result<()> {
    Folder::open(DATABASE)?.remove(OsStr::new(MAJOR)).about(format_args!("removing {CLUSTER} failed"))?;
    Ok(())
}

/// One server at a time runs on the volume: the workspace's, or the one that dumps a stopped workspace's database
/// from another container, whose processes the server's own lock file knows nothing of. Held until it is dropped.
/// None when somebody else has it.
pub fn lock() -> Result<Option<OwnedFd>> {
    let path = format!("{CLUSTER}/{LOCK}");
    let taken = open(&path, OFlags::RDWR | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::from_raw_mode(0o600)).and_then(|file| {
        match flock(&file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => Ok(Some(file)),
            Err(Errno::WOULDBLOCK) => Ok(None),
            Err(error) => Err(error),
        }
    });
    taken.about("the lock of the database volume cannot be taken")
}
