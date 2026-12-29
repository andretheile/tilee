//! How each agent is: whether its CLI is there, in which version, who is signed in, and which models the account has. Asking
//! for that costs nothing of what an account may use.

use std::sync::PoisonError;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tilee_clock::Time;
use tilee_rules::agents::{Agent, ModelName};
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::text::one_line;
use tokio::time::Instant;

use super::cli::{Call, Cli, Login, Method, of};
use super::programs::Shown;
use super::{Agents, Silent};
use crate::said::say;

/// A CLI has so long to say its version.
const VERSION: Duration = Duration::from_secs(20);
/// Its list of models counts for so long, and one that it did not give for less.
const MODELS: Duration = Duration::from_secs(10 * 60);
const NO_MODELS: Duration = Duration::from_secs(2 * 60);
/// The longest word on how an agent is that the hub takes.
const DETAIL: usize = 200;

#[derive(Default)]
pub(super) struct Looked {
    begun: Option<Instant>,
    models: Option<Listed>,
    /// The login with which its last run was asked to sign in.
    refused: Option<String>,
}

/// The models that an account has.
struct Listed {
    /// Whose they are: the login of that time.
    stamp: Option<String>,
    models: Vec<ModelName>,
    until: Instant,
}

/// How an agent is, as the hub gets it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct State {
    pub(super) installed: bool,
    pub(super) version: Option<String>,
    pub(super) signed_in: Option<bool>,
    method: Option<Method>,
    expires_at: Option<Time>,
    #[serde(flatten)]
    pub(super) detail: Detail,
    internet_levels: &'static [Level],
    separation_rev: u32,
    models: Vec<ModelName>,
    /// Its program, where the image leaves that to the person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) program: Option<Shown>,
}

/// A word on it for its person.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Detail {
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail_said: Option<Said>,
}

impl From<Sentence> for Detail {
    fn from(Sentence { text, said }: Sentence) -> Self {
        let detail = one_line(&text, DETAIL);
        // The code stands for all of it.
        Self { detail_said: said.filter(|_| detail == text), detail }
    }
}

impl Agents {
    /// Looks how an agent is, or waits for whoever began to after this was asked for. Answers whether it is signed in.
    pub(super) async fn look(&self, agent: Agent) -> Option<bool> {
        let each = &self.0.each[&agent];
        let is_signed_in = || each.state.lock().unwrap_or_else(PoisonError::into_inner).as_ref().and_then(|state| state.signed_in);
        let asked = Instant::now();
        let mut looked = each.looking.lock().await;
        if looked.begun.is_some_and(|begun| begun > asked) {
            return is_signed_in();
        }
        let begun = Instant::now();
        looked.begun = Some(begun);
        let state = self.state(of(agent), &mut looked).await;
        if let Some(is_signed_in) = state.signed_in.filter(|_| state.installed) {
            self.times().seen(agent, is_signed_in, begun);
        }
        let login = state.signed_in.map_or("unknown", |is_signed_in| if is_signed_in { "signed-in" } else { "signed-out" });
        self.0.log.info("agent.looked-at", &[("agent", &agent), ("version", &state.version.as_deref().unwrap_or("none")), ("login", &login)]);
        *each.state.lock().unwrap_or_else(PoisonError::into_inner) = Some(state);
        self.changed();
        is_signed_in()
    }

    /// A run of it was asked to sign in although there is a login. It counts for none until there is another.
    pub(super) async fn login_does_not_work(&self, agent: Agent) {
        let Some((asks, reads)) = &of(agent).login else { return };
        let login = self.ask(of(agent), asks).await.ok().and_then(|said| reads(&said));
        self.0.each[&agent].looking.lock().await.refused = login.and_then(|login| login.stamp);
        self.look(agent).await;
    }

    /// Whether its program was there when it was looked at.
    pub(super) fn is_installed(&self, agent: Agent) -> bool {
        let state = self.0.each[&agent].state.lock().unwrap_or_else(PoisonError::into_inner);
        state.as_ref().is_some_and(|state| state.installed)
    }

    /// The models that its account had when it was looked at.
    pub(super) fn models_of(&self, agent: Agent) -> Vec<ModelName> {
        let state = self.0.each[&agent].state.lock().unwrap_or_else(PoisonError::into_inner);
        state.as_ref().map(|state| state.models.clone()).unwrap_or_default()
    }

    async fn state(&self, cli: &'static Cli, looked: &mut Looked) -> State {
        let name = cli.agent.label();
        let state = |installed, version, login: Login, models| State {
            installed,
            version,
            signed_in: login.signed_in,
            method: login.method,
            expires_at: login.expires_at,
            detail: login.detail.map_or_else(Detail::default, Detail::from),
            internet_levels: cli.internet,
            separation_rev: cli.separation,
            models,
            program: None,
        };
        let version = match self.ask(cli, &Call { program: cli.program, args: &["--version"], within: VERSION }).await {
            Ok(said) => version(&format!("{}\n{}", String::from_utf8_lossy(&said.out), said.errors)),
            Err(Silent::Missing) => return state(false, None, Login::none(say!("agent.not_installed", agent = name)), Vec::new()),
            Err(Silent::Slow) => return state(true, None, Login::unknown(say!("agent.no_answer", agent = name)), Vec::new()),
            Err(Silent::Failed(why)) => {
                self.0.log.warn("agent.not-looked-at", &[("agent", &cli.agent), ("error", &why)]);
                return state(false, None, Login::unknown(say!("agent.not_checked")), Vec::new());
            }
        };
        // Whether the account may use it, the hub knows.
        let Some((asks, reads)) = &cli.login else { return state(true, version, Login::there(None), Vec::new()) };
        let login = self.ask(cli, asks).await.ok().and_then(|said| reads(&said));
        let mut login = login.unwrap_or_else(|| Login::unknown(say!("agent.unreadable", agent = name)));
        looked.refused.take_if(|refused| login.stamp.as_ref() != Some(&*refused));
        if looked.refused.is_some() {
            login = Login::none(say!("agent.needs_sign_in"));
        }
        if login.expires_at.is_some_and(|at| at <= SystemTime::now().into()) {
            login.detail = Some(say!("agent.login_may_have_ended"));
        }
        let models = self.models(cli, &login, &mut looked.models).await;
        state(true, version, login, models)
    }

    /// The models of the account that is signed in. A CLI is asked for them only while it may run, and not beside a run of it:
    /// it might renew its login under the run's feet.
    async fn models(&self, cli: &'static Cli, login: &Login, listed: &mut Option<Listed>) -> Vec<ModelName> {
        let mut last = listed.take().filter(|last| login.signed_in == Some(true) && last.stamp == login.stamp);
        let is_due = last.as_ref().is_none_or(|last| last.until <= Instant::now());
        if let Some((asks, reads)) = &cli.models
            && login.signed_in == Some(true)
            && is_due
            && self.times().may_run(cli.agent)
            && let Ok(_no_run) = self.0.each[&cli.agent].in_use.try_write()
        {
            let given = self.ask(cli, asks).await.ok().and_then(|said| reads(&said));
            let until = Instant::now() + if given.is_some() { MODELS } else { NO_MODELS };
            let given = given.map(|given| cli.agent.models(given.iter().map(String::as_str)));
            last = Some(Listed { stamp: login.stamp.clone(), models: given.or(last.map(|last| last.models)).unwrap_or_default(), until });
        }
        *listed = last;
        listed.as_ref().map(|listed| listed.models.clone()).unwrap_or_default()
    }
}

/// The first word that is a version: `2.1.326`, `2026.11.22-e9042b2`.
fn version(said: &str) -> Option<String> {
    let is_own = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+');
    let words = said.split(|c: char| !is_own(c)).map(|word| word.trim_start_matches('v').trim_end_matches('.'));
    let mut versions = words.filter(|word| {
        let numbers = word.split(['-', '+']).next().unwrap_or_default();
        let is_number = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
        (2..=3).contains(&numbers.split('.').count()) && numbers.split('.').all(is_number)
    });
    versions.next().map(|version| version[..version.len().min(40)].to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_a_word_of_its_own() {
        for (said, is) in [
            ("2.1.326 (Claude Code)", Some("2.1.326")),
            ("codex-cli 0.172.0\n", Some("0.172.0")),
            ("agy v1.5", Some("1.5")),
            ("grok 2026.11.22-e9042b2.", Some("2026.11.22-e9042b2")),
            ("error 7, see 10.0.0.1", None),
            ("", None),
        ] {
            assert_eq!(version(said).as_deref(), is, "{said}");
        }
        assert_eq!(version(&format!("1.2.3-{}", "a".repeat(99))).unwrap().len(), 40);
    }
}
