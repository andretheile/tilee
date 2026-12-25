//! Tells a person's devices when something starts to wait for them, which `device_waits` remembers, so that nothing is told
//! twice. What a person answers at the board soon enough is never told, and what began together goes as one notification.
//!
//! Whoever has something new that waits says so to the account's pages (the event `notices`), and it is looked at here
//! too. What begins without that, such as a sign-in that is about to end, is found now and then.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde_json::json;
use tilee_kit::live::Topic;
use tilee_kit::{Answer, Everyone, Going, Round, Time};
use tilee_rules::Language;
use tilee_storage::Result;
use tokio::select;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::{Instant, sleep_until};

use crate::Shared;
use crate::devices::{self, Devices, Kind, Said};
use crate::links::{self, Channel, Link, Switch};
use crate::notices::{Asker, Marks, NOTICES};
use crate::words::{self, Told};

/// For how long something waits before the devices are told.
const TELLS_AFTER: Duration = Duration::from_secs(2 * 60);
/// What comes within this time is looked at together.
const GATHERS: Duration = Duration::from_secs(2);
const LOOKS_EVERY: Duration = Duration::from_secs(10 * 60);
/// How many accounts are looked at at once. An account always has the same lane, so that one look comes after another.
const LANES: usize = 8;

pub struct Waiting {
    shared: Arc<Shared>,
    devices: Arc<Devices>,
    sends: Round,
    lanes: Vec<UnboundedSender<Look>>,
    tells_after: Duration,
    gathers: Duration,
}

/// An account that is to be looked at.
struct Look {
    account: Arc<str>,
    at: Instant,
    /// It goes on until it was looked at. `None` when it only waits for something to have waited long enough.
    going: Option<Going>,
}

/// Something that waits, and what the devices would say of it.
struct Entry {
    key: String,
    /// It is a question of somebody's, which has a switch of its own.
    is_asked: bool,
    told: Told,
}

impl Waiting {
    /// `sends` looks at what waits to go to the devices.
    pub fn begin(shared: &Arc<Shared>, devices: &Arc<Devices>, sends: Round) -> Arc<Self> {
        let kit = &shared.kit;
        let (lanes, asked): (Vec<_>, Vec<_>) = (0..LANES).map(|_| unbounded_channel()).unzip();
        let (tells_after, gathers) = (kit.tuning.wait("device-waits-most", TELLS_AFTER), kit.tuning.wait("device-waits-gather", GATHERS));
        let this = Arc::new(Self { shared: Arc::clone(shared), devices: Arc::clone(devices), sends, lanes, tells_after, gathers });
        for asked in asked {
            kit.work.stay(Arc::clone(&this).lane(asked));
        }
        let hears = Arc::downgrade(&this);
        kit.live.watch(move |topic, event| {
            if let (NOTICES, Topic::Account(account), Some(this)) = (event.name, topic, hears.upgrade()) {
                this.look_soon(account);
            }
        });
        let looks = Arc::clone(&this);
        kit.work.every("device-waits", LOOKS_EVERY, move || Arc::clone(&looks).look_at_all());
        this
    }

    /// Something may have begun to wait for an account.
    pub(crate) fn look_soon(&self, account: &Arc<str>) {
        self.look(Look { account: Arc::clone(account), at: Instant::now() + self.gathers, going: Some(self.shared.kit.work.going()) });
    }

    fn look(&self, look: Look) {
        let mut hasher = DefaultHasher::new();
        look.account.hash(&mut hasher);
        // It ends only with the hub.
        let _ = self.lanes[hasher.finish() as usize % LANES].send(look);
    }

    async fn look_at_all(self: Arc<Self>) -> Answer<()> {
        for account in self.shared.kit.look_at_all(|everyone| Ok(listening(everyone)?)).await? {
            self.look(Look { account, at: Instant::now(), going: Some(self.shared.kit.work.going()) });
        }
        Ok(())
    }

    /// Looks at one account after another, each when it is time.
    async fn lane(self: Arc<Self>, mut asked: UnboundedReceiver<Look>) {
        let mut ahead: HashMap<Arc<str>, Look> = HashMap::new();
        loop {
            let next = ahead.values().min_by_key(|look| look.at).map(|look| (look.at, Arc::clone(&look.account)));
            let (at, account) = next.unzip();
            select! {
                look = asked.recv() => {
                    let Some(look) = look else { return };
                    let look = match ahead.remove(&look.account) {
                        Some(known) => Look { at: known.at.min(look.at), going: known.going.or(look.going), ..look },
                        None => look,
                    };
                    ahead.insert(Arc::clone(&look.account), look);
                }
                () = sleep_until(at.unwrap_or_else(Instant::now)), if at.is_some() => {
                    let Some(Look { account, going, .. }) = account.and_then(|account| ahead.remove(&account)) else { continue };
                    match self.check(&account).await {
                        // The clock of the hub is not the one of the timers.
                        Ok(Some(wait)) => {
                            ahead.insert(Arc::clone(&account), Look { account, at: Instant::now() + wait, going: None });
                        }
                        Ok(None) => {}
                        Err(refusal) => self.shared.kit.log.warn("device.waits-failed", &[("account", &format_args!("@{account}")), ("error", &refusal)]),
                    }
                    drop(going);
                }
            }
        }
    }

    /// Looks at what waits for an account now, and tells its devices of what has waited long enough. It says when to look
    /// again.
    async fn check(&self, account: &Arc<str>) -> Answer<Option<Duration>> {
        let kit = &self.shared.kit;
        let (admins, of) = (kit.settings.admins.clone(), Arc::clone(account));
        let asker = kit.look_at_all(move |everyone| if listens(everyone, &of)?.is_some() { Ok(Some(Asker::waiting(everyone, &admins, &of)?)) } else { Ok(None) });
        let Some(asker) = asker.await? else { return Ok(None) };
        let listed = self.shared.notices.all(&asker).await?;
        let (shared, devices, sends, tells_after) = (Arc::clone(&self.shared), Arc::clone(&self.devices), self.sends.clone(), self.tells_after);
        let step = move |everyone: &Everyone<'_>| {
            let left = Marks::of(everyone, &asker.account)?;
            let left = left.left(&listed).into_iter().filter(|notice| notice.waits());
            let entries: Vec<Entry> = left
                .filter_map(|notice| Some(Entry { key: notice.key().to_owned(), is_asked: notice.facts()["kind"] == "ask", told: words::one(notice.facts(), asker.language)? }))
                .collect();
            let (due, next) = note(everyone, &asker.account, entries, tells_after)?;
            if let Some(told) = together(due, asker.language) {
                if links::count(everyone, &asker.account, Channel::Device)? {
                    let (widget, title) = told.tile.unzip();
                    let said = Said { kind: Kind::Waits, title, widget, body: told.text, opens: told.opens, said_in: "assistant".into() };
                    devices.say(everyone, &asker.account, said, false)?;
                    everyone.after(move || _ = sends.soon());
                } else {
                    shared.kit.log.info("device.waits-not-sent", &[("account", &format_args!("@{}", asker.account)), ("why", &"the day's limit")]);
                }
            }
            Ok(next)
        };
        kit.change_all(step).await
    }
}

fn together(mut due: Vec<Told>, language: Language) -> Option<Told> {
    if due.len() > 1 { Some(words::several(due.len(), language)) } else { due.pop() }
}

/// The channel to an account's devices, if somebody wants to be told there of what waits.
fn listens(everyone: &Everyone<'_>, account: &str) -> Result<Option<Link>> {
    let link = if devices::has(everyone, account)? { Link::of(everyone, account, Channel::Device)? } else { None };
    Ok(link.filter(|link| link.waits.is_on() || link.asks.is_on()))
}

fn listening(everyone: &Everyone<'_>) -> Result<Vec<Arc<str>>> {
    let mut accounts = everyone.db().prepare_cached(
        "SELECT user_id FROM channel_links l WHERE channel = 'device' AND (waits <> 0 OR asks <> 0) AND EXISTS (SELECT 1 FROM devices d WHERE d.user_id = l.user_id)",
    )?;
    Ok(accounts.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
}

/// Remembers what waits now, and forgets what does no longer. It gives what is to be told now, which counts as told, and
/// after which time there may be more.
fn note(everyone: &Everyone<'_>, account: &str, entries: Vec<Entry>, tells_after: Duration) -> Result<(Vec<Told>, Option<Duration>)> {
    // The switch or the last device may have gone meanwhile.
    let Some(link) = listens(everyone, account)? else { return Ok((Vec::new(), None)) };
    let (db, now) = (everyone.db(), everyone.now());
    let switch = |entry: &Entry| if entry.is_asked { link.asks } else { link.waits };
    let heard: Vec<Entry> = entries.into_iter().filter(|entry| switch(entry).is_on()).collect();
    let keys: Vec<&str> = heard.iter().map(|entry| &entry.key[..]).collect();
    db.prepare_cached("DELETE FROM device_waits WHERE user_id = ? AND key NOT IN (SELECT value FROM json_each(?))")?.execute([account, &json!(keys).to_string()])?;
    let mut notes = db.prepare_cached("INSERT INTO device_waits (user_id, key, began_at, told) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")?;
    for entry in &heard {
        notes.execute(params![account, entry.key, now.0, switch(entry) == Switch::OnAnew])?;
    }
    db.prepare_cached("UPDATE channel_links SET waits = MIN(waits * 2, 2), asks = MIN(asks * 2, 2) WHERE user_id = ? AND channel = 'device'")?.execute([account])?;
    let mut untold = db.prepare_cached("SELECT key, began_at FROM device_waits WHERE user_id = ? AND told = 0")?;
    let untold: HashMap<String, Time> = untold.query_map([account], |row| Ok((row.get(0)?, Time(row.get(1)?))))?.collect::<rusqlite::Result<_>>()?;
    let (mut due, mut next) = (Vec::new(), None);
    for entry in heard {
        let Some(began) = untold.get(&entry.key) else { continue };
        let left = began.0 + tells_after.as_millis() as i64 - now.0;
        if left > 0 {
            let left = Duration::from_millis(left as u64);
            next = Some(next.map_or(left, |next: Duration| next.min(left)));
        } else {
            db.prepare_cached("UPDATE device_waits SET told = 1 WHERE user_id = ? AND key = ?")?.execute([account, &entry.key])?;
            due.push(entry.told);
        }
    }
    Ok((due, next))
}

/// Sets the switches of an account's devices: what is said of what waits, and of what somebody asks. One that goes on takes
/// what waits by now as old; one that goes off forgets it.
pub fn set(everyone: &Everyone<'_>, account: &str, waits: Option<bool>, asks: Option<bool>) -> Result<()> {
    let Some(link) = Link::of(everyone, account, Channel::Device)? else { return Ok(()) };
    let changed = |is: Switch, to: Option<bool>| to.filter(|on| *on != is.is_on());
    if let Some(on) = changed(link.waits, waits) {
        everyone.db().prepare_cached("UPDATE channel_links SET waits = ? WHERE user_id = ? AND channel = 'device'")?.execute(params![on, account])?;
        if !on {
            everyone.db().prepare_cached("DELETE FROM device_waits WHERE user_id = ? AND key NOT LIKE 'ask:%'")?.execute([account])?;
        }
    }
    if let Some(on) = changed(link.asks, asks) {
        everyone.db().prepare_cached("UPDATE channel_links SET asks = ? WHERE user_id = ? AND channel = 'device'")?.execute(params![on, account])?;
        if !on {
            everyone.db().prepare_cached("DELETE FROM device_waits WHERE user_id = ? AND key LIKE 'ask:%'")?.execute([account])?;
        }
    }
    Ok(())
}
