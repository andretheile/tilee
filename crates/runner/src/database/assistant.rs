//! The tables that the assistant may write.
//!
//! Only the person allows one, at the page, and the hub keeps it: it sends the whole list whenever the workspace connects
//! and whenever it is another one. The database gives the rights, to a table that is still the one that the person saw, and
//! starts without any. So the list is applied again whenever something may have changed what holds: the database is ready,
//! somebody ended who may have made a table anew, or the workspace takes more room than it may, where the assistant writes
//! nothing. The hub hears what holds each time.

use std::convert::Infallible;
use std::sync::{Arc, Mutex, PoisonError};

use serde::Deserialize;
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::db_answer::KIND_MAX;
use tilee_rules::text::first_units;
use tilee_workspace::database::{Ask, Grant, State};
use tokio::sync::watch;

use super::{CALL, Database, Now, failed};
use crate::allowance::{Allowance, Usage};
use crate::reports::{Kind, Report, Reports, Whole};
use crate::triggers::{Answer, Kinds};

/// Of why a table is not open, so much is told.
const DETAIL: usize = 300;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Tables(Arc<Inner>);

struct Inner {
    database: Database,
    allowance: Allowance,
    /// Nothing before the hub has said it.
    allowed: watch::Sender<Option<Allowed>>,
    /// What held the last time, as the hub reads it.
    holds: Mutex<Option<Value>>,
    reports: Reports,
    log: Log,
}

/// What the person allowed.
#[derive(Clone, Deserialize)]
struct Allowed {
    version: u64,
    grants: Vec<Grant>,
}

impl Tables {
    pub fn new(database: Database, allowance: Allowance, reports: Reports, log: Log) -> Self {
        Self(Arc::new(Inner { database, allowance, allowed: watch::Sender::new(None), holds: Mutex::default(), reports, log }))
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Asked {
            table: String,
        }
        let this = self.clone();
        // What holds is said each time that it is applied.
        kinds.add_answering("db-assistant-grants", move |_, allowed: Allowed| {
            this.0.allowed.send_if_modified(|now| {
                // One that was sent before the one that is here says nothing any more.
                let is_newer = now.as_ref().is_none_or(|now| now.version <= allowed.version);
                if is_newer {
                    *now = Some(allowed);
                }
                is_newer
            });
            std::future::ready(Answer::yes())
        });
        let this = self.clone();
        kinds.add_answering("db-assistant-table", move |id, Asked { table }| {
            let this = this.clone();
            async move {
                let Now { state, message, .. } = this.0.database.now();
                let said = match state {
                    State::Ready => {
                        let facts = this.0.database.ask(Ask::Table(table), CALL).await;
                        facts.map(|facts| json!({ "table": as_told(facts) })).map_err(|refusal| failed("failed", refusal.message))
                    }
                    State::Starting => Err(failed("database_starting", message)),
                    _ => Err(failed("no_database", message)),
                };
                this.0.database.tell("/api/workspace/assistant-answers", id, said).await
            }
        });
    }

    /// Has the database hold what the person allowed, for as long as this is held.
    pub async fn keep(self) -> Infallible {
        let Inner { database, allowance, allowed, .. } = &*self.0;
        let (mut now, mut usage, mut allowed) = (database.changes(), allowance.changes(), allowed.subscribe());
        let says_over = |usage: &Option<Usage>| usage.as_ref().is_some_and(|usage| usage.over);
        loop {
            let (state, is_over) = (now.borrow_and_update().state, says_over(&usage.borrow_and_update()));
            let list = allowed.borrow_and_update().clone();
            if let Some(list) = list {
                self.apply(list, state, is_over).await;
            }
            tokio::select! {
                _ = allowed.changed() => {}
                _ = now.changed() => {}
                _ = usage.wait_for(|usage| says_over(usage) != is_over) => {}
            }
        }
    }

    async fn apply(&self, Allowed { version, grants }: Allowed, state: State, is_over: bool) {
        let Inner { database, holds, reports, log, .. } = &*self.0;
        let none = |reason: &str, detail: Option<&str>| -> Vec<Value> {
            grants.iter().map(|grant| json!({ "table": grant.table, "oid": grant.oid, "held": false, "reason": reason, "detail": detail })).collect()
        };
        let results = match state {
            State::Ready => match database.ask(Ask::Grant(if is_over { Vec::new() } else { grants.clone() }), CALL).await {
                Ok(_) if is_over => none("over_allowance", None),
                Ok(results) => Vec::into_iter(results).map(as_told).collect(),
                Err(why) => none("failed", Some(first_units(&why.message, DETAIL))),
            },
            State::Starting => none("database_starting", None),
            _ => none("no_database", None),
        };
        let held = results.iter().filter(|result| result["held"] == true).count();
        log.info("assistant-tables.applied", &[("version", &version), ("tables", &results.len()), ("held", &held)]);
        *holds.lock().unwrap_or_else(PoisonError::into_inner) = Some(json!({ "version": version, "results": results }));
        reports.changed(Kind::AssistantTables);
    }

    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/assistant-grants", move || this.0.holds.lock().unwrap_or_else(PoisonError::into_inner).clone())
    }
}

/// What the database says of a table, with its long texts cut to what the hub takes.
fn as_told(mut said: Value) -> Value {
    let cut = |text: Option<&mut Value>, most: usize| {
        if let Some(Value::String(text)) = text {
            text.truncate(first_units(text, most).len());
        }
    };
    cut(said.get_mut("detail"), DETAIL);
    let facts = if said.get("now").is_some() { said.get_mut("now") } else { Some(&mut said) };
    let columns = facts.and_then(|facts| facts.get_mut("columns")?.as_array_mut());
    for column in columns.into_iter().flatten() {
        cut(column.get_mut("type"), KIND_MAX);
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_texts_are_cut_to_what_the_hub_takes() {
        let facts = json!({ "table": "plans", "columns": [{ "name": "a", "type": "x".repeat(200) }] });
        assert_eq!(as_told(facts.clone())["columns"][0]["type"], "x".repeat(KIND_MAX));
        let told = as_told(json!({ "table": "plans", "held": false, "detail": "y".repeat(999), "now": facts }));
        assert_eq!((told["detail"].as_str().unwrap().len(), told["now"]["columns"][0]["type"].as_str().unwrap().len()), (DETAIL, KIND_MAX));
        let held = json!({ "table": "plans", "oid": 7, "held": true });
        assert_eq!(as_told(held.clone()), held);
    }
}
