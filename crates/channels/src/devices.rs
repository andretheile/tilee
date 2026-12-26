//! Notifications on the devices that a person allowed them on: which these are, in `devices`, and what waits to go to
//! each, in `device_outbox`. The table is all there is of it: a hub that starts goes on where the last one ended.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::{OptionalExtension as _, Row, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::secrets::{self, Key};
use tilee_kit::{Answer, Everyone, Round, Time};
use tilee_net::{Notice, Pushed, Pushes, Subscription};
use tilee_rules::{Language, say, text};
use tilee_storage::{Result, State, Text};

use crate::again::{LATE, next_try};
use crate::links::{Channel, Link};
use crate::{Remark, Shared};

pub const MOST: i64 = 10;
/// How many go to the push services at once. A device gets its own one after the other.
const PLACES: usize = 20;
/// The first line of what is said, up to so many characters.
const BODY: usize = 240;

/// A device as the page sees it: neither its address nor its keys.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "DeviceEntry")]
pub struct Device {
    id: String,
    /// Its browser and system.
    label: String,
    /// When it was allowed.
    since: String,
}

/// What a message is. One that is still on its way to a device is replaced by the next of its kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Routine,
    Tell,
    Line,
    Waits,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Routine => "routine",
            Self::Tell => "tell",
            Self::Line => "line",
            Self::Waits => "waits",
        }
    }
}

/// What a message says, as it is kept while it waits.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Said {
    pub kind: Kind,
    /// What stands above it, unless the tile has a title: a routine's, or a tile's as it was. Otherwise it is the board's.
    pub title: Option<String>,
    /// The tile whose title, as it is when the message goes, stands above it.
    pub widget: Option<String>,
    pub body: String,
    /// The page's path that a press opens.
    #[serde(rename = "navigate")]
    pub opens: String,
    /// Where the board says that it did not go: `assistant`, or `assistant:<tile>` for the chat about a tile.
    #[serde(rename = "conversation")]
    pub said_in: String,
}

impl Said {
    fn tile_chat(&self) -> Option<Arc<str>> {
        self.said_in.strip_prefix("assistant:").map(Into::into)
    }
}

pub struct Devices {
    shared: Arc<Shared>,
    pushes: Pushes,
    topics: Key,
}

/// A message that goes to a device now.
struct Going {
    id: i64,
    account: Arc<str>,
    device: String,
    /// `None` for an address that the hub does not post to any more.
    to: Option<Subscription>,
    topic: String,
    said: Said,
    is_told: bool,
    asked_at: Time,
    tries: i64,
    language: Language,
}

impl Devices {
    /// Begins with what waits. The round that is given looks at it.
    pub fn begin(shared: &Arc<Shared>, pushes: Pushes) -> (Arc<Self>, Round) {
        let kit = &shared.kit;
        let this = Arc::new(Self { shared: Arc::clone(shared), pushes, topics: kit.secret.key("device topics v1") });
        // This is asked before any round, and so is done before.
        let unknown = kit.change_all(drop_unknown);
        let log = kit.log.clone();
        kit.work.begin(async move {
            match unknown.await {
                Ok(accounts) => accounts.iter().for_each(|account| log.warn("device.send-unknown", &[("account", &format_args!("@{account}")), ("then", &"not sent again")])),
                Err(error) => log.warn("device.outbox-failed", &[("error", &error)]),
            }
        });
        let (finds, sends) = (Arc::clone(&this), Arc::clone(&this));
        let next = move |places| Arc::clone(&finds).due(places);
        let round = kit.work.queue("devices", Duration::from_secs(5), PLACES, next, move |going| Arc::clone(&sends).send(going));
        round.soon();
        (this, round)
    }

    pub fn public_key(&self) -> &str {
        self.pushes.public_key()
    }

    /// Puts a message among those that wait, for every device of the account.
    pub fn say(&self, everyone: &Everyone<'_>, account: &str, said: Said, is_told: bool) -> Result<()> {
        let topic = &self.topics.sign_text(&format!("{account}\n{}", said.kind.as_str()))[..32];
        let said = Said { body: first_line(&said.body), ..said };
        let mut says = everyone.db().prepare_cached(
            "INSERT INTO device_outbox (user_id, device, topic, body, notify, queued_at, due_at) SELECT user_id, id, ?2, ?3, ?4, ?5, ?5 FROM devices WHERE user_id = ?1",
        )?;
        says.execute(params![account, topic, serde_json::to_string(&said)?, is_told, everyone.now().0])?;
        Ok(())
    }

    async fn due(self: Arc<Self>, places: usize) -> Answer<Vec<Going>> {
        let shared = Arc::clone(&self.shared);
        self.shared.kit.change_all(move |everyone| Ok(due(&shared, everyone, places)?)).await
    }

    async fn send(self: Arc<Self>, going: Going) {
        let pushed = match &going.to {
            Some(to) => {
                let (title, badge) = tokio::join!(self.title(&going), self.shared.notices.waiting(&self.shared.kit, &going.account));
                let opens = format!("{}{}", self.shared.kit.settings.origin, going.said.opens);
                let notice = Notice { title: &title, body: &going.said.body, opens: &opens, badge: badge.unwrap_or(0), language: going.language.as_str(), topic: &going.topic };
                self.pushes.send(to, &notice, self.shared.kit.clock.now().into()).await
            }
            None => Pushed::Refused { why: "address".into() },
        };
        let shared = Arc::clone(&self.shared);
        if let Err(error) = self.shared.kit.change_all(move |everyone| Ok(went(&shared, everyone, &going, pushed)?)).await {
            self.shared.kit.log.warn("device.outbox-failed", &[("error", &error)]);
        }
    }

    /// The tile's as it is now, or what stood above the message when it was asked for, or the board's.
    async fn title(&self, Going { account, said, language, .. }: &Going) -> String {
        let title = |tile: Option<&String>| self.shared.title(Arc::clone(account), tile.cloned(), *language);
        if let Some(tile) = &said.widget
            && let Some(title) = title(Some(tile)).await
        {
            return title;
        }
        if let Some(title) = &said.title {
            return title.clone();
        }
        title(None).await.unwrap_or_else(|| if *language == Language::De { "Mein Board" } else { "My board" }.into())
    }
}

/// The devices of an account, the first allowed first.
pub fn list(everyone: &Everyone<'_>, account: &str) -> Result<Vec<Device>> {
    let mut devices = everyone.db().prepare_cached("SELECT id, label, created_at FROM devices WHERE user_id = ? ORDER BY created_at, id")?;
    let devices = devices.query_map([account], |row| Ok(Device { id: row.get(0)?, label: row.get(1)?, since: row.get(2)? }))?;
    Ok(devices.collect::<rusqlite::Result<_>>()?)
}

pub fn has(everyone: &Everyone<'_>, account: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM devices WHERE user_id = ?")?.exists([account])?)
}

/// What a browser gave of itself.
pub struct Browser<'a> {
    pub endpoint: &'a str,
    pub p256dh: &'a str,
    pub auth: &'a str,
    pub label: String,
}

/// Has a browser be a device of the account. One that is there already keeps its place; one that was another account's is
/// that no longer, as somebody else signed in on it. `None` when the account has as many as it can.
pub fn allow(shared: &Arc<Shared>, everyone: &Everyone<'_>, account: &str, browser: Browser<'_>) -> Result<Option<Device>> {
    let Browser { endpoint, p256dh, auth, label } = browser;
    let db = everyone.db();
    let known = db.prepare_cached("SELECT id, user_id, created_at FROM devices WHERE endpoint = ?")?;
    let known: Option<(String, String, String)> = { known }.query_one([endpoint], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional()?;
    if let Some((id, _, since)) = known.as_ref().filter(|(_, owner, _)| owner == account) {
        db.prepare_cached("UPDATE devices SET p256dh = ?, auth = ?, label = ? WHERE id = ?")?.execute([p256dh, auth, &label, id])?;
        return Ok(Some(Device { id: id.clone(), label, since: since.clone() }));
    }
    let count: i64 = db.prepare_cached("SELECT COUNT(*) FROM devices WHERE user_id = ?")?.query_one([account], |row| row.get(0))?;
    if count >= MOST {
        return Ok(None);
    }
    if let Some((id, owner, _)) = known {
        remove(shared, everyone, &owner, &id)?;
    }
    let device = Device { id: format!("dev_{}", secrets::random::<12>()), label, since: everyone.now().to_string() };
    db.prepare_cached("INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")?.execute([
        &device.id,
        account,
        endpoint,
        p256dh,
        auth,
        &device.label,
        &device.since,
    ])?;
    Link::make(everyone, account, Channel::Device)?;
    Ok(Some(device))
}

/// Takes a device from an account, and says whether it had it. With the last one the channel goes too.
pub fn remove(shared: &Arc<Shared>, everyone: &Everyone<'_>, account: &str, id: &str) -> Result<bool> {
    if everyone.db().prepare_cached("DELETE FROM devices WHERE user_id = ? AND id = ?")?.execute([account, id])? == 0 {
        return Ok(false);
    }
    if !has(everyone, account)? {
        Link::delete(everyone, account, Channel::Device)?;
        everyone.db().prepare_cached("DELETE FROM device_waits WHERE user_id = ?")?.execute([account])?;
        shared.phone_way_gone(everyone, account)?;
    }
    shared.changed(everyone, account);
    Ok(true)
}

/// Forgets what the hub gave to a push service when it ended. It may have arrived, and would arrive twice.
fn drop_unknown(everyone: &Everyone<'_>) -> Answer<Vec<String>> {
    let mut unknown = everyone.db().prepare_cached("DELETE FROM device_outbox WHERE sending = 1 RETURNING user_id")?;
    Ok(unknown.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
}

/// Finds what is to go now, and forgets what is not to go any more.
fn due(shared: &Arc<Shared>, everyone: &Everyone<'_>, places: usize) -> Result<Vec<Going>> {
    let (db, now) = (everyone.db(), everyone.now().0);
    let mut late = db.prepare_cached("DELETE FROM device_outbox WHERE sending = 0 AND queued_at <= ? RETURNING user_id, body, notify")?;
    for late in late.query_map([now - LATE], |row| Ok((row.get(0)?, said(row)?, row.get(2)?)))? {
        let (account, said, is_told): (Arc<str>, _, _) = late?;
        shared.kit.log.warn("device.dropped", &[("account", &format_args!("@{account}")), ("why", &"not sent within an hour")]);
        if is_told {
            shared.remark(everyone, Remark { account, channel: Channel::Device, sentence: say!("channel.device.gave_up"), run: None, tile_chat: said.tile_chat() });
        }
    }
    let mut due = db.prepare_cached(
        "SELECT o.*, d.endpoint, d.p256dh, d.auth FROM device_outbox o JOIN devices d ON d.id = o.device
         WHERE o.id IN (SELECT MIN(id) FROM device_outbox WHERE due_at <= ? GROUP BY device HAVING MAX(sending) = 0) ORDER BY o.id",
    )?;
    let mut rows = due.query([now])?;
    let mut going = Vec::new();
    while let Some(row) = rows.next()?.filter(|_| going.len() < places) {
        let (id, account): (i64, Arc<str>) = (row.get("id")?, row.get("user_id")?);
        if everyone.state(&account)? != State::Served {
            db.prepare_cached("DELETE FROM device_outbox WHERE id = ?")?.execute([id])?;
            shared.kit.log.info("device.dropped", &[("account", &format_args!("@{account}")), ("why", &"the account is suspended")]);
            continue;
        }
        db.prepare_cached("UPDATE device_outbox SET sending = 1 WHERE id = ?")?.execute([id])?;
        let (endpoint, p256dh, auth): (String, String, String) = (row.get("endpoint")?, row.get("p256dh")?, row.get("auth")?);
        going.push(Going {
            id,
            language: everyone.language(&account)?,
            account,
            device: row.get("device")?,
            to: Subscription::parse(&endpoint, &p256dh, &auth).ok(),
            topic: row.get("topic")?,
            said: said(row)?,
            is_told: row.get("notify")?,
            asked_at: Time(row.get("queued_at")?),
            tries: row.get("tries")?,
        });
    }
    Ok(going)
}

fn said(row: &Row<'_>) -> rusqlite::Result<Said> {
    let body: String = row.get("body")?;
    serde_json::from_str(&body).map_err(|error| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, error.into()))
}

/// What became of a message.
fn went(shared: &Arc<Shared>, everyone: &Everyone<'_>, going: &Going, pushed: Pushed) -> Result<()> {
    let (db, now) = (everyone.db(), everyone.now());
    let (log, account) = (&shared.kit.log, &going.account);
    let later = |tries: i64, due: i64| db.prepare_cached("UPDATE device_outbox SET sending = 0, tries = ?, due_at = ? WHERE id = ?")?.execute([tries, due, going.id]);
    let over = || db.prepare_cached("DELETE FROM device_outbox WHERE id = ?")?.execute([going.id]);
    let remark = |sentence, tile_chat| shared.remark(everyone, Remark { account: Arc::clone(account), channel: Channel::Device, sentence, run: None, tile_chat });
    let not_sent = |why: &str, then: &str| log.warn("device.not-sent", &[("account", &format_args!("@{account}")), ("why", &why), ("then", &then)]);
    match pushed {
        Pushed::Taken => {
            over()?;
            db.prepare_cached("UPDATE devices SET last_ok = ? WHERE id = ?")?.execute(params![Text(now), going.device])?;
        }
        Pushed::Gone => {
            let label: Option<String> = db.prepare_cached("SELECT label FROM devices WHERE id = ?")?.query_one([&going.device], |row| row.get(0)).optional()?;
            // What waits for it goes with it.
            if let Some(label) = label
                && remove(shared, everyone, account, &going.device)?
            {
                log.info("device.gone", &[("account", &format_args!("@{account}"))]);
                remark(say!("channel.device.gone", label = if label.is_empty() { "?".to_owned() } else { label }), None);
            }
        }
        Pushed::Later { after: Some(after), .. } => {
            later(going.tries, now.0 + (after.as_millis() as i64).min(LATE))?;
        }
        Pushed::Later { after: None, why } => match next_try(going.asked_at, going.tries) {
            Some(due) => {
                later(going.tries + 1, due)?;
            }
            None => {
                over()?;
                not_sent(&why, "given up");
                if going.is_told {
                    remark(say!("channel.device.gave_up"), going.said.tile_chat());
                }
            }
        },
        Pushed::Refused { why } => {
            over()?;
            not_sent(&why, "not tried again");
            if going.is_told {
                remark(say!("channel.device.refused"), going.said.tile_chat());
            }
        }
    }
    Ok(())
}

fn first_line(said: &str) -> String {
    let line = said.lines().map(text::trim).find(|line| !line.is_empty()).unwrap_or_default();
    if text::code_points(line) <= BODY { line.to_owned() } else { format!("{}…", text::first(line, BODY - 1).trim_end()) }
}

/// A browser and its system by what it says of itself (`Safari (iPhone)`).
pub fn label(user_agent: &str) -> String {
    let named = |names: &[(&str, &'static str)]| names.iter().find(|(sign, _)| user_agent.contains(sign)).map(|(_, name)| *name);
    // Most say that they are others too, so the order matters.
    let browser = named(&[
        ("Edg/", "Edge"),
        ("EdgA/", "Edge"),
        ("EdgiOS/", "Edge"),
        ("SamsungBrowser/", "Samsung Internet"),
        ("OPR/", "Opera"),
        ("Firefox/", "Firefox"),
        ("FxiOS/", "Firefox"),
        ("CriOS/", "Chrome"),
        ("Chrome/", "Chrome"),
        ("Safari/", "Safari"),
    ]);
    let system = named(&[
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("CrOS", "ChromeOS"),
        ("Macintosh", "Mac"),
        ("Mac OS X", "Mac"),
        ("Windows", "Windows"),
        ("Linux", "Linux"),
    ]);
    match (browser, system) {
        (Some(browser), Some(system)) => format!("{browser} ({system})"),
        (one, other) => one.or(other).unwrap_or_default().to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_is_called_by_its_browser_and_system() {
        let cases = [
            ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", "Safari (iPhone)"),
            ("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36", "Samsung Internet (Android)"),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0", "Edge (Windows)"),
            ("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox (Linux)"),
            ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", "Chrome (Mac)"),
            ("curl/8.5.0", ""),
        ];
        for (user_agent, called) in cases {
            assert_eq!(label(user_agent), called);
        }
    }

    #[test]
    fn a_notification_has_the_first_line() {
        assert_eq!(first_line("\n  \n Bins out \nand more"), "Bins out");
        let long = first_line(&"ä".repeat(300));
        assert_eq!((long.chars().count(), long.ends_with('…')), (240, true));
    }
}
