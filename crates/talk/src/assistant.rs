//! What the person's assistant on their board may read of the conversations, when its person asks it to: it finds those that
//! have some words, and reads one. It changes nothing in them, and the model of the chat knows nothing of it.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::routing::get;
use serde::{Deserialize, Serialize};
use tilee_kit::{Account, Answer, By, Caller, Refusal, Routes, Time, Who};
use tilee_rules::text;

use crate::store::{self, Line, Listed, Role};
use crate::{Talks, named};

/// How many conversations it is told of at once.
const FOUND: usize = 30;
/// How many places of one, and how much of the text around each.
const PLACES: usize = 3;
const AROUND: usize = 160;
/// How much it looks for.
const WORDS: usize = 200;

/// Whether a run is one of the assistant in the chat of the board.
pub(crate) type IsOfBoard = Box<dyn Fn(&Account<'_>, &str) -> Answer<bool> + Send + Sync>;

pub(crate) fn routes(talks: &Talks) -> Routes {
    Routes::new().at("/api/workspace/talks", Who::WORKSPACE, get(find).with_state(talks.clone())).at(
        "/api/workspace/talks/{talk}",
        Who::WORKSPACE,
        get(read).with_state(talks.clone()),
    )
}

#[derive(Deserialize)]
struct Asked {
    #[serde(default)]
    words: String,
}

#[derive(Serialize)]
struct Found {
    #[serde(flatten)]
    talk: Listed,
    places: Vec<Place>,
}

/// Something that was said, around the words that were looked for.
#[derive(Serialize)]
struct Place {
    role: Role,
    at: Time,
    text: String,
}

#[derive(Serialize)]
struct All {
    talks: Vec<Found>,
    /// There are others, longer ago.
    more: bool,
}

/// The conversations that have all of the words, in their titles or in what was said, and all of them without any.
async fn find(State(on): State<Talks>, caller: Caller, Query(Asked { words }): Query<Asked>) -> Answer<Json<All>> {
    let words: Vec<String> = text::line(&words, WORDS).to_lowercase().split(' ').filter(|word| !word.is_empty()).map(str::to_owned).collect();
    on.shows(&caller, move |own| {
        let mut found = Vec::new();
        for talk in store::talks(own)? {
            let lines = if words.is_empty() { Vec::new() } else { store::lines(own, &talk.id)? };
            if let Some(places) = places(&talk.title, &lines, &words) {
                found.push(Found { talk, places });
            }
            if found.len() > FOUND {
                break;
            }
        }
        let more = found.len() > FOUND;
        found.truncate(FOUND);
        Ok(Json(All { talks: found, more }))
    })
    .await
}

#[derive(Serialize)]
struct Whole {
    title: String,
    lines: Vec<Line>,
}

async fn read(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>) -> Answer<Json<Whole>> {
    let talk = named(talk)?;
    on.shows(&caller, move |own| Ok(Json(Whole { lines: store::lines(own, &talk)?, title: store::title(own, &talk)?.unwrap_or_default() }))).await
}

impl Talks {
    /// Says once which runs are of the assistant in the chat of the board. No other may read a conversation.
    pub fn asks_which_runs(&self, how: impl Fn(&Account<'_>, &str) -> Answer<bool> + Send + Sync + 'static) {
        _ = self.0.is_of_board.set(Box::new(how));
    }

    async fn shows<T: Send + 'static>(&self, caller: &Caller, what: impl FnOnce(&Account<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let refused =
            || Refusal::forbidden("board_chat_only", "only the assistant in the chat of the board reads what its person talked about in the plain chat, when they ask it to");
        let By::Run(run) = &caller.by else { return Err(refused()) };
        let (this, run) = (self.clone(), Arc::clone(&run.id));
        let look = self.0.kit.look(&caller.account, move |own| {
            let is_of_board = this.0.is_of_board.get().is_some_and(|is| is(own, &run).unwrap_or(false));
            if is_of_board { what(own) } else { Err(refused()) }
        });
        look.await
    }
}

/// Where the words are, if all of them are anywhere: the newest places first, or none where the title has them all.
fn places(title: &str, lines: &[Line], words: &[String]) -> Option<Vec<Place>> {
    let mut missing: Vec<&String> = words.iter().filter(|word| !title.to_lowercase().contains(&***word)).collect();
    let mut places = Vec::new();
    for Line { role, at, text, .. } in lines.iter().rev() {
        let small = text.to_lowercase();
        let Some(first) = words.iter().filter_map(|word| small.find(&**word)).min() else { continue };
        missing.retain(|word| !small.contains(&***word));
        if places.len() < PLACES {
            // As many characters are before the word in both, but for a few letters that are not as many when small.
            let before = small[..first].chars().count().saturating_sub(AROUND / 4);
            let rest: String = text.chars().skip(before).take(AROUND * 2).collect();
            places.push(Place { role: *role, at: *at, text: format!("{}{}", if before > 0 { "…" } else { "" }, text::line(&rest, AROUND)) });
        }
    }
    missing.is_empty().then_some(places)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_conversation_is_found_by_all_words_wherever_they_are() {
        let line = |role, text: &str| Line { id: "x".into(), role, text: text.into(), at: Time(0), ended: None };
        let lines = [line(Role::Person, "Which PAINT fits an old door?"), line(Role::Answer, &format!("{} Chalk paint, in Äpfelgrün.", "Well. ".repeat(40)))];
        let found = |words: &str| {
            let words: Vec<_> = words.split_whitespace().map(str::to_owned).collect();
            places("The kitchen", &lines, &words).map(|places| places.into_iter().map(|place| place.text).collect::<Vec<_>>())
        };
        let both = found("paint").unwrap();
        assert!(both[0].starts_with('…') && both[0].ends_with("Chalk paint, in Äpfelgrün."), "{both:?}");
        assert_eq!(both[1], "Which PAINT fits an old door?");
        assert_eq!(found("äpfelgrün door kitchen").unwrap().len(), 2);
        assert_eq!((found("kitchen"), found("door bicycle"), found("")), (Some(Vec::new()), None, Some(Vec::new())));
    }
}
