//! What a person sets for their channels, and what they see and put away in the list behind the bell.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::header::USER_AGENT;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get, patch, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Sent, Who};
use tilee_net::{NotSubscribed, Subscription};
use tilee_rules::text;

use crate::links::{self, Channel, Link};
use crate::notices::{self, Asker, Marks, NOTICES, Notice, Stays};
use crate::telegram::{self, Telegram};
use crate::{Channels, OnDevices, devices, waiting};

const SWITCHES: usize = 1024;
const SUBSCRIPTION: usize = 4096;
const KEYS: usize = 64 * 1024;
/// How many entries can be seen or cleared at once, and how long the key of one may be.
const KEYS_MOST: usize = 200;
const KEY_MOST: usize = 200;

pub fn routes(channels: &Channels) -> Routes {
    let on = || channels.clone();
    let routes = Routes::new()
        .at("/api/channels", Who::PERSON, get(channels_of).with_state(on()))
        .at("/api/channels/mail", Who::PERSON, patch(set_mail).with_state(on()))
        .at("/api/notices", Who::PERSON, get(notices_of).with_state(on()))
        .at("/api/notices/seen", Who::PERSON, post(see).with_state(on()))
        .at("/api/notices/dismiss", Who::PERSON, post(put_away).with_state(on()))
        .at("/api/notices/clear", Who::PERSON, post(clear).with_state(on()));
    // The page asks for a code only where there is a bot; whoever asks all the same is told.
    let routes = routes.at("/api/channels/telegram", Who::PERSON, patch(set_telegram).delete(unpair_telegram).with_state(on())).at(
        "/api/channels/telegram/pairing",
        Who::PERSON,
        post(pair_telegram).with_state(on()),
    );
    if channels.0.on_devices.is_none() {
        return routes;
    }
    routes.at("/api/channels/device", Who::PERSON, post(allow_device).patch(set_devices).with_state(on())).at(
        "/api/channels/device/{device}",
        Who::PERSON,
        delete(remove_device).with_state(on()),
    )
}

impl Channels {
    /// How the channels of an account stand: `ChannelsResponse` in the page's types.
    fn state(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Value> {
        let telegram = if let Some(telegram) = &self.0.telegram {
            let (link, bot) = (Link::of(everyone, account, Channel::Telegram)?, telegram.itself());
            json!({
                "bot": bot.name.as_deref(),
                "paired": link.is_some(),
                "since": link.as_ref().map(|link| &link.since),
                "assistant": link.as_ref().is_some_and(|link| link.assistant),
                "asks": link.as_ref().is_none_or(|link| link.asks.is_on()),
                "pairingUntil": telegram::open_until(everyone, account)?,
                "sentToday": links::sent_today(everyone, account, Channel::Telegram)?,
                "topics": bot.topics,
            })
        } else {
            Value::Null
        };
        let mail = if self.0.post.is_set_up() {
            let link = Link::of(everyone, account, Channel::Mail)?;
            json!({
                "address": everyone.address(account)?.map(|address| address.display),
                "on": link.is_some(),
                "assistant": link.is_some_and(|link| link.assistant),
                "sentToday": links::sent_today(everyone, account, Channel::Mail)?,
            })
        } else {
            Value::Null
        };
        let device = if let Some(on) = &self.0.on_devices {
            let link = Link::of(everyone, account, Channel::Device)?;
            json!({
                "key": on.devices.public_key(),
                "devices": devices::list(everyone, account)?,
                "assistant": link.as_ref().is_some_and(|link| link.assistant),
                "waits": link.as_ref().is_none_or(|link| link.waits.is_on()),
                "asks": link.as_ref().is_none_or(|link| link.asks.is_on()),
                "sentToday": links::sent_today(everyone, account, Channel::Device)?,
                "max": devices::MOST,
            })
        } else {
            Value::Null
        };
        Ok(json!({ "telegram": telegram, "mail": mail, "device": device, "perDay": links::A_DAY }))
    }

    /// Has a person change something of their channels, and tells their pages. The answer is how they stand then.
    async fn set(&self, caller: Caller, set: impl FnOnce(&Self, &Everyone<'_>, &str) -> Answer<()> + Send + 'static) -> Answer<Json<Value>> {
        let this = self.clone();
        let change = self.0.shared.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            set(&this, everyone, &caller.account)?;
            this.0.shared.changed(everyone, &caller.account);
            this.state(everyone, &caller.account)
        });
        change.await.map(Json)
    }
}

async fn channels_of(State(channels): State<Channels>, caller: Caller) -> Answer<Json<Value>> {
    let kit = Arc::clone(&channels.0.shared.kit);
    kit.look_at_all(move |everyone| channels.state(everyone, &caller.account)).await.map(Json)
}

impl Channels {
    fn telegram(&self, or_else: &'static str) -> Answer<Arc<Telegram>> {
        self.0.telegram.clone().ok_or_else(|| Refusal::missing("channel_not_set_up", or_else))
    }
}

async fn pair_telegram(State(channels): State<Channels>, caller: Caller) -> Answer<(StatusCode, Json<Value>)> {
    let telegram = channels.telegram("this server has no Telegram bot; its administrator sets one up")?;
    let change = channels.0.shared.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        Ok(json!(telegram.show_code(everyone, &caller.account)?))
    });
    Ok((StatusCode::CREATED, Json(change.await?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TelegramSwitches {
    assistant: Option<bool>,
    asks: Option<bool>,
}

async fn set_telegram(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let TelegramSwitches { assistant, asks } = sent.json(SWITCHES).await?;
    channels.telegram("this server has no Telegram bot")?;
    let set = move |_: &Channels, everyone: &Everyone<'_>, account: &str| {
        if Link::of(everyone, account, Channel::Telegram)?.is_none() {
            return Err(Refusal::conflict("not_paired", "pair a chat with the bot first"));
        }
        if let Some(assistant) = assistant {
            Link::set_assistant(everyone, account, Channel::Telegram, assistant)?;
        }
        if let Some(asks) = asks {
            telegram::set_asks(everyone, account, asks)?;
        }
        Ok(())
    };
    channels.set(caller, set).await
}

async fn unpair_telegram(State(channels): State<Channels>, caller: Caller) -> Answer<Json<Value>> {
    let telegram = channels.telegram("this server has no Telegram bot")?;
    let set = move |_: &Channels, everyone: &Everyone<'_>, account: &str| Ok(telegram.unpair(everyone, &account.into())?);
    channels.set(caller, set).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MailSwitches {
    on: Option<bool>,
    assistant: Option<bool>,
}

async fn set_mail(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let MailSwitches { on, assistant } = sent.json(SWITCHES).await?;
    if !channels.0.post.is_set_up() {
        return Err(Refusal::missing("channel_not_set_up", "this server sends no mail"));
    }
    let set = move |_: &Channels, everyone: &Everyone<'_>, account: &str| {
        if !on.unwrap_or(Link::of(everyone, account, Channel::Mail)?.is_some()) {
            return Ok(Link::delete(everyone, account, Channel::Mail)?);
        }
        if everyone.address(account)?.is_none() {
            return Err(Refusal::conflict("no_address", "confirm an e-mail address for your account first, in Settings, E-mail address"));
        }
        Link::make(everyone, account, Channel::Mail)?;
        if let Some(assistant) = assistant {
            Link::set_assistant(everyone, account, Channel::Mail, assistant)?;
        }
        Ok(())
    };
    channels.set(caller, set).await
}

/// A browser's `PushSubscription`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Subscribed {
    endpoint: String,
    keys: Keys,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Keys {
    p256dh: String,
    auth: String,
}

async fn allow_device(State(channels): State<Channels>, caller: Caller, headers: HeaderMap, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    let Subscribed { endpoint, keys: Keys { p256dh, auth } } = sent.json(SUBSCRIPTION).await?;
    Subscription::parse(&endpoint, &p256dh, &auth).map_err(|why| match why {
        NotSubscribed::Service(why) => Refusal::invalid("not_push_service", why),
        NotSubscribed::Keys(why) => Refusal::invalid("bad_keys", why),
    })?;
    let label = devices::label(headers.get(USER_AGENT).and_then(|browser| browser.to_str().ok()).unwrap_or_default());
    let kit = Arc::clone(&channels.0.shared.kit);
    let change = kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let (shared, account) = (&channels.0.shared, &caller.account);
        let browser = devices::Browser { endpoint: &endpoint, p256dh: &p256dh, auth: &auth, label };
        let Some(device) = devices::allow(shared, everyone, account, browser)? else {
            return Err(Refusal::conflict("too_many_devices", format!("at most {} devices; remove one first", devices::MOST)));
        };
        shared.kit.log.info("device.allowed", &[("account", &format_args!("@{account}"))]);
        shared.changed(everyone, account);
        channels.look_soon(everyone, account);
        Ok(json!({ "device": device, "channels": channels.state(everyone, account)? }))
    });
    Ok((StatusCode::CREATED, Json(change.await?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeviceSwitches {
    assistant: Option<bool>,
    waits: Option<bool>,
    asks: Option<bool>,
}

async fn set_devices(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let DeviceSwitches { assistant, waits, asks } = sent.json(SWITCHES).await?;
    let set = move |channels: &Channels, everyone: &Everyone<'_>, account: &str| {
        if Link::of(everyone, account, Channel::Device)?.is_none() {
            return Err(Refusal::conflict("no_device", "allow notifications on a device first"));
        }
        if let Some(assistant) = assistant {
            Link::set_assistant(everyone, account, Channel::Device, assistant)?;
        }
        waiting::set(everyone, account, waits, asks)?;
        channels.look_soon(everyone, account);
        Ok(())
    };
    channels.set(caller, set).await
}

async fn remove_device(State(channels): State<Channels>, caller: Caller, Path(device): Path<String>) -> Answer<Json<Value>> {
    let set = move |channels: &Channels, everyone: &Everyone<'_>, account: &str| {
        if !devices::remove(&channels.0.shared, everyone, account, &device)? {
            return Err(Refusal::missing("unknown_device", "there is no such device of yours"));
        }
        channels.0.shared.kit.log.info("device.removed", &[("account", &format_args!("@{account}"))]);
        Ok(())
    };
    channels.set(caller, set).await
}

impl Channels {
    fn look_soon(&self, everyone: &Everyone<'_>, account: &str) {
        if let Some(OnDevices { waiting, .. }) = &self.0.on_devices {
            let (waiting, account) = (Arc::clone(waiting), account.into());
            everyone.after(move || waiting.look_soon(&account));
        }
    }

    /// Everything that is listed for a caller, and then what `mark` makes of it, which says whether something changed. The
    /// answer is the list as it is then.
    async fn list(&self, caller: Caller, mark: impl FnOnce(&Everyone<'_>, &str, &[Notice]) -> Answer<bool> + Send + 'static) -> Answer<Json<Value>> {
        let kit = Arc::clone(&self.0.shared.kit);
        let (admins, of) = (kit.settings.admins.clone(), caller.clone());
        let asker = kit.look_at_all(move |everyone| Ok(Asker::of(everyone, &admins, &of)?)).await?;
        let listed = self.0.shared.notices.all(&asker).await?;
        let live = kit.live.clone();
        let change = kit.change_all(move |everyone| {
            caller.still(everyone)?;
            if mark(everyone, &caller.account, &listed)? {
                let pages = Topic::Account(Arc::clone(&caller.account));
                everyone.after(move || live.tell(&pages, &Event::changed(NOTICES)));
            }
            Ok(Marks::of(everyone, &caller.account)?.shown(&listed))
        });
        change.await.map(Json)
    }
}

async fn notices_of(State(channels): State<Channels>, caller: Caller) -> Answer<Json<Value>> {
    channels.list(caller, |_, _, _| Ok(false)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entries {
    keys: Vec<String>,
}

impl Entries {
    async fn read(sent: Sent) -> Answer<Vec<String>> {
        let Self { keys } = sent.json(KEYS).await?;
        if keys.len() > KEYS_MOST {
            return Err(Refusal::invalid("invalid_body", format!("keys has at most {KEYS_MOST} keys")));
        }
        keys.iter().try_for_each(|key| is_key(key))?;
        Ok(keys)
    }
}

fn is_key(key: &str) -> Answer<()> {
    match text::units(key) {
        0 => Err(Refusal::invalid("invalid_body", "a key is not empty")),
        units if units > KEY_MOST => Err(Refusal::invalid("invalid_body", format!("a key has at most {KEY_MOST} characters"))),
        _ => Ok(()),
    }
}

async fn see(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let keys = Entries::read(sent).await?;
    channels.list(caller, move |everyone, account, listed| Ok(notices::see(everyone, account, listed, &keys)?)).await
}

async fn clear(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let keys = Entries::read(sent).await?;
    channels.list(caller, move |everyone, account, listed| Ok(notices::clear(everyone, account, listed, &keys)?)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    key: String,
}

async fn put_away(State(channels): State<Channels>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let Entry { key } = sent.json(KEYS).await?;
    is_key(&key)?;
    let mark = move |everyone: &Everyone<'_>, account: &str, listed: &[Notice]| match notices::put_away(everyone, account, listed, &key)? {
        Ok(()) => Ok(true),
        Err(Stays::Unknown) => Err(Refusal::missing("unknown_notice", "that is not one of your notices now")),
        Err(Stays::Waits) => Err(Refusal::conflict("not_dismissable", "this notice stays until what it is about is done")),
    };
    channels.list(caller, mark).await
}
