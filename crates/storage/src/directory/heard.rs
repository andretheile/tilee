//! What was asked of the file, statement by statement. No hub has this: it is for the tests from outside, which hold every
//! statement to it that none reads a table whole that grows with the accounts (`e2e/api/operator/plans.test.ts`).

use std::collections::{BTreeMap, BTreeSet};
use std::mem;
use std::sync::{Mutex, PoisonError};

use rusqlite::Connection;
use rusqlite::trace::{TraceEvent, TraceEventCodes};

use super::Everyone;
use crate::error::Result;

static HEARD: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(super) fn listen(mut db: Connection) -> rusqlite::Result<Connection> {
    let hears = |event: TraceEvent<'_>| {
        if let TraceEvent::Stmt(statement, _) = event {
            HEARD.lock().unwrap_or_else(PoisonError::into_inner).insert(statement.sql().into_owned());
        }
    };
    db.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(hears))?;
    Ok(db)
}

impl Everyone<'_> {
    /// Each statement that this program asked of any `hub.sqlite` since the last time, with the steps in which SQLite
    /// answers it.
    pub fn plans(&self) -> Result<BTreeMap<String, Vec<String>>> {
        let heard = mem::take(&mut *HEARD.lock().unwrap_or_else(PoisonError::into_inner));
        let mut plans = BTreeMap::new();
        for sql in heard {
            // One that opens the file, makes a table or explains another has no plan.
            let Ok(mut statement) = self.db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")) else { continue };
            let steps = statement.raw_query().mapped(|row| row.get("detail")).collect::<rusqlite::Result<_>>()?;
            plans.insert(sql, steps);
        }
        Ok(plans)
    }
}
