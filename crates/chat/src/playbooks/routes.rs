//! What the page asks about playbooks. Nobody but their person is ever given one.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{get, put};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_boards::View;
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::hash::Sha256;
use tilee_rules::names::TileName;

use crate::Chat;

pub(crate) fn of(chat: &Chat) -> Routes {
    Routes::new().at("/api/playbooks", Who::PERSON, get(all).with_state(chat.clone())).at("/api/playbooks/{tile}", Who::PERSON, put(switch).with_state(chat.clone()))
}

async fn all(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let draft = chat.boards.board(&caller.account, View::Draft).await?;
    let kit = Arc::clone(&chat.kit);
    let look = kit.look_at_all(move |everyone| {
        // A board that the hub keeps has no assistant.
        let playbooks = if chat.boards.is_on_hub(everyone, &caller.account)? { Vec::new() } else { chat.playbooks(everyone, &caller.account, &draft)? };
        Ok(Json(json!({ "playbooks": playbooks })))
    });
    look.await
}

#[derive(Deserialize)]
struct Switch {
    on: bool,
    /// Of the text that its person read, to switch it on.
    sha: Option<Sha256>,
}

async fn switch(State(chat): State<Chat>, caller: Caller, Path(tile): Path<String>, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    let tile = TileName::try_from(tile).map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))?;
    let Switch { on, sha } = sent.json(1024).await?;
    let (of, account) = (chat.clone(), Arc::clone(&caller.account));
    if chat.kit.look_at_all(move |everyone| of.boards.is_on_hub(everyone, &account)).await? {
        return Err(Refusal::missing("no_playbook", "a board on the hub has no assistant, and no instructions for one"));
    }
    let (playbook, asked) = match (on, sha) {
        (false, _) => chat.switches_off(&caller.account, &tile, None).await?,
        (true, Some(sha)) => chat.switches_on(&caller, &tile, sha.to_string()).await?,
        (true, None) => return Err(Refusal::invalid("invalid_body", "sha is the SHA-256 of the instructions shown")),
    };
    let status = if playbook.pending { StatusCode::ACCEPTED } else { StatusCode::OK };
    Ok((status, Json(json!({ "playbook": playbook, "trigger": asked }))))
}
