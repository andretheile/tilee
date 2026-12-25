//! Today as the page, a workspace, a run and an app ask for it.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{TileId, View};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{self, Body, Nothing, delete, post};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Sent, Time, Who};
use tilee_rules::board::TileRef;
use tilee_workbench::RefreshFailed;

use crate::lines::{Lines, Says, Shown};
use crate::placed::{Entry, Note, Placed, Wanted};
use crate::said::{Line, read_note};
use crate::who::Actor;
use crate::{Day, SAID_A_MINUTE, phone, tiles_on};

const SMALL: usize = 4 * 1024;
/// Three lines, each with how it is finished, or four entries.
const LARGE: usize = 16 * 1024;

pub(crate) fn routes(day: &Day) -> Routes {
    let on = || day.clone();
    let agents = Who::PERSON | Who::WORKSPACE | Who::READING_APP | Who::WRITING_APP;
    Routes::new()
        .at("/api/now", agents, get(today).put(set_entries).with_state(on()))
        .at("/api/now/{*tile}", agents, delete(remove_entry).with_state(on()))
        .at("/api/now-note", agents, put(set_note).with_state(on()))
        .at("/api/now-note", agents, delete(remove_note).with_state(on()))
        .at("/api/now-lines", Who::PERSON | Who::WORKSPACE, typed::put(page_says).with_state(on()))
        .at("/api/now-lines/dismiss", Who::PERSON | Who::WORKSPACE, post(hide).with_state(on()))
        .at("/api/now-lines/done", Who::PERSON | Who::WORKSPACE, post(finish).with_state(on()))
        .at("/api/now-lines/undo", Who::PERSON | Who::WORKSPACE, post(take_back).with_state(on()))
        .at("/api/now-lines/later", Who::PERSON | Who::WORKSPACE, post(put_off).with_state(on()))
        .at("/api/tile-lines/{tile}", Who::PERSON | Who::WORKSPACE | Who::CONNECTOR, put(script_says).with_state(on()))
}

/// Today for whoever does not have the board before them: what the person sees there, and what they hid.
#[derive(Serialize)]
struct Today {
    entries: Vec<Entry>,
    note: Option<Note>,
    lines: Vec<Shown>,
}

async fn today(State(day): State<Day>, caller: Caller) -> Answer<Json<Today>> {
    let (kit, person) = (&day.0.kit, &caller.account);
    let board = day.0.boards.board(person, View::Draft).await?;
    let viewer = day.viewer(person, tiles_on(&board)).await?;
    let mut lines = Vec::new();
    for line in day.lines(&viewer).await? {
        let owner = viewer.owner(&line.widget);
        lines.extend(line.for_reader(owner));
    }
    let now = kit.clock.now();
    let Placed { entries, note } = kit.look(person, move |own| Ok(Placed::of(&own.today()?, now))).await?;
    Ok(Json(Today { entries, note, lines }))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NowEntries")]
struct Entries {
    entries: Vec<Entry>,
}

async fn set_entries(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Sent) -> Answer<Json<Entries>> {
    let wanted = Wanted::read_all(&sent.json(LARGE).await?).map_err(|why| Refusal::invalid("invalid_body", why))?;
    for entry in wanted.iter().filter(|entry| entry.widget().is_own()) {
        day.0.boards.own(&caller.account, entry.widget()).await?;
    }
    let by = Actor::of(&caller, &headers, &day.0.kit);
    let on = day.clone();
    let set = day.0.kit.change_as(&caller, move |own| {
        let by = by.or_builder(&on.0.chat, own)?;
        on.tell(own);
        Placed::change(own, |placed| {
            placed.replace(wanted, by, own.now());
            placed.entries.clone()
        })
    });
    Ok(Json(Entries { entries: set.await? }))
}

async fn remove_entry(State(day): State<Day>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Entries>> {
    let tile = named(&tile)?;
    let on = day.clone();
    let remove = day.0.kit.change_as(&caller, move |own| {
        let (entries, is_removed) = Placed::change(own, |placed| {
            let before = placed.entries.len();
            placed.entries.retain(|entry| entry.widget != tile);
            (placed.entries.clone(), placed.entries.len() < before)
        })?;
        if !is_removed {
            return Err(Refusal::missing("not_in_now", format!("\"{tile}\" is not in the Now zone")));
        }
        on.tell(own);
        Ok(entries)
    });
    Ok(Json(Entries { entries: remove.await? }))
}

async fn set_note(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Sent) -> Answer<Json<Value>> {
    let by = Actor::of(&caller, &headers, &day.0.kit);
    if !by.is_assistant() {
        return Err(Refusal::forbidden("assistant_only", "the note at the top of Today is the assistant's: a run of the assistant writes it (bin/board now note)"));
    }
    let (text, until) = read_note(&sent.json(SMALL).await?, day.0.kit.clock.now()).map_err(|why| Refusal::invalid("invalid_note", why))?;
    let on = day.clone();
    let set = day.0.kit.change_as(&caller, move |own| {
        on.tell(own);
        let note = Note { text, until, by, at: own.now() };
        Placed::change(own, |placed| placed.note.insert(note).clone())
    });
    Ok(Json(json!({ "note": set.await? })))
}

async fn remove_note(State(day): State<Day>, caller: Caller, headers: HeaderMap) -> Answer<Json<Nothing>> {
    let by = Actor::of(&caller, &headers, &day.0.kit);
    if by != Actor::User && !by.is_assistant() {
        return Err(Refusal::forbidden("assistant_only", "the note is taken away by the person, or by a run of the assistant"));
    }
    let on = day.clone();
    let remove = day.0.kit.change_as(&caller, move |own| {
        Placed::change(own, |placed| placed.note.take())?.ok_or_else(|| Refusal::missing("no_note", "there is no note in Today"))?;
        on.tell(own);
        Ok(())
    });
    remove.await?;
    Ok(Json(Nothing {}))
}

/// What a tile says. Who names the tile depends on the route.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "SaidByTile")]
struct Say {
    #[serde(default)]
    #[schemars(!default)]
    widget: String,
    #[serde(default)]
    #[schemars(!default, with = "Vec<Line>")]
    lines: Value,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "SaidLines")]
struct Kept {
    lines: Vec<Line>,
}

/// The page passes on what a tile says to the person who has it open. The owner of a shared one learns nothing of that.
async fn page_says(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Body<Say>) -> Answer<Json<Kept>> {
    on_the_page(&day, &caller, &headers)?;
    let Say { widget, lines } = sent.json(LARGE).await?;
    let tile = named(&widget)?;
    if tile.is_own() {
        day.0.boards.own(&caller.account, &tile).await?;
    } else if day.viewer(&caller.account, [tile.clone()]).await?.tiles.is_empty() {
        return Err(Refusal::missing("unknown_widget", format!("\"{tile}\" is not shared with you")));
    }
    let lines = day.read(&lines)?;
    let (on, said, person) = (day.clone(), lines.clone(), Arc::clone(&caller.account));
    let says = day.0.kit.change_as(&caller, move |own| {
        if Lines::change(own, Says::Page { tile: &tile, person: &person }, |lines| lines.say(said))? {
            on.tell(own);
            phone::says(own, &tile)?;
        }
        Ok(())
    });
    says.await?;
    Ok(Json(Kept { lines }))
}

/// A script or a job of the workspace, or a connector, says what is to be told of its tile to everybody who sees it.
async fn script_says(State(day): State<Day>, caller: Caller, Path(tile): Path<String>, sent: Sent) -> Answer<Json<Kept>> {
    if !matches!(caller.by, By::Local | By::Workspace { .. } | By::Connector { .. }) {
        let message = "these are the lines a tile's script or job says (bin/board now say); a page says its own through board.setNow";
        return Err(Refusal::forbidden("script_only", message));
    }
    let taken = day.0.said.take(Arc::clone(&caller.account), day.0.kit.clock.now());
    taken.map_err(|wait| Refusal::too_many(wait, format!("a workspace's scripts say their tiles' lines at most {SAID_A_MINUTE} times a minute; try again in a moment")))?;
    let lines = day.read(&sent.json::<Say>(LARGE).await?.lines)?;
    let said = lines.clone();
    let says = day.0.boards.change_for(&caller, &tile, move |own, tile| {
        let is_new = Lines::change(own, Says::Script { tile: &tile.name }, |lines| lines.say(said))?;
        Ok(is_new.then(|| tile.clone()))
    });
    if let Some(tile) = says.await? {
        day.script_says_on_phones(tile.clone());
        day.tell_all_who_see(tile).await?;
    }
    Ok(Json(Kept { lines }))
}

/// Which line somebody pressed something at.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "PressedLine")]
struct Pressed {
    widget: String,
    text: String,
}

async fn hide(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Body<Pressed>) -> Answer<Json<Nothing>> {
    on_the_page(&day, &caller, &headers)?;
    let Pressed { widget, text } = sent.json(SMALL).await?;
    day.hide(&caller, named(&widget)?, &text).await?;
    Ok(Json(Nothing {}))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "FinishedLine")]
struct Finished {
    /// What takes it back for some minutes; null when somebody else had just done it.
    undo: Option<String>,
}

async fn finish(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Body<Pressed>) -> Answer<Json<Finished>> {
    on_the_page(&day, &caller, &headers)?;
    let Pressed { widget, text } = sent.json(SMALL).await?;
    Ok(Json(Finished { undo: day.finish(&caller, &widget, &text).await? }))
}

/// One that was finished, by what its answer gave for that.
#[derive(Deserialize, JsonSchema)]
struct Undo {
    undo: String,
}

async fn take_back(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Body<Undo>) -> Answer<Json<Nothing>> {
    on_the_page(&day, &caller, &headers)?;
    let Undo { undo } = sent.json(SMALL).await?;
    day.take_back(&caller, &undo).await?;
    Ok(Json(Nothing {}))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LineForLater")]
struct PutOff {
    until: Time,
}

async fn put_off(State(day): State<Day>, caller: Caller, headers: HeaderMap, sent: Body<Pressed>) -> Answer<Json<PutOff>> {
    on_the_page(&day, &caller, &headers)?;
    let Pressed { widget, text } = sent.json(SMALL).await?;
    Ok(Json(PutOff { until: day.put_off(&caller, &widget, &text).await? }))
}

impl Day {
    fn read(&self, lines: &Value) -> Answer<Vec<Line>> {
        Line::read_all(lines, self.0.kit.clock.now()).map_err(|why| Refusal::invalid("invalid_lines", why))
    }

    /// What a tile's script said of what it had fetched does not stand while that cannot be fetched again.
    pub(crate) fn silences_scripts(&self, RefreshFailed { account, tiles }: &RefreshFailed) {
        let tiles = tiles.clone();
        let silences = self.0.kit.change(account, move |own| {
            let mut silenced = Vec::new();
            for tile in tiles {
                if Lines::change(own, Says::Script { tile: &tile }, |lines| lines.say(Vec::new()))? {
                    silenced.push(tile);
                }
            }
            Ok(silenced)
        });
        let (day, owner) = (self.clone(), Arc::clone(account));
        self.0.kit.work.begin(async move {
            let tells = async {
                for name in silences.await? {
                    day.tell_all_who_see(TileId { owner: Arc::clone(&owner), name }).await?;
                }
                Ok::<_, Refusal>(())
            };
            if let Err(why) = tells.await {
                day.0.kit.log.warn("today.not-silenced", &[("account", &format_args!("@{owner}")), ("error", &why)]);
            }
        });
    }

    /// Has the pages of everybody who sees a tile ask for Today again.
    async fn tell_all_who_see(&self, TileId { owner, name }: TileId) -> Answer<()> {
        let live = &self.0.kit.live;
        live.tell(&Topic::Account(Arc::clone(&owner)), &Event::changed("now"));
        let present: Vec<_> = live.present().iter().map(|account| account.to_string()).collect();
        for (account, _) in self.0.kit.look_at_all(move |everyone| Ok(everyone.admitted(&present, &owner, &name)?)).await? {
            live.tell(&Topic::Account(account.into()), &Event::changed("now"));
        }
        Ok(())
    }
}

/// A tile as the person's board names it: one of their own, or somebody else's.
pub(crate) fn named(tile: &str) -> Answer<TileRef> {
    tile.try_into().map_err(|_| Refusal::invalid("invalid_widget_name", "widget must be a widget name or a shared widget such as \"@alex/shopping\""))
}

/// What a tile's page says, and what the person presses at a line, is taken from nobody but the person on the page.
fn on_the_page(day: &Day, caller: &Caller, headers: &HeaderMap) -> Answer<()> {
    if Actor::of(caller, headers, &day.0.kit) == Actor::User {
        return Ok(());
    }
    Err(Refusal::forbidden("page_only", "a tile's lines in Now come from the tile itself, through board.setNow in the page"))
}
