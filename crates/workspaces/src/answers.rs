//! Where a runner gives the answers that have a form of their own ([`Lines::ask_for`]).

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use serde_json::{Value, json};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};

use crate::lines::Lines;
use crate::trigger::Unanswered;

/// Answers of one sort, which all are given in one place.
struct Place {
    path: &'static str,
    /// How many bytes one may have.
    most: usize,
    /// The code when nobody waits for it.
    unknown: &'static str,
    /// What the runner does with one that is too large.
    instead: &'static str,
}

const PLACES: [Place; 6] = [
    Place { path: "/api/workspace/notes-answers/{question}", most: 4 * 1024 * 1024, unknown: "unknown_answer", instead: "" },
    Place { path: "/api/workspace/assistant-answers/{question}", most: 256 * 1024, unknown: "unknown_answer", instead: "" },
    Place { path: "/api/workspace/kept-answers/{question}", most: 256 * 1024, unknown: "unknown_answer", instead: "" },
    // A tile's page of 256 KB, which JSON writes longer.
    Place { path: "/api/workspace/merged-answers/{question}", most: 640 * 1024, unknown: "unknown_answer", instead: "" },
    // What a tile gets of its action, which is 1 MB at the most, and has some room.
    Place { path: "/api/workspace/action-answers/{question}", most: (1024 + 256) * 1024, unknown: "unknown_answer", instead: "" },
    // A runner takes any other 404 here for a hub that has no such path. The largest result is 1 MB, and has some room.
    Place {
        path: "/api/workspace/db-answers/{question}",
        most: (1024 + 256) * 1024,
        unknown: "unknown_query",
        instead: "; send { \"error\": { \"code\": \"too_large\" } } instead",
    },
];

pub fn routes(lines: &Lines) -> Routes {
    PLACES.iter().fold(Routes::new(), |routes, place| {
        let answer = move |State(lines): State<Lines>, caller: Caller, Path(question): Path<String>, sent: Sent| place.answer(lines, caller, question, sent);
        routes.at(place.path, Who::WORKSPACE, post(answer).with_state(lines.clone()))
    })
}

impl Place {
    async fn answer(&self, lines: Lines, caller: Caller, question: String, sent: Sent) -> Answer<Json<Value>> {
        let given = match sent.bytes(self.most).await {
            Ok(bytes) => Ok(bytes),
            Err(refusal) if refusal.status() == StatusCode::PAYLOAD_TOO_LARGE => Err(Unanswered::TooLarge),
            Err(refusal) => return Err(refusal),
        };
        let is_too_large = given.is_err();
        // Who asked hears it at once also when it is refused.
        match lines.take_answer(&caller.account, &question, given) {
            _ if is_too_large => Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("an answer has at most {} bytes{}", self.most, self.instead))),
            Some(true) => Ok(Json(json!({ "ok": true }))),
            Some(false) => Err(Refusal::invalid("invalid_body", "this is no answer to what was asked")),
            None => Err(Refusal::missing(self.unknown, "the hub is not waiting for this answer: it was never asked, was answered already, or waited too long")),
        }
    }
}
