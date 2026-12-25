//! What waits to be said in people's chats, in `telegram_outbox`. The table is all there is of it: a hub that starts goes on
//! where the last one ended. What Telegram may have is never sent again.
//!
//! The files that go along with a text are rows of their own behind it, so that a text never goes twice because of a file.
//! They go when it is there, and never when it is not.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::{Row, params};
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_net::{BotFailure, OurFile, Place, Undone, Words};
use tilee_rules::say;
use tilee_storage::{Result, State};

use super::questions::Question;
use super::{FILES, OUTBOX, Telegram};
use crate::again::{LATE, next_try};
use crate::files::{FileRef, GivenFile};
use crate::links::{self, Channel};
use crate::{Remark, TileChat};

/// How many texts are said at once. Telegram takes about thirty a second from one bot. A chat gets its own one after the
/// other.
const PLACES: usize = 4;
/// The hub could not find out what goes or where, and looks again after this time.
const AGAIN: i64 = 10_000;

/// Something for a chat.
#[derive(Clone, Copy)]
pub struct Goes<'a> {
    pub what: What<'a>,
    /// The chat about a tile that it belongs to. It goes into that one's topic, or stands below its title.
    pub tile: Option<&'a str>,
    /// The topic that it answers in.
    pub topic: Option<i64>,
}

#[derive(Clone, Copy)]
pub enum What<'a> {
    /// An assistant's text, which is Markdown. The board says when it does not go.
    Told(&'a str),
    /// The hub's own text.
    OfHub(&'a str),
    /// A question, by its id. What it says is asked when it goes.
    Question(&'a str),
    /// A file, once what it follows is there. The board says when it does not go.
    File { file: &'a FileRef, follows: i64 },
}

impl<'a> From<What<'a>> for Goes<'a> {
    fn from(what: What<'a>) -> Self {
        Self { what, tile: None, topic: None }
    }
}

/// Something that goes now.
pub struct Going {
    id: i64,
    pub account: Arc<str>,
    chat: i64,
    text: String,
    is_told: bool,
    question: Option<String>,
    file: Option<FileRef>,
    tile: Option<Arc<str>>,
    topic: Option<i64>,
    asked_at: Time,
    tries: i64,
}

/// It, with what was asked for only now.
enum Ready {
    Text,
    Question(Question),
    File(GivenFile),
}

/// What became of it.
enum Went {
    There,
    /// Nobody needs it any more.
    Needless,
    /// The file is not there any more.
    Gone,
    Not(BotFailure),
}

/// Why something that a person was told is not there.
enum Why {
    Refused(String),
    GaveUp,
    Perhaps,
    Gone,
}

impl Going {
    pub fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            account: row.get("user_id")?,
            chat: row.get::<_, String>("chat_id")?.parse().unwrap_or_default(),
            text: row.get("body")?,
            is_told: row.get("notify")?,
            question: row.get("ask")?,
            file: row.get::<_, Option<String>>("file")?.and_then(FileRef::of_id),
            tile: row.get("tile")?,
            topic: row.get("thread_id")?,
            asked_at: Time(row.get("queued_at")?),
            tries: row.get("tries")?,
        })
    }
}

impl Telegram {
    /// Puts something among what waits, in the step in which it happened, and counts it. Gives its number, or `None` when as
    /// much went there today as may in a day.
    pub fn queue(&self, everyone: &Everyone<'_>, account: &str, chat: i64, goes: &Goes<'_>) -> Result<Option<i64>> {
        if !links::count(everyone, account, Channel::Telegram)? {
            return Ok(None);
        }
        let (text, is_told, question, file) = match goes.what {
            What::Told(text) => (text, true, None, None),
            What::OfHub(text) => (text, false, None, None),
            What::Question(id) => ("", false, Some(id), None),
            What::File { file, follows } => ("", true, None, Some((file.id(), follows))),
        };
        let (file, follows) = file.unzip();
        let mut waits = everyone.db().prepare_cached(
            "INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, tile, thread_id, ask, file, follows) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        let id = waits.insert(params![account, chat.to_string(), text, everyone.now().0, is_told, goes.tile, goes.topic, question, file, follows])?;
        self.soon(everyone, OUTBOX);
        Ok(Some(id))
    }

    pub(super) fn begin_outbox(self: &Arc<Self>) {
        let work = &self.shared.kit.work;
        let (finds, says) = (Arc::clone(self), Arc::clone(self));
        let next = move |places| {
            let this = Arc::clone(&finds);
            finds.shared.kit.change_all(move |everyone| Ok(this.due(everyone, places)?))
        };
        work.queue(OUTBOX, Duration::from_secs(5), PLACES, next, move |going| Arc::clone(&says).go(going)).soon();
    }

    /// A hub ended while Telegram was given these, so nobody knows whether they arrived.
    pub(super) fn drop_unknown(&self, everyone: &Everyone<'_>, are_files: bool) -> Result<()> {
        let mut unknown = everyone.db().prepare("SELECT * FROM telegram_outbox WHERE sending = 1 AND (file IS NOT NULL) = ? ORDER BY id")?;
        for going in unknown.query_map([are_files], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()? {
            self.shared.kit.log.warn("telegram.send-unknown", &[("account", &format_args!("@{}", going.account)), ("then", &"not sent again")]);
            self.is_not_there(everyone, &going, Why::Perhaps)?;
        }
        Ok(())
    }

    /// Finds the texts that are to be said now: the first of each chat, unless one is just being said there.
    fn due(&self, everyone: &Everyone<'_>, places: usize) -> Result<Vec<Going>> {
        self.drop_late(everyone, false)?;
        let mut due = everyone.db().prepare_cached(
            "SELECT * FROM telegram_outbox WHERE id IN (SELECT MIN(id) FROM telegram_outbox WHERE due_at <= ?1 AND file IS NULL AND (?2 OR ask IS NULL)
             GROUP BY chat_id HAVING MAX(sending) = 0) ORDER BY id",
        )?;
        let due = due.query_map(params![everyone.now().0, self.has_questions()], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()?;
        self.take_on(everyone, due, places)
    }

    /// Forgets the texts, or the files, that wait for too long. Files that still wait for their text go with that.
    pub(super) fn drop_late(&self, everyone: &Everyone<'_>, are_files: bool) -> Result<()> {
        let mut late = everyone.db().prepare_cached(
            "SELECT * FROM telegram_outbox AS late WHERE sending = 0 AND queued_at <= ? AND (file IS NOT NULL) = ?
               AND NOT EXISTS (SELECT 1 FROM telegram_outbox AS text WHERE text.id = late.follows) ORDER BY id",
        )?;
        for going in late.query_map(params![everyone.now().0 - LATE, are_files], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()? {
            self.shared.kit.log.warn("telegram.dropped", &[("account", &format_args!("@{}", going.account)), ("why", &"not sent within an hour")]);
            self.is_not_there(everyone, &going, Why::GaveUp)?;
        }
        Ok(())
    }

    /// Notes of some of these that Telegram has them from now on.
    pub(super) fn take_on(&self, everyone: &Everyone<'_>, due: Vec<Going>, places: usize) -> Result<Vec<Going>> {
        let mut going = Vec::new();
        for one in due {
            if going.len() == places {
                break;
            }
            if everyone.state(&one.account)? != State::Served {
                forget(everyone, one.id)?;
                self.shared.kit.log.info("telegram.dropped", &[("account", &format_args!("@{}", one.account)), ("why", &"the account is suspended")]);
                continue;
            }
            everyone.db().prepare_cached("UPDATE telegram_outbox SET sending = 1 WHERE id = ?")?.execute([one.id])?;
            going.push(one);
        }
        Ok(going)
    }

    pub(super) async fn go(self: Arc<Self>, going: Going) {
        let went = match self.prepare(&going).await {
            Ok(Ok((ready, topic, heading))) => self.give(&going, &ready, topic, heading.as_deref()).await,
            Ok(Err(went)) => went,
            // Nothing went to Telegram.
            Err(refusal) => {
                self.failed(&refusal);
                let back = self.shared.kit.change_all(move |everyone| Ok(put_back(everyone, &going, going.tries, everyone.now().0 + AGAIN)?));
                return back.await.unwrap_or_else(|refusal| self.failed(&refusal));
            }
        };
        let this = Arc::clone(&self);
        let ends = self.shared.kit.change_all(move |everyone| Ok(this.went(everyone, &going, went)?));
        ends.await.unwrap_or_else(|refusal| self.failed(&refusal));
    }

    fn failed(&self, refusal: &Refusal) {
        self.shared.kit.log.warn("telegram.outbox-failed", &[("error", refusal)]);
    }

    /// What goes, the topic into which it goes, and what stands above it where there is none; or that nothing goes.
    async fn prepare(&self, going: &Going) -> Answer<std::result::Result<(Ready, Option<i64>, Option<String>), Went>> {
        let has_topics = self.itself().topics;
        let (topic, heading) = match going.tile.clone() {
            None => (going.topic, None),
            Some(tile) => match self.shared.kit.look(&going.account, move |own| Ok(own.get::<TileChat>(&tile)?)).await? {
                Some(chat) => (chat.thread_id, Some(chat.title)),
                // The chat about the tile was removed, and what was to be said in it goes with it.
                None => return Ok(Err(Went::Needless)),
            },
        };
        let ready = if let Some(question) = &going.question {
            match self.question(&going.account, question).await? {
                Some(question) => Ready::Question(question),
                // It was answered, settled or taken back.
                None => return Ok(Err(Went::Needless)),
            }
        } else if let Some(file) = &going.file {
            match self.read_file(&going.account, file).await? {
                Some(file) => Ready::File(file),
                None => return Ok(Err(Went::Gone)),
            }
        } else {
            Ready::Text
        };
        Ok(Ok((ready, topic.filter(|_| has_topics), heading)))
    }

    async fn give(&self, going: &Going, ready: &Ready, topic: Option<i64>, heading: Option<&str>) -> Went {
        let give = async |topic: Option<i64>| {
            let (place, text) = (Place { chat: going.chat, topic }, &going.text[..]);
            let words = match ready {
                Ready::Text if going.is_told => Words::Markdown { heading: heading.filter(|_| topic.is_none()), text },
                Ready::Text => Words::Plain(text),
                Ready::Question(question) => question.words(),
                Ready::File(GivenFile { name, kind, bytes, still }) => return self.bot.give(place, OurFile { name, kind, bytes, still: *still }).await,
            };
            if let Some(refusal) = self.bot.say(place, words).await? {
                self.shared.kit.log.warn("telegram.entities-refused", &[("account", &format_args!("@{}", going.account)), ("reason", &refusal)]);
            }
            Ok(())
        };
        let given = match give(topic).await {
            // The person deleted it. The chat about the tile gets another one, and this goes into the chat itself.
            Err(BotFailure { undone: Undone::NoTopic, .. }) if topic.is_some() => {
                self.shared.kit.log.info("telegram.topic-gone", &[("account", &format_args!("@{}", going.account))]);
                self.topic_is_gone(&going.account, topic).await;
                give(None).await
            }
            given => given,
        };
        given.map_or_else(Went::Not, |()| Went::There)
    }

    fn went(&self, everyone: &Everyone<'_>, going: &Going, went: Went) -> Result<()> {
        let why = match went {
            Went::There => {
                let mut there = everyone.db().prepare_cached("DELETE FROM telegram_outbox WHERE id = ?")?;
                there.execute([going.id])?;
                if everyone.db().prepare_cached("SELECT 1 FROM telegram_outbox WHERE follows = ?")?.exists([going.id])? {
                    self.soon(everyone, FILES);
                }
                return Ok(());
            }
            Went::Needless => return forget(everyone, going.id).map(drop),
            Went::Gone => Why::Gone,
            Went::Not(failure) => {
                let why = match failure.undone {
                    Undone::NotYet { after: Some(after) } => return put_back(everyone, going, going.tries, everyone.now().0 + (after.as_millis() as i64).min(LATE)),
                    Undone::NotYet { after: None } => match next_try(going.asked_at, going.tries) {
                        Some(due) => return put_back(everyone, going, going.tries + 1, due),
                        None => Why::GaveUp,
                    },
                    Undone::Perhaps => Why::Perhaps,
                    Undone::Refused | Undone::NoTopic | Undone::TooLarge => Why::Refused(failure.reason()),
                };
                self.shared.kit.log.warn("telegram.not-sent", &[("account", &format_args!("@{}", going.account)), ("reason", &failure)]);
                why
            }
        };
        self.is_not_there(everyone, going, why)
    }

    /// Forgets something that did not go, with the files that follow it. The board says so of what the person was told.
    fn is_not_there(&self, everyone: &Everyone<'_>, going: &Going, why: Why) -> Result<()> {
        // It is gone already when the chat was unpaired meanwhile, and then the board says nothing of it.
        if !forget(everyone, going.id)? || !going.is_told {
            return Ok(());
        }
        let sentence = if let Some(file) = &going.file {
            let name = self.shared.file(everyone, &going.account, file)?.map_or_else(|| "file".to_owned(), |known| known.name);
            match why {
                Why::Refused(reason) if reason.is_empty() => say!("channel.telegram.file_refused", name = name, reason = "no reason given"),
                Why::Refused(reason) => say!("channel.telegram.file_refused", name = name, reason = reason),
                Why::GaveUp => say!("channel.telegram.file_gave_up", name = name),
                Why::Perhaps => say!("channel.telegram.file_perhaps", name = name),
                Why::Gone => say!("channel.telegram.file_gone", name = name),
            }
        } else {
            match why {
                Why::GaveUp => say!("channel.telegram.gave_up"),
                Why::Perhaps => say!("channel.telegram.perhaps"),
                Why::Refused(_) | Why::Gone => say!("channel.telegram.refused"),
            }
        };
        let remark = Remark { account: Arc::clone(&going.account), channel: Channel::Telegram, sentence, run: None, tile_chat: going.tile.clone() };
        self.shared.remark(everyone, remark);
        Ok(())
    }
}

/// Forgets something and the files that follow it. `false` when it was not there.
fn forget(everyone: &Everyone<'_>, id: i64) -> Result<bool> {
    everyone.db().prepare_cached("DELETE FROM telegram_outbox WHERE follows = ?")?.execute([id])?;
    Ok(everyone.db().prepare_cached("DELETE FROM telegram_outbox WHERE id = ?")?.execute([id])? > 0)
}

/// Has something wait until it is tried again.
fn put_back(everyone: &Everyone<'_>, going: &Going, tries: i64, due: i64) -> Result<()> {
    everyone.db().prepare_cached("UPDATE telegram_outbox SET sending = 0, tries = ?, due_at = ? WHERE id = ?")?.execute([tries, due, going.id])?;
    Ok(())
}
