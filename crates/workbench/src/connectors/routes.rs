//! The routes of connectors, for three: the person, whose box it is; the workspace, which sends the files of the tiles that
//! run there; and the connector itself.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{Method, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_boards::{Board, View};
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::typed::{self, Body, Done};
use tilee_kit::{Answer, Asks, By, Caller, Confirmed, Password, Place, Refusal, Routes, Sent, Who, WithPassword, read_json};
use tilee_rules::Language;
use tilee_rules::abilities::Abilities;
use tilee_rules::manifest::{Every, Manifest, Place as Reached, Refresh};
use tilee_rules::names::{ConnectorName, TileName};
use tilee_rules::problems::Problems;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::secrets::{MAX, SecretName};
use tilee_storage::{Everyone, Time};
use tilee_workspaces::Trigger;

use super::files::{BODY_MAX, File, Lot};
use super::home::HomeAddress;
use super::runs::{Files, Yes};
use super::stands::{self, Stand, State as Standing, TILES};
use super::store::{self, Connector, MOST, Made};
use super::{Connectors, Now, TOKENS_A_DAY, runs};
use crate::sealed::{self, PublicKey, Sealed};
use crate::secrets::{self, Report};
use crate::{Told, is_on_hub};

type This = State<Arc<Connectors>>;

pub(crate) fn routes(this: &Arc<Connectors>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/connectors", Who::PERSON, typed::get(list).post(make).with_state(state()))
        .at("/api/connectors/{id}", Who::PERSON, typed::delete(remove).with_state(state()))
        .at("/api/connectors/{id}/token", Who::PERSON, typed::post(renew).with_state(state()))
        .at("/api/connectors/{id}/tiles/{tile}", Who::PERSON, typed::get(look).with_state(state()))
        .at("/api/connectors/{id}/tiles/{tile}/approval", Who::PERSON, typed::post(say_yes).delete(take_back).with_state(state()))
        .at("/api/connectors/{id}/secrets/{name}", Who::PERSON, typed::put(set_secret).delete(delete_secret).with_state(state()))
        .at("/api/workspace/tile-runs", Who::WORKSPACE, get(digests).with_state(state()))
        .at("/api/workspace/tile-runs/{tile}", Who::WORKSPACE, put(take_files).delete(drop_files).with_state(state()))
        .at("/api/connector/triggers", Who::CONNECTOR, get(connect).with_state(state()))
        .at("/api/connector/triggers/{id}/result", Who::CONNECTOR, post(answer).with_state(state()))
        .at("/api/connector/tiles", Who::CONNECTOR, get(mine).with_state(state()))
        .at("/api/connector/tiles/{tile}/files", Who::CONNECTOR, get(give_files).with_state(state()))
        .at("/api/connector/secrets", Who::CONNECTOR, put(report).with_state(state()))
}

// --- the person ---

/// The account of a person who acts for themselves. A page account has no connector: its people act for it, and a box at
/// home is one person's.
fn own(caller: &Caller) -> Answer<&str> {
    if caller.person() != Some(&caller.account) {
        return Err(Refusal::forbidden("connector_not_for_page_account", "connectors are for your own account only: stop acting for the page account first"));
    }
    Ok(&caller.account)
}

fn unknown_connector() -> Refusal {
    Refusal::missing("unknown_connector", "you have no connector with this id")
}

/// A body that may be left out. What is no JSON is taken for none: then what is needed of it is missing.
async fn some<T: Default + serde::de::DeserializeOwned>(sent: Body<T>) -> Answer<T> {
    Ok(serde_json::from_slice(&sent.sent().bytes(16 * 1024).await?).unwrap_or_default())
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Connector")]
struct Shown {
    id: String,
    name: String,
    created_at: Time,
    has_token: bool,
    first_used_at: Option<Time>,
    online: bool,
    since: Option<Time>,
    last_seen: Option<Time>,
    tiles: Vec<ShownTile>,
    secrets: Vec<secrets::Shown>,
    wanted: Vec<secrets::Wanted>,
    public_key: Option<PublicKey>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ConnectorTile")]
struct ShownTile {
    #[serde(rename = "widget")]
    name: TileName,
    title: String,
    #[serde(flatten)]
    stand: ShownStand,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct ShownStand {
    state: Standing,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
}

/// Why the tile is refused, as a problem of the board says it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileRunReason")]
struct Reason {
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
}

impl From<&Stand> for ShownStand {
    fn from(stand: &Stand) -> Self {
        let reason = stand.why.clone().map(|Sentence { text, said }| Reason { message: text, message_said: said });
        Self { state: stand.state, reason }
    }
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Connectors")]
struct All {
    connectors: Vec<Shown>,
    /// So many an account has at most, and so many tiles a connector.
    max: usize,
    max_tiles: usize,
    unavailable: Option<Unavailable>,
}

/// Why the account has none.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
enum Unavailable {
    /// The board is kept on the hub, which runs no scripts.
    HubBoard,
}

async fn list(State(this): This, caller: Caller) -> Answer<Json<All>> {
    let account = own(&caller)?.to_owned();
    let published = this.boards.board(&account, View::Published).await?;
    let draft = this.boards.board(&account, View::Draft).await?;
    let board = Arc::clone(&published);
    let (connectors, stands, language, on_hub) = this
        .kit
        .look_at_all(move |everyone| {
            let connectors = store::all(everyone, &account)?.into_iter().map(|connector| Ok((store::held(everyone, &connector.id)?, connector)));
            let connectors = connectors.collect::<Answer<Vec<_>>>()?;
            Ok((connectors, stands::all(everyone, &account, &board)?, everyone.language(&account)?, is_on_hub(everyone, &account)?))
        })
        .await?;
    let now = this.kit.clock.now();
    let connectors = connectors.into_iter().map(|(held, Connector { id, name, created_at, has_token, first_used_at, last_seen_at })| {
        let Now { since, key } = this.here.get(&id).unwrap_or_default();
        let its = stands.iter().filter(|(_, stand)| stand.connector == name);
        let tiles = its.map(|(tile, stand)| ShownTile { name: tile.clone(), title: title(&published, tile, language), stand: stand.into() }).collect();
        let (secrets, wanted) = secrets::beside(held, secrets::used(&draft, Some(&name)));
        Shown {
            online: since.is_some(),
            last_seen: if since.is_some() { Some(now) } else { last_seen_at },
            public_key: key,
            since,
            tiles,
            secrets,
            wanted,
            id,
            name,
            created_at,
            has_token,
            first_used_at,
        }
    });
    Ok(Json(All { connectors: connectors.collect(), max: MOST, max_tiles: TILES, unavailable: on_hub.then_some(Unavailable::HubBoard) }))
}

fn title(board: &Board, name: &TileName, language: Language) -> String {
    board.tiles.get(name).map(|tile| tile.manifest.title_in(language).to_owned()).unwrap_or_default()
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(rename = "ConnectorAsked")]
struct New {
    #[schemars(with = "String")]
    name: Value,
    password: Password,
}

/// The one answer that has a token in it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ConnectorToken")]
struct WithToken {
    id: String,
    name: String,
    token: String,
    hub_url: String,
    created_at: Time,
}

async fn make(State(this): This, asks: Asks, sent: Body<New>) -> Answer<(StatusCode, Confirmed, Json<WithToken>)> {
    let caller = asks.caller.clone();
    let account = own(&caller)?.to_owned();
    let New { name, password } = some(sent).await?;
    let on_hub = {
        let account = account.clone();
        this.kit.look_at_all(move |everyone| is_on_hub(everyone, &account)).await?
    };
    if on_hub {
        return Err(Refusal::conflict("hub_board", "your board lives on the hub, which runs no scripts, so a connector has nothing to run: it needs a workspace"));
    }
    let name = name.as_str().and_then(|name| ConnectorName::try_from(name).ok()).ok_or_else(|| {
        Refusal::invalid("invalid_name", "a connector's name is lower-case letters, digits and -, starting with a letter, at most 40 characters, such as \"home\"")
    })?;
    let confirmed = this.kit.confirm(asks, password, Place::Connectors).await?;
    this.may_make(&account)?;
    let changes = Arc::clone(&this);
    let (connector, token) = this
        .kit
        .change_all(move |everyone| {
            caller.still(everyone)?;
            match store::make(everyone, &account, &name)? {
                Made::New(connector, token) => {
                    changes.changed(everyone, &account, false);
                    Ok((connector, token))
                }
                Made::Enough => Err(Refusal::conflict("connector_limit", format!("an account has at most {MOST} connector"))),
                Made::Taken => Err(Refusal::conflict("name_taken", format!("you have a connector named \"{name}\" already"))),
            }
        })
        .await?;
    Ok((StatusCode::CREATED, confirmed, Json(this.with_token(connector, token))))
}

async fn renew(State(this): This, Path(id): Path<String>, asks: Asks, sent: Body<WithPassword>) -> Answer<(StatusCode, Confirmed, Json<WithToken>)> {
    let caller = asks.caller.clone();
    let account = own(&caller)?.to_owned();
    let connector = this.connector(&account, &id).await?;
    let confirmed = this.kit.confirm(asks, some(sent).await?.password, Place::Connectors).await?;
    this.may_make(&account)?;
    let changes = Arc::clone(&this);
    let token = this
        .kit
        .change_all(move |everyone| {
            caller.still(everyone)?;
            let token = store::renew(everyone, &account, &id)?.ok_or_else(unknown_connector)?;
            changes.changed(everyone, &account, false);
            // Whoever is there with the earlier token goes at once.
            everyone.after(move || changes.lines.end(&id));
            Ok(token)
        })
        .await?;
    Ok((StatusCode::CREATED, confirmed, Json(this.with_token(connector, token))))
}

async fn remove(State(this): This, Path(id): Path<String>, asks: Asks, sent: Body<WithPassword>) -> Answer<(Confirmed, Json<Done>)> {
    let caller = asks.caller.clone();
    let account = own(&caller)?.to_owned();
    this.connector(&account, &id).await?;
    let confirmed = this.kit.confirm(asks, some(sent).await?.password, Place::Connectors).await?;
    let changes = Arc::clone(&this);
    let of = account.clone();
    let removal = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        store::remove(everyone, &of, &id)?;
        changes.changed(everyone, &of, true);
        everyone.after(move || changes.lines.end(&id));
        Ok(())
    });
    removal.await?;
    this.sweep(&account);
    Ok((confirmed, Json(Done::IT_IS)))
}

impl Connectors {
    async fn connector(&self, account: &str, id: &str) -> Answer<Connector> {
        let (account, id) = (account.to_owned(), id.to_owned());
        self.kit.look_at_all(move |everyone| store::get(everyone, &account, &id)?.ok_or_else(unknown_connector)).await
    }

    /// Counts a new token.
    fn may_make(&self, account: &str) -> Answer<()> {
        self.made.take(account.to_owned(), self.kit.clock.now()).map_err(|wait| {
            let message = format!("at most {TOKENS_A_DAY} connector tokens a day are made for one account; try again tomorrow");
            Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_connector_tokens", message).retry_after(wait)
        })
    }

    fn with_token(&self, Connector { id, name, created_at, .. }: Connector, token: String) -> WithToken {
        WithToken { id, name, token, hub_url: self.kit.settings.origin.as_str().to_owned(), created_at }
    }
}

/// The connector and the published tile that names it.
fn at(everyone: &Everyone<'_>, account: &str, published: &Board, id: &str, tile: &str) -> Answer<(Connector, TileName, Stand)> {
    let connector = store::get(everyone, account, id)?.ok_or_else(unknown_connector)?;
    let stand = stands::all(everyone, account, published)?.remove_entry(tile).filter(|(_, stand)| stand.connector == connector.name);
    let (tile, stand) = stand.ok_or_else(|| {
        let tile = tilee_rules::text::first_units(tile, TileName::MAX);
        Refusal::missing("unknown_tile", format!("no published tile \"{tile}\" names the connector \"{}\" in its runsAt", connector.name))
    })?;
    Ok((connector, tile, stand))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileRunFile")]
struct ShownFile {
    path: String,
    bytes: usize,
    exec: bool,
    text: Option<String>,
}

impl From<&File> for ShownFile {
    fn from(file: &File) -> Self {
        Self { path: file.path.clone(), bytes: file.bytes.len(), exec: file.exec, text: file.text().map(str::to_owned) }
    }
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileRun")]
struct Look {
    widget: TileName,
    title: String,
    state: Standing,
    /// Of the files that the connector would run; null before the workspace sent them.
    digest: Option<String>,
    commit: Option<String>,
    files: Vec<ShownFile>,
    refresh: Option<ShownRefresh>,
    /// The places that the tile names. The person gives the address of each.
    reaches: Vec<Reached>,
    /// Their last yes.
    approved: Option<Approved>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileRunRefresh")]
struct ShownRefresh {
    command: String,
    every: Every,
    secrets: Vec<SecretName>,
}

/// To which files it was, with which addresses, and when.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileRunApproved")]
struct Approved {
    digest: String,
    reaches: BTreeMap<String, HomeAddress>,
    at: Time,
}

/// What the person says yes to. The script and its places are those of the files, whose digest the yes names: the
/// connector reads their `widget.json`, which may be another than the published one.
async fn look(State(this): This, caller: Caller, Path((id, tile)): Path<(String, String)>) -> Answer<Json<Look>> {
    let account = own(&caller)?.to_owned();
    let published = this.boards.board(&account, View::Published).await?;
    let (board, of) = (Arc::clone(&published), account.clone());
    let found = this.kit.look_at_all(move |everyone| Ok((at(everyone, &of, &board, &id, &tile)?, everyone.language(&of)?)));
    let ((connector, tile, stand), language) = found.await?;
    let files = match &stand.files {
        Some(files) => this.files(&account, &files.digest).await?.map(|all| (files, all)),
        None => None,
    };
    // Until the files are there nothing can be allowed, and the published one says what is coming.
    let shown = match &files {
        Some((_, all)) => this.runs_at(&connector.name, all),
        None => published.tiles.get(&tile).map(|tile| tile.manifest.clone()),
    };
    let reaches = shown.as_ref().and_then(|tile| tile.runs_at.as_ref()).map(|at| at.reaches.clone()).unwrap_or_default();
    let refresh = shown.and_then(|tile| tile.refresh).map(|Refresh { command, every, secrets, .. }| ShownRefresh { command, every, secrets });
    let ShownStand { state, reason } = (&stand).into();
    let title = title(&published, &tile, language);
    let (files, all) = files.map(|(files, all)| (files.clone(), all)).unzip();
    let (digest, commit) = files.map_or((None, None), |files: Files| (Some(files.digest), files.commit));
    Ok(Json(Look {
        widget: tile,
        title,
        state,
        digest,
        commit,
        files: all.iter().flatten().map(ShownFile::from).collect(),
        refresh,
        reaches,
        approved: stand.yes.map(|Yes { digest, reaches, at }| Approved { digest, reaches, at }),
        reason,
    }))
}

impl Connectors {
    async fn files(&self, account: &str, digest: &str) -> Answer<Option<Vec<File>>> {
        let digest = digest.to_owned();
        self.on_disk(account, move |folder| Ok(folder.read(&digest))).await
    }

    /// The tile that these files make, if its script runs at this connector.
    fn runs_at(&self, connector: &str, files: &[File]) -> Option<Manifest> {
        let manifest = files.iter().find(|file| file.path == "widget.json")?;
        let tile = Manifest::read(manifest.text()?, &manifest.path, &mut Problems::default())?;
        let is_here = tile.refresh.is_some() && tile.runs_at.as_ref().is_some_and(|at| *at.connector == *connector && at.refused().is_none());
        is_here.then_some(tile)
    }
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(rename = "TileRunYes")]
struct Allowed {
    #[schemars(with = "String")]
    digest: Value,
    #[schemars(with = "BTreeMap<String, String>")]
    reaches: Value,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileRunAllowed")]
struct Runs {
    ok: bool,
    state: Standing,
}

async fn say_yes(State(this): This, caller: Caller, Path((id, tile)): Path<(String, String)>, sent: Body<Allowed>) -> Answer<Json<Runs>> {
    let account = own(&caller)?.to_owned();
    let Allowed { digest, reaches } = some(sent).await?;
    let published = this.boards.board(&account, View::Published).await?;
    // Asked twice, as the files are read in between: what was allowed is what is there in the end.
    let ready = {
        let (account, published) = (account.clone(), Arc::clone(&published));
        move |everyone: &Everyone<'_>| {
            let (connector, tile, stand) = at(everyone, &account, &published, &id, &tile)?;
            if stand.state == Standing::Refused {
                let why = stand.why.map_or_else(|| "the board's problems say why".to_owned(), |why| why.text);
                return Err(Refusal::conflict("connector_refused", format!("\"{tile}\" cannot run at a connector: {why}")));
            }
            let files = stand.files.ok_or_else(|| Refusal::conflict("no_files", format!("the workspace has not sent the files of \"{tile}\" yet")))?;
            let digest = digest.as_str().filter(|digest| digest.len() == 64 && digest.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')));
            let digest = digest.ok_or_else(|| Refusal::invalid("invalid_body", "expected { \"digest\": \"<the files' digest>\", \"reaches\": { \"<place>\": \"<address>\" } }"))?;
            if digest != files.digest {
                return Err(Refusal::conflict("digest_changed", "the tile's files changed since you looked at them: look at them again"));
            }
            Ok((connector, tile, files))
        }
    };
    let (connector, tile, files) = this.kit.look_at_all(ready.clone()).await?;
    let runs = this.files(&account, &files.digest).await?.and_then(|files| this.runs_at(&connector.name, &files));
    let runs = runs.ok_or_else(|| {
        let message = format!("the files of \"{tile}\" the workspace sent hold no widget.json whose refresh script runs at \"{}\"", connector.name);
        Refusal::conflict("connector_refused", message)
    })?;
    let reaches = addresses(reaches, &runs.runs_at.map(|at| at.reaches).unwrap_or_default())?;
    let (changes, of) = (Arc::clone(&this), account.clone());
    let yes = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let (connector, tile, files) = ready(everyone)?;
        runs::say_yes(everyone, &connector.id, &tile, &files.digest, &reaches, caller.person().unwrap_or(&caller.account))?;
        changes.changed(everyone, &of, true);
        everyone.after(move || changes.tell_tiles(&connector.id));
        Ok(())
    });
    yes.await?;
    this.sweep(&account);
    Ok(Json(Runs { ok: true, state: Standing::Approved }))
}

/// The address of each place that the tile names, and of no other.
fn addresses(given: Value, places: &[Reached]) -> Answer<BTreeMap<String, HomeAddress>> {
    let invalid = |message: String| Refusal::invalid("invalid_reaches", message);
    let mut given = match given {
        Value::Null => Map::new(),
        Value::Object(given) => given,
        _ => return Err(invalid("reaches is { \"<place>\": \"<address>\" } with one address for each place the tile names".to_owned())),
    };
    if let Some(name) = given.keys().find(|name| !places.iter().any(|place| place.name == **name)) {
        return Err(invalid(format!("the tile names no place \"{}\"", tilee_rules::text::first_units(name, 24))));
    }
    let address = |Reached { name, .. }: &Reached| {
        let address = given.remove(name).ok_or_else(|| invalid(format!("give the address of the place \"{name}\"")))?;
        let address = HomeAddress::read(address.as_str().unwrap_or_default());
        let address = address.map_err(|why| Refusal::invalid("invalid_home_address", format!("{name}: {why}")).with("place", name))?;
        Ok((name.clone(), address))
    };
    places.iter().map(address).collect()
}

async fn take_back(State(this): This, caller: Caller, Path((id, tile)): Path<(String, String)>) -> Answer<Json<Done>> {
    let account = own(&caller)?.to_owned();
    let (changes, of) = (Arc::clone(&this), account.clone());
    let back = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let connector = store::get(everyone, &of, &id)?.ok_or_else(unknown_connector)?;
        let tile = crate::tile_name(&tile)?;
        if runs::take_back(everyone, &connector.id, &tile)? {
            changes.changed(everyone, &of, true);
            everyone.after(move || changes.tell_tiles(&connector.id));
        }
        Ok(())
    });
    back.await?;
    this.sweep(&account);
    Ok(Json(Done::IT_IS))
}

// --- the secrets of a connector, which its person types for it alone ---

fn offline(connector: &Connector) -> Refusal {
    Refusal::conflict("connector_offline", format!("the connector \"{}\" is not connected; start it and try again", connector.name))
}

async fn set_secret(State(this): This, caller: Caller, Path((id, name)): Path<(String, String)>, sent: Body<Sealed>) -> Answer<(StatusCode, Json<Told>)> {
    let account = own(&caller)?.to_owned();
    let connector = this.connector(&account, &id).await?;
    let name = secrets::name(&name)?;
    let value = sealed::read(sent, &secrets::VALUE).await?;
    this.here.get(&id).and_then(|now| now.key).ok_or_else(|| offline(&connector))?;
    let held = this.kit.look_at_all(move |everyone| Ok(store::held(everyone, &id)?)).await?;
    if secrets::is_full(&held, &name) {
        return Err(Refusal::conflict("too_many_secrets", format!("a connector keeps at most {MAX} secrets; delete one first")));
    }
    this.ask(&connector, secrets::sets(&name, value), &name)
}

async fn delete_secret(State(this): This, caller: Caller, Path((id, name)): Path<(String, String)>) -> Answer<(StatusCode, Json<Told>)> {
    let account = own(&caller)?;
    let connector = this.connector(account, &id).await?;
    let name = secrets::name(&name)?;
    this.ask(&connector, secrets::deletes(&name), &name)
}

impl Connectors {
    /// Has the connector do something with this secret. The account's pages hear how it went.
    fn ask(&self, connector: &Connector, trigger: Trigger, secret: &SecretName) -> Answer<(StatusCode, Json<Told>)> {
        let trigger = trigger.for_pages(json!({ "name": secret, "connector": connector.id }));
        let asked = self.lines.ask(&connector.id, trigger).ok_or_else(|| offline(connector))?;
        Ok((StatusCode::ACCEPTED, Json(Told { trigger: asked.id })))
    }
}

// --- the workspace ---

async fn digests(State(this): This, caller: Caller) -> Answer<impl IntoResponse> {
    let files = this.kit.look_at_all(move |everyone| Ok(runs::files(everyone, &caller.account)?)).await?;
    let tiles: BTreeMap<String, String> = files.into_iter().map(|(tile, files)| (tile, files.digest)).collect();
    Ok(Json(json!({ "tiles": tiles })))
}

async fn take_files(State(this): This, caller: Caller, Path(tile): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    let account = Arc::clone(&caller.account);
    let tile = crate::tile_name(&tile)?;
    let published = this.boards.board(&account, View::Published).await?;
    let stands = this.stands(&account).await?;
    if !stands.contains_key(&tile) {
        return Err(Refusal::conflict("not_marked", format!("the published widgets/{tile}/widget.json names no \"runsAt\": upload the published view first")));
    }
    let connector = published.tiles.get(&tile).and_then(|tile| tile.manifest.runs_at.as_ref()).map(|at| at.connector.to_string()).unwrap_or_default();
    let of = tile.clone();
    let lot = this.boards.space().take_in(&account, sent, BODY_MAX, move |body| Lot::of(&of, read_json(&body, "invalid_body")?)).await?;
    this.boards.space().fits(&account, 0, lot.stored()).await?;
    let (digest, commit, bytes) = (lot.digest.clone(), lot.commit.clone(), lot.bytes);
    this.on_disk(&account, move |folder| folder.keep(&lot)).await?;
    let changes = Arc::clone(&this);
    let files = Files { connector, digest: digest.clone(), commit };
    let keep = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        if runs::keep_files(everyone, &caller.account, &tile, &files, bytes)? {
            changes.files_changed(everyone, &caller.account, &files.connector, true)?;
        }
        Ok(())
    });
    keep.await?;
    this.sweep(&account);
    Ok(Json(json!({ "ok": true, "digest": digest })))
}

async fn drop_files(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<impl IntoResponse> {
    let account = Arc::clone(&caller.account);
    let tile = crate::tile_name(&tile)?;
    let changes = Arc::clone(&this);
    let dropping = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        if let Some(connector) = runs::drop_files(everyone, &caller.account, &tile)? {
            changes.files_changed(everyone, &caller.account, &connector, false)?;
        }
        Ok(())
    });
    dropping.await?;
    this.sweep(&account);
    Ok(Json(json!({ "ok": true })))
}

impl Connectors {
    /// The files of a tile changed that runs at the connector of this name.
    fn files_changed(self: Arc<Self>, everyone: &Everyone<'_>, account: &str, connector: &str, board: bool) -> Answer<()> {
        self.changed(everyone, account, board);
        if let Some(connector) = store::all(everyone, account)?.into_iter().find(|own| own.name == connector) {
            everyone.after(move || self.tell_tiles(&connector.id));
        }
        Ok(())
    }
}

// --- the connector itself ---

/// Its id, as its token says.
pub(crate) fn itself(caller: &Caller) -> Answer<&Arc<str>> {
    match &caller.by {
        By::Connector { id, .. } => Ok(id),
        _ => Err(Refusal::forbidden("token_required", "this path is for a connector, which uses its token")),
    }
}

async fn connect(State(this): This, caller: Caller, method: Method) -> Answer<Stream> {
    let id = itself(&caller)?;
    if method == Method::HEAD {
        return Ok(this.kit.live.open());
    }
    Ok(this.lines.open(id, &caller, Abilities::default()))
}

async fn answer(State(this): This, caller: Caller, Path(asked): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    this.lines.take_outcome(itself(&caller)?, &asked, sent).await
}

async fn mine(State(this): This, caller: Caller) -> Answer<impl IntoResponse> {
    let runs = this.runs(&caller.account, itself(&caller)?).await?;
    let tiles: Vec<_> = runs.iter().map(|(tile, Yes { digest, reaches, .. })| json!({ "widget": tile, "digest": digest, "reaches": reaches })).collect();
    Ok(Json(json!({ "tiles": tiles })))
}

#[derive(Deserialize)]
struct Which {
    #[serde(default)]
    digest: String,
}

async fn give_files(State(this): This, caller: Caller, Path(tile): Path<String>, Query(Which { digest }): Query<Which>) -> Answer<impl IntoResponse> {
    let runs = this.runs(&caller.account, itself(&caller)?).await?.get(&*tile).is_some_and(|yes| yes.digest == digest);
    let files = if runs { this.files(&caller.account, &digest).await? } else { None };
    let files = files.ok_or_else(|| Refusal::missing("unknown_files", "this connector runs no such files: ask GET /api/connector/tiles again"))?;
    Ok(Json(json!({ "widget": tile, "digest": digest, "files": files })))
}

async fn report(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let id = Arc::clone(itself(&caller)?);
    let Report { secrets, public_key, .. } = Report::read(sent).await?;
    let changes = Arc::clone(&this);
    let keep = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let others = store::keep_held(everyone, &id, &secrets)?;
        everyone.after(move || {
            if changes.here.keep_key(&id, &public_key) || others {
                changes.kit.live.tell(&Topic::Account(caller.account), &Event::changed("connectors"));
            }
        });
        Ok(())
    });
    keep.await?;
    Ok(Json(json!({ "ok": true })))
}
