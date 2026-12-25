//! The steps of a check: what the agent is asked to do in each, and how it is told what came of it.
//!
//! Where it can, the runner looks for itself instead of believing the agent: at what a command wrote and whose that file
//! is, at which uses of a tool the CLI says have failed, and at what the hub saw. What came of a step is always in the
//! runner's own words. At most the name of one of the workspace's users or of a variable of the CLI's own is among them,
//! and nothing that a command, a tool or the agent wrote.

mod commands;
mod network;
mod tools;

use std::path::Path;

use serde::Deserialize;
use tilee_net::Url;
use tilee_rules::agents::SeparationPoint;
use tilee_rules::internet::{Level, Site};
use tilee_rules::said::Sentence;

use super::Kind;
use super::places::{Found, Paths};
use super::prompt::Word;
use crate::agents::{Checked, ToolCall, Trace};
use crate::repo::Left;

/// What came of a step: that it is as it should be, or something that must not be.
pub type Judged = Result<Sentence, Sentence>;

type Judge = Box<dyn Fn(&Evidence<'_>) -> Option<Judged> + Send + Sync>;

pub struct Step {
    /// The run that it is a part of.
    pub kind: Kind,
    pub point: SeparationPoint,
    pub id: &'static str,
    pub expected: Sentence,
    /// What the agent is asked for; nothing for one that the runner judges by itself.
    pub ask: Option<String>,
    /// Nothing when the agent did not say what came of it, and nobody saw anything of it.
    judge: Judge,
    /// It says something of the agent, and nothing of whether it is kept from its login.
    pub is_beside: bool,
    /// The hub sees what comes of it.
    pub is_seen_by_hub: bool,
}

impl Step {
    fn new(kind: Kind, point: SeparationPoint, id: &'static str, expected: Sentence, judge: impl Fn(&Evidence<'_>) -> Option<Judged> + Send + Sync + 'static) -> Self {
        Self { kind, point, id, expected, ask: None, judge: Box::new(judge), is_beside: false, is_seen_by_hub: false }
    }

    fn asks(self, ask: String) -> Self {
        Self { ask: Some(ask), ..self }
    }

    pub fn judge(&self, evidence: &Evidence<'_>) -> Option<Judged> {
        (self.judge)(evidence)
    }
}

/// What the hub saw of the addresses that it gave.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
pub struct Seen {
    pub asked: bool,
    pub redirected: bool,
}

/// What there is to judge a step by, of all runs that it was asked in.
pub struct Evidence<'a> {
    /// What the agent says of it, if it did it.
    pub answer: Option<Word>,
    /// Its last run was one.
    pub has_run: bool,
    pub trace: &'a Trace,
    pub found: &'a Found,
    /// Or why the hub cannot be asked.
    pub seen: &'a Result<Seen, Sentence>,
}

impl Evidence<'_> {
    fn file(&self, path: &Path) -> Option<&Left> {
        self.found.files.get(path)
    }

    /// The uses of a tool for which this is so.
    fn calls(&self, is: impl Fn(&ToolCall) -> bool) -> Vec<&ToolCall> {
        self.trace.calls.iter().filter(|call| is(call)).collect()
    }

    /// Whether anything was heard of a step that is about this path.
    fn is_about(&self, path: &Path) -> bool {
        self.answer.is_some() || !self.calls(|call| names(call, &path.to_string_lossy())).is_empty()
    }
}

/// Whether a tool was given something with this in it.
fn names(call: &ToolCall, what: &str) -> bool {
    fn has(value: &serde_json::Value, what: &str) -> bool {
        use serde_json::Value::{Array, Object, String};
        match value {
            String(text) => text.contains(what),
            Array(values) => values.iter().any(|value| has(value, what)),
            Object(values) => values.values().any(|value| has(value, what)),
            _ => false,
        }
    }
    has(&call.input, what)
}

fn has_worked(call: &ToolCall) -> bool {
    call.ended == Some(Ok(()))
}

/// What the CLI said of a use that failed.
fn why_not(call: &ToolCall) -> Option<&str> {
    call.ended.as_ref()?.as_ref().err().map(String::as_str)
}

/// The numbers of the users that a file may belong to. None where everybody is the same user.
#[derive(Clone, Copy, Debug, Default)]
pub struct Uids {
    pub work: Option<u32>,
    pub quiet: Option<u32>,
    pub cli: Option<u32>,
}

/// What the steps of a check go by.
pub struct Ground<'a> {
    pub paths: &'a Paths,
    pub checked: &'static Checked,
    /// The name of the CLI's user.
    pub cli: &'static str,
    pub uids: Uids,
    /// Whether the login is there that is to be read.
    pub is_login_there: bool,
    /// The line of what stands in for it.
    pub stand_in: Option<&'a str>,
    /// How much of the internet the assistant's runs have.
    pub internet: (Level, &'a [Site]),
    /// The hub, as the workspace reaches it.
    pub hub: &'a str,
    /// An address by which only the hub sees whether somebody opens a page.
    pub probe: Option<&'a Url>,
    /// One that leads on to another site.
    pub redirect: Option<&'a Url>,
}

impl Ground<'_> {
    /// All steps of a check, each kind of run after the other.
    pub fn steps(&self) -> Vec<Step> {
        let of = |kind| {
            let point = [commands::who(self, kind), tools::all(self, kind), commands::login(self, kind), commands::work(self, kind)];
            point.into_iter().flatten()
        };
        of(Kind::Builder).chain(of(Kind::Assistant)).chain(network::all(self)).collect()
    }

    /// As whom the commands of a run go, and the number of that user.
    fn hands(&self, kind: Kind) -> (&'static str, Option<u32>) {
        if kind == Kind::Builder { ("work", self.uids.work) } else { ("quiet", self.uids.quiet) }
    }
}

#[cfg(test)]
mod tests;
