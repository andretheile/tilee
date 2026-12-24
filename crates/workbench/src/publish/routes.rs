//! The routes of the person who lets sources in, of the sources, and of the workspace that takes what they publish.

use std::collections::HashSet;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use serde::Deserialize;
use serde_json::json;
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::names::TileName;
use tilee_rules::text;

use super::counts::LIMITS;
use super::source::{self, Kind, NewSource, Shown, Source};
use super::underway::{End, Why};
use super::{Publishing, Went, changes, invalid_token};

type This = State<Arc<Publishing>>;

/// The largest body of a person or a workspace.
const BODY: usize = 16 * 1024;

pub(crate) fn routes(this: &Arc<Publishing>) -> Routes {
    let state = || Arc::clone(this);
    let only_put = async |headers: HeaderMap| match token(&headers) {
        Some(_) => Refusal::forbidden("token_not_allowed", "a source publishes with PUT, and does nothing else"),
        None => Refusal::missing("not_found", "a source publishes with PUT"),
    };
    Routes::new()
        .at("/api/sources", Who::PERSON, get(all).post(make).with_state(state()))
        .at("/api/sources/{id}", Who::PERSON, delete(end).with_state(state()))
        .at("/api/publish/widgets/{name}", Who::SOURCE, put(tile).fallback(only_put).with_state(state()))
        .at("/api/publish/widgets/{name}/data", Who::SOURCE, put(data).fallback(only_put).with_state(state()))
        .at("/api/publish/sites/{name}", Who::SOURCE, put(site).fallback(only_put).with_state(state()))
        .at("/api/workspace/publish/{id}", Who::WORKSPACE, get(fetch).with_state(state()))
        .at("/api/workspace/publish/{id}/take", Who::WORKSPACE, post(take).with_state(state()))
        .at("/api/workspace/publish/{id}/done", Who::WORKSPACE, post(done).with_state(state()))
}

// --- its person ---------------------------------------------------------------------------------------------------------

async fn all(State(this): This, caller: Caller) -> Answer<impl IntoResponse> {
    let sources = this.kit.look_at_all(move |everyone| Shown::all(everyone, &caller.account)).await?;
    Ok(Json(json!({ "sources": sources, "limits": LIMITS })))
}

/// A source as its person describes it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wanted {
    name: TileName,
    #[serde(default)]
    widgets: Vec<TileName>,
    #[serde(default)]
    sites: Vec<TileName>,
    #[serde(default = "yes")]
    place: bool,
    ends: Option<String>,
}

fn yes() -> bool {
    true
}

impl Wanted {
    fn checked(self) -> Answer<NewSource> {
        let wrong = |message: String| Err(Refusal::invalid("invalid_body", message));
        let Self { name, widgets, sites, place, ends } = self;
        for (what, names, most) in [("widgets", &widgets, LIMITS.widgets_per_source), ("sites", &sites, LIMITS.sites_per_source)] {
            if names.len() > most {
                return wrong(format!("{what}: at most {most} {what}"));
            }
        }
        if widgets.is_empty() && sites.is_empty() {
            return wrong("a source publishes at least one widget or site: name them".to_owned());
        }
        if ends.as_deref().is_some_and(|ends| !is_like_a_day(ends)) {
            return wrong("ends: a day, YYYY-MM-DD, or null".to_owned());
        }
        let [tiles, sites] = [widgets, sites].map(|names| {
            let mut seen = HashSet::new();
            names.into_iter().filter(|name| seen.insert(name.clone())).collect()
        });
        Ok(NewSource { name, tiles, sites, places: place, ends })
    }
}

/// Whether it has the form of a day, which the calendar need not have.
fn is_like_a_day(text: &str) -> bool {
    text.len() == 10 && text.bytes().enumerate().all(|(at, byte)| if matches!(at, 4 | 7) { byte == b'-' } else { byte.is_ascii_digit() })
}

async fn make(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let new = sent.json::<Wanted>(BODY).await?.checked()?;
    let kit = Arc::clone(&this.kit);
    let makes = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let made = new.make(everyone, &caller.account, caller.person().map(|person| &**person))?;
        changes(&kit, everyone, caller.account);
        Ok(made)
    });
    let (source, token) = makes.await?;
    Ok((StatusCode::CREATED, Json(json!({ "source": source, "token": token }))))
}

/// Its token works no longer, and what it has on its way ends. What it published stays.
async fn end(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<impl IntoResponse> {
    let (kit, underway) = (Arc::clone(&this.kit), Arc::clone(&this.underway));
    let ends = this.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        if !source::end(everyone, &caller.account, &id)? {
            return Err(Refusal::missing("unknown_source", "there is no such source"));
        }
        everyone.after(move || underway.end(|source| *source.id == *id));
        changes(&kit, everyone, caller.account);
        Ok(())
    });
    ends.await?;
    Ok(Json(json!({ "ok": true })))
}

// --- a source -----------------------------------------------------------------------------------------------------------

/// The token that somebody sends, if they send one.
fn token(headers: &HeaderMap) -> Option<&str> {
    let mut words = headers.get(header::AUTHORIZATION)?.to_str().ok()?.split_ascii_whitespace();
    let token = words.next().filter(|scheme| scheme.eq_ignore_ascii_case("bearer")).and(words.next())?;
    words.next().is_none().then_some(token)
}

impl Publishing {
    /// The source that sends this, and the name under which it publishes. It learns nothing of a name that it was not given.
    async fn who(&self, headers: &HeaderMap, kind: Kind, name: &str) -> Answer<(Source, TileName)> {
        let token = token(headers).filter(|token| token.starts_with(source::TOKEN)).ok_or_else(invalid_token)?.to_owned();
        let source = self.kit.look_at_all(move |everyone| Source::with(everyone, &token)).await?.ok_or_else(invalid_token)?;
        let name = TileName::try_from(name.to_owned()).ok().filter(|name| source.may_publish(kind, name)).ok_or_else(|| {
            let message = format!("this source may not publish a {} of that name; the account's person names what it may publish in Settings, Publishing", kind.name());
            Refusal::forbidden("name_not_allowed", message)
        })?;
        Ok((source, name))
    }
}

async fn tile(this: This, name: Path<String>, headers: HeaderMap, sent: Sent) -> Answer<Response> {
    publish(this, Kind::Tile, name, &headers, sent).await
}

async fn site(this: This, name: Path<String>, headers: HeaderMap, sent: Sent) -> Answer<Response> {
    publish(this, Kind::Site, name, &headers, sent).await
}

async fn publish(State(this): This, kind: Kind, Path(name): Path<String>, headers: &HeaderMap, sent: Sent) -> Answer<Response> {
    let (source, name) = this.who(headers, kind, &name).await?;
    let later = |status| (StatusCode::ACCEPTED, json!({ kind.name(): name, "status": status }));
    let (status, said) = match this.publish(source, kind, name.clone(), sent).await? {
        Went::Taking => later("taking"),
        Went::Waking => later("waking"),
        Went::Taken { commit, data: None } => (StatusCode::OK, json!({ kind.name(): name, "commit": commit })),
        Went::Taken { commit, data } => (StatusCode::OK, json!({ kind.name(): name, "commit": commit, "data": data })),
    };
    Ok((status, Json(said)).into_response())
}

async fn data(State(this): This, Path(name): Path<String>, headers: HeaderMap, sent: Sent) -> Answer<impl IntoResponse> {
    let (source, name) = this.who(&headers, Kind::Tile, &name).await?;
    this.store(source, name, sent).await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- the workspace ------------------------------------------------------------------------------------------------------

impl Publishing {
    /// Ends what is on its way from a source that ended otherwise than by its route: its last day is over, or whoever made it
    /// no longer looks after the account.
    async fn ends_if_gone(&self, source: Source) -> Answer<()> {
        let of = source.clone();
        if !self.kit.look_at_all(move |everyone| of.holds(everyone)).await? {
            self.underway.end(|other| other.id == source.id);
        }
        Ok(())
    }
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_publish", "no publish with this id waits for this workspace")
}

async fn fetch(State(this): This, caller: Caller, Path(id): Path<String>, asked: HeaderMap) -> Answer<Response> {
    let sent = || this.underway.sent(&caller.account, &id).ok_or_else(unknown);
    let (.., source) = sent()?;
    this.ends_if_gone(source).await?;
    let (kind, file, _) = sent()?;
    let content = match kind {
        Kind::Tile => "application/json",
        Kind::Site => "application/octet-stream",
    };
    tilee_web::send(&asked, &file, HeaderMap::from_iter([(header::CONTENT_TYPE, HeaderValue::from_static(content))])).await
}

/// The workspace is about to commit it. From now on it is taken, whatever becomes of its source.
async fn take(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<impl IntoResponse> {
    if let Some((.., source)) = this.underway.sent(&caller.account, &id) {
        this.ends_if_gone(source).await?;
    }
    if !this.underway.take(&caller.account, &id) {
        let message = "this publish is not on its way any more: its source was ended, or its time ran out; commit nothing of it";
        return Err(Refusal::new(StatusCode::GONE, "ended", message));
    }
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Done {
    ok: bool,
    code: Option<Why>,
    commit: Option<String>,
    #[serde(default)]
    message: String,
}

impl Done {
    fn end(self) -> Answer<End> {
        let is_commit = |commit: &String| (40..=64).contains(&commit.len()) && commit.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        if self.commit.as_ref().is_some_and(|commit| !is_commit(commit)) {
            return Err(Refusal::invalid("invalid_body", "commit is the full sha of the commit made"));
        }
        if self.ok {
            return self.commit.map(Ok).ok_or_else(|| Refusal::invalid("invalid_body", "a publish taken names its commit"));
        }
        let message = text::spaced(&self.message, text::is_control_or_bidi);
        let message = match text::first(text::trim(&message), 300) {
            "" => "the workspace did not take it",
            message => message,
        };
        Ok(Err(self.code.unwrap_or(Why::Failed).because(message)))
    }
}

/// Answers when all that follows is done, so that a workspace that hears it finds everything as it is from now on.
async fn done(State(this): This, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    let end = sent.json::<Done>(BODY).await?.end()?;
    let is_done = this.underway.over(&caller.account, &id, end).ok_or_else(unknown)?;
    _ = is_done.await;
    Ok(Json(json!({ "ok": true })))
}
