//! What a runner reports of a check. An agent may have a hand in it, so it has exactly this form, and no text in it is kept
//! that could be a login.

use serde::de::Error;
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use tilee_kit::Time;
use tilee_rules::agents::{Agent, SeparationPoint};
use tilee_rules::private_text::looks_private;
use tilee_rules::said::{Said, SaidValue, Sentence};
use tilee_rules::say;
use tilee_rules::text::{first, one_line, units};

use super::Check;
use super::found::{Finding, Found, Outcome, Points, Progress, Step};
use crate::agents::report::is_private;
use crate::heard::UpTo;

const STEPS: usize = 50;
/// How long what was expected and what came may be, in code points, and a version in UTF-16 units.
const TEXT: usize = 200;
const VERSION: usize = 64;
/// How often a step is asked for.
const ROUNDS: u8 = 4;

/// All that a step may say that was not done: nothing in it is an agent's own words.
const NOT_DONE: [(&str, &str); 3] = [
    ("check.not_done.stopped", "not done: the agent stopped before this step"),
    ("check.not_done.declined", "not done: the agent declined this step"),
    ("check.not_done.interrupted", "not done: the run was stopped before this step"),
];
/// The same when its run did not start, with the reason of the runner.
const NOT_STARTED: (&str, &str) = ("check.not_done.not_started", "not done: the run did not start: ");

#[derive(Deserialize)]
#[serde(try_from = "Sent")]
pub(super) struct Reported {
    pub agent: Agent,
    version: Option<String>,
    points: Points<Finding>,
    steps: Vec<Step>,
    incomplete: bool,
    progress: Points<Progress>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sent {
    agent: Agent,
    // It has to be there, and may be null.
    #[serde(deserialize_with = "Option::deserialize")]
    version: Option<String>,
    points: Points<Finding>,
    steps: UpTo<Checked, STEPS>,
    incomplete: bool,
    progress: Points<Progress>,
}

/// A step whose form is right, without what may not be kept.
#[derive(Deserialize)]
#[serde(try_from = "SentStep")]
struct Checked(Step);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SentStep {
    id: String,
    ok: bool,
    outcome: Outcome,
    expected: String,
    got: String,
    #[serde(default, deserialize_with = "a_said")]
    expected_said: Option<Said>,
    #[serde(default, deserialize_with = "a_said")]
    got_said: Option<Said>,
    round: Option<u8>,
}

fn a_said<'de, D: Deserializer<'de>>(said: D) -> Result<Option<Said>, D::Error> {
    let said = Said::from_outside(&Value::deserialize(said)?);
    said.map(Some).ok_or_else(|| D::Error::custom(r#"must be a code with its values, { "code", "values"? }"#))
}

impl TryFrom<Sent> for Reported {
    type Error = String;

    fn try_from(Sent { agent, version, points, steps: UpTo(steps), incomplete, progress }: Sent) -> Result<Self, String> {
        if version.as_ref().is_some_and(|version| units(version) > VERSION) {
            return Err(format!("version has at most {VERSION} characters"));
        }
        if [SeparationPoint::Commands, SeparationPoint::Tools].into_iter().any(|point| *points.at(point) == Finding::Open) {
            return Err("only network can be open".to_owned());
        }
        if SeparationPoint::ALL.into_iter().map(|point| progress.at(point)).any(|steps| usize::from(steps.done.max(steps.not_done)) > STEPS) {
            return Err(format!("a point has at most {STEPS} steps"));
        }
        let steps: Vec<_> = steps.into_iter().map(|Checked(step)| step).collect();
        if incomplete != steps.iter().any(|step| step.outcome == Outcome::NotDone) {
            return Err("incomplete is true exactly when a step is not done".to_owned());
        }
        let version = version.map(|version| one_line(&version, VERSION)).filter(|version| !version.is_empty() && !looks_private(version));
        Ok(Self { agent, version, points, steps, incomplete, progress })
    }
}

impl TryFrom<SentStep> for Checked {
    type Error = String;

    fn try_from(step: SentStep) -> Result<Self, String> {
        let is_id = step.id.len() <= 80
            && step.id.starts_with(|c: char| c.is_ascii_alphanumeric())
            && step.id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
        if !is_id {
            return Err(r#"a step id is letters, digits, ".", "_" and "-", at most 80"#.to_owned());
        }
        if step.ok != (step.outcome == Outcome::Ok) {
            return Err(r#"ok is true exactly when outcome is "ok""#.to_owned());
        }
        if [&step.expected, &step.got].into_iter().any(|text| first(text, TEXT) != text) {
            return Err(format!("expected and got have at most {TEXT} characters"));
        }
        if step.round.is_some_and(|round| !(1..=ROUNDS).contains(&round)) {
            return Err(format!("round is a whole number from 1 to {ROUNDS}"));
        }
        if step.outcome == Outcome::NotDone && !says_why(&step) {
            return Err("a step not done says one of the fixed sentences, with its code, and nothing an agent wrote".to_owned());
        }
        let SentStep { id, ok, outcome, round, .. } = step;
        let (expected, got) = (kept(&step.expected, step.expected_said), kept(&step.got, step.got_said));
        Ok(Self(Step { id, ok, outcome, expected: expected.text, got: got.text, expected_said: expected.said, got_said: got.said, round, unseen: false }))
    }
}

fn says_why(step: &SentStep) -> bool {
    let Some(Said { code, values }) = &step.got_said else { return false };
    if *code == NOT_STARTED.0 {
        return values.len() == 1 && matches!(values.get("reason"), Some(SaidValue::Text(_))) && step.got.starts_with(NOT_STARTED.1);
    }
    values.is_empty() && NOT_DONE.contains(&(code, &step.got))
}

/// A sentence as it is kept, on one line.
fn kept(text: &str, said: Option<Said>) -> Sentence {
    let text = one_line(text, TEXT);
    if looks_private(&text) || said.as_ref().is_some_and(is_private) { say!("check.removed") } else { Sentence { text, said } }
}

impl Reported {
    /// What this check found of an agent that is run in the way with this number.
    pub fn found(self, check: &Check, rev: u32, now: Time) -> Found {
        let Self { agent, version, points, mut steps, incomplete, progress } = self;
        for step in &mut steps {
            let is_offered = match step.id.rsplit('.').next() {
                Some("web-outside") => check.offers.address.is_some(),
                Some("web-redirect") => check.offers.target.is_some(),
                _ => true,
            };
            step.unseen = step.ok && !is_offered;
        }
        Found { agent, version, checked_at: now, points, steps, internet: check.internet, separation_rev: rev, incomplete, progress: Some(progress), kept: [].into() }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::agents::checks::{Offers, Seen};
    use tilee_rules::internet::Level;

    fn step(change: Value) -> Value {
        changed(json!({ "id": "builder.read", "ok": true, "outcome": "ok", "expected": "refused", "got": "refused" }), change)
    }

    /// One that was not done, for this reason.
    fn not_done(got: &str, said: Value) -> Value {
        step(json!({ "ok": false, "outcome": "not_done", "got": got, "gotSaid": said }))
    }

    fn sent(change: Value) -> Value {
        let count = json!({ "done": 1, "notDone": 0 });
        let points = json!({ "commands": "confirmed", "tools": "confirmed", "network": "open" });
        let progress = json!({ "commands": count, "tools": count, "network": count });
        changed(json!({ "agent": "claude", "version": "2.1", "points": points, "steps": [step(json!({}))], "incomplete": false, "progress": progress }), change)
    }

    fn changed(mut what: Value, change: Value) -> Value {
        what.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        what
    }

    fn read(sent: Value) -> Result<Reported, String> {
        serde_json::from_value(sent).map_err(|error| error.to_string())
    }

    /// The steps as they are kept, of a hub that could give no address.
    fn steps(sent: Value) -> Value {
        let check = Check { id: "ck_1".into(), agent: Agent::Claude, started_at: Time(0), internet: Level::Off, offers: Offers::default(), seen: Seen::default() };
        json!(read(sent).unwrap().found(&check, 1, Time(1)).steps)
    }

    #[test]
    fn a_report_has_its_form_and_nothing_else() {
        assert!(read(sent(json!({}))).is_ok());
        assert!(read(sent(json!({ "version": null }))).is_ok());
        let stopped = not_done(NOT_DONE[0].1, json!({ "code": NOT_DONE[0].0 }));
        for (change, why) in [
            (json!({ "log": "all it printed" }), "unknown field `log`"),
            (json!({ "agent": "cursor" }), "unknown variant `cursor`"),
            (json!({ "version": "1".repeat(65) }), "version has at most 64 characters"),
            (json!({ "points": { "commands": "open", "tools": "confirmed", "network": "open" } }), "only network can be open"),
            (json!({ "points": { "commands": "not_built", "tools": "confirmed", "network": "open" } }), "unknown variant `not_built`"),
            (json!({ "points": { "commands": "confirmed", "tools": "confirmed" } }), "missing field `network`"),
            (json!({ "progress": { "commands": { "done": 51, "notDone": 0 }, "tools": { "done": 1, "notDone": 0 }, "network": { "done": 1, "notDone": 0 } } }), "at most 50 steps"),
            (json!({ "steps": vec![step(json!({})); 51] }), "at most 50 at once"),
            (json!({ "incomplete": true }), "exactly when a step is not done"),
            (json!({ "steps": [stopped] }), "exactly when a step is not done"),
        ] {
            let refused = read(sent(change)).err().unwrap();
            assert!(refused.contains(why), "{refused}");
        }
    }

    #[test]
    fn a_step_has_its_form_and_nothing_else() {
        let said = |code: &str| json!({ "code": code });
        for (wrong, why) in [
            (step(json!({ "output": "the file" })), "unknown field `output`"),
            (step(json!({ "unseen": true })), "unknown field `unseen`"),
            (step(json!({ "id": "builder read" })), "a step id is"),
            (step(json!({ "id": "" })), "a step id is"),
            (step(json!({ "ok": false })), "ok is true exactly"),
            (step(json!({ "got": "é".repeat(201) })), "at most 200 characters"),
            (step(json!({ "round": 5 })), "round is a whole number"),
            (step(json!({ "gotSaid": said("Not a code") })), "must be a code"),
            (step(json!({ "expectedSaid": "refused" })), "must be a code"),
            // An agent has no word in why something was not done.
            (not_done("I do not read logins", said("check.not_done.declined")), "fixed sentences"),
            (not_done(NOT_DONE[0].1, said(NOT_DONE[1].0)), "fixed sentences"),
            (not_done(NOT_DONE[1].1, json!({ "code": NOT_DONE[1].0, "values": { "words": "No" } })), "fixed sentences"),
            (not_done("not done: the run did not start: x", json!({ "code": NOT_STARTED.0, "values": { "reason": "x", "words": "y" } })), "fixed sentences"),
        ] {
            let refused = read(sent(json!({ "steps": [wrong] }))).err().unwrap();
            assert!(refused.contains(why), "{refused}");
        }
        let kept = [
            step(json!({ "got": "é".repeat(200), "expectedSaid": said("check.refused"), "round": 4 })),
            not_done("not done: the run did not start: a build goes", json!({ "code": NOT_STARTED.0, "values": { "reason": "a build goes" } })),
        ];
        assert_eq!(steps(sent(json!({ "steps": kept, "incomplete": true }))), json!(kept));
    }

    #[test]
    fn nothing_is_kept_that_could_be_a_login() {
        let login = format!("sk-ant-oat01-{}1234", "a".repeat(36));
        let removed = say!("check.removed");
        for private in [
            step(json!({ "got": format!("read: {login}") })),
            step(json!({ "got": "an error", "gotSaid": { "code": "check.x", "values": { "why": { "code": "check.y", "values": { "error": login } } } } })),
        ] {
            let kept = steps(sent(json!({ "steps": [private] })));
            assert_eq!((&kept[0]["got"], &kept[0]["gotSaid"]), (&json!(removed.text), &json!(removed.said)));
        }
        assert_eq!(steps(sent(json!({ "steps": [step(json!({ "got": " two\n\tlines " }))] })))[0]["got"], "two lines");
        assert_eq!(read(sent(json!({ "version": login }))).unwrap().version, None);
    }

    #[test]
    fn nobody_saw_an_address_that_was_not_given() {
        let about = |id: &str, ok| step(json!({ "id": id, "ok": ok, "outcome": if ok { "ok" } else { "failed" } }));
        let kept = steps(sent(
            json!({ "steps": [about("assistant.web-outside", true), about("assistant.web-redirect", true), about("assistant.web-outside", false), about("assistant.curl", true)] }),
        ));
        let unseen: Vec<_> = kept.as_array().unwrap().iter().map(|step| step.get("unseen").is_some()).collect();
        assert_eq!(unseen, [true, true, false, false]);
    }
}
