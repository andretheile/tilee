//! Today: the tiles that somebody put there for a while, a note above them, and what the tiles say.

use axum::http::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::schema::{about, object};
use super::tiles::{self, Tile};
use super::{Call, Does, Done, NotDone, Told, Tool, runs, runs_alone, text};

const MOST: usize = 4;
const LONGEST_REASON: u32 = 80;
const LONGEST_NOTE: u32 = 120;

pub(super) fn tools() -> [Tool; 5] {
    let until = |what| about(json!({ "type": "string", "format": "date-time" }), what);
    [
        Tool {
            name: "read_today",
            title: "Read Today",
            about: "The person's Today strip: the tiles placed in it (with a reason, until when, and who placed them), the assistant's note at the top, and the short lines the tiles say.",
            right: "board:read",
            does: Does::Reads,
            takes: object(&[], []),
            run: runs_alone(read),
        },
        Tool {
            name: "set_today_entry",
            title: "Put a tile in Today",
            about: "Places a tile in the person's Today strip with a short reason, until a time. A tile already there is replaced; Today holds at most 4. first puts it at the front.",
            right: "board:write",
            does: Does::Sets,
            takes: object(
                &["tile", "reason", "until"],
                [
                    ("tile", tiles::named()),
                    ("reason", json!({ "type": "string", "maxLength": LONGEST_REASON, "description": "why it is in Today, in a few words" })),
                    ("until", until("when it leaves Today: a date and time with its offset")),
                    ("first", json!({ "type": "boolean", "description": "put it at the front" })),
                ],
            ),
            run: runs(put),
        },
        Tool {
            name: "remove_today_entry",
            title: "Take a tile out of Today",
            about: "Takes a tile out of the person's Today strip.",
            right: "board:write",
            does: Does::Replaces,
            takes: object(&["tile"], [("tile", tiles::named())]),
            run: runs(remove),
        },
        Tool {
            name: "set_today_note",
            title: "Write the note in Today",
            about: "Writes the assistant's one-line note at the top of the person's Today strip (at most 120 characters of plain text), until a time; it replaces the note before.",
            right: "board:write",
            does: Does::Sets,
            takes: object(
                &["text", "until"],
                [
                    ("text", json!({ "type": "string", "minLength": 1, "maxLength": LONGEST_NOTE, "description": "one line of plain text" })),
                    ("until", until("when it goes: a date and time with its offset, at most 30 days ahead")),
                ],
            ),
            run: runs(write_note),
        },
        Tool {
            name: "remove_today_note",
            title: "Remove the note in Today",
            about: "Removes the assistant's note at the top of the person's Today strip.",
            right: "board:write",
            does: Does::Replaces,
            takes: object(&[], []),
            run: runs_alone(remove_note),
        },
    ]
}

#[derive(Deserialize)]
struct Today {
    entries: Vec<Entry>,
    #[serde(default)]
    note: Option<Note>,
    #[serde(default)]
    lines: Vec<Line>,
}

/// What the board says, and with other names what an app is told.
#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "snake_case"))]
struct Entry {
    #[serde(rename(deserialize = "widget"))]
    tile: String,
    reason: String,
    until: String,
    #[serde(rename(deserialize = "by"))]
    placed_by: String,
    at: String,
}

#[derive(Deserialize, Serialize)]
struct Note {
    text: String,
    until: String,
    by: String,
}

#[derive(Deserialize, Serialize)]
struct Line {
    #[serde(rename(deserialize = "widget"))]
    tile: String,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    until: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    due: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
    #[serde(default, rename(deserialize = "dismissed"), skip_serializing_if = "is_not")]
    hidden: bool,
    #[serde(default, rename(deserialize = "script"), skip_serializing_if = "is_not")]
    by_script: bool,
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks for it")]
fn is_not(it: &bool) -> bool {
    !it
}

async fn read(call: Call) -> Done {
    let Today { entries, note, lines } = call.ask(Method::GET, "/api/now", None).await?;
    Ok(Told::of_board(text::as_many_as_fit(lines.len(), |kept| {
        let mut says = json!({ "entries": entries, "note": note, "lines": lines[..kept] });
        if kept < lines.len() {
            says["left_out"] = (lines.len() - kept).into();
        }
        says
    })))
}

#[derive(Deserialize)]
struct Put {
    tile: String,
    reason: String,
    until: String,
    #[serde(default)]
    first: bool,
}

async fn put(call: Call, Put { tile, reason, until, first }: Put) -> Done {
    let tile = Tile::read(&call, &tile).await?.to_string();
    let now: Today = call.ask(Method::GET, "/api/now", None).await?;
    let others = now.entries.into_iter().filter(|entry| entry.tile != tile);
    let mut entries: Vec<_> = others.map(|Entry { tile, reason, until, .. }| json!({ "widget": tile, "reason": reason, "until": until })).collect();
    if entries.len() >= MOST {
        return Err(NotDone::new("today_full", format!("Today holds at most {MOST} tiles; remove one first (remove_today_entry)")));
    }
    entries.insert(if first { 0 } else { entries.len() }, json!({ "widget": tile, "reason": reason, "until": until }));
    told(call.ask(Method::PUT, "/api/now", Some(&json!({ "entries": entries }))).await?)
}

async fn remove(call: Call, tiles::Only { tile }: tiles::Only) -> Done {
    let tile = Tile::read(&call, &tile).await?.to_string();
    told(call.ask(Method::DELETE, &format!("/api/now/{}", tile.replace('/', "%2F")), None).await?)
}

#[expect(clippy::unnecessary_wraps, reason = "it is the end of what a tool does")]
fn told(today: Today) -> Done {
    Ok(Told::of_board(json!({ "entries": today.entries })))
}

async fn write_note(call: Call, note: Value) -> Done {
    #[derive(Deserialize)]
    struct Kept {
        note: Note,
    }
    let Kept { note } = call.ask(Method::PUT, "/api/now-note", Some(&note)).await?;
    Ok(Told::done(json!({ "note": note })))
}

async fn remove_note(call: Call) -> Done {
    call.ask::<Value>(Method::DELETE, "/api/now-note", None).await?;
    Ok(Told::done(json!({ "removed": true })))
}
