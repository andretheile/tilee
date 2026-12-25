//! What there is to know of the CLI of an agent. All that differs between them is in a file of its own for each, and nowhere
//! else in the runner.

use std::time::Duration;

use serde::Serialize;
use tilee_clock::Time;
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;
use tilee_workspace::login::State;

use super::{antigravity::ANTIGRAVITY, claude::CLAUDE, codex::CODEX, copilot::COPILOT, grok::GROK, opencode::OPENCODE};
use crate::said::say;
use crate::users::Output;

/// Reads what a command has said. `None`: it is of a form that nobody here knows.
pub type Reads<T> = fn(&Output) -> Option<T>;

/// Whether a screen shows something.
pub type Shows = fn(&str) -> bool;

pub struct Cli {
    pub agent: Agent,
    /// Its program, by its name on the search path.
    pub program: &'static str,
    /// What its program gets besides what every program of the runner does.
    pub env: &'static [(&'static str, &'static str)],
    /// How much of the internet it can be given.
    pub internet: &'static [Level],
    /// The number of the way in which its runs are kept from its login. What a check of that found counts for this way alone.
    pub separation: u32,
    /// How it is asked whether it is signed in.
    pub login: (Call, Reads<Login>),
    /// How it is asked for the models of the account, where it can be.
    pub models: Option<(Call, Reads<Vec<String>>)>,
    /// How a person signs in to it at the page.
    pub sign_in: Option<SignIn>,
    pub sign_out: Option<Call>,
}

/// A short command of its own.
pub struct Call {
    pub program: &'static str,
    pub args: &'static [&'static str],
    pub within: Duration,
}

impl Call {
    pub const fn new(program: &'static str, args: &'static [&'static str], seconds: u64) -> Self {
        Self { program, args, within: Duration::from_secs(seconds) }
    }
}

/// What a CLI says of its login. Nothing of the account is in it.
#[derive(Debug, PartialEq, Eq)]
pub struct Login {
    /// Nothing when it cannot be told.
    pub signed_in: Option<bool>,
    pub method: Option<Method>,
    pub expires_at: Option<Time>,
    /// A word on it for its person.
    pub detail: Option<Sentence>,
    /// Tells this login from a later one, where that can be told.
    pub stamp: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Method {
    Subscription,
    ApiKey,
}

impl Login {
    pub fn there(method: Option<Method>) -> Self {
        Self { signed_in: Some(true), method, expires_at: None, detail: None, stamp: None }
    }

    pub fn none(detail: Sentence) -> Self {
        Self { signed_in: Some(false), detail: Some(detail), ..Self::there(None) }
    }

    pub fn unknown(detail: Sentence) -> Self {
        Self { signed_in: None, ..Self::none(detail) }
    }

    /// What the image's program says of a CLI that has no command for it. `unknown` words why it cannot be told.
    pub fn of_file(said: &Output, unknown: fn(&str) -> Sentence) -> Option<Self> {
        Some(match serde_json::from_slice(&said.out).ok().filter(|_| said.exit == 0)? {
            State::SignedIn { stamp } => Self { stamp: Some(stamp), ..Self::there(Some(Method::Subscription)) },
            State::SignedOut { .. } => Self::none(say!("agent.not_signed_in")),
            State::Unknown { why } => Self::unknown(unknown(&why)),
        })
    }
}

/// How a CLI signs a person in on the screen of a terminal. What it shows is read as text, with a link in the place of the
/// words that lead to it.
pub struct SignIn {
    pub args: &'static [&'static str],
    pub env: &'static [(&'static str, &'static str)],
    /// How the path of the vendor's page ends, by which its link is told from others that the CLI shows. Whether it may be
    /// shown is decided by [`Agent::signs_in_at`].
    pub page: &'static [&'static str],
    pub by: By,
    /// What the CLI asks before, and what is typed then. Each comes once.
    pub before: &'static [(Shows, &'static str)],
    /// It says that it worked, and may stay for so long before it is ended.
    pub worked: Option<(Shows, Duration)>,
    /// What is typed then.
    pub then: Option<&'static str>,
    /// What may be the reason when it did not work.
    pub hint: Option<fn() -> Sentence>,
}

/// What the person does at the vendor's page.
pub enum By {
    /// Copies a code there, for which the CLI asks. Then it says that it does not take it, or ends.
    Code { asks: Shows, refuses: Shows },
    /// Types in the code that the CLI shows.
    Device(fn(&str) -> Option<String>),
    /// Says yes there.
    Consent,
}

/// How long a CLI has to end by itself once it said that it worked.
pub const TO_END: Duration = Duration::from_secs(15);

pub fn of(agent: Agent) -> &'static Cli {
    match agent {
        Agent::Claude => &CLAUDE,
        Agent::Codex => &CODEX,
        Agent::Grok => &GROK,
        Agent::Antigravity => &ANTIGRAVITY,
        Agent::Copilot => &COPILOT,
        Agent::Opencode => &OPENCODE,
    }
}

/// Whether a text has these words, however they are written. They are given in small letters.
pub fn says(text: &str, words: &str) -> bool {
    text.to_ascii_lowercase().contains(words)
}

/// Whether a line of a text begins so.
pub fn has_line(text: &str, start: &str) -> bool {
    text.lines().any(|line| line.starts_with(start))
}
