//! The actions of tiles: what a tile's buttons do at a service on the internet, and what it looks up there while its person
//! looks at it.
//!
//! Only the account's own person has them done, in a browser: nobody with whom a tile is shared, no stranger on a page, no
//! agent and no app, whose routes these are not. They agree once for each tile to what its `widget.json` says: the
//! actions, and the keys and the hosts of the script behind them. When it asks for more than that they are asked again, and
//! the runner compares what it has with the same agreement.
//!
//! An action that cannot be done now is refused. Nothing that a person pressed is done later, when they do not expect it any
//! more, and the answer goes to the tile that asked and is kept nowhere.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_boards::{Board, Boards, Stored, TileId, View};
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Answer, Caller, Kit, Own, Refusal, Routes, Who};
use tilee_rules::abilities::Ability;
use tilee_rules::manifest::{self, ActionFailed, ActionFailure as Why, Agreed};
use tilee_rules::names::TileName;
use tilee_rules::projects::Hosts;
use tilee_rules::secrets::SecretName;
use tilee_rules::triggers::ActionRun;
use tilee_storage::{Record, Time};
use tilee_workspaces::{self as workspaces, Trigger, Unanswered, Workspaces};
use tokio::sync::oneshot;
use tokio::time::timeout;

use crate::reply::{self, Reply};
use crate::secrets::Secrets;

/// What a tile may give an action.
const BODY: usize = 16 * 1024;
/// How long one may take in the workspace, in milliseconds, and how much longer its answer is waited for.
const LIMIT: u32 = 10_000;
const SPARE: Duration = Duration::from_secs(5);
/// How many of a tile are done a minute.
const A_MINUTE: usize = 60;
/// How many of a tile wait behind the one that goes on, and how long: whoever presses waits no longer, either.
const WAITING: usize = 5;
const WAIT: Duration = Duration::from_secs(5);

pub(crate) struct Actions {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    secrets: Arc<Secrets>,
    often: Rate<String>,
    turns: Turns,
    waits: Duration,
}

/// What the person said to the actions of one tile.
#[derive(Clone, Serialize, Deserialize)]
struct Kept {
    tile: String,
    /// What they agreed to last.
    agreed: Agreed,
    /// They switched them off since.
    is_off: bool,
    at: Time,
}

impl Record for Kept {
    const KIND: &'static str = "tile-actions";

    fn id(&self) -> &str {
        &self.tile
    }
}

/// How the actions of a tile stand.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "ActionsStand")]
enum Stand {
    Allowed,
    /// The person was not asked yet, or the tile asks for more than they agreed to.
    Waiting,
    Off,
}

impl Kept {
    fn stand(kept: Option<&Self>, now: &manifest::Actions) -> Stand {
        match kept {
            Some(Self { is_off: true, .. }) => Stand::Off,
            Some(Self { agreed, .. }) if agreed.covers(now) => Stand::Allowed,
            _ => Stand::Waiting,
        }
    }
}

type This = State<Arc<Actions>>;

pub(crate) fn routes(this: &Arc<Actions>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/actions", Who::PERSON, typed::get(all).with_state(state()))
        .at("/api/widgets/{tile}/actions/allow", Who::PERSON, typed::post(allow).with_state(state()))
        .at("/api/widgets/{tile}/actions/off", Who::PERSON, typed::post(switch_off).with_state(state()))
        .at("/api/widgets/{tile}/actions/{action}/run", Who::PERSON, typed::post(run).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileActions")]
struct Shown {
    available: bool,
    reason: Option<NoActions>,
    tiles: Vec<OfTile>,
}

/// Why the workspace does none.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
enum NoActions {
    NotProtected,
    /// Its runner is too old.
    NeedsUpdate,
}

/// What a person agrees to for one tile.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ActionsOfTile")]
struct OfTile {
    widget: TileName,
    stand: Stand,
    /// Says what is shown here. Whoever agrees to it names it.
    digest: String,
    actions: Vec<Asked>,
    hosts: Hosts,
    secrets: Vec<SecretName>,
    /// When they agreed or switched them off, and what of this they had never agreed to until then. Both are left out while
    /// they were never asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<Time>,
    #[serde(skip_serializing_if = "Option::is_none")]
    added: Option<Added>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Asked {
    name: String,
    title: String,
    reads: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Added {
    actions: Vec<String>,
    hosts: Vec<String>,
    secrets: Vec<SecretName>,
}

impl OfTile {
    fn new(tile: &TileName, now: &manifest::Actions, kept: Option<&Kept>) -> Self {
        let added = |Kept { agreed, .. }: &Kept| Added {
            actions: now.can.iter().filter(|(name, action)| !agreed.has_action(name, action)).map(|(name, _)| name.clone()).collect(),
            hosts: now.hosts.iter().filter(|host| !agreed.has(std::slice::from_ref(host), &[])).map(ToString::to_string).collect(),
            secrets: now.secrets.iter().filter(|secret| !agreed.has(&[], std::slice::from_ref(secret))).cloned().collect(),
        };
        Self {
            widget: tile.clone(),
            stand: Kept::stand(kept, now),
            digest: now.agreed().digest(),
            actions: now.can.iter().map(|(name, action)| Asked { name: name.clone(), title: action.title.clone(), reads: action.reads }).collect(),
            hosts: now.hosts.clone(),
            secrets: now.secrets.clone(),
            at: kept.map(|kept| kept.at),
            added: kept.map(added),
        }
    }
}

async fn all(State(this): This, caller: Caller) -> Answer<Json<Shown>> {
    let account = &caller.account;
    let (draft, reason) = (this.draft(account).await?, this.none_here(account).await?);
    let look = this.kit.look(account, move |own| {
        let kept: HashMap<_, _> = own.all::<Kept>()?.into_iter().map(|kept| (kept.tile.clone(), kept)).collect();
        let of = |(name, tile): (&TileName, &tilee_boards::Tile)| Some(OfTile::new(name, tile.manifest.actions.as_ref()?, kept.get(&**name)));
        Ok(draft.tiles.iter().filter_map(of).collect())
    });
    Ok(Json(Shown { available: reason.is_none(), reason, tiles: look.await? }))
}

/// What the page showed when its person agreed.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ActionsAllowed")]
struct Agrees {
    digest: String,
}

async fn allow(State(this): This, caller: Caller, Path(tile): Path<String>, sent: Body<Agrees>) -> Answer<Json<OfTile>> {
    let Agrees { digest } = sent.json(BODY).await?;
    let changed = "this tile asks for something else now than what you saw; look at it again";
    this.says(&caller, &tile, move |now, _| {
        let agreed = now.agreed();
        if agreed.digest() == digest { Ok((agreed, false)) } else { Err(Refusal::conflict("actions_changed", changed)) }
    })
    .await
}

async fn switch_off(State(this): This, caller: Caller, Path(tile): Path<String>) -> Answer<Json<OfTile>> {
    // Whatever they agreed to before is what they are not asked for as new when they switch them on again.
    this.says(&caller, &tile, |now, kept| Ok((kept.map_or_else(|| now.agreed(), |kept| kept.agreed.clone()), true))).await
}

/// The values for an action, by their names. Nothing sent is none.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(rename = "ActionInput")]
struct Input {
    input: Map<String, Value>,
}

/// What the tile's script printed, or null.
#[derive(Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "ActionAnswer")]
struct Ran {
    answer: Value,
}

async fn run(State(this): This, caller: Caller, Path((tile, action)): Path<(String, String)>, sent: Body<Input>) -> Answer<Json<Ran>> {
    let Input { input } = sent.json_if_any(BODY).await?;
    let tile = TileId { owner: Arc::clone(&caller.account), name: crate::tile_name(&tile)? };
    let asked = this.may(&tile, action, &input).await?;
    let outcome = this.runs(tile.clone(), asked).await;
    let still = caller.clone();
    this.kit.look_at_all(move |everyone| still.still(everyone)).await?;
    outcome.map(|answer| Json(Ran { answer })).map_err(Refusal::from)
}

/// Why an action was not done, or came to nothing.
enum Failure {
    TooOften(Wait),
    Busy,
    /// The workspace is stopped, and on its way back now.
    Wakes,
    Offline,
    NoAnswer,
    Unreadable,
    Workspace(ActionFailed),
}

impl From<Failure> for Refusal {
    fn from(why: Failure) -> Self {
        use StatusCode as S;
        let busy = |message: &'static str| Self::new(S::TOO_MANY_REQUESTS, "busy", message);
        let (status, code, message) = match why {
            Failure::TooOften(wait) => return Self::too_many(wait, "this tile did more than 60 actions in a minute; try again in a moment"),
            Failure::Busy => return busy("this tile is still busy with what was pressed before; try again"),
            Failure::Wakes => (S::SERVICE_UNAVAILABLE, "workspace_waking", "the workspace is waking up, which takes a moment; nothing was done"),
            Failure::Offline => return Self::workspace_offline(),
            Failure::NoAnswer => (S::GATEWAY_TIMEOUT, "no_answer", "the workspace did not answer in time; nobody knows whether it was done"),
            Failure::Unreadable => (S::BAD_GATEWAY, "bad_answer", "the workspace answered in a way the board does not take"),
            Failure::Workspace(ActionFailed { code, message }) => {
                let (status, code) = match code {
                    Why::Busy => return busy("the workspace is busy with other actions; try again"),
                    Why::NotAgreed => return not_allowed("this tile asks for more now than you agreed to; look at it again"),
                    Why::TooSlow => (S::GATEWAY_TIMEOUT, "too_slow"),
                    Why::TooLarge => (S::BAD_GATEWAY, "too_large"),
                    Why::BadAnswer => (S::BAD_GATEWAY, "bad_answer"),
                    Why::NotStartable | Why::Failed => (S::BAD_GATEWAY, "action_failed"),
                };
                return Self::new(status, code, message);
            }
        };
        Self::new(status, code, message)
    }
}

fn not_allowed(message: &'static str) -> Refusal {
    Refusal::conflict("not_allowed", message)
}

impl Actions {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, secrets: &Arc<Secrets>) -> Arc<Self> {
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            secrets: Arc::clone(secrets),
            often: Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting(),
            turns: Turns::default(),
            waits: kit.tuning.wait("action", Duration::from_millis(LIMIT.into()) + SPARE),
        });
        let weak = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            if let Some(this) = weak.upgrade() {
                this.other_tiles(stored);
            }
        });
        this
    }

    /// The runner does them from the folder that the draft is of.
    async fn draft(&self, account: &Arc<str>) -> Answer<Arc<Board>> {
        self.boards.board(account, View::Draft).await
    }

    /// Why the account's workspace does none, if it is there.
    async fn none_here(&self, account: &str) -> Answer<Option<NoActions>> {
        if !self.secrets.is_protected(account).await? {
            return Ok(Some(NoActions::NotProtected));
        }
        Ok((self.workspaces.is_there(account) && !self.workspaces.can(account, Ability::Actions)).then_some(NoActions::NeedsUpdate))
    }

    /// The tiles may have other actions now. What was said to those of a tile that is gone from both views goes with it: one
    /// of the same name is another tile.
    fn other_tiles(self: Arc<Self>, stored: &Stored) {
        let there: HashSet<String> = [&stored.now, &stored.other].into_iter().flat_map(|board| board.tiles.keys().map(ToString::to_string)).collect();
        let gone: Vec<_> = stored.before.tiles.keys().map(ToString::to_string).filter(|tile| !there.contains(tile)).collect();
        let of = |board: &Board| board.tiles.iter().filter_map(|(name, tile)| Some((name.clone(), tile.manifest.actions.clone()?))).collect::<Vec<_>>();
        let account = Arc::clone(&stored.account);
        if stored.view == View::Draft && of(&stored.before) != of(&stored.now) {
            self.kit.live.tell(&tilee_kit::live::Topic::Account(Arc::clone(&account)), &tilee_kit::live::Event::changed(CHANGED));
        }
        if gone.is_empty() {
            return;
        }
        self.kit.work.clone().begin(async move {
            let forgets = self.kit.change(&account, move |own| gone.iter().try_for_each(|tile| Ok(own.delete::<Kept>(tile).map(|_| ())?)));
            if let Err(error) = forgets.await {
                self.kit.log.warn("actions.not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }

    /// Keeps what the person says to the actions of a tile: what they agree to, and whether they are off.
    async fn says(
        self: &Arc<Self>,
        caller: &Caller,
        tile: &str,
        what: impl FnOnce(&manifest::Actions, Option<&Kept>) -> Answer<(Agreed, bool)> + Send + 'static,
    ) -> Answer<Json<OfTile>> {
        let (tile, draft, this) = (crate::tile_name(tile)?, self.draft(&caller.account).await?, Arc::clone(self));
        let says = self.kit.change_as(caller, move |own| {
            let now = actions_of(&draft, &tile)?;
            let (agreed, is_off) = what(now, own.get::<Kept>(&tile)?.as_ref())?;
            let kept = Kept { tile: tile.to_string(), agreed, is_off, at: own.now() };
            own.put(&kept)?;
            this.kit.log.info(if is_off { "actions.off" } else { "actions.allowed" }, &[("account", &format_args!("@{}", own.id())), ("tile", &tile)]);
            this.changes(own);
            Ok(OfTile::new(&tile, now, Some(&kept)))
        });
        Ok(Json(says.await?))
    }

    fn changes(&self, own: &Own<'_>) {
        crate::has_news(&self.kit, own, &[CHANGED]);
    }

    /// What the workspace is asked, if the person agreed to it and the values are right.
    async fn may(&self, tile: &TileId, action: String, input: &Map<String, Value>) -> Answer<ActionRun> {
        let (account, name) = (&tile.owner, tile.name.clone());
        let draft = self.draft(account).await?;
        let no_action = || Refusal::missing("unknown_action", format!("this tile has no action \"{action:.40}\" in its widget.json"));
        let (_, found) = draft.tiles.get(&name).and_then(|tile| tile.manifest.action(&action)).ok_or_else(no_action)?;
        let input = found.takes(input).map_err(|wrong| Refusal::invalid("invalid_input", wrong))?;
        let (of, board) = (name.clone(), Arc::clone(&draft));
        let agreed = self.kit.look(account, move |own| {
            let kept = own.get::<Kept>(&of)?;
            match Kept::stand(kept.as_ref(), actions_of(&board, &of)?) {
                Stand::Allowed => Ok(kept.map(|kept| kept.agreed)),
                Stand::Waiting => Err(not_allowed("the tile's buttons wait until you allow them")),
                Stand::Off => Err(not_allowed("the tile's buttons are switched off")),
            }
        });
        let agreed = agreed.await?.ok_or_else(no_action)?;
        match self.none_here(account).await? {
            None => Ok(ActionRun { widget: name, action, input, agreed, ms: LIMIT }),
            Some(NoActions::NotProtected) => Err(Refusal::conflict("not_protected", "actions need a workspace that runs with separate users; it needs an update first")),
            Some(NoActions::NeedsUpdate) => Err(Refusal::conflict("needs_update", "this workspace needs an update before its tiles can do something")),
        }
    }

    /// Has the workspace do it, beside the request that wants it: whoever goes away does not give the tile's turn to the
    /// next one while this one still goes on.
    async fn runs(self: &Arc<Self>, tile: TileId, asked: ActionRun) -> Result<Value, Failure> {
        let account = &tile.owner;
        if !self.workspaces.is_there(account) {
            // Its person is at the board, so it is wanted anyway.
            if !self.workspaces.is_awake_for(account, workspaces::Why::Query).await {
                return Err(if self.workspaces.sleeps(account) { Failure::Wakes } else { Failure::Offline });
            }
        }
        let key = format!("{account}/{}", tile.name);
        self.often.take(key.clone(), self.kit.clock.now()).map_err(Failure::TooOften)?;
        let turn = self.turns.take(key).await.ok_or(Failure::Busy)?;
        let (done, outcome) = oneshot::channel();
        let this = Arc::clone(self);
        self.kit.work.begin(async move {
            let ran = this.asks_workspace(&tile, asked).await;
            drop(turn);
            let _ = done.send(ran);
        });
        // The hub ends, or the work broke off.
        outcome.await.unwrap_or(Err(Failure::NoAnswer))
    }

    async fn asks_workspace(&self, tile: &TileId, asked: ActionRun) -> Result<Value, Failure> {
        let failed = format!("Action “{}” failed", asked.action);
        let reply = self.workspaces.ask_for::<Reply<Ran, ActionFailed>>(&tile.owner, Trigger::new(asked).within(self.waits)).await;
        match reply {
            Ok(Reply(Ok(Ran { answer }))) => {
                self.boards.works_again(tile, View::Draft, &failed);
                Ok(answer)
            }
            Ok(Reply(Err(mut why))) => {
                why.message = reply::in_short(&why.message);
                // Where whoever builds the tile finds it.
                if !matches!(why.code, Why::Busy | Why::NotAgreed) {
                    let _ = self.boards.fails(tile, View::Draft, &format!("{failed}: {}", why.message), "").await;
                }
                Err(Failure::Workspace(why))
            }
            Err(Unanswered::Away) => Err(Failure::Offline),
            Err(Unanswered::TooSlow) => Err(Failure::NoAnswer),
            Err(Unanswered::Unreadable | Unanswered::TooLarge) => Err(Failure::Unreadable),
        }
    }
}

const CHANGED: &str = "actions";

fn actions_of<'a>(draft: &'a Board, tile: &TileName) -> Answer<&'a manifest::Actions> {
    let found = draft.tiles.get(tile).ok_or_else(|| crate::no_tile(tile))?;
    found.manifest.actions.as_ref().ok_or_else(|| Refusal::missing("no_actions", format!("widgets/{tile}/widget.json declares no actions")))
}

/// Whose turn it is at each tile: one action at a time, in the order in which they were pressed.
#[derive(Clone, Default)]
struct Turns(Arc<Mutex<HashMap<String, Line>>>);

/// The one that goes on and those that wait. A tile where nothing goes on is not kept.
#[derive(Clone, Default)]
struct Line {
    turn: Arc<tokio::sync::Mutex<()>>,
    count: usize,
}

/// It is over when this is dropped.
struct Turn {
    _place: Place,
    _turn: tokio::sync::OwnedMutexGuard<()>,
}

/// A place in the line of a tile.
struct Place {
    turns: Turns,
    tile: String,
}

impl Turns {
    async fn take(&self, tile: String) -> Option<Turn> {
        let (turn, place) = {
            let mut all = self.all();
            let line = all.entry(tile.clone()).or_default();
            if line.count > WAITING {
                return None;
            }
            line.count += 1;
            (Arc::clone(&line.turn), Place { turns: self.clone(), tile })
        };
        let turn = timeout(WAIT, turn.lock_owned()).await.ok()?;
        Some(Turn { _place: place, _turn: turn })
    }

    fn all(&self) -> MutexGuard<'_, HashMap<String, Line>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut all = self.turns.all();
        if let Some(line) = all.get_mut(&self.tile) {
            line.count -= 1;
            if line.count == 0 {
                all.remove(&self.tile);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_tile_does_one_thing_after_the_other_and_nothing_much_later() {
        let turns = Turns::default();
        let take = |tile: &str| {
            let (turns, tile) = (turns.clone(), tile.to_owned());
            tokio::spawn(async move { turns.take(tile).await })
        };
        let first = turns.take("a".into()).await.unwrap();
        assert!(turns.take("b".into()).await.is_some());
        let mut waiting = Vec::new();
        for _ in 0..WAITING {
            waiting.push(take("a"));
            tokio::task::yield_now().await;
        }
        assert!(turns.take("a".into()).await.is_none());
        drop(first);
        let second = waiting.remove(0).await.unwrap().unwrap();
        // The others wait for no longer than whoever pressed does.
        for waits in waiting {
            assert!(waits.await.unwrap().is_none());
        }
        drop(second);
        assert!(turns.all().is_empty());
    }
}
