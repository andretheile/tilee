//! When a routine gets a run.
//!
//! One run of a routine goes at a time. One that comes due while another's does waits for its turn, for half an hour at the
//! most; for any other reason it is skipped, and says why. A time that passed while the hub was down is not made up for.

use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt as _;
use futures_util::stream;
use jiff::civil::Date;
use tilee_boards::{Board, View};
use tilee_chat::{Ended, NoAgent, Notice, Run};
use tilee_kit::{Account, Answer, DueRecord, Own, Refusal, Time, moment};
use tilee_rules::clock::Zone;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_workspaces::{Need, When, Why};

use super::asked::{self, Ask};
use super::prompt::prompt;
use super::routine::{Cause, Routine, RunsOfDay, Skipped};
use super::{A_DAY, Routines};
use crate::viewer::zone;

/// How long one waits for its turn.
const PATIENCE: Duration = Duration::from_secs(30 * 60);
/// How many accounts are looked at beside each other: many a routine is for seven in the morning.
const BESIDE: usize = 16;

/// What the routines of an account need to know that is not among what it keeps.
pub(crate) struct Around {
    pub zone: Zone,
    pub board: Arc<Board>,
}

/// Why no routine can have a run now.
pub(crate) enum NotNow {
    /// The workspace is not there.
    Offline,
    /// Another one's run goes, or waits behind what the person asked in the chat.
    Busy,
    /// There were as many today as there may be.
    Limit,
    NoAgent(NoAgent),
}

impl NotNow {
    /// How a routine that was due says it.
    fn said(self) -> (Skipped, Sentence) {
        match self {
            Self::Offline => (Skipped::Offline, say!("routine.skipped.offline")),
            Self::Busy => (Skipped::Busy, say!("routine.skipped.busy")),
            Self::Limit => (Skipped::Limit, say!("routine.skipped.limit", n = A_DAY)),
            Self::NoAgent(NoAgent::NoneChosen | NoAgent::SignedOut(_)) => (Skipped::NoAgent, say!("routine.skipped.no_agent")),
            Self::NoAgent(NoAgent::TimeUp(agent)) => (Skipped::Unavailable, say!("access.skipped_time_up", agent = agent.label())),
            Self::NoAgent(NoAgent::Paused(agent)) => (Skipped::Unavailable, say!("access.skipped_paused", agent = agent.label())),
            Self::NoAgent(NoAgent::TookOver(agent)) => (Skipped::TookOver, say!("routine.took_over", agent = agent.label())),
        }
    }
}

/// As somebody hears it who wants a run now.
impl From<NotNow> for Refusal {
    fn from(why: NotNow) -> Self {
        match why {
            NotNow::Offline => Self::workspace_offline(),
            NotNow::Busy => Self::conflict("routine_running", "a routine run is still going; wait until it ends"),
            NotNow::Limit => Self::new(axum::http::StatusCode::TOO_MANY_REQUESTS, "daily_limit", format!("{A_DAY} routine runs today already; routines wait for tomorrow")),
            NotNow::NoAgent(NoAgent::SignedOut(_)) => Self::conflict("not_signed_in", "sign in to your agent again first"),
            NotNow::NoAgent(NoAgent::TookOver(_)) => {
                Self::conflict("agent_took_over", "another agent took over the chat by itself when yours was signed out; choose the agent for routines in Settings, Your AI, first")
            }
            NotNow::NoAgent(why) => why.into(),
        }
    }
}

/// The day that a person has now.
pub(crate) fn today(now: Time, zone: &Zone) -> Date {
    zone.day(now.0)
}

/// How many runs routines had on a day, which is today: of days before it nothing is known.
pub(crate) fn runs_of_day(own: &Account<'_>, day: Date) -> Answer<usize> {
    Ok(own.get::<RunsOfDay>("")?.filter(|last| last.day == day).map_or(0, |last| last.runs))
}

/// One of the runs of a day never went.
pub(crate) fn gives_back(own: &Own<'_>, day: Date) -> Answer<()> {
    match runs_of_day(own, day)? {
        0 => Ok(()),
        runs => Ok(own.put(&RunsOfDay { day, runs: runs - 1 })?),
    }
}

impl Routines {
    pub(crate) async fn around(&self, account: &str) -> Answer<Around> {
        Ok(Around { zone: self.zone(account).await?, board: self.boards.board(account, View::Draft).await? })
    }

    pub(crate) async fn zone(&self, account: &str) -> Answer<Zone> {
        let account = account.to_owned();
        self.kit.look_at_all(move |everyone| zone(everyone, &account, false)).await
    }

    /// The day that an account's person has now.
    pub(crate) async fn today(&self, account: &str) -> Answer<Date> {
        Ok(today(self.kit.clock.now(), &self.zone(account).await?))
    }

    pub(crate) async fn look_which_are_due(self: &Arc<Self>) -> Answer<()> {
        let mut accounts: Vec<_> = self.kit.due_now::<Routine>().await?.into_iter().map(|due| due.account).collect();
        accounts.sort_unstable();
        accounts.dedup();
        let looks = stream::iter(accounts).for_each_concurrent(BESIDE, |account| async move {
            if let Err(refusal) = self.give_turns(&account).await {
                self.kit.log.warn("routines.not-run", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
            }
        });
        looks.await;
        Ok(())
    }

    /// What routines need workspaces for: each that is due by `until`, and each that waits for its turn.
    pub(crate) async fn needs(&self, only: Option<Arc<str>>, until: Time) -> Answer<Vec<Need>> {
        let due = self.kit.due_by::<Routine>(until).await?;
        let now = self.kit.clock.now();
        let its = due.into_iter().filter(|due| only.as_ref().is_none_or(|only| **only == *due.account));
        let needs = its.map(|DueRecord { account, id, at }| {
            let does = if at > now { "is due at" } else { "waits for its turn since" };
            Need { account: account.into(), when: When::Due(at, Why::Routine), what: format!("a routine {does} {} ({id})", moment(Some(&at.to_string()))) }
        });
        Ok(needs.collect())
    }

    /// Those of an account that are due begin to wait, and whose turn it is gets a run.
    async fn give_turns(self: &Arc<Self>, account: &str) -> Answer<()> {
        let (routines, around) = (Arc::clone(self), self.around(account).await?);
        let change = self.kit.change(account, move |own| {
            let now = own.now();
            let mut has_changed = false;
            let mut waiting = Vec::new();
            for mut routine in own.all::<Routine>()? {
                if routine.comes_due(now, &around.zone) {
                    own.put(&routine)?;
                    has_changed = true;
                }
                waiting.extend(routine.waiting_since().map(|since| (since, routine)));
            }
            // In the order in which they came due.
            waiting.sort_by_key(|(since, _)| *since);
            for (since, routine) in waiting {
                has_changed |= routines.has_its_turn(own, routine, since, &around)?;
            }
            if has_changed {
                routines.tell(own);
            }
            Ok(())
        });
        change.await
    }

    /// Has one that waits run, or skips it. Whether it waits no more.
    fn has_its_turn(&self, own: &Own<'_>, mut routine: Routine, since: Time, around: &Around) -> Answer<bool> {
        let now = own.now();
        // It waits for others only. One whose runs take longer than the time between them would run without an end.
        let why = if now >= since + PATIENCE || self.is_running(own, Some(&routine.id))? {
            NotNow::Busy
        } else {
            match self.begins(own, routine.clone(), Cause::Schedule, None, around)? {
                Ok(_) => return Ok(true),
                Err(NotNow::Busy) => return Ok(false),
                Err(why) => why,
            }
        };
        let (skipped, sentence) = why.said();
        routine.is_skipped(skipped, sentence, now);
        own.put(&routine)?;
        Ok(true)
    }

    /// Whether a run of a routine goes or waits: of this one, or of any.
    pub(crate) fn is_running(&self, own: &Account<'_>, id: Option<&str>) -> Answer<bool> {
        Ok(self.chat.underway(own)?.iter().filter_map(|run| run.routine.as_ref()).any(|routine| id.is_none_or(|id| routine.id == id)))
    }

    /// Has a routine run now, if one can.
    pub(crate) fn begins(&self, own: &Own<'_>, mut routine: Routine, by: Cause, ask: Option<Ask>, around: &Around) -> Answer<Result<Run, NotNow>> {
        // The run waits in the chat for a workspace that sleeps, which is woken for that.
        if !self.workspaces.takes_what_waits(own.id()) {
            return Ok(Err(NotNow::Offline));
        }
        if self.is_running(own, None)? {
            return Ok(Err(NotNow::Busy));
        }
        let (now, day) = (own.now(), today(own.now(), &around.zone));
        let runs = runs_of_day(own, day)?;
        if runs >= A_DAY {
            return Ok(Err(NotNow::Limit));
        }
        let does = &routine.does;
        let to_do = tilee_chat::Routine { id: routine.id.clone(), title: does.title.clone(), prompt: prompt(&routine, ask.as_ref(), now), quiet: does.quiet };
        let run = match self.chat.start(own, &around.board, to_do)? {
            Ok(run) => run,
            Err(why) => return Ok(Err(NotNow::NoAgent(why))),
        };
        own.put(&RunsOfDay { day, runs: runs + 1 })?;
        routine.begins(&run.id, by, ask.and_then(|ask| ask.note), now);
        own.put(&routine)?;
        Ok(Ok(run))
    }

    /// A run is over, of a routine or not. If it was one of a routine, whoever waited behind it has their turn.
    pub(crate) fn hears_of_the_end(self: &Arc<Self>, Ended { account, run, answer, .. }: &Ended) {
        let (routines, run, has_answer) = (Arc::clone(self), run.clone(), answer.is_some());
        let change = self.kit.change(account, move |own| {
            let all = own.all::<Routine>()?;
            if !has_answer {
                // Its card needs a place to stand.
                if all.iter().any(|routine| !routine.approved && routine.proposed_run.as_ref() == Some(&run.id)) {
                    routines.chat.notice_of(own, &run, Notice::Routine, say!("chat.routine_proposed"))?;
                } else if all.iter().filter_map(|routine| routine.change.as_ref()).any(|change| change.run.as_ref() == Some(&run.id)) {
                    routines.chat.notice_of(own, &run, Notice::Routine, say!("chat.routine_change_proposed"))?;
                }
            }
            let Some(of) = &run.routine else { return Ok(false) };
            let never_went = asked::is_over(own, &run.id, run.started_at.is_some())?;
            let one_waits = all.iter().any(|routine| routine.waiting_since().is_some());
            if let Some(mut routine) = all.into_iter().find(|routine| routine.id == of.id) {
                if never_went {
                    routine.forgets(&run.id);
                }
                routine.ends(&run);
                own.put(&routine)?;
                routines.tell(own);
            }
            Ok(one_waits)
        });
        let (routines, account) = (Arc::clone(self), Arc::clone(account));
        self.logs(async move { if change.await? { routines.give_turns(&account).await } else { Ok(()) } });
    }
}
