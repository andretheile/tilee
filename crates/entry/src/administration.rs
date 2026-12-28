//! What those who run the server see and do about all accounts of it.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_chat::Chat;
use tilee_kit::typed::{Body, delete, get, post, put};
use tilee_kit::{Answer, Asks, Confirmed, Everyone, Place, Refusal, Routes, Who};
use tilee_model::{Expected, Shown};
use tilee_rules::agents::ServedName;
use tilee_storage::{Kind, Profile, Refusal as NotDone, State as Stands, WorkspaceMode};
use tilee_workspaces::{Removal, Setup, SleepState, Workspaces};

use crate::deletion::{Asker, Goes, Sure, another_handle, unknown};
use crate::entry::{Administrator, Entry, handle_in};
use crate::joining::Joining;
use crate::store::overview::{self, Came, Confirmed as ConfirmedAddress, Details, WithoutTerms};

const BODY: usize = 4096;
/// Of those who did not accept the terms of use yet, so many are named.
const NAMED: usize = 50;

struct Administration {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    workspaces: Workspaces,
    chat: Chat,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AdminAccounts")]
struct All {
    /// The newest first.
    accounts: Vec<Row>,
    max_accounts: i64,
    /// On a server with a model of its own alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<Model>,
    /// The computer that has it, or comes to have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    computer: Option<Shown>,
    /// An administrator may connect a computer that has the model: not where whoever runs the server said what has it.
    takes_computer: bool,
    /// The workspaces of deleted accounts that are still to be removed by hand.
    removals: Vec<Removal>,
    /// On a server with terms of use alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    terms: Option<WithoutTerms>,
}

/// The open model that the server itself has.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ServerModel")]
struct Model {
    name: ServedName,
    /// Those accounts alone may use it that it was given to, and otherwise every account.
    for_chosen: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AdminAccount")]
struct Row {
    handle: String,
    name: String,
    kind: Kind,
    /// Of a page account, the owner first.
    managers: Vec<String>,
    address: Option<ConfirmedAddress>,
    came: Came,
    created_at: String,
    workspace: RowWorkspace,
    /// When its person last used the page, or somebody last acted for it.
    last_seen: Option<String>,
    state: RowState,
    /// They run this server.
    admin: bool,
    /// Nothing for a page account, for which the persons count who act for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    builder: Option<bool>,
    /// It was given the server's model, which counts where only chosen accounts may use that. Nothing where there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<bool>,
}

#[derive(Clone, Copy, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "AccountState")]
enum RowState {
    Active,
    Suspended,
    Deleting,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AccountWorkspace")]
struct RowWorkspace {
    mode: WorkspaceMode,
    #[schemars(with = "Option<SleepState>")]
    sleep: Option<String>,
    runner_seen: Option<String>,
    /// Nothing of a board on the hub, as of the next one.
    setup: Option<Setup>,
    agent_connected: Option<bool>,
}

/// What goes with an account that is deleted, or why it is not to be.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AccountDeletion")]
struct Preview {
    handle: String,
    kind: Kind,
    /// The page accounts that nobody else manages.
    page_accounts: Vec<String>,
    workspaces: Vec<Going>,
    /// How many of their tiles somebody else can see.
    shared_tiles: usize,
    refusal: Option<Refused>,
}

/// The workspace of one of these accounts.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Going {
    handle: String,
    mode: WorkspaceMode,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Refused {
    code: String,
    message: String,
}

/// The handles of all accounts that are deleted from now on.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AccountsDeleted")]
struct Deleted {
    deleted: Vec<String>,
}

/// Whether an agent builds for a person, or whether an account may use the server's model.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AccountSwitch")]
struct Switch {
    on: bool,
}

/// Who may use the server's model.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "ServerModelFor")]
struct ModelFor {
    /// Those accounts alone that it is given to.
    for_chosen: bool,
}

/// `/api/admin/accounts`, `/api/admin/model`, `/api/admin/model/computer` and `/api/admin/workspace-removals`
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, workspaces: &Workspaces, chat: &Chat) -> Routes {
    let all = Arc::new(Administration { entry: Arc::clone(entry), joining: Arc::clone(joining), workspaces: workspaces.clone(), chat: chat.clone() });
    let state = || Arc::clone(&all);
    Routes::new()
        .at("/api/admin/accounts", Who::OPERATOR, get(Administration::list).with_state(state()))
        .at("/api/admin/accounts/{handle}", Who::OPERATOR, delete(Administration::delete).with_state(state()))
        .at("/api/admin/accounts/{handle}/builder", Who::OPERATOR, put(Administration::lets_build).with_state(state()))
        .at("/api/admin/accounts/{handle}/model", Who::OPERATOR, put(Administration::gives_model).with_state(state()))
        .at("/api/admin/model", Who::OPERATOR, put(Administration::lets_use_model).with_state(state()))
        .at("/api/admin/model/computer", Who::OPERATOR, post(Administration::expects_computer).with_state(state()))
        .at("/api/admin/model/computer", Who::OPERATOR, delete(Administration::parts_from_computer).with_state(state()))
        .at("/api/admin/accounts/{handle}/deletion", Who::OPERATOR, get(Administration::preview).with_state(state()))
        .at("/api/admin/workspace-removals/{handle}", Who::OPERATOR, delete(Administration::is_removed).with_state(state()))
}

impl Administration {
    async fn list(State(this): State<Arc<Self>>, _: Administrator) -> Answer<Json<All>> {
        Arc::clone(&this.entry.kit).look_at_all(move |everyone| this.all(everyone)).await.map(Json)
    }

    fn all(&self, everyone: &Everyone<'_>) -> Answer<All> {
        let accounts = overview::details(everyone)?.into_iter().map(|account| self.row(everyone, account)).collect::<Answer<_>>()?;
        let terms = self.entry.texts.terms.as_ref().map(|terms| overview::without_terms(everyone, terms, NAMED)).transpose()?;
        let model = self.chat.model_name().map(|name| Ok::<_, Refusal>(Model { name, for_chosen: everyone.model_is_for_chosen()? })).transpose()?;
        let computer = self.chat.computer();
        let (takes_computer, computer) = (computer.is_some(), computer.and_then(|computer| computer.shown()));
        Ok(All { accounts, max_accounts: self.joining.accounts, model, computer, takes_computer, removals: Workspaces::removals(everyone)?, terms })
    }

    fn row(&self, everyone: &Everyone<'_>, found: Details) -> Answer<Row> {
        let Details { account, managers, address, came, sleep, runner_seen, last_seen, state, builder, model, agent_connected } = found;
        let mode = account.workspace_mode;
        let has_workspace = mode != WorkspaceMode::Hub;
        let workspace = RowWorkspace {
            mode,
            sleep: sleep.filter(|_| mode == WorkspaceMode::Provisioned),
            runner_seen,
            setup: has_workspace.then(|| self.workspaces.setup(everyone, &account)).transpose()?,
            agent_connected: has_workspace.then_some(agent_connected),
        };
        let is_person = account.kind == Kind::Person;
        let Profile { handle, name, kind, created_at, .. } = account;
        let state = match state {
            Stands::Suspended => RowState::Suspended,
            Stands::Deleting => RowState::Deleting,
            _ => RowState::Active,
        };
        let admin = is_person && self.entry.kit.settings.is_run_by(&handle);
        Ok(Row {
            handle,
            name,
            kind,
            managers,
            address,
            came,
            created_at,
            workspace,
            last_seen,
            state,
            admin,
            builder: is_person.then_some(builder),
            model: self.chat.model_name().map(|_| model),
        })
    }

    /// Lets a person's agent build for them, or no longer.
    async fn lets_build(State(this): State<Arc<Self>>, Administrator(person): Administrator, Path(handle): Path<String>, sent: Body<Switch>) -> Answer<Json<All>> {
        let (Switch { on }, handle) = (sent.json(BODY).await?, handle_in(&handle));
        let kit = Arc::clone(&this.entry.kit);
        let switch = kit.change_all(move |everyone| {
            person.still(everyone)?;
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            match this.chat.lets_build(everyone, &account.id, on)? {
                Ok(_) => this.all(everyone),
                Err(NotDone::NotAPerson) => Err(Refusal::conflict("not_a_person", "a page account has no builder of its own: what counts is the person who acts for it")),
                Err(_) => Err(unknown(&handle)),
            }
        });
        switch.await.map(Json)
    }

    /// Lets every account use the server's model, or chosen ones alone.
    async fn lets_use_model(State(this): State<Arc<Self>>, Administrator(person): Administrator, sent: Body<ModelFor>) -> Answer<Json<All>> {
        let ModelFor { for_chosen } = sent.json(BODY).await?;
        let kit = Arc::clone(&this.entry.kit);
        let switch = kit.change_all(move |everyone| {
            person.still(everyone)?;
            this.chat.model_name().ok_or_else(no_model)?;
            this.chat.lets_use_model(everyone, for_chosen)?;
            this.all(everyone)
        });
        switch.await.map(Json)
    }

    /// Gives an account the server's model for when only chosen ones may use it, or takes it back.
    async fn gives_model(State(this): State<Arc<Self>>, Administrator(person): Administrator, Path(handle): Path<String>, sent: Body<Switch>) -> Answer<Json<All>> {
        let (Switch { on }, handle) = (sent.json(BODY).await?, handle_in(&handle));
        let kit = Arc::clone(&this.entry.kit);
        let switch = kit.change_all(move |everyone| {
            person.still(everyone)?;
            this.chat.model_name().ok_or_else(no_model)?;
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            this.chat.gives_model(everyone, &account.id, on)?.map_err(|_| unknown(&handle))?;
            this.all(everyone)
        });
        switch.await.map(Json)
    }

    /// Makes a code with which a computer, mostly one at home, becomes the one that has the server's model.
    async fn expects_computer(State(this): State<Arc<Self>>, Administrator(person): Administrator) -> Answer<Json<Expected>> {
        let kit = Arc::clone(&this.entry.kit);
        let made = kit.change_all(move |everyone| {
            person.still(everyone)?;
            this.chat.computer().ok_or_else(has_program)?.expects(everyone, &person.id)
        });
        made.await.map(Json)
    }

    async fn parts_from_computer(State(this): State<Arc<Self>>, Administrator(person): Administrator) -> Answer<Json<All>> {
        let kit = Arc::clone(&this.entry.kit);
        let (parts, all) = (Arc::clone(&this), this);
        let part = kit.change_all(move |everyone| {
            person.still(everyone)?;
            parts.chat.computer().ok_or_else(has_program)?.leaves(everyone)
        });
        part.await?;
        // The page is told what is there after that.
        kit.look_at_all(move |everyone| all.all(everyone)).await.map(Json)
    }

    async fn preview(State(this): State<Arc<Self>>, _: Administrator, Path(handle): Path<String>) -> Answer<Json<Preview>> {
        let handle = handle_in(&handle);
        let preview = Arc::clone(&this.entry.kit).look_at_all(move |everyone| {
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            let (page_accounts, with, refusal) = match Goes::of(&this.entry.kit, everyone, &handle) {
                Ok(goes) => (goes.page_accounts(), goes.with, None),
                Err(refusal) if refusal.status().is_client_error() => (Vec::new(), Vec::new(), Some(Refused { code: refusal.code().to_owned(), message: format!("{refusal:#}") })),
                Err(broke) => return Err(broke),
            };
            let kind = account.kind;
            let going: Vec<_> = [account].into_iter().chain(with).collect();
            let mut shared_tiles = 0;
            for account in &going {
                shared_tiles += everyone.audiences(&account.id)?.len();
            }
            let workspaces = going.into_iter().map(|Profile { handle, workspace_mode: mode, .. }| Going { handle, mode }).collect();
            Ok(Preview { handle, kind, page_accounts, workspaces, shared_tiles, refusal })
        });
        preview.await.map(Json)
    }

    async fn delete(
        State(this): State<Arc<Self>>,
        Administrator(person): Administrator,
        asks: Asks,
        Path(handle): Path<String>,
        sent: Body<Sure>,
    ) -> Answer<(StatusCode, Confirmed, Json<Deleted>)> {
        let sure = sent.json(BODY).await?;
        let (handle, with) = (handle_in(&handle), sure.with());
        let (kit, checks, named) = (Arc::clone(&this.entry.kit), Arc::clone(&this.entry.kit), handle.clone());
        let goes = kit.look_at_all(move |everyone| Goes::of(&checks, everyone, &named)).await?;
        goes.may_go(!with.is_empty())?;
        if !sure.is_of(&handle) {
            return Err(another_handle());
        }
        let confirmed = kit.confirm(asks, sure.password, Place::Accounts).await?;
        let delete = Arc::clone(&kit).change_all(move |everyone| {
            person.still(everyone)?;
            Goes::of(&kit, everyone, &handle)?.delete(&kit, everyone, &Asker::Administrator(&person.id), with)
        });
        let deleted = delete.await?;
        Ok((StatusCode::ACCEPTED, confirmed, Json(Deleted { deleted })))
    }

    /// An administrator removed the workspace of a deleted account by hand.
    async fn is_removed(State(this): State<Arc<Self>>, Administrator(person): Administrator, Path(handle): Path<String>) -> Answer<Json<All>> {
        let kit = Arc::clone(&this.entry.kit);
        let end = kit.change_all(move |everyone| {
            person.still(everyone)?;
            this.workspaces.removed_by_hand(everyone, &handle_in(&handle), &person.id)?;
            this.all(everyone)
        });
        end.await.map(Json)
    }
}

fn has_program() -> Refusal {
    Refusal::conflict("model_set_up", "whoever runs this server set up its model already (MODEL_URL)")
}

fn no_model() -> Refusal {
    Refusal::missing("no_model", "this server has no model of its own")
}
