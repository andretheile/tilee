//! What those who run the server see and do about all accounts of it.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use axum::routing::{delete, get, put};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_chat::Chat;
use tilee_kit::{Answer, Asks, Everyone, Place, Refusal, Routes, Sent, Who};
use tilee_storage::overview::{Came, Confirmed, Details, WithoutTerms};
use tilee_storage::{Kind, Profile, Refusal as Refused, State as Stands, WorkspaceMode};
use tilee_workspaces::{Removal, Setup, Workspaces};

use crate::deletion::{Asker, Goes, Sure, another_handle, unknown};
use crate::entry::{Administrator, Entry, handle_in};
use crate::joining::Joining;

const BODY: usize = 4096;
/// Of those who did not accept the terms of use yet, so many are named.
const NAMED: usize = 50;

struct Administration {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    workspaces: Workspaces,
    chat: Chat,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct All {
    /// The newest first.
    accounts: Vec<Row>,
    max_accounts: i64,
    /// The workspaces of deleted accounts that are still to be removed by hand.
    removals: Vec<Removal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    terms: Option<WithoutTerms>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    handle: String,
    name: String,
    kind: Kind,
    managers: Vec<String>,
    address: Option<Confirmed>,
    came: Came,
    created_at: String,
    workspace: RowWorkspace,
    last_seen: Option<String>,
    state: &'static str,
    admin: bool,
    /// Nothing for a page account, for which the persons count who act for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    builder: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RowWorkspace {
    mode: WorkspaceMode,
    sleep: Option<String>,
    runner_seen: Option<String>,
    /// Nothing of a board on the hub, as of the next one.
    setup: Option<Setup>,
    agent_connected: Option<bool>,
}

/// Whether an agent builds for a person.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Switch {
    on: bool,
}

/// `/api/admin/accounts` and `/api/admin/workspace-removals`
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, workspaces: &Workspaces, chat: &Chat) -> Routes {
    let all = Arc::new(Administration { entry: Arc::clone(entry), joining: Arc::clone(joining), workspaces: workspaces.clone(), chat: chat.clone() });
    let state = || Arc::clone(&all);
    Routes::new()
        .at("/api/admin/accounts", Who::OPERATOR, get(Administration::list).with_state(state()))
        .at("/api/admin/accounts/{handle}", Who::OPERATOR, delete(Administration::delete).with_state(state()))
        .at("/api/admin/accounts/{handle}/builder", Who::OPERATOR, put(Administration::lets_build).with_state(state()))
        .at("/api/admin/accounts/{handle}/deletion", Who::OPERATOR, get(Administration::preview).with_state(state()))
        .at("/api/admin/workspace-removals/{handle}", Who::OPERATOR, delete(Administration::is_removed).with_state(state()))
}

impl Administration {
    async fn list(State(this): State<Arc<Self>>, _: Administrator) -> Answer<Json<All>> {
        Arc::clone(&this.entry.kit).look_at_all(move |everyone| this.all(everyone)).await.map(Json)
    }

    fn all(&self, everyone: &Everyone<'_>) -> Answer<All> {
        let accounts = everyone.details()?.into_iter().map(|account| self.row(everyone, account)).collect::<Answer<_>>()?;
        let terms = self.entry.texts.terms.as_ref().map(|terms| everyone.without_terms(terms, NAMED)).transpose()?;
        Ok(All { accounts, max_accounts: self.joining.accounts, removals: Workspaces::removals(everyone)?, terms })
    }

    fn row(&self, everyone: &Everyone<'_>, found: Details) -> Answer<Row> {
        let Details { account, managers, address, came, sleep, runner_seen, last_seen, state, builder, agent_connected } = found;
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
            Stands::Suspended => "suspended",
            Stands::Deleting => "deleting",
            _ => "active",
        };
        let admin = is_person && self.entry.kit.settings.is_run_by(&handle);
        Ok(Row { handle, name, kind, managers, address, came, created_at, workspace, last_seen, state, admin, builder: is_person.then_some(builder) })
    }

    /// Lets a person's agent build for them, or no longer.
    async fn lets_build(State(this): State<Arc<Self>>, Administrator(person): Administrator, Path(handle): Path<String>, sent: Sent) -> Answer<Json<All>> {
        let (Switch { on }, handle) = (sent.json(BODY).await?, handle_in(&handle));
        let kit = Arc::clone(&this.entry.kit);
        let switch = kit.change_all(move |everyone| {
            person.still(everyone)?;
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            match this.chat.lets_build(everyone, &account.id, on)? {
                Ok(_) => this.all(everyone),
                Err(Refused::NotAPerson) => Err(Refusal::conflict("not_a_person", "a page account has no builder of its own: what counts is the person who acts for it")),
                Err(_) => Err(unknown(&handle)),
            }
        });
        switch.await.map(Json)
    }

    /// What goes with an account, or why it is not to be deleted.
    async fn preview(State(this): State<Arc<Self>>, _: Administrator, Path(handle): Path<String>) -> Answer<Json<Value>> {
        let handle = handle_in(&handle);
        let preview = Arc::clone(&this.entry.kit).look_at_all(move |everyone| {
            let account = everyone.called(&handle)?.ok_or_else(|| unknown(&handle))?;
            let (page_accounts, with, refusal) = match Goes::of(&this.entry.kit, everyone, &handle) {
                Ok(goes) => (goes.page_accounts(), goes.with, None),
                Err(refusal) if refusal.status().is_client_error() => (Vec::new(), Vec::new(), Some(json!({ "code": refusal.code(), "message": format!("{refusal:#}") }))),
                Err(broke) => return Err(broke),
            };
            let kind = account.kind;
            let going: Vec<_> = [account].into_iter().chain(with).collect();
            let mut shared = 0;
            for account in &going {
                shared += everyone.audiences(&account.id)?.len();
            }
            let workspaces: Vec<_> = going.iter().map(|account| json!({ "handle": account.handle, "mode": account.workspace_mode })).collect();
            Ok(json!({ "handle": handle, "kind": kind, "pageAccounts": page_accounts, "workspaces": workspaces, "sharedTiles": shared, "refusal": refusal }))
        });
        preview.await.map(Json)
    }

    async fn delete(State(this): State<Arc<Self>>, Administrator(person): Administrator, asks: Asks, Path(handle): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
        let sure: Sure = sent.json(BODY).await?;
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
        Ok((StatusCode::ACCEPTED, confirmed, Json(json!({ "deleted": deleted }))))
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
