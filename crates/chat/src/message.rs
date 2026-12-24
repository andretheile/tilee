use serde::{Deserialize, Serialize};
use tilee_kit::Time;
use tilee_kit::secrets::random;
use tilee_rules::said::{Said, Sentence};

use crate::conversation::Conversation;
use crate::run::{RoutineRef, Run};

/// Something said in a conversation, as it is kept and as a page gets it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub id: String,
    pub conversation: Conversation,
    role: Role,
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
    routine: Option<RoutineRef>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Notice,
}

/// What a notice of the hub's in a conversation is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Notice {
    /// A new conversation begins here.
    Conversation,
    /// The run ended before its answer, because somebody wanted it so.
    Cancelled,
    Welcome,
    Workspace,
}

impl Message {
    pub fn by_person(conversation: Conversation, text: String, run: String, now: Time) -> Self {
        Self { id: new_id(), conversation, role: Role::User, notice: None, text, text_said: None, at: now, run: Some(run), routine: None }
    }

    pub fn notice(conversation: Conversation, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { id: new_id(), conversation, role: Role::Notice, notice: Some(about), text: sentence.text, text_said: sentence.said, at: now, run: None, routine: None }
    }

    /// The same, about a run, in its conversation.
    pub fn about(run: &Run, about: Notice, sentence: Sentence, now: Time) -> Self {
        Self { run: Some(run.id.clone()), routine: run.routine.clone(), ..Self::notice(run.conversation.clone(), about, sentence, now) }
    }
}

fn new_id() -> String {
    format!("msg_{}", random::<12>())
}
