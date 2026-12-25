use serde::{Deserialize, Serialize};
use tilee_kit::secrets::random;
use tilee_kit::{Account, Answer, RunKind, Time};
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, Sentence};
use tilee_storage::Json;

use crate::conversation::{Conversation, Mode};
use crate::message::{Message, Under};
use crate::settings::Setting;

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

impl Run {
    /// One of which nothing is left but the message that it answered. Nobody asks how it went any longer.
    pub(crate) fn forgotten(id: String, conversation: Conversation) -> Self {
        let agent = Agent::Claude.as_str().to_owned();
        Self { id, conversation, origin: Origin::Chat, status: Status::Done, agent, started_at: None, ended_at: None, error: None, routine: None, internet: None }
    }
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
    pub session: String,
    pub starts_session: bool,
    pub taken_at: Time,
    /// Its message goes to the agent as it is: a command of the agent's own, or a skill of the person's.
    pub raw: bool,
    /// Who sent its message for a page account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sent_by: Option<String>,
    /// What a routine asks the agent for, until the run goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// It may end without a word.
    #[serde(default)]
    pub quiet: bool,
    /// What it was started with.
    #[serde(default, flatten)]
    pub setting: Setting,
    /// The hash of its token, while it goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// What it has for the space under its answer so far.
    pub under: Under,
    /// How many times it told the person something away from the board.
    pub told: u32,
}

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
            setting: Setting::default(),
            token: None,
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
            setting: Setting::default(),
            token: None,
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

    /// Whom it is for: who sent its message, or whose account it is.
    pub fn person(&self, account: &str) -> String {
        self.sent_by.as_deref().unwrap_or(account).to_owned()
    }

    /// As its token says what it is.
    pub fn kind(&self) -> RunKind {
        match &self.run {
            Run { routine: Some(routine), .. } => RunKind::Routine(routine.id.as_str().into()),
            Run { conversation: Conversation::Builder, .. } => RunKind::Builder,
            _ => RunKind::Assistant,
        }
    }
}

pub(crate) fn new_id() -> String {
    format!("run_{}", random::<12>())
}

/// The runs of an account that wait or go, the first asked for first, each with the message that it answers.
pub(crate) struct Underway(Vec<(Kept, Option<Message>)>);

impl Underway {
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        Ok(Self::read(own.underway()?))
    }

    /// One that cannot be read is passed over, so that it holds up no other.
    pub fn read(stored: Vec<tilee_storage::Underway>) -> Self {
        let read = |one: tilee_storage::Underway| Some((one.run.read().ok()?, one.message.map(|message| message.read()).transpose().ok()?));
        Self(stored.into_iter().filter_map(read).collect())
    }

    pub fn take(self, id: &str) -> Option<(Kept, Option<Message>)> {
        self.0.into_iter().find(|(one, _)| one.run.id == id)
    }

    /// The same, of one that goes.
    pub fn take_going(self, id: &str) -> Option<(Kept, Option<Message>)> {
        self.take(id).filter(|(one, _)| one.run.status == Status::Running)
    }

    pub fn all(self) -> impl Iterator<Item = Kept> {
        self.0.into_iter().map(|(one, _)| one)
    }

    /// Those that wait and go in a conversation.
    pub fn all_in(self, conversation: &Conversation) -> impl Iterator<Item = Kept> {
        self.all().filter(move |one| one.run.conversation == *conversation)
    }

    /// Those that go.
    pub fn going(self) -> impl Iterator<Item = Kept> {
        self.all().filter(|one| one.run.status == Status::Running)
    }

    /// The one that goes in a conversation.
    pub fn going_in(&self, conversation: &Conversation) -> Option<&Run> {
        self.runs().find(|run| run.status == Status::Running && run.conversation == *conversation)
    }

    /// Whose turn it is: the first that waits, unless one goes.
    pub fn next(self, mode: Mode) -> Option<(Kept, Option<Message>)> {
        if self.runs().any(|run| run.status == Status::Running && run.conversation.mode() == mode) {
            return None;
        }
        self.0.into_iter().find(|(one, _)| one.run.conversation.mode() == mode)
    }

    pub fn waiting_in(&self, mode: Mode) -> usize {
        self.waiting(|run| run.conversation.mode() == mode)
    }

    /// How many wait, as a page of the conversation shows it: in it, and in the queue it shares with others.
    pub fn shown(&self, conversation: &Conversation) -> Waiting {
        Waiting { queued: self.waiting(|run| run.conversation == *conversation), queued_in_mode: self.waiting_in(conversation.mode()) }
    }

    fn waiting(&self, which: impl Fn(&Run) -> bool) -> usize {
        self.runs().filter(|run| run.status == Status::Queued && which(run)).count()
    }

    fn runs(&self) -> impl Iterator<Item = &Run> {
        self.0.iter().map(|(one, _)| &one.run)
    }
}

impl IntoIterator for Underway {
    type Item = Run;
    type IntoIter = std::iter::Map<std::vec::IntoIter<(Kept, Option<Message>)>, fn((Kept, Option<Message>)) -> Run>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.into_iter().map(|(one, _)| one.run)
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
