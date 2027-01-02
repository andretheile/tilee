//! Refreshing a tile: its script runs in the workspace, or where the tile says so at a connector, and nowhere else. Its
//! person or an agent asks for it here; the runner does it by itself whenever it is time, and says how it went.

mod status;
mod waking;

use std::collections::BTreeMap;
use std::sync::{Arc, Weak};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_boards::{Board, Boards, Part, Shown, Stored, To, Types, View};
use tilee_channels::Notice;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Account, Answer, Caller, Kit, Own, Refusal, Routes, Sent, Who, typed};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::triggers;
use tilee_storage::Everyone;
use tilee_workspaces::{Trigger, Why, Workspaces};

use crate::connectors::{Connectors, Placed, itself};
use crate::notices::{Facts, List};
use crate::stands::Refreshed;
use status::{Report, Status, Statuses};
use waking::Wakers;

/// The refresh scripts of these tiles failed. What they said with their last contents may hold no longer.
#[derive(Clone, Debug)]
pub struct RefreshFailed {
    pub account: Arc<str>,
    pub tiles: Vec<TileName>,
}

pub(crate) struct Refreshes {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    connectors: Arc<Connectors>,
    /// Reports, by the account of a workspace or the id of a connector.
    reports: Rate<Arc<str>>,
    wakers: Wakers,
}

const REPORTS_A_MINUTE: usize = 30;

impl Refreshes {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, connectors: &Arc<Connectors>) -> Arc<Self> {
        let this = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            connectors: Arc::clone(connectors),
            reports: Rate::new(REPORTS_A_MINUTE, Duration::from_secs(60)).forgetting(),
            wakers: Wakers::new(kit),
        });
        let weak = Arc::downgrade(&this);
        kit.on(move |stored: &Stored| {
            if let Some(this) = weak.upgrade().filter(|_| stored.view == View::Draft) {
                this.forgets_gone(stored);
            }
        });
        let weak = Arc::downgrade(&this);
        workspaces.keeps_awake(move |only, _| {
            let this = weak.upgrade();
            async move { if let Some(this) = this { this.needs(only).await } else { Ok(Vec::new()) } }
        });
        this
    }

    /// How the scripts ran of tiles that left the draft is not kept.
    fn forgets_gone(self: Arc<Self>, stored: &Stored) {
        if stored.before.tiles.keys().all(|tile| stored.now.has(tile)) {
            return;
        }
        let (work, account, draft) = (self.kit.work.clone(), Arc::clone(&stored.account), Arc::clone(&stored.now));
        work.begin(async move {
            if let Err(error) = self.kit.change(&account, move |own| status::forget(own, |tile| draft.has(tile))).await {
                self.kit.log.warn("refresh.gone-not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }
}

type This = State<Arc<Refreshes>>;

pub(crate) fn routes(this: &Arc<Refreshes>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/workspace/refresh/{tile}", Who::PERSON | Who::WORKSPACE, typed::post(refresh).with_state(state()))
        .at("/api/workspace/refresh-status", Who::WORKSPACE, get(statuses).put(workspace_says).with_state(state()))
        .at("/api/connector/refresh-status", Who::CONNECTOR, get(connectors_statuses).put(connector_says).with_state(state()))
}

#[derive(Deserialize, JsonSchema)]
#[schemars(inline)]
struct Asked {
    /// `1`: the answer comes when the script is over, and says how it went. So whoever writes a script can try it without
    /// ever holding a secret.
    #[serde(default)]
    wait: String,
}

/// A refresh that was asked for.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "RefreshResponse")]
struct Begun {
    /// By this the page hears how it went.
    trigger: String,
    #[serde(flatten)]
    went: Option<Went>,
}

/// How it went, for whoever waited for it.
#[derive(Serialize, JsonSchema)]
struct Went {
    ok: bool,
    message: String,
}

async fn refresh(State(this): This, caller: Caller, Path(tile): Path<String>, Query(Asked { wait }): Query<Asked>) -> Answer<(StatusCode, Json<Begun>)> {
    let tile = crate::tile_name(&tile)?;
    let account = &caller.account;
    let draft = this.boards.board(account, View::Draft).await?;
    if !draft.has(&tile) {
        return Err(crate::no_tile(&tile));
    }
    let (asked, runner) = match this.connectors.stands(account).await?.get(&tile) {
        Some(stand) => (this.connectors.refresh(&tile, stand)?, format!("the connector \"{}\"", stand.connector)),
        None => {
            runs_in_workspace(&draft, &tile)?;
            let trigger = Trigger::new(triggers::Refresh { widget: tile.clone(), sent: None }).for_pages(json!({ "widget": tile })).wakes(Why::Refresh);
            (this.workspaces.ask(account, trigger).await?, "the workspace".to_owned())
        }
    };
    let trigger = asked.id.to_string();
    if wait != "1" {
        return Ok((StatusCode::ACCEPTED, Json(Begun { trigger, went: None })));
    }
    let outcome = asked.outcome().await;
    if outcome.timed_out {
        let message = format!("{runner} did not answer within the time limit; look at bin/board check and the tile");
        return Err(Refusal::new(StatusCode::GATEWAY_TIMEOUT, "refresh_timeout", message));
    }
    let went = Went { ok: outcome.ok, message: outcome.message.text };
    Ok((StatusCode::OK, Json(Begun { trigger, went: Some(went) })))
}

/// Refuses a tile that runs at no connector as far as it is published, when it has no script for the workspace.
fn runs_in_workspace(draft: &Board, tile: &TileName) -> Answer<()> {
    match draft.tiles.get(tile).map(|tile| &tile.manifest) {
        // It runs nowhere until the commit that names the connector is published.
        Some(manifest) if manifest.runs_at.is_some() => Err(Refusal::conflict(
            "connector_not_published",
            format!("widgets/{tile}/widget.json names a connector in \"runsAt\" that is not committed yet: commit it, and the tile runs there once the user says yes to it"),
        )),
        Some(manifest) if manifest.refresh.is_some() => Ok(()),
        _ => Err(Refusal::conflict("no_refresh_script", format!("widgets/{tile}/widget.json has no refresh script"))),
    }
}

/// What scripts need to know of their account beside what they are told: the zone in which their windows are, and the
/// language they may write in. A change of either comes to the runner with the next answer.
#[derive(Serialize)]
struct Person {
    timezone: String,
    language: Language,
}

impl Person {
    fn of(everyone: &Everyone<'_>, account: &str) -> Answer<Self> {
        Ok(Self { timezone: everyone.timezone(account)?, language: everyone.language(account)? })
    }
}

/// What is kept of the last reports, for a runner that starts again: a script runs then only when its time has come.
#[derive(Serialize)]
struct Known {
    widgets: Statuses,
    #[serde(flatten)]
    person: Person,
}

async fn statuses(State(this): This, caller: Caller) -> Answer<Json<Known>> {
    Ok(Json(this.known(&caller.account).await?))
}

async fn connectors_statuses(State(this): This, caller: Caller) -> Answer<Json<Known>> {
    let runs = this.connectors.runs(&caller.account, itself(&caller)?).await?;
    let mut known = this.known(&caller.account).await?;
    known.widgets.retain(|tile, _| runs.contains_key(tile));
    Ok(Json(known))
}

async fn workspace_says(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let account = Arc::clone(&caller.account);
    this.count(&account, "uploads for this workspace")?;
    let report = Report::read(sent, 4 * 1024 * 1024).await?;
    let draft = this.boards.board(&account, View::Draft).await?;
    // How the script of a tile did that runs at a connector is said there alone.
    let elsewhere = this.connectors.stands(&account).await?;
    let said = report.of(|tile| draft.has(tile) && !elsewhere.contains_key(tile));
    this.keep(caller, move |own| {
        status::forget(own, |tile| draft.has(tile))?;
        status::keep(own, said)
    })
    .await
}

async fn connector_says(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let id = itself(&caller)?;
    this.count(id, "reports from this connector")?;
    let report = Report::read(sent, 1024 * 1024).await?;
    let runs = this.connectors.runs(&caller.account, id).await?;
    let said = report.of(|tile| runs.contains_key(tile));
    this.keep(caller, move |own| status::keep(own, said)).await
}

impl Refreshes {
    fn count(&self, runner: &Arc<str>, what: &str) -> Answer<()> {
        let refused = |wait| Refusal::too_many(wait, format!("too many refresh status {what}; try again in a moment"));
        self.reports.take(Arc::clone(runner), self.kit.clock.now()).map_err(refused)
    }

    async fn known(&self, account: &str) -> Answer<Known> {
        let widgets = self.kit.look(account, status::all).await?;
        let of = account.to_owned();
        let person = self.kit.look_at_all(move |everyone| Person::of(everyone, &of)).await?;
        Ok(Known { widgets, person })
    }

    /// Keeps a report, and tells whoever is concerned what it changed.
    async fn keep(self: Arc<Self>, caller: Caller, keep: impl FnOnce(&Own<'_>) -> Answer<status::Changed> + Send + 'static) -> Answer<impl IntoResponse> {
        #[derive(Serialize)]
        struct Kept {
            ok: bool,
            #[serde(flatten)]
            person: Person,
        }
        let account = Arc::clone(&caller.account);
        let may = move |everyone: &Everyone<'_>| {
            caller.still(everyone)?;
            Person::of(everyone, &caller.account)
        };
        let (kit, of) = (Arc::clone(&self.kit), Arc::clone(&account));
        let kept = self.kit.change_if(&account, may, move |own, person| {
            let status::Changed { statuses, trouble } = keep(own)?;
            let failed: Vec<_> = statuses.iter().filter(|(_, status)| status.ok == Some(false)).map(|(tile, _)| tile.clone()).collect();
            own.after(move || {
                let page = Topic::Account(Arc::clone(&of));
                if !statuses.is_empty() {
                    kit.live.tell(&page, &Event::new("refresh", &json!({ "widgets": statuses })));
                }
                if trouble {
                    kit.live.tell(&page, &Event::changed("notices"));
                }
                if !failed.is_empty() {
                    kit.tell(&RefreshFailed { account: of, tiles: failed });
                }
            });
            Ok(Kept { ok: true, person })
        });
        Ok(Json(kept.await?))
    }
}

/// How the scripts of the account's tiles did when they ran last.
pub(crate) fn last_runs(own: &Account<'_>) -> Answer<BTreeMap<TileName, Refreshed>> {
    Ok(status::all(own)?.into_iter().map(|(tile, status)| (tile, Refreshed { ok: status.ok, at: status.last_run })).collect())
}

/// What a board says of the refresh of its tiles: how each did, where one stands that runs at a connector, and what is
/// wrong with either.
pub(crate) struct OnBoard(pub Weak<Refreshes>);

impl Part for OnBoard {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async {
            match self.0.upgrade() {
                Some(refreshes) => refreshes.adds(shown).await,
                None => Ok(()),
            }
        })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.tiles_may_have::<OnTile<'_>>();
    }
}

/// What it says of one.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OnTile<'a> {
    /// How its script did.
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh: Option<Status>,
    /// For one whose script runs at a connector.
    #[serde(skip_serializing_if = "Option::is_none")]
    runs_at: Option<&'a Placed>,
}

impl Refreshes {
    /// The scripts that failed, or lack a secret, for the list behind the bell.
    pub async fn lists(&self, account: &Arc<str>, list: &mut List) -> Answer<()> {
        let statuses = self.kit.look(account, status::all).await?;
        let refresh = |tile: &TileName| list.draft.tiles.get(tile)?.manifest.refresh.as_ref();
        let troubled = statuses.iter().filter(|(_, status)| status.is_trouble()).filter_map(|(tile, status)| Some((tile, status, refresh(tile)?)));
        // Without internet every tile fails for the same reason, which is said once.
        let (offline, troubled): (Vec<_>, Vec<_>) = troubled.partition(|(_, status, _)| status.only_lacks_internet());
        let suspects: BTreeMap<_, _> = troubled.iter().filter_map(|(tile, status, refresh)| Some(((*tile).clone(), status.broken_between(&refresh.every)?))).collect();
        let broken = self.boards.changed_between(account, suspects).await?;
        let notices: Vec<_> = troubled
            .into_iter()
            .map(|(tile, status, _)| {
                let (failed, changed) = (status.ok == Some(false), broken.contains(tile));
                let facts = Facts::RefreshFailed { tile: list.tile(tile), failed, missing_secrets: &status.missing_secrets, changed };
                let notice = Notice::problem(format!("refresh:{tile}:{}", status.names_trouble()), &facts);
                match status.last_run {
                    Some(at) => notice.at(at),
                    None => notice,
                }
            })
            .collect();
        let without_internet = offline.iter().map(|(_, status, _)| status.last_run).max().map(|at| {
            // By when one of them worked last: the same for as long as none does.
            let since = offline.iter().filter_map(|(_, status, _)| status.last_success).max();
            let facts = Facts::NoInternet { tiles: offline.iter().map(|(tile, ..)| list.tile(tile)).collect() };
            let notice = Notice::problem(format!("no-internet:{}", since.map(|since| since.to_string()).unwrap_or_default()), &facts);
            match at {
                Some(at) => notice.at(at),
                None => notice,
            }
        });
        list.add(notices.into_iter().chain(without_internet));
        Ok(())
    }

    async fn adds(&self, shown: &mut Shown) -> Answer<()> {
        let account = &shown.caller.account;
        let mut statuses = self.kit.look(account, status::all).await?;
        let stands = self.connectors.shown(account, &mut shown.problems).await?;
        for (name, tile) in &shown.board.tiles {
            let refresh = tile.manifest.refresh.as_ref().map(|_| statuses.remove(name).unwrap_or_default());
            if let Some(status) = refresh.as_ref().filter(|_| shown.to == To::Builder) {
                status.says_failure(name, &mut shown.problems);
            }
            let runs_at = stands.get(name);
            if refresh.is_some() || runs_at.is_some() {
                shown.tiles.entry(name.to_string()).or_default().add(OnTile { refresh, runs_at });
            }
        }
        Ok(())
    }
}
