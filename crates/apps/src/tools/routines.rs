//! Routines: what the assistant does by itself at certain times.

use axum::http::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_rules::clock::Weekday;

use super::schema::object;
use super::text::shorter;
use super::{Call, Does, Done, Told, Tool, runs, runs_alone, text, tiles};

/// So much of what a routine asks for is told in the list.
const PROMPT_TOLD: usize = 1000;

pub(super) fn tools() -> [Tool; 2] {
    let daily = object(
        &["kind", "times"],
        [
            ("kind", json!({ "const": "daily" })),
            (
                "times",
                json!({ "type": "array", "items": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):([0-5][0-9])$" }, "minItems": 1, "maxItems": 12, "description": "times of the day as HH:MM" }),
            ),
            ("days", json!({ "type": "array", "items": { "enum": Weekday::ALL }, "minItems": 1, "maxItems": 7, "description": "the days it runs; left out, every day" })),
        ],
    );
    let every = object(&["kind", "minutes"], [("kind", json!({ "const": "every" })), ("minutes", json!({ "type": "integer", "minimum": 15, "maximum": 7 * 24 * 60 }))]);
    let mut own = tiles::own();
    own["description"] = "the tile of the person's own it keeps current".into();
    [
        Tool {
            name: "list_routines",
            title: "List routines",
            about: "The person's routines: what each asks the assistant, when it runs, whether it is on and allowed, its tile, its next and last run; and how many routine runs today has and may \
                    have.",
            right: "board:read",
            does: Does::Reads,
            takes: object(&[], []),
            run: runs_alone(list),
        },
        Tool {
            name: "propose_routine",
            title: "Propose a routine",
            about: "Proposes a routine: a prompt the person's own assistant runs on a schedule, daily at times (in the person's time zone) or every so many minutes. It runs only after the \
                    person allows it on the board. tile names the tile it keeps current; wants_write the shared tiles it asks to write.",
            right: "board:write",
            does: Does::Adds,
            takes: object(
                &["title", "prompt", "schedule"],
                [
                    ("title", json!({ "type": "string", "minLength": 1, "maxLength": 60 })),
                    ("prompt", json!({ "type": "string", "minLength": 1, "maxLength": 4000, "description": "what the assistant is asked at every run" })),
                    ("schedule", json!({ "oneOf": [daily, every] })),
                    ("tile", own),
                    ("wants_write", json!({ "type": "array", "items": tiles::own(), "maxItems": 50, "description": "shared tiles of the person's own it asks to write" })),
                    ("quiet", json!({ "type": "boolean", "description": "an answer of nothing new stores no message (the default)" })),
                ],
            ),
            run: runs(propose),
        },
    ]
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Routines {
    timezone: String,
    runs_today: u32,
    daily_limit: u32,
    routines: Vec<Routine>,
}

/// What the board says, and with other names what an app is told.
#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct Routine {
    id: String,
    title: String,
    prompt: String,
    schedule: Value,
    enabled: bool,
    approved: bool,
    #[serde(rename(deserialize = "widget"))]
    tile: Option<String>,
    next_run: Option<String>,
    last_run: Option<LastRun>,
}

#[derive(Deserialize, Serialize)]
struct LastRun {
    at: String,
    ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skipped: Option<String>,
}

async fn list(call: Call) -> Done {
    let Routines { timezone, runs_today, daily_limit, mut routines } = call.ask(Method::GET, "/api/routines", None).await?;
    for routine in &mut routines {
        routine.prompt = shorter(&routine.prompt, PROMPT_TOLD);
    }
    Ok(Told::of_board(text::as_many_as_fit(routines.len(), |kept| {
        let mut says = json!({ "timezone": timezone, "runs_today": runs_today, "daily_limit": daily_limit, "routines": routines[..kept] });
        if kept < routines.len() {
            says["left_out"] = (routines.len() - kept).into();
        }
        says
    })))
}

/// What an app proposes, and with other names what the board takes.
#[derive(Deserialize, Serialize)]
struct Proposed {
    title: String,
    prompt: String,
    schedule: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    quiet: Option<bool>,
    #[serde(rename(serialize = "widget"), skip_serializing_if = "Option::is_none")]
    tile: Option<String>,
    #[serde(rename(serialize = "wantsWrites"), skip_serializing_if = "Option::is_none")]
    wants_write: Option<Vec<String>>,
}

async fn propose(call: Call, proposed: Proposed) -> Done {
    #[derive(Deserialize)]
    struct Made {
        id: String,
        title: String,
    }
    let Made { id, title } = call.ask(Method::POST, "/api/routines", Some(&json!(proposed))).await?;
    Ok(Told::done(json!({ "id": id, "title": title, "waits_for_the_person": true })))
}
