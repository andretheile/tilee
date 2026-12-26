//! How the channels of an account stand, as the page shows them in Settings, Notifications.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Time};

use crate::devices::{self, Device};
use crate::links::{self, Channel, Link};
use crate::{Channels, telegram};

/// What a person has switched on, for each way that the server has.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ChannelsResponse")]
pub struct Stand {
    /// Null while the server tells no devices, or its address is not one with `https`: there a browser takes nothing.
    device: Option<OnDevices>,
    /// Null while the server sends no mail.
    mail: Option<ByMail>,
    /// How many messages go to a person a day on one channel.
    per_day: i64,
    /// Null while the server has no bot.
    telegram: Option<InTelegram>,
}

/// The person's chat with the server's bot.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TelegramChannel")]
struct InTelegram {
    /// Questions from people about a tile come here too, with a button for each answer.
    asks: bool,
    /// What the assistant wants to tell comes here too.
    assistant: bool,
    /// The bot's name without "@", once Telegram said it.
    bot: Option<String>,
    paired: bool,
    /// Until when the last code can still be sent to the bot. The code itself is shown once, in the answer that made it.
    pairing_until: Option<Time>,
    sent_today: i64,
    /// When it was paired.
    since: Option<String>,
    /// Each chat about a tile has a topic of its own there.
    topics: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "MailChannel")]
struct ByMail {
    /// The one that the account confirmed; without one mail cannot be switched on.
    address: Option<String>,
    assistant: bool,
    on: bool,
    sent_today: i64,
}

/// Notifications on the person's own devices.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "DeviceChannel")]
struct OnDevices {
    /// The devices are told of questions from people about a tile.
    asks: bool,
    assistant: bool,
    devices: Vec<Device>,
    /// The hub's public key, which a browser wants for its subscription.
    key: String,
    /// How many devices there can be.
    max: i64,
    sent_today: i64,
    /// The devices are told when something begins to wait for the person.
    waits: bool,
}

impl Stand {
    pub fn of(channels: &Channels, everyone: &Everyone<'_>, account: &str) -> Answer<Self> {
        let link = |channel| Link::of(everyone, account, channel);
        let sent_today = |channel| links::sent_today(everyone, account, channel);
        let telegram = if let Some(telegram) = &channels.0.telegram {
            let (link, bot) = (link(Channel::Telegram)?, telegram.itself());
            Some(InTelegram {
                asks: link.as_ref().is_none_or(|link| link.asks.is_on()),
                assistant: link.as_ref().is_some_and(|link| link.assistant),
                bot: bot.name.as_deref().map(Into::into),
                paired: link.is_some(),
                pairing_until: telegram::open_until(everyone, account)?,
                sent_today: sent_today(Channel::Telegram)?,
                since: link.map(|link| link.since),
                topics: bot.topics,
            })
        } else {
            None
        };
        let mail = if channels.0.post.is_set_up() {
            let link = link(Channel::Mail)?;
            Some(ByMail {
                address: everyone.address(account)?.map(|address| address.display),
                assistant: link.as_ref().is_some_and(|link| link.assistant),
                on: link.is_some(),
                sent_today: sent_today(Channel::Mail)?,
            })
        } else {
            None
        };
        let device = if let Some(on) = &channels.0.on_devices {
            let link = link(Channel::Device)?;
            Some(OnDevices {
                asks: link.as_ref().is_none_or(|link| link.asks.is_on()),
                assistant: link.as_ref().is_some_and(|link| link.assistant),
                devices: devices::list(everyone, account)?,
                key: on.devices.public_key().to_owned(),
                max: devices::MOST,
                sent_today: sent_today(Channel::Device)?,
                waits: link.as_ref().is_none_or(|link| link.waits.is_on()),
            })
        } else {
            None
        };
        Ok(Self { device, mail, per_day: links::A_DAY, telegram })
    }
}
