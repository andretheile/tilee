//! What is kept of a chat about a tile. It belongs to the chat, but for its topic in the person's chat with the bot, which
//! is asked for, made and followed here.

use serde::{Deserialize, Serialize};
use tilee_kit::{Record, Time, secrets};
use tilee_rules::names::TileName;
use tilee_rules::text;

/// How long a title may be.
const TITLE: usize = 60;

/// A chat with the assistant about one tile, or about a folder and its tiles. It stays when its tile leaves the board, which
/// may come back.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileChat {
    /// The tile's name, or the folder's.
    #[serde(rename = "widget")]
    pub tile: TileName,
    /// Another one each time that it is opened, so that what was begun for one is never taken for the next.
    pub id: String,
    pub title: String,
    pub created_at: Time,
    /// Its topic in the person's chat with the bot, once there is one.
    pub(crate) thread_id: Option<i64>,
    /// While there is none: from when on the person is asked for one, or it is made once they said yes. `None` when they
    /// were asked, or have no chat with the bot.
    pub(crate) topic_from: Option<Time>,
    /// Whether the person wants a topic for it, once they said so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) topic_wanted: Option<bool>,
    /// Who was told last which tile it is about: an agent, and the chat's session, which each agent has one of its own for.
    pub introduced_session: Option<String>,
}

impl TileChat {
    /// One that is opened now. Somebody else may have written the title.
    #[must_use]
    pub fn new(tile: TileName, title: &str, now: Time) -> Self {
        let title = text::spaced(title, |c| text::is_control_or_invisible(c) || text::is_space(c));
        let title = text::trim(text::first(text::trim(&title), TITLE)).to_owned();
        let title = if title.is_empty() { tile.to_string() } else { title };
        Self { tile, id: format!("tc_{}", secrets::random::<9>()), title, created_at: now, thread_id: None, topic_from: Some(now), topic_wanted: None, introduced_session: None }
    }
}

impl Record for TileChat {
    const KIND: &'static str = "tile-chat";

    fn id(&self) -> &str {
        &self.tile
    }

    fn due(&self) -> Option<Time> {
        if self.thread_id.is_none() { self.topic_from } else { None }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn it_is_kept_as_it_always_was() {
        let kept = json!({
            "widget": "plants", "id": "tc_0123456789ab", "title": "Plants", "createdAt": "2026-12-24T08:00:00.000Z",
            "threadId": null, "topicFrom": "2026-12-24T08:00:00.000Z", "introducedSession": null,
        });
        let chat: TileChat = serde_json::from_value(kept.clone()).unwrap();
        assert_eq!((chat.id(), chat.due()), ("plants", Some(chat.created_at)));
        assert_eq!(json!(chat), kept);
        let mut decided = kept;
        (decided["topicFrom"], decided["topicWanted"]) = (json!(null), json!(false));
        let chat: TileChat = serde_json::from_value(decided.clone()).unwrap();
        assert_eq!((chat.due(), json!(chat)), (None, decided));
    }

    #[test]
    fn its_title_is_one_line() {
        let chat = |title: &str| TileChat::new(TileName::try_from("plants".to_owned()).unwrap(), title, Time(0)).title;
        assert_eq!([chat(" My\u{200b}\n\nplants "), chat("\u{202e} \n"), chat(&"ä".repeat(70))], ["My plants".to_owned(), "plants".to_owned(), "ä".repeat(60)]);
    }
}
