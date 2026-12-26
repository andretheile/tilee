//! Who does something to Today: a person on the page, or something that acts for them.

use axum::http::{HeaderMap, header};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_chat::{Chat, Conversation, Status};
use tilee_kit::{Account, Answer, By, Caller, Kit, RunKind};

/// Who put something into Today.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "NowActor")]
pub(crate) enum Actor {
    User,
    /// In a chat, or an app that the person let in, which may do what the assistant may.
    Assistant,
    Builder,
    Routine,
    /// Something else in the workspace, such as a tile's script.
    Script,
}

impl Actor {
    /// Whoever comes with a request. In a hub without accounts the page says where it is from, and whoever does not is
    /// the agent that works in the folder.
    pub fn of(caller: &Caller, headers: &HeaderMap, kit: &Kit) -> Self {
        match &caller.by {
            By::Session { .. } => Self::User,
            By::Local if is_page(headers, kit) => Self::User,
            By::Local => Self::Builder,
            By::App { .. } => Self::Assistant,
            By::Workspace { .. } | By::Connector { .. } => Self::Script,
            By::Run(run) => match run.kind {
                RunKind::Builder => Self::Builder,
                RunKind::Assistant => Self::Assistant,
                RunKind::Routine(_) => Self::Routine,
            },
        }
    }

    /// Whether it does the assistant's own, in a chat or for a routine.
    pub(crate) fn is_assistant(self) -> bool {
        matches!(self, Self::Assistant | Self::Routine)
    }

    /// The same, where a workspace comes with one token for its scripts and for what its agent does by hand: while its
    /// builder is at work, it is taken for that one.
    pub(crate) fn or_builder(self, chat: &Chat, own: &Account<'_>) -> Answer<Self> {
        let builds = || Ok::<_, tilee_kit::Refusal>(chat.underway(own)?.iter().any(|run| run.status == Status::Running && run.conversation == Conversation::Builder));
        Ok(if self == Self::Script && builds()? { Self::Builder } else { self })
    }
}

fn is_page(headers: &HeaderMap, kit: &Kit) -> bool {
    headers.get(header::ORIGIN).is_some_and(|origin| *origin == kit.settings.origin.as_str())
}
