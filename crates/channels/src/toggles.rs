//! What a person switches in Settings, Notifications, as it stands: for an agent that asks them to press one. Only they
//! do, on their page.

use tilee_kit::{Answer, Everyone};

use crate::Channels;
use crate::links::{Channel, Link};

/// One of these switches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Toggle {
    TelegramAssistant,
    TelegramAsks,
    MailOn,
    MailAssistant,
    DeviceAssistant,
    DeviceWaits,
    DeviceAsks,
}

/// What there is to do before a switch can be pressed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lacks {
    /// This server has no such way to people.
    Way,
    /// The person has paired no chat in Telegram.
    Pairing,
    /// They have confirmed no e-mail address.
    Address,
    /// They do not have mail switched on, which this is a part of.
    Mail,
    /// They allow notifications on no device.
    Device,
}

impl Toggle {
    pub const ALL: [Self; 7] = [Self::TelegramAssistant, Self::TelegramAsks, Self::MailOn, Self::MailAssistant, Self::DeviceAssistant, Self::DeviceWaits, Self::DeviceAsks];

    /// The way that it is for, and its name there: `telegram.assistant`.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TelegramAssistant => "telegram.assistant",
            Self::TelegramAsks => "telegram.asks",
            Self::MailOn => "mail.on",
            Self::MailAssistant => "mail.assistant",
            Self::DeviceAssistant => "device.assistant",
            Self::DeviceWaits => "device.waits",
            Self::DeviceAsks => "device.asks",
        }
    }

    fn channel(self) -> Channel {
        match self {
            Self::TelegramAssistant | Self::TelegramAsks => Channel::Telegram,
            Self::MailOn | Self::MailAssistant => Channel::Mail,
            Self::DeviceAssistant | Self::DeviceWaits | Self::DeviceAsks => Channel::Device,
        }
    }
}

impl Channels {
    /// Whether a person has this switched on, or why they cannot switch it now.
    pub fn toggle(&self, everyone: &Everyone<'_>, person: &str, toggle: Toggle) -> Answer<Result<bool, Lacks>> {
        let channel = toggle.channel();
        if !self.0.shared.ways.contains(&channel) {
            return Ok(Err(Lacks::Way));
        }
        if channel == Channel::Mail && everyone.address(person)?.is_none() {
            return Ok(Err(Lacks::Address));
        }
        let link = Link::of(everyone, person, channel)?;
        Ok(match (toggle, link) {
            (Toggle::MailOn, link) => Ok(link.is_some()),
            (Toggle::TelegramAssistant | Toggle::MailAssistant | Toggle::DeviceAssistant, Some(link)) => Ok(link.assistant),
            (Toggle::TelegramAsks | Toggle::DeviceAsks, Some(link)) => Ok(link.asks.is_on()),
            (Toggle::DeviceWaits, Some(link)) => Ok(link.waits.is_on()),
            (Toggle::TelegramAssistant | Toggle::TelegramAsks, None) => Err(Lacks::Pairing),
            (Toggle::MailAssistant, None) => Err(Lacks::Mail),
            (Toggle::DeviceAssistant | Toggle::DeviceWaits | Toggle::DeviceAsks, None) => Err(Lacks::Device),
        })
    }
}
