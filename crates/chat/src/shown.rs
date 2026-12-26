//! What pages get of the chat where that is no type here, as it is put together from what is kept: these say its form
//! for the page, and the tests compare every answer with what its route says.

#![expect(dead_code, reason = "they only say so to the page")]

use schemars::JsonSchema;

use crate::conversation::Conversation;
use crate::given::Addressed;
use crate::going::SoFar;
use crate::message::Message;
use crate::run::{Run, Waiting};

/// A message, with what is looked up whenever it is shown.
#[derive(JsonSchema)]
#[schemars(rename = "ChatMessage")]
pub(crate) struct MessageShown {
    #[schemars(flatten)]
    message: Message,
    /// The files that its text names, which an agent gave.
    #[schemars(skip_serializing_if = "Option::is_none")]
    files: Option<Vec<Addressed<'static>>>,
}

/// A run that goes, with what it said and did so far.
#[derive(JsonSchema)]
#[schemars(rename = "CurrentRun")]
struct Current {
    #[schemars(flatten)]
    run: Run,
    #[schemars(flatten)]
    so_far: SoFar,
}

/// A conversation, as a page opens it.
#[derive(JsonSchema)]
#[schemars(rename = "Chat")]
pub(crate) struct Opened {
    conversation: Conversation,
    /// The last ones, the oldest first.
    messages: Vec<MessageShown>,
    run: Option<Current>,
    #[schemars(flatten)]
    waiting: Waiting,
}

/// What came of a message: a run that answers it, or a notice with which the hub did.
#[derive(JsonSchema)]
#[schemars(rename = "MessageTaken", untagged)]
pub(crate) enum Taken {
    Run { message: Box<MessageShown>, run: Box<Run> },
    Hub { message: Box<MessageShown>, notice: Box<MessageShown>, run: () },
}

/// The notice from which on a new conversation goes.
#[derive(JsonSchema)]
#[schemars(rename = "ChatBegunAnew")]
pub(crate) struct Anew {
    message: MessageShown,
}
