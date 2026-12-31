//! While the bot has topics, a chat about a tile can have one of its own in its person's chat with the bot. The person is
//! asked for each, in General, and it is made once they said yes. It is renamed when the chat about the tile is removed:
//! deleted, it would take with it what the person wrote.

use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use regex::Regex;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use tilee_kit::archive::{Archived, How};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone, Own, Time};
use tilee_net::{BotFailure, Button, Place, Undone};
use tilee_rules::Language::{self, De, En};
use tilee_rules::telegram::unlinked_name;
use tilee_storage::{Result, State};

use super::pairing::chat_of;
use super::questions::{Answered, Pressed, Question};
use super::{TOPICS, Telegram};
use crate::TileChat;
use crate::again::LATE;
use crate::links::{self, Channel};

/// How many are asked for, made or renamed in one look.
const AT_ONCE: usize = 20;
/// After one could not be asked for or made, the next try.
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
        let mut asked = BTreeMap::new();
        for due in kit.due_now::<TileChat>().await? {
            let account: Arc<str> = due.account.into();
            let whose = Arc::clone(&account);
            let place = kit.look_at_all(move |everyone| Ok((everyone.state(&whose)? == State::Served, chat_of(everyone, &whose)?, may_ask(everyone, &whose)?)));
            let (is_served, chat, may_ask) = place.await?;
            if !is_served {
                continue;
            }
            let tile = due.id;
            let Some(chat) = chat else {
                self.try_topic_from(&account, tile, None).await?;
                continue;
            };
            let Some(about) = kit.look(&account, move |own| Ok(own.get::<TileChat>(&tile)?)).await?.filter(|about| about.thread_id.is_none()) else { continue };
            let is_wanted = about.topic_wanted == Some(true);
            if !is_wanted && (!may_ask || asked.contains_key(&account)) {
                continue;
            }
            if left == 0 {
                break;
            }
            left -= 1;
            if is_wanted {
                self.make_topic(&account, chat, about).await?;
            } else {
                asked.insert(account, chat);
            }
        }
        for (account, chat) in asked {
            self.ask_for_topics(&account, chat).await?;
        }
        Ok(())
    }

    /// Asks a person in General whether the chats about tiles that are new get topics: all of them in one message.
    async fn ask_for_topics(&self, account: &Arc<str>, chat: i64) -> Answer<()> {
        let (kit, whose) = (&self.shared.kit, Arc::clone(account));
        let language = kit.look_at_all(move |everyone| Ok(everyone.language(&whose)?)).await?;
        let all = kit.look(account, |own| Ok(own.all::<TileChat>()?)).await?;
        let now = kit.clock.now();
        let is_new = |about: &&TileChat| about.thread_id.is_none() && about.topic_wanted.is_none() && about.topic_from.is_some_and(|from| from <= now);
        let new: Vec<_> = all.iter().filter(is_new).collect();
        let question = match new[..] {
            [] => return Ok(()),
            [about] => about_one(about, language),
            _ => about_several(&all, language),
        };
        let again = match self.bot.say(Place { chat, topic: None }, question.words()).await {
            Ok(_) => None,
            Err(failure) => {
                kit.log.warn("telegram.topics-not-asked", &[("account", &format_args!("@{account}")), ("reason", &failure)]);
                Some(now + wait_after(&failure))
            }
        };
        let (whose, new) = (Arc::clone(account), new.into_iter().map(|about| about.id.clone()).collect::<Vec<_>>());
        let keep = kit.change_if(
            account,
            move |everyone| Ok(chat_of(everyone, &whose)? == Some(chat)),
            move |own, is_there: bool| {
                // They may have answered already.
                for about in own.all::<TileChat>()?.into_iter().filter(|about| is_there && new.contains(&about.id) && about.topic_wanted.is_none()) {
                    own.put(&TileChat { topic_from: again, ..about })?;
                }
                Ok(())
            },
        );
        keep.await?;
        if again.is_none() {
            let whose = Arc::clone(account);
            kit.change_all(move |everyone| Ok(links::count(everyone, &whose, Channel::Telegram)?)).await?;
        }
        Ok(())
    }

    /// Does what a button below such a question is for. The message says from then on what the person decided.
    pub(super) async fn answer_topic(&self, pressed: Pressed, press: Press) -> Answer<Option<Answered>> {
        let (kit, account) = (&self.shared.kit, Arc::clone(&pressed.account));
        let work = kit.work.clone();
        let answered = kit.change_if(
            &account,
            move |everyone| Ok((pressed.is_theirs(everyone)?, everyone.language(&pressed.account)?)),
            move |own, (is_theirs, language)| {
                if !is_theirs {
                    return Ok(None);
                }
                let mut all = own.all::<TileChat>()?;
                let said = match all.iter_mut().find(|about| about.id == press.about) {
                    None => gone(language).to_owned(),
                    Some(about) => {
                        // A yes stays: the topic may be there already, with what the person wrote in it.
                        let is_new = if press.wanted { about.topic_wanted != Some(true) } else { about.topic_wanted.is_none() };
                        if is_new && about.thread_id.is_none() {
                            about.topic_wanted = Some(press.wanted);
                            about.topic_from = press.wanted.then(|| own.now());
                            own.put(about)?;
                            own.after(move || work.soon(TOPICS));
                        }
                        decided(about, language)
                    }
                };
                let now = match all.iter().find(|about| about.id == press.about) {
                    _ if press.is_of_several && !all.is_empty() => about_several(&all, language),
                    Some(about) => about_one(about, language),
                    None => Question { text: said.clone(), buttons: Vec::new() },
                };
                Ok(Some(Answered { said, now: Some(now) }))
            },
        );
        answered.await
    }

    async fn make_topic(&self, account: &Arc<str>, chat: i64, about: TileChat) -> Answer<()> {
        let kit = &self.shared.kit;
        let tile = about.tile.to_string();
        let topic = match self.bot.open_topic(chat, &about.title).await {
            Ok(topic) => topic,
            Err(failure) => {
                kit.log.warn("telegram.topic-failed", &[("account", &format_args!("@{account}")), ("reason", &failure)]);
                return self.try_topic_from(account, tile, Some(kit.clock.now() + wait_after(&failure))).await;
            }
        };
        // Meanwhile the chat about the tile may have been removed or opened anew, or the person's chat be another one.
        let (whose, live, pages) = (Arc::clone(account), kit.live.clone(), Topic::Account(Arc::clone(account)));
        let is_still = kit.change_if(
            account,
            move |everyone| Ok(chat_of(everyone, &whose)? == Some(chat)),
            move |own, is_there: bool| {
                let Some(now) = own.get::<TileChat>(&tile)?.filter(|now| is_there && now.id == about.id && now.thread_id.is_none()) else { return Ok(false) };
                own.put(&TileChat { thread_id: Some(topic), ..now })?;
                // The page has a link to it.
                own.after(move || live.tell(&pages, &Event::changed("tile-chats")));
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
    /// are. In another chat those are made that the person said yes to, and they are asked for the rest there.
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
                    let topic_wanted = about.topic_wanted.filter(|is_wanted| *is_wanted);
                    own.put(&TileChat { thread_id: None, topic_from, topic_wanted, ..about })?;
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

    /// A topic was deleted in Telegram. The person is asked whether the chat about the tile that had it gets another one.
    pub(super) async fn topic_is_gone(&self, account: &str, topic: Option<i64>) {
        let change = self.shared.kit.change(account, move |own| {
            for about in own.all::<TileChat>()?.into_iter().filter(|about| about.thread_id == topic) {
                own.put(&TileChat { thread_id: None, topic_from: Some(own.now()), topic_wanted: None, ..about })?;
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

/// Whether a person can be asked for topics now. What waits to be said in their chat goes first, such as that it is paired.
fn may_ask(everyone: &Everyone<'_>, account: &str) -> Result<bool> {
    let waits = everyone.db().prepare_cached("SELECT 1 FROM telegram_outbox WHERE user_id = ?")?.exists([account])?;
    Ok(!waits && links::sent_today(everyone, account, Channel::Telegram)? < links::A_DAY)
}

fn wait_after(failure: &BotFailure) -> Duration {
    match failure.undone {
        Undone::NotYet { after: Some(after) } => after,
        _ => AGAIN,
    }
}

/// What a button below a question about topics asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Press {
    /// The id of the chat about a tile.
    about: String,
    wanted: bool,
    /// The question is about several.
    is_of_several: bool,
}

impl Press {
    /// `None` for anything that is no button of such a question.
    pub fn read(data: &str) -> Option<Self> {
        static PRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\A(topics?):(tc_[A-Za-z0-9_-]{12}):([01])\z").expect("this is a pattern"));
        let press = PRESS.captures(data)?;
        Some(Self { about: press[2].to_owned(), wanted: &press[3] == "1", is_of_several: &press[1] == "topics" })
    }

    fn button(self, label: impl Into<String>) -> Button {
        let question = if self.is_of_several { "topics" } else { "topic" };
        Button { label: label.into(), data: format!("{question}:{}:{}", self.about, u8::from(self.wanted)) }
    }
}

/// The question whether one chat about a tile gets a topic, or what the person decided. A no can be changed there.
fn about_one(about: &TileChat, language: Language) -> Question {
    let button = |label: &str, wanted| Press { about: about.id.clone(), wanted, is_of_several: false }.button(label);
    let title = title_of(about);
    if gets_topic(about) {
        return Question { text: decided(about, language), buttons: Vec::new() };
    }
    let (text, buttons) = match (language, about.topic_wanted) {
        (En, None) => (
            format!("Should your tile chat “{title}” get a topic of its own here? Without one, what it tells you comes to General."),
            vec![button("Yes", true), button("No", false)],
        ),
        (De, None) => (
            format!("Soll dein Kachel-Chat „{title}“ hier ein eigenes Thema bekommen? Ohne eines kommt in „Allgemein“ an, was er dir schreibt."),
            vec![button("Ja", true), button("Nein", false)],
        ),
        (En, Some(_)) => (format!("{} What this tile chat tells you comes to General.", decided(about, language)), vec![button("Make one after all", true)]),
        (De, Some(_)) => (format!("{} Was dieser Kachel-Chat dir schreibt, kommt in „Allgemein“ an.", decided(about, language)), vec![button("Doch eines anlegen", true)]),
    };
    Question { text, buttons: vec![buttons] }
}

/// The question which of a person's chats about tiles get a topic, with a tick at those that do.
fn about_several(all: &[TileChat], language: Language) -> Question {
    let text = match language {
        En => "Which of your tile chats should get a topic of their own here? Press each one that should. What the others tell you comes to General.",
        De => "Welche deiner Kachel-Chats sollen hier ein eigenes Thema bekommen? Drück auf jeden, der eines haben soll. Was die anderen dir schreiben, kommt in „Allgemein“ an.",
    };
    let button = |about: &TileChat| {
        let label = if gets_topic(about) { format!("✓ {}", title_of(about)) } else { title_of(about) };
        vec![Press { about: about.id.clone(), wanted: true, is_of_several: true }.button(label)]
    };
    Question { text: text.to_owned(), buttons: all.iter().map(button).collect() }
}

fn gets_topic(about: &TileChat) -> bool {
    about.thread_id.is_some() || about.topic_wanted == Some(true)
}

fn decided(about: &TileChat, language: Language) -> String {
    let title = title_of(about);
    match (language, gets_topic(about)) {
        (En, true) => format!("“{title}” gets a topic of its own here."),
        (De, true) => format!("„{title}“ bekommt hier ein eigenes Thema."),
        (En, false) => format!("“{title}” gets no topic here."),
        (De, false) => format!("„{title}“ bekommt hier kein Thema."),
    }
}

/// The chat about a tile was removed since.
fn gone(language: Language) -> &'static str {
    if language == En { "This tile chat is no longer there." } else { "Diesen Kachel-Chat gibt es nicht mehr." }
}

/// A title may be somebody else's, so nothing in it becomes a link.
fn title_of(about: &TileChat) -> String {
    Some(unlinked_name(&about.title)).filter(|title| !title.is_empty()).unwrap_or_else(|| about.tile.to_string())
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
    let removed = if everyone.language(account)? == De { "entfernt" } else { "removed" };
    end(everyone, account, chat, topic, Some(&format!("{} ({removed})", about.title)))
}

fn end(everyone: &Everyone<'_>, account: &str, chat: i64, topic: i64, name: Option<&str>) -> Result<()> {
    let mut ends = everyone.db().prepare_cached("INSERT INTO telegram_topic_ends (user_id, chat_id, thread_id, name, queued_at, due_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)")?;
    ends.execute(params![account, chat.to_string(), topic, name, everyone.now().0])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_press_is_read_strictly() {
        let press = |wanted, is_of_several| Press { about: "tc_0123-56789_b".into(), wanted, is_of_several };
        for press in [press(true, false), press(false, false), press(true, true)] {
            let button = press.clone().button("Yes");
            assert!(button.data.len() <= 64);
            assert_eq!(Press::read(&button.data), Some(press));
        }
        for none in ["topic:tc_0123456789ab:2", "topic:tc_0123456789a:1", "topic:as_0123456789ab:1", "x topic:tc_0123456789ab:1", "topic:tc_0123456789ab:1\n", ""] {
            assert_eq!(Press::read(none), None, "{none:?}");
        }
    }
}
