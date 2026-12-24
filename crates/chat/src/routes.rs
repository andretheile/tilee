//! What a page asks of the chat.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::{Account, Answer, By, Caller, Everyone, Refusal, Routes, Sent, Token, Who, secrets};
use tilee_rules::agents::RunToken;
use tilee_rules::text::{code_points, is_control_or_bidi, trim};
use tilee_storage::{Json as Stored, State as Stands, Taken as TakenBefore};

use crate::conversation::{Conversation, NoConversation};
use crate::going::Its;
use crate::message::Suggestion;
use crate::run::{Status, Underway, shown};
use crate::{Chat, Post, Taken};

/// How long a message may be, as a person counts.
const TEXT: usize = 8000;
/// How many messages a page gets.
pub(crate) const SHOWN: i64 = 100;
/// How many next steps stand under an answer, and how long each may be.
const NEXT: usize = 3;
const NEXT_TEXT: usize = 80;
/// How long a suggestion for the builder may be.
const SUGGESTION: usize = 2000;

pub(crate) fn of(chat: &Chat) -> Routes {
    crate::agents::routes(chat)
        .and(crate::settings::routes(chat))
        .and(crate::tile_chats::routes(chat))
        .at("/api/chat", Who::PERSON, get(read).with_state(chat.clone()))
        .at("/api/chat/messages", Who::PERSON, post(send).with_state(chat.clone()))
        .at("/api/chat/new", Who::PERSON, post(anew).with_state(chat.clone()))
        .at("/api/chat/runs/{run}/cancel", Who::PERSON, post(cancel).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/events", Who::WORKSPACE, post(events).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/next", Who::WORKSPACE, post(next).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/suggestion", Who::WORKSPACE, post(suggestion).with_state(chat.clone()))
        .takes(RunToken::PREFIX, {
            let chat = chat.clone();
            move |token| signed_in(chat.clone(), token)
        })
}

/// Whoever comes with the token of a run that goes acts for that.
async fn signed_in(chat: Chat, Token { secret, .. }: Token) -> Answer<Caller> {
    chat.take_up().await?;
    let over = || Refusal::unknown("invalid_token", "the run token is not valid: its run has ended");
    let token = secrets::hash(&secret);
    let Its { account, run: id, kind } = chat.going.with_token(&token).ok_or_else(over)?;
    let (going, of) = (Arc::clone(&chat.going), Arc::clone(&account));
    let caller = Caller::new(account, By::Run(tilee_kit::Run { id, kind }), move |everyone| {
        // Nothing acts for an account that is suspended.
        Ok(going.with_token(&token).is_some() && everyone.state(&of)? == Stands::Served)
    });
    let asks = caller.clone();
    chat.kit.look_at_all(move |everyone| asks.still(everyone)).await?;
    Ok(caller)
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
        let underway = Underway::of(own)?;
        let mut state = json!(underway.shown(&conversation));
        state["messages"] = json!(own.messages(Some(&conversation.to_string()), SHOWN)?);
        state["conversation"] = json!(conversation);
        state["run"] = underway.going_in(&conversation).map_or(Value::Null, |run| {
            let mut shown = json!(chat.going.so_far(&run.id));
            json!(run).as_object_mut().into_iter().zip(shown.as_object_mut()).for_each(|(run, so_far)| so_far.append(run));
            shown
        });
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
    let (asks, posts) = (caller.clone(), chat.clone());
    let change = kit.change_if(
        &caller.account,
        move |everyone| {
            asks.still(everyone)?;
            has_builder(everyone, &person)
        },
        move |own, has_builder| {
            // Sent again, as the page did not hear what came of it.
            if let Some(taken) = key.as_deref().map(|key| own.taken(key)).transpose()?.flatten() {
                return taken_before(&taken).map(Taken::Answered);
            }
            may_write(&conversation, has_builder)?;
            posts.post(own, Post { conversation, text, key, sent_by })
        },
    );
    let answer = match change.await? {
        Taken::Answered(answer) => answer,
        Taken::Now { message, run } => json!({ "message": message, "run": chat.comes(&caller.account, run).await? }),
    };
    // What the hub answered itself has no run.
    Ok((if answer["run"].is_null() { StatusCode::OK } else { StatusCode::ACCEPTED }, Json(answer)))
}

/// What came of a message that was taken before, as whoever sent it first got it.
pub(crate) fn taken_before(TakenBefore { message, answer, run }: &TakenBefore) -> Answer<Value> {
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

async fn cancel(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>) -> Answer<(StatusCode, Json<Value>)> {
    chat.take_up().await?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| match chat.stop(own, &run)? {
        Some(run) => {
            let is_stopping = run.status == Status::Running;
            Ok((if is_stopping { StatusCode::ACCEPTED } else { StatusCode::OK }, Json(json!({ "run": run, "stopping": is_stopping }))))
        }
        None => Err(gone(own, &run)?),
    });
    change.await
}

/// Why something cannot be done with a run that does not go.
pub(crate) fn gone(own: &Account<'_>, run: &str) -> Answer<Refusal> {
    Ok(match own.run(run)? {
        Some(_) => Refusal::conflict("run_ended", "this run is already over"),
        None => Refusal::missing("unknown_run", "there is no such run"),
    })
}

async fn events(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    chat.take_up().await?;
    let said = sent.bytes(2 * 1024 * 1024).await?;
    let kit = chat.kit.clone();
    kit.change_as(&caller, move |own| chat.hear(own, &run, &said)).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Next {
    texts: Vec<String>,
}

/// What a run thinks that its person would say next.
async fn next(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    is_its_own(&caller, &run, "suggestions come from a run, with its run token")?;
    let Next { texts } = sent.json(4 * 1024).await?;
    if !(1..=NEXT).contains(&texts.len()) {
        return Err(Refusal::invalid("invalid_body", format!("texts: 1 to {NEXT} suggestions")));
    }
    let no = |why: String| Err(Refusal::invalid("invalid_suggestion", why));
    for (at, text) in texts.iter().enumerate() {
        if trim(text) != text || text.is_empty() {
            return no("a suggestion is one line of text, without spaces around it".into());
        }
        if code_points(text) > NEXT_TEXT {
            return no(format!("a suggestion has at most {NEXT_TEXT} characters"));
        }
        if text.contains(is_control_or_bidi) {
            return no("a suggestion may not hold a line break, a control character or one that changes the direction of text".into());
        }
        if texts[..at].contains(text) {
            return no("each suggestion once".into());
        }
    }
    let change = chat.kit.change_as(&caller, move |own| {
        let Some((mut kept, message)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
        // Nobody could press them there.
        if let Some(channel) = message.and_then(|message| message.channel) {
            return Ok(json!({ "shown": false, "reason": "channel", "channel": channel }));
        }
        kept.under.next = texts;
        own.keep_run(Some(&Stored::of(&kept)?), &[])?;
        Ok(json!({ "shown": true }))
    });
    change.await.map(Json)
}

/// What the assistant would hand to the builder. It stands under its answer, for the person to do it.
async fn suggestion(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    is_its_own(&caller, &run, "a build suggestion comes from an assistant run, with its run token")?;
    let of = run.clone();
    let person = chat.kit.look(&caller.account, move |own| Ok(Underway::of(own)?.take_going(&of).map(|(kept, _)| kept.person(own.id()))));
    if let Some(person) = person.await?
        && !chat.kit.look_at_all(move |everyone| has_builder(everyone, &person)).await?
    {
        return Err(Refusal::forbidden("builder_off", "this person has no builder: say what you would change instead, and never offer a hand-over"));
    }
    let Suggestion { request } = sent.json(16 * 1024).await?;
    let request = trim(&request).to_owned();
    if request.is_empty() || code_points(&request) > SUGGESTION {
        return Err(Refusal::invalid("invalid_body", format!("request: 1 to {SUGGESTION} characters")));
    }
    let change = chat.kit.change_as(&caller, move |own| {
        let Some((mut kept, _)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
        kept.under.suggestion = Some(Suggestion { request });
        own.keep_run(Some(&Stored::of(&kept)?), &[])?;
        Ok(Json(json!({ "ok": true })))
    });
    change.await
}

/// A run says something of itself alone, and nobody else does.
fn is_its_own(caller: &Caller, run: &str, needed: &'static str) -> Answer<()> {
    match &caller.by {
        By::Run(tilee_kit::Run { id, .. }) if **id == *run => Ok(()),
        By::Run(_) => Err(Refusal::missing("unknown_run", "there is no such run")),
        _ => Err(Refusal::forbidden("run_token_required", needed)),
    }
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
