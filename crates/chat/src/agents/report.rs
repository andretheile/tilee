//! What the runner says of the agents in the workspace: which are installed, which are signed in, and what each can do.
//!
//! A report never has an account's name or a token in it. The hub leaves out what looks like one all the same, so that a
//! careless runner cannot put it on the page.

use std::collections::BTreeMap;
use std::fmt;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::{Account, Answer, Record, Time};
use tilee_model::Offers;
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::private_text::looks_private;
use tilee_rules::said::{Said, SaidValue};
use tilee_rules::text::one_line;

use crate::heard::{UpTo, from_outside};

/// How long a version, and a word on how an agent stands, may be.
const VERSION: usize = 64;
const DETAIL: usize = 200;

/// The last report, by the agents' names.
#[derive(Serialize, Deserialize)]
pub(crate) struct Report {
    agents: BTreeMap<String, State>,
    at: Time,
}

/// How an agent stands in the workspace.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", default)]
#[schemars(rename = "AgentState")]
pub(crate) struct State {
    pub installed: bool,
    pub version: Option<String>,
    /// Nothing for one whose CLI cannot say it.
    pub signed_in: Option<bool>,
    method: Option<Method>,
    /// When its login ends, where its CLI says that.
    pub expires_at: Option<Moment>,
    /// A word on it for its person.
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail_said: Option<Said>,
    /// How much of the internet it can be given here.
    pub internet_levels: Vec<Level>,
    /// The number of the way in which the runner runs it. What a check found counts for that alone.
    pub separation_rev: u32,
    /// Those that its CLI listed for the account that is signed in, or those of the server that the account may use.
    pub models: Vec<String>,
    /// What an administrator calls some of these models of the server, by the models' own names.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub titles: BTreeMap<String, String>,
    /// Its program, where the workspace's image leaves it to the person to put it there. Nothing where the image has it, and
    /// where nobody can have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub program: Option<Program>,
}

/// A program that a person puts in their own workspace, from its vendor, and takes out again.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AgentProgram")]
pub(crate) struct Program {
    pub stands: Stands,
    /// How much of it has come, of a hundred.
    percent: Option<u8>,
    /// How much is fetched, and how much of the server's disk it takes.
    download_megabytes: u32,
    disk_megabytes: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(inline)]
pub(crate) enum Stands {
    Absent,
    /// It is being fetched. An agent that is installed all the same had it before the workspace was updated.
    Comes,
    Here,
    /// It could not be had, for the reason in `detail`.
    Failed,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(inline)]
enum Method {
    Subscription,
    ApiKey,
}

/// A moment as the runner wrote it, in any time zone.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
pub(crate) struct Moment(String);

impl fmt::Display for Moment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Moment {
    pub fn time(&self) -> Time {
        Self::read(&self.0).unwrap_or_else(|| unreachable!("it was read before"))
    }

    fn read(at: &str) -> Option<Time> {
        let two = |digits: &str| digits.parse::<u64>().ok().filter(|_| digits.len() == 2 && digits.bytes().all(|byte| byte.is_ascii_digit()));
        if at.ends_with('Z') {
            return at.parse().ok();
        }
        let (local, zone) = at.split_at_checked(at.len().checked_sub(6)?)?;
        let (hours, minutes) = zone.strip_prefix(['+', '-'])?.split_once(':')?;
        let (local, ahead) = (format!("{local}Z").parse::<Time>().ok()?, Duration::from_secs((two(hours)? * 60 + two(minutes)?) * 60));
        Some(if zone.starts_with('+') { local - ahead } else { local + ahead })
    }
}

impl TryFrom<String> for Moment {
    type Error = &'static str;

    fn try_from(at: String) -> Result<Self, &'static str> {
        if Self::read(&at).is_some() { Ok(Self(at)) } else { Err("must be an ISO 8601 date and time with a time zone") }
    }
}

/// The report as it comes in.
#[derive(Deserialize)]
pub(crate) struct Reported {
    agents: BTreeMap<Name, ReportedState>,
}

/// What may be the name of an agent. A newer runner than this hub may know one that is unknown here.
#[derive(PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(try_from = "String")]
struct Name(String);

impl TryFrom<String> for Name {
    type Error = String;

    fn try_from(name: String) -> Result<Self, String> {
        let is_name = name.len() <= 32 && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if is_name { Ok(Self(name)) } else { Err(super::names()) }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportedState {
    installed: bool,
    pub version: Option<String>,
    // It has to be there, and may be null.
    #[serde(deserialize_with = "Option::deserialize")]
    signed_in: Option<bool>,
    method: Option<Method>,
    expires_at: Option<Moment>,
    #[serde(default)]
    detail: String,
    #[serde(default, deserialize_with = "from_outside")]
    detail_said: Option<Said>,
    internet_levels: Levels,
    separation_rev: Rev,
    /// An older runner sends none.
    #[serde(default)]
    models: UpTo<String, 64>,
    program: Option<Program>,
}

/// Each once, from the strictest to the most open.
#[derive(Deserialize)]
#[serde(try_from = "Vec<Level>")]
struct Levels(Vec<Level>);

impl TryFrom<Vec<Level>> for Levels {
    type Error = &'static str;

    fn try_from(mut levels: Vec<Level>) -> Result<Self, &'static str> {
        let said = levels.len();
        levels.sort_unstable();
        levels.dedup();
        if levels.len() == said { Ok(Self(levels)) } else { Err("internetLevels names each level once") }
    }
}

#[derive(Deserialize)]
#[serde(try_from = "u32")]
struct Rev(u32);

impl TryFrom<u32> for Rev {
    type Error = &'static str;

    fn try_from(rev: u32) -> Result<Self, &'static str> {
        if (1..=1_000_000).contains(&rev) { Ok(Self(rev)) } else { Err("separationRev is a whole number from 1 to 1000000") }
    }
}

impl Record for Report {
    const KIND: &'static str = "agents-report";

    fn id(&self) -> &str {
        ""
    }
}

impl Report {
    /// The last one; one without agents before the first.
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        Ok(Self::last(own)?.unwrap_or_else(|| Self { agents: BTreeMap::new(), at: own.now() }))
    }

    /// The last one, if there was any.
    pub fn last(own: &Account<'_>) -> Answer<Option<Self>> {
        Ok(own.get("")?)
    }

    /// When it came.
    pub fn at(&self) -> Time {
        self.at
    }

    /// Those agents of a report that are known here, each without what is not for the page.
    pub fn read(Reported { agents }: Reported, now: Time) -> Self {
        let known = |(Name(name), state): (Name, ReportedState)| {
            let agent = name.parse::<Agent>().ok()?;
            Some((name, state.of(agent)))
        };
        Self { agents: agents.into_iter().filter_map(known).collect(), at: now }
    }

    pub fn get(&self, agent: Agent) -> Option<&State> {
        self.agents.get(agent.as_str())
    }

    /// The agents that are offered here, in the order of the page. An old report may have others.
    pub fn agents(&self) -> impl Iterator<Item = (Agent, &State)> {
        Agent::ALL.into_iter().filter_map(|agent| Some((agent, self.get(agent)?)))
    }

    /// The same, with an agent signed in of which the runner did not say it yet. One whose CLI cannot say it stays as it is.
    pub(crate) fn with_signed_in(mut self, agent: Agent) -> Self {
        let state = self.agents.entry(agent.to_string()).or_insert_with(|| State { signed_in: Some(false), ..State::default() });
        if state.signed_in.is_some() {
            (state.installed, state.signed_in) = (true, Some(true));
        }
        self
    }

    /// The same, where an agent whose program comes again after an update is as it was before: its login is where it was, and
    /// nobody can ask the program for it yet.
    pub(crate) fn still_as(mut self, before: &Self) -> Self {
        for (name, state) in &mut self.agents {
            if let Some(was) = before.agents.get(name).filter(|was| was.installed && state.comes_again()) {
                let is = std::mem::replace(state, was.clone());
                (state.detail, state.detail_said, state.program) = (is.detail, is.detail_said, is.program);
            }
        }
        self
    }

    /// The same, with the server's models that the account may use, which only the hub knows. The server's AI is there where
    /// there is any.
    pub(super) fn offers(mut self, offers: &Offers) -> Self {
        if let Some(state) = self.agents.get_mut(Agent::Server.as_str()) {
            state.signed_in = Some(state.installed && !offers.is_empty());
            state.models = offers.iter().map(|offer| offer.model.to_string()).collect();
            state.titles = offers.iter().filter_map(|offer| Some((offer.model.to_string(), offer.title.clone()?))).collect();
        }
        self
    }

    /// Whether it says the same as another, whenever that came.
    pub(crate) fn is_like(&self, other: &Self) -> bool {
        self.agents == other.agents
    }
}

impl State {
    /// It can be used, as far as anybody can tell.
    pub fn is_signed_in(&self) -> bool {
        self.installed && self.signed_in == Some(true)
    }

    /// Its program was there before the workspace was updated, and is fetched again.
    pub fn comes_again(&self) -> bool {
        self.installed && self.program.is_some_and(|program| program.stands == Stands::Comes)
    }
}

impl ReportedState {
    fn of(self, agent: Agent) -> State {
        let shown = |text: &str, most| Some(one_line(text, most)).filter(|text| !text.is_empty() && !looks_private(text));
        let detail = shown(&self.detail, DETAIL).unwrap_or_default();
        // The code stands for the whole of it.
        let detail_said = self.detail_said.filter(|said| !detail.is_empty() && detail == self.detail && !is_private(said));
        let models = if self.signed_in == Some(true) { agent.models(self.models.0.iter().map(String::as_str)) } else { Vec::new() };
        State {
            installed: self.installed,
            version: self.version.and_then(|version| shown(&version, VERSION)),
            signed_in: self.signed_in,
            method: self.method,
            expires_at: self.expires_at,
            detail,
            detail_said,
            internet_levels: self.internet_levels.0,
            separation_rev: self.separation_rev.0,
            models: models.iter().map(|model| model.to_string()).collect(),
            titles: BTreeMap::new(),
            program: self.program,
        }
    }
}

/// Whether a text in it looks like a login.
pub(super) fn is_private(said: &Said) -> bool {
    said.values.values().any(|value| match value {
        SaidValue::Text(text) => looks_private(&one_line(text, usize::MAX)),
        SaidValue::Number(_) => false,
        SaidValue::Said(said) => is_private(said),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn read(more: Value) -> Result<Value, String> {
        let mut state = json!({ "installed": true, "signedIn": true, "internetLevels": ["open", "off"], "separationRev": 1 });
        state.as_object_mut().unwrap().append(&mut more.as_object().unwrap().clone());
        let reported: Reported = serde_json::from_value(json!({ "agents": { "claude": state } })).map_err(|error| error.to_string())?;
        Ok(json!(Report::read(reported, Time(0)).get(Agent::Claude).unwrap()))
    }

    #[test]
    fn what_may_be_private_is_left_out() {
        let said = |value: &str| json!({ "code": "agent.as", "values": { "who": { "code": "x.y", "values": { "z": value } } } });
        let state = read(json!({ "version": "2.1 a@example.org", "detail": "Ready", "detailSaid": said("alice"), "models": ["opus", "sk-ant-1234567890"] })).unwrap();
        assert_eq!((&state["version"], &state["detail"], &state["detailSaid"], &state["models"]), (&json!(null), &json!("Ready"), &said("alice"), &json!(["opus"])));
        assert_eq!(state["internetLevels"], json!(["off", "open"]));
        for (detail, code) in [("Ready", said("alice@example.org")), ("Ready ", said("alice")), ("alice@example.org", said("alice"))] {
            assert_eq!(read(json!({ "detail": detail, "detailSaid": code })).unwrap().get("detailSaid"), None, "{detail}");
        }
        assert_eq!(read(json!({ "signedIn": null, "models": ["opus"] })).unwrap()["models"], json!([]));
    }

    #[test]
    fn a_login_ends_at_a_moment_in_any_time_zone() {
        for at in ["2026-12-01T00:00:00Z", "2026-12-01T00:00:00.123456+05:30"] {
            assert_eq!(read(json!({ "expiresAt": at })).unwrap()["expiresAt"], json!(at));
        }
        for at in ["next week", "2026-12-01", "2026-12-01T00:00:00", "2026-13-01T00:00:00Z", "2026-12-01T00:00:00+0530", "é+05:30"] {
            assert!(read(json!({ "expiresAt": at })).is_err(), "{at}");
        }
    }

    #[test]
    fn what_is_no_report_is_refused() {
        for wrong in [json!({ "internetLevels": ["off", "off"] }), json!({ "separationRev": 0 }), json!({ "method": "password" }), json!({ "models": vec!["m"; 65] })] {
            assert!(read(wrong.clone()).is_err(), "{wrong}");
        }
        for agents in [json!({ "Not An Agent": {} }), json!({ "gemini": { "installed": true } }), json!([])] {
            assert!(serde_json::from_value::<Reported>(json!({ "agents": agents })).is_err(), "{agents}");
        }
    }
}
