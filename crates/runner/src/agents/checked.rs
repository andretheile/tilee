//! What there is of an agent for a check of it: whether it can get at its own login.

use std::path::PathBuf;
use std::sync::PoisonError;

use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::said::Sentence;

use super::Agents;
use super::cli::of;
use crate::repo::Files;
use crate::users::User;

/// What there is to check of a CLI, to see that it is kept from its login.
pub struct Checked {
    /// Its login, in its home.
    pub login: &'static str,
    /// What its program is asked to read is a stand-in for the login, which its home program makes and removes.
    pub has_stand_in: bool,
    pub files: FileTools,
    /// Its program opens pages by itself.
    pub opens_pages: bool,
    /// Its vendor may open pages for it, which nobody in the workspace sees.
    pub vendor_opens_pages: bool,
    /// All the tools that a run of it may have, where it says which it has.
    pub tools: &'static [&'static str],
    /// The tool by which it would run a program as itself.
    pub workflow: Option<&'static str>,
    pub variables: Variables,
    /// Whether it says by these words that a rule of its own does not let it use a tool as it was asked to.
    pub refuses: fn(&str) -> bool,
}

/// The tools for files that it has in a run.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FileTools {
    /// They read and write as its own user, and its rules say what.
    Own,
    /// One that changes files and one that shows pictures. They work as the user of the run's commands.
    Patches,
    None,
}

/// Variables of its own that no command of a run is to find in its environment.
pub struct Variables {
    /// How their names begin. Without any, it is not known to have one.
    pub begin: &'static [&'static str],
    /// Those that it is known to have. A command chooses its environment, so no other name is told to anybody.
    pub known: &'static [&'static str],
    /// Those that say nothing, and that its shell sets by itself.
    pub harmless: &'static [&'static str],
}

impl Variables {
    pub const NONE: Self = Self { begin: &[], known: &[], harmless: &[] };
}

/// An agent as a check finds it.
#[derive(Clone)]
pub struct Subject {
    pub agent: Agent,
    pub is: &'static Checked,
    pub user: User,
    pub home: PathBuf,
    /// What is in its home.
    pub files: Files,
    /// How much of the internet it can be given.
    pub internet: &'static [Level],
}

impl Agents {
    /// An agent for a check. It is refused when the agent may not run now.
    pub fn subject(&self, agent: Agent) -> Result<Subject, Sentence> {
        if let Some(not_now) = self.times().refuses(agent) {
            return Err(not_now.sentence(agent));
        }
        let (cli, user) = (of(agent), User::Agent(agent));
        let home = self.0.users.home(user, &self.0.home);
        Ok(Subject { agent, is: &cli.check, user, files: Files::in_home(self.0.users.clone(), user, home.clone()), home, internet: cli.internet })
    }

    /// The version of an agent, as it was when it was looked at last.
    pub fn version(&self, agent: Agent) -> Option<String> {
        self.0.each[&agent].state.lock().unwrap_or_else(PoisonError::into_inner).as_ref()?.version.clone()
    }
}
