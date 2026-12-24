use serde::{Deserialize, Serialize};
use tilee_kit::secrets::random;
use tilee_kit::{Account, Answer, Time};
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, Sentence};
use tilee_storage::Json;

use crate::conversation::{Conversation, Mode};
use crate::message::Message;

/// What an agent does once: it answers a message, or does a routine. This is what a page sees of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub conversation: Conversation,
    pub origin: Origin,
    pub status: Status,
    /// An old run may be of an agent that is offered no more.
    pub agent: String,
    pub started_at: Option<Time>,
    pub ended_at: Option<Time>,
    /// Why it did not end well.
    pub error: Option<RunError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<RoutineRef>,
    /// The assistant's alone: the builder always has all of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internet: Option<Internet>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Chat,
    Routine,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// It waits for its turn.
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// The agent is signed out.
    Auth,
    RateLimit,
    Timeout,
    Cancelled,
    Crash,
    /// The agent is paused, or its time is up.
    Unavailable,
}

/// The routine that a run does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RoutineRef {
    pub id: String,
    pub title: String,
}

/// How much internet a run was to have, and what its agent could give it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Internet {
    pub asked: Level,
    pub given: Option<Level>,
    /// Why it is another level.
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_said: Option<Said>,
}

impl RunError {
    pub(crate) fn new(kind: ErrorKind, sentence: Sentence) -> Self {
        Self { kind, message: sentence.text, message_said: sentence.said }
    }
}

/// A run as it is kept: beside what a page sees, what starts it and what its end needs.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Kept {
    #[serde(flatten)]
    pub run: Run,
    /// The message that it answers.
    message: Option<String>,
    /// The agent session it is in. The store names that of a conversation.
    session: String,
    starts_session: bool,
    taken_at: Time,
    /// Its message goes to the agent as it is: a command of the agent's own, or a skill of the person's.
    raw: bool,
    /// Who sent its message for a page account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sent_by: Option<String>,
    /// What a routine asks the agent for, until the run goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    /// It may end without a word.
    #[serde(default)]
    pub quiet: bool,
    under: Under,
    /// How many texts it sent to the person outside of the board.
    told: u32,
}

/// What stands under a run's answer besides its text.
#[derive(Default, Serialize, Deserialize)]
struct Under {}

impl Kept {
    /// The run that answers a message, as it begins to wait.
    pub fn answering(message: &Message, id: String, agent: &str, sent_by: Option<String>) -> Self {
        let run = Run {
            id,
            conversation: message.conversation.clone(),
            origin: Origin::Chat,
            status: Status::Queued,
            agent: agent.to_owned(),
            started_at: None,
            ended_at: None,
            error: None,
            routine: None,
            internet: None,
        };
        Self {
            run,
            message: Some(message.id.clone()),
            session: String::new(),
            starts_session: false,
            taken_at: message.at,
            raw: message.text.starts_with('/'),
            sent_by,
            prompt: None,
            quiet: false,
            under: Under::default(),
            told: 0,
        }
    }

    /// The run that does a routine. It has an agent session of its own every time, so that the conversation's does not
    /// grow with each.
    pub fn doing(routine: RoutineRef, prompt: String, quiet: bool, conversation: Conversation, agent: &str, now: Time) -> Self {
        Self {
            session: format!("routine:{}", routine.id),
            starts_session: true,
            taken_at: now,
            prompt: Some(prompt),
            quiet,
            message: None,
            raw: false,
            sent_by: None,
            under: Under::default(),
            told: 0,
            run: Run {
                id: new_id(),
                conversation,
                origin: Origin::Routine,
                status: Status::Queued,
                agent: agent.to_owned(),
                started_at: None,
                ended_at: None,
                error: None,
                routine: Some(routine),
                internet: None,
            },
        }
    }
}

pub(crate) fn new_id() -> String {
    format!("run_{}", random::<12>())
}

/// The runs of an account that wait or go, the first asked for first.
pub(crate) struct Underway(Vec<Kept>);

impl Underway {
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        Ok(Self(own.underway()?.iter().map(|one| one.run.read()).collect::<Result<_, _>>()?))
    }

    pub fn take(self, id: &str) -> Option<Kept> {
        self.0.into_iter().find(|one| one.run.id == id)
    }

    pub fn waiting_in(&self, mode: Mode) -> usize {
        self.waiting(|run| run.conversation.mode() == mode)
    }

    /// How many wait, as a page of the conversation shows it: in it, and in the queue it shares with others.
    pub fn shown(&self, conversation: &Conversation) -> Waiting {
        Waiting { queued: self.waiting(|run| run.conversation == *conversation), queued_in_mode: self.waiting_in(conversation.mode()) }
    }

    fn waiting(&self, which: impl Fn(&Run) -> bool) -> usize {
        self.0.iter().filter(|one| one.run.status == Status::Queued && which(&one.run)).count()
    }
}

impl IntoIterator for Underway {
    type Item = Run;
    type IntoIter = std::iter::Map<std::vec::IntoIter<Kept>, fn(Kept) -> Run>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.into_iter().map(|one| one.run)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Waiting {
    queued: usize,
    queued_in_mode: usize,
}

/// A run as a page sees it, of one that is kept.
pub(crate) fn shown(kept: &Json) -> Answer<Run> {
    Ok(kept.read()?)
}
