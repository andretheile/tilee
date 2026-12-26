use std::fmt;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_rules::names::TileName;

/// Where a person and an agent write to each other. Each has messages of its own, and an agent session that remembers
/// what was said in it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
pub enum Conversation {
    /// The one with the assistant of the board.
    #[default]
    Assistant,
    /// The one with the builder, who makes and changes tiles.
    Builder,
    /// The one with the assistant about a tile, or a folder and its tiles.
    Tile(TileName),
}

#[derive(Debug, thiserror::Error)]
#[error(r#"conversation is "assistant", "builder" or "assistant:<widget>" of a tile chat"#)]
pub struct NoConversation;

/// Whose work a run is. An account has one run of each at a time, and one queue for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum Mode {
    Assistant,
    Builder,
}

impl Conversation {
    pub fn mode(&self) -> Mode {
        match self {
            Self::Builder => Mode::Builder,
            Self::Assistant | Self::Tile(_) => Mode::Assistant,
        }
    }

    /// The tile that it is about.
    pub(crate) fn tile(&self) -> Option<&TileName> {
        if let Self::Tile(tile) = self { Some(tile) } else { None }
    }
}

impl TryFrom<String> for Conversation {
    type Error = NoConversation;

    fn try_from(name: String) -> Result<Self, NoConversation> {
        match name.as_str() {
            "assistant" => Ok(Self::Assistant),
            "builder" => Ok(Self::Builder),
            _ => name.strip_prefix("assistant:").and_then(|tile| tile.try_into().ok()).map(Self::Tile).ok_or(NoConversation),
        }
    }
}

impl From<Conversation> for String {
    fn from(conversation: Conversation) -> Self {
        conversation.to_string()
    }
}

impl fmt::Display for Conversation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Assistant => f.write_str("assistant"),
            Self::Builder => f.write_str("builder"),
            Self::Tile(tile) => write!(f, "assistant:{tile}"),
        }
    }
}
