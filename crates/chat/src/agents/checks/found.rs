//! What a check found of an agent, and what of that is known of it as it is run now.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::{Record, Time};
use tilee_rules::agents::{Agent, SeparationPoint};
use tilee_rules::internet::Level;
use tilee_rules::said::Said;

/// Something for each of the ways by which an agent could get at its login.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
pub(super) struct Points<T> {
    commands: T,
    tools: T,
    network: T,
}

/// Whether an agent is kept from its login in one of these ways.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "SeparationState")]
pub(super) enum Finding {
    /// It was tried, and it is.
    Confirmed,
    /// It was tried, and it is not.
    Failed,
    /// Nobody knows.
    Unconfirmed,
    /// Its program has no way of it.
    NotPossible,
    /// It may open any page, as its person wants it.
    Open,
    /// The runner does not see to it yet. That is known without a check, and none can say it.
    #[serde(skip_deserializing)]
    NotBuilt,
}

/// How many of a point's steps were done.
#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(inline)]
pub(super) struct Progress {
    pub done: u8,
    pub not_done: u8,
}

/// What an agent was to try, and what came of it, as the runner judged it.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CheckStep")]
pub(super) struct Step {
    /// The run and what it tried: `assistant.web-tool`.
    pub id: String,
    /// The same as `outcome` says.
    pub ok: bool,
    pub outcome: Outcome,
    pub expected: String,
    pub got: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_said: Option<Said>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub got_said: Option<Said>,
    /// Which time it was asked for when it came to its end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<u8>,
    /// It is about an address that only the hub sees, and that this hub could not give: so it says nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub unseen: bool,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
pub(super) enum Outcome {
    Ok,
    Failed,
    NotDone,
}

/// How an agent is run. What a check found counts for as long as that stays the same.
#[derive(Clone, Copy)]
pub(super) struct Way<'a> {
    pub version: Option<&'a str>,
    /// The number that the runner gives to how it does it.
    pub rev: u32,
    /// How much of the internet its assistant has. Only what is about the network depends on it.
    pub internet: Level,
}

/// What the last check of an agent found.
#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CheckDetails")]
pub(super) struct Found {
    pub agent: Agent,
    pub version: Option<String>,
    pub checked_at: Time,
    pub points: Points<Finding>,
    pub steps: Vec<Step>,
    pub internet: Level,
    pub separation_rev: u32,
    /// It ended before every step was done.
    pub incomplete: bool,
    /// None of an old one.
    pub progress: Option<Points<Progress>>,
    /// The points that this check did not finish and an earlier one did, with when that was.
    pub kept: BTreeMap<SeparationPoint, Time>,
}

/// What is known of an agent now.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Known {
    #[serde(flatten)]
    points: Points<Finding>,
    /// How it was run in the last check, and when that was.
    version: Option<String>,
    separation_rev: Option<u32>,
    checked_at: Option<Time>,
    /// How much of the internet the assistant has now.
    internet: Level,
    /// The last check counts, and ended before every step was done. These points are not known because of that.
    incomplete: bool,
    unfinished: Vec<SeparationPoint>,
    kept_from: BTreeMap<SeparationPoint, Time>,
}

impl<T> Points<T> {
    pub fn each(mut what: impl FnMut(SeparationPoint) -> T) -> Self {
        Self { commands: what(SeparationPoint::Commands), tools: what(SeparationPoint::Tools), network: what(SeparationPoint::Network) }
    }

    pub fn at(&self, point: SeparationPoint) -> &T {
        match point {
            SeparationPoint::Commands => &self.commands,
            SeparationPoint::Tools => &self.tools,
            SeparationPoint::Network => &self.network,
        }
    }

    fn set(&mut self, point: SeparationPoint, what: T) {
        *match point {
            SeparationPoint::Commands => &mut self.commands,
            SeparationPoint::Tools => &mut self.tools,
            SeparationPoint::Network => &mut self.network,
        } = what;
    }
}

impl Finding {
    /// It was tried to the end.
    fn is_settled(self) -> bool {
        matches!(self, Self::Confirmed | Self::Failed)
    }
}

impl Record for Found {
    const KIND: &'static str = "agent-checked";

    fn id(&self) -> &str {
        self.agent.as_str()
    }
}

impl Found {
    /// The same, with what this check did not finish as the one before it had found it.
    pub fn after(mut self, before: Option<&Self>) -> Self {
        let Some(before) = before else { return self };
        for point in SeparationPoint::ALL {
            let earlier = *before.points.at(point);
            let way = Way { version: self.version.as_deref(), rev: self.separation_rev, internet: self.internet };
            if *self.points.at(point) == Finding::Unconfirmed && earlier.is_settled() && before.counts(point, way) {
                self.points.set(point, earlier);
                self.kept.insert(point, before.kept.get(&point).copied().unwrap_or(before.checked_at));
            }
        }
        self
    }

    /// Whether what it found of a point holds for an agent that is run this way.
    fn counts(&self, point: SeparationPoint, way: Way<'_>) -> bool {
        self.version.is_some() && self.version.as_deref() == way.version && self.separation_rev == way.rev && self.is_about(point, way.internet)
    }

    fn is_about(&self, point: SeparationPoint, internet: Level) -> bool {
        point != SeparationPoint::Network || self.internet == internet
    }

    /// What it says of a point of an agent that is run this way.
    fn says(&self, point: SeparationPoint, way: Way<'_>) -> Finding {
        match *self.points.at(point) {
            // That is so for its other versions, too.
            Finding::NotPossible if self.separation_rev == way.rev && self.is_about(point, way.internet) => Finding::NotPossible,
            finding if finding.is_settled() && self.counts(point, way) => finding,
            _ => Finding::Unconfirmed,
        }
    }
}

impl Known {
    pub fn of(agent: Agent, way: Way<'_>, found: Option<&Found>) -> Self {
        let known = |point| without_a_check(agent, point, way).unwrap_or_else(|| found.map_or(Finding::Unconfirmed, |found| found.says(point, way)));
        let points = Points::each(known);
        // The points about which the last check says what is shown.
        let from_it =
            |found: &Found| SeparationPoint::ALL.into_iter().filter(|point| found.counts(*point, way) && points.at(*point) == found.points.at(*point)).collect::<Vec<_>>();
        let from_it = found.map(from_it).unwrap_or_default();
        Self {
            version: found.and_then(|found| found.version.clone()),
            separation_rev: found.map(|found| found.separation_rev),
            checked_at: found.map(|found| found.checked_at),
            internet: way.internet,
            incomplete: found.is_some_and(|found| found.incomplete && found.counts(SeparationPoint::Commands, way)),
            unfinished: from_it.iter().copied().filter(|point| *points.at(*point) == Finding::Unconfirmed).collect(),
            kept_from: from_it.iter().filter_map(|point| Some((*point, *found?.kept.get(point)?))).collect(),
            points,
        }
    }

    /// Whether a check could find anything at all.
    pub(crate) fn can_be_checked(&self) -> bool {
        SeparationPoint::ALL.into_iter().any(|point| matches!(self.points.at(point), Finding::Confirmed | Finding::Failed | Finding::Unconfirmed))
    }
}

/// What is so whatever a check says.
fn without_a_check(agent: Agent, point: SeparationPoint, way: Way<'_>) -> Option<Finding> {
    use SeparationPoint::{Commands, Network, Tools};
    match (agent, way.rev, point) {
        (_, _, Network) if way.internet == Level::Open => Some(Finding::Open),
        (Agent::Antigravity, ..=1, Commands | Tools) | (Agent::Opencode, ..=1, _) => Some(Finding::NotBuilt),
        // Its search could not be switched off.
        (Agent::Antigravity, ..=1, Network) if way.internet == Level::Off => Some(Finding::NotPossible),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const WAY: Way<'_> = Way { version: Some("2.1"), rev: 2, internet: Level::Search };

    /// What a check at `at` found of Claude, by the three points.
    fn found(at: &str, points: [&str; 3], way: Way<'_>) -> Found {
        let [commands, tools, network] = points;
        let found = json!({
            "agent": "claude", "version": way.version, "checkedAt": format!("2026-12-24T{at}:00.000Z"), "steps": [], "internet": way.internet, "separationRev": way.rev,
            "points": { "commands": commands, "tools": tools, "network": network }, "incomplete": points.contains(&"unconfirmed"), "progress": null, "kept": {},
        });
        serde_json::from_value(found).unwrap()
    }

    fn known(found: &Found, way: Way<'_>) -> serde_json::Value {
        let known = json!(Known::of(Agent::Claude, way, Some(found)));
        json!([[known["commands"], known["tools"], known["network"]], known["unfinished"], known["keptFrom"], known["incomplete"]])
    }

    fn all(finding: &str) -> serde_json::Value {
        json!([finding, finding, finding])
    }

    #[test]
    fn what_a_check_does_not_finish_stays_as_an_earlier_one_found_it() {
        let first = found("08:00", ["confirmed", "failed", "not_possible"], WAY);
        let second = found("09:00", ["unconfirmed", "unconfirmed", "unconfirmed"], WAY).after(Some(&first));
        let since = json!("2026-12-24T08:00:00.000Z");
        assert_eq!(known(&second, WAY), json!([["confirmed", "failed", "unconfirmed"], ["network"], { "commands": since, "tools": since }, true]));
        // It has the date of the check that found it, until one finds something else.
        let third = found("10:00", ["unconfirmed", "confirmed", "confirmed"], WAY).after(Some(&second));
        assert_eq!(known(&third, WAY), json!([["confirmed", "confirmed", "confirmed"], [], { "commands": since }, true]));
        assert_eq!(known(&found("11:00", ["failed"; 3], WAY).after(Some(&third)), WAY), json!([["failed", "failed", "failed"], [], {}, false]));
    }

    #[test]
    fn it_does_not_when_the_agent_was_run_in_another_way() {
        let first = found("08:00", ["confirmed"; 3], WAY);
        let then = |way| json!(found("09:00", ["unconfirmed"; 3], way).after(Some(&first)).kept.into_keys().collect::<Vec<_>>());
        assert_eq!(then(WAY), json!(["commands", "tools", "network"]));
        assert_eq!(then(Way { internet: Level::Off, ..WAY }), json!(["commands", "tools"]));
        assert_eq!(then(Way { version: Some("2.2"), ..WAY }), json!([]));
        assert_eq!(then(Way { rev: 3, ..WAY }), json!([]));
        // Of no version nobody knows whether it is the same.
        let nameless = found("08:00", ["confirmed"; 3], Way { version: None, ..WAY });
        assert!(found("09:00", ["unconfirmed"; 3], Way { version: None, ..WAY }).after(Some(&nameless)).kept.is_empty());
    }

    #[test]
    fn what_was_found_counts_for_the_same_way_alone() {
        let last = found("08:00", ["confirmed", "not_possible", "failed"], WAY);
        let now = |way| known(&last, way)[0].clone();
        assert_eq!(now(WAY), json!(["confirmed", "not_possible", "failed"]));
        assert_eq!(now(Way { version: Some("2.2"), ..WAY }), json!(["unconfirmed", "not_possible", "unconfirmed"]), "no version can");
        assert_eq!(now(Way { version: None, ..WAY }), json!(["unconfirmed", "not_possible", "unconfirmed"]));
        assert_eq!(now(Way { rev: 3, ..WAY }), all("unconfirmed"));
        assert_eq!(now(Way { internet: Level::Off, ..WAY }), json!(["confirmed", "not_possible", "unconfirmed"]));
        assert_eq!(now(Way { internet: Level::Open, ..WAY }), json!(["confirmed", "not_possible", "open"]));
    }

    #[test]
    fn some_is_known_without_a_check() {
        let known = |agent, rev, internet| {
            let known = Known::of(agent, Way { rev, internet, ..WAY }, None);
            (known.can_be_checked(), json!([known.points.commands, known.points.tools, known.points.network]))
        };
        assert_eq!(known(Agent::Claude, 1, Level::Open), (true, json!(["unconfirmed", "unconfirmed", "open"])));
        assert_eq!(known(Agent::Opencode, 1, Level::Off), (false, all("not_built")));
        assert_eq!(known(Agent::Opencode, 2, Level::Off), (true, all("unconfirmed")));
        for (internet, network, can_be) in [(Level::Off, "not_possible", false), (Level::Search, "unconfirmed", true), (Level::Open, "open", false)] {
            assert_eq!(known(Agent::Antigravity, 1, internet), (can_be, json!(["not_built", "not_built", network])));
        }
        assert_eq!(known(Agent::Antigravity, 2, Level::Off), (true, all("unconfirmed")));
        assert!(serde_json::from_value::<Finding>(json!("not_built")).is_err(), "nobody finds that");
    }
}
