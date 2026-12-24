//! What a page asks of the chat.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Sent, Who};
use tilee_rules::text::{code_points, trim};
use tilee_storage::Taken;

use crate::conversation::{Conversation, NoConversation};
use crate::run::{Underway, shown};
use crate::{Chat, Post};

/// How long a message may be, as a person counts.
const TEXT: usize = 8000;
/// How many messages a page gets.
const SHOWN: i64 = 100;

pub(crate) fn of(chat: &Chat) -> Routes {
    Routes::new()
        .at("/api/chat", Who::PERSON, get(read).with_state(chat.clone()))
        .at("/api/chat/messages", Who::PERSON, post(send).with_state(chat.clone()))
        .at("/api/chat/new", Who::PERSON, post(anew).with_state(chat.clone()))
        .at("/api/chat/runs/{run}/cancel", Who::PERSON, post(cancel).with_state(chat.clone()))
}

#[derive(Deserialize)]
struct Which {
    #[serde(default)]
    conversation: String,
}

async fn read(State(chat): State<Chat>, caller: Caller, Query(Which { conversation }): Query<Which>) -> Answer<Json<Value>> {
    let conversation = match conversation.as_str() {
        "" => Conversation::default(),
        _ => conversation.try_into().map_err(|no: NoConversation| Refusal::invalid("invalid_conversation", no.to_string()))?,
    };
    let kit = chat.kit.clone();
    let look = kit.look(&caller.account, move |own| {
        chat.is_there(own, &conversation)?;
        let mut state = json!(Underway::of(own)?.shown(&conversation));
        state["messages"] = json!(own.messages(Some(&conversation.to_string()), SHOWN)?);
        state["conversation"] = json!(conversation);
        state["run"] = Value::Null;
        Ok(Json(state))
    });
    look.await
}

#[derive(Deserialize)]
struct Written {
    text: String,
    #[serde(default)]
    conversation: Conversation,
    key: Option<Key>,
}

/// What a page names a message, so that it can send it again when it did not hear what came of it.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Key(String);

impl TryFrom<String> for Key {
    type Error = &'static str;

    fn try_from(key: String) -> Result<Self, &'static str> {
        let is_key = (8..=64).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        if is_key { Ok(Self(key)) } else { Err(r#"key is 8 to 64 letters, digits, "-" and "_""#) }
    }
}

async fn send(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    let Written { text, conversation, key } = sent.json(512 * 1024).await?;
    let text = trim(&text).to_owned();
    if text.is_empty() {
        return Err(Refusal::invalid("empty_message", "write something first"));
    }
    if code_points(&text) > TEXT {
        return Err(Refusal::invalid("message_too_long", "a message may have at most 8,000 characters"));
    }
    let key = key.map(|Key(key)| key);
    let sent_by = caller.person().filter(|person| **person != caller.account).map(|person| person.to_string());
    let kit = chat.kit.clone();
    let person = person_of(&caller);
    let asks = caller.clone();
    let change = kit.change_if(
        &caller.account,
        move |everyone| {
            asks.still(everyone)?;
            has_builder(everyone, &person)
        },
        move |own, has_builder| {
            // Sent again, as the page did not hear what came of it.
            if let Some(taken) = key.as_deref().map(|key| own.taken(key)).transpose()?.flatten() {
                return taken_before(&taken);
            }
            may_write(&conversation, has_builder)?;
            chat.post(own, Post { conversation, text, key, sent_by })
        },
    );
    let answer = change.await?;
    // What the hub answered itself has no run.
    Ok((if answer["run"].is_null() { StatusCode::OK } else { StatusCode::ACCEPTED }, Json(answer)))
}

/// What came of a message that was taken before, as whoever sent it first got it.
pub(crate) fn taken_before(Taken { message, answer, run }: &Taken) -> Answer<Value> {
    let read = message.read::<Value>()?;
    let run = match (run, &read["run"]) {
        (Some(run), _) => json!(shown(run)?),
        (None, Value::Null) => return Ok(json!({ "message": message, "notice": answer.as_ref().unwrap_or(message), "run": null })),
        // It went with the oldest of the conversation.
        (None, id) => json!({
            "id": id, "conversation": read["conversation"], "origin": "chat", "status": "done", "agent": "claude",
            "startedAt": null, "endedAt": null, "error": null,
        }),
    };
    Ok(json!({ "message": message, "run": run }))
}

#[derive(Default, Deserialize)]
struct Anew {
    #[serde(default)]
    conversation: Conversation,
}

async fn anew(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let Anew { conversation } = sent.json_if_any(1024).await?;
    let kit = chat.kit.clone();
    let (person, asks) = (person_of(&caller), caller.clone());
    let change = kit.change_if(
        &caller.account,
        move |everyone| {
            asks.still(everyone)?;
            may_write(&conversation, has_builder(everyone, &person)?)?;
            Ok(conversation)
        },
        move |own, conversation| Ok(Json(json!({ "message": chat.start_anew(own, conversation)? }))),
    );
    change.await
}

async fn cancel(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>) -> Answer<Json<Value>> {
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| match chat.stop(own, &run)? {
        Some(run) => Ok(Json(json!({ "run": run, "stopping": false }))),
        None if own.run(&run)?.is_some() => Err(Refusal::conflict("run_ended", "this run is already over")),
        None => Err(Refusal::missing("unknown_run", "there is no such run")),
    });
    change.await
}

/// The person who asks, whose own a page account's is not.
fn person_of(caller: &Caller) -> String {
    caller.person().unwrap_or(&caller.account).to_string()
}

/// An administrator may have switched the builder off for the person.
fn has_builder(everyone: &Everyone<'_>, person: &str) -> Answer<bool> {
    Ok(everyone.choices(person)?.is_some_and(|choices| choices.builder))
}

fn may_write(conversation: &Conversation, has_builder: bool) -> Answer<()> {
    if *conversation == Conversation::Builder && !has_builder {
        let off = "the builder is switched off for this account by an administrator of this server; write to the assistant instead";
        return Err(Refusal::forbidden("builder_off", off));
    }
    Ok(())
}
