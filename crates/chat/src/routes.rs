//! What a page asks of the chat.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse as _, Json};
use axum::routing;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{Value, json};
use tilee_boards::{Data, Made, Proposal, Proposer};
use tilee_kit::typed::{Body, Written, get, post};
use tilee_kit::{Account, Answer, By, Caller, Everyone, Refusal, Routes, Sent, Time, Token, Who, secrets};
use tilee_rules::agents::RunToken;
use tilee_rules::names::TileName;
use tilee_rules::passed_files::ATTACHED_PER_MESSAGE;
use tilee_rules::text::{code_points, trim};
use tilee_storage::State as Stands;

use crate::coming::{self, Brought, Received};
use crate::conversation::{Conversation, NoConversation};
use crate::files::Preview;
use crate::going::Its;
use crate::heard::Batch;
use crate::message::{REQUEST, Suggestion, UNDER, Voice, no_next_step};
use crate::run::{Run, Status, Underway};
use crate::{Chat, Standing, shown, store};

/// How long a message may be, as a person counts.
const TEXT: usize = 8000;
/// How many messages a page gets.
pub(crate) const SHOWN: i64 = 100;

pub(crate) fn of(chat: &Chat) -> Routes {
    crate::agents::routes(chat)
        .and(crate::settings::routes(chat))
        .and(crate::tile_chats::routes(chat))
        .and(crate::files::routes(chat))
        .and(crate::elsewhere::routes(chat))
        .and(crate::playbooks::routes(chat))
        .at("/api/chat", Who::PERSON, get(read).with_state(chat.clone()))
        .at("/api/chat/messages", Who::PERSON, post(send).with_state(chat.clone()))
        .at("/api/chat/new", Who::PERSON, post(anew).with_state(chat.clone()))
        .at("/api/chat/runs/{run}/cancel", Who::PERSON, post(cancel).with_state(chat.clone()))
        .at("/api/workspace/conversations", Who::WORKSPACE, routing::get(conversations).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/events", Who::WORKSPACE, routing::post(events).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/next", Who::WORKSPACE, routing::post(next).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/intake", Who::WORKSPACE, routing::post(intake).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/propose", Who::WORKSPACE, routing::post(propose).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/suggestion", Who::WORKSPACE, routing::post(suggestion).with_state(chat.clone()))
        .takes(RunToken::PREFIX, {
            let chat = chat.clone();
            move |Token { secret, .. }| acts(chat.clone(), secret, Chat::with_token)
        })
        .and(asks_the_model(chat))
}

/// Where the agents that work with a model of the server ask it. The key of a run to it is good for that model alone, as the
/// agent's own program has it.
fn asks_the_model(chat: &Chat) -> Routes {
    let Some(models) = &chat.models else { return Routes::new() };
    let chat = chat.clone();
    models.routes(move |key| {
        let chat = chat.clone();
        async move {
            let caller = acts(chat.clone(), key, |chat, hash| chat.going.with_model_key(hash)).await?;
            let model = if let By::Run(run) = &caller.by { chat.going.model_of(&run.id) } else { None };
            Ok((caller, model))
        }
    })
}

impl Chat {
    /// The run that goes with the token that has this hash, be it one of a check.
    fn with_token(&self, hash: &str) -> Option<Its> {
        self.going.with_token(hash).or_else(|| self.checks.with_token(hash))
    }

    /// Proposes `what`, which is asked for once it is known that the run goes.
    async fn proposes(&self, caller: &Caller, run: String, what: impl Future<Output = Answer<Proposal>>) -> Answer<(StatusCode, Json<Value>)> {
        let of = run.clone();
        let found = self.kit.look(&caller.account, move |own| Ok(Underway::of(own)?.take_going(&of))).await?;
        let (kept, message) = found.ok_or_else(|| Refusal::missing("unknown_run", "there is no such run"))?;
        self.boards.count(caller)?;
        let by = Proposer { run: run.into(), routine: kept.run.routine.map(|routine| routine.id.into()), conversation: kept.run.conversation.to_string() };
        let made = self.boards.propose(caller, by, what.await?).await?;
        let channel = message.and_then(|message| message.channel);
        Ok((StatusCode::CREATED, Json(json!({ "id": made.id, "changes": made.changes, "replaced": made.replaced, "channel": channel }))))
    }
}

/// Whoever comes with the token or the key of a run that goes acts for that. `with` finds the run by its hash.
async fn acts(chat: Chat, secret: String, with: fn(&Chat, &str) -> Option<Its>) -> Answer<Caller> {
    chat.take_up().await?;
    let over = || Refusal::unknown("invalid_token", "the run token is not valid: its run has ended");
    let hash = secrets::hash(&secret);
    let Its { account, run: id, kind } = with(&chat, &hash).ok_or_else(over)?;
    let (acts, of) = (chat.clone(), Arc::clone(&account));
    let caller = Caller::new(account, By::Run(tilee_kit::Run { id, kind }), move |everyone| {
        // Nothing acts for an account that is suspended.
        Ok(with(&acts, &hash).is_some() && everyone.state(&of)? == Stands::Served)
    });
    let asks = caller.clone();
    chat.kit.look_at_all(move |everyone| asks.still(everyone)).await?;
    Ok(caller)
}

/// The agent sessions that a run may still go on with, by the names under which the workspace was told of them. What an
/// agent has written down of any other is of no use to anybody.
async fn conversations(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let look = chat.kit.look(&caller.account, |own| {
        let kept = store::sessions(own)?.into_iter().map(|kept| kept.session);
        let conversations: BTreeSet<_> = kept.chain(Underway::of(own)?.all().map(|kept| kept.session)).collect();
        Ok(Json(json!({ "conversations": conversations })))
    });
    look.await
}

/// Which conversation to read; the one with the board's assistant when it says none.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "ChatWanted")]
struct Which {
    #[serde(default)]
    #[schemars(with = "Conversation")]
    conversation: String,
}

async fn read(State(chat): State<Chat>, caller: Caller, Query(Which { conversation }): Query<Which>) -> Answer<Written<shown::Opened>> {
    let conversation = match conversation.as_str() {
        "" => Conversation::default(),
        _ => conversation.try_into().map_err(|no: NoConversation| Refusal::invalid("invalid_conversation", no.to_string()))?,
    };
    let shows = chat.clone();
    let look = shows.kit.look(&caller.account, move |own| {
        chat.is_there(own, &conversation)?;
        let underway = Underway::of(own)?;
        let mut state = json!(underway.shown(&conversation));
        state["messages"] = json!(store::messages(own, Some(&conversation), SHOWN)?);
        state["conversation"] = json!(conversation);
        state["run"] = underway.going_in(&conversation).map_or(Value::Null, |run| {
            let mut shown = json!(chat.going.so_far(&run.id));
            json!(run).as_object_mut().into_iter().zip(shown.as_object_mut()).for_each(|(run, so_far)| so_far.append(run));
            shown
        });
        Ok(state)
    });
    let mut state = look.await?;
    if let Some(messages) = state["messages"].as_array_mut() {
        shows.says_what_stands(&caller.account, messages).await?;
        shows.add_files(&caller, messages).await?;
    }
    Ok(Written::kept(Json(state).into_response()))
}

/// What a person writes in a conversation.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "MessageWritten")]
struct Post {
    text: String,
    /// The ids of files that were uploaded for it.
    #[serde(default)]
    attachments: Vec<String>,
    /// What the page made of those that are pictures, by their ids.
    #[serde(default)]
    #[schemars(with = "HashMap<String, String>")]
    previews: HashMap<String, Value>,
    #[serde(default)]
    conversation: Conversation,
    key: Option<Key>,
    /// It was spoken, and not typed.
    voice: Option<Voice>,
}

/// What a page names a message, so that it can send it again when it did not hear what came of it.
#[derive(Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
struct Key(String);

impl TryFrom<String> for Key {
    type Error = &'static str;

    fn try_from(key: String) -> Result<Self, &'static str> {
        let is_key = (8..=64).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        if is_key { Ok(Self(key)) } else { Err(r#"key is 8 to 64 letters, digits, "-" and "_""#) }
    }
}

async fn send(State(chat): State<Chat>, caller: Caller, sent: Body<Post>) -> Answer<(StatusCode, Written<shown::Taken>)> {
    let Post { text, attachments, previews, conversation, key, voice } = sent.json(512 * 1024).await?;
    let text = trim(&text).to_owned();
    if text.is_empty() && attachments.is_empty() {
        return Err(Refusal::invalid("empty_message", "write something first"));
    }
    if code_points(&text) > TEXT {
        return Err(Refusal::invalid("message_too_long", "a message may have at most 8,000 characters"));
    }
    let files = brought(&chat, &caller.account, attachments, previews).await?;
    let key = key.map(|Key(key)| key);
    let sent_by = caller.person().filter(|person| **person != caller.account).map(|person| person.to_string());
    let post = coming::Post { conversation, text, files, key, sent_by, through: None, voice };
    let receives = || {
        let (asks, person, takes, post) = (caller.clone(), person_of(&caller), chat.clone(), post.clone());
        chat.kit.change_if(
            &caller.account,
            move |everyone| {
                asks.still(everyone)?;
                has_builder(everyone, &person)
            },
            move |own, has_builder| takes.receives(own, post, has_builder),
        )
    };
    let Received { message, by } = chat.once_awake(&caller.account, None, receives).await?;
    let answer = match by.stands().await? {
        Ok(run) => json!({ "message": message, "run": run }),
        Err(notice) => json!({ "message": message, "notice": notice, "run": null }),
    };
    // What the hub answered itself has no run.
    let status = if answer["run"].is_null() { StatusCode::OK } else { StatusCode::ACCEPTED };
    Ok((status, Written::kept(Json(answer).into_response())))
}

/// The files with these ids, each with its preview.
async fn brought(chat: &Chat, account: &str, ids: Vec<String>, mut previews: HashMap<String, Value>) -> Answer<Brought> {
    if ids.len() > ATTACHED_PER_MESSAGE {
        return Err(Refusal::invalid("too_many_attachments", format!("a message may carry at most {ATTACHED_PER_MESSAGE} files")));
    }
    if ids.iter().enumerate().any(|(at, id)| ids[..at].contains(id)) {
        return Err(Refusal::invalid("invalid_body", "a file is attached to a message once"));
    }
    let refused = if ids.is_empty() { None } else { chat.files.refusal(account).await? };
    let with_preview = |id: String| {
        let preview = previews.remove(&id).map(Preview::try_from).transpose()?;
        Ok((id, preview))
    };
    let files = ids.into_iter().map(with_preview).collect::<Answer<_>>()?;
    if !previews.is_empty() {
        return Err(Refusal::invalid("invalid_preview", "a preview is for a file of this message"));
    }
    Ok(Brought { files, refused })
}

/// Which conversation is to begin anew.
#[derive(Default, Deserialize, JsonSchema)]
#[schemars(rename = "ChatAnew")]
struct Anew {
    #[serde(default)]
    conversation: Conversation,
}

async fn anew(State(chat): State<Chat>, caller: Caller, sent: Body<Anew>) -> Answer<Written<shown::Anew>> {
    let Anew { conversation } = sent.json_if_any(1024).await?;
    let kit = chat.kit.clone();
    let (person, asks) = (person_of(&caller), caller.clone());
    let change = kit.change_if(
        &caller.account,
        move |everyone| {
            asks.still(everyone)?;
            has_builder(everyone, &person)
        },
        move |own, has_builder| {
            chat.may_write(own, &conversation, has_builder)?;
            Ok(Written::kept(Json(json!({ "message": chat.start_anew(own, conversation)? })).into_response()))
        },
    );
    change.await
}

/// How a run stands that somebody wants to end.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "RunStopped")]
struct Stopped {
    run: Run,
    /// The workspace is told, and the run ends once that says so.
    stopping: bool,
}

async fn cancel(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>) -> Answer<(StatusCode, Json<Stopped>)> {
    chat.take_up().await?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| match chat.stop(own, &run)? {
        Some(run) => {
            let stopping = run.status == Status::Running;
            Ok((if stopping { StatusCode::ACCEPTED } else { StatusCode::OK }, Json(Stopped { run, stopping })))
        }
        None => Err(gone(own, &run)?),
    });
    change.await
}

/// Why something cannot be done with a run that does not go.
pub(crate) fn gone(own: &Account<'_>, run: &str) -> Answer<Refusal> {
    Ok(match store::run(own, run)? {
        Some(_) => Refusal::conflict("run_ended", "this run is already over"),
        None => Refusal::missing("unknown_run", "there is no such run"),
    })
}

async fn events(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let _turn = chat.says.at(&format!("{} {run}", caller.account).into()).await;
    chat.take_up().await?;
    let mut said: Batch = sent.json(2 * 1024 * 1024).await?;
    let (kit, account, asks) = (chat.kit.clone(), Arc::clone(&caller.account), Arc::clone(&chat.asks));
    let hears = kit.change_if(
        &account,
        move |everyone| {
            caller.still(everyone)?;
            if let Some(end) = said.end() {
                end.leaves_offered(|tile| asks.offered.get().map_or(Ok(false), |is_offered| is_offered(everyone, &caller.account, tile)))?;
                end.finds_files(|text| asks.files.get().map_or(Ok(Vec::new()), |has| has.named(everyone, &caller.account, text)))?;
            }
            Ok(said)
        },
        move |own, said| chat.hear(own, &run, said),
    );
    hears.await?;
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
    if !(1..=UNDER).contains(&texts.len()) {
        return Err(Refusal::invalid("invalid_body", format!("texts: 1 to {UNDER} suggestions")));
    }
    for (at, text) in texts.iter().enumerate() {
        let twice = || texts[..at].contains(text).then(|| "each suggestion once".into());
        if let Some(why) = no_next_step(text).or_else(twice) {
            return Err(Refusal::invalid("invalid_suggestion", why));
        }
    }
    let of = chat.clone();
    let change = chat.kit.change_as(&caller, move |own| {
        let Some((mut kept, message)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
        // Nobody could press them there.
        if let Some(channel) = message.and_then(|message| message.channel) {
            return Ok(json!({ "shown": false, "reason": "channel", "channel": channel }));
        }
        kept.under.next = texts;
        store::keep_run(own, &kept)?;
        let mut answer = json!({ "shown": true });
        // What a routine says may go there as well, without them.
        let routine = kept.run.routine.map(|routine| of.standing(own, &routine.id)).transpose()?.flatten();
        if let Some(Standing { tells, .. }) = routine.filter(|routine| !routine.tells.is_empty()) {
            answer["also"] = json!(tells);
        }
        Ok(answer)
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
    if request.is_empty() || code_points(&request) > REQUEST {
        return Err(Refusal::invalid("invalid_body", format!("request: 1 to {REQUEST} characters")));
    }
    let change = chat.kit.change_as(&caller, move |own| {
        let Some((mut kept, _)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
        kept.under.suggestion = Some(Suggestion { request });
        store::keep_run(own, &kept)?;
        Ok(Json(json!({ "ok": true })))
    });
    change.await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposes {
    widget: String,
    /// The version of the tile's contents that the new ones were made from; `null` for a tile without any.
    #[serde(deserialize_with = "Option::deserialize")]
    base: Option<Time>,
    from: String,
    data: Box<RawValue>,
}

/// New contents for a tile, for the person to take over.
async fn propose(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    is_its_own(&caller, &run, "contents are proposed by the run of an assistant, with its run token")?;
    let what = async {
        let Proposes { widget, base, from, data } = sent.json(Data::MOST + 16 * 1024).await?;
        let tile = widget.as_str().try_into().map_err(|_| Refusal::invalid("invalid_widget_name", "widget is the name of a tile, or @owner/name"))?;
        Ok(Proposal { tile, base, from, data: Data::parse(data.get())?, read: None })
    };
    chat.proposes(&caller, run, what).await
}

#[derive(Deserialize)]
struct ReadFor {
    widget: String,
    from: String,
    #[serde(flatten)]
    made: Made,
}

/// The same, as a tile's own reader made them of a file for a run. The runner says so, and no agent can.
async fn intake(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    let what = async {
        let ReadFor { widget, from, made } = sent.json(Data::MOST + 32 * 1024).await?;
        let tile = TileName::try_from(widget.as_str()).map_err(|_| Refusal::invalid("invalid_widget_name", "a tile's own reader reads for the user's own tiles only"))?;
        made.proposal((&tile).into(), from)
    };
    chat.proposes(&caller, run, what).await
}

/// A run says something of itself alone, and nobody else does.
pub(crate) fn is_its_own(caller: &Caller, run: &str, needed: &'static str) -> Answer<()> {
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
