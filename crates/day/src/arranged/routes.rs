//! How a run reads the board and sends an order for it, and how its person takes that back.

use std::collections::BTreeSet;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::delete;
use tilee_kit::{Account, Answer, By, Caller, Refusal, Routes, Run, RunKind, Sent, Who};

use super::summary::{Entry, entries};
use super::{A_DAY, Arranged, Shown};
use crate::Day;
use crate::routines::Routines;

const LARGE: usize = 32 * 1024;
/// As many entries as a board has at most.
const ENTRIES: usize = 200;

pub(crate) fn of(day: &Day) -> Routes {
    if day.0.kit.settings.is_local() {
        return Routes::new();
    }
    let on = || day.clone();
    Routes::new().at("/api/workspace/arrange", Who::WORKSPACE, get(read).with_state(on())).at("/api/workspace/runs/{run}/arrange", Who::WORKSPACE, put(send).with_state(on())).at(
        "/api/arranged",
        Who::PERSON,
        delete(take_back).with_state(on()),
    )
}

/// The run that asks, which is one of the assistant's.
fn assistants<'a>(caller: &'a Caller, what: &str) -> Answer<&'a Run> {
    match &caller.by {
        By::Run(Run { kind: RunKind::Builder, .. }) => Err(Refusal::forbidden("not_for_builder", format!("{what} is the assistant's; a builder's run does not arrange the board"))),
        By::Run(run) => Ok(run),
        _ => Err(Refusal::forbidden("run_token_required", format!("{what} is for a run of the assistant, with its run token"))),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    today: Date,
    timezone: String,
    entries: Vec<Entry>,
    /// The order that stands already.
    arranged: Option<Shown>,
    writes_left: usize,
}

async fn read(State(day): State<Day>, caller: Caller) -> Answer<Json<Summary>> {
    assistants(&caller, "the summary of the board")?;
    let (entries, viewer) = entries(&day, &caller.account).await?;
    let today = viewer.today(day.0.kit.clock.now());
    let arranged = day.0.kit.look(&caller.account, move |own| Ok(Arranged::of(&own.today()?, today))).await?;
    let writes_left = arranged.left();
    Ok(Json(Summary { today, timezone: viewer.zone.name().to_owned(), entries, arranged: arranged.shown(), writes_left }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sends {
    order: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    arranged: Option<Shown>,
    /// Those that wait for the person, and stand elsewhere because of that than the run had them.
    moved_first: Vec<String>,
    writes_left: usize,
}

async fn send(State(day): State<Day>, caller: Caller, Path(path): Path<String>, sent: Sent) -> Answer<Json<Kept>> {
    let run = assistants(&caller, "bin/board arrange --order")?;
    if *path != *run.id {
        return Err(Refusal::missing("unknown_run", "there is no such run"));
    }
    let not_arranging = || {
        let message = "only a run of the routine the user chose to arrange the board sends an order, while that routine is switched on and allowed; nothing was changed";
        Refusal::forbidden("not_arranging", message)
    };
    let RunKind::Routine(routine) = run.kind.clone() else { return Err(not_arranging()) };
    let arranges = move |own: &Account<'_>| Routines::arranges(own, &routine)?.ok_or_else(not_arranging);
    day.0.kit.look(&caller.account, arranges.clone()).await?;

    let Sends { order: sent } = sent.json(LARGE).await?;
    if sent.len() > ENTRIES {
        return Err(Refusal::invalid("invalid_body", format!("order names at most {ENTRIES} entries")));
    }
    let (entries, viewer) = entries(&day, &caller.account).await?;
    let Sorted { order, moved_first } = Sorted::of(&entries, sent)?;
    let (today, run, live) = (viewer.today(day.0.kit.clock.now()), run.id.to_string(), day.0.kit.live.clone());
    let keep = day.0.kit.change_as(&caller, move |own| {
        let routine = arranges(own)?;
        let mut arranged = Arranged::of(&own.today()?, today);
        if arranged.left() == 0 {
            let message = format!("the board was arranged {A_DAY} times today already, as often as a day allows; today's order stands");
            return Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "arrange_limit", message));
        }
        arranged.sets(own, order, run, routine)?;
        let page = Topic::Account(own.id().into());
        own.after(move || live.tell(&page, &Event::changed("board")));
        Ok(Kept { arranged: arranged.shown(), moved_first, writes_left: arranged.left() })
    });
    Ok(Json(keep.await?))
}

/// The keys of all entries of a board, as they are to stand.
struct Sorted {
    order: Vec<String>,
    moved_first: Vec<String>,
}

impl Sorted {
    /// What a run sent, then what it left out as its person has it; and before all of that what waits for the person,
    /// whatever the run would have.
    fn of(entries: &[Entry], sent: Vec<String>) -> Answer<Self> {
        let mut named = BTreeSet::new();
        for key in &sent {
            if !entries.iter().any(|entry| entry.key == *key) {
                let message = format!("\"{key:.120}\" is no entry of the board (bin/board arrange lists their keys); nothing was changed");
                return Err(Refusal::invalid("unknown_entry", message));
            }
            if !named.insert(key.as_str()) {
                return Err(Refusal::invalid("doubled_entry", format!("\"{key}\" is named twice; name each entry once; nothing was changed")));
            }
        }
        let left_out = entries.iter().map(|entry| &entry.key).filter(|key| !named.contains(key.as_str())).cloned();
        let asked: Vec<_> = sent.iter().cloned().chain(left_out).collect();
        let waits = |key: &String| entries.iter().any(|entry| entry.waits && entry.key == *key);
        let (first, rest): (Vec<_>, Vec<_>) = asked.iter().cloned().partition(waits);
        let moved_first = first.iter().zip(&asked).filter(|(key, asked)| key != asked).map(|(key, _)| key.clone()).collect();
        Ok(Self { order: [first, rest].concat(), moved_first })
    }
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ArrangedDropped")]
struct Dropped {
    /// There was an order for today.
    dropped: bool,
}

async fn take_back(State(day): State<Day>, caller: Caller) -> Answer<Json<Dropped>> {
    let today = day.0.routines.today(&caller.account).await?;
    let live = day.0.kit.live.clone();
    let take = day.0.kit.change_as(&caller, move |own| {
        let dropped = Arranged::ends(own)? == Some(today);
        if dropped {
            let page = Topic::Account(own.id().into());
            own.after(move || live.tell(&page, &Event::changed("board")));
        }
        Ok(Json(Dropped { dropped }))
    });
    take.await
}
