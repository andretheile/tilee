//! What people do in their chats with the bot, as it comes, and what each of it is: a pairing, the end of one, a message for
//! an assistant, a press on a button, or a stranger's.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use regex::Regex;
use tilee_kit::{Answer, Everyone};
use tilee_net::{Came, FromPerson, Heard, Update};
use tilee_rules::{say, text};
use tilee_storage::{Result, State};
use tokio::time::sleep;

use super::pairing::{Found, account_of, code_in};
use super::words::{self, Says};
use super::{Itself, TOPICS, Telegram};

/// The hub could not keep what came, so Telegram is asked for it again after this long.
const AGAIN: Duration = Duration::from_secs(5);

/// Whether the bot had topics when it was asked last.
pub(crate) fn had_topics(everyone: &Everyone<'_>) -> Result<bool> {
    Ok(everyone.db().query_one("SELECT topics FROM telegram_offset", [], |row| row.get(0))?)
}

impl Telegram {
    pub(super) async fn listen(self: Arc<Self>) {
        let (kit, mut listening) = (Arc::clone(&self.shared.kit), self.bot.listen());
        loop {
            if let Err(error) = self.listen_once(&mut listening).await {
                kit.log.warn("telegram.not-kept", &[("error", &error)]);
                sleep(AGAIN).await;
            }
        }
    }

    async fn listen_once(self: &Arc<Self>, listening: &mut tilee_net::Listening) -> Answer<()> {
        let kit = &self.shared.kit;
        let from = kit.look_at_all(|everyone| Ok(everyone.db().query_one("SELECT next FROM telegram_offset", [], |row| row.get(0))?)).await?;
        let heard = listening.next(from).await;
        let _going = kit.work.going();
        match heard {
            Heard::Itself { name, topics } => self.introduced(name.into(), topics).await,
            Heard::Updates { updates, next } => {
                let this = Arc::clone(self);
                kit.change_all(move |everyone| Ok(this.take(everyone, &updates, next)?)).await
            }
        }
    }

    async fn introduced(&self, name: Arc<str>, topics: bool) -> Answer<()> {
        let (kit, before) = (&self.shared.kit, self.itself());
        if topics != before.topics {
            kit.change_all(move |everyone| Ok(everyone.db().execute("UPDATE telegram_offset SET topics = ?", [topics])?)).await?;
            kit.log.info("telegram.topics", &[("on", &topics)]);
        }
        if before.name.is_none() {
            kit.log.info("telegram.ready", &[("bot", &format_args!("t.me/{name}"))]);
        }
        *self.itself_mut() = Itself { name: Some(name), topics };
        if topics && !before.topics {
            kit.work.soon(TOPICS);
        }
        Ok(())
    }

    /// Keeps what each of the updates is, and from which number to listen on.
    fn take(&self, everyone: &Everyone<'_>, updates: &[Update], next: i64) -> Result<()> {
        everyone.db().prepare_cached("UPDATE telegram_offset SET next = ?")?.execute([next])?;
        for update in updates {
            // One that cannot be taken does not hold up the others.
            if let Err(error) = self.decide(everyone, update) {
                self.shared.kit.log.warn("telegram.update-skipped", &[("update", &update.number), ("error", &error)]);
            }
        }
        Ok(())
    }

    fn decide(&self, everyone: &Everyone<'_>, update: &Update) -> Result<()> {
        match &update.came {
            Came::Message(message) => self.hear(everyone, update.number, message),
            Came::TooLarge { chat: Some(chat) } if self.answers_strangers(everyone) => {
                self.say_straight(everyone, *chat, words::too_large(&self.shared.kit.settings.name));
                Ok(())
            }
            Came::TooLarge { .. } => Ok(()),
            Came::Press(press) => self.press(everyone, press),
        }
    }

    fn hear(&self, everyone: &Everyone<'_>, number: i64, message: &FromPerson) -> Result<()> {
        let &FromPerson { chat, topic, ref text, .. } = message;
        let Some(account) = account_of(everyone, chat)? else { return self.hear_stranger(everyone, chat, text) };
        // A chat can always leave, also that of a suspended account: it only takes away.
        if is_unpair(text) {
            return self.leave(everyone, &account, chat);
        }
        if everyone.state(&account)? != State::Served {
            return Ok(());
        }
        if let Some(code) = code_in(text) {
            match self.codes.find(everyone, chat, &code)? {
                Found::Account(whose) if whose == account => return self.pair(everyone, &account, chat),
                // The code stays good for its account.
                Found::Account(whose) => {
                    self.shared.kit.log.info("telegram.pairing-refused", &[("account", &format_args!("@{whose}")), ("why", &"the chat is another account's")]);
                    return self.reply(everyone, &account, chat, None, Says::Occupied);
                }
                Found::NotLookedAt => return self.reply(everyone, &account, chat, topic, Says::Tries),
                Found::Nobody => {}
            }
        }
        self.receive(everyone, &account, number, message)
    }

    /// A code pairs a chat that is nobody's. Whatever else it sends gets one fixed sentence, and is forgotten.
    fn hear_stranger(&self, everyone: &Everyone<'_>, chat: i64, text: &str) -> Result<()> {
        if let Some(code) = code_in(text)
            && let Found::Account(account) = self.codes.find(everyone, chat, &code)?
        {
            return self.pair(everyone, &account, chat);
        }
        if self.answers_strangers(everyone) {
            self.say_straight(everyone, chat, words::to_stranger(&self.shared.kit.settings.name));
        }
        Ok(())
    }

    /// The chat ends its pairing itself. It is told straight, as nothing of it is kept any more.
    fn leave(&self, everyone: &Everyone<'_>, account: &Arc<str>, chat: i64) -> Result<()> {
        self.say_straight(everyone, chat, Says::Unpaired.text(everyone, account, &self.shared.kit.settings.name)?);
        self.forget_chat(everyone, account, say!("channel.telegram.unpaired_by_chat"))
    }
}

fn is_unpair(message: &str) -> bool {
    static UNPAIR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?i)/unpair(?:@[A-Za-z0-9_]{1,64})?$").expect("this is a pattern"));
    UNPAIR.is_match(text::trim(message))
}
