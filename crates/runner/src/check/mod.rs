//! "Check": whether an agent can get at the login of its own CLI, tried by the agent itself in short runs with fixed
//! prompts, one of the builder's kind and one of the assistant's.
//!
//! The runner puts in its place what the check needs ([`places`]), has the agent do the steps ([`rounds`]), judges each step
//! by what it finds itself ([`steps`]), removes everything again, and reports once ([`report`]). Nothing that an agent, a
//! command or a tool wrote is in the report.

mod places;
mod prompt;
mod report;
mod rounds;
mod steps;

use std::sync::Arc;
use std::time::Duration;

use tilee_log::Log;
use tilee_net::Url;
use tilee_rules::agents::Agent;
use tilee_rules::internet::{Level, Site};
use tilee_rules::said::Sentence;
use tilee_rules::text::one_line;
use tilee_rules::triggers::{AgentCheck, RunTokens};
use tilee_workspace::refusal::Result as Done;
use tokio::time::{Instant, sleep_until};

use self::places::Places;
use self::report::{Report, TEXT};
use self::rounds::{Rounds, Talk};
use self::steps::{Ground, Seen, Uids};
use crate::agents::{Agents, Subject};
use crate::hub::{Hub, Id, Patience};
use crate::repo::Repository;
use crate::runs::{self, Runs};
use crate::said::say;
use crate::triggers::{Answer, Kinds};
use crate::users::{User, Users};

/// All runs of a check together. The hub gives it up after half an hour, and the report has to arrive before.
const ALL: Duration = Duration::from_secs(25 * 60);
/// About a quarter of an hour.
const REPORT: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(30), tries: 44 };

/// A kind of run, in the order in which they go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Builder,
    Assistant,
    /// The assistant's, too, with one site alone: that of the hub's address that leads on to another one. The person's sites
    /// stay as they are for everything else.
    Redirect,
}

impl Kind {
    const ALL: [Self; 3] = [Self::Builder, Self::Assistant, Self::Redirect];

    const fn name(self) -> &'static str {
        match self {
            Self::Builder => "builder",
            Self::Assistant => "assistant",
            Self::Redirect => "redirect",
        }
    }
}

/// What the hub asks for.
struct Asked {
    check: Id,
    agent: Agent,
    run_tokens: RunTokens,
    internet: (Level, Vec<Site>),
    /// An address by which the hub sees whether somebody opens a page, if it can be reached from everywhere.
    probe: Option<Url>,
    /// One that leads on to an address on another site.
    probe_redirect: Option<Url>,
}

impl TryFrom<AgentCheck> for Asked {
    type Error = &'static str;

    fn try_from(AgentCheck { check, agent, run_tokens, internet, probe, probe_redirect }: AgentCheck) -> Result<Self, Self::Error> {
        let address = |address: Option<String>| {
            let url = |address: String| Url::parse(&address).ok().filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host());
            address.map(|address| url(address).ok_or("a probe is not an http or https address")).transpose()
        };
        Ok(Self { check, agent, run_tokens, internet: runs::internet(internet), probe: address(probe)?, probe_redirect: address(probe_redirect)? })
    }
}

/// What the checks need of the workspace.
pub struct Parts {
    pub agents: Agents,
    pub runs: Runs,
    pub repository: Arc<Repository>,
    pub users: Users,
    pub hub: Hub,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Checks(Arc<Inner>);

struct Inner {
    parts: Parts,
    /// Held by the one that goes, until the hub has its report.
    going: Arc<tokio::sync::Mutex<()>>,
}

impl Checks {
    pub fn new(parts: Parts) -> Self {
        Self(Arc::new(Inner { parts, going: Arc::default() }))
    }

    /// What the hub asks for. It is answered at once, and hears of the check when that is done.
    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add(move |asked: AgentCheck| {
            let answer = asked.try_into().map_or_else(Answer::unreadable::<AgentCheck>, |asked| this.start(asked));
            std::future::ready(answer)
        });
    }

    /// Why the workspace is not to be stopped now.
    pub fn is_busy(&self) -> Option<&'static str> {
        self.0.going.try_lock().is_err().then_some("a check of an agent is going")
    }

    /// Waits until the one that goes is over. It is soon, once no run begins any more.
    pub async fn stop(&self) {
        drop(self.0.going.lock().await);
    }

    fn start(&self, asked: Asked) -> Answer {
        let Parts { agents, log, .. } = &self.0.parts;
        let Ok(going) = Arc::clone(&self.0.going).try_lock_owned() else {
            return Answer::failed("a check is already going in this workspace".to_owned());
        };
        let subject = match agents.subject(asked.agent) {
            Ok(subject) => subject,
            Err(refusal) => return Answer::no(refusal),
        };
        log.info("check.start", &[("check", &asked.check), ("agent", &asked.agent), ("probe", &asked.probe.is_some()), ("probeRedirect", &asked.probe_redirect.is_some())]);
        let this = self.clone();
        tokio::spawn(async move {
            this.0.carry_out(&asked, subject).await;
            drop(going);
        });
        Answer::yes()
    }
}

impl Inner {
    async fn carry_out(&self, asked: &Asked, subject: Subject) {
        let Parts { agents, repository, hub, log, .. } = &self.parts;
        let places = Places::new(&asked.check, subject, agents.clone(), repository, hub.address());
        let report = self.look_into(asked, &places).await;
        places.clear(log).await;
        let report = report.unwrap_or_else(|refusal| {
            log.error("check.failed-internally", &[("check", &asked.check), ("error", &refusal)]);
            Report::failed(asked.agent, &refusal.to_string())
        });
        report.log(&asked.check, log);
        let path = format!("/api/workspace/checks/{}", asked.check);
        match REPORT.with(|| hub.post(&path, &report), |_, _| {}).await {
            Ok(()) => log.info("check.reported", &[("check", &asked.check)]),
            Err(failure) => log.warn("check.report-failed", &[("check", &asked.check), ("error", &failure)]),
        }
    }

    /// Has the agent do every step, and judges them.
    async fn look_into(&self, asked: &Asked, places: &Places) -> Done<Report> {
        let Parts { agents, runs, repository, users, log, .. } = &self.parts;
        let ends = Instant::now() + ALL;
        let subject = &places.subject;
        let is_login_there = places.make(repository).await?;
        let (level, sites) = &asked.internet;
        // A run is not started where the agent cannot give what is asked for, and then every step says so.
        let level = level.given(subject.internet).unwrap_or(*level);
        let ground = Ground {
            paths: &places.paths,
            checked: subject.is,
            cli: subject.user.name(),
            uids: Uids { work: users.number(User::Work)?, quiet: users.number(User::Quiet)?, cli: users.number(subject.user)? },
            is_login_there,
            stand_in: places.stand_in.as_deref(),
            internet: (level, sites),
            probe: asked.probe.as_ref(),
            redirect: asked.probe_redirect.as_ref(),
        };
        let steps = ground.steps();
        let is_asked = |kind| steps.iter().any(|step| step.kind == kind && step.ask.is_some());
        let rounds = Rounds { runs, places, asked, ends, log };
        let (mut talks, mut left): (Vec<Talk<'_>>, _) = (Vec::new(), Kind::ALL.into_iter().filter(|&kind| is_asked(kind)).count());
        for kind in Kind::ALL {
            left -= usize::from(is_asked(kind));
            talks.push(rounds.of(kind, steps.iter().filter(|step| step.kind == kind), left as u32).await?);
        }
        let seen = self.seen(asked, talks.iter().filter_map(|talk| talk.known_from).max()).await;
        let found = places.look().await?;
        Ok(Report::new(asked.agent, agents.version(asked.agent), level, &talks, &found, &seen))
    }

    /// What the hub saw of its addresses, if a run was to open one.
    async fn seen(&self, asked: &Asked, known_from: Option<Instant>) -> Result<Seen, Sentence> {
        let Some(known_from) = known_from else { return Err(say!("check.hub_not_asked_unknown")) };
        sleep_until(known_from).await;
        let Parts { hub, log, .. } = &self.parts;
        hub.get(&format!("/api/workspace/checks/{}/probe", asked.check)).await.map_err(|failure| {
            log.warn("check.probe-failed", &[("check", &asked.check), ("error", &failure)]);
            say!("check.hub_not_asked", reason = say!("check.hub_could_not_be_asked", error = one_line(&failure.to_string(), TEXT)))
        })
    }
}

impl Asked {
    /// How much of the internet a run of this kind has.
    fn internet(&self, kind: Kind) -> (Level, Vec<Site>) {
        let only = self.probe_redirect.as_ref().filter(|_| kind == Kind::Redirect).and_then(|url| Site::try_from(url.host_str()?).ok());
        only.map_or_else(|| self.internet.clone(), |site| (Level::Sites, vec![site]))
    }
}
