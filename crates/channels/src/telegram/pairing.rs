//! Which chat is whose. A person sends the bot a code that Settings showed them, which is good for ten minutes and once.
//! Of Telegram the hub keeps the chat's number, and of a chat that nobody paired nothing.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::limits::Failures;
use tilee_kit::secrets::{self, Key, ServerSecret};
use tilee_kit::{Everyone, Time};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Result, Text};

use super::outbox::{Goes, What};
use super::words::Says;
use super::{Telegram, topics};
use crate::Remark;
use crate::links::{Channel, Link};

/// The letters of a code: no 0, O, 1 or I, so that it is read and typed without doubt.
const LETTERS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LENGTH: usize = 12;
/// How long a code is good, and for how long a wrong one counts.
const GOOD: Duration = Duration::from_secs(10 * 60);
/// How many wrong codes a chat may send, and all of them together, before none is even compared.
const WRONG_OF_CHAT: usize = 5;
const WRONG_IN_ALL: usize = 5000;

pub struct Codes {
    key: Key,
    /// A chat is counted under a name that only this server can make.
    chats: Key,
    of_chat: Failures<String>,
    in_all: Failures<()>,
}

/// Whose a code is.
#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    Account(Arc<str>),
    Nobody,
    /// Too many wrong ones came, so it was not looked at.
    NotLookedAt,
}

/// A code as its person sees it, once.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TelegramPairingResponse")]
pub struct Code {
    code: String,
    /// It is good until then, and once.
    expires_at: Time,
    /// The bot's name without "@", once Telegram said it.
    bot: Option<String>,
    /// Opens the chat with the bot and sends it the code.
    link: Option<String>,
}

impl Codes {
    pub fn new(secret: &ServerSecret) -> Self {
        Self {
            key: secret.key("telegram pairing codes v1"),
            chats: secret.key("telegram chat limits v1"),
            of_chat: Failures::new(WRONG_OF_CHAT, GOOD),
            in_all: Failures::new(WRONG_IN_ALL, GOOD).room_for(1),
        }
    }

    /// A new code for an account, in place of one that it had.
    fn make(&self, everyone: &Everyone<'_>, account: &str) -> Result<(String, Time)> {
        let code: String = secrets::random_bytes::<LENGTH>().iter().map(|byte| LETTERS[usize::from(byte % 32)] as char).collect();
        let until = everyone.now() + GOOD;
        let mut makes = everyone.db().prepare_cached("INSERT OR REPLACE INTO channel_pairings (user_id, code_hash, expires_at) VALUES (?, ?, ?)")?;
        makes.execute(params![account, self.key.sign(&code), until.0])?;
        Ok((code, until))
    }

    /// Whose code a chat sent.
    pub fn find(&self, everyone: &Everyone<'_>, chat: i64, code: &str) -> Result<Found> {
        let (chat, now) = (self.chats.sign_text(&chat.to_string()), everyone.now());
        if self.of_chat.check(&chat, None, now).and_then(|()| self.in_all.check(&(), None, now)).is_err() {
            return Ok(Found::NotLookedAt);
        }
        let mut whose = everyone.db().prepare_cached("SELECT user_id FROM channel_pairings WHERE code_hash = ? AND expires_at > ?")?;
        let account: Option<Arc<str>> = whose.query_one(params![self.key.sign(code), now.0], |row| row.get(0)).optional()?;
        Ok(account.map_or_else(
            || {
                self.of_chat.fail(chat, None, now);
                self.in_all.fail((), None, now);
                Found::Nobody
            },
            Found::Account,
        ))
    }
}

/// The code that a message is, alone or after `/start`: its letters, or three groups of four with dashes, large or small.
/// An ordinary word is none, and so is no try.
pub fn code_in(text: &str) -> Option<String> {
    let text = tilee_rules::text::trim(text);
    let code = match text.split_once(char::is_whitespace) {
        Some((command, code)) if super::inbox::command_of(command).as_deref() == Some("start") => code.trim_start(),
        _ => text,
    };
    let bare = if code.len() == LENGTH + 2 {
        let groups: Vec<_> = code.split('-').collect();
        if groups.iter().any(|group| group.len() != 4) {
            return None;
        }
        groups.concat()
    } else {
        code.to_owned()
    };
    let bare = bare.to_ascii_uppercase();
    (bare.len() == LENGTH && bare.bytes().all(|letter| LETTERS.contains(&letter))).then_some(bare)
}

pub fn account_of(everyone: &Everyone<'_>, chat: i64) -> Result<Option<Arc<str>>> {
    let mut account = everyone.db().prepare_cached("SELECT user_id FROM channel_links WHERE channel = 'telegram' AND chat_id = ?")?;
    Ok(account.query_one([chat.to_string()], |row| row.get(0)).optional()?)
}

pub fn chat_of(everyone: &Everyone<'_>, account: &str) -> Result<Option<i64>> {
    Ok(Link::of(everyone, account, Channel::Telegram)?.and_then(|link| link.chat))
}

/// Until when the account's open code is good, if it has one.
pub fn open_until(everyone: &Everyone<'_>, account: &str) -> Result<Option<Time>> {
    let mut until = everyone.db().prepare_cached("SELECT expires_at FROM channel_pairings WHERE user_id = ? AND expires_at > ?")?;
    Ok(until.query_one(params![account, everyone.now().0], |row| row.get(0).map(Time)).optional()?)
}

impl Telegram {
    pub(crate) fn show_code(&self, everyone: &Everyone<'_>, account: &str) -> Result<Code> {
        let (code, expires_at) = self.codes.make(everyone, account)?;
        self.shared.kit.log.info("telegram.pairing", &[("account", &format_args!("@{account}"))]);
        let bot = self.itself().name.map(|bot| bot.to_string());
        let link = bot.as_ref().map(|bot| format!("https://t.me/{bot}?start={code}"));
        Ok(Code { code: [&code[..4], &code[4..8], &code[8..]].join("-"), expires_at, bot, link })
    }

    /// The code was right, so the chat is the account's now: it had none, or this very one. An account has one chat, and one
    /// that it had before leaves it.
    pub(super) fn pair(&self, everyone: &Everyone<'_>, account: &Arc<str>, chat: i64) -> Result<()> {
        let before = chat_of(everyone, account)?;
        let db = everyone.db();
        db.prepare_cached("DELETE FROM channel_pairings WHERE user_id = ?")?.execute([account])?;
        db.prepare_cached("DELETE FROM telegram_outbox WHERE user_id = ?")?.execute([account])?;
        let mut pairs = db.prepare_cached(
            "INSERT INTO channel_links (user_id, channel, chat_id, since) VALUES (?, 'telegram', ?, ?)
             ON CONFLICT (user_id, channel) DO UPDATE SET chat_id = excluded.chat_id, since = excluded.since",
        )?;
        pairs.execute(params![account, chat.to_string(), Text(everyone.now())])?;
        self.reply(everyone, account, chat, None, Says::Paired)?;
        let is_replaced = before.is_some_and(|before| before != chat);
        self.shared.kit.log.info("telegram.paired", &[("account", &format_args!("@{account}")), ("in_place_of_another", &is_replaced)]);
        self.shared.changed(everyone, account);
        if is_replaced {
            self.board_says(everyone, account, say!("channel.telegram.replaced"));
        }
        if before != Some(chat) {
            self.topics_anew(everyone, account, topics::Chat::Another)?;
        }
        Ok(())
    }

    /// Ends the pairing for the person at the board, with a code that is still open.
    pub fn unpair(&self, everyone: &Everyone<'_>, account: &Arc<str>) -> Result<()> {
        everyone.db().prepare_cached("DELETE FROM channel_pairings WHERE user_id = ?")?.execute([account])?;
        self.forget_chat(everyone, account, say!("channel.telegram.unpaired"))
    }

    /// Forgets the account's chat, and what waited from it or for it. The board says why.
    pub(super) fn forget_chat(&self, everyone: &Everyone<'_>, account: &Arc<str>, why: Sentence) -> Result<()> {
        let had = chat_of(everyone, account)?.is_some();
        for table in ["telegram_inbox", "telegram_outbox"] {
            everyone.db().prepare_cached(&format!("DELETE FROM {table} WHERE user_id = ?"))?.execute([account])?;
        }
        Link::delete(everyone, account, Channel::Telegram)?;
        if had {
            self.shared.kit.log.info("telegram.unpaired", &[("account", &format_args!("@{account}"))]);
            self.board_says(everyone, account, why);
            self.shared.phone_way_gone(everyone, account)?;
            self.topics_anew(everyone, account, topics::Chat::None)?;
        }
        self.shared.changed(everyone, account);
        Ok(())
    }

    fn board_says(&self, everyone: &Everyone<'_>, account: &Arc<str>, sentence: Sentence) {
        self.shared.remark(everyone, Remark { account: Arc::clone(account), channel: Channel::Telegram, sentence, run: None, tile_chat: None });
    }

    /// Says something of the hub's own in a chat, where it is not told on the board when it does not go.
    pub(super) fn reply(&self, everyone: &Everyone<'_>, account: &str, chat: i64, topic: Option<i64>, says: Says) -> Result<()> {
        let text = says.text(everyone, account, &self.shared.kit.settings.name)?;
        self.queue(everyone, account, chat, &Goes { topic, ..What::OfHub(&text).into() })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_is_read_as_people_send_it() {
        let code = Some("ABCDEFGH2345".to_owned());
        for text in ["ABCDEFGH2345", " abcd-efgh-2345\n", "/start ABCDEFGH2345", "/START@tilee_bot  abcd-EFGH-2345"] {
            assert_eq!(code_in(text), code, "{text}");
        }
        for text in [
            "",
            "hello",
            "ABCDEFGH234",
            "ABCDEFGH23456",
            "ABCDEFGH0345",
            "ABCDE-FGH-2345",
            "ABC-DEFGH-2345",
            "/begin ABCDEFGH2345",
            "my ABCDEFGH2345",
            "ABCD--EFGH2345",
            "ÄBCDEFGH234",
        ] {
            assert_eq!(code_in(text), None, "{text}");
        }
    }
}
