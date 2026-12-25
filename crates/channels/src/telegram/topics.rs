//! While the bot has topics, each chat about a tile has one of its own in its person's chat with the bot. It is made here,
//! and renamed when the chat about the tile is removed: deleted, it would take with it what the person wrote.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tilee_kit::archive::{Archived, How};
use tilee_kit::{Answer, Everyone, Own, Time};
use tilee_net::{BotFailure, Undone};
use tilee_rules::Language;
use tilee_storage::{Result, State};

use super::pairing::chat_of;
use super::{TOPICS, Telegram};
use crate::TileChat;
use crate::again::LATE;

/// How many are made or renamed in one look.
const AT_ONCE: usize = 20;
/// After one could not be made, the next try.
const AGAIN: Duration = Duration::from_secs(10 * 60);

/// Where the topics of an account go from now on.
#[derive(Clone, Copy)]
pub enum Chat {
    /// Into another chat, where each is made anew.
    Another,
    None,
}

/// What is still to be done with a topic that nobody uses any more.
struct End {
    id: i64,
    account: Arc<str>,
    chat: i64,
    topic: i64,
    /// What it is called from now on. `None` for one with nothing in it, which is deleted.
    name: Option<String>,
    asked_at: Time,
}

impl Telegram {
    pub(super) fn begin_topics(self: &Arc<Self>) {
        let this = Arc::clone(self);
        self.shared.kit.work.every(TOPICS, Duration::from_secs(5), move || Arc::clone(&this).look_at_topics()).soon();
    }

    async fn look_at_topics(self: Arc<Self>) -> Answer<()> {
        self.end_topics().await?;
        if self.itself().topics { self.make_topics().await } else { Ok(()) }
    }

    async fn make_topics(&self) -> Answer<()> {
        let kit = &self.shared.kit;
        let mut left = AT_ONCE;
        for due in kit.due_now::<TileChat>().await? {
            let account: Arc<str> = due.account.into();
            let whose = Arc::clone(&account);
            let place = kit.look_at_all(move |everyone| Ok((chat_of(everyone, &whose)?, everyone.state(&whose)? == State::Served)));
            let chat = match place.await? {
                (_, false) => continue,
                (chat, true) => chat,
            };
            let tile = due.id;
            let Some(chat) = chat else {
                self.try_topic_from(&account, tile, None).await?;
                continue;
            };
            if left == 0 {
                break;
            }
            left -= 1;
            self.make_topic(&account, chat, tile).await?;
        }
        Ok(())
    }

    async fn make_topic(&self, account: &Arc<str>, chat: i64, tile: String) -> Answer<()> {
        let kit = &self.shared.kit;
        let of = tile.clone();
        let Some(about) = kit.look(account, move |own| Ok(own.get::<TileChat>(&of)?)).await?.filter(|about| about.thread_id.is_none()) else { return Ok(()) };
        let topic = match self.bot.open_topic(chat, &about.title).await {
            Ok(topic) => topic,
            Err(failure) => {
                let wait = match failure.undone {
                    Undone::NotYet { after: Some(after) } => after,
                    _ => AGAIN,
                };
                kit.log.warn("telegram.topic-failed", &[("account", &format_args!("@{account}")), ("reason", &failure)]);
                return self.try_topic_from(account, tile, Some(kit.clock.now() + wait)).await;
            }
        };
        // Meanwhile the chat about the tile may have been removed or opened anew, or the person's chat be another one.
        let whose = Arc::clone(account);
        let is_still = kit.change_if(
            account,
            move |everyone| Ok(chat_of(everyone, &whose)? == Some(chat)),
            move |own, is_there: bool| {
                let Some(now) = own.get::<TileChat>(&tile)?.filter(|now| is_there && now.id == about.id && now.thread_id.is_none()) else { return Ok(false) };
                own.put(&TileChat { thread_id: Some(topic), ..now })?;
                Ok(true)
            },
        );
        if is_still.await? {
            kit.log.info("telegram.topic-made", &[("account", &format_args!("@{account}"))]);
            return Ok(());
        }
        let whose = Arc::clone(account);
        kit.change_all(move |everyone| Ok(end(everyone, &whose, chat, topic, None)?)).await
    }

    async fn try_topic_from(&self, account: &str, tile: String, from: Option<Time>) -> Answer<()> {
        let change = self.shared.kit.change(account, move |own| {
            if let Some(about) = own.get::<TileChat>(&tile)?.filter(|about| about.thread_id.is_none()) {
                own.put(&TileChat { topic_from: from, ..about })?;
            }
            Ok(())
        });
        change.await
    }

    async fn end_topics(&self) -> Answer<()> {
        let kit = &self.shared.kit;
        let due = kit.look_at_all(|everyone| {
            let mut due = everyone.db().prepare_cached("SELECT * FROM telegram_topic_ends WHERE due_at <= ? ORDER BY id LIMIT ?")?;
            let read = |row: &rusqlite::Row<'_>| {
                let chat = row.get::<_, String>("chat_id")?.parse().unwrap_or_default();
                Ok(End { id: row.get("id")?, account: row.get("user_id")?, chat, topic: row.get("thread_id")?, name: row.get("name")?, asked_at: Time(row.get("queued_at")?) })
            };
            Ok(due.query_map(params![everyone.now().0, AT_ONCE as i64], read)?.collect::<rusqlite::Result<Vec<_>>>()?)
        });
        for end in due.await? {
            let ended = match &end.name {
                Some(name) => self.bot.rename_topic(end.chat, end.topic, name).await,
                None => self.bot.delete_topic(end.chat, end.topic).await,
            };
            let now = kit.clock.now();
            let again = match &ended {
                Err(BotFailure { undone: Undone::NotYet { after }, .. }) => Some(after.unwrap_or(AGAIN)),
                Err(BotFailure { undone: Undone::Perhaps, .. }) => Some(AGAIN),
                // It is not there, say, and stays as it is.
                _ => None,
            };
            let again = again.filter(|_| now.0 - end.asked_at.0 <= LATE).map(|after| now + after);
            if let (Err(failure), None) = (&ended, again) {
                let what = if end.name.is_some() { "telegram.topic-not-renamed" } else { "telegram.topic-not-deleted" };
                kit.log.warn(what, &[("account", &format_args!("@{}", end.account)), ("reason", failure)]);
            }
            let keep = kit.change_all(move |everyone| {
                match again {
                    Some(due) => everyone.db().prepare_cached("UPDATE telegram_topic_ends SET due_at = ? WHERE id = ?")?.execute([due.0, end.id])?,
                    None => everyone.db().prepare_cached("DELETE FROM telegram_topic_ends WHERE id = ?")?.execute([end.id])?,
                };
                Ok(())
            });
            keep.await?;
        }
        Ok(())
    }

    /// The account has another chat, or none: no topic of the one before is any chat's about a tile. They stay there as they
    /// are.
    pub(super) fn topics_anew(&self, everyone: &Everyone<'_>, account: &Arc<str>, chat: Chat) -> Result<()> {
        everyone.db().prepare_cached("DELETE FROM telegram_topic_ends WHERE user_id = ?")?.execute([account])?;
        let (kit, account) = (Arc::clone(&self.shared.kit), Arc::clone(account));
        everyone.after(move || {
            let anew = kit.change(&account, move |own| {
                let topic_from = match chat {
                    Chat::Another => Some(own.now()),
                    Chat::None => None,
                };
                for about in own.all::<TileChat>()? {
                    own.put(&TileChat { thread_id: None, topic_from, ..about })?;
                }
                Ok(())
            });
            kit.work.clone().begin(async move {
                if let Err(error) = anew.await {
                    kit.log.warn("telegram.topics-not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]);
                }
                kit.work.soon(TOPICS);
            });
        });
        Ok(())
    }

    /// A topic was deleted in Telegram. The chat about the tile that had it gets another one.
    pub(super) async fn topic_is_gone(&self, account: &str, topic: Option<i64>) {
        let change = self.shared.kit.change(account, move |own| {
            for about in own.all::<TileChat>()?.into_iter().filter(|about| about.thread_id == topic) {
                own.put(&TileChat { thread_id: None, topic_from: Some(own.now()), ..about })?;
            }
            Ok(())
        });
        match change.await {
            Ok(()) => self.shared.kit.work.soon(TOPICS),
            Err(error) => self.shared.kit.log.warn("telegram.topics-not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]),
        }
    }

    /// The chat about a tile was removed. What waits to be said in it goes, and its topic is called removed.
    pub fn tile_chat_removed(&self, everyone: &Everyone<'_>, account: &str, about: &TileChat) -> Result<()> {
        removed(everyone, account, about)?;
        self.soon(everyone, TOPICS);
        Ok(())
    }

    /// Opens the topic of a chat about a tile, for the person whose it is.
    pub fn address_of(&self, about: &TileChat) -> Option<String> {
        let itself = self.itself();
        let (bot, topic) = (itself.name.as_ref().filter(|_| itself.topics)?, about.thread_id?);
        Some(format!("https://t.me/{bot}/{topic}"))
    }
}

/// What an account's archive has of this: nothing, as the topics belong to the person's chat with the bot, which stays where
/// it is. The chats about tiles that an archive replaces are removed, though.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Replaced {}

impl Archived for Replaced {
    const FIELDS: &'static [&'static str] = &[];

    fn put_own(&self, own: &Own<'_>, how: &How) -> Answer<()> {
        let (chats, account) = (own.all::<TileChat>()?, Arc::clone(&how.account));
        how.then(move |everyone| Ok(chats.iter().try_for_each(|about| removed(everyone, &account, about))?));
        Ok(())
    }
}

fn removed(everyone: &Everyone<'_>, account: &str, about: &TileChat) -> Result<()> {
    everyone.db().prepare_cached("DELETE FROM telegram_outbox WHERE user_id = ? AND tile = ?")?.execute([account, &about.tile])?;
    let (Some(topic), Some(chat)) = (about.thread_id, chat_of(everyone, account)?) else { return Ok(()) };
    let removed = if everyone.language(account)? == Language::De { "entfernt" } else { "removed" };
    end(everyone, account, chat, topic, Some(&format!("{} ({removed})", about.title)))
}

fn end(everyone: &Everyone<'_>, account: &str, chat: i64, topic: i64, name: Option<&str>) -> Result<()> {
    let mut ends = everyone.db().prepare_cached("INSERT INTO telegram_topic_ends (user_id, chat_id, thread_id, name, queued_at, due_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)")?;
    ends.execute(params![account, chat.to_string(), topic, name, everyone.now().0])?;
    Ok(())
}
