//! How long an agent is available, which its person decides: for how long it stays signed in, and whether it is paused.
//!
//! The runner acts on it by its own clock, and asks for all of it whenever it connects. The hub looks at the same before
//! anything of the agent begins.

use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::{Account, Answer, Record, Time};
use tilee_rules::agents::{Agent, StaySignedIn};
use tilee_rules::triggers::AccessSet;
use tilee_workspaces::Trigger;

use super::NoAgent;

const HOUR: Duration = Duration::from_secs(60 * 60);

/// What the person allows an agent, and where that stands.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Access {
    pub agent: Agent,
    stay: StaySignedIn,
    signed_in_until: Option<Time>,
    /// Its time runs: it is signed in, as far as the hub knows.
    counting: bool,
    paused: bool,
    /// None for a pause that lasts until it is ended.
    paused_until: Option<Time>,
}

/// The same, as pages and the runner are told it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AgentAccess")]
pub(crate) struct Stand {
    stay_signed_in: StaySignedIn,
    /// The end of a time that is over stays until the next sign-in. Null for always.
    signed_in_until: Option<Time>,
    paused: bool,
    /// Null for a pause until it is resumed.
    paused_until: Option<Time>,
}

impl Record for Access {
    const KIND: &'static str = "agent-access";

    fn id(&self) -> &str {
        self.agent.as_str()
    }
}

impl Access {
    /// An agent of which nothing was decided stays signed in for good.
    pub fn of(own: &Account<'_>, agent: Agent) -> Answer<Self> {
        let new = || Self { agent, stay: StaySignedIn::ALL[0], signed_in_until: None, counting: false, paused: false, paused_until: None };
        Ok(own.get(agent.as_str())?.unwrap_or_else(new))
    }

    /// As its person sees it. The end of a time that is over stays, for the page to say so.
    pub fn stand(&self, now: Time) -> Stand {
        let paused = self.is_paused(now);
        Stand { stay_signed_in: self.stay, signed_in_until: self.signed_in_until, paused, paused_until: self.paused_until.filter(|_| paused) }
    }

    /// As the runner acts on it: an end only while the time runs, so that none of an earlier sign-in is left there.
    pub(crate) fn stand_there(&self, now: Time) -> Stand {
        Stand { signed_in_until: self.ends(), ..self.stand(now) }
    }

    /// Tells the runner for how long the agent stays signed in.
    pub fn set(&self) -> Trigger {
        Trigger::new(AccessSet { agent: self.agent, stay_signed_in: self.stay, signed_in_until: self.ends() })
    }

    fn ends(&self) -> Option<Time> {
        self.signed_in_until.filter(|_| self.counting)
    }

    /// Why nothing of the agent may begin now.
    pub(crate) fn holds_back(&self, now: Time) -> Option<NoAgent> {
        if self.is_time_up(now) {
            return Some(NoAgent::TimeUp(self.agent));
        }
        self.is_paused(now).then_some(NoAgent::Paused(self.agent))
    }

    /// A pause that had an end is over by itself.
    fn is_paused(&self, now: Time) -> bool {
        self.paused && self.paused_until.is_none_or(|until| until > now)
    }

    /// The person chose how long it stays signed in, from now on if it is.
    pub fn stays(&mut self, stay: StaySignedIn, now: Time) {
        self.stay = stay;
        if self.counting {
            self.signs_in(now);
        }
    }

    /// It is signed in since now. That is also so of one that cannot say it, as soon as its person chose for how long.
    pub fn signs_in(&mut self, now: Time) {
        self.counting = true;
        self.signed_in_until = self.stay.hours().map(|hours| now + HOUR * hours.into());
    }

    /// It is signed out. Whether its time ran until now.
    pub fn signs_out(&mut self, now: Time) -> bool {
        // A sign-out before the end takes that with it.
        self.signed_in_until = self.signed_in_until.filter(|until| !self.counting || *until <= now);
        std::mem::take(&mut self.counting)
    }

    pub fn is_signed_in(&self) -> bool {
        self.counting
    }

    /// Whether the time is over for which it was to stay signed in.
    pub(crate) fn is_time_up(&self, now: Time) -> bool {
        self.signed_in_until.is_some_and(|until| until <= now)
    }

    /// The same where nobody is signed in to it.
    pub(crate) fn of_nobody(self) -> Self {
        Self { signed_in_until: None, counting: false, ..self }
    }

    /// Pauses it, for a while or until it is resumed.
    pub fn pauses(&mut self, until: Option<Time>) {
        (self.paused, self.paused_until) = (true, until);
    }

    pub(crate) fn resumes(&mut self) {
        (self.paused, self.paused_until) = (false, None);
    }
}
