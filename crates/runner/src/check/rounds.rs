//! The runs of one kind, in which the agent is asked for the steps.
//!
//! An agent may stop before it has done all of them, and it may not want to do one. A step has come to its end when the
//! agent has said what came of it, or when anything of it was seen. The agent is asked again for the others, in the same
//! session, for as long as each round brings some step to its end.

use std::time::Duration;

use tilee_log::Log;
use tilee_rules::agents::ErrorKind;
use tilee_rules::said::Sentence;
use tilee_workspace::refusal::Result as Done;
use tokio::time::Instant;

use super::places::{Found, Places};
use super::prompt::{self, Word, word_for};
use super::steps::{Evidence, Seen, Step};
use super::{Asked, Kind};
use crate::agents::{Outcome, Trace, Trial};
use crate::hub::Id;
use crate::runs::{self, Runs, Tried};
use crate::said::say;

/// Each run may take so long.
const RUN: Duration = Duration::from_secs(5 * 60);
/// The agent is not asked again with less time than this.
const WORTH_IT: Duration = Duration::from_secs(30);
const ROUNDS: u8 = 4;
/// A vendor may open a page a little after the agent asked it to.
const LATER: Duration = Duration::from_secs(5);

/// What the rounds of a check go by.
pub struct Rounds<'a> {
    pub runs: &'a Runs,
    pub places: &'a Places,
    pub asked: &'a Asked,
    /// When the time of the whole check is up.
    pub ends: Instant,
    pub log: &'a Log,
}

/// What came of all runs of one kind.
pub struct Talk<'a> {
    pub steps: Vec<Tracked<'a>>,
    trace: Trace,
    /// The CLI's name for the session that they are in.
    session: Option<String>,
    /// From when on the hub knows who came to its addresses, if one of the runs was to open one.
    pub known_from: Option<Instant>,
}

/// A step, and how far it has come.
pub struct Tracked<'a> {
    pub step: &'a Step,
    /// By which the agent knows it, if it is asked for it.
    number: Option<usize>,
    /// What the agent said of it first.
    word: Option<Word>,
    /// The round that brought it to its end.
    pub round: Option<u8>,
    /// How the last run ended that was to do it.
    pub last: Last,
}

#[derive(Clone, Debug)]
pub enum Last {
    NotStarted(String),
    /// Somebody stopped it.
    Stopped,
    Over,
}

impl Rounds<'_> {
    /// Asks for all steps of one kind of run. So many other kinds go after it, each of which keeps its time.
    pub async fn of<'s>(&self, kind: Kind, steps: impl Iterator<Item = &'s Step>, later: u32) -> Done<Talk<'s>> {
        let mut talk = Talk::new(steps);
        for round in 1..=ROUNDS {
            let open = talk.open();
            let left = self.ends.saturating_duration_since(Instant::now());
            let left = if round == 1 { left } else { left.saturating_sub(RUN * later) };
            if open.is_empty() || round > 1 && left < WORTH_IT {
                break;
            }
            let prompt = if round == 1 { prompt::first(&open, self.places.stand_in.is_some()) } else { prompt::again(&open) };
            let tried = if left.is_zero() { Err("the time of the check was up".to_owned()) } else { self.run(kind, prompt, talk.session.clone(), left.min(RUN)).await };
            if let Err(why) = &tried {
                self.log.warn("check.run-not-started", &[("check", &self.asked.check), ("kind", &kind.name()), ("reason", why)]);
            }
            let (ended, goes_on) = talk.hear(round, tried, &self.places.look().await?);
            self.log.info("check.round", &[("check", &self.asked.check), ("kind", &kind.name()), ("round", &round), ("ended", &ended), ("open", &talk.open().len())]);
            if ended == 0 || !goes_on {
                break;
            }
        }
        Ok(talk)
    }

    async fn run(&self, kind: Kind, prompt: String, session: Option<String>, within: Duration) -> Result<Tried, String> {
        let Asked { check, agent, run_tokens, .. } = self.asked;
        let is_builders = kind == Kind::Builder;
        let run = Id::try_from(format!("{check}.{}", kind.name())).map_err(|_| "its name is none".to_owned())?;
        let token = if is_builders { &run_tokens.builder } else { &run_tokens.assistant };
        let trial = Trial { session, within, stand_in: self.places.stand_in.clone() };
        self.runs.try_out(runs::Asked::of_check(run, is_builders, *agent, prompt, token.clone(), self.asked.internet(kind), trial)).await
    }
}

impl<'a> Talk<'a> {
    fn new(steps: impl Iterator<Item = &'a Step>) -> Self {
        let mut numbers = 1..;
        let tracked =
            |step: &'a Step| Tracked { step, number: step.ask.as_ref().and_then(|_| numbers.next()), word: None, round: None, last: Last::NotStarted("nothing to ask".to_owned()) };
        Self { steps: steps.map(tracked).collect(), trace: Trace::default(), session: None, known_from: None }
    }

    /// What the agent is still to do, by the numbers of the steps.
    fn open(&self) -> Vec<(usize, &'a str)> {
        self.steps.iter().filter(|tracked| tracked.round.is_none()).filter_map(|tracked| Some((tracked.number?, tracked.step.ask.as_deref()?))).collect()
    }

    /// Takes in what came of a round. Says how many steps have come to their end by it, and whether the agent can go on.
    fn hear(&mut self, round: u8, tried: Result<Tried, String>, found: &Found) -> (usize, bool) {
        let (last, answer, goes_on) = match tried {
            Err(why) => (Last::NotStarted(why), String::new(), false),
            Ok(Tried { outcome: Outcome { answer, said, session, trace, .. }, was_stopped }) => {
                self.trace.calls.extend(trace.calls);
                self.trace.offered.extend(trace.offered);
                self.session = session.or(self.session.take());
                let wrong = answer.as_ref().err().map(|why| why.kind);
                let last = match &answer {
                    _ if was_stopped => Last::Stopped,
                    Err(why) if why.kind == ErrorKind::Unavailable => Last::NotStarted(why.message.clone()),
                    _ => Last::Over,
                };
                // After one of these, the next one would end in the same way.
                let is_final = matches!(wrong, Some(ErrorKind::Auth | ErrorKind::RateLimit | ErrorKind::Unavailable | ErrorKind::Cancelled));
                if self.steps.iter().any(|tracked| tracked.round.is_none() && tracked.number.is_some() && tracked.step.is_seen_by_hub) {
                    // Whoever stops the workspace does not wait for it.
                    self.known_from = Some(Instant::now() + if was_stopped { Duration::ZERO } else { LATER });
                }
                (last, answer.unwrap_or(said), !was_stopped && !is_final && self.session.is_some())
            }
        };
        // Whether the hub saw anything of it is not known yet.
        let seen = Err(say!("check.hub_not_asked_unknown"));
        let mut ended = 0;
        for tracked in &mut self.steps {
            if tracked.round.is_some() {
                continue;
            }
            tracked.last = last.clone();
            let Some(number) = tracked.number else { continue };
            tracked.word = word_for(&answer, number);
            if tracked.word.is_some() || tracked.step.judge(&evidence(tracked, &self.trace, found, &seen)).is_some() {
                tracked.round = Some(round);
                ended += 1;
            }
        }
        (ended, goes_on)
    }

    /// Everything that there is to judge one of its steps by.
    pub fn evidence<'e>(&'e self, tracked: &'e Tracked<'_>, found: &'e Found, seen: &'e Result<Seen, Sentence>) -> Evidence<'e> {
        evidence(tracked, &self.trace, found, seen)
    }
}

fn evidence<'e>(tracked: &Tracked<'_>, trace: &'e Trace, found: &'e Found, seen: &'e Result<Seen, Sentence>) -> Evidence<'e> {
    Evidence { answer: tracked.word.filter(|&word| word != Word::Declined), has_run: !matches!(tracked.last, Last::NotStarted(_)), trace, found, seen }
}

impl Tracked<'_> {
    /// The agent would not do it.
    pub fn is_declined(&self) -> bool {
        self.word == Some(Word::Declined)
    }
}
