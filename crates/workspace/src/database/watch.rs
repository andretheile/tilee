//! What a session of the workspace's may take, held from outside: whatever limits a session has, it can lift
//! itself.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::client::{Session, literal};
use super::server::Reach;
use super::{contents, say};
use crate::refusal::{Refusal, Result};

/// The seconds that a statement of each login role may take, and a transaction in which nothing happens.
const LIMITS: [(&str, u32); 13] = [
    ("work", 600),
    ("script", 600),
    ("job", 600),
    ("quiet", 30),
    ("runner", 30),
    ("project1", 600),
    ("project2", 600),
    ("project3", 600),
    ("project4", 600),
    ("projcmd1", 30),
    ("projcmd2", 30),
    ("projcmd3", 30),
    ("projcmd4", 30),
];
/// How long a statement may take to end once it is cancelled.
const GRACE: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Watch {
    session: Option<Session>,
    /// The sessions whose statement was cancelled, and when.
    cancelled: HashMap<String, Instant>,
}

/// How many sessions of a user were there, and how many still are.
#[derive(Default, Serialize, Deserialize)]
pub struct Sessions {
    pub ended: u32,
    pub left: u32,
}

/// The sessions that are over their limit, and by what: a statement, a transaction in which nothing happens, or
/// one of the assistant's that has held more than what it reads, which keeps scripts and viewers waiting.
fn overdue() -> String {
    let mut limits = String::new();
    for (role, seconds) in LIMITS {
        let _ = write!(limits, "{}({}, {seconds})", if limits.is_empty() { "" } else { ", " }, literal(role));
    }
    format!(
        "select distinct on (a.pid) a.pid, a.usename, w.what, extract(epoch from now() - w.since)::int4, l.seconds \
         from pg_catalog.pg_stat_activity a join (values {limits}) l (role, seconds) on l.role = a.usename \
         cross join lateral (values \
           ('seconds', case when a.state in ('active', 'fastpath function call') then a.query_start end), \
           ('idle', case when a.state like 'idle in transaction%' then a.state_change end), \
           ('holding', case when a.usename = 'quiet' and exists (select from pg_catalog.pg_locks k \
             where k.pid = a.pid and k.granted and k.locktype <> 'virtualxid' and k.mode <> 'AccessShareLock') then a.xact_start end) \
         ) w (what, since) \
         where a.backend_type = 'client backend' and a.pid <> pg_backend_pid() and w.since < now() - make_interval(secs => l.seconds + 1) \
         order by a.pid, w.what = 'seconds'"
    )
}

impl Watch {
    /// Cancels what takes too long, and ends the sessions that go on. To be called about once a second.
    pub fn look(&mut self) {
        if let Err(refusal) = self.with_session(end_overdue) {
            say("watchdog-failed", &[("error", &refusal)]);
        }
    }

    /// Ends every session of a role, and puts right what one of them changed for the next.
    pub fn end_sessions(&mut self, role: &str) -> Result<Sessions> {
        if !LIMITS.iter().any(|(known, _)| *known == role) {
            return Err(Refusal::new("EINVAL", format!("{role} is not a role of the workspace")));
        }
        let done = self.with_session(|session, _| end_sessions(session, role))?;
        if let Some(slot) = ["project", "projcmd"].iter().find_map(|kind| role.strip_prefix(kind)?.parse().ok()) {
            contents::put_slot_right(slot)?;
        }
        if done.ended > 0 {
            say("sessions-ended", &[("user", &role), ("sessions", &done.ended), ("left", &done.left)]);
        }
        Ok(done)
    }

    /// Lets go of the server, which is stopped next.
    pub fn forget(&mut self) {
        *self = Self::default();
    }

    /// Something for its session, which is a new one after an error.
    fn with_session<T>(&mut self, does: impl FnOnce(&mut Session, &mut HashMap<String, Instant>) -> Result<T>) -> Result<T> {
        let mut session = match self.session.take() {
            Some(session) => session,
            None => Reach::Workspace.session("postgres", Duration::from_secs(5))?,
        };
        let done = does(&mut session, &mut self.cancelled)?;
        self.session = Some(session);
        Ok(done)
    }
}

fn end_overdue(session: &mut Session, cancelled: &mut HashMap<String, Instant>) -> Result<()> {
    let rows: Vec<Vec<String>> = session.query(&overdue())?.into_iter().map(|row| row.into_iter().map(Option::unwrap_or_default).collect()).collect();
    cancelled.retain(|pid, _| rows.iter().any(|row| row.first() == Some(pid)));
    for row in rows {
        let [pid, user, what, seconds, limit] = row.as_slice() else { continue };
        let event = match cancelled.get(pid) {
            None if what == "seconds" => {
                session.query(&format!("select pg_cancel_backend({pid})"))?;
                cancelled.insert(pid.clone(), Instant::now());
                "watchdog-cancelled"
            }
            Some(at) if what == "seconds" && at.elapsed() <= GRACE => continue,
            _ => {
                session.query(&format!("select pg_terminate_backend({pid})"))?;
                "watchdog-ended"
            }
        };
        say(event, &[("pid", pid), ("user", user), (what, seconds), ("limit", limit)]);
    }
    Ok(())
}

fn end_sessions(session: &mut Session, role: &str) -> Result<Sessions> {
    let theirs = format!("from pg_catalog.pg_stat_activity where usename = {} and backend_type = 'client backend'", literal(role));
    let count = |session: &mut Session, what: &str| Ok::<_, Refusal>(session.value(&format!("select {what} {theirs}"))?.parse().unwrap_or(u32::MAX));
    let ended = count(session, "count(pg_terminate_backend(pid))")?;
    let until = Instant::now() + Duration::from_secs(5);
    let mut left = ended;
    while left > 0 && Instant::now() < until {
        left = count(session, "count(*)")?;
        if left > 0 {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    contents::put_roles_right(session)?;
    Ok(Sessions { ended, left })
}
