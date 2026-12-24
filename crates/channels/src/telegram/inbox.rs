//! What people wrote to their assistants, in `telegram_inbox`, from the step in which it came until the assistant has it. A
//! message is passed on under a key of its own, so that one which a hub had passed on when it ended is not done twice.

use std::fmt;
use std::str::Utf8Error;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};
use tilee_kit::{Answer, Everyone, Log, Refusal, Time};
use tilee_net::{Bot, FromPerson, TheirFile, Undone};
use tilee_rules::names::TileName;
use tilee_rules::{markdown, text};
use tilee_storage::{Result, State};
use tokio::time::sleep;

use super::pairing::chat_of;
use super::words::{MESSAGE, Says};
use super::{INBOX, Telegram};
use crate::links::Channel;
use crate::{TileChat, cut};

/// Of how many accounts a message is passed on at once.
const PLACES: usize = 20;
/// How many messages of one account may wait.
const WAITING: i64 = 10;
/// A message that comes so long after it was written is not acted on.
const LATE: i64 = 15 * 60_000;
/// How many characters of a file's name are kept.
const NAME: usize = 255;

/// Something that a person said to their assistant away from the board.
pub struct Said {
    pub account: Arc<str>,
    /// Another one for each message, and the same when it comes again.
    pub key: String,
    pub channel: Channel,
    /// The chat about a tile that it was said in, instead of the one with the board's assistant.
    pub tile: Option<TileName>,
    /// What they wrote, which may be nothing with a file.
    pub text: String,
    pub file: Option<SentFile>,
}

/// A file that a person sent. Nothing of it is here yet.
pub struct SentFile {
    bot: Bot,
    log: Log,
    account: Arc<str>,
    file: TheirFile,
    now: Time,
}

/// A file that a person sent, whole.
pub struct Fetched {
    /// As the person's device named it. Nothing but a label.
    pub name: String,
    /// Its type by its first bytes.
    pub kind: &'static str,
    pub bytes: Bytes,
}

impl SentFile {
    /// Gets it from where the person sent it: `too_large`, or `file_failed` when it cannot be had now.
    pub async fn fetch(self) -> Answer<Fetched> {
        let Self { bot, log, account, file, now } = self;
        let bytes = bot.fetch(&file).await.map_err(|failure| {
            if failure.undone == Undone::TooLarge {
                return Refusal::invalid("too_large", "the file is larger than a file may be");
            }
            log.warn("telegram.file-failed", &[("account", &format_args!("@{account}")), ("reason", &failure)]);
            Refusal::conflict("file_failed", "the file could not be fetched")
        })?;
        let (kind, ending) = kind_of(&bytes);
        let day = &now.to_string()[..10];
        let name = file.name.as_deref().map(|name| text::one_line(name, NAME)).filter(|name| !name.is_empty());
        Ok(Fetched { name: name.unwrap_or_else(|| format!("telegram-{}-{day}{ending}", file.kind)), kind, bytes })
    }
}

/// What a message is while it waits, as it always was.
#[derive(Serialize, Deserialize)]
struct Written {
    text: String,
    file: Option<TheirFile>,
    /// When it was written, in seconds.
    date: i64,
    /// It is neither text nor a file.
    unsupported: bool,
    /// The topic of the chat in which it was written.
    #[serde(skip_serializing_if = "Option::is_none")]
    thread: Option<i64>,
}

/// A message that is passed on now.
struct Passing {
    update: i64,
    account: Arc<str>,
    chat: i64,
    /// `None` for what cannot be read any more.
    written: Option<Written>,
    received_at: Time,
}

impl Passing {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let written: String = row.get("message")?;
        Ok(Self {
            update: row.get("update_id")?,
            account: row.get("user_id")?,
            chat: row.get::<_, String>("chat_id")?.parse().unwrap_or_default(),
            written: serde_json::from_str(&written).ok(),
            received_at: Time(row.get("received_at")?),
        })
    }
}

/// What becomes of a message.
enum Then {
    /// The person is told this, or nothing.
    Over(Option<Says>),
    /// The workspace is not there yet.
    Waits,
}

impl Telegram {
    /// Has somebody take what people say to their assistants, and answer what the person is told at once, as Markdown. Until
    /// then all of it waits.
    pub fn hears<F: Future<Output = Answer<Option<String>>> + Send + 'static>(self: &Arc<Self>, hears: impl Fn(Said) -> F + Send + Sync + 'static) {
        let (finds, passes, hears) = (Arc::clone(self), Arc::clone(self), Arc::new(hears));
        let next = move |places| {
            let this = Arc::clone(&finds);
            finds.shared.kit.look_at_all(move |everyone| Ok(this.next(everyone, places)?))
        };
        let each = move |passing| Arc::clone(&passes).pass(passing, Arc::clone(&hears));
        self.shared.kit.work.queue(INBOX, Duration::from_secs(5), PLACES, next, each).soon();
    }

    /// Puts a message among those that wait for their assistant.
    pub(super) fn receive(&self, everyone: &Everyone<'_>, account: &str, number: i64, message: &FromPerson) -> Result<()> {
        let waiting: i64 = everyone.db().prepare_cached("SELECT COUNT(*) FROM telegram_inbox WHERE user_id = ?")?.query_one([account], |row| row.get(0))?;
        if waiting >= WAITING {
            return self.reply(everyone, account, message.chat, message.topic, Says::Refused("queue_full".into()));
        }
        let now = everyone.now();
        let written = Written {
            // One more than there may be, so that it is still seen to be too long.
            text: text::first(&message.text, MESSAGE + 1).to_owned(),
            file: message.file.clone(),
            date: message.written.unwrap_or(now.0 / 1000),
            unsupported: message.something_else,
            thread: message.topic,
        };
        let mut waits = everyone.db().prepare_cached("INSERT INTO telegram_inbox (update_id, user_id, chat_id, message, received_at) VALUES (?, ?, ?, ?, ?)")?;
        waits.execute(params![number, account, message.chat.to_string(), serde_json::to_string(&written)?, now.0])?;
        self.soon(everyone, INBOX);
        Ok(())
    }

    /// The first message of each account, unless one of it is being passed on.
    fn next(&self, everyone: &Everyone<'_>, places: usize) -> Result<Vec<Passing>> {
        let mut busy = self.busy.lock().unwrap_or_else(PoisonError::into_inner);
        let mut first =
            everyone.db().prepare_cached("SELECT * FROM telegram_inbox WHERE update_id IN (SELECT MIN(update_id) FROM telegram_inbox GROUP BY user_id) ORDER BY update_id")?;
        let mut passing = Vec::new();
        for one in first.query_map([], Passing::read)? {
            let one = one?;
            if passing.len() < places && busy.insert(Arc::clone(&one.account)) {
                passing.push(one);
            }
        }
        Ok(passing)
    }

    async fn pass<F: Future<Output = Answer<Option<String>>> + Send>(self: Arc<Self>, passing: Passing, hears: Arc<impl Fn(Said) -> F + Send + Sync>) {
        let account = Arc::clone(&passing.account);
        let failed = |what: &'static str, why: &dyn fmt::Display| self.shared.kit.log.warn(what, &[("account", &format_args!("@{account}")), ("error", why)]);
        let says = match self.pass_on(&passing, &*hears).await {
            Ok(Then::Over(says)) => says,
            Ok(Then::Waits) => {
                let this = Arc::clone(&self);
                return self.shared.kit.work.stay(async move {
                    sleep(this.again).await;
                    this.is_free(&account);
                    this.shared.kit.work.soon(INBOX);
                });
            }
            Err(refusal) => {
                failed("telegram.message-failed", &refusal);
                Some(Says::Refused(refusal.code().to_owned()))
            }
        };
        let this = Arc::clone(&self);
        let over = self.shared.kit.change_all(move |everyone| {
            let was_there = everyone.db().prepare_cached("DELETE FROM telegram_inbox WHERE update_id = ?")?.execute([passing.update])? > 0;
            // Where the chat was unpaired meanwhile, nothing is said to it.
            if let Some(says) = says.filter(|_| was_there) {
                this.reply(everyone, &passing.account, passing.chat, passing.written.and_then(|written| written.thread), says)?;
            }
            Ok(())
        });
        if let Err(refusal) = over.await {
            failed("telegram.message-failed", &refusal);
        }
        self.is_free(&account);
    }

    fn is_free(&self, account: &str) {
        self.busy.lock().unwrap_or_else(PoisonError::into_inner).remove(account);
    }

    async fn pass_on<F: Future<Output = Answer<Option<String>>>>(&self, passing: &Passing, hears: impl Fn(Said) -> F) -> Answer<Then> {
        let Passing { update, account, chat, written: Some(written), received_at } = passing else { return Err(Refusal::impossible("a message that waits cannot be read")) };
        let kit = &self.shared.kit;
        let (whose, chat) = (Arc::clone(account), *chat);
        if !kit.look_at_all(move |everyone| Ok(chat_of(everyone, &whose)? == Some(chat) && everyone.state(&whose)? == State::Served)).await? {
            return Ok(Then::Over(None));
        }
        let say = |says| Ok(Then::Over(Some(says)));
        let written_at = Time(written.date.saturating_mul(1000));
        if received_at.0.saturating_sub(written_at.0) > LATE {
            return say(Says::Late(written_at.to_string()[11..16].to_owned()));
        }
        if written.unsupported {
            return say(Says::Unsupported);
        }
        let text = text::trim(&written.text);
        match command_of(text).as_deref() {
            Some("start") => return say(Says::Start),
            Some("model") => return say(Says::BoardOnly("/model")),
            Some("effort") => return say(Says::BoardOnly("/effort")),
            Some("web") => return say(Says::BoardOnly("/web")),
            _ => {}
        }
        let tile = match written.thread {
            None => None,
            topic => match kit.look(account, move |own| Ok(own.all::<TileChat>()?.into_iter().find(|chat| chat.thread_id == topic))).await? {
                Some(chat) => Some(chat.tile),
                None => return say(Says::UnknownTopic),
            },
        };
        if text.is_empty() && written.file.is_none() {
            return Ok(Then::Over(None));
        }
        if text::code_points(text) > MESSAGE {
            return say(Says::TooLong);
        }
        let file = written.file.clone().map(|file| SentFile { bot: self.bot.clone(), log: kit.log.clone(), account: Arc::clone(account), file, now: kit.clock.now() });
        let said = Said { account: Arc::clone(account), key: format!("telegram_{update}"), channel: Channel::Telegram, tile, text: text.to_owned(), file };
        match hears(said).await {
            Ok(None) => Ok(Then::Over(None)),
            Ok(Some(answer)) => {
                let whose = Arc::clone(account);
                let language = kit.look_at_all(move |everyone| Ok(everyone.language(&whose)?)).await?;
                say(Says::Answer(cut(&markdown::plain(&answer), language)))
            }
            Err(refusal) => match refusal.code() {
                "workspace_offline" if kit.clock.now() < *received_at + self.offline => Ok(Then::Waits),
                "unknown_tile_chat" => say(Says::UnknownTopic),
                "message_too_long" => say(Says::TooLong),
                _ if refusal.status().is_server_error() => Err(refusal),
                code => say(Says::Refused(code.to_owned())),
            },
        }
    }
}

/// The command that a message begins with, in small letters: `/Start@tilee_bot now` is `start`.
pub fn command_of(message: &str) -> Option<String> {
    let word = message.strip_prefix('/')?.split(char::is_whitespace).next()?;
    let (command, bot) = word.split_once('@').map_or((word, None), |(command, bot)| (command, Some(bot)));
    let is_name = |name: &str| !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    (!command.is_empty() && command.bytes().all(|b| b.is_ascii_alphabetic()) && bot.is_none_or(is_name)).then(|| command.to_ascii_lowercase())
}

/// What a file is by its first bytes, and how the name of one ends: a few that are known, or text, or anything.
fn kind_of(bytes: &[u8]) -> (&'static str, &'static str) {
    const TEXT: usize = 64 * 1024;
    let is_text = |bytes: &[u8]| {
        let start = &bytes[..bytes.len().min(TEXT)];
        // A letter may be cut in two at the end of what is looked at.
        let is_cut = |error: Utf8Error| start.len() < bytes.len() && error.error_len().is_none();
        !start.is_empty() && !start.contains(&0) && str::from_utf8(start).map_or_else(is_cut, |_| true)
    };
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => ("image/png", ".png"),
        [0xff, 0xd8, 0xff, ..] => ("image/jpeg", ".jpg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => ("image/webp", ".webp"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => ("image/gif", ".gif"),
        [b'%', b'P', b'D', b'F', b'-', ..] => ("application/pdf", ".pdf"),
        [b'P', b'K', 3, 4, ..] => ("application/zip", ".zip"),
        bytes if is_text(bytes) => ("text/plain", ".txt"),
        _ => ("application/octet-stream", ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_read_as_people_send_it() {
        for (message, command) in [
            ("/start", Some("start")),
            ("/Model@tilee_bot opus", Some("model")),
            ("/new\nplants", Some("new")),
            ("/start@", None),
            ("/a1", None),
            ("/ start", None),
            ("start", None),
        ] {
            assert_eq!(command_of(message).as_deref(), command, "{message}");
        }
    }

    #[test]
    fn a_file_is_what_its_first_bytes_say() {
        let long = "ä".repeat(40_000);
        let cases: [(&[u8], &str); 10] = [
            (b"\x89PNG\r\n\x1a\n...", "image/png"),
            (b"\xff\xd8\xff\xe0", "image/jpeg"),
            (b"RIFF\0\0\0\0WEBPVP8 ", "image/webp"),
            (b"GIF89a", "image/gif"),
            (b"%PDF-1.7", "application/pdf"),
            (b"PK\x03\x04", "application/zip"),
            (b"milk, eggs", "text/plain"),
            (long.as_bytes(), "text/plain"),
            (b"", "application/octet-stream"),
            (b"caf\xe9", "application/octet-stream"),
        ];
        for (bytes, kind) in cases {
            assert_eq!(kind_of(bytes).0, kind);
        }
        // The first look ends inside of a letter.
        assert_eq!(kind_of(format!("x{long}").as_bytes()).0, "text/plain");
    }
}
