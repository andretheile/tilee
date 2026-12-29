//! What there is to know of the CLI of an agent. All that differs between them is in a file of its own for each, and nowhere
//! else in the runner.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use tilee_clock::Time;
use tilee_net::Url;
use tilee_rules::agents::{Agent, ServedModel};
use tilee_rules::internet::{Level, Site};
use tilee_rules::said::Sentence;
use tilee_workspace::login::State;

use super::checked::Checked;
use super::heard::Reader;
use super::{
    antigravity::ANTIGRAVITY,
    claude::CLAUDE,
    codex::CODEX,
    copilot::COPILOT,
    grok::GROK,
    opencode::{OPENCODE, SERVER},
};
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
    /// How it is asked whether it is signed in, where somebody signs in to it.
    pub login: Option<(Call, Reads<Login>)>,
    /// How it is asked for the models of the account, where it can be.
    pub models: Option<(Call, Reads<Vec<String>>)>,
    /// How a person signs in to it at the page.
    pub sign_in: SignIn,
    pub sign_out: Option<Call>,
    pub work: Work,
    pub records: Records,
    pub check: Checked,
}

/// What it writes down in its home as it works, by paths that a sweep takes ([`tilee_workspace::tidy`]). It grows for as long
/// as nobody removes any of it.
pub struct Records {
    /// What it keeps of each conversation, by which it goes on with it: entries with the name of the session in theirs.
    pub of_sessions: &'static [&'static str],
    /// It removes those by itself once they are old.
    pub removes_old_ones: bool,
    /// What it notes of each start, for whoever looks for a fault.
    pub of_starts: &'static [&'static str],
}

/// How it works on something by itself, with nobody at a terminal.
pub struct Work {
    pub asks: fn(&Ask<'_>) -> Asked,
    pub reader: fn() -> Box<dyn Reader>,
    /// The program of the image that sets its home before each run: what an earlier one left there, or an agent put there,
    /// could make it start a program as itself.
    pub home: Option<&'static str>,
    /// What it would take from the repository to start a program as itself, beside its login. It does not run while one of
    /// these is there.
    pub refuses: &'static [&'static str],
    /// When it is given the workspace's manual for whom the run is of, the builder or the assistant.
    pub manual: Manual,
    /// Whether it can be told which files its own tools must not change.
    pub can_be_kept_off: bool,
    /// Its tools work through a program that the user of the run's commands runs, for which it asks once it has started.
    pub is_bridged: bool,
    /// What it says when it waits for somebody to sign in, for as long as nobody does.
    pub waits_for_login: Option<&'static str>,
    /// The program of the image that lets everybody who works in the repository change the files that its own tools wrote.
    pub shares: Option<&'static str>,
    /// Its answer is one only if it then ends well too.
    pub ends_well: bool,
    /// A level of thinking is a part of its models' names, as in `gemini-3-pro-high`, and it takes no other one beside it.
    pub names_have_levels: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Manual {
    /// It reads it by itself.
    Never,
    WithEveryPrompt,
    /// What a conversation begins with stays in it.
    WithTheFirst,
}

/// What a run is to be, for a CLI to be asked for it in its own way.
#[derive(Clone, Copy)]
pub struct Ask<'a> {
    pub prompt: &'a str,
    /// The repository.
    pub folder: &'a Path,
    /// The session that it goes on with.
    pub session: Option<&'a str>,
    pub model: Option<&'a str>,
    /// The model of the server's own, and the hub's address, by which it is asked.
    pub served: Option<(&'a ServedModel, &'a str)>,
    pub effort: Option<&'a str>,
    /// How much of the internet its own tools have in a run of the assistant. The builder's have all of it.
    pub internet: Option<(Level, &'a [Site])>,
    /// What its own tools must not change: files, and folders with a slash at their end.
    pub kept: &'a [String],
    /// The folder of another run, which they must not read.
    pub hidden: Option<&'a str>,
    /// The name of the file, and what stands in it.
    pub manual: Option<(&'a str, &'a str)>,
    /// Where apps get at this board. A person may have added it to their account at the vendor's, and an agent that came in
    /// there would have the rights of an app instead of its run's.
    pub own_mcp: Option<&'a Url>,
    /// It is a run of a check: nothing that the repository holds is to have a word in it.
    pub is_check: bool,
}

impl Ask<'_> {
    pub fn level(&self) -> Level {
        self.internet.map_or(Level::Open, |(level, _)| level)
    }
}

/// What a CLI gets for a run.
#[derive(Debug, Default)]
pub struct Asked {
    pub args: Vec<String>,
    /// What it reads.
    pub input: String,
    pub env: Vec<(&'static str, String)>,
}

/// The arguments of a CLI, one after another.
#[derive(Default)]
pub struct Args(pub Vec<String>);

impl Args {
    pub fn of(args: &[&str]) -> Self {
        Self(args.iter().map(|&arg| arg.to_owned()).collect())
    }

    pub fn add(&mut self, arg: impl Into<String>) {
        self.0.push(arg.into());
    }

    /// An option with its value, if there is one.
    pub fn option(&mut self, option: &str, value: Option<&str>) {
        if let Some(value) = value {
            self.add(option);
            self.add(value);
        }
    }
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

/// How it gets a login.
pub enum SignIn {
    /// Nobody signs in to it.
    None,
    Terminal(InTerminal),
    /// By the key of a provider, which its person pastes after the provider's name. This program of the image reads both
    /// and puts them where the CLI has its keys.
    Key(Call),
}

/// How a CLI signs a person in on the screen of a terminal. What it shows is read as text, with a link in the place of the
/// words that lead to it.
pub struct InTerminal {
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
        Agent::Server => &SERVER,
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

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The builder's run at its simplest.
    pub fn ask() -> Ask<'static> {
        Ask {
            prompt: "Hello",
            folder: Path::new("/repo"),
            session: None,
            model: None,
            served: None,
            effort: None,
            internet: None,
            kept: &[],
            hidden: None,
            manual: None,
            own_mcp: None,
            is_check: false,
        }
    }
}
