//! What a person switched on for a channel, in `channel_links`, and how much went there today, in `channel_days`.

use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::Everyone;
use tilee_rules::clock::Zone;
use tilee_storage::{Result, Text};

/// How many messages go to a person a day on one channel.
pub const A_DAY: i64 = 40;

/// A way to reach a person. Several are always named in this order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ChannelName")]
pub enum Channel {
    Telegram,
    Mail,
    /// Notifications on their own devices.
    Device,
}

impl Channel {
    pub const ALL: [Self; 3] = [Self::Telegram, Self::Mail, Self::Device];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Telegram => "telegram",
            Self::Mail => "mail",
            Self::Device => "device",
        }
    }
}

/// A switch of a channel. One that is switched on again starts with what is there by then: that is no news.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Switch {
    Off,
    /// What is there now is still to be taken as old.
    OnAnew,
    On,
}

impl Switch {
    pub fn is_on(self) -> bool {
        self != Self::Off
    }

    fn of(kept: i64) -> Self {
        match kept {
            0 => Self::Off,
            1 => Self::OnAnew,
            _ => Self::On,
        }
    }
}

/// A channel that a person switched on.
pub struct Link {
    /// Whether what their assistant says goes there.
    pub assistant: bool,
    /// Whether they are told there that something waits for them.
    pub waits: Switch,
    /// Whether they are told there what somebody asks them.
    pub asks: Switch,
    /// The person's chat with the bot, where the channel is that.
    pub chat: Option<i64>,
    pub since: String,
}

impl Link {
    pub fn of(everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<Option<Self>> {
        let mut link = everyone.db().prepare_cached("SELECT assistant, waits, asks, chat_id, since FROM channel_links WHERE user_id = ? AND channel = ?")?;
        let read = |row: &rusqlite::Row<'_>| {
            let chat = row.get::<_, Option<String>>(3)?.and_then(|chat| chat.parse().ok());
            Ok(Self { assistant: row.get(0)?, waits: Switch::of(row.get(1)?), asks: Switch::of(row.get(2)?), chat, since: row.get(4)? })
        };
        Ok(link.query_one([person, channel.as_str()], read).optional()?)
    }

    /// Switches the channel on, unless it is.
    pub fn make(everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<()> {
        let mut makes = everyone.db().prepare_cached("INSERT INTO channel_links (user_id, channel, since) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")?;
        makes.execute(params![person, channel.as_str(), Text(everyone.now())])?;
        Ok(())
    }

    pub fn delete(everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<()> {
        everyone.db().prepare_cached("DELETE FROM channel_links WHERE user_id = ? AND channel = ?")?.execute([person, channel.as_str()])?;
        Ok(())
    }

    pub(crate) fn set_assistant(everyone: &Everyone<'_>, person: &str, channel: Channel, on: bool) -> Result<()> {
        everyone.db().prepare_cached("UPDATE channel_links SET assistant = ?3 WHERE user_id = ?1 AND channel = ?2")?.execute(params![person, channel.as_str(), on])?;
        Ok(())
    }
}

/// The day it is for a person, by the clock on their wall.
fn today(everyone: &Everyone<'_>, person: &str) -> Result<String> {
    let zone = everyone.choices(person)?.and_then(|choices| Zone::named(&choices.timezone?));
    Ok(zone.unwrap_or_else(Zone::utc).day(everyone.now().0).to_string())
}

/// How many messages went to a person on this channel today.
pub(crate) fn sent_today(everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<i64> {
    let mut sent = everyone.db().prepare_cached("SELECT sent FROM channel_days WHERE user_id = ? AND channel = ? AND day = ?")?;
    Ok(sent.query_one(params![person, channel.as_str(), today(everyone, person)?], |row| row.get(0)).optional()?.unwrap_or(0))
}

/// Counts one more, unless that is more than a day has.
pub fn count(everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<bool> {
    let sent = sent_today(everyone, person, channel)?;
    if sent >= A_DAY {
        return Ok(false);
    }
    let mut counts = everyone.db().prepare_cached(
        "INSERT INTO channel_days (user_id, channel, day, sent) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, channel) DO UPDATE SET day = excluded.day, sent = excluded.sent",
    )?;
    counts.execute(params![person, channel.as_str(), today(everyone, person)?, sent + 1])?;
    Ok(true)
}
