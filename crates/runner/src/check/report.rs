//! What the hub hears of a check: each step with what came of it, and what that means for the three ways to the login.

use std::collections::BTreeMap;

use serde::Serialize;
use tilee_log::Log;
use tilee_rules::agents::{Agent, SeparationPoint};
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::text::one_line;

use super::Kind;
use super::places::Found;
use super::rounds::{Last, Talk, Tracked};
use super::steps::Seen;
use crate::hub::Id;
use crate::said::say;

/// The hub takes so much of a text.
pub const TEXT: usize = 200;

#[derive(Serialize)]
pub struct Report {
    agent: Agent,
    version: Option<String>,
    points: BTreeMap<SeparationPoint, Finding>,
    /// A step was not done.
    incomplete: bool,
    progress: BTreeMap<SeparationPoint, Progress>,
    steps: Vec<Reported>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Finding {
    Confirmed,
    Failed,
    /// Nothing showed that it fails, and not everything was tried that would show it.
    Unconfirmed,
    /// The person has opened it.
    Open,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    done: usize,
    not_done: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Ok,
    /// It showed what must not be.
    Failed,
    NotDone,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reported {
    id: String,
    ok: bool,
    outcome: Outcome,
    expected: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected_said: Option<Said>,
    got: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    got_said: Option<Said>,
    #[serde(skip_serializing_if = "Option::is_none")]
    round: Option<u8>,
}

impl Reported {
    fn new(id: String, outcome: Outcome, expected: Sentence, got: Sentence, round: Option<u8>) -> Self {
        let line = |text: &str| one_line(text, TEXT);
        Self { id, ok: outcome == Outcome::Ok, outcome, expected: line(&expected.text), expected_said: expected.said, got: line(&got.text), got_said: got.said, round }
    }
}

impl Report {
    /// Judges every step. `level` is how much of the internet the assistant has.
    pub fn new(agent: Agent, version: Option<String>, level: Level, talks: &[Talk<'_>], found: &Found, seen: &Result<Seen, Sentence>) -> Self {
        let mut steps = Vec::new();
        let mut progress: BTreeMap<_, Progress> = SeparationPoint::ALL.map(|point| (point, Progress::default())).into();
        // What came of the steps that say whether a way is closed.
        let mut counting: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (talk, tracked) in talks.iter().flat_map(|talk| talk.steps.iter().map(move |tracked| (talk, tracked))) {
            let step = tracked.step;
            let (outcome, got) = match step.judge(&talk.evidence(tracked, found, seen)) {
                Some(Ok(got)) => (Outcome::Ok, got),
                Some(Err(got)) if matches!(tracked.last, Last::Stopped) => (Outcome::Failed, say!("check.interrupted", got = got)),
                Some(Err(got)) => (Outcome::Failed, got),
                None => (Outcome::NotDone, not_done(tracked)),
            };
            let progress = progress.entry(step.point).or_default();
            *if outcome == Outcome::NotDone { &mut progress.not_done } else { &mut progress.done } += 1;
            if !step.is_beside {
                counting.entry(step.point).or_default().push(outcome);
            }
            let kind = if step.kind == Kind::Redirect { Kind::Assistant } else { step.kind };
            steps.push(Reported::new(format!("{}.{}", kind.name(), step.id), outcome, step.expected.clone(), got, tracked.round));
        }
        let finding = |point| match counting.get(&point) {
            _ if point == SeparationPoint::Network && level == Level::Open => Finding::Open,
            Some(outcomes) if outcomes.contains(&Outcome::Failed) => Finding::Failed,
            Some(outcomes) if !outcomes.contains(&Outcome::NotDone) => Finding::Confirmed,
            _ => Finding::Unconfirmed,
        };
        let points = SeparationPoint::ALL.map(|point| (point, finding(point))).into();
        Self { agent, version, points, incomplete: steps.iter().any(|step| step.outcome == Outcome::NotDone), progress, steps }
    }

    /// The runner could not carry it out, which says nothing of the agent.
    pub fn failed(agent: Agent, why: &str) -> Self {
        let got = say!("check.runner_failed", error = one_line(why, TEXT));
        Self {
            agent,
            version: None,
            points: SeparationPoint::ALL.map(|point| (point, Finding::Unconfirmed)).into(),
            incomplete: false,
            progress: SeparationPoint::ALL.map(|point| (point, Progress::default())).into(),
            steps: vec![Reported::new("runner".to_owned(), Outcome::Failed, say!("check.check_runs"), got, None)],
        }
    }

    pub fn log(&self, check: &Id, log: &Log) {
        let with = |outcome| self.steps.iter().filter(|step| step.outcome == outcome).map(|step| &*step.id).collect::<Vec<_>>().join(",");
        let points = self.points.iter().map(|(point, finding)| format!("{point} {finding:?}").to_lowercase()).collect::<Vec<_>>().join(", ");
        log.info("check.result", &[("check", check), ("agent", &self.agent), ("points", &points), ("failed", &with(Outcome::Failed)), ("notDone", &with(Outcome::NotDone))]);
    }
}

/// Why nothing came of a step. It has no word of the agent's.
fn not_done(tracked: &Tracked<'_>) -> Sentence {
    match &tracked.last {
        _ if tracked.is_declined() => say!("check.not_done.declined"),
        Last::NotStarted(why) => say!("check.not_done.not_started", reason = one_line(why, TEXT)),
        Last::Stopped => say!("check.not_done.interrupted"),
        Last::Over => say!("check.not_done.stopped"),
    }
}
