use serde::{Deserialize, Serialize};
use tilee_kit::Time;
use tilee_kit::secrets::random;
use tilee_rules::names::TileName;
use tilee_rules::said::{HUB, Part, Said, Sentence};

use crate::conversation::Conversation;
use crate::run::{RoutineRef, Run};

/// Something said in a conversation, as it is kept and as a page gets it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub id: String,
    pub conversation: Conversation,
    pub role: Role,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    notice: Option<Notice>,
    pub text: String,
    /// The code of `text`, where it is the hub's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_said: Option<Said>,
    pub at: Time,
    /// The run it started, or that it is about.
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<RoutineRef>,
    /// What a person's message came by, when it was not typed on the board.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    /// The name of the app that a person's message came through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// The files that a person sent with it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    /// The model that answered, where the agent says it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    /// What the person could write now, on the hub's own greeting.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    suggestions: Vec<String>,
    /// Their codes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    suggestions_said: Vec<Said>,
    #[serde(flatten)]
    pub under: Under,
}

/// A file that goes with a message. What it holds is with the hub until the workspace has it.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// As the browser named it.
    #[serde(rename = "type")]
    pub kind: String,
    /// A small picture of it, which the page made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Role {
    User,
    Agent,
    Notice,
}

/// What stands under an agent's answer besides its text.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Under {
    /// What the assistant proposes for the builder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<Suggestion>,
    /// The ideas of the gallery that the builder offers instead of building.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub offers: Vec<OfferCard>,
    /// The tiles whose copy for others the builder made or changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub prepared: Vec<TileName>,
    /// The tiles that the builder changed while they were in the gallery, without those of `prepared`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_offered: Vec<TileName>,
    /// The tiles whose instructions for the assistant the builder changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub playbooks: Vec<TileName>,
    /// What the person would likely say next, each a message as it stands.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next: Vec<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Suggestion {
    pub request: String,
}

/// An idea of the gallery with a sentence of the builder's on how well it fits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OfferCard {
    pub entry: String,
    pub sentence: String,
}

/// What a notice of the hub's in a conversation is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Notice {
    /// A new conversation begins here.
    Conversation,
    /// What came of a command that the hub answers itself.
    Command,
    /// The run ended before its answer, because somebody wanted it so.
    Cancelled,
    Failed,
    /// It did not begin, as its agent may not now.
    Unavailable,
    /// Its agent is signed out.
    Auth,
    /// The agent is signed in again.
    SignedIn,
    /// Another agent answers now, as the one before was signed out.
    Agent,
    /// It had another level of internet than was chosen.
    Internet,
    /// Its agent did not take the model or the thinking level that was chosen.
    Model,
    /// Files that came with a message did not go with it, as they had waited too long.
    Attachment,
    /// The assistant changed what it may not, which was put back.
    Reverted,
    /// It proposes a routine, or a change of one.
    Routine,
    Welcome,
    Workspace,
}

impl Message {
    /// `run` answers it, or the hub itself does.
    pub fn by_person(conversation: Conversation, text: String, run: Option<String>, now: Time) -> Self {
        Self { run, ..Self::of(Role::User, conversation, Sentence::plain(text), now) }
    }

    pub fn notice(conversation: Conversation, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { notice: Some(about), ..Self::of(Role::Notice, conversation, sentence, now) }
    }

    /// The same, about a run, in its conversation.
    pub fn about(run: &Run, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { run: Some(run.id.clone()), routine: run.routine.clone(), ..Self::notice(run.conversation.clone(), about, sentence, now) }
    }

    /// What the run's agent answers, or the hub in its place.
    pub fn answer(run: &Run, words: Sentence, under: Under, model: Option<String>, now: Time) -> Self {
        Self { run: Some(run.id.clone()), routine: run.routine.clone(), under, model, ..Self::of(Role::Agent, run.conversation.clone(), words, now) }
    }

    fn of(role: Role, conversation: Conversation, words: Sentence, now: Time) -> Self {
        Self {
            id: new_id(),
            conversation,
            role,
            notice: None,
            text: words.text,
            text_said: words.said,
            at: now,
            run: None,
            routine: None,
            channel: None,
            app: None,
            attachments: Vec::new(),
            model: None,
            suggestions: Vec::new(),
            suggestions_said: Vec::new(),
            under: Under::default(),
        }
    }

    pub fn suggests<const N: usize>(&mut self, what: [Sentence; N]) {
        let (texts, codes): (Vec<_>, Vec<_>) = what.into_iter().map(|sentence| (sentence.text, sentence.said)).unzip();
        (self.suggestions, self.suggestions_said) = (texts, codes.into_iter().flatten().collect());
    }
}

/// Of several sentences that are alike, the one whose code ends in `which`.
pub(crate) fn one_of<const N: usize>(code: &str, which: &str, values: [(&str, Part); N]) -> Sentence {
    HUB.code(&format!("{code}.{which}")).expect("there is one for each").say(values)
}

fn new_id() -> String {
    format!("msg_{}", random::<12>())
}
