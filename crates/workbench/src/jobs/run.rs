//! A job that runs, or ran.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_channels::Notice;
use tilee_kit::{Answer, Own, Refusal, Sent, Time, read_json, secrets};
use tilee_rules::said::{Said, Sentence};
use tilee_rules::{say, text};
use tilee_storage::Record;

use crate::notices::List;

/// A runner that says nothing any more, because its workspace went away, has so much longer than the job's limit.
const GRACE: i64 = 5 * 60 * 1000;
const HOUR: u64 = 60 * 60 * 1000;
/// For how many days it is listed as a problem that a job failed.
const PROBLEM: i64 = 7;
/// Of each job, how many runs that ended are kept.
const KEPT: usize = 5;
const NOTE: usize = 200;
const MESSAGE: usize = 500;
/// How long either may be that a runner sends, in UTF-16 units.
const SENT: usize = 4000;

/// As the pages see it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "JobRun")]
pub(super) struct Run {
    pub id: String,
    pub widget: String,
    pub job: String,
    state: State,
    /// From 0 to 1; `None` before the script said.
    progress: Option<f64>,
    /// What the script says it does.
    note: Option<String>,
    /// Its last words.
    message: Option<String>,
    /// The code of these, when they are the runner's own or the hub's, and not the script's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
    started_at: Time,
    ended_at: Option<Time>,
    /// The runner was told to stop it, and has not said that it did.
    #[serde(default)]
    stopping: bool,
    /// What the person answered to its question.
    #[serde(default)]
    input: Option<String>,
    #[serde(default)]
    code: Option<Why>,
    /// Its person has seen how it ended, and no page shows that any more.
    #[serde(default)]
    pub put_away: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "JobState")]
enum State {
    Running,
    Done,
    Failed,
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "JobEndCode")]
enum Why {
    /// The runner did not start it: the job is another one there than the person was shown.
    JobChanged,
}

/// As it is kept.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Kept {
    #[serde(flatten)]
    pub run: Run,
    limit_ms: u64,
}

impl Record for Kept {
    const KIND: &'static str = "job";

    fn id(&self) -> &str {
        &self.run.id
    }

    /// When it counts as failed, if nothing more is heard of it.
    fn due(&self) -> Option<Time> {
        self.run.is_going().then(|| Time(self.run.started_at.0.saturating_add_unsigned(self.limit_ms).saturating_add(GRACE)))
    }
}

/// What a runner says of a job.
pub(super) enum Report {
    /// It goes on.
    Going {
        progress: Option<f64>,
        note: Option<String>,
    },
    Ended(End),
}

pub(super) struct End {
    state: State,
    message: Option<Sentence>,
    code: Option<Why>,
}

impl Run {
    pub fn is_going(&self) -> bool {
        self.state == State::Running
    }

    pub fn input(&self) -> Option<&str> {
        self.input.as_deref()
    }

    /// As an entry of the list behind the bell, and when it ended. One that was stopped is none: somebody did that.
    pub fn notice(&self, list: &List, now: Time) -> Option<(Time, Notice)> {
        let at = self.ended_at.filter(|_| !self.put_away)?;
        let mut facts = json!({ "kind": "job-done", "run": self.id, "tile": list.tile(&self.widget), "job": self.job });
        let notice = match self.state {
            State::Done if at >= Notice::new_since(now) => Notice::news(format!("job:{}", self.id), &facts),
            State::Failed if at >= now.days_before(PROBLEM) => {
                facts["kind"] = "job-failed".into();
                facts["message"] = json!(self.message);
                if let Some(said) = &self.message_said {
                    facts["messageSaid"] = json!(said);
                }
                Notice::problem(format!("job-failed:{}", self.id), &facts)
            }
            _ => return None,
        };
        Some((at, notice.at(at)))
    }
}

impl Kept {
    pub fn new(tile: &str, job: &str, limit_ms: u64, input: Option<String>, now: Time) -> Self {
        let run = Run {
            id: secrets::random_id(),
            widget: tile.to_owned(),
            job: job.to_owned(),
            state: State::Running,
            progress: None,
            note: None,
            message: None,
            message_said: None,
            started_at: now,
            ended_at: None,
            stopping: false,
            input,
            code: None,
            put_away: false,
        };
        Self { run, limit_ms }
    }

    /// Whether it counts as failed, as nothing was heard of it until now.
    pub fn is_due(&self, now: Time) -> bool {
        self.due().is_some_and(|due| due <= now)
    }

    pub fn stops(&mut self) {
        self.run.stopping = true;
    }

    pub fn goes_on(&mut self, progress: Option<f64>, note: Option<String>) {
        self.run.progress = progress.or(self.run.progress);
        if let Some(note) = note {
            self.run.note = one_line(&note, NOTE);
        }
    }

    /// Keeps that it is over, and forgets the oldest runs of the same job.
    pub fn ends(mut self, own: &Own<'_>, End { state, message, code }: End) -> Answer<Self> {
        if state == State::Done {
            self.run.progress = Some(1.0);
        }
        let (message, said) = message.map(|Sentence { text, said }| (text, said)).unzip();
        self.run = Run { state, message, message_said: said.flatten(), code, ended_at: Some(own.now()), stopping: false, ..self.run };
        own.put(&self)?;
        let over: Vec<_> = own.all::<Self>()?.into_iter().map(|kept| kept.run).filter(|run| run.widget == self.run.widget && run.job == self.run.job && !run.is_going()).collect();
        for run in over.iter().rev().skip(KEPT) {
            own.delete::<Self>(&run.id)?;
        }
        Ok(self)
    }

    /// How it ends when nothing is heard of it until its limit is over.
    pub fn is_lost(&self) -> End {
        let ms = self.limit_ms;
        let message = if ms >= HOUR && ms.is_multiple_of(HOUR) { say!("jobs.no_end_hours", n = ms / HOUR) } else { say!("jobs.no_end_minutes", n = (ms + 30_000) / 60_000) };
        End { state: State::Failed, message: Some(message), code: None }
    }
}

impl End {
    /// Nobody is there whom it could be told to.
    pub fn stopped_offline() -> Self {
        Self { state: State::Stopped, message: Some(say!("jobs.stopped_offline")), code: None }
    }
}

impl Report {
    pub async fn read(sent: Sent, most: usize) -> Answer<Self> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Body {
            progress: Option<f64>,
            note: Option<String>,
            done: Option<bool>,
            stopped: Option<bool>,
            ok: Option<bool>,
            message: Option<String>,
            #[serde(default)]
            message_said: Value,
            code: Option<Why>,
        }
        let wrong = || Refusal::invalid("invalid_body", "an event is { \"progress\", \"note\" }, { \"done\": true, \"ok\", \"message\" } or { \"stopped\": true }");
        let body: Body = read_json(&sent.bytes(most).await?, "invalid_body")?;
        if [&body.note, &body.message].into_iter().flatten().any(|text| text::units(text) > SENT) || body.progress.is_some_and(|progress| !(0.0..=1.0).contains(&progress)) {
            return Err(wrong());
        }
        let last_words = |message: Option<String>| {
            let sent = message.unwrap_or_default();
            // Words that were cut are not what their code says.
            one_line(&sent, MESSAGE).map(|text| Sentence { said: Said::from_outside(&body.message_said).filter(|_| text == sent), text })
        };
        Ok(match body {
            Body { done: None, stopped: None, ok: None, message: None, message_said: Value::Null, code: None, progress, note } if progress.is_some() || note.is_some() => {
                Self::Going { progress, note }
            }
            Body { done: Some(true), ok: Some(ok), stopped: None, progress: None, note: None, code, message, .. } => {
                let state = if ok { State::Done } else { State::Failed };
                Self::Ended(End { state, message: last_words(message), code: code.filter(|_| !ok) })
            }
            Body { stopped: Some(true), done: None, ok: None, progress: None, note: None, code: None, message, .. } => {
                Self::Ended(End { state: State::Stopped, message: Some(last_words(message).unwrap_or_else(|| say!("jobs.stopped"))), code: None })
            }
            _ => return Err(wrong()),
        })
    }
}

fn one_line(text: &str, most: usize) -> Option<String> {
    Some(text::one_line(text, most)).filter(|text| !text.is_empty())
}
