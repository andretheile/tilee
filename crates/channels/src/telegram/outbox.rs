//! What waits to be said in people's chats, in `telegram_outbox`. The table is all there is of it: a hub that starts goes on
//! where the last one ended. What Telegram may have is never sent again.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::{Row, params};
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_net::{BotFailure, Place, Undone, Words};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Result, State};

use super::{OUTBOX, Telegram};
use crate::again::{LATE, next_try};
use crate::links::{self, Channel};
use crate::{Remark, TileChat};

/// How many are said at once. Telegram takes about thirty a second from one bot. A chat gets its own one after the other.
const PLACES: usize = 4;
/// The hub could not find out where something goes, and looks again after this time.
const AGAIN: i64 = 10_000;

/// Something to be said in a chat.
#[derive(Clone, Copy)]
pub struct Goes<'a> {
    pub text: &'a str,
    /// It is an assistant's, and so Markdown, and the board says when it does not go. Otherwise it is the hub's own.
    pub is_told: bool,
    /// The chat about a tile that it belongs to. It goes into that one's topic, or stands below its title.
    pub tile: Option<&'a str>,
    /// The topic that it answers in.
    pub topic: Option<i64>,
}

impl<'a> Goes<'a> {
    pub fn of_hub(text: &'a str) -> Self {
        Self { text, is_told: false, tile: None, topic: None }
    }
}

/// Something that is said now.
pub struct Going {
    id: i64,
    account: Arc<str>,
    chat: i64,
    text: String,
    is_told: bool,
    tile: Option<Arc<str>>,
    topic: Option<i64>,
    asked_at: Time,
    tries: i64,
}

impl Going {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            account: row.get("user_id")?,
            chat: row.get::<_, String>("chat_id")?.parse().unwrap_or_default(),
            text: row.get("body")?,
            is_told: row.get("notify")?,
            tile: row.get("tile")?,
            topic: row.get("thread_id")?,
            asked_at: Time(row.get("queued_at")?),
            tries: row.get("tries")?,
        })
    }
}

impl Telegram {
    /// Puts something among what waits, in the step in which it happened, and counts it. `false` when as much went there
    /// today as may in a day.
    pub fn queue(&self, everyone: &Everyone<'_>, account: &str, chat: i64, goes: &Goes<'_>) -> Result<bool> {
        if !links::count(everyone, account, Channel::Telegram)? {
            return Ok(false);
        }
        let mut waits = everyone
            .db()
            .prepare_cached("INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, tile, thread_id) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7)")?;
        waits.execute(params![account, chat.to_string(), goes.text, everyone.now().0, goes.is_told, goes.tile, goes.topic])?;
        self.soon(everyone, OUTBOX);
        Ok(true)
    }

    pub(super) fn begin_outbox(self: &Arc<Self>) {
        let work = &self.shared.kit.work;
        let (finds, says) = (Arc::clone(self), Arc::clone(self));
        let next = move |places| {
            let this = Arc::clone(&finds);
            finds.shared.kit.change_all(move |everyone| Ok(this.due(everyone, places)?))
        };
        work.queue(OUTBOX, Duration::from_secs(5), PLACES, next, move |going| Arc::clone(&says).say(going)).soon();
    }

    /// A hub ended while Telegram was given these, so nobody knows whether they arrived.
    pub(super) fn drop_unknown(&self, everyone: &Everyone<'_>) -> Result<()> {
        let mut unknown = everyone.db().prepare("DELETE FROM telegram_outbox WHERE sending = 1 RETURNING *")?;
        for going in unknown.query_map([], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()? {
            self.shared.kit.log.warn("telegram.send-unknown", &[("account", &format_args!("@{}", going.account)), ("then", &"not sent again")]);
            self.not_said(everyone, &going, say!("channel.telegram.perhaps"));
        }
        Ok(())
    }

    /// Finds what is to be said now, and forgets what is not to be any more.
    fn due(&self, everyone: &Everyone<'_>, places: usize) -> Result<Vec<Going>> {
        let (db, now, log) = (everyone.db(), everyone.now().0, &self.shared.kit.log);
        let mut late = db.prepare_cached("DELETE FROM telegram_outbox WHERE sending = 0 AND queued_at <= ? RETURNING *")?;
        for going in late.query_map([now - LATE], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()? {
            log.warn("telegram.dropped", &[("account", &format_args!("@{}", going.account)), ("why", &"not sent within an hour")]);
            self.not_said(everyone, &going, say!("channel.telegram.gave_up"));
        }
        let mut due = db.prepare_cached(
            "SELECT * FROM telegram_outbox WHERE id IN (SELECT MIN(id) FROM telegram_outbox WHERE due_at <= ? GROUP BY chat_id HAVING MAX(sending) = 0) ORDER BY id",
        )?;
        let mut going = Vec::new();
        for one in due.query_map([now], Going::read)? {
            let one = one?;
            if going.len() == places {
                break;
            }
            if everyone.state(&one.account)? != State::Served {
                db.prepare_cached("DELETE FROM telegram_outbox WHERE id = ?")?.execute([one.id])?;
                log.info("telegram.dropped", &[("account", &format_args!("@{}", one.account)), ("why", &"the account is suspended")]);
                continue;
            }
            db.prepare_cached("UPDATE telegram_outbox SET sending = 1 WHERE id = ?")?.execute([one.id])?;
            going.push(one);
        }
        Ok(going)
    }

    async fn say(self: Arc<Self>, going: Going) {
        let said = match self.place(&going).await {
            Ok(Some((topic, heading))) => self.say_there(&going, topic, heading.as_deref()).await,
            // The chat about the tile was removed, and what was to be said in it goes with it.
            Ok(None) => Ok(()),
            // Nothing went to Telegram.
            Err(refusal) => {
                self.failed(&refusal);
                let back = self.shared.kit.change_all(move |everyone| Ok(put_back(everyone, &going, going.tries, everyone.now().0 + AGAIN)?));
                return back.await.unwrap_or_else(|refusal| self.failed(&refusal));
            }
        };
        let this = Arc::clone(&self);
        let went = self.shared.kit.change_all(move |everyone| Ok(this.went(everyone, &going, said)?));
        went.await.unwrap_or_else(|refusal| self.failed(&refusal));
    }

    fn failed(&self, refusal: &Refusal) {
        self.shared.kit.log.warn("telegram.outbox-failed", &[("error", refusal)]);
    }

    /// The topic in which something is said, and what stands above it where there is none. `None` when the chat about its
    /// tile is not there any more.
    async fn place(&self, going: &Going) -> Answer<Option<(Option<i64>, Option<String>)>> {
        let has_topics = self.itself().topics;
        let Some(tile) = going.tile.clone() else { return Ok(Some((going.topic.filter(|_| has_topics), None))) };
        let chat = self.shared.kit.look(&going.account, move |own| Ok(own.get::<TileChat>(&tile)?)).await?;
        Ok(chat.map(|chat| (chat.thread_id.filter(|_| has_topics), Some(chat.title))))
    }

    async fn say_there(&self, going: &Going, topic: Option<i64>, heading: Option<&str>) -> std::result::Result<(), BotFailure> {
        let Going { chat, text, is_told, .. } = going;
        let say = async |topic: Option<i64>| {
            let heading = heading.filter(|_| topic.is_none());
            let place = Place { chat: *chat, topic };
            if *is_told { self.bot.say(place, Words::Markdown { heading, text }).await } else { self.bot.say(place, Words::Plain(text)).await }
        };
        match say(topic).await {
            // The person deleted it. The chat about the tile gets another one, and this goes into the chat itself.
            Err(BotFailure { undone: Undone::NoTopic, .. }) if topic.is_some() => {
                self.shared.kit.log.info("telegram.topic-gone", &[("account", &format_args!("@{}", going.account))]);
                self.topic_is_gone(&going.account, topic).await;
                say(None).await
            }
            said => said,
        }
    }

    /// What became of something that was said.
    fn went(&self, everyone: &Everyone<'_>, going: &Going, said: std::result::Result<(), BotFailure>) -> Result<()> {
        let why = match &said {
            Ok(()) => None,
            Err(BotFailure { undone: Undone::NotYet { after: Some(after) }, .. }) => {
                return put_back(everyone, going, going.tries, everyone.now().0 + (after.as_millis() as i64).min(LATE));
            }
            Err(BotFailure { undone: Undone::NotYet { after: None }, .. }) => match next_try(going.asked_at, going.tries) {
                Some(due) => return put_back(everyone, going, going.tries + 1, due),
                None => Some(say!("channel.telegram.gave_up")),
            },
            Err(BotFailure { undone: Undone::Perhaps, .. }) => Some(say!("channel.telegram.perhaps")),
            Err(_) => Some(say!("channel.telegram.refused")),
        };
        // It is gone already when the chat was unpaired meanwhile, and then the board says nothing of it.
        let was_there = everyone.db().prepare_cached("DELETE FROM telegram_outbox WHERE id = ?")?.execute([going.id])? > 0;
        if let (Err(failure), Some(why)) = (said, why) {
            self.shared.kit.log.warn("telegram.not-sent", &[("account", &format_args!("@{}", going.account)), ("reason", &failure)]);
            if was_there {
                self.not_said(everyone, going, why);
            }
        }
        Ok(())
    }

    fn not_said(&self, everyone: &Everyone<'_>, going: &Going, why: Sentence) {
        if going.is_told {
            let remark = Remark { account: Arc::clone(&going.account), channel: Channel::Telegram, sentence: why, run: None, tile_chat: going.tile.clone() };
            self.shared.remark(everyone, remark);
        }
    }
}

/// Has something wait until it is tried again.
fn put_back(everyone: &Everyone<'_>, going: &Going, tries: i64, due: i64) -> Result<()> {
    everyone.db().prepare_cached("UPDATE telegram_outbox SET sending = 0, tries = ?, due_at = ? WHERE id = ?")?.execute([tries, due, going.id])?;
    Ok(())
}
