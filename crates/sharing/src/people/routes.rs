//! `/api/people`: what a tile that knows its people is given for one of them, and what that person says. Each acts for
//! whoever is signed in; nothing in a request names somebody else.
//!
//! That a mark is a person's own press in that very tile is for the page to see to. The hub knows only who is signed in.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::limits::Rate;
use tilee_kit::typed::{Body, get, post, put};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Routes, Who};
use tilee_rules::json::stringify;
use tilee_rules::text::code_points;
use tilee_storage::Named;

use super::kept::{Kept, Mark, Marks, OwnMark, Said, said_by};
use super::{People, Reply, Shown};
use crate::Sharing;
use crate::tells::Tells;
use tilee_boards::Board;

const BODY: usize = 4 * 1024;
/// The most bytes that a mark's value has as JSON.
const VALUE: usize = 1024;
const KEY: usize = 120;
/// How many keys one request clears at most.
const CLEARED: usize = 500;
/// How often a person sets or clears marks within a minute.
const MARKS: usize = 60;

/// Who set or cleared marks lately.
pub(crate) struct Marking(Rate<String>);

impl Default for Marking {
    fn default() -> Self {
        Self(Rate::new(MARKS, Duration::from_secs(60)).room_for(100_000))
    }
}

impl Marking {
    fn take(&self, person: &str, everyone: &Everyone<'_>) -> Answer<()> {
        self.0.take(person.to_owned(), everyone.now()).map_err(|wait| {
            let refusal = Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_marks", format!("a person sets at most {MARKS} marks a minute; try again in a moment"));
            refusal.retry_after(wait)
        })
    }
}

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new()
        .at("/api/people/{owner}/{tile}", Who::PERSON, get(people).with_state(this()))
        .at("/api/people/{owner}/{tile}/answer", Who::PERSON, put(reply).with_state(this()))
        .at("/api/people/{owner}/{tile}/marks", Who::PERSON, put(mark).with_state(this()))
        .at("/api/people/{owner}/{tile}/marks/clear", Who::PERSON, post(clear).with_state(this()))
        .at("/api/me/people", Who::PERSON, get(mine).with_state(this()))
}

/// The same for every reason, so that nobody learns who has which tile.
fn not_found() -> Refusal {
    Refusal::missing("not_found", "this tile does not know its people, or you are not one of them")
}

/// The key that a tile chose for what is marked, such as the id of a to-do.
#[derive(Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
struct Key(String);

impl TryFrom<String> for Key {
    type Error = String;

    fn try_from(key: String) -> Result<Self, String> {
        if key.is_empty() || code_points(&key) > KEY {
            Err(format!("a key has 1 to {KEY} characters"))
        } else if key.contains(|c: char| c.is_ascii_control()) {
            Err("a key may not contain control characters".to_owned())
        } else {
            Ok(Self(key))
        }
    }
}

/// What a tile is given for one of its people.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PeopleState")]
struct Given {
    people: Vec<Shown>,
    /// The person themself, if they said yes. Whether they said no or nothing yet is not told.
    me: Option<String>,
    marks: Marks,
}

async fn people(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>) -> Answer<Json<Given>> {
    let owner = this.account_called(&owner).await?.ok_or_else(not_found)?;
    let board = this.published(&owner).await?;
    let given = this.kit.clone().look_at_all(move |everyone| {
        let people = People::known(everyone, &owner, &board, &tile)?.filter(|people| people.has(&caller.account)).ok_or_else(not_found)?;
        let shown = people.shown()?;
        let marks = people.kept.marks(&shown, None)?;
        let me = shown.iter().find(|(account, _)| **account == *caller.account).map(|(_, me)| me.id.clone());
        Ok(Given { people: shown.into_iter().map(|(_, person)| person).collect(), me, marks })
    });
    Ok(Json(given.await?))
}

/// Whether the tile may show who they are.
#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "SaysToTile")]
struct Says {
    answer: Reply,
}

/// The person's answer, which they may change also while the tile does not know its people for a time, when there are more
/// of them than it may know.
async fn reply(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>, sent: Body<Says>) -> Answer<Json<Says>> {
    let Says { answer } = sent.json(BODY).await?;
    let owner = this.account_called(&owner).await?.ok_or_else(not_found)?;
    let (account, person) = (owner.clone(), caller.account.to_string());
    let said = this.change(&caller, &owner, move |everyone, board, tells| {
        let people = People::of(everyone, &account, &tile)?;
        if people.kept.switched()?.is_none() || !people.has(&person) {
            return Err(not_found());
        }
        let shown = || People::known(everyone, &account, board, &tile)?.map(|people| people.shown()).transpose();
        let before = shown()?;
        people.kept.say(&person, answer, tells)?;
        // The others hear of it only when there is somebody else to see: a no is never told from no answer by when
        // something happened.
        let hear = if shown()? == before { vec![person] } else { people.accounts.clone() };
        people.tell(tells, hear);
        Ok(())
    });
    said.await?;
    Ok(Json(Says { answer }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "SetsMark")]
struct Sets {
    key: Key,
    #[serde(default = "is_set")]
    value: Value,
}

fn is_set() -> Value {
    Value::Bool(true)
}

/// The marks under a key as they are now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "MarksOfKey")]
struct OfKey {
    marks: Vec<Mark>,
}

async fn mark(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>, sent: Body<Sets>) -> Answer<Json<OfKey>> {
    let Sets { key: Key(key), value } = sent.refused_as("invalid_mark").json(BODY).await?;
    let value = stringify(&value);
    let marked = this.mark_there(&caller, &owner, move |this, everyone, person, account, board, tells| {
        let people = People::known(everyone, account, board, &tile)?.filter(|people| people.has(person)).ok_or_else(not_found)?;
        if people.kept.reply(person)? != Some(Reply::Yes) {
            let why = "a mark is a person’s own, by name: this tile does not show your name, so you have no marks here; you can change that in your settings";
            return Err(Refusal::forbidden("unnamed", why));
        }
        if value.len() > VALUE {
            return Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "mark_too_large", format!("a mark holds at most {VALUE} bytes of JSON")));
        }
        this.marking.take(person, everyone)?;
        people.kept.mark(person, &key, &value)?;
        let marks = people.kept.marks(&people.shown()?, Some(&key))?;
        people.tell_marks(tells, &key, &marks);
        Ok(OfKey { marks: marks.into_under(&key) })
    });
    Ok(Json(marked.await?))
}

/// The marks to clear: under one key, or under several as one change. One's own, or everybody's, which is for the owner.
#[derive(Deserialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "ClearsMarks")]
enum Clears {
    One(ClearsOne),
    Many(ClearsMany),
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct ClearsOne {
    key: Key,
    #[serde(default)]
    all: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct ClearsMany {
    keys: Vec<Key>,
    #[serde(default)]
    all: bool,
}

/// What is left: under the one key, or under each of several.
#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "MarksLeft")]
enum Left {
    One(OfKey),
    Many { keys: BTreeMap<String, Vec<Mark>> },
}

async fn clear(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>, sent: Body<Clears>) -> Answer<Json<Left>> {
    let (keys, all, is_one) = match sent.refused_as("invalid_mark").json(BODY).await? {
        Clears::One(ClearsOne { key, all }) => (vec![key], all, true),
        Clears::Many(ClearsMany { keys, all }) => (keys, all, false),
    };
    if keys.is_empty() || keys.len() > CLEARED {
        return Err(Refusal::invalid("invalid_mark", format!("name 1 to {CLEARED} keys")));
    }
    let keys: Vec<String> = keys.into_iter().map(|Key(key)| key).collect();
    let cleared = this.mark_there(&caller, &owner, move |this, everyone, person, account, board, tells| {
        let people = People::of(everyone, account, &tile)?;
        if people.kept.switched()?.is_none() || !people.has(person) {
            return Err(not_found());
        }
        let known = People::known(everyone, account, board, &tile)?;
        if all && known.is_none() {
            return Err(not_found());
        }
        if all && person != account {
            return Err(Refusal::forbidden("not_owner", "only the tile’s owner clears everyone’s marks of a key"));
        }
        this.marking.take(person, everyone)?;
        let cleared = people.kept.clear(&keys, (!all).then_some(person))?;
        // While the tile does not know its people it shows no marks, though one's own can be cleared.
        let shown = known.as_ref().map(People::shown).transpose()?.unwrap_or_default();
        let under = |key: &str| people.kept.marks(&shown, Some(key));
        if let [key] = &keys[..]
            && is_one
        {
            let marks = under(key)?;
            if cleared && let Some(known) = &known {
                known.tell_marks(tells, key, &marks);
            }
            return Ok(Left::One(OfKey { marks: marks.into_under(key) }));
        }
        if cleared {
            people.tell(tells, people.accounts.clone());
        }
        let left = keys.iter().map(|key| Ok((key.clone(), under(key)?.into_under(key)))).collect::<Answer<_>>()?;
        Ok(Left::Many { keys: left })
    });
    Ok(Json(cleared.await?))
}

impl Sharing {
    /// Has `work` do something with the marks in a tile of somebody's. It is given the person and the tile's owner.
    async fn mark_there<T: Send + 'static>(
        self: &Arc<Self>,
        caller: &Caller,
        owner: &str,
        work: impl FnOnce(&Self, &Everyone<'_>, &str, &str, &Arc<Board>, &mut Tells) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let owner = self.account_called(owner).await?.ok_or_else(not_found)?;
        let (this, person, account) = (Arc::clone(self), caller.account.to_string(), owner.clone());
        self.write(caller, &owner, move |everyone, board, tells| work(&this, everyone, &person, &account, board, tells)).await
    }
}

/// What a person said to a tile, as their settings show it.
#[derive(Serialize, JsonSchema)]
struct MyAnswer {
    owner: Named,
    widget: String,
    title: String,
    answer: Reply,
    at: String,
    marks: Vec<OwnMark>,
}

#[derive(Serialize, JsonSchema)]
struct MyAnswers {
    answers: Vec<MyAnswer>,
}

async fn mine(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<MyAnswers>> {
    let person = Arc::clone(&caller.account);
    let said = this.kit.look_at_all(move |everyone| said_by(everyone, &person)).await?;
    let boards = this.all_published(said.iter().map(|said| said.owner.clone())).await?;
    let answers = this.kit.look_at_all(move |everyone| {
        let language = everyone.language(&caller.account)?;
        let mut answers = Vec::new();
        for Said { owner, tile, reply, at } in said {
            // What somebody shares who is not served is shown to nobody, what was said there neither.
            let Some(named) = served(everyone, &owner)? else { continue };
            let title = boards.get(&owner).and_then(|board| board.tiles.get(tile.as_str())).map(|found| found.manifest.title_in(language).to_owned());
            let marks = Kept { everyone, owner: &owner, tile: &tile }.marks_of(&caller.account)?;
            answers.push(MyAnswer { owner: named, title: title.unwrap_or_else(|| tile.clone()), widget: tile, answer: reply, at, marks });
        }
        Ok(answers)
    });
    Ok(Json(MyAnswers { answers: answers.await? }))
}

fn served(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Named>> {
    if everyone.state(account)? != tilee_storage::State::Served {
        return Ok(None);
    }
    Ok(everyone.account(account)?.map(|profile| Named { handle: profile.handle, name: profile.name }))
}
