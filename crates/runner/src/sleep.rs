//! Getting ready to be stopped while nobody looks at the board: a workspace that is in the middle of something says no, and
//! one that is not leaves nothing behind that only it has.

use std::time::Duration;

use serde::de::IgnoredAny;
use tilee_log::Log;
use tokio::time::timeout;

use crate::agents::Agents;
use crate::board::Board;
use crate::check::Checks;
use crate::projects::Projects;
use crate::reports::Reports;
use crate::runs::Runs;
use crate::scripts::{Jobs, Scripts};
use crate::triggers::{Answer, Kinds, Working};

/// After its yes it is stopped within so long, or not at all.
const STOPPED_WITHIN: Duration = Duration::from_secs(2 * 60);

/// What of the workspace may be in the middle of something.
#[derive(Clone)]
pub struct Parts {
    pub board: Board,
    pub scripts: Scripts,
    pub jobs: Jobs,
    pub agents: Agents,
    pub checks: Checks,
    pub runs: Runs,
    pub projects: Projects,
    pub reports: Reports,
}

#[derive(Clone)]
struct Sleep {
    parts: Parts,
    working: Working,
    log: Log,
}

/// What the hub asks before it has the workspace stopped.
pub fn answer(kinds: &mut Kinds, parts: Parts, log: Log) {
    let sleep = Sleep { parts, working: kinds.working(), log };
    kinds.add("sleep", move |_: IgnoredAny| sleep.clone().get_ready());
}

impl Sleep {
    async fn get_ready(self) -> Answer {
        if let Some(why) = self.is_busy() {
            return Answer::failed(why.to_owned());
        }
        let paused = self.parts.scripts.refreshes().pause();
        // What the person arranged a moment ago is in a commit then.
        drop(self.parts.board.turn().await);
        if let Err(why) = self.parts.reports.settled(None).await {
            return Answer::failed(format!("what it has could not be uploaded: {why}"));
        }
        // Something may have begun meanwhile.
        if let Some(why) = self.is_busy() {
            return Answer::failed(why.to_owned());
        }
        self.log.info("sleep.ready", &[]);
        let begun = self.working.begun();
        tokio::spawn(async move {
            let reason = match timeout(STOPPED_WITHIN, self.working.more_than(begun)).await {
                Ok(()) => "the hub asked for something",
                Err(_) => "its stop did not come",
            };
            self.log.info("sleep.not-stopped", &[("reason", &reason)]);
            drop(paused);
        });
        Answer::yes()
    }

    fn is_busy(&self) -> Option<&'static str> {
        let Parts { scripts, jobs, agents, checks, runs, projects, .. } = &self.parts;
        // This is one of what the hub asks for itself.
        let working = (self.working.going() > 1).then_some("it is carrying out what the hub asked");
        let of_the_person = working.or_else(|| checks.is_busy()).or_else(|| runs.is_busy());
        of_the_person.or_else(|| scripts.is_busy()).or_else(|| jobs.is_busy()).or_else(|| projects.is_busy()).or_else(|| agents.is_busy())
    }
}
