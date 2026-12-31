//! A sign-out, by the CLI's own way for it: when the person asks for it at the page, and when the time to stay signed in is up.
//! What it is afterwards is looked at, whatever the CLI says of its sign-out.

use std::time::Duration;

use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tokio::time::timeout;

use super::cli::of;
use super::{Agents, Silent};
use crate::said::say;
use crate::triggers::Answer;
use crate::users::User;

/// So long the runs of an agent have for their end.
const RUNS: Duration = Duration::from_secs(30);

/// What came of a sign-out.
enum SignedOut {
    /// Its login is gone. This is what the CLI's own sign-out ended with, if it did.
    Gone(Option<i32>),
    /// It has none that the runner could run.
    NoWay,
    Missing,
    /// The login may still be there; whether it is, if that can be told.
    Failed {
        how: String,
        is_there: Option<bool>,
    },
}

impl Agents {
    /// Has a CLI forget its login, and looks whether it has. Its runs are told `why` they stop.
    async fn sign_out(&self, agent: Agent, why: &Sentence) -> SignedOut {
        // One that comes again after an update can sign out only once it is there.
        let _ = self.0.programs.is_there(agent).await;
        let each = &self.0.each[&agent];
        let _one = each.signing_out.lock().await;
        self.stop_runs(agent, why);
        // One that does not stop must not keep the login.
        let _no_run = timeout(RUNS, each.in_use.write()).await.ok();
        // Whoever signs in next may be somebody else, whose the conversations are not.
        self.sessions().forget_all(agent);
        let cli = of(agent);
        let Some(call) = &cli.sign_out else { return SignedOut::NoWay };
        let said = self.ask(cli, call).await;
        let is_there = self.look(agent).await;
        let how = match said {
            Err(Silent::Missing) => return SignedOut::Missing,
            Err(Silent::Slow) => format!("did not finish within {} s", call.within.as_secs()),
            Err(Silent::Failed(why)) => format!("could not be run ({why})"),
            // Where the CLI cannot say how it is, its word counts that it worked.
            Ok(said) if is_there == Some(false) || is_there.is_none() && said.exit == 0 => return self.is_out(agent, Some(said.exit)),
            Ok(said) => format!("exited with code {}", said.exit),
        };
        if is_there == Some(false) { self.is_out(agent, None) } else { SignedOut::Failed { how, is_there } }
    }

    fn is_out(&self, agent: Agent, exit: Option<i32>) -> SignedOut {
        self.times().signed_out(agent);
        self.changed();
        SignedOut::Gone(exit)
    }

    /// The person signs out at the page.
    pub(super) async fn sign_out_as_asked(self, agent: Agent) -> Answer {
        self.signs_out(agent).await.unwrap_or_else(|why| why)
    }

    /// Signs an agent out, and has a word for the person in either case. It is an error when its login may still be there.
    pub(super) async fn signs_out(&self, agent: Agent) -> Result<Answer, Answer> {
        let (name, user) = (agent.label(), User::Agent(agent).name());
        Err(match self.sign_out(agent, &say!("access.stopped_signed_out", agent = name)).await {
            SignedOut::Gone(None | Some(0)) => return Ok(Answer::yes()),
            SignedOut::Gone(Some(exit)) => return Ok(Answer::yes_with(say!("logout.exit_but_out", agent = name, code = exit.to_string()))),
            SignedOut::NoWay => Answer::no(say!("logout.no_command", agent = name, user = user)),
            SignedOut::Missing => Answer::no(say!("logout.missing", agent = name)),
            SignedOut::Failed { how, is_there } => {
                let now = if is_there == Some(true) { "it is still signed in" } else { "whether it is signed out could not be checked" };
                Answer::failed(format!("{name}'s sign-out {how}, and {now}. Sign out in a terminal, as the user {user}."))
            }
        })
    }

    /// Its time to stay signed in is up.
    pub(super) async fn time_is_up(&self, agent: Agent) {
        let (name, user) = (agent.label(), User::Agent(agent).name());
        let (why, can_be_tried_again) = match self.sign_out(agent, &say!("access.stopped_time", agent = name)).await {
            SignedOut::Gone(_) => return,
            SignedOut::NoWay => (say!("access.no_sign_out_left", agent = name, user = user), false),
            SignedOut::Missing => (say!("access.missing_left", agent = name, user = user), self.0.programs.comes_again(agent)),
            // How a sign-out failed is a part of a sentence, so these have no code.
            SignedOut::Failed { how, is_there: Some(true) } => (
                Sentence::plain(format!(
                    "Its time to stay signed in has ended, but it is still signed in after its sign-out (it {how}). The runner tries again; or sign out in a terminal, as the user {user}."
                )),
                true,
            ),
            SignedOut::Failed { how, .. } => (
                Sentence::plain(format!(
                    "Its time to stay signed in has ended, but its sign-out failed (it {how}), so the login may still be there. The runner tries again; or sign out in a terminal, as the user {user}."
                )),
                true,
            ),
        };
        self.times().is_stuck(agent, why, can_be_tried_again);
        self.changed();
    }
}
