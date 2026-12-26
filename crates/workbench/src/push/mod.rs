//! Push addresses: whoever has the address of a tile sends it new contents, and can do nothing else with it. Such a
//! change starts no run, reaches no chat, and is of no other tile.
//!
//! Where the tile's refresh script receives what is sent (`refresh.receives` in its `widget.json`), it goes to that script
//! and is not kept here. Whoever sent it hears whether the script took it, and can send it again when not.
//!
//! An address is as long good as its tile is published with a page of its own. Of one that does not work nobody is told
//! why, nor whether there ever was one.

mod archived;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::post;
use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Base, Board, Boards, Data, Stored, TileId, View, Writer};
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::live::{Event, Topic};
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::typed::{self, Done};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Sent, Who};
use tilee_rules::abilities::Ability;
use tilee_rules::manifest;
use tilee_rules::names::TileName;
use tilee_rules::triggers::Refresh;
use tilee_storage::{Text, Time};
use tilee_workspaces::{Trigger, Why, Workspaces};

pub(crate) use archived::Archived;

/// How often a minute something may be sent to one address.
const PUSHES: usize = 60;
/// How much for the scripts of an account may be under way at once, with what one of them takes just now.
const HANDED: usize = 4;
/// How long a script may take until it is over, with those that run before it.
const WITHIN: Duration = Duration::from_secs(2 * 60);
/// When something is best sent again that no script took, as the workspace is not there.
const LATER: Wait = Wait(Duration::from_secs(5 * 60));

pub(crate) struct Pushes {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    /// Whose turn it is to have something taken by a script, for each account for which there is something. A workspace runs
    /// one script after the other, and so gets one thing after the other.
    turns: Mutex<HashMap<Arc<str>, Weak<tokio::sync::Mutex<()>>>>,
    /// By the hash of the address: only of those that there are.
    sent: Rate<String>,
}

impl Pushes {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Arc<Self> {
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            turns: Mutex::default(),
            sent: Rate::new(PUSHES, Duration::from_secs(60)).forgetting(),
        });
        let weak = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            if let Some(this) = weak.upgrade().filter(|_| stored.view == View::Published) {
                this.follow(&stored.account, &stored.now);
            }
        });
        this
    }

    /// Takes away the addresses of tiles that are not published any more. Another tile of the same name gets none of them.
    fn follow(&self, account: &Arc<str>, published: &Arc<Board>) {
        let (kit, of, published) = (Arc::clone(&self.kit), Arc::clone(account), Arc::clone(published));
        // It is in its place among the changes at once, before whatever comes to the board next.
        let follow = self.kit.change_all(move |everyone| {
            let gone: Vec<_> = addresses(everyone, &of)?.into_keys().filter(|tile| !takes(&published, tile)).collect();
            for tile in &gone {
                remove(everyone, &of, tile)?;
            }
            if !gone.is_empty() {
                changes(&kit, everyone, of);
            }
            Ok(())
        });
        let (kit, account) = (Arc::clone(&self.kit), Arc::clone(account));
        self.kit.work.begin(async move {
            if let Err(error) = follow.await {
                kit.log.warn("push.addresses-not-removed", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }
}

/// Whether the board has the tile, and the tile contents of its own.
fn takes(published: &Board, tile: &str) -> bool {
    published.tiles.get(tile).is_some_and(|tile| tile.manifest.kind.has_own_page())
}

/// Has the pages hear of what is changed here, once it is.
fn changes(kit: &Arc<Kit>, everyone: &Everyone<'_>, account: Arc<str>) {
    let kit = Arc::clone(kit);
    everyone.after(move || kit.live.tell(&Topic::Account(account), &Event::changed("push-addresses")));
}

/// The address of a tile, as its person sees it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PushAddress")]
struct Address {
    /// The secret in it, until it is shown as a whole.
    url: String,
    created_at: Time,
    /// When something was stored last that was sent there.
    last_used: Option<Time>,
}

/// The tiles of the account that have an address, by their names.
fn addresses(everyone: &Everyone<'_>, account: &str) -> Answer<BTreeMap<String, Address>> {
    let mut all = everyone.db().prepare_cached("SELECT widget, token, created_at, last_used FROM push_addresses WHERE owner_id = ?")?;
    let all = all.query_map([account], |row| {
        let address = Address { url: row.get(1)?, created_at: row.get::<_, Text>(2)?.0, last_used: row.get::<_, Option<Text>>(3)?.map(|at| at.0) };
        Ok((row.get(0)?, address))
    })?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

/// The tiles of an account that others send contents to.
pub(crate) fn pushed(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<String>> {
    Ok(addresses(everyone, account)?.into_keys().collect())
}

/// The tile that has the address with this hash. `None` too while its account is not served.
fn tile_of(everyone: &Everyone<'_>, hash: &str) -> Answer<Option<TileId>> {
    let mut found = everyone.db().prepare_cached("SELECT p.owner_id, p.widget FROM push_addresses p JOIN standing u ON u.id = p.owner_id WHERE p.hash = ?")?;
    let found: Option<(String, String)> = found.query_one([hash], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
    Ok(found.and_then(|(owner, tile)| Some(TileId { owner: owner.into(), name: tile.try_into().ok()? })))
}

/// Whether there was one.
fn remove(everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<bool> {
    Ok(everyone.db().prepare_cached("DELETE FROM push_addresses WHERE owner_id = ? AND widget = ?")?.execute([account, tile])? > 0)
}

type This = State<Arc<Pushes>>;

pub(crate) fn routes(this: &Arc<Pushes>) -> Routes {
    let not_so = async || {
        let refusal = Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "send the new data with POST or PUT");
        refusal.header(header::ALLOW, HeaderValue::from_static("POST, PUT"))
    };
    Routes::new()
        .at("/api/push-addresses", Who::PERSON, typed::get(all).with_state(Arc::clone(this)))
        .at("/api/widgets/{widget}/push-address", Who::PERSON, typed::post(make).delete(end).with_state(Arc::clone(this)))
        .at("/api/push/{*secret}", Who::STRANGE_SERVICE, post(push).put(push).fallback(not_so).with_state(Arc::clone(this)))
}

impl Pushes {
    fn url(&self, secret: &str) -> String {
        format!("{}/api/push/{secret}", self.kit.settings.origin.as_str())
    }
}

/// The tiles that have an address, by their names.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PushAddresses")]
struct All {
    widgets: BTreeMap<String, Address>,
}

async fn all(State(this): This, caller: Caller) -> Answer<Json<All>> {
    let mut widgets = this.kit.look_at_all(move |everyone| addresses(everyone, &caller.account)).await?;
    widgets.values_mut().for_each(|address| address.url = this.url(&address.url));
    Ok(Json(All { widgets }))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NewPushAddress")]
struct Made {
    url: String,
}

/// A new address, in the place of the one that the tile had, which works no longer.
async fn make(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<(StatusCode, Json<Made>)> {
    let tile = crate::tile_name(&tile)?;
    let published = this.boards.current(&caller.account, View::Published).await?;
    may_have(&published.now(), &tile)?;
    let secret = random_secret();
    let url = this.url(&secret);
    let kit = Arc::clone(&this.kit);
    let makes = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        // It may have gone meanwhile, and what follows the board would have been here already.
        may_have(&published.now(), &tile)?;
        let mut make = everyone.db().prepare_cached(
            "INSERT INTO push_addresses (owner_id, widget, token, hash, created_at, last_used) VALUES (?, ?, ?, ?, ?, NULL)
             ON CONFLICT (owner_id, widget) DO UPDATE SET token = excluded.token, hash = excluded.hash, created_at = excluded.created_at, last_used = NULL",
        )?;
        make.execute(params![&*caller.account, &*tile, secret, hash(&secret), Text(everyone.now())])?;
        changes(&kit, everyone, caller.account);
        Ok(())
    });
    makes.await?;
    Ok((StatusCode::CREATED, Json(Made { url })))
}

/// Says why a tile cannot have an address.
fn may_have(published: &Board, tile: &TileName) -> Answer<()> {
    let no_data = |why: &str| Err(Refusal::conflict("no_data", format!("\"{tile}\" {why}, so it cannot have a push address")));
    match published.tiles.get(tile).map(|tile| tile.manifest.kind) {
        None => {
            let message = format!("\"{tile}\" is not in your published board: a push address can be made once your agent has committed the widget");
            Err(Refusal::conflict("not_published", message))
        }
        Some(kind) if kind.has_own_page() => Ok(()),
        Some(manifest::Kind::Embed) => no_data("shows another site and has no data"),
        Some(manifest::Kind::Site) => no_data("shows a site of sites/ and has no data"),
        Some(_) => no_data("has no data of its own"),
    }
}

async fn end(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Done>> {
    let tile = crate::tile_name(&tile)?;
    let kit = Arc::clone(&this.kit);
    let ends = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        if remove(everyone, &caller.account, &tile)? {
            changes(&kit, everyone, caller.account);
        }
        Ok(())
    });
    ends.await?;
    Ok(Json(Done::IT_IS))
}

/// What another system sends. It is judged by its address alone, and gets one answer for each that does not work.
async fn push(State(this): This, Path(secret): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    let gone = || Refusal::missing("not_found", "this push address does not work: it may have been revoked");
    let hash = hash(&secret);
    let of = hash.clone();
    let tile = this.kit.look_at_all(move |everyone| tile_of(everyone, &of)).await?.ok_or_else(gone)?;
    let published = this.boards.current(&tile.owner, View::Published).await?;
    if !takes(&published.now(), &tile.name) {
        return Err(gone());
    }
    let too_often = |wait| {
        let message = format!("at most {PUSHES} pushes a minute to one address; try again in a minute");
        Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_pushes", message).retry_after(wait)
    };
    this.sent.take(hash.clone(), this.kit.clock.now()).map_err(too_often)?;
    let data = Data::read(sent).await.map_err(|refusal| match refusal.status() {
        StatusCode::PAYLOAD_TOO_LARGE => Refusal::new(refusal.status(), "payload_too_large", "the data may have at most 1 MB of JSON"),
        // What is wrong with it is not said in its own words.
        StatusCode::BAD_REQUEST => Refusal::invalid("invalid_json", "the body must be JSON: the widget's new data"),
        _ => refusal,
    })?;
    let receives = published.now().tiles.get(&tile.name).and_then(|tile| tile.manifest.refresh.as_ref()?.receives).is_some();
    // While it arrived, the address may have become another one, or none.
    let may = {
        let (hash, tile) = (hash.clone(), tile.clone());
        move |everyone: &Everyone<'_>| {
            let is_good = tile_of(everyone, &hash)?.as_ref() == Some(&tile) && takes(&published.now(), &tile.name);
            if is_good { Ok(()) } else { Err(gone()) }
        }
    };
    let at = if receives {
        this.hands_over(&tile, &data, may).await?;
        this.kit.clock.now()
    } else {
        this.boards.write(&Writer::push(may), &tile, Base::Any, data).await?.updated_at
    };
    let notes = this.kit.change_all(move |everyone| {
        everyone.db().prepare_cached("UPDATE push_addresses SET last_used = ? WHERE hash = ?")?.execute(params![Text(at), hash])?;
        Ok(())
    });
    notes.await?;
    Ok(StatusCode::NO_CONTENT)
}

impl Pushes {
    /// Has the tile's script take what was sent, once those before it are over. A workspace that sleeps is woken.
    async fn hands_over(&self, tile: &TileId, sent: &Data, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let not_taken = |status, why: &'static str| Refusal::new(status, "not_taken", why);
        let away = || not_taken(StatusCode::SERVICE_UNAVAILABLE, "the board that this is for cannot take it now; send it again later").retry_after(LATER);
        let account = &tile.owner;
        let turn = self.turn(account).ok_or_else(|| {
            let message = "the board takes one thing after the other, and enough wait already; try again in a minute";
            Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_pushes", message).retry_after(Wait(Duration::from_secs(60)))
        })?;
        let _turn = turn.lock().await;
        self.kit.look_at_all(may).await?;
        if !self.workspaces.wake(account, Why::Push).await {
            return Err(away());
        }
        if !self.workspaces.can(account, Ability::Receive) {
            self.kit.log.warn("push.runner-too-old", &[("account", &format_args!("@{account}")), ("widget", &tile.name)]);
            return Err(away());
        }
        let trigger = Trigger::new(Refresh { widget: tile.name.clone(), sent: Some(serde_json::to_string(sent)?) });
        let asked = self.workspaces.ask(account, trigger.within(self.kit.tuning.wait("push", WITHIN))).await.map_err(|_| away())?;
        let outcome = asked.outcome().await;
        if outcome.ok {
            return Ok(());
        }
        // Why is for the tile's person, who sees it at the tile as of any run of its script.
        Err(if outcome.timed_out {
            not_taken(StatusCode::GATEWAY_TIMEOUT, "the board did not say in time that it took this; send it again later")
        } else {
            not_taken(StatusCode::BAD_GATEWAY, "the tile's script did not take this; its owner sees why on the board")
        })
    }

    /// `None` when enough wait for theirs already.
    fn turn(&self, account: &Arc<str>) -> Option<Arc<tokio::sync::Mutex<()>>> {
        let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
        turns.retain(|_, turn| turn.strong_count() > 0);
        let turn = turns.get(account).and_then(Weak::upgrade).unwrap_or_default();
        turns.insert(Arc::clone(account), Arc::downgrade(&turn));
        (Arc::strong_count(&turn) <= HANDED).then_some(turn)
    }
}
