//! The server's Telegram bot: what people write to it, and what is said to them.
//!
//! - The hub asks Telegram for what came ([`Bot::listen`]) and never gives it an address of its own.
//! - The bot's token is read from its file for each request, and is in no error and no line of the log.
//! - An assistant's text goes out as the text a person reads and the places in it that are bold or a link.
//!   Telegram never reads marks in it, so a text can break no message.
//! - What Telegram did not do is told as what may be done about it ([`Undone`]): after a request that may have
//!   arrived, asking again could say something twice.

mod api;
mod heard;

use std::path::PathBuf;
use std::sync::Arc;

use aws_lc_rs::rand;
use bytes::Bytes;
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::{markdown, text};
use tokio::sync::Mutex;
use url::Url;

use crate::connect::Net;
use api::Api;
pub use api::{BotFailure, NoToken, Undone};
pub use heard::{Came, FromPerson, Heard, Listening, Press, TheirFile, Update};

/// The longest name that a topic may have.
const TOPIC_NAME_MOST: usize = 128;
/// Telegram takes pictures up to here as photos; others are files to it.
const PHOTO_MOST: usize = 10 * 1024 * 1024;

pub struct BotSettings {
    pub token_file: PathBuf,
    /// Where Telegram is, or its stand-in.
    pub url: Url,
    /// The largest file that a person may send, in bytes.
    pub file_most: usize,
}

/// The bot. A copy of it is the same one.
#[derive(Clone)]
pub struct Bot(Arc<Inner>);

struct Inner {
    api: Api,
    file_most: usize,
    log: Log,
    /// Held while a file is fetched, so that there is one in memory at most.
    fetching: Mutex<()>,
}

/// Where something is said: a chat, or a topic of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub chat: i64,
    pub topic: Option<i64>,
}

/// What is said.
#[derive(Clone, Copy, Debug)]
pub enum Words<'a> {
    /// As it is.
    Plain(&'a str),
    /// An assistant's Markdown, below a line that is none.
    Markdown { heading: Option<&'a str>, text: &'a str },
    /// As it is, with rows of buttons below.
    Buttons { text: &'a str, rows: &'a [Vec<Button>] },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Button {
    pub label: String,
    /// What a press on it brings, of 64 bytes at most.
    pub data: String,
}

/// A file for a person.
#[derive(Clone, Copy, Debug)]
pub struct OurFile<'a> {
    pub name: &'a str,
    pub kind: &'a str,
    pub bytes: &'a [u8],
    /// The width and height of a picture that does not move.
    pub still: Option<(u32, u32)>,
}

impl Bot {
    /// Fails when the file has no token now. One that is lost later is a failure of each request.
    pub fn new(settings: BotSettings, net: Net, log: Log) -> Result<Self, NoToken> {
        let BotSettings { token_file, url, file_most } = settings;
        let api = Api { token_file, url, net };
        api.token()?;
        Ok(Self(Arc::new(Inner { api, file_most, log, fetching: Mutex::default() })))
    }

    /// Hears what people write to the bot. Telegram takes one listener at a time.
    pub fn listen(&self) -> Listening {
        Listening::new(self.clone())
    }

    /// Says something. Words that Telegram does not take with what is bold in them go without it.
    pub async fn say(&self, place: Place, words: Words<'_>) -> Result<(), BotFailure> {
        let mut message = message(place, words);
        let said = self.call("sendMessage", &message).await;
        match said {
            Err(failure)
                if failure.status == Some(400) && failure.undone == Undone::Refused && message.as_object_mut().is_some_and(|message| message.remove("entities").is_some()) =>
            {
                self.0.log.warn("telegram.entities-refused", &[("reason", &failure)]);
                self.call("sendMessage", &message).await?;
            }
            said => _ = said?,
        }
        Ok(())
    }

    /// Gives a file: a picture as a photo where Telegram takes it as one.
    pub async fn give(&self, place: Place, file: OurFile<'_>) -> Result<(), BotFailure> {
        if is_photo(&file) {
            match self.upload("sendPhoto", "photo", place, file).await {
                // Telegram has a measure of its own of what a photo is.
                Err(failure) if failure.status == Some(400) && failure.undone == Undone::Refused => {}
                given => return given,
            }
        }
        self.upload("sendDocument", "document", place, file).await
    }

    /// The file that a person sent.
    pub async fn fetch(&self, file: &TheirFile) -> Result<Bytes, BotFailure> {
        let most = self.0.file_most;
        let too_large = |size: Option<u64>| size.is_some_and(|size| size > most as u64);
        if too_large(file.size) {
            return Err(BotFailure::too_large());
        }
        let _one = self.0.fetching.lock().await;
        let found = self.call("getFile", &json!({ "file_id": file.id })).await?;
        if too_large(found["file_size"].as_u64()) {
            return Err(BotFailure::too_large());
        }
        self.0.api.file(found["file_path"].as_str().ok_or_else(|| BotFailure::invalid("getFile"))?, most).await
    }

    /// Answers a press on a button: `said` for a moment on the person's screen, and with `now` the message
    /// it was under says something else from now on.
    pub async fn answer(&self, press: &Press, said: &str, now: Option<Words<'_>>) -> Result<(), BotFailure> {
        let on_screen = async {
            let mut answer = json!({ "callback_query_id": press.id });
            if !said.is_empty() {
                answer["text"] = said.into();
            }
            self.call("answerCallbackQuery", &answer).await
        };
        let Some(now) = now else { return on_screen.await.map(drop) };
        let mut message = message(Place { chat: press.chat, topic: None }, now);
        message["message_id"] = press.message.into();
        // The message says what counts, also when nothing came on the screen.
        match tokio::join!(on_screen, self.call("editMessageText", &message)).1 {
            // The same answer again: the message says it already.
            Err(failure) if failure.undone == Undone::Refused && failure.detail.to_ascii_lowercase().contains("not modified") => Ok(()),
            edited => edited.map(drop),
        }
    }

    /// Makes a topic in a chat and tells its number. When the answer is lost, there may be one that nobody uses.
    pub async fn open_topic(&self, chat: i64, name: &str) -> Result<i64, BotFailure> {
        let topic = self.call("createForumTopic", &json!({ "chat_id": chat, "name": text::first(name, TOPIC_NAME_MOST) })).await?;
        number(&topic["message_thread_id"]).ok_or_else(|| BotFailure::invalid("createForumTopic"))
    }

    pub async fn rename_topic(&self, chat: i64, topic: i64, name: &str) -> Result<(), BotFailure> {
        let topic = json!({ "chat_id": chat, "message_thread_id": topic, "name": text::first(name, TOPIC_NAME_MOST) });
        self.call("editForumTopic", &topic).await.map(drop)
    }

    /// Deletes a topic with everything in it.
    pub async fn delete_topic(&self, chat: i64, topic: i64) -> Result<(), BotFailure> {
        self.call("deleteForumTopic", &json!({ "chat_id": chat, "message_thread_id": topic })).await.map(drop)
    }

    async fn call(&self, method: &str, parameters: &Value) -> Result<Value, BotFailure> {
        self.0.api.call(method, parameters).await
    }

    async fn upload(&self, method: &str, field: &str, place: Place, file: OurFile<'_>) -> Result<(), BotFailure> {
        let mut mark = [0; 16];
        rand::fill(&mut mark).map_err(|_| BotFailure::invalid("random"))?;
        let mark = format!("tilee-{:032x}", u128::from_be_bytes(mark));
        let form = form(&mark, field, place, file);
        self.0.api.upload(method, &format!("multipart/form-data; boundary={mark}"), form).await.map(drop)
    }
}

/// A message as `sendMessage` takes it, with no preview of what is linked in it.
fn message(place: Place, words: Words<'_>) -> Value {
    let mut message = json!({ "chat_id": place.chat, "link_preview_options": { "is_disabled": true } });
    if let Some(topic) = place.topic {
        message["message_thread_id"] = topic.into();
    }
    match words {
        Words::Plain(text) => message["text"] = text.into(),
        Words::Markdown { heading, text } => {
            let heading = heading.map(|heading| format!("{}\n", text::spaced(heading, |c| c == '\r' || c == '\n'))).unwrap_or_default();
            let mut read = markdown::formatted(text);
            for entity in &mut read.entities {
                entity.offset += text::units(&heading);
            }
            message["text"] = (heading + &read.text).into();
            if !read.entities.is_empty() {
                message["entities"] = json!(read.entities);
            }
        }
        Words::Buttons { text, rows } => {
            let button = |button: &Button| json!({ "text": button.label, "callback_data": button.data });
            let rows: Vec<Vec<_>> = rows.iter().map(|row| row.iter().map(button).collect()).collect();
            message["text"] = text.into();
            message["reply_markup"] = json!({ "inline_keyboard": rows });
        }
    }
    message
}

/// Whether Telegram takes a file as a photo: a still picture of a kind it knows, not too large, not too long
/// and not too narrow.
fn is_photo(file: &OurFile<'_>) -> bool {
    let Some((width, height)) = file.still.filter(|_| matches!(file.kind, "image/png" | "image/jpeg" | "image/webp")) else { return false };
    let (long, short) = (u64::from(width.max(height)), u64::from(width.min(height)));
    file.bytes.len() <= PHOTO_MOST && short > 0 && long + short <= 10_000 && long <= 20 * short
}

/// The parts of an upload (RFC 7578), the names in it written as browsers write them.
fn form(mark: &str, field: &str, place: Place, file: OurFile<'_>) -> Vec<u8> {
    let part = |name: &str, value: i64| format!("--{mark}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n");
    let mut form = part("chat_id", place.chat);
    if let Some(topic) = place.topic {
        form += &part("message_thread_id", topic);
    }
    let name = file.name.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A");
    let kind = text::spaced(file.kind, char::is_control);
    form += &format!("--{mark}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{name}\"\r\nContent-Type: {kind}\r\n\r\n");
    let mut form = form.into_bytes();
    form.reserve_exact(file.bytes.len() + mark.len() + 8);
    form.extend_from_slice(file.bytes);
    form.extend_from_slice(format!("\r\n--{mark}--\r\n").as_bytes());
    form
}

/// The number of a topic or a message, which is above zero.
fn number(value: &Value) -> Option<i64> {
    value.as_i64().filter(|number| *number > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_a_photo_where_telegram_takes_it() {
        let photo = |kind, still, size| is_photo(&OurFile { name: "a", kind, bytes: &vec![0; size], still });
        assert!(photo("image/png", Some((100, 100)), 10));
        assert!(photo("image/webp", Some((2000, 100)), PHOTO_MOST));
        assert!(!photo("image/webp", Some((2001, 100)), 10));
        assert!(!photo("image/png", Some((100, 100)), PHOTO_MOST + 1));
        assert!(photo("image/jpeg", Some((5000, 5000)), 10));
        assert!(!photo("image/jpeg", Some((5001, 5000)), 10));
        assert!(!photo("image/jpeg", Some((u32::MAX, u32::MAX)), 10));
        assert!(!photo("image/png", Some((0, 0)), 10));
        assert!(!photo("image/png", None, 10));
        assert!(!photo("image/gif", Some((100, 100)), 10));
    }

    #[test]
    fn a_heading_moves_what_is_bold_below_it() {
        let place = Place { chat: 7, topic: Some(9) };
        let message = message(place, Words::Markdown { heading: Some("Müsli 🥣\nmore"), text: "It is **ready**." });
        assert_eq!(message["text"], "Müsli 🥣 more\nIt is ready.");
        assert_eq!(message["entities"], json!([{ "type": "bold", "offset": 20, "length": 5 }]));
        assert_eq!((&message["chat_id"], &message["message_thread_id"]), (&json!(7), &json!(9)));
        assert_eq!(message["parse_mode"], Value::Null);
    }
}
